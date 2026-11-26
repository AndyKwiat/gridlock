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
