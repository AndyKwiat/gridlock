import * as THREE from "three";
import { type Light, Sim, SIZE, N, NI, P, L, STEPS_PER_TICK, SPEED_HISTORY, K_GIN, DX, DY, rightOf, LEFT, YELLOW_TICKS } from "./sim";
import "./style.css";

const sim = new Sim();
sim.addCars(450);

// ---------- three.js scene ----------

const canvas = document.getElementById("view") as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
const scene = new THREE.Scene();
scene.background = new THREE.Color("#15181d");
const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -10, 10);
camera.position.set(SIZE / 2, SIZE / 2, 5);

let zoom = 1;
const view = { cx: SIZE / 2, cy: SIZE / 2 };
function updateCamera() {
  const w = canvas.clientWidth || 1,
    h = canvas.clientHeight || 1;
  renderer.setSize(w, h, false);
  const world = (SIZE + 2) / zoom;
  const aspect = w / h;
  const hw = aspect >= 1 ? (world / 2) * aspect : world / 2;
  const hh = aspect >= 1 ? world / 2 : world / 2 / aspect;
  camera.left = -hw;
  camera.right = hw;
  camera.top = hh;
  camera.bottom = -hh;
  camera.position.set(view.cx, view.cy, 5);
  camera.updateProjectionMatrix();
}
new ResizeObserver(updateCamera).observe(canvas);

const unit = new THREE.PlaneGeometry(1, 1);
function rect(w: number, h: number, color: THREE.ColorRepresentation, x: number, y: number, z: number) {
  const m = new THREE.Mesh(unit, new THREE.MeshBasicMaterial({ color }));
  m.scale.set(w, h, 1);
  m.position.set(x, y, z);
  scene.add(m);
  return m;
}

const ROAD = new THREE.Color("#3a3f47");
rect(SIZE, SIZE, ROAD, SIZE / 2, SIZE / 2, 0);

// blocks (garages) with a sidewalk rim; the roof tint shows how many cars are parked inside
const roofs: THREE.MeshBasicMaterial[] = [];
for (let b = 0; b < N * N; b++) {
  const x0 = (b % N) * P + 2,
    y0 = Math.floor(b / N) * P + 2;
  rect(L, L, "#7d848e", x0 + L / 2, y0 + L / 2, 0.01);
  roofs.push(rect(L - 0.5, L - 0.5, "#344152", x0 + L / 2, y0 + L / 2, 0.02).material as THREE.MeshBasicMaterial);
  for (let n = 0; n < 4; n++) {
    const [mx, my] = sim.mouthCell(b, n);
    const horiz = n === 1 || n === 3;
    rect(horiz ? 1 : 1.05, horiz ? 1.05 : 1, "#16191d", mx + 0.5 + DX[n] * 0.03, my + 0.5 + DY[n] * 0.03, 0.03);
  }
}

// center lines along each road segment
for (let i = 0; i < NI; i++)
  for (let j = 0; j < N; j++) {
    const s = j * P + 2 + L / 2;
    rect(0.07, L, "#d9b84a", i * P + 1, s, 0.02); // vertical road
    rect(L, 0.07, "#d9b84a", s, i * P + 1, 0.02); // horizontal road
  }

// intersections: tile tinted by congestion, selection outline, stop lines, lights
const interTiles: THREE.MeshBasicMaterial[] = [];
const outlines: THREE.Mesh[] = [];
const ringGeo = new THREE.RingGeometry(1.45 * Math.SQRT2, 1.7 * Math.SQRT2, 4, 1, Math.PI / 4);
const ringMat = new THREE.MeshBasicMaterial({ color: "#4ea8de" });
type LightMesh = { inter: number; ns: boolean; mat: THREE.MeshBasicMaterial };
const lightMeshes: LightMesh[] = [];
const lightGeo = new THREE.CircleGeometry(0.26, 16);
for (let iy = 0; iy < NI; iy++)
  for (let ix = 0; ix < NI; ix++) {
    const i = iy * NI + ix;
    const a = ix * P,
      b = iy * P;
    interTiles.push(rect(2, 2, ROAD, a + 1, b + 1, 0.015).material as THREE.MeshBasicMaterial);
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.set(a + 1, b + 1, 0.05);
    ring.visible = false;
    scene.add(ring);
    outlines.push(ring);
    // approach d: stop-line cell for cars heading d into this intersection
    const stops: [number, number][] = [
      [a - 1, b],
      [a + 1, b - 1],
      [a + 2, b + 1],
      [a, b + 2],
    ];
    for (let d = 0; d < 4; d++) {
      const [sx, sy] = stops[d];
      if (sx < 0 || sy < 0 || sx >= SIZE || sy >= SIZE) continue;
      const cx = sx + 0.5,
        cy = sy + 0.5;
      const along = d === 0 || d === 2;
      rect(along ? 0.08 : 0.9, along ? 0.9 : 0.08, "#dfe3e8", cx + DX[d] * 0.46, cy + DY[d] * 0.46, 0.025);
      const r = rightOf(d);
      const lx = cx + DX[d] * 0.3 + DX[r] * 0.82,
        ly = cy + DY[d] * 0.3 + DY[r] * 0.82;
      rect(0.62, 0.62, "#0b0d10", lx, ly, 0.04);
      const mat = new THREE.MeshBasicMaterial({ color: "#34d058" });
      const m = new THREE.Mesh(lightGeo, mat);
      m.position.set(lx, ly, 0.05);
      scene.add(m);
      lightMeshes.push({ inter: i, ns: d === 1 || d === 3, mat });
    }
  }

// banned-turn markers over intersections
function labelTexture(text: string) {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 96;
  const g = c.getContext("2d")!;
  g.fillStyle = "rgba(127, 29, 29, 0.9)";
  g.beginPath();
  g.roundRect(4, 4, 248, 88, 22);
  g.fill();
  g.fillStyle = "#fff";
  g.font = "bold 56px system-ui, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(text, 128, 52);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false });
}
const banMats = { L: labelTexture("no L"), R: labelTexture("no R"), LR: labelTexture("no L/R") };
const banMarkers: THREE.Mesh[] = [];
for (let i = 0; i < NI * NI; i++) {
  const m = new THREE.Mesh(unit, banMats.L);
  m.scale.set(2, 0.75, 1);
  m.position.set((i % NI) * P + 1, Math.floor(i / NI) * P + 1, 0.13);
  m.visible = false;
  scene.add(m);
  banMarkers.push(m);
}
function syncMarkers() {
  sim.lights.forEach((l, i) => {
    banMarkers[i].visible = l.noLeft || l.noRight;
    banMarkers[i].material = l.noLeft && l.noRight ? banMats.LR : l.noLeft ? banMats.L : banMats.R;
  });
}

// learned-delay heatmap: one tile per lane cell, colored by how much slower than free flow the
// shared memory says the way out of that cell is
const hm = new THREE.Matrix4(),
  hc = new THREE.Color();
const laneCells: number[] = [];
for (let c = 0; c < SIZE * SIZE; c++) if (sim.adj[c].length && sim.laneDir[c] >= 0) laneCells.push(c);
const heat = new THREE.InstancedMesh(unit, new THREE.MeshBasicMaterial(), laneCells.length);
laneCells.forEach((c, i) => {
  hm.makeScale(1, 1, 1);
  hm.setPosition((c % SIZE) + 0.5, Math.floor(c / SIZE) + 0.5, 0.012);
  heat.setMatrixAt(i, hm);
  heat.setColorAt(i, ROAD);
});
heat.visible = false;
scene.add(heat);
const HEAT_MID = new THREE.Color("#d97706"),
  HEAT_HIGH = new THREE.Color("#dc2626");
function updateHeat() {
  if (!heat.visible) return;
  laneCells.forEach((c, i) => {
    let d = 0;
    for (const e of sim.adj[c]) if (e.kind !== K_GIN) d = Math.max(d, sim.est[e.id] - sim.free[e.id]);
    const t = Math.min(1, d / 15); // steps of extra delay
    if (t < 0.5) hc.copy(ROAD).lerp(HEAT_MID, t * 2);
    else hc.copy(HEAT_MID).lerp(HEAT_HIGH, (t - 0.5) * 2);
    heat.setColorAt(i, hc);
  });
  heat.instanceColor!.needsUpdate = true;
}
setInterval(updateHeat, 300);

// cars: instanced bodies, windshields and turn-signal boxes
const MAX_CARS = 4000;
const bodies = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.74, 0.48), new THREE.MeshBasicMaterial(), MAX_CARS);
const shields = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.13, 0.36), new THREE.MeshBasicMaterial({ color: "#1d2733" }), MAX_CARS);
const blinkers = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.17, 0.15), new THREE.MeshBasicMaterial({ color: "#ffb020" }), MAX_CARS * 2);
for (const m of [bodies, shields, blinkers]) {
  m.frustumCulled = false;
  m.count = 0;
  scene.add(m);
}
bodies.position.z = 0.1;
shields.position.z = 0.11;
blinkers.position.z = 0.12;

// ---------- simulation clock ----------

let speed = 1; // ticks per second
let acc = 0; // fractional progress into the next step
let last = performance.now();

const mtx = new THREE.Matrix4();
const col = new THREE.Color();
const lerpAngle = (a: number, b: number, t: number) => {
  let d = b - a;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return a + d * t;
};
function place(mesh: THREE.InstancedMesh, i: number, x: number, y: number, a: number, lx: number, ly: number) {
  const c = Math.cos(a),
    s = Math.sin(a);
  mtx.makeRotationZ(a);
  mtx.setPosition(x + c * lx - s * ly, y + s * lx + c * ly, 0);
  mesh.setMatrixAt(i, mtx);
}

const LIGHT_COLORS = [new THREE.Color("#34d058"), new THREE.Color("#f5c542"), new THREE.Color("#ef4444")];
const CONGESTED = new THREE.Color("#c2410c");
const ROOF_EMPTY = new THREE.Color("#2e3a49"),
  ROOF_FULL = new THREE.Color("#5c86b8");

function render(now: number) {
  const frac = acc;
  const blinkOn = now % 700 < 380;
  let n = 0,
    nb = 0;
  for (const car of sim.cars) {
    let x: number, y: number, a: number;
    if (car.state === "queued") {
      if (sim.queueOf(car)[0] !== car) continue;
      x = car.x;
      y = car.y;
      a = car.heading;
    } else if (car.state === "driving" || car.parkAnim) {
      x = car.px + (car.x - car.px) * frac;
      y = car.py + (car.y - car.py) * frac;
      a = lerpAngle(car.pheading, car.heading, frac);
    } else continue;
    place(bodies, n, x, y, a, 0, 0);
    bodies.setColorAt(n, col.setHex(car.color));
    place(shields, n, x, y, a, 0.14, 0);
    n++;
    if (car.signal > 0 && blinkOn) {
      const side = car.signal === LEFT ? 0.21 : -0.21;
      place(blinkers, nb++, x, y, a, 0.3, side);
      place(blinkers, nb++, x, y, a, -0.3, side);
    }
  }
  bodies.count = n;
  shields.count = n;
  blinkers.count = nb;
  bodies.instanceMatrix.needsUpdate = true;
  if (bodies.instanceColor) bodies.instanceColor.needsUpdate = true;
  shields.instanceMatrix.needsUpdate = true;
  blinkers.instanceMatrix.needsUpdate = true;

  const t = (sim.step + frac) / STEPS_PER_TICK;
  for (const lm of lightMeshes) lm.mat.color.copy(LIGHT_COLORS[sim.lightState(lm.inter, lm.ns, t)]);
  for (let i = 0; i < NI * NI; i++) interTiles[i].color.copy(ROAD).lerp(CONGESTED, Math.min(1, sim.congestion[i] / 10));
  for (let b = 0; b < N * N; b++) roofs[b].color.copy(ROOF_EMPTY).lerp(ROOF_FULL, Math.min(1, sim.parkedCount[b] / 12));

  renderer.render(scene, camera);
}

function frame(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  acc += dt * speed * STEPS_PER_TICK;
  let steps = 0;
  while (acc >= 1 && steps < 200) {
    sim.tick();
    acc -= 1;
    steps++;
  }
  if (acc >= 1) acc = 0;
  render(now);
  updateDual();
  requestAnimationFrame(frame);
}

// ---------- panel: cars, speed, stats ----------

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
document.querySelectorAll<HTMLButtonElement>("[data-add]").forEach((btn) =>
  btn.addEventListener("click", () => {
    const k = Number(btn.dataset.add);
    markChange();
    if (k > 0) sim.addCars(k);
    else sim.removeCars(-k);
    updateStats();
  }),
);
const speedEl = $<HTMLInputElement>("#speed");
const speedLabel = $("#speedLabel");
function setSpeed() {
  speed = Number(speedEl.value);
  speedLabel.textContent = speed === 0 ? "paused" : `${speed}×`;
}
speedEl.addEventListener("input", setSpeed);
setSpeed();

const smartEl = $<HTMLInputElement>("#smart");
smartEl.addEventListener("change", () => {
  markChange();
  sim.smart = smartEl.checked;
});
const showDelayEl = $<HTMLInputElement>("#showDelay");
showDelayEl.addEventListener("change", () => {
  heat.visible = showDelayEl.checked;
  updateHeat();
});
const noLeftOutEl = $<HTMLInputElement>("#noLeftOut");
noLeftOutEl.addEventListener("change", () => {
  markChange();
  sim.noLeftOut = noLeftOutEl.checked;
});

const statsEl = $("#stats");
function updateStats() {
  const s = sim.stats();
  $("#carCount").textContent = String(s.cars);
  $("#clock").textContent = `tick ${Math.floor(sim.time)}`;
  const rows: [string, string][] = [
    ["Trips completed", String(s.trips)],
    ["Trips / minute (last 60 ticks)", s.tripsPerMin.toFixed(0)],
    ["Avg trip time", s.trips ? `${s.avgTrip.toFixed(1)} ticks` : "–"],
    ["Driving / parked", `${s.driving} / ${s.parked}`],
    ["Stopped in traffic", `${s.stopped}`],
  ];
  statsEl.innerHTML = rows.map(([k, v]) => `<span>${k}</span><b>${v}</b>`).join("");
}
setInterval(updateStats, 250);
updateStats();

// ---------- mean speed metric + graph ----------

/** Ticks at which the player changed something, drawn as markers on the graph. */
const changeTicks: number[] = [];
function markChange() {
  const t = Math.floor(sim.time);
  if (changeTicks[changeTicks.length - 1] !== t) changeTicks.push(t);
  while (changeTicks.length && changeTicks[0] < t - SPEED_HISTORY) changeTicks.shift();
}

const graph = $<HTMLCanvasElement>("#speedGraph");
const meanSpeedEl = $("#meanSpeed");
function niceMax(v: number) {
  const steps = [1, 2, 2.5, 5, 10];
  const mag = Math.pow(10, Math.floor(Math.log10(Math.max(v, 0.1))));
  for (const k of steps) if (k * mag >= v) return k * mag;
  return 10 * mag;
}
function drawSpeed() {
  const m = sim.meanSpeed() ?? sim.lastSpeed;
  meanSpeedEl.innerHTML = m === null ? "–" : `${m.toFixed(2)} <small>blocks/min</small>`;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = graph.clientWidth,
    H = graph.clientHeight;
  if (!W || !H) return;
  if (graph.width !== Math.round(W * dpr) || graph.height !== Math.round(H * dpr)) {
    graph.width = Math.round(W * dpr);
    graph.height = Math.round(H * dpr);
  }
  const g = graph.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const hist = sim.speedHistory;
  const pad = { l: 30, r: 6, t: 8, b: 6 };
  const pw = W - pad.l - pad.r,
    ph = H - pad.t - pad.b;
  const top = niceMax(Math.max(1, ...hist) * 1.1);
  const xOf = (i: number) => pad.l + (i / (SPEED_HISTORY - 1)) * pw; // i: 0 = oldest slot, SPEED_HISTORY-1 = now
  const yOf = (v: number) => pad.t + ph - (v / top) * ph;
  // grid + labels
  g.font = "10px system-ui, sans-serif";
  g.textAlign = "right";
  g.textBaseline = "middle";
  for (let k = 0; k <= 4; k++) {
    const v = (top * k) / 4,
      y = yOf(v);
    g.strokeStyle = k === 0 ? "#3a4350" : "#262c35";
    g.beginPath();
    g.moveTo(pad.l, y);
    g.lineTo(W - pad.r, y);
    g.stroke();
    if (k % 2 === 0) {
      g.fillStyle = "#9aa3ae";
      g.fillText(String(+v.toFixed(1)), pad.l - 4, y);
    }
  }
  // change markers
  const now = Math.floor(sim.time);
  g.strokeStyle = "#f5c54288";
  g.setLineDash([3, 3]);
  for (const t of changeTicks) {
    const i = SPEED_HISTORY - 1 - (now - t);
    if (i < 0) continue;
    g.beginPath();
    g.moveTo(xOf(i), pad.t);
    g.lineTo(xOf(i), pad.t + ph);
    g.stroke();
  }
  g.setLineDash([]);
  if (!hist.length) return;
  // line (newest value at the right edge)
  const off = SPEED_HISTORY - hist.length;
  g.beginPath();
  hist.forEach((v, k) => (k ? g.lineTo(xOf(off + k), yOf(v)) : g.moveTo(xOf(off + k), yOf(v))));
  g.lineTo(xOf(SPEED_HISTORY - 1), yOf(hist[hist.length - 1]));
  g.strokeStyle = "#7dd3fc";
  g.lineWidth = 1.8;
  g.stroke();
  g.lineWidth = 1;
}
setInterval(drawSpeed, 250);

// ---------- panel: light timing ----------

const selected = new Set<number>();
for (let i = 0; i < NI * NI; i++) selected.add(i);
const cycleEl = $<HTMLInputElement>("#cycle");
const dual = $("#dual");
const knobG = dual.querySelector(".knob.green") as HTMLElement;
const knobR = dual.querySelector(".knob.red") as HTMLElement;
const barNS = dual.querySelector(".bar.ns") as HTMLElement;
const barEW = dual.querySelector(".bar.ew") as HTMLElement;
const cursor = dual.querySelector(".cursor") as HTMLElement;
const multiEl = $<HTMLInputElement>("#multi");
const noLeftEl = $<HTMLInputElement>("#noLeft");
const noRightEl = $<HTMLInputElement>("#noRight");
// turn bans change only the flag, leaving each selected intersection's timing alone
function setBan(key: "noLeft" | "noRight", on: boolean) {
  markChange();
  for (const i of selected) sim.lights[i][key] = on;
  syncPanel();
}
noLeftEl.addEventListener("change", () => setBan("noLeft", noLeftEl.checked));
noRightEl.addEventListener("change", () => setBan("noRight", noRightEl.checked));

const primary = () => sim.lights[selected.values().next().value ?? 0];

function applyToSelected(fn: (l: Light) => void) {
  markChange();
  const p = { ...primary() };
  fn(p);
  for (const i of selected) Object.assign(sim.lights[i], p);
  syncPanel();
}

/** CSS gradient of one light's colors over the cycle (green window [from, to) with a yellow last tick). */
function gradient(from: number, to: number, C: number) {
  const inWin = (t: number) => (from < to ? t >= from && t < to : t >= from || t < to);
  const colorAt = (t: number) => (!inWin(t) ? "var(--red)" : (to - t - 1 + C) % C < YELLOW_TICKS ? "var(--yellow)" : "var(--green)");
  const stops: string[] = [];
  let start = 0;
  for (let t = 1; t <= C; t++) {
    if (t === C || colorAt(t) !== colorAt(start)) {
      stops.push(`${colorAt(start)} ${(start / C) * 100}% ${(t / C) * 100}%`);
      start = t;
    }
  }
  return `linear-gradient(to right, ${stops.join(", ")})`;
}

function syncPanel() {
  const l = primary();
  for (let i = 0; i < NI * NI; i++) outlines[i].visible = selected.has(i) && selected.size < NI * NI;
  const ids = [...selected];
  $("#selLabel").textContent =
    selected.size === NI * NI
      ? "All intersections"
      : selected.size === 0
        ? "Nothing selected"
        : selected.size === 1
          ? `Intersection ${ids[0] % NI},${Math.floor(ids[0] / NI)}`
          : `${selected.size} intersections`;
  cycleEl.value = String(l.cycle);
  $("#cycleLabel").textContent = `${l.cycle} ticks`;
  $("#timingLabel").textContent = `N–S green ${l.g} → red ${l.r}`;
  knobG.style.left = `${(l.g / l.cycle) * 100}%`;
  knobR.style.left = `${(l.r / l.cycle) * 100}%`;
  barNS.style.background = gradient(l.g, l.r, l.cycle);
  noLeftEl.checked = l.noLeft;
  noRightEl.checked = l.noRight;
  syncMarkers();
  barEW.style.background = gradient(l.r, l.g, l.cycle);
}

function updateDual() {
  const l = primary();
  const ph = (((sim.step + acc) / STEPS_PER_TICK) % l.cycle) / l.cycle;
  cursor.style.left = `${ph * 100}%`;
}

cycleEl.addEventListener("input", () => {
  const C = Number(cycleEl.value);
  applyToSelected((l) => {
    const g = Math.round((l.g * C) / l.cycle) % C;
    let r = Math.round((l.r * C) / l.cycle) % C;
    if (circ(g, r, C) < 2 || circ(r, g, C) < 2) r = (g + Math.round(C / 2)) % C;
    l.cycle = C;
    l.g = g;
    l.r = r;
  });
});
const circ = (a: number, b: number, C: number) => (((b - a) % C) + C) % C;

function dragKnob(which: "g" | "r") {
  return (ev: PointerEvent) => {
    ev.preventDefault();
    ev.stopPropagation();
    const knob = ev.currentTarget as HTMLElement;
    try {
      knob.setPointerCapture(ev.pointerId);
    } catch {}
    const move = (e: PointerEvent) => {
      const box = dual.getBoundingClientRect();
      const C = primary().cycle;
      const v = Math.max(0, Math.min(C - 1, Math.round(((e.clientX - box.left) / box.width) * C)));
      applyToSelected((l) => {
        const other = which === "g" ? l.r : l.g;
        if (circ(v, other, C) < 2 || circ(other, v, C) < 2) return; // keep each phase at least 2 ticks
        l[which] = v;
      });
    };
    const up = () => {
      knob.removeEventListener("pointermove", move);
      knob.removeEventListener("pointerup", up);
      knob.removeEventListener("pointercancel", up);
    };
    knob.addEventListener("pointermove", move);
    knob.addEventListener("pointerup", up);
    knob.addEventListener("pointercancel", up);
  };
}
knobG.addEventListener("pointerdown", dragKnob("g"));
knobR.addEventListener("pointerdown", dragKnob("r"));

$("#applyAll").addEventListener("click", () => {
  markChange();
  const p = primary();
  for (const l of sim.lights) Object.assign(l, p);
  syncPanel();
});
$("#selectAll").addEventListener("click", () => {
  for (let i = 0; i < NI * NI; i++) selected.add(i);
  syncPanel();
});

// ---------- canvas: tap to select, drag to pan, wheel / pinch to zoom ----------

function toWorld(clientX: number, clientY: number) {
  const box = canvas.getBoundingClientRect();
  const v = new THREE.Vector3(((clientX - box.left) / box.width) * 2 - 1, -((clientY - box.top) / box.height) * 2 + 1, 0);
  v.unproject(camera);
  return v;
}
function selectAt(clientX: number, clientY: number, additive: boolean) {
  const w = toWorld(clientX, clientY);
  let best = -1,
    bd = 2.6;
  for (let i = 0; i < NI * NI; i++) {
    const d = Math.hypot((i % NI) * P + 1 - w.x, Math.floor(i / NI) * P + 1 - w.y);
    if (d < bd) {
      bd = d;
      best = i;
    }
  }
  if (best < 0) return;
  if (additive) {
    if (selected.size === NI * NI) selected.clear();
    if (selected.has(best) && selected.size > 1) selected.delete(best);
    else selected.add(best);
  } else {
    selected.clear();
    selected.add(best);
  }
  syncPanel();
}

const pointers = new Map<number, { x: number; y: number }>();
let downAt: { x: number; y: number; moved: boolean } | null = null;
let pinchDist = 0;
function clampView() {
  const half = SIZE / 2;
  view.cx = Math.max(0, Math.min(SIZE, view.cx));
  view.cy = Math.max(0, Math.min(SIZE, view.cy));
  if (zoom <= 1) {
    view.cx = half;
    view.cy = half;
  }
}
canvas.addEventListener("pointerdown", (e) => {
  try {
    canvas.setPointerCapture(e.pointerId);
  } catch {}
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 1) downAt = { x: e.clientX, y: e.clientY, moved: false };
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
    if (downAt) downAt.moved = true;
  }
});
canvas.addEventListener("pointermove", (e) => {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  const prev = { ...p };
  p.x = e.clientX;
  p.y = e.clientY;
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinchDist > 0) zoom = Math.max(1, Math.min(3.5, zoom * (d / pinchDist)));
    pinchDist = d;
  } else if (downAt) {
    if (Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 6) downAt.moved = true;
    if (downAt.moved && zoom > 1) {
      const a = toWorld(prev.x, prev.y),
        b = toWorld(e.clientX, e.clientY);
      view.cx -= b.x - a.x;
      view.cy -= b.y - a.y;
    }
  }
  clampView();
  updateCamera();
});
const endPointer = (e: PointerEvent) => {
  pointers.delete(e.pointerId);
  if (pointers.size === 0 && downAt && !downAt.moved) selectAt(e.clientX, e.clientY, e.shiftKey || multiEl.checked);
  if (pointers.size === 0) downAt = null;
};
canvas.addEventListener("pointerup", endPointer);
canvas.addEventListener("pointercancel", (e) => {
  pointers.delete(e.pointerId);
  downAt = null;
});
canvas.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    const before = toWorld(e.clientX, e.clientY);
    zoom = Math.max(1, Math.min(3.5, zoom * Math.exp(-e.deltaY * 0.0015)));
    updateCamera();
    const after = toWorld(e.clientX, e.clientY);
    view.cx += before.x - after.x;
    view.cy += before.y - after.y;
    clampView();
    updateCamera();
  },
  { passive: false },
);

syncPanel();
updateCamera();
requestAnimationFrame(frame);

// for debugging in the console
(window as unknown as { sim: Sim }).sim = sim;
