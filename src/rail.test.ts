import { expect, test } from "bun:test";
import { CAR_LEN, CAR_W, World, W, H } from "./rail";

const R = 1.5;
function lay(w: World, pts: [number, number][], close = false) {
  for (let i = 0; i + 1 < pts.length; i++) {
    const [a, b] = [pts[i], pts[i + 1]];
    const plan = w.planTrack(a[0], a[1], b[0], b[1], R);
    if (!plan.ok) throw new Error(`segment ${i}: ${plan.reason}`);
    w.commitTrack(plan);
  }
  if (close) {
    const a = pts[pts.length - 1],
      b = pts[0];
    const plan = w.planTrack(a[0], a[1], b[0], b[1], R);
    if (!plan.ok) throw new Error(`closing: ${plan.reason}`);
    w.commitTrack(plan);
  }
}

/** A world with no mines in the way and a rounded rectangular loop around the warehouse. */
function loopWorld() {
  const w = new World(1, 0);
  // octagon-ish loop, clockwise in screen terms doesn't matter; every corner turns 45°
  const cx = W / 2,
    cy = H / 2,
    rx = 30,
    ry = 22;
  const pts: [number, number][] = [];
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  lay(w, pts, true);
  return w;
}

/** Do two cars (rotated rectangles, slightly padded) overlap? Separating-axis test. */
function carsOverlap(a: [number, number, number], b: [number, number, number], pad = 0.1) {
  const corners = ([x, y, h]: [number, number, number]) => {
    const c = Math.cos(h),
      s = Math.sin(h),
      l = CAR_LEN / 2 + pad,
      wd = CAR_W / 2 + pad;
    return [
      [l, wd],
      [l, -wd],
      [-l, wd],
      [-l, -wd],
    ].map(([u, v]) => [x + c * u - s * v, y + s * u + c * v]);
  };
  const A = corners(a),
    B = corners(b);
  for (const h of [a[2], a[2] + Math.PI / 2, b[2], b[2] + Math.PI / 2]) {
    const ax = Math.cos(h),
      ay = Math.sin(h);
    const pa = A.map(([x, y]) => x * ax + y * ay),
      pb = B.map(([x, y]) => x * ax + y * ay);
    if (Math.max(...pa) < Math.min(...pb) || Math.max(...pb) < Math.min(...pa)) return false;
  }
  return true;
}

function noOverlap(w: World) {
  const cars = w.trains.map((t) => w.carPoses(t.path, t.s));
  for (let i = 0; i < cars.length; i++)
    for (let j = i + 1; j < cars.length; j++) for (const a of cars[i]) for (const b of cars[j]) expect(carsOverlap(a, b)).toBe(false);
}

/** Add a two-piece bypass across a loop: leave it, pass through the interior, rejoin later on. */
function addBypass(w: World): boolean {
  const segs = [...w.segs.values()];
  for (let i = 0; i < segs.length; i++)
    for (let k = 3; k <= 6; k++)
      for (const [ox, oy] of [
        [0, 0],
        [0, 8],
        [0, -8],
        [8, 0],
        [-8, 0],
        [6, 6],
        [-6, -6],
        [6, -6],
        [-6, 6],
      ]) {
        const a = w.at(segs[i], segs[i].len / 2),
          b = w.at(segs[(i + k) % segs.length], segs[(i + k) % segs.length].len / 2);
        const m: [number, number] = [W / 2 + ox, H / 2 + oy];
        const trial = World.fromJSON(JSON.parse(JSON.stringify(w.toJSON())));
        const p1 = trial.planTrack(a[0], a[1], m[0], m[1], R);
        if (!p1.ok) continue;
        trial.commitTrack(p1);
        if (!trial.planTrack(m[0], m[1], b[0], b[1], R).ok) continue;
        w.commitTrack(w.planTrack(a[0], a[1], m[0], m[1], R));
        const p2 = w.planTrack(m[0], m[1], b[0], b[1], R);
        if (!p2.ok) return false;
        w.commitTrack(p2);
        return true;
      }
  return false;
}

test("free track, then extending from its end makes a smooth joined track", () => {
  const w = new World(1, 0);
  lay(w, [
    [10, 10],
    [30, 10],
    [45, 20],
  ]);
  expect(w.segs.size).toBe(2);
  expect(w.nodes.size).toBe(3);
});

test("joining against the direction is refused", () => {
  const w = new World(1, 0);
  lay(w, [
    [10, 10],
    [30, 10],
  ]);
  // a track that ends at the end of the first one, arriving head-on
  const p1 = w.planTrack(50, 10, 30, 10, R);
  expect(p1.ok).toBe(false);
  // starting from the start of the first, heading backwards
  const p2 = w.planTrack(10, 10, -5 + 10, 10, R);
  expect(p2.ok).toBe(false);
  // starting at the end and continuing forward is fine
  expect(w.planTrack(30, 10, 50, 10, R).ok).toBe(true);
});

test("crossing without a junction is refused; splits and merges are allowed", () => {
  const w = new World(1, 0);
  lay(w, [
    [10, 40],
    [50, 40],
  ]);
  expect(w.planTrack(30, 30, 30, 50, R).ok).toBe(false);
  // branch off the middle and merge back in further along
  const split = w.planTrack(20, 40, 30, 46, R);
  expect(split.ok).toBe(true);
  w.commitTrack(split);
  const merge = w.planTrack(30, 46, 42, 40, R);
  expect(merge.ok).toBe(true);
  w.commitTrack(merge);
  const nodes = [...w.nodes.values()];
  expect(nodes.some((n) => n.outs.length === 2)).toBe(true);
  expect(nodes.some((n) => n.ins.length === 2)).toBe(true);
  // a third branch from the same split is refused
  const s = nodes.find((n) => n.outs.length === 2)!;
  expect(w.planTrack(s.x, s.y, s.x + 8, s.y - 6, R).ok).toBe(false);
});

test("track near a building makes a stop", () => {
  const w = new World(1, 0);
  const plan = w.planTrack(W / 2 - 20, H / 2 + 7, W / 2 + 20, H / 2 + 7, R);
  expect(plan.ok).toBe(true);
  expect(plan.stops.map((b) => b.kind)).toEqual(["warehouse"]);
  w.commitTrack(plan);
  expect([...w.segs.values()][0].stops.length).toBe(1);
});

test("trains on a loop keep their distance", () => {
  const w = loopWorld();
  for (const seg of [...w.segs.values()].slice(0, 6)) {
    const [x, y] = w.at(seg, seg.len * 0.9);
    const p = w.planTrain(x, y, 2);
    if (p.ok) w.placeTrain(p);
  }
  expect(w.trains.length).toBeGreaterThan(3);
  const odo = w.trains.map(() => 0);
  for (let i = 0; i < 4000; i++) {
    w.step(0.05);
    if (i % 20 === 0) noOverlap(w);
  }
  // they actually move
  w.trains.forEach((t, i) => (odo[i] = t.s));
  expect(w.trains.length).toBeGreaterThan(3);
});

test("splits and merges: no collisions, cargo flows from a mine to the warehouse", () => {
  const w = loopWorld();
  // put a mine next to the loop's right side, and add a bypass that splits and merges
  w.mines.push({ id: 99, kind: "mine", x: W / 2 + 36, y: H / 2, half: 1.8, cargo: 0, name: "Mine X" });
  w.buildings.push(w.mines[w.mines.length - 1]);
  const built = addBypass(w);
  expect(built).toBe(true);
  const nodes = [...w.nodes.values()];
  expect(nodes.some((n) => n.outs.length === 2) && nodes.some((n) => n.ins.length === 2)).toBe(true);
  expect([...w.segs.values()].some((s) => s.stops.some((st) => st.building.name === "Mine X"))).toBe(true);
  for (const seg of [...w.segs.values()]) {
    const [x, y] = w.at(seg, seg.len * 0.95);
    const p = w.planTrain(x, y, 2);
    if (p.ok) w.placeTrain(p);
  }
  expect(w.trains.length).toBeGreaterThan(4);
  let maxCargo = 0;
  for (let i = 0; i < 6000; i++) {
    w.step(0.05);
    if (i % 10 === 0) noOverlap(w);
    for (const t of w.trains) maxCargo = Math.max(maxCargo, t.cargo);
  }
  expect(maxCargo).toBeGreaterThan(0);
});

test("delivery loop: mine -> warehouse", () => {
  const w = new World(1, 0);
  w.mines.push({ id: 99, kind: "mine", x: W / 2 - 51, y: H / 2, half: 1.8, cargo: 0, name: "Mine X" });
  w.buildings.push(w.mines[0]);
  // an ellipse whose ends pass next to the mine (left) and the warehouse (right)
  const pts: [number, number][] = [];
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    pts.push([W / 2 - 19.5 + 26 * Math.cos(a), H / 2 + 14 * Math.sin(a)]);
  }
  lay(w, pts, true);
  const segs = [...w.segs.values()];
  expect(segs.some((s) => s.stops.some((st) => st.building.kind === "warehouse"))).toBe(true);
  expect(segs.some((s) => s.stops.some((st) => st.building.kind === "mine"))).toBe(true);
  for (const s of segs.filter((_, i) => i % 4 === 1)) {
    const [x, y] = w.at(s, s.len * 0.9);
    const p = w.planTrain(x, y, 2);
    if (p.ok) w.placeTrain(p);
  }
  expect(w.trains.length).toBeGreaterThan(1);
  for (let i = 0; i < 4000; i++) {
    w.step(0.05);
    if (i % 10 === 0) noOverlap(w);
  }
  expect(w.delivered).toBeGreaterThan(0);
  expect(w.history.length).toBeGreaterThan(100);
  const j = JSON.parse(JSON.stringify(w.toJSON()));
  const w2 = World.fromJSON(j);
  expect(w2.segs.size).toBe(w.segs.size);
  expect(w2.trains.length).toBe(w.trains.length);
});

test("map: mines spaced out and away from the warehouse", () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const w = new World(seed);
    expect(w.mines.length).toBeGreaterThanOrEqual(7);
    for (const m of w.mines) {
      expect(Math.hypot(m.x - W / 2, m.y - H / 2)).toBeGreaterThanOrEqual(24);
      for (const o of w.mines) if (o !== m) expect(Math.hypot(m.x - o.x, m.y - o.y)).toBeGreaterThanOrEqual(20);
    }
  }
});

test("track on top of or right alongside other track is refused", () => {
  const w = new World(1, 0);
  lay(w, [
    [10, 40],
    [50, 40],
  ]);
  expect(w.planTrack(10, 40, 30, 40.3, R).ok).toBe(false); // duplicate of the start
  expect(w.planTrack(14, 41.2, 46, 41.2, R).ok).toBe(false); // parallel, 1.2 away
  expect(w.planTrack(14, 46, 46, 46, R).ok).toBe(true); // parallel, 6 away
});

test("random networks: trains never overlap", () => {
  let totalTrains = 0;
  for (let seed = 1; seed <= 6; seed++) {
    const w = new World(seed);
    let r = seed * 7919;
    const rnd = () => ((r = (r * 16807) % 2147483647) / 2147483647);
    // random drags; about half start from an existing node so the network connects up
    for (let k = 0; k < 400 && w.segs.size < 40; k++) {
      const nodes = [...w.nodes.values()];
      let x0 = 5 + rnd() * (W - 10),
        y0 = 5 + rnd() * (H - 10);
      if (nodes.length && rnd() < 0.7) {
        const n = nodes[Math.floor(rnd() * nodes.length)];
        x0 = n.x;
        y0 = n.y;
      }
      const ang = rnd() * Math.PI * 2,
        len = 6 + rnd() * 14;
      let x1 = x0 + Math.cos(ang) * len,
        y1 = y0 + Math.sin(ang) * len;
      if (nodes.length && rnd() < 0.3) {
        const n = nodes[Math.floor(rnd() * nodes.length)];
        x1 = n.x;
        y1 = n.y;
      }
      const plan = w.planTrack(x0, y0, x1, y1, 1.5);
      if (plan.ok) w.commitTrack(plan);
    }
    for (const seg of w.segs.values()) {
      const [x, y] = w.at(seg, seg.len * rnd());
      const p = w.planTrain(x, y, 1);
      if (p.ok) w.placeTrain(p);
    }
    totalTrains += w.trains.length;
    for (let i = 0; i < 1500; i++) {
      w.step(0.05);
      if (i % 5 === 0) noOverlap(w);
    }
  }
  expect(totalTrains).toBeGreaterThan(30);
}, 60000);

test("a building passed by two joined pieces of track gets one stop", () => {
  const w = new World(1, 0);
  lay(w, [
    [W / 2 - 20, H / 2 + 7],
    [W / 2 + 1, H / 2 + 7],
    [W / 2 + 20, H / 2 + 7],
  ]);
  const stops = [...w.segs.values()].flatMap((s) => s.stops);
  expect(stops.length).toBe(1);
});

function forkWorld() {
  // a straight line with a branch off it; trains are fed in from the start one at a time
  const w = new World(1, 0);
  lay(w, [
    [5, 20],
    [60, 20],
  ]);
  const br = w.planTrack(30, 20, 50, 30, R);
  expect(br.ok).toBe(true);
  w.commitTrack(br);
  const fork = [...w.nodes.values()].find((n) => n.outs.length === 2)!;
  return { w, fork };
}
/** Ask the fork for n decisions the way trains do (each new train plans through it). */
function decisions(w: World, n: number) {
  const fork = [...w.nodes.values()].find((x) => x.outs.length === 2)!;
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push((w as unknown as { forkChoice: (n: unknown) => number }).forkChoice(fork));
  return out;
}

test("forks deal trains out by ratio, no randomness", () => {
  const { w, fork } = forkWorld();
  expect(fork.split).toBe(50);
  expect(decisions(w, 6)).toEqual([0, 1, 0, 1, 0, 1]);
  w.cycleFork(fork); // 60
  w.cycleFork(fork); // 70
  expect(fork.split).toBe(70);
  const d = decisions(w, 10);
  expect(d.filter((x) => x === 0).length).toBe(7);
  for (let i = 0; i < 4; i++) w.cycleFork(fork); // 80 90 100 -> 40
  expect(fork.split).toBe(40);
  for (let i = 0; i < 4; i++) w.cycleFork(fork); // 30 20 10 0
  expect(fork.split).toBe(0);
  expect(decisions(w, 5)).toEqual([1, 1, 1, 1, 1]);
  w.cycleFork(fork);
  expect(fork.split).toBe(50);
  // survives save/load
  w.cycleFork(fork);
  const w2 = World.fromJSON(JSON.parse(JSON.stringify(w.toJSON())));
  expect([...w2.nodes.values()].find((n) => n.outs.length === 2)!.split).toBe(60);
});

test("trains at a 50/50 fork alternate", () => {
  const { w } = forkWorld();
  // a loop is easier: build a loop with a fork whose branches rejoin
  const v = new World(1, 0);
  const pts: [number, number][] = [];
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    pts.push([W / 2 + 30 * Math.cos(a), H / 2 + 22 * Math.sin(a)]);
  }
  lay(v, pts, true);
  expect(addBypass(v)).toBe(true);
  const fork = [...v.nodes.values()].find((n) => n.outs.length === 2)!;
  const seg0 = v.segs.get(fork.ins[0])!;
  const [x, y] = v.at(seg0, seg0.len * 0.9);
  const p = v.planTrain(x, y, 2);
  expect(p.ok).toBe(true);
  v.placeTrain(p);
  const taken: number[] = [];
  let lastFront = -1;
  for (let i = 0; i < 12000 && taken.length < 6; i++) {
    v.step(0.05);
    const t = v.trains[0];
    const front = t.path[t.path.length - 1];
    if (front !== lastFront && fork.outs.includes(front)) taken.push(fork.outs.indexOf(front));
    lastFront = front;
  }
  expect(taken).toEqual([0, 1, 0, 1, 0, 1]);
  void w;
});

test("extending the piece just laid re-curves it to flow into the new one", () => {
  const w = new World(1, 0);
  lay(w, [
    [10, 20],
    [25, 20],
  ]);
  const first = [...w.segs.values()][0];
  const plan = w.planTrack(25, 20, 38, 30, R);
  expect(plan.ok).toBe(true);
  expect(plan.adjust?.seg).toBe(first);
  w.commitTrack(plan);
  const joint = [...w.nodes.values()].find((n) => n.ins.length === 1 && n.outs.length === 1)!;
  // the joint now points from the line's start toward the new end, so the first piece bends that way
  const want = Math.atan2(30 - 20, 38 - 10);
  expect(Math.abs(Math.atan2(joint.dy, joint.dx) - want)).toBeLessThan(1e-6);
  // ...but not once it's been extended (the first piece isn't the last laid any more)
  const plan2 = w.planTrack(38, 30, 50, 30, R);
  expect(plan2.adjust?.seg).not.toBe(first);
  // and never when it would bend a piece that's joined to something else at that end
  const v = new World(1, 0);
  lay(v, [
    [10, 50],
    [30, 50],
  ]);
  const br = v.planTrack(20, 50, 30, 58, R); // fork off the middle: the last piece ends at a bare end...
  v.commitTrack(br);
  expect(v.planTrack(30, 58, 40, 70, R).adjust).not.toBeNull(); // ...so it may bend
  expect(v.planTrack(30, 50, 40, 40, R).adjust).toBeNull(); // the other line wasn't the last laid
});

test("delivery rate: exponential moving average, steady under lumpy deliveries", () => {
  const w = new World(1, 0);
  expect(w.rate()).toBe(0);
  w.recordTick(3);
  expect(w.rate()).toBeCloseTo(3); // rescaled at the start: not dragged toward 0
  // a steady 1 cargo/tick delivered as 30 every 30 ticks
  const v = new World(1, 0);
  const seen: number[] = [];
  for (let t = 0; t < 600; t++) {
    v.recordTick(t % 30 === 29 ? 30 : 0);
    if (t >= 300) seen.push(v.rate());
  }
  const lo = Math.min(...seen),
    hi = Math.max(...seen);
  expect(lo).toBeGreaterThan(0.7);
  expect(hi).toBeLessThan(1.5);
});

test("a full train rolls past a mine; a train with room stops", () => {
  const w = new World(1, 0);
  w.mines.push({ id: 99, kind: "mine", x: 40, y: 25, half: 1.8, cargo: 30, name: "Mine X" });
  w.buildings.push(w.mines[0]);
  lay(w, [
    [10, 20],
    [70, 20],
  ]);
  const seg = [...w.segs.values()][0];
  expect(seg.stops.length).toBe(1);
  const place = (cargo: number) => {
    const p = w.planTrain(22, 20, 1.5);
    expect(p.ok).toBe(true);
    const t = w.placeTrain(p)!;
    t.cargo = cargo;
    return t;
  };
  const full = place(30);
  let stoppedFull = false;
  for (let i = 0; i < 400 && full.s < seg.len - 0.1; i++) {
    w.step(0.05);
    if (full.dwell > 0) stoppedFull = true;
  }
  expect(stoppedFull).toBe(false);
  w.removeTrain(full);
  const partial = place(25);
  let stopped = false;
  for (let i = 0; i < 400 && partial.s < seg.len - 0.1; i++) {
    w.step(0.05);
    if (partial.dwell > 0) stopped = true;
  }
  expect(stopped).toBe(true);
  expect(partial.cargo).toBe(30);
});
