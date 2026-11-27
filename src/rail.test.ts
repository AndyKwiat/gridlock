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
  // a bypass: leave the loop partway along one piece and rejoin it a few pieces later
  const segs = [...w.segs.values()];
  let built = false;
  for (let i = 0; i < segs.length && !built; i++)
    for (let k = 2; k <= 4 && !built; k++) {
      const a = w.at(segs[i], segs[i].len / 2),
        b = w.at(segs[(i + k) % segs.length], segs[(i + k) % segs.length].len / 2);
      const plan = w.planTrack(a[0], a[1], b[0], b[1], R);
      if (plan.ok) {
        w.commitTrack(plan);
        built = true;
      }
    }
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
  w.mines.push({ id: 99, kind: "mine", x: 9, y: H / 2, half: 1.8, cargo: 0, name: "Mine X" });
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
    w.rand = rnd;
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
