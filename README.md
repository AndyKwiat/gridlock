# Gridlock Rail

A small train-network game (Bun + Vite + three.js, 2D top-down). Live at https://gridlock.akwiat.com.

**The game:** mines around the map produce cargo; one warehouse sits in the middle. Lay one-way track, put trains on
it, and get as much cargo to the warehouse as you can. Trains have no brains: they follow the track and split at forks by the ratio you set, so the layout is
everything.

- **Track** (drag): curves are Bezier pieces. Start or end near existing track to join it; it snaps to track
  ends, and starting partway along a track makes a fork (max 2 ways), ending on one makes a merge (max 2 in).
  Track is one-way (flowing arrows show the direction). Joins against the direction, crossings without a
  junction, track on top of/right next to other track, and track through buildings are refused, with the reason
  shown. Track passing near a mine or the warehouse makes a **stop** (yellow ring while you drag; a green ring and
  a platform once built).
- **Forks**: tap one to cycle how trains split: 50/50, 60/40 … 100/0, then 40/60 … 0/100. No dice: trains are
  dealt out to keep the ratio exact, so a 50/50 fork strictly alternates. Each branch shows its share.
- **Smooth lines**: when you extend the end of the piece you just laid (no joins there), that piece is re-curved
  so the line flows into the new one (the preview shows it) instead of making S-bends.
- **Train** (tap a track): places a 3-car train with its front at that point. Trains never collide: they keep a
  gap behind the train ahead and take turns through junctions. A dead end stops a train for good.
- **Cargo:** mines make 1 cargo per tick, up to 30. A train holds 30 (10 per car). Trains stop at mines when they have room
  (and take what they can; a full train rolls through) and at the warehouse only when carrying something. Each stop takes 2 ticks.
- **Speed:** pause to 10× (1 tick = 1 s at 1×). The panel shows cargo delivered per tick (an exponential moving average
  with a ~50-tick time constant, so the lumps of 30 per train even out) and a 600-tick graph of it; dashed lines mark when you changed track or trains.
- Your map is saved in the browser. Pinch or scroll to zoom; two fingers or right-drag to pan.

```
bun install
bun run dev      # http://127.0.0.1:5173
bun test         # track rules + train collision tests (incl. random networks)
./deploy.sh      # build + radify deploy gridlock dist
```

Code: `src/rail.ts` (track graph + simulation, no rendering), `src/main.ts` (three.js rendering + UI).
