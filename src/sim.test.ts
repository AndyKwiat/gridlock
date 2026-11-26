import { expect, test } from "bun:test";
import { Sim, STEPS_PER_TICK } from "./sim";

function invariants(sim: Sim) {
  const seen = new Set<number>();
  for (const c of sim.cars) {
    if (c.cell < 0) continue;
    expect(seen.has(c.cell)).toBe(false);
    seen.add(c.cell);
    expect(sim.occ[c.cell]).toBe(c.id);
  }
  let occupied = 0;
  for (let i = 0; i < sim.occ.length; i++) if (sim.occ[i] !== -1) occupied++;
  expect(occupied).toBe(seen.size);
}

for (const n of [50, 150, 200, 400]) {
  test(`${n} cars keep flowing without collisions`, () => {
    const sim = new Sim();
    sim.addCars(n);
    let lastTrips = 0;
    for (let t = 1; t <= 600; t++) {
      for (let s = 0; s < STEPS_PER_TICK; s++) sim.tick();
      if (t % 50 === 0) {
        invariants(sim);
        if (t >= 150) {
          expect(sim.trips).toBeGreaterThan(lastTrips); // not deadlocked
          lastTrips = sim.trips;
        }
      }
    }
    const st = sim.stats();
    console.log(n, JSON.stringify({ ...st, avgTrip: st.avgTrip.toFixed(1), tripsPerMin: st.tripsPerMin.toFixed(1) }));
  });
}

test("add and remove cars", () => {
  const sim = new Sim();
  sim.addCars(100);
  for (let i = 0; i < 300; i++) sim.tick();
  sim.removeCars(60);
  expect(sim.cars.length).toBe(40);
  for (let i = 0; i < 300; i++) sim.tick();
  invariants(sim);
  sim.removeCars(1000);
  expect(sim.cars.length).toBe(0);
  expect([...sim.resv].every((v) => v === -1)).toBe(true);
});

for (const ban of ["noLeft", "noRight"] as const) {
  test(`${ban} everywhere: cars route around it and keep flowing`, () => {
    const sim = new Sim();
    for (const l of sim.lights) l[ban] = true;
    sim.addCars(300);
    let lastTrips = 0;
    for (let t = 1; t <= 600; t++) {
      for (let s = 0; s < STEPS_PER_TICK; s++) sim.tick();
      if (t % 50 === 0) {
        invariants(sim);
        if (t >= 150) {
          expect(sim.trips).toBeGreaterThan(lastTrips);
          lastTrips = sim.trips;
        }
      }
    }
    console.log(ban, "trips", sim.trips, "banned turns taken", sim.bannedTaken);
    expect(sim.bannedTaken).toBe(0);
  });
}

test("banning a turn mid-run reroutes cars already planning it", () => {
  const sim = new Sim();
  sim.addCars(200);
  for (let i = 0; i < 300; i++) sim.tick();
  sim.bannedTaken = 0;
  for (const l of sim.lights) l.noLeft = l.noRight = false;
  const center = sim.lights[14];
  center.noLeft = center.noRight = true;
  for (let i = 0; i < 900; i++) sim.tick();
  expect(sim.bannedTaken).toBe(0);
});

test("mean speed metric and history", () => {
  const sim = new Sim();
  sim.addCars(100);
  for (let i = 0; i < 300 * STEPS_PER_TICK; i++) sim.tick();
  const m = sim.meanSpeed()!;
  expect(m).toBeGreaterThan(0);
  expect(m).toBeLessThan(20.1); // free-flow max: 3 cells/tick = 20 blocks/min
  expect(sim.speedHistory.length).toBe(200);
  expect(sim.speedHistory.every((v) => v > 0)).toBe(true);
  console.log("mean speed", m.toFixed(2), "blocks/min");
});

test("no left turns out of garages", () => {
  const sim = new Sim();
  sim.addCars(200);
  for (let i = 0; i < 100; i++) sim.tick();
  sim.noLeftOut = true; // switched on mid-run: queued cars must re-plan
  let leftOuts = 0;
  for (let i = 0; i < 1500; i++) {
    const queued = new Set(sim.cars.filter((c) => c.state === "queued").map((c) => c.id));
    sim.tick();
    for (const c of sim.cars) if (queued.has(c.id) && c.state === "driving" && c.route[0].turn === 1) leftOuts++;
  }
  expect(leftOuts).toBe(0);
  expect(sim.trips).toBeGreaterThan(300);
});

test("smart routing learns delays from what cars report", () => {
  const sim = new Sim();
  sim.addCars(300);
  for (let i = 0; i < 600; i++) sim.tick();
  let slower = 0;
  for (let i = 0; i < sim.est.length; i++) if (sim.est[i] > sim.free[i] + 1) slower++;
  expect(slower).toBeGreaterThan(20); // red lights and queues show up as learned delay
});
