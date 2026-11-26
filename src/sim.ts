// Gridlock traffic simulation (no rendering).
//
// The city is a grid of cells. Blocks are L×L cells; between them run 2-cell-wide
// roads (one lane each way, right-hand traffic). Where roads cross is a 2×2
// intersection. Each block is a parking garage with an entrance at the midpoint
// of each side.
//
// Cars move one cell per step (STEPS_PER_TICK steps = one game tick). A cell holds
// at most one car. Multi-cell maneuvers (crossing an intersection, turning into
// or out of a garage) reserve every cell they need, including the exit cell,
// before they start, so cars never collide and never block the box.

export const N = 5; // blocks per side
export const L = 7; // block size in cells (odd, so there is a true midpoint)
export const P = L + 2; // pitch: block + road
export const SIZE = N * P + 2; // cells per side (roads on the perimeter too)
export const NI = N + 1; // intersections per side
export const STEPS_PER_TICK = 3;
export const PARK_TICKS = 5;
export const YELLOW_TICKS = 1;
export const SPEED_WINDOW = 50; // ticks averaged for the mean-speed metric
export const SPEED_HISTORY = 200; // ticks shown in the speed graph
const LEARN_RATE = 0.1; // weight of each new report in the shared estimate
const MEMORY_DECAY = 0.998; // per tick, toward free flow (half-life ≈ 350 ticks)
const LEARNED_WEIGHT = 0.5; // how much of the learned delay goes into route costs
const REROUTE_STEPS = 8 * STEPS_PER_TICK; // how long a car waits behind a jam before trying another way

// Directions: 0=E 1=N 2=W 3=S (y is up)
export const DX = [1, 0, -1, 0];
export const DY = [0, 1, 0, -1];
export const rightOf = (d: number) => (d + 3) & 3;
export const leftOf = (d: number) => (d + 1) & 3;
export const opp = (d: number) => (d + 2) & 3;

export const GARAGE = -1;
export const STRAIGHT = 0,
  LEFT = 1,
  RIGHT = 2;
export const K_LANE = 0,
  K_INTER = 1,
  K_GIN = 2,
  K_GOUT = 3;
export const GREEN = 0,
  YELLOW = 1,
  RED = 2;

const T_BLOCK = 0,
  T_LANE = 1,
  T_INTER = 2;

export const idx = (x: number, y: number) => y * SIZE + x;
export const inGrid = (x: number, y: number) => x >= 0 && y >= 0 && x < SIZE && y < SIZE;
export const interOf = (x: number, y: number) => Math.floor(y / P) * NI + Math.floor(x / P);

export interface Edge {
  id: number; // index into Sim.edges / Sim.est
  from: number;
  to: number;
  kind: number;
  turn: number;
  cells: number[]; // cells entered in order (GARAGE marks the garage itself)
  cost: number;
  dir: number; // heading when starting the maneuver
  inter: number; // intersection id for K_INTER
  yieldCells: number[]; // lane cells that must be clear of (conflicting) cars
  block: number; // for garage edges
  side: number; // for garage edges: which side of the block
}

export interface Light {
  cycle: number; // ticks
  g: number; // tick in cycle where N–S turns green (E–W turns red)
  r: number; // tick in cycle where N–S turns red (E–W turns green)
  noLeft: boolean; // left turns banned at this intersection
  noRight: boolean; // right turns banned at this intersection
}

export type CarState = "parked" | "queued" | "driving";

export interface Car {
  id: number;
  state: CarState;
  cell: number; // grid cell, -1 when in a garage
  block: number; // garage it is in / left from
  dest: number;
  timer: number; // steps left parked
  route: Edge[];
  ri: number; // index of next edge in route
  path: number[]; // remaining cells of the current maneuver
  curTurn: number; // turn of the maneuver in progress (-1 none)
  x: number;
  y: number;
  px: number;
  py: number;
  heading: number;
  pheading: number;
  moved: boolean;
  waitSteps: number;
  tripStart: number;
  color: number;
  signal: number; // -1 none, LEFT, RIGHT
  parkAnim: boolean; // just drove into the garage; still drawn for this step
  bannedOk?: Edge; // a banned turn this car has no way around
  nodeArrive: number; // step the car reached the start of its current edge (-1 unknown)
}

const CAR_COLORS = [0xe8eef7, 0xf2c14e, 0x4ea8de, 0xf7845e, 0x9b5de5, 0x6bd425, 0xef476f, 0x06d6a0, 0xffd6a5, 0xa0c4ff];

export class Sim {
  cellType = new Uint8Array(SIZE * SIZE);
  laneDir = new Int8Array(SIZE * SIZE).fill(-1);
  aheadInter = new Int16Array(SIZE * SIZE).fill(-1);
  occ = new Int32Array(SIZE * SIZE).fill(-1);
  resv = new Int32Array(SIZE * SIZE).fill(-1);
  keepClear = new Uint8Array(SIZE * SIZE); // lane cells in front of a garage mouth: don't stop on them
  nodeCount = SIZE * SIZE + N * N;
  adj: Edge[][] = [];
  edges: Edge[] = [];
  /**
   * Shared road memory: every car reports how many steps each edge took it (including waiting at
   * its start), and est[] is a moving average of those reports. Smart routing plans with est[]
   * instead of the static free-flow costs. Estimates drift back to free flow when nobody reports.
   */
  smart = true;
  est = new Float32Array(0);
  free = new Float32Array(0);
  lights: Light[] = [];
  cars: Car[] = [];
  carById = new Map<number, Car>();
  queues: Car[][] = []; // exit queue per garage entrance: index block*4 + side
  noLeftOut = false; // global rule: cars may not turn left out of a garage
  parkedCount = new Int32Array(N * N);
  congestion = new Float32Array(NI * NI);
  step = 0;
  nextId = 1;
  trips = 0;
  bannedTaken = 0; // banned turns made because there was no other way
  tripTimes: number[] = []; // last 200 trip durations (ticks)
  tripDone: number[] = []; // step numbers of recent completions
  /** Recent trips: straight-line distance between garages (cells) and trip time (ticks). */
  speedLog: { step: number; speed: number }[] = [];
  /** Mean speed (blocks/min) sampled once per tick, last SPEED_HISTORY ticks; carries the last value when no trips finished in the window. */
  speedHistory: number[] = [];
  lastSpeed: number | null = null;

  // Dijkstra scratch
  private dist = new Float64Array(this.nodeCount);
  private prevEdge: (Edge | null)[] = new Array(this.nodeCount).fill(null);

  constructor() {
    for (let y = 0; y < SIZE; y++)
      for (let x = 0; x < SIZE; x++) {
        const c = idx(x, y);
        const rc = x % P < 2,
          rr = y % P < 2;
        if (rc && rr) this.cellType[c] = T_INTER;
        else if (rc) {
          this.cellType[c] = T_LANE;
          this.laneDir[c] = x % P === 0 ? 3 : 1; // west column southbound, east column northbound
        } else if (rr) {
          this.cellType[c] = T_LANE;
          this.laneDir[c] = y % P === 0 ? 0 : 2; // south row eastbound, north row westbound
        }
      }
    for (let c = 0; c < SIZE * SIZE; c++) {
      if (this.cellType[c] !== T_LANE) continue;
      const d = this.laneDir[c];
      let x = c % SIZE,
        y = Math.floor(c / SIZE);
      while (inGrid(x, y) && this.cellType[idx(x, y)] === T_LANE) {
        x += DX[d];
        y += DY[d];
      }
      if (inGrid(x, y)) this.aheadInter[c] = interOf(x, y);
    }
    for (let i = 0; i < this.nodeCount; i++) this.adj.push([]);
    this.buildRoadEdges();
    this.buildGarageEdges();
    for (let i = 0; i < NI * NI; i++) this.lights.push({ cycle: 30, g: 0, r: 15, noLeft: false, noRight: false });
    for (let q = 0; q < N * N * 4; q++) this.queues.push([]);
    this.free = Float32Array.from(this.edges, (e) => e.cells.length);
    this.est = Float32Array.from(this.free);
  }

  /** A car finished (or gave up waiting on) edge e after `steps` steps: update the shared estimate. */
  private learn(e: Edge, steps: number) {
    this.est[e.id] += (steps - this.est[e.id]) * LEARN_RATE;
  }

  /** Called when a car completes route edge e. */
  private completed(car: Car, e: Edge) {
    if (car.nodeArrive >= 0) this.learn(e, this.step - car.nodeArrive);
    car.nodeArrive = this.step;
  }

  /** Learned delay of an edge relative to free flow (1 = free flow). */
  delayRatio(e: Edge) {
    return this.est[e.id] / this.free[e.id];
  }

  private isLane(x: number, y: number, dir: number) {
    return inGrid(x, y) && this.cellType[idx(x, y)] === T_LANE && this.laneDir[idx(x, y)] === dir;
  }

  private edge(p: Partial<Edge> & { from: number; to: number; kind: number; cells: number[] }): Edge {
    const e: Edge = { id: this.edges.length, turn: STRAIGHT, cost: 1, dir: -1, inter: -1, yieldCells: [], block: -1, side: -1, ...p };
    this.adj[e.from].push(e);
    this.edges.push(e);
    return e;
  }

  private buildRoadEdges() {
    for (let c = 0; c < SIZE * SIZE; c++) {
      if (this.cellType[c] !== T_LANE) continue;
      const d = this.laneDir[c];
      const x = c % SIZE,
        y = Math.floor(c / SIZE);
      const ex = x + DX[d],
        ey = y + DY[d];
      if (!inGrid(ex, ey)) continue;
      const nc = idx(ex, ey);
      if (this.cellType[nc] === T_LANE) {
        this.edge({ from: c, to: nc, kind: K_LANE, cells: [nc], dir: d });
        continue;
      }
      // stop line: build the three movements through the intersection
      const r = rightOf(d),
        l = leftOf(d);
      const at = (steps: [number, number][]): [number, number] => {
        let px = ex,
          py = ey;
        for (const [dd, k] of steps) {
          px += DX[dd] * k;
          py += DY[dd] * k;
        }
        return [px, py];
      };
      const moves: { turn: number; pts: [number, number][]; nd: number; cost: number }[] = [
        { turn: STRAIGHT, pts: [at([]), at([[d, 1]]), at([[d, 2]])], nd: d, cost: 3 },
        { turn: RIGHT, pts: [at([]), at([[r, 1]])], nd: r, cost: 2.5 },
        { turn: LEFT, pts: [at([]), at([[d, 1]]), at([[d, 1], [l, 1]]), at([[d, 1], [l, 2]])], nd: l, cost: 6 },
      ];
      const inter = interOf(ex, ey);
      for (const m of moves) {
        const [lx, ly] = m.pts[m.pts.length - 1];
        if (!this.isLane(lx, ly, m.nd)) continue;
        const yieldCells: number[] = [];
        if (m.turn === LEFT) {
          // oncoming approach: its stop line and two cells upstream
          const [ox, oy] = at([[d, 1], [l, 1]]);
          for (let k = 1; k <= 3; k++) {
            const yx = ox + DX[d] * k,
              yy = oy + DY[d] * k;
            if (this.isLane(yx, yy, opp(d))) yieldCells.push(idx(yx, yy));
          }
        } else if (m.turn === RIGHT) {
          // traffic coming from our left, which goes straight into our exit lane
          for (let k = 2; k <= 4; k++) {
            const yx = ex + DX[l] * k,
              yy = ey + DY[l] * k;
            if (this.isLane(yx, yy, r)) yieldCells.push(idx(yx, yy));
          }
        }
        const cells = m.pts.map(([px, py]) => idx(px, py));
        this.edge({ from: c, to: cells[cells.length - 1], kind: K_INTER, turn: m.turn, cells, cost: m.cost, dir: d, inter, yieldCells });
      }
    }
  }

  /** Cell just inside block b on side n (the garage mouth). */
  mouthCell(b: number, n: number): [number, number] {
    const bx = b % N,
      by = Math.floor(b / N);
    const x0 = bx * P + 2,
      y0 = by * P + 2,
      m = (L - 1) >> 1;
    return n === 0 ? [x0 + L - 1, y0 + m] : n === 1 ? [x0 + m, y0 + L - 1] : n === 2 ? [x0, y0 + m] : [x0 + m, y0];
  }

  private upstream(c: number, k0: number, k1: number) {
    const d = this.laneDir[c];
    const x = c % SIZE,
      y = Math.floor(c / SIZE);
    const out: number[] = [];
    for (let k = k0; k <= k1; k++) {
      const ux = x - DX[d] * k,
        uy = y - DY[d] * k;
      if (inGrid(ux, uy) && this.cellType[idx(ux, uy)] === T_LANE) out.push(idx(ux, uy));
    }
    return out;
  }

  private buildGarageEdges() {
    for (let b = 0; b < N * N; b++) {
      const G = SIZE * SIZE + b;
      for (let n = 0; n < 4; n++) {
        const [ex, ey] = this.mouthCell(b, n);
        const near = idx(ex + DX[n], ey + DY[n]);
        const far = idx(ex + 2 * DX[n], ey + 2 * DY[n]);
        this.keepClear[near] = 1;
        const nearUp = this.upstream(near, 1, 3);
        const farUp = this.upstream(far, 1, 3);
        const base = { block: b, side: n };
        this.edge({ ...base, from: near, to: G, kind: K_GIN, turn: RIGHT, cells: [GARAGE], cost: 1, dir: this.laneDir[near] });
        this.edge({ ...base, from: far, to: G, kind: K_GIN, turn: LEFT, cells: [near, GARAGE], cost: 3, dir: this.laneDir[far], yieldCells: nearUp });
        this.edge({ ...base, from: G, to: near, kind: K_GOUT, turn: RIGHT, cells: [near], cost: 1, dir: n, yieldCells: nearUp });
        this.edge({ ...base, from: G, to: far, kind: K_GOUT, turn: LEFT, cells: [near, far], cost: 3, dir: n, yieldCells: [...nearUp, ...farUp] });
      }
    }
  }

  /** Shortest path (with a little per-trip randomness so cars spread out). */
  route(from: number, to: number, startCell = -1, avoid: Edge | null = null): Edge[] {
    const src = startCell >= 0 ? startCell : SIZE * SIZE + from,
      dst = SIZE * SIZE + to;
    const dist = this.dist,
      prev = this.prevEdge;
    dist.fill(Infinity);
    prev.fill(null);
    const heap = new MinHeap();
    dist[src] = 0;
    heap.push(src, 0);
    while (heap.size) {
      const [u, du] = heap.pop();
      if (du > dist[u]) continue;
      if (u === dst) break;
      if (u >= SIZE * SIZE && u !== src) continue; // never drive through a garage
      for (const e of this.adj[u]) {
        if (e.kind === K_GOUT && e.turn === LEFT && this.noLeftOut) continue;
        // smart cars also count the cars already lined up at that garage exit
        const queued = this.smart && e.kind === K_GOUT ? this.queues[e.block * 4 + e.side].length * this.est[e.id] : 0;
        // static: free-flow cost with a turn penalty. smart: same, with a heavier turn penalty (a car
        // waiting to turn also holds up the cars behind it) plus half the delay the group has learned.
        // (Tuned in scripts/compare.ts; full weight on the learned delay made cars herd onto the same roads.)
        const turnExtra = e.cost - this.free[e.id];
        const base =
          (this.smart ? this.free[e.id] + 1.5 * turnExtra + LEARNED_WEIGHT * (this.est[e.id] - this.free[e.id]) : e.cost) *
          (1 + Math.random() * 0.6);
        const nd = du + queued + base + (e === avoid ? 1000 : 0) + (this.banned(e) ? 500 : 0);
        if (nd < dist[e.to]) {
          dist[e.to] = nd;
          prev[e.to] = e;
          heap.push(e.to, nd);
        }
      }
    }
    const out: Edge[] = [];
    for (let v = dst; v !== src; ) {
      const e = prev[v];
      if (!e) throw new Error(`no route ${from}->${to}`);
      out.push(e);
      v = e.from;
    }
    return out.reverse();
  }

  // ---- lights ----

  get time() {
    return this.step / STEPS_PER_TICK;
  }

  /** GREEN / YELLOW / RED for the N–S (ns=true) or E–W approaches of an intersection. */
  lightState(i: number, ns: boolean, t = this.time): number {
    const { cycle, g, r } = this.lights[i];
    const ph = ((t % cycle) + cycle) % cycle;
    const inWin = g < r ? ph >= g && ph < r : ph >= g || ph < r;
    const green = ns ? inWin : !inWin;
    if (!green) return RED;
    const end = ns ? r : g;
    const rem = (((end - ph) % cycle) + cycle) % cycle;
    return rem <= YELLOW_TICKS ? YELLOW : GREEN;
  }

  // ---- cars ----

  addCars(n: number) {
    for (let i = 0; i < n; i++) {
      const b = Math.floor(Math.random() * N * N);
      const [mx, my] = this.mouthCell(b, 0);
      const car: Car = {
        id: this.nextId++,
        state: "parked",
        cell: -1,
        block: b,
        dest: b,
        timer: 1 + Math.floor(Math.random() * PARK_TICKS * STEPS_PER_TICK),
        route: [],
        ri: 0,
        path: [],
        curTurn: -1,
        x: mx + 0.5,
        y: my + 0.5,
        px: mx + 0.5,
        py: my + 0.5,
        heading: 0,
        pheading: 0,
        moved: false,
        waitSteps: 0,
        tripStart: this.step,
        color: CAR_COLORS[Math.floor(Math.random() * CAR_COLORS.length)],
        signal: -1,
        parkAnim: false,
        nodeArrive: -1,
      };
      this.cars.push(car);
      this.carById.set(car.id, car);
      this.parkedCount[b]++;
    }
  }

  removeCars(n: number) {
    for (let i = 0; i < n && this.cars.length; i++) {
      const k = Math.floor(Math.random() * this.cars.length);
      const car = this.cars[k];
      if (car.cell >= 0) {
        this.occ[car.cell] = -1;
        if (this.resv[car.cell] === car.id) this.resv[car.cell] = -1;
      }
      for (const c of car.path) if (c >= 0 && this.resv[c] === car.id) this.resv[c] = -1;
      if (car.state !== "driving") {
        this.parkedCount[car.block]--;
        if (car.state === "queued") {
          const q = this.queueOf(car);
          q.splice(q.indexOf(car), 1);
        }
      }
      this.cars[k] = this.cars[this.cars.length - 1];
      this.cars.pop();
      this.carById.delete(car.id);
    }
  }

  private depart(car: Car) {
    let dest = Math.floor(Math.random() * (N * N - 1));
    if (dest >= car.block) dest++;
    car.dest = dest;
    car.state = "queued";
    car.tripStart = this.step;
    car.waitSteps = 0;
    this.enqueue(car);
  }

  /** Plan a route from the car's garage and line it up at the entrance it will leave by. */
  private enqueue(car: Car) {
    car.route = this.route(car.block, car.dest);
    car.ri = 0;
    car.nodeArrive = -1; // set when it reaches the front of the queue
    const e = car.route[0];
    const [mx, my] = this.mouthCell(car.block, e.side);
    car.x = car.px = mx + 0.5;
    car.y = car.py = my + 0.5;
    car.heading = car.pheading = Math.atan2(DY[e.side], DX[e.side]);
    this.queueOf(car).push(car);
  }

  /** Exit queue of a queued car (the entrance its route starts from). */
  queueOf(car: Car): Car[] {
    return this.queues[car.block * 4 + car.route[0].side];
  }

  private moveTo(car: Car, nc: number) {
    if (car.cell >= 0) {
      this.occ[car.cell] = -1;
      if (this.resv[car.cell] === car.id) this.resv[car.cell] = -1;
    }
    this.occ[nc] = car.id;
    car.cell = nc;
    const nx = (nc % SIZE) + 0.5,
      ny = Math.floor(nc / SIZE) + 0.5;
    const dx = nx - car.x,
      dy = ny - car.y;
    if (dx || dy) car.heading = Math.atan2(dy, dx);
    car.x = nx;
    car.y = ny;
    car.moved = true;
  }

  private arrive(car: Car) {
    const e = car.route[car.ri - 1];
    this.completed(car, e);
    if (car.cell >= 0) {
      this.occ[car.cell] = -1;
      if (this.resv[car.cell] === car.id) this.resv[car.cell] = -1;
    }
    car.cell = -1;
    car.path = [];
    car.curTurn = -1;
    const [mx, my] = this.mouthCell(e.block, e.side);
    const nx = mx + 0.5,
      ny = my + 0.5;
    car.heading = Math.atan2(ny - car.y, nx - car.x);
    car.x = nx;
    car.y = ny;
    car.moved = true;
    car.state = "parked";
    car.parkAnim = true;
    // straight-line distance from the entrance we left by to the one we arrived at
    const ticks = (this.step - car.tripStart) / STEPS_PER_TICK;
    const [ax, ay] = this.mouthCell(car.block, car.route[0].side);
    if (ticks > 0) this.speedLog.push({ step: this.step, speed: Math.hypot(mx - ax, my - ay) / ticks });
    car.block = car.dest;
    car.timer = PARK_TICKS * STEPS_PER_TICK;
    this.parkedCount[car.block]++;
    this.trips++;
    this.tripTimes.push((this.step - car.tripStart) / STEPS_PER_TICK);
    if (this.tripTimes.length > 200) this.tripTimes.shift();
    this.tripDone.push(this.step);
  }

  private advance(car: Car): boolean {
    const nc = car.path[0];
    if (nc === GARAGE) {
      this.arrive(car);
      return true;
    }
    if (this.occ[nc] !== -1) return false;
    this.moveTo(car, nc);
    car.path.shift();
    if (!car.path.length) {
      car.curTurn = -1;
      this.completed(car, car.route[car.ri - 1]);
    }
    return true;
  }

  /** The turn a car will make at the next intersection (LEFT if it turns off into a garage first). */
  private nextTurn(car: Car): number {
    for (let i = car.ri; i < car.route.length && i < car.ri + 6; i++) {
      const e = car.route[i];
      if (e.kind === K_INTER) return e.turn;
      if (e.kind === K_GIN) return LEFT;
    }
    return -1;
  }

  private canStart(car: Car, e: Edge): boolean {
    for (const c of e.cells) if (c !== GARAGE && (this.occ[c] !== -1 || this.resv[c] !== -1)) return false;
    if (e.kind === K_INTER) {
      const st = this.lightState(e.inter, (e.dir & 1) === 1);
      if (st === GREEN) {
        if (e.turn === LEFT) {
          for (const c of e.yieldCells) {
            const id = this.occ[c];
            if (id !== -1 && this.isComing(id) && this.nextTurn(this.carById.get(id)!) !== LEFT) return false; // yield to oncoming
          }
        }
        return true;
      }
      if (e.turn === LEFT && st === YELLOW) return true; // left-turners clear on yellow
      if (e.turn === RIGHT && car.waitSteps >= 1) {
        // right on red after a full stop, if nobody is coming from the left
        for (const c of e.yieldCells) if (this.yieldBlocked(c)) return false;
        return true;
      }
      return false;
    }
    for (const c of e.yieldCells) if (this.yieldBlocked(c)) return false;
    return true;
  }

  /** Must we wait for whatever is on (or headed into) this lane cell? */
  private yieldBlocked(c: number) {
    const o = this.occ[c];
    return o !== -1 ? this.isComing(o) : this.resv[c] !== -1;
  }

  /** A car we must yield to: one that is moving (a car waiting in a queue isn't coming). */
  private isComing(id: number) {
    if (id === -1) return false;
    const o = this.carById.get(id)!;
    return o.waitSteps < 2;
  }

  private startManeuver(car: Car, e: Edge): boolean {
    if (this.banned(e)) this.bannedTaken++;
    for (const c of e.cells) if (c !== GARAGE) this.resv[c] = car.id;
    car.path = e.cells.slice();
    car.curTurn = e.turn;
    car.ri++;
    return this.advance(car);
  }

  private tryMove(car: Car): boolean {
    if (car.path.length) return this.advance(car);
    const e = car.route[car.ri];
    if (e.kind === K_LANE) {
      const nc = e.cells[0];
      if (this.occ[nc] === -1 && this.resv[nc] === -1) {
        if (this.keepClear[nc]) {
          // don't pull onto a driveway crossing unless we can get off it again
          const ne = car.route[car.ri + 1];
          if (ne && ne.kind === K_LANE && (this.occ[ne.cells[0]] !== -1 || this.resv[ne.cells[0]] !== -1)) return false;
        }
        this.moveTo(car, nc);
        car.ri++;
        this.completed(car, e);
        return true;
      }
      return false;
    }
    if (this.banned(e) && car.bannedOk !== e) {
      // the turn we planned is banned here: find another way (if there is none, we're allowed through)
      const r = this.route(car.block, car.dest, car.cell, e);
      if (r[0] !== e) {
        car.route = r;
        car.ri = 0;
        car.nodeArrive = this.step;
        return false;
      }
      car.bannedOk = e;
    }
    if (!this.canStart(car, e)) {
      if (e.kind === K_GIN && e.turn === LEFT) return this.trySwapLeft(car, e);
      if (e.kind === K_INTER && car.waitSteps % REROUTE_STEPS === REROUTE_STEPS - 1) this.maybeReroute(car, e);
      return false;
    }
    return this.startManeuver(car, e);
  }

  /** Is this a turn the player has banned? */
  banned(e: Edge): boolean {
    if (e.kind !== K_INTER || e.turn === STRAIGHT) return false;
    const l = this.lights[e.inter];
    return e.turn === LEFT ? l.noLeft : l.noRight;
  }

  /** Stuck at a stop line because the road we want is jammed: try a different way. */
  private maybeReroute(car: Car, e: Edge) {
    const exit = e.cells[e.cells.length - 1];
    const o = this.occ[exit];
    if (o === -1 || this.isComing(o)) return;
    // tell the others this way is jammed (we've waited at least this long and still can't go)
    const waited = this.step - car.nodeArrive;
    if (car.nodeArrive >= 0 && waited > this.est[e.id]) this.learn(e, waited);
    const r = this.route(car.block, car.dest, car.cell, e);
    if (r[0] !== e) {
      car.route = r;
      car.ri = 0;
      car.nodeArrive = this.step;
    }
  }

  /** Two cars facing each other, both turning left into opposite garages: let them pass each other. */
  private trySwapLeft(car: Car, e: Edge): boolean {
    const id = this.occ[e.cells[0]];
    if (id === -1) return false;
    const o = this.carById.get(id)!;
    if (o.moved || o.path.length || o.state !== "driving") return false;
    const oe = o.route[o.ri];
    if (!oe || oe.kind !== K_GIN || oe.turn !== LEFT || oe.cells[0] !== car.cell) return false;
    car.ri++;
    o.ri++;
    this.arrive(car);
    this.arrive(o);
    return true;
  }

  private tryExit(car: Car): boolean {
    const e = car.route[0];
    if (this.noLeftOut && e.turn === LEFT) {
      // rule changed while we were waiting: pick another way out
      this.queueOf(car).shift();
      this.enqueue(car);
      return false;
    }
    if (car.nodeArrive < 0) car.nodeArrive = this.step; // front of the queue: start timing the exit
    if (!this.canStart(car, e)) return false;
    this.queueOf(car).shift();
    this.parkedCount[car.block]--;
    car.state = "driving";
    return this.startManeuver(car, e);
  }

  private signalOf(car: Car): number {
    if (car.state === "queued") return car.route[0].turn;
    if (car.state !== "driving") return -1;
    if (car.curTurn > 0) return car.curTurn;
    for (let i = car.ri; i < car.route.length && i < car.ri + 4; i++) {
      const e = car.route[i];
      if (e.kind !== K_LANE) return e.turn === STRAIGHT ? -1 : e.turn;
    }
    return -1;
  }

  /** Advance one step (1/STEPS_PER_TICK of a tick). */
  tick() {
    this.step++;
    for (const car of this.cars) {
      car.px = car.x;
      car.py = car.y;
      car.pheading = car.heading;
      car.moved = false;
      if (car.state === "parked") {
        car.parkAnim = false;
        if (--car.timer <= 0) this.depart(car);
      }
    }
    // Several passes so a queue of cars can all move up in the same step.
    for (let pass = 0; pass < 64; pass++) {
      let any = false;
      for (const car of this.cars) {
        if (car.moved) continue;
        if (car.state === "driving") {
          if (this.tryMove(car)) any = true;
        } else if (car.state === "queued" && this.queueOf(car)[0] === car) {
          if (this.tryExit(car)) any = true;
        }
      }
      if (!any) break;
    }
    const stopped = new Float32Array(NI * NI);
    for (const car of this.cars) {
      if (car.state === "driving") {
        if (car.moved) car.waitSteps = 0;
        else {
          car.waitSteps++;
          const ai = car.cell >= 0 ? this.aheadInter[car.cell] : -1;
          if (ai >= 0) stopped[ai]++;
        }
      }
      car.signal = this.signalOf(car);
    }
    for (let i = 0; i < NI * NI; i++) this.congestion[i] = this.congestion[i] * 0.98 + stopped[i] * 0.02;
    const cutoff = this.step - 60 * STEPS_PER_TICK;
    while (this.tripDone.length && this.tripDone[0] < cutoff) this.tripDone.shift();
    const scut = this.step - SPEED_WINDOW * STEPS_PER_TICK;
    while (this.speedLog.length && this.speedLog[0].step <= scut) this.speedLog.shift();
    if (this.step % STEPS_PER_TICK === 0) {
      // memories fade: unreported edges drift back toward free flow
      const est = this.est,
        free = this.free;
      for (let i = 0; i < est.length; i++) est[i] = free[i] + (est[i] - free[i]) * MEMORY_DECAY;
      const m = this.meanSpeed();
      if (m !== null) this.lastSpeed = m;
      if (this.lastSpeed !== null) {
        this.speedHistory.push(this.lastSpeed);
        if (this.speedHistory.length > SPEED_HISTORY) this.speedHistory.shift();
      }
    }
  }

  /**
   * Mean speed of trips finished in the last SPEED_WINDOW ticks: straight-line distance between the
   * garage entrances used divided by trip time, in blocks per minute (1 block = block + road = P cells, 60 ticks = 1 min).
   * null if no trip finished in the window.
   */
  meanSpeed(): number | null {
    if (!this.speedLog.length) return null;
    let sum = 0;
    for (const t of this.speedLog) sum += t.speed;
    return ((sum / this.speedLog.length) * 60) / P;
  }

  stats() {
    let driving = 0,
      stopped = 0;
    for (const c of this.cars)
      if (c.state === "driving") {
        driving++;
        if (!c.moved) stopped++;
      }
    const avgTrip = this.tripTimes.length ? this.tripTimes.reduce((a, b) => a + b, 0) / this.tripTimes.length : 0;
    const window = Math.min(60, this.time);
    return {
      cars: this.cars.length,
      driving,
      stopped,
      parked: this.cars.length - driving,
      trips: this.trips,
      avgTrip,
      meanSpeed: this.meanSpeed() ?? this.lastSpeed,
      tripsPerMin: window > 0 ? (this.tripDone.length * 60) / window : 0,
    };
  }
}

class MinHeap {
  private n: number[] = [];
  private k: number[] = [];
  get size() {
    return this.n.length;
  }
  push(node: number, key: number) {
    const n = this.n,
      k = this.k;
    let i = n.length;
    n.push(node);
    k.push(key);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= k[i]) break;
      [n[p], n[i]] = [n[i], n[p]];
      [k[p], k[i]] = [k[i], k[p]];
      i = p;
    }
  }
  pop(): [number, number] {
    const n = this.n,
      k = this.k;
    const top: [number, number] = [n[0], k[0]];
    const ln = n.pop()!,
      lk = k.pop()!;
    if (n.length) {
      n[0] = ln;
      k[0] = lk;
      let i = 0;
      for (;;) {
        const a = 2 * i + 1,
          b = a + 1;
        let m = i;
        if (a < n.length && k[a] < k[m]) m = a;
        if (b < n.length && k[b] < k[m]) m = b;
        if (m === i) break;
        [n[m], n[i]] = [n[i], n[m]];
        [k[m], k[i]] = [k[i], k[m]];
        i = m;
      }
    }
    return top;
  }
}
