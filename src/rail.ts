// Gridlock rail: track graph + train simulation (no rendering).
//
// Track is a directed graph. Nodes are points with a fixed direction; segments are cubic Bezier
// curves from node a to node b that leave a along a's direction and arrive at b along b's
// direction. Because every node has one direction, all track through it flows the same way:
// a node can have up to 2 outgoing segments (a fork; trains are dealt out by a set ratio) and up to 2 incoming
// ones (a merge). Joining against the direction, or crossing tracks without a junction, is refused.
//
// Trains are 3 cars. They keep a headway to any train ahead on their path, and a train must
// claim a junction (split or merge) before it gets close and hold it until its tail is clear,
// because branches leave a junction side by side and would otherwise overlap.

export const W = 240;
export const H = 160;
export const TRAIN_SPEED = 6; // units per tick
export const CAR_LEN = 2.4;
export const CAR_W = 1.2;
export const CAR_GAP = 0.6;
export const CARS = 3;
export const TRAIN_LEN = CARS * CAR_LEN + (CARS - 1) * CAR_GAP;
export const CAR_CAP = 10;
export const CAPACITY = CARS * CAR_CAP; // 30
export const MINE_CAP = 30;
export const DWELL = 2; // ticks stopped at a station
export const HEADWAY = 1.5; // gap kept behind the train ahead
export const SIDE_CLEAR = 2.2; // centerline distance at which cars on two tracks can't touch
const MIN_WAIT = 2; // a train waits at least this far before a busy junction
const MIN_CLEAR = 1.5; // and the train in it must get its tail at least this far past
export const MINE_HALF = 1.8;
export const WAREHOUSE_HALF = 4;
export const STOP_RANGE = { mine: 6, warehouse: 8.5 }; // track this close to a building's center makes a stop
export const HISTORY = 600; // ticks kept for the graph
export const RATE_TAU = 50; // ticks: time constant of the delivery-rate average
const MIN_LEN = 3;
const ESCAPE = 15; // a branch must get clear of the track it leaves/joins within this distance
const END_SNAP = 1.5; // a segment snap this close to its end snaps to the end node instead
const MAX_TURN_COS = -0.2; // track may bend at most ~100° from its direction over one piece
const LUT_N = 64;

export type Kind = "mine" | "warehouse";
export interface Building {
  id: number;
  kind: Kind;
  x: number;
  y: number;
  half: number;
  cargo: number;
  name: string;
}
export interface Node {
  id: number;
  x: number;
  y: number;
  dx: number;
  dy: number;
  ins: number[];
  outs: number[];
  split: number; // at a fork: % of trains sent down outs[0] (the rest take outs[1])
  sent: [number, number]; // trains sent each way so far, to keep the ratio exact
}
export interface Stop {
  s: number;
  building: Building;
  x: number;
  y: number;
}
export interface Seg {
  id: number;
  a: number;
  b: number;
  p: number[]; // x0 y0 x1 y1 x2 y2 x3 y3
  len: number;
  lut: Float64Array; // arc length at t = i / LUT_N
  poly: number[]; // sampled points for hit tests
  stops: Stop[];
}
export interface Train {
  id: number;
  path: number[]; // segments the train occupies, tail first; the front is on the last one
  s: number; // front position along the last segment
  plan: number[]; // segments it will take next (chosen at random at splits)
  cargo: number;
  dwell: number;
  stop: Stop | null;
  claims: Set<number>; // merge nodes it holds
  crossed: Set<number>; // nodes its front has passed
  color: number;
}
export type Snap =
  | { kind: "node"; x: number; y: number; node: Node }
  | { kind: "seg"; x: number; y: number; seg: Seg; t: number; dx: number; dy: number }
  | { kind: "free"; x: number; y: number };
export interface TrackPlan {
  ok: boolean;
  reason: string;
  start: Snap;
  end: Snap;
  p: number[] | null;
  stops: Building[];
  /** Re-curve the piece laid just before this one so the line flows into the new piece. */
  adjust: { seg: Seg; p: number[]; dx: number; dy: number } | null;
}
export interface TrainPlan {
  ok: boolean;
  reason: string;
  path: number[];
  s: number;
}
interface Body {
  iv: { seg: number; a: number; b: number }[];
  straddled: number[]; // nodes the train's body spans
}

// ---------- Bezier helpers ----------

export function bz(p: number[], t: number): [number, number] {
  const u = 1 - t,
    a = u * u * u,
    b = 3 * u * u * t,
    c = 3 * u * t * t,
    d = t * t * t;
  return [a * p[0] + b * p[2] + c * p[4] + d * p[6], a * p[1] + b * p[3] + c * p[5] + d * p[7]];
}
export function bzd(p: number[], t: number): [number, number] {
  const u = 1 - t;
  return [
    3 * u * u * (p[2] - p[0]) + 6 * u * t * (p[4] - p[2]) + 3 * t * t * (p[6] - p[4]),
    3 * u * u * (p[3] - p[1]) + 6 * u * t * (p[5] - p[3]) + 3 * t * t * (p[7] - p[5]),
  ];
}
function splitBz(p: number[], t: number): [number[], number[]] {
  const l = (a: number, b: number) => a + (b - a) * t;
  const [x0, y0, x1, y1, x2, y2, x3, y3] = p;
  const x01 = l(x0, x1), y01 = l(y0, y1), x12 = l(x1, x2), y12 = l(y1, y2), x23 = l(x2, x3), y23 = l(y2, y3);
  const xa = l(x01, x12), ya = l(y01, y12), xb = l(x12, x23), yb = l(y12, y23);
  const xm = l(xa, xb), ym = l(ya, yb);
  return [
    [x0, y0, x01, y01, xa, ya, xm, ym],
    [xm, ym, xb, yb, x23, y23, x3, y3],
  ];
}
/** Curve from A leaving along d0 to B arriving along d1. */
function curveFor(ax: number, ay: number, d0: [number, number], bx: number, by: number, d1: [number, number]) {
  const k = Math.hypot(bx - ax, by - ay) * 0.38;
  return [ax, ay, ax + d0[0] * k, ay + d0[1] * k, bx - d1[0] * k, by - d1[1] * k, bx, by];
}
function norm(x: number, y: number): [number, number] {
  const l = Math.hypot(x, y) || 1;
  return [x / l, y / l];
}
function segsCross(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number) {
  const d = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
  if (d === 0) return null;
  const u = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / d;
  const v = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / d;
  if (u < 0 || u > 1 || v < 0 || v > 1) return null;
  return [ax + (bx - ax) * u, ay + (by - ay) * u] as [number, number];
}
function polyDist(q: number[], x: number, y: number) {
  let best = Infinity;
  for (let j = 0; j + 3 < q.length; j += 2) {
    const ax = q[j], ay = q[j + 1], bx = q[j + 2], by = q[j + 3];
    const dx = bx - ax, dy = by - ay;
    const u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(ax + dx * u - x, ay + dy * u - y));
  }
  return best;
}
function samplePoly(p: number[], n: number) {
  const out: number[] = [];
  for (let i = 0; i <= n; i++) out.push(...bz(p, i / n));
  return out;
}

export function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TRAIN_COLORS = [0x4ea8de, 0xef476f, 0x06d6a0, 0x9b5de5, 0xf7845e, 0xa0c4ff, 0x6bd425, 0xffd166];

// ---------- world ----------

export class World {
  seed: number;
  warehouse!: Building;
  mines: Building[] = [];
  buildings: Building[] = [];
  nodes = new Map<number, Node>();
  segs = new Map<number, Seg>();
  trains: Train[] = [];
  claims = new Map<number, number>(); // junction node -> train id
  /** Per incoming segment of a merge: how far before the node a waiting train must stop to stay clear of the other branch. */
  waitAt = new Map<number, number>();
  /** Per outgoing segment of a split: how far past the node a train's tail must be before it's clear of the other branch. */
  clearAt = new Map<number, number>();
  nextId = 1;
  time = 0; // ticks
  private tickAcc = 0;
  delivered = 0;
  private deliveredThisTick = 0;
  private ema = 0; // exponential moving average of cargo delivered per tick
  private emaTicks = 0;
  history: number[] = []; // rate(), sampled every tick
  version = 0; // bumps whenever track changes
  lastSeg = -1; // the piece laid most recently (may be re-curved when extended)

  constructor(seed = Math.floor(Math.random() * 1e9), mineCount = 27) {
    this.seed = seed;
    const rnd = mulberry32(seed);
    this.warehouse = { id: 0, kind: "warehouse", x: W / 2, y: H / 2, half: WAREHOUSE_HALF, cargo: 0, name: "Warehouse" };
    for (let tries = 0; this.mines.length < mineCount && tries < 5000; tries++) {
      const x = 8 + rnd() * (W - 16),
        y = 8 + rnd() * (H - 16);
      if (Math.hypot(x - W / 2, y - H / 2) < 24) continue;
      if (this.mines.some((m) => Math.hypot(m.x - x, m.y - y) < 20)) continue;
      this.mines.push({ id: this.mines.length + 1, kind: "mine", x, y, half: MINE_HALF, cargo: 0, name: `Mine ${this.mines.length + 1}` });
    }
    this.buildings = [this.warehouse, ...this.mines];
  }

  // ---- geometry ----

  private makeSeg(a: number, b: number, p: number[]): Seg {
    const seg: Seg = { id: this.nextId++, a, b, p, len: 0, lut: new Float64Array(LUT_N + 1), poly: [], stops: [] };
    this.setGeom(seg, p);
    return seg;
  }

  /** (Re)compute a segment's curve-derived data. */
  private setGeom(seg: Seg, p: number[]) {
    seg.p = p;
    const lut = new Float64Array(LUT_N + 1);
    let [px, py] = bz(p, 0);
    for (let i = 1; i <= LUT_N; i++) {
      const [x, y] = bz(p, i / LUT_N);
      lut[i] = lut[i - 1] + Math.hypot(x - px, y - py);
      px = x;
      py = y;
    }
    seg.lut = lut;
    seg.len = lut[LUT_N];
    seg.poly = samplePoly(p, 32);
  }

  tToS(seg: Seg, t: number) {
    const f = t * LUT_N,
      i = Math.min(LUT_N - 1, Math.floor(f));
    return seg.lut[i] + (seg.lut[i + 1] - seg.lut[i]) * (f - i);
  }
  sToT(seg: Seg, s: number) {
    const lut = seg.lut;
    if (s <= 0) return 0;
    if (s >= seg.len) return 1;
    let lo = 0,
      hi = LUT_N;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (lut[m] < s) lo = m;
      else hi = m;
    }
    return (lo + (s - lut[lo]) / (lut[hi] - lut[lo] || 1)) / LUT_N;
  }
  /** Point and heading at distance s along a segment. */
  at(seg: Seg, s: number): [number, number, number] {
    const t = this.sToT(seg, s);
    const [x, y] = bz(seg.p, t);
    const [dx, dy] = bzd(seg.p, t);
    return [x, y, Math.atan2(dy, dx)];
  }
  nearestOnSeg(seg: Seg, x: number, y: number) {
    let bt = 0,
      bd = Infinity;
    const n = 48;
    for (let i = 0; i <= n; i++) {
      const [px, py] = bz(seg.p, i / n);
      const d = (px - x) ** 2 + (py - y) ** 2;
      if (d < bd) {
        bd = d;
        bt = i / n;
      }
    }
    let lo = Math.max(0, bt - 1 / n),
      hi = Math.min(1, bt + 1 / n);
    for (let k = 0; k < 20; k++) {
      const m1 = lo + (hi - lo) / 3,
        m2 = hi - (hi - lo) / 3;
      const [x1, y1] = bz(seg.p, m1),
        [x2, y2] = bz(seg.p, m2);
      if ((x1 - x) ** 2 + (y1 - y) ** 2 < (x2 - x) ** 2 + (y2 - y) ** 2) hi = m2;
      else lo = m1;
    }
    const t = (lo + hi) / 2;
    const [px, py] = bz(seg.p, t);
    return { t, s: this.tToS(seg, t), d: Math.hypot(px - x, py - y), x: px, y: py };
  }
  nearestSeg(x: number, y: number, r: number) {
    let best: { seg: Seg; t: number; s: number; d: number; x: number; y: number } | null = null;
    for (const seg of this.segs.values()) {
      const q = this.nearestOnSeg(seg, x, y);
      if (q.d < r && (!best || q.d < best.d)) best = { seg, ...q };
    }
    return best;
  }

  // ---- building track ----

  snapAt(x: number, y: number, r: number): Snap {
    let bn: Node | null = null,
      bd = r;
    for (const n of this.nodes.values()) {
      const d = Math.hypot(n.x - x, n.y - y);
      if (d < bd) {
        bd = d;
        bn = n;
      }
    }
    if (bn) return { kind: "node", x: bn.x, y: bn.y, node: bn };
    const q = this.nearestSeg(x, y, r);
    if (q) {
      if (q.s < END_SNAP) {
        const n = this.nodes.get(q.seg.a)!;
        return { kind: "node", x: n.x, y: n.y, node: n };
      }
      if (q.s > q.seg.len - END_SNAP) {
        const n = this.nodes.get(q.seg.b)!;
        return { kind: "node", x: n.x, y: n.y, node: n };
      }
      const [dx, dy] = norm(...bzd(q.seg.p, q.t));
      return { kind: "seg", x: q.x, y: q.y, seg: q.seg, t: q.t, dx, dy };
    }
    return { kind: "free", x, y };
  }

  private snapDir(s: Snap): [number, number] | null {
    if (s.kind === "node") return [s.node.dx, s.node.dy];
    if (s.kind === "seg") return [s.dx, s.dy];
    return null;
  }

  planTrack(x0: number, y0: number, x1: number, y1: number, r: number): TrackPlan {
    const start = this.snapAt(x0, y0, r);
    let end = this.snapAt(x1, y1, r);
    if (start.kind === "node" && end.kind === "node" && start.node === end.node) end = { kind: "free", x: x1, y: y1 };
    // Extending the free end of the piece just laid? Then that piece may bend to flow into this one
    // (aim the joint at the new end, like a spline) instead of making an S.
    const prev = this.smoothable(start);
    if (prev && start.kind === "node") {
      const a = this.nodes.get(prev.a)!;
      const d = norm(end.x - a.x, end.y - a.y);
      const pPrev = curveFor(a.x, a.y, [a.dx, a.dy], start.x, start.y, d);
      const ca = norm(start.x - a.x, start.y - a.y);
      const okTurns = a.dx * ca[0] + a.dy * ca[1] >= MAX_TURN_COS && d[0] * ca[0] + d[1] * ca[1] >= MAX_TURN_COS;
      const aSnap: Snap = { kind: "node", x: a.x, y: a.y, node: a };
      if (okTurns && !this.curveProblem(pPrev, aSnap, start, new Set([prev.id]), [])) {
        const plan = this.planWith(start, end, d, { seg: prev, p: pPrev, dx: d[0], dy: d[1] });
        if (plan.ok) return plan;
      }
    }
    return this.planWith(start, end, null, null);
  }

  /** The piece we may re-curve when extending from this snap: the last piece laid, ending in a bare end. */
  private smoothable(start: Snap): Seg | null {
    if (start.kind !== "node" || start.node.ins.length !== 1 || start.node.outs.length !== 0) return null;
    const seg = this.segs.get(start.node.ins[0])!;
    if (seg.id !== this.lastSeg) return null;
    if (this.trains.some((t) => t.path.includes(seg.id))) return null;
    return seg;
  }

  private planWith(start: Snap, end: Snap, startDir: [number, number] | null, adjust: TrackPlan["adjust"]): TrackPlan {
    const plan: TrackPlan = { ok: false, reason: "", start, end, p: null, stops: [], adjust };
    const fail = (reason: string) => ((plan.reason = reason), plan);
    const chord = Math.hypot(end.x - start.x, end.y - start.y);
    if (chord < MIN_LEN) return fail("Drag further to lay track");
    const c = norm(end.x - start.x, end.y - start.y);
    const d0 = startDir ?? this.snapDir(start) ?? c;
    const cos0 = d0[0] * c[0] + d0[1] * c[1];
    const k = 2 * cos0;
    const d1 = this.snapDir(end) ?? norm(k * c[0] - d0[0], k * c[1] - d0[1]); // free end: mirror of d0 (an arc)
    const cos1 = d1[0] * c[0] + d1[1] * c[1];
    plan.p = curveFor(start.x, start.y, d0, end.x, end.y, d1);
    if (start.kind === "node" && start.node.outs.length >= 2) return fail("That junction already splits two ways");
    if (end.kind === "node" && end.node.ins.length >= 2) return fail("Two tracks already merge there");
    if (cos0 < MAX_TURN_COS) return fail(start.kind === "free" ? "Too sharp" : "Can't leave against the track's direction");
    if (cos1 < MAX_TURN_COS) return fail(end.kind === "free" ? "Too sharp — build the turn in two pieces" : "Can't join against the track's direction");
    if (start.kind === "node" && end.kind === "node" && start.node.outs.some((id) => this.segs.get(id)!.b === end.node.id))
      return fail("Already connected");
    if ((start.kind === "node" && end.kind === "seg" && end.seg.a === start.node.id) || (start.kind === "seg" && end.kind === "node" && start.seg.b === end.node.id))
      return fail("That would run on top of the existing track");
    const problem = this.curveProblem(plan.p, start, end, adjust ? new Set([adjust.seg.id]) : new Set(), adjust ? [samplePoly(adjust.p, 32)] : []);
    if (problem) return fail(problem);
    plan.stops = this.stopsFor(samplePoly(plan.p, 40)).map((x) => x.building);
    if (adjust) for (const b of this.stopsFor(samplePoly(adjust.p, 40))) if (!plan.stops.includes(b.building)) plan.stops.push(b.building);
    plan.ok = true;
    return plan;
  }

  /**
   * What's wrong with laying curve p between these snaps, if anything: off the map, through a building,
   * crossing track, or running right alongside it. `ignore` segments are left out (they're being
   * replaced); `extra` polylines (replacements) count as track joined at the start.
   */
  private curveProblem(p: number[], start: Snap, end: Snap, ignore: Set<number>, extra: number[][]): string {
    const pts = samplePoly(p, 40);
    for (let i = 0; i < pts.length; i += 2) {
      const x = pts[i],
        y = pts[i + 1];
      if (x < 0.5 || y < 0.5 || x > W - 0.5 || y > H - 0.5) return "Off the map";
      for (const b of this.buildings) if (Math.abs(x - b.x) < b.half + 0.7 && Math.abs(y - b.y) < b.half + 0.7) return `Can't build through ${b.name}`;
    }
    const others: { id: number; poly: number[] }[] = [];
    for (const seg of this.segs.values()) if (!ignore.has(seg.id)) others.push({ id: seg.id, poly: seg.poly });
    extra.forEach((poly) => others.push({ id: -1, poly }));
    // crossings (ignoring the joints at either end)
    const near = (x: number, y: number) => Math.hypot(x - start.x, y - start.y) < 1.6 || Math.hypot(x - end.x, y - end.y) < 1.6;
    for (const { poly: q } of others)
      for (let i = 0; i + 3 < pts.length; i += 2)
        for (let j = 0; j + 3 < q.length; j += 2) {
          const hit = segsCross(pts[i], pts[i + 1], pts[i + 2], pts[i + 3], q[j], q[j + 1], q[j + 2], q[j + 3]);
          if (hit && !near(hit[0], hit[1])) return "Tracks can't cross — join them instead";
        }
    // Running alongside other track would let trains overlap. A branch starts out side by side with the
    // track it leaves (or joins), so for that track it must pull clear within ESCAPE units and stay clear.
    const related = (snap: Snap) => {
      const ids = new Set<number>();
      if (snap.kind === "seg") ids.add(snap.seg.id);
      if (snap.kind === "node") [...snap.node.ins, ...snap.node.outs].forEach((id) => ids.add(id));
      return ids;
    };
    const relStart = related(start),
      relEnd = related(end);
    relStart.add(-1); // replacement pieces join at the start
    const n = pts.length / 2;
    const along: number[] = [0];
    for (let i = 1; i < n; i++) along.push(along[i - 1] + Math.hypot(pts[2 * i] - pts[2 * i - 2], pts[2 * i + 1] - pts[2 * i - 1]));
    const total = along[n - 1];
    for (const { id, poly } of others) {
      const d = (i: number) => polyDist(poly, pts[2 * i], pts[2 * i + 1]);
      let lo = 0,
        hi = n - 1;
      if (relStart.has(id)) {
        while (lo < n && d(lo) < SIDE_CLEAR) {
          if (along[lo] > ESCAPE) return "Too close to other track";
          lo++;
        }
      }
      if (relEnd.has(id)) {
        while (hi >= lo && d(hi) < SIDE_CLEAR) {
          if (total - along[hi] > ESCAPE) return "Too close to other track";
          hi--;
        }
      }
      for (let i = lo; i <= hi; i++) if (d(i) < SIDE_CLEAR) return "Too close to other track";
    }
    return "";
  }

  commitTrack(plan: TrackPlan, r = 0.3): Seg | null {
    if (!plan.ok || !plan.p) return null;
    const p = plan.p;
    const d0 = norm(p[2] - p[0], p[3] - p[1]);
    const d1 = norm(p[6] - p[4], p[7] - p[5]);
    const nodeFor = (s: Snap, d: [number, number]): Node => {
      if (s.kind === "node") return s.node;
      if (s.kind === "seg") {
        // the segment may have been split already by the other end: find the piece again
        const again = this.snapAt(s.x, s.y, r);
        if (again.kind === "node") return again.node;
        if (again.kind === "seg") return this.splitSeg(again.seg, again.t);
      }
      return this.addNode(s.x, s.y, d[0], d[1]);
    };
    if (plan.adjust && plan.start.kind === "node") {
      const n = plan.start.node;
      n.dx = plan.adjust.dx;
      n.dy = plan.adjust.dy;
      this.setGeom(plan.adjust.seg, plan.adjust.p);
    }
    const a = nodeFor(plan.start, d0);
    const b = nodeFor(plan.end, d1);
    const seg = this.addSeg(a, b, curveFor(a.x, a.y, [a.dx, a.dy], b.x, b.y, [b.dx, b.dy]));
    this.lastSeg = seg.id;
    this.changed();
    return seg;
  }

  private addNode(x: number, y: number, dx: number, dy: number): Node {
    const n: Node = { id: this.nextId++, x, y, dx, dy, ins: [], outs: [], split: 50, sent: [0, 0] };
    this.nodes.set(n.id, n);
    return n;
  }
  private addSeg(a: Node, b: Node, p: number[]): Seg {
    const seg = this.makeSeg(a.id, b.id, p);
    this.segs.set(seg.id, seg);
    a.outs.push(seg.id);
    b.ins.push(seg.id);
    return seg;
  }

  /** Cut a segment in two at t; returns the new node. Trains on it are moved onto the pieces. */
  splitSeg(seg: Seg, t: number): Node {
    this.lastSeg = -1;
    const [pl, pr] = splitBz(seg.p, t);
    const [dx, dy] = norm(...bzd(seg.p, t));
    const n = this.addNode(pl[6], pl[7], dx, dy);
    const a = this.nodes.get(seg.a)!,
      b = this.nodes.get(seg.b)!;
    const L = this.makeSeg(a.id, n.id, pl),
      R = this.makeSeg(n.id, b.id, pr);
    this.segs.delete(seg.id);
    this.segs.set(L.id, L);
    this.segs.set(R.id, R);
    a.outs[a.outs.indexOf(seg.id)] = L.id;
    b.ins[b.ins.indexOf(seg.id)] = R.id;
    n.ins.push(L.id);
    n.outs.push(R.id);
    for (const tr of this.trains) {
      const path: number[] = [];
      tr.path.forEach((id, i) => {
        if (id !== seg.id) return path.push(id);
        if (i < tr.path.length - 1) return path.push(L.id, R.id);
        if (tr.s <= L.len) path.push(L.id);
        else {
          path.push(L.id, R.id);
          tr.s = Math.min(R.len, Math.max(0, tr.s - L.len));
        }
      });
      tr.path = path;
      if (tr.stop) tr.stop = null;
    }
    return n;
  }

  deleteSeg(seg: Seg) {
    this.lastSeg = -1;
    this.trains.filter((t) => t.path.includes(seg.id)).forEach((t) => this.removeTrain(t));
    const a = this.nodes.get(seg.a)!,
      b = this.nodes.get(seg.b)!;
    a.outs = a.outs.filter((id) => id !== seg.id);
    b.ins = b.ins.filter((id) => id !== seg.id);
    this.segs.delete(seg.id);
    for (const n of [a, b])
      if (!n.ins.length && !n.outs.length) {
        this.nodes.delete(n.id);
        this.claims.delete(n.id);
      }
    this.changed();
  }

  clearTrack() {
    this.trains = [];
    this.nodes.clear();
    this.segs.clear();
    this.claims.clear();
    this.changed();
  }

  /** Stops a track polyline would make: closest point to each building in range. */
  private stopsFor(pts: number[]) {
    const out: { building: Building; i: number }[] = [];
    for (const b of this.buildings) {
      let bi = -1,
        bd = STOP_RANGE[b.kind];
      for (let i = 0; i < pts.length; i += 2) {
        const d = Math.hypot(pts[i] - b.x, pts[i + 1] - b.y);
        if (d <= bd) {
          bd = d;
          bi = i / 2;
        }
      }
      if (bi >= 0) out.push({ building: b, i: bi });
    }
    return out;
  }

  /** Track changed: recompute stations, re-plan trains, fix merge claims. */
  private changed() {
    for (const seg of this.segs.values()) {
      const pts = samplePoly(seg.p, LUT_N);
      seg.stops = this.stopsFor(pts)
        .map(({ building, i }) => {
          const s = Math.max(0.05, seg.lut[i]); // never exactly at the start, where an arriving train would skip it
          const [x, y] = bz(seg.p, i / LUT_N);
          return { s, building, x, y };
        })
        .sort((a, b) => a.s - b.s);
    }
    // when consecutive pieces both pass a building, the closest point is on one of them; the other
    // piece's "closest point" is just its end at the joint - drop that one so trains stop once
    const hasStop = (id: number, b: Building) => this.segs.get(id)!.stops.some((st) => st.building === b);
    const kept = new Map<number, Stop[]>();
    for (const seg of this.segs.values()) {
      const a = this.nodes.get(seg.a)!,
        z = this.nodes.get(seg.b)!;
      kept.set(seg.id, seg.stops.filter(
        (st) =>
          !(st.s < 0.5 && a.ins.some((id) => hasStop(id, st.building) && this.segs.get(id)!.stops.find((o) => o.building === st.building)!.s < this.segs.get(id)!.len - 0.5)) &&
          !(st.s > seg.len - 0.5 && z.outs.some((id) => hasStop(id, st.building))),
      ));
    }
    for (const [id, stops] of kept) this.segs.get(id)!.stops = stops;
    // junction geometry: branches leave/join side by side, so find where they're far enough apart
    this.waitAt.clear();
    this.clearAt.clear();
    const apart = (seg: Seg, s: number, others: number[]) => {
      const [x, y] = this.at(seg, s);
      return others.every((id) => polyDist(this.segs.get(id)!.poly, x, y) >= SIDE_CLEAR);
    };
    for (const n of this.nodes.values()) {
      if (n.ins.length > 1)
        for (const id of n.ins) {
          const seg = this.segs.get(id)!;
          let d = MIN_WAIT;
          while (d < seg.len && !apart(seg, seg.len - d, n.ins.filter((o) => o !== id))) d += 0.25;
          this.waitAt.set(id, d);
        }
      if (n.outs.length > 1)
        for (const id of n.outs) {
          const seg = this.segs.get(id)!;
          let d = MIN_CLEAR;
          while (d < seg.len && !apart(seg, d, n.outs.filter((o) => o !== id))) d += 0.25;
          this.clearAt.set(id, d);
        }
    }
    this.claims.clear();
    for (const t of this.trains) {
      t.plan = [];
      t.claims.clear();
      t.crossed.clear();
      t.stop = t.dwell > 0 ? t.stop : null;
      for (const n of this.zoneNodes(t)) if (!this.claims.has(n)) this.holdMerge(t, n);
    }
    this.version++;
  }

  isJunction(n: Node) {
    return n.ins.length > 1 || n.outs.length > 1;
  }

  /** Junctions a (stationary) train is inside the zone of: under its body, just behind its tail, or just ahead of its front. */
  private zoneNodes(t: Train): number[] {
    const body = this.bodyOf(t);
    const out = [...body.straddled];
    const tail = body.iv[body.iv.length - 1];
    const tseg = this.segs.get(tail.seg)!;
    if (tail.a < (this.clearAt.get(tseg.id) ?? MIN_CLEAR)) out.push(tseg.a);
    const fseg = this.segs.get(t.path[t.path.length - 1])!;
    const fnode = this.nodes.get(fseg.b)!;
    if (this.isJunction(fnode) && fseg.len - t.s < (this.waitAt.get(fseg.id) ?? MIN_WAIT)) out.push(fnode.id);
    return out.filter((n) => this.isJunction(this.nodes.get(n)!));
  }

  private holdMerge(t: Train, nodeId: number) {
    const n = this.nodes.get(nodeId);
    if (!n || !this.isJunction(n)) return;
    this.claims.set(nodeId, t.id);
    t.claims.add(nodeId);
    // only junctions behind the front count as passed; one just ahead is held until the train gets through it
    const front = this.segs.get(t.path[t.path.length - 1])!;
    if (front.b !== nodeId) t.crossed.add(nodeId);
  }

  stopBuildings(): Set<Building> {
    const s = new Set<Building>();
    for (const seg of this.segs.values()) for (const st of seg.stops) s.add(st.building);
    return s;
  }

  // ---- trains ----

  /** Where a train's body lies, walking back from the front; prunes its path to what it covers. */
  private bodyOf(t: Train): Body {
    const iv: Body["iv"] = [];
    const straddled: number[] = [];
    let rem = TRAIN_LEN,
      i = t.path.length - 1,
      hi = t.s;
    for (;;) {
      const seg = this.segs.get(t.path[i])!;
      if (hi - rem >= 0 || i === 0) {
        iv.push({ seg: seg.id, a: Math.max(0, hi - rem), b: hi });
        break;
      }
      iv.push({ seg: seg.id, a: 0, b: hi });
      rem -= hi;
      straddled.push(seg.a);
      i--;
      hi = this.segs.get(t.path[i])!.len;
    }
    if (i > 0) t.path = t.path.slice(i);
    return { iv, straddled };
  }

  /** Positions of a train's cars (center x, y, heading), front car first. */
  carPoses(path: number[], s: number): [number, number, number][] {
    const out: [number, number, number][] = [];
    for (let c = 0; c < CARS; c++) {
      let back = CAR_LEN / 2 + c * (CAR_LEN + CAR_GAP);
      let i = path.length - 1,
        pos = s;
      while (back > pos && i > 0) {
        back -= pos;
        i--;
        pos = this.segs.get(path[i])!.len;
      }
      const seg = this.segs.get(path[i])!;
      out.push(this.at(seg, Math.max(0, pos - back)));
    }
    return out;
  }

  planTrain(x: number, y: number, r: number): TrainPlan {
    const q = this.nearestSeg(x, y, r);
    const plan: TrainPlan = { ok: false, reason: "", path: [], s: 0 };
    if (!q) return (plan.reason = "Tap on a track to place a train"), plan;
    plan.path = [q.seg.id];
    plan.s = q.s;
    let rem = TRAIN_LEN - q.s,
      cur = q.seg;
    while (rem > 0) {
      const n = this.nodes.get(cur.a)!;
      if (!n.ins.length) return (plan.reason = "Not enough track behind this point"), plan;
      cur = this.segs.get(n.ins[0])!;
      plan.path.unshift(cur.id);
      rem -= cur.len;
    }
    const ghost = this.ghost(plan.path, plan.s);
    const body = this.bodyOf(ghost);
    for (const o of this.trains) {
      const ob = this.bodyOf(o);
      for (const a of body.iv)
        for (const b of ob.iv)
          if (a.seg === b.seg && a.a - HEADWAY < b.b && b.a < a.b + HEADWAY) return (plan.reason = "Too close to another train"), plan;
    }
    for (const n of this.zoneNodes(ghost)) if (this.claims.has(n)) return (plan.reason = "Too close to another train at a junction"), plan;
    // also keep clear of trains on other branches near a junction
    const mine = this.carPoses(ghost.path, ghost.s);
    for (const o of this.trains)
      for (const [ox, oy] of this.carPoses(o.path, o.s))
        for (const [x, y] of mine) if (Math.hypot(ox - x, oy - y) < CAR_LEN + 1) return (plan.reason = "Too close to another train"), plan;
    plan.path = ghost.path;
    plan.ok = true;
    return plan;
  }

  private ghost(path: number[], s: number): Train {
    return { id: -1, path: path.slice(), s, plan: [], cargo: 0, dwell: 0, stop: null, claims: new Set(), crossed: new Set(), color: 0 };
  }

  placeTrain(plan: TrainPlan): Train | null {
    if (!plan.ok) return null;
    const t = this.ghost(plan.path, plan.s);
    t.id = this.nextId++;
    t.color = TRAIN_COLORS[this.trains.length % TRAIN_COLORS.length];
    this.trains.push(t);
    for (const n of this.zoneNodes(t)) this.holdMerge(t, n);
    return t;
  }

  removeTrain(t: Train) {
    for (const n of t.claims) if (this.claims.get(n) === t.id) this.claims.delete(n);
    this.trains = this.trains.filter((x) => x !== t);
  }

  trainAt(x: number, y: number, r: number): Train | null {
    let best: Train | null = null,
      bd = r;
    for (const t of this.trains)
      for (const [cx, cy] of this.carPoses(t.path, t.s)) {
        const d = Math.hypot(cx - x, cy - y);
        if (d < bd) {
          bd = d;
          best = t;
        }
      }
    return best;
  }

  private nextSeg(t: Train, k: number): Seg | null {
    while (t.plan.length <= k) {
      const base = this.segs.get(t.plan.length ? t.plan[t.plan.length - 1] : t.path[t.path.length - 1])!;
      const node = this.nodes.get(base.b)!;
      if (!node.outs.length) return null;
      t.plan.push(node.outs[node.outs.length > 1 ? this.forkChoice(node) : 0]);
    }
    return this.segs.get(t.plan[k]) ?? null;
  }

  /** Which way a fork sends the next train: whichever side is furthest behind its share (no dice). */
  private forkChoice(n: Node): number {
    const share = n.split / 100;
    const total = n.sent[0] + n.sent[1] + 1;
    const i = share * total - n.sent[0] >= (1 - share) * total - n.sent[1] ? 0 : 1;
    n.sent[i]++;
    return i;
  }

  static readonly FORK_STEPS = [50, 60, 70, 80, 90, 100, 40, 30, 20, 10, 0];
  /** Tap on a fork: next ratio. */
  cycleFork(n: Node) {
    const steps = World.FORK_STEPS;
    n.split = steps[(steps.indexOf(n.split) + 1) % steps.length];
    n.sent = [0, 0];
    for (const t of this.trains) t.plan = []; // re-decide with the new ratio
    this.version++;
  }

  /** Mines: only with room to load. Warehouse: only with something to unload. */
  private wantsStop(t: Train, st: Stop) {
    return st.building.kind === "mine" ? t.cargo < CAPACITY : t.cargo > 0;
  }

  private moveTrain(t: Train, dt: number, bodies: Map<Train, Body>) {
    if (t.dwell > 0) {
      t.dwell -= dt;
      if (t.dwell <= 0) this.finishStop(t);
      return;
    }
    const want = TRAIN_SPEED * dt;
    let limit = want;
    let stopHit: { stop: Stop; d: number } | null = null;
    let seg = this.segs.get(t.path[t.path.length - 1])!;
    let s0 = t.s,
      dist = 0;
    for (let k = 0; k < 50; k++) {
      // other trains ahead on this segment
      for (const [o, body] of bodies) {
        if (o === t) continue;
        for (const iv of body.iv) {
          if (iv.seg !== seg.id || iv.b < s0 - 1e-9) continue;
          limit = Math.min(limit, iv.a <= s0 ? 0 : dist + iv.a - s0 - HEADWAY);
        }
      }
      // the next station we should stop at
      if (!stopHit)
        for (const st of seg.stops) {
          if (st.s <= s0 + 1e-6 || !this.wantsStop(t, st)) continue;
          const d = dist + st.s - s0;
          if (d <= limit) {
            stopHit = { stop: st, d };
            limit = d;
          }
          break;
        }
      const endDist = dist + seg.len - s0;
      const node = this.nodes.get(seg.b)!;
      const margin = this.isJunction(node) ? (this.waitAt.get(seg.id) ?? MIN_WAIT) : 0;
      if (endDist >= limit + Math.max(HEADWAY, margin)) break;
      if (this.isJunction(node)) {
        const holder = this.claims.get(node.id);
        if (holder !== undefined && holder !== t.id) limit = Math.min(limit, endDist - margin);
        else if (endDist - margin < limit) {
          this.claims.set(node.id, t.id);
          t.claims.add(node.id);
        }
      }
      if (!node.outs.length) {
        limit = Math.min(limit, endDist); // end of the line
        break;
      }
      const next = this.nextSeg(t, k);
      if (!next) break;
      dist = endDist;
      seg = next;
      s0 = 0;
    }
    limit = Math.max(0, limit);
    const arrive = stopHit !== null && limit >= stopHit.d - 1e-9;
    this.advance(t, limit);
    if (arrive) {
      t.dwell = DWELL;
      t.stop = stopHit!.stop;
    }
  }

  private advance(t: Train, d: number) {
    t.s += d;
    for (;;) {
      const seg = this.segs.get(t.path[t.path.length - 1])!;
      if (t.s <= seg.len + 1e-9) break;
      const next = t.plan.shift();
      if (next === undefined) {
        t.s = seg.len;
        break;
      }
      t.s -= seg.len;
      t.path.push(next);
      if (t.claims.has(seg.b)) t.crossed.add(seg.b);
    }
  }

  private finishStop(t: Train) {
    const st = t.stop;
    t.dwell = 0;
    t.stop = null;
    if (!st) return;
    const b = st.building;
    if (b.kind === "mine") {
      const take = Math.min(b.cargo, CAPACITY - t.cargo);
      b.cargo -= take;
      t.cargo += take;
    } else if (t.cargo > 0) {
      this.delivered += t.cargo;
      this.deliveredThisTick += t.cargo;
      t.cargo = 0;
    }
  }

  /**
   * Cargo delivered per tick: an exponential moving average with a time constant of RATE_TAU ticks
   * (each tick, the average moves 1/RATE_TAU of the way toward that tick's deliveries). Deliveries come in
   * lumps of up to 30, so a long memory keeps the number steady. For the first ticks the average is
   * rescaled so it doesn't start out dragged toward zero.
   */
  rate() {
    if (!this.emaTicks) return 0;
    return this.ema / (1 - Math.pow(1 - 1 / RATE_TAU, this.emaTicks));
  }

  /** Feed one tick's deliveries into the average. */
  recordTick(delivered: number) {
    this.ema += (delivered - this.ema) / RATE_TAU;
    this.emaTicks++;
  }

  step(dt: number) {
    this.time += dt;
    this.tickAcc += dt;
    while (this.tickAcc >= 1) {
      this.tickAcc -= 1;
      for (const m of this.mines) m.cargo = Math.min(MINE_CAP, m.cargo + 1);
      this.recordTick(this.deliveredThisTick);
      this.deliveredThisTick = 0;
      this.history.push(this.rate());
      if (this.history.length > HISTORY) this.history.shift();
    }
    const bodies = new Map<Train, Body>();
    for (const t of this.trains) bodies.set(t, this.bodyOf(t));
    for (const t of this.trains) {
      this.moveTrain(t, dt, bodies);
      const body = this.bodyOf(t);
      bodies.set(t, body);
      // let go of junctions the whole train has cleared
      const tail = body.iv[body.iv.length - 1];
      const tailStart = this.segs.get(tail.seg)!.a;
      for (const n of t.claims)
        if (t.crossed.has(n) && !body.straddled.includes(n) && (n !== tailStart || tail.a >= (this.clearAt.get(tail.seg) ?? MIN_CLEAR))) {
          if (this.claims.get(n) === t.id) this.claims.delete(n);
          t.claims.delete(n);
          t.crossed.delete(n);
        }
    }
  }

  // ---- save / load ----

  toJSON() {
    return {
      seed: this.seed,
      nextId: this.nextId,
      nodes: [...this.nodes.values()].map(({ id, x, y, dx, dy, split }) => ({ id, x, y, dx, dy, split })),
      segs: [...this.segs.values()].map(({ id, a, b, p }) => ({ id, a, b, p })),
      trains: this.trains.map(({ path, s, cargo, color }) => ({ path, s, cargo, color })),
      mines: this.mines.map((m) => m.cargo),
    };
  }

  static fromJSON(j: ReturnType<World["toJSON"]>): World {
    const w = new World(j.seed);
    for (const n of j.nodes) w.nodes.set(n.id, { ...n, split: n.split ?? 50, ins: [], outs: [], sent: [0, 0] });
    for (const s of j.segs) {
      const seg = w.makeSeg(s.a, s.b, s.p);
      seg.id = s.id;
      w.segs.set(seg.id, seg);
      w.nodes.get(s.a)!.outs.push(seg.id);
      w.nodes.get(s.b)!.ins.push(seg.id);
    }
    w.nextId = j.nextId;
    j.mines.forEach((c, i) => w.mines[i] && (w.mines[i].cargo = c));
    for (const t of j.trains) {
      const tr = w.ghost(t.path, t.s);
      tr.id = w.nextId++;
      tr.cargo = t.cargo;
      tr.color = t.color;
      w.trains.push(tr);
    }
    w.changed();
    return w;
  }
}
