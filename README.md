# Gridlock

A small traffic-light timing game (Bun + Vite + three.js, 2D top-down).

![Gridlock: 450 cars on a 5×5 city grid, with one intersection selected in the light-timing panel](docs/screenshot.png)

**The game:** a city full of cars shuttles between parking garages, and the only thing you control is the
traffic lights. Tune each intersection's cycle length and when its green and red phases start, and ban left or
right turns where they clog things up. The goal is to keep traffic moving: more trips per minute, shorter trips
and fewer cars stuck in queues, especially in the busy middle of town. Get it wrong and the city locks up.

A 5×5 grid of city blocks; each block is a parking garage with an entrance in the middle of each side. Cars
drive (450 at start) between random garages, park for 5 ticks, then leave for another. Roads have one lane each way
(right-hand traffic). Cars stop for cars ahead, obey the lights, yield on left turns, turn right on red after a
stop, clear left turns on yellow, never block the box, and show turn signals. You control the lights.

- **Cars**: add/remove instantly. Each garage entrance has its own exit queue.
- **Smart routing** (on by default): cars share a road memory. Every car reports how long each stretch of road,
  turn and garage exit took it (waiting included); the group keeps a moving average that slowly fades back to
  free flow, and new trips are planned with it (plus how many cars are already queued at each garage exit).
  *Show learned delays* paints that memory on the map. `bun scripts/compare.ts 200 mixed` compares it with
  static routing (with random light timings: ~+30% trips/min at 200 cars, ~+15% at 450; little difference with
  the uniform default lights, where the static shortest paths are already about as good).
- **No left turns out of garages**: optional global rule.
- **Speed**: pause to 10× (1 tick = 1 s at 1×).
- **Lights**: tap an intersection (shift-click / multi-select for several). *Cycle length* is 10–60 ticks; the
  two-knob slider sets where in the cycle the N–S lights turn green and red. E–W gets the rest of the cycle;
  the last tick of each green is yellow. The white line is the current point in the cycle.
- **Turn bans**: per intersection, “No left turns” / “No right turns”. Cars plan routes around banned turns and
  reroute at the stop line if a ban appears mid-trip (only if there's truly no other way do they take it).
- Intersections tint orange where cars queue; garage roofs get lighter as they fill.
- **Mean car speed**: straight-line distance between the garage entrances a car left and arrived at ÷ trip time,
  averaged over trips finished in the last 50 ticks (blocks/min). The graph shows it for the last 200 ticks (holding
  the last value when no trip finished); dashed lines mark when you changed something, so you can see if it helped.

```
bun install
bun run dev      # http://127.0.0.1:5173
bun test         # simulation invariants (no collisions, no deadlock)
./deploy.sh      # build + radify deploy gridlock dist
```

Code: `src/sim.ts` (cell-based simulation, no rendering), `src/main.ts` (three.js rendering + UI).
`bun scripts/jam.ts 300` prints the chain of blocked cars after a run, for debugging jams.
