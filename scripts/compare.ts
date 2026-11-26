// Compare smart routing (shared road memory) with static routing.
// usage: bun scripts/compare.ts [cars] [mixed]   ("mixed" = random per-intersection light timings)
import { Sim, STEPS_PER_TICK } from "../src/sim";
const n = Number(process.argv[2] ?? 450);
const mixed = process.argv[3] === "mixed";
for (const smart of [false, true]) {
  let sp = 0,
    trips = 0;
  const runs = 5;
  for (let r = 0; r < runs; r++) {
    const sim = new Sim();
    sim.smart = smart;
    if (mixed) {
      let seed = 7 + r;
      const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      for (const l of sim.lights) {
        l.cycle = 20 + Math.floor(rnd() * 40);
        l.g = 0;
        l.r = Math.max(3, Math.min(l.cycle - 3, Math.floor(l.cycle * (0.15 + rnd() * 0.7))));
      }
    }
    sim.addCars(n);
    for (let i = 0; i < 200 * STEPS_PER_TICK; i++) sim.tick();
    const t0 = sim.trips;
    let acc = 0;
    for (let t = 0; t < 600; t++) {
      for (let i = 0; i < STEPS_PER_TICK; i++) sim.tick();
      acc += sim.lastSpeed ?? 0;
    }
    sp += acc / 600;
    trips += sim.trips - t0;
  }
  console.log(`${n} cars${mixed ? " mixed lights" : ""} ${smart ? "smart " : "static"}: mean speed ${(sp / runs).toFixed(2)} blocks/min, trips/min ${(trips / runs / 10).toFixed(0)}`);
}
