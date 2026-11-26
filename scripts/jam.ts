import { Sim, SIZE, STEPS_PER_TICK } from "../src/sim";
const sim = new Sim();
sim.addCars(Number(process.argv[2] ?? 200));
for (let i = 0; i < 600 * STEPS_PER_TICK; i++) sim.tick();
const xy = (c: number) => c < 0 ? "G" : `${c % SIZE},${Math.floor(c / SIZE)}`;
const desc = (id: number) => {
  const c = sim.carById.get(id)!;
  const e = c.route[c.ri];
  const cells = c.path.length ? c.path : e.cells;
  const bl = new Set<number>();
  for (const x of cells) if (x >= 0) { if (sim.occ[x] > 0 && sim.occ[x] !== id) bl.add(sim.occ[x]); if (sim.resv[x] > 0 && sim.resv[x] !== id) bl.add(sim.resv[x]); }
  if (!c.path.length && e?.kind === 0 && sim.keepClear[e.cells[0]]) { const n2 = c.route[c.ri+1]; if (n2) { const o = sim.occ[n2.cells[0]], r = sim.resv[n2.cells[0]]; if (o > 0) bl.add(o); if (r > 0) bl.add(r); } }
  return { id, at: xy(c.cell), st: c.state, wait: c.waitSteps, path: c.path.map(xy), kind: e?.kind, turn: e?.turn, cells: e?.cells.map(xy), bl: [...bl], yld: e?.yieldCells.filter(x => sim.occ[x] > 0).map(x => sim.occ[x]) };
};
// follow chain from first stuck car
const start = sim.cars.find(c => c.state === "driving" && c.waitSteps > 100);
let id = start!.id; const seen = new Set<number>();
while (!seen.has(id)) { seen.add(id); const d = desc(id); console.log(JSON.stringify(d)); if (!d.bl.length) break; id = d.bl[0]; }
