import * as THREE from "three";
import {
  World,
  W,
  H,
  bz,
  CARS,
  CAR_LEN,
  CAR_W,
  CAR_CAP,
  MINE_CAP,
  STOP_RANGE,
  HISTORY,
  type Building,
  type TrackPlan,
  type TrainPlan,
} from "./rail";
import "./style.css";

// ---------- world (saved in this browser) ----------

const SAVE_KEY = "gridlock-rail-v2"; // v1 maps were half the size
function load(): World {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (raw) return World.fromJSON(JSON.parse(raw));
  } catch {
    /* corrupt or unavailable: start fresh */
  }
  return new World();
}
let world = load();
function save() {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(world.toJSON()));
  } catch {
    /* storage unavailable */
  }
}
setInterval(save, 3000);

// ---------- three.js ----------

const canvas = document.getElementById("view") as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
const scene = new THREE.Scene();
scene.background = new THREE.Color("#14181d");
const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -10, 10);

let zoom = 1;
const view = { cx: W / 2, cy: H / 2 };
function updateCamera() {
  const w = canvas.clientWidth || 1,
    h = canvas.clientHeight || 1;
  renderer.setSize(w, h, false);
  const scale = Math.max((W + 4) / w, (H + 4) / h) / zoom; // world units per pixel
  camera.left = (-w / 2) * scale;
  camera.right = (w / 2) * scale;
  camera.top = (h / 2) * scale;
  camera.bottom = (-h / 2) * scale;
  camera.position.set(view.cx, view.cy, 5);
  camera.updateProjectionMatrix();
}
new ResizeObserver(updateCamera).observe(canvas);
const unitsPerPx = () => (camera.right - camera.left) / (canvas.clientWidth || 1);

const unit = new THREE.PlaneGeometry(1, 1);
const mat = (color: THREE.ColorRepresentation, opacity = 1) =>
  new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, depthWrite: opacity >= 1 });
function rect(parent: THREE.Object3D, w: number, h: number, color: THREE.ColorRepresentation, x: number, y: number, z: number, opacity = 1) {
  const m = new THREE.Mesh(unit, mat(color, opacity));
  m.scale.set(w, h, 1);
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}
function ring(parent: THREE.Object3D, r: number, thick: number, color: THREE.ColorRepresentation, opacity = 1) {
  const m = new THREE.Mesh(new THREE.RingGeometry(r - thick, r, 48), mat(color, opacity));
  parent.add(m);
  return m;
}
function label(text: string, w: number, h: number, color = "#fff", bg = "") {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = Math.round((256 * h) / w);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.Mesh(unit, new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
  m.scale.set(w, h, 1);
  let last = "";
  const set = (t: string) => {
    if (t === last) return;
    last = t;
    const g = c.getContext("2d")!;
    g.clearRect(0, 0, c.width, c.height);
    if (bg) {
      g.fillStyle = bg;
      g.beginPath();
      g.roundRect(0, 0, c.width, c.height, c.height * 0.3);
      g.fill();
    }
    g.fillStyle = color;
    g.font = `bold ${Math.round(c.height * 0.62)}px system-ui, sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(t, c.width / 2, c.height * 0.54);
    tex.needsUpdate = true;
  };
  set(text);
  return { mesh: m, set };
}

/** Flat strip along a polyline (x,y pairs), optionally offset sideways. */
function ribbon(pts: number[], width: number, offset = 0): THREE.BufferGeometry {
  const pos: number[] = [];
  const n = pts.length / 2;
  const side: [number, number, number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1),
      b = Math.min(n - 1, i + 1);
    let tx = pts[b * 2] - pts[a * 2],
      ty = pts[b * 2 + 1] - pts[a * 2 + 1];
    const l = Math.hypot(tx, ty) || 1;
    tx /= l;
    ty /= l;
    const nx = -ty,
      ny = tx;
    const x = pts[i * 2] + nx * offset,
      y = pts[i * 2 + 1] + ny * offset;
    side.push([x + (nx * width) / 2, y + (ny * width) / 2, x - (nx * width) / 2, y - (ny * width) / 2]);
  }
  for (let i = 0; i + 1 < n; i++) {
    const [ax, ay, bx, by] = side[i],
      [cx, cy, dx, dy] = side[i + 1];
    pos.push(ax, ay, 0, bx, by, 0, cx, cy, 0, bx, by, 0, dx, dy, 0, cx, cy, 0);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  return g;
}
function samplePts(p: number[], n = 40) {
  const out: number[] = [];
  for (let i = 0; i <= n; i++) out.push(...bz(p, i / n));
  return out;
}
function trackMeshes(pts: number[], parent: THREE.Object3D, z: number, colors = { bed: "#3b3226", rail: "#b8c0cc" }, opacity = 1) {
  const bed = new THREE.Mesh(ribbon(pts, 1.5), mat(colors.bed, opacity));
  bed.position.z = z;
  const r1 = new THREE.Mesh(ribbon(pts, 0.14, 0.38), mat(colors.rail, opacity));
  const r2 = new THREE.Mesh(ribbon(pts, 0.14, -0.38), mat(colors.rail, opacity));
  r1.position.z = r2.position.z = z + 0.002;
  parent.add(bed, r1, r2);
}

// ---------- static scene: ground + buildings (rebuilt on new map) ----------

const mapGroup = new THREE.Group();
const trackGroup = new THREE.Group();
scene.add(mapGroup, trackGroup);

interface BuildingView {
  b: Building;
  rangeRing: THREE.Mesh;
  linkRing: THREE.Mesh;
  previewRing: THREE.Mesh;
  bar?: THREE.Mesh;
  count?: ReturnType<typeof label>;
}
let bviews: BuildingView[] = [];

function buildMap() {
  mapGroup.clear();
  rect(mapGroup, W, H, "#1d2a22", W / 2, H / 2, 0);
  // faint grid for scale
  for (let x = 10; x < W; x += 10) rect(mapGroup, 0.06, H, "#24342a", x, H / 2, 0.001);
  for (let y = 10; y < H; y += 10) rect(mapGroup, W, 0.06, "#24342a", W / 2, y, 0.001);
  bviews = world.buildings.map((b) => {
    const g = new THREE.Group();
    g.position.set(b.x, b.y, 0);
    mapGroup.add(g);
    const range = STOP_RANGE[b.kind];
    const rangeRing = ring(g, range, 0.12, "#ffffff", 0.18);
    rangeRing.position.z = 0.01;
    const linkRing = ring(g, b.half + 1.1, 0.3, "#4ade80", 0.9);
    linkRing.position.z = 0.02;
    const previewRing = ring(g, range, 0.35, "#fde047", 0.9);
    previewRing.position.z = 0.03;
    previewRing.visible = false;
    const v: BuildingView = { b, rangeRing, linkRing, previewRing };
    if (b.kind === "warehouse") {
      rect(g, b.half * 2, b.half * 2, "#6b4423", 0, 0, 0.05);
      rect(g, b.half * 2 - 0.8, b.half * 2 - 0.8, "#8a5a2b", 0, 0, 0.06);
      for (let i = -1; i <= 1; i++) rect(g, b.half * 2 - 0.8, 0.12, "#6b4423", 0, i * 1.8, 0.07);
      const l = label("WAREHOUSE", 7.4, 1.4, "#fff7ed", "#0009");
      l.mesh.position.set(0, -b.half - 1.3, 0.2);
      g.add(l.mesh);
    } else {
      rect(g, b.half * 2, b.half * 2, "#44403c", 0, 0, 0.05);
      rect(g, b.half * 2 - 0.7, b.half * 2 - 0.7, "#78716c", 0, 0, 0.06);
      // pick-axe-ish mark
      rect(g, 1.6, 0.25, "#292524", 0, 0, 0.07).rotation.z = Math.PI / 4;
      rect(g, 1.6, 0.25, "#292524", 0, 0, 0.07).rotation.z = -Math.PI / 4;
      rect(g, 3.6, 0.5, "#111", 0, -b.half - 0.7, 0.08);
      v.bar = rect(g, 3.6, 0.5, "#f59e0b", 0, -b.half - 0.7, 0.09);
      v.count = label("0", 3.4, 1.7, "#fde68a", "#000b");
      v.count.mesh.position.set(0, b.half + 1.3, 0.2);
      g.add(v.count.mesh);
    }
    return v;
  });
}

// ---------- track (rebuilt whenever it changes) ----------

let builtVersion = -1;
const segGroups = new Map<number, THREE.Group>();
const forkLabelCache = new Map<string, THREE.MeshBasicMaterial>();
function forkLabelMat(text: string, dim: boolean) {
  const key = text + dim;
  if (!forkLabelCache.has(key)) {
    const l = label(text, 2.6, 1.3, dim ? "#94a3b8" : "#ffffff", dim ? "#0008" : "#1d4ed8dd");
    forkLabelCache.set(key, l.mesh.material as THREE.MeshBasicMaterial);
  }
  return forkLabelCache.get(key)!;
}

function buildTrack() {
  builtVersion = world.version;
  trackGroup.traverse((o) => {
    if (o instanceof THREE.Mesh && o.geometry !== unit) o.geometry.dispose();
  });
  trackGroup.clear();
  segGroups.clear();
  for (const seg of world.segs.values()) {
    const g = new THREE.Group();
    trackGroup.add(g);
    segGroups.set(seg.id, g);
    trackMeshes(samplePts(seg.p), g, 0.1);
    for (const st of seg.stops) {
      // platform beside the track, plus a link to the building
      const [, , ang] = world.at(seg, st.s);
      const bx = st.building.x - st.x,
        by = st.building.y - st.y;
      const side = Math.sign(-Math.sin(ang) * bx + Math.cos(ang) * by) || 1;
      const nx = -Math.sin(ang) * side,
        ny = Math.cos(ang) * side;
      const color = st.building.kind === "warehouse" ? "#fbbf24" : "#fb923c";
      const p = rect(trackGroup, 2.4, 0.7, color, st.x + nx * 1.25, st.y + ny * 1.25, 0.12);
      p.rotation.z = ang;
      const lx = st.building.x - st.x,
        ly = st.building.y - st.y;
      const link = rect(trackGroup, Math.hypot(lx, ly), 0.12, color, st.x + lx / 2, st.y + ly / 2, 0.04, 0.5);
      link.rotation.z = Math.atan2(ly, lx);
    }
  }
  for (const n of world.nodes.values()) {
    if (!n.outs.length) {
      // end of the line: a buffer stop
      const m = rect(trackGroup, 0.5, 1.8, "#ef4444", n.x, n.y, 0.15);
      m.rotation.z = Math.atan2(n.dy, n.dx);
    } else if (world.isJunction(n)) {
      const r = ring(trackGroup, 0.75, 0.2, "#e5e7eb", 0.8);
      r.position.set(n.x, n.y, 0.15);
    }
    if (n.outs.length === 2) {
      // fork: label each branch with its share of trains, on the outside of the split
      const segs = n.outs.map((id) => world.segs.get(id)!);
      const at = segs.map((g) => world.at(g, Math.min(3.5, g.len * 0.5)));
      at.forEach(([x, y], i) => {
        const [ox, oy] = at[1 - i];
        let dx = x - ox,
          dy = y - oy;
        const l = Math.hypot(dx, dy) || 1;
        dx /= l;
        dy /= l;
        const pct = i === 0 ? n.split : 100 - n.split;
        const m = new THREE.Mesh(unit, forkLabelMat(`${pct}%`, pct === 0));
        m.scale.set(2.6, 1.3, 1);
        m.position.set(x + dx * 1.7, y + dy * 1.7, 0.45);
        trackGroup.add(m);
      });
    }
  }
  const linked = world.stopBuildings();
  for (const v of bviews) v.linkRing.visible = linked.has(v.b);
}

// direction arrows, flowing along the track
const arrowGeo = new THREE.BufferGeometry();
arrowGeo.setAttribute("position", new THREE.Float32BufferAttribute([0.45, 0, 0, -0.3, 0.38, 0, -0.3, -0.38, 0], 3));
const MAX_ARROWS = 3000;
const arrows = new THREE.InstancedMesh(arrowGeo, mat("#f1f5f9", 0.75), MAX_ARROWS);
arrows.frustumCulled = false;
arrows.position.z = 0.13;
scene.add(arrows);
const ARROW_GAP = 3.2;

// ---------- trains ----------

const MAX_CARS = 600;
const carBodies = new THREE.InstancedMesh(unit, new THREE.MeshBasicMaterial(), MAX_CARS);
const carLoads = new THREE.InstancedMesh(unit, mat("#fbbf24"), MAX_CARS);
const carCabs = new THREE.InstancedMesh(unit, mat("#0f172a"), MAX_CARS);
const ghost = new THREE.InstancedMesh(unit, mat("#ffffff", 0.45), CARS);
for (const [m, z] of [
  [carBodies, 0.3],
  [carLoads, 0.31],
  [carCabs, 0.32],
  [ghost, 0.33],
] as const) {
  m.frustumCulled = false;
  m.count = 0;
  m.position.z = z;
  scene.add(m);
}

// ---------- previews ----------

const previewGroup = new THREE.Group();
scene.add(previewGroup);
const snapA = ring(scene, 1.1, 0.28, "#ffffff");
const snapB = ring(scene, 1.1, 0.28, "#ffffff");
snapA.position.z = snapB.position.z = 0.4;
snapA.visible = snapB.visible = false;
const deleteGroup = new THREE.Group();
scene.add(deleteGroup);

function clearGroup(g: THREE.Group) {
  g.traverse((o) => {
    if (o instanceof THREE.Mesh && o.geometry !== unit) o.geometry.dispose();
  });
  g.clear();
}

let plan: TrackPlan | null = null;
let trainPlan: TrainPlan | null = null;
function showTrackPlan(p: TrackPlan | null) {
  plan = p;
  clearGroup(previewGroup);
  for (const v of bviews) v.previewRing.visible = false;
  for (const g of segGroups.values()) g.visible = true;
  if (!p || !p.p) {
    snapB.visible = false;
    return;
  }
  const ok = p.ok;
  const colors = ok ? { bed: "#14532d", rail: "#86efac" } : { bed: "#7f1d1d", rail: "#fca5a5" };
  trackMeshes(samplePts(p.p), previewGroup, 0.35, colors, 0.75);
  if (p.adjust) {
    // the piece before is re-curved to flow into this one: show it the new way
    const g = segGroups.get(p.adjust.seg.id);
    if (g) g.visible = false;
    trackMeshes(samplePts(p.adjust.p), previewGroup, 0.35, colors, 0.75);
  }
  showSnap(snapA, p.start);
  showSnap(snapB, p.end);
  if (ok) for (const v of bviews) v.previewRing.visible = p.stops.includes(v.b);
  if (!ok) setStatus(p.reason, "bad");
  else if (p.stops.length) setStatus(`Creates a stop at ${p.stops.map((b) => b.name).join(" and ")}`, "good");
  else setStatus("Release to build", "");
}
function showSnap(m: THREE.Mesh, s: TrackPlan["start"]) {
  m.visible = s.kind !== "free";
  m.position.set(s.x, s.y, 0.4);
  (m.material as THREE.MeshBasicMaterial).color.set(s.kind === "node" ? "#ffffff" : "#67e8f9");
}

const statusEl = document.getElementById("status")!;
function setStatus(text: string, cls: "" | "good" | "bad" = "") {
  statusEl.textContent = text;
  statusEl.className = cls;
}

// ---------- tools ----------

type Tool = "track" | "train" | "delete";
let tool: Tool = "track";
const HINTS: Record<Tool, string> = {
  track:
    "Drag to lay track. Start or end near existing track to join it (it snaps); starting partway along a track makes a fork, ending on one makes a merge. Keep extending a line and its last piece bends to flow into the next. Track is one-way: arrows show the direction. Tap a fork to change how trains split there. Track near a mine or the warehouse makes a stop.",
  train: "Tap a track to place a train there (it needs room behind it).",
  delete: "Tap a train or a piece of track to remove it.",
};
function setTool(t: Tool) {
  tool = t;
  document.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach((b) => b.classList.toggle("on", b.dataset.tool === t));
  document.getElementById("toolHint")!.textContent = HINTS[t];
  showTrackPlan(null);
  snapA.visible = false;
  trainPlan = null;
  clearGroup(deleteGroup);
  setStatus("");
}
document.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach((b) => b.addEventListener("click", () => setTool(b.dataset.tool as Tool)));

// ---------- change markers for the graph ----------

const changeTicks: number[] = [];
function markChange() {
  const t = Math.floor(world.time);
  if (changeTicks[changeTicks.length - 1] !== t) changeTicks.push(t);
  while (changeTicks.length && changeTicks[0] < t - HISTORY) changeTicks.shift();
  save();
}

// ---------- pointer input ----------

function toWorld(clientX: number, clientY: number) {
  const box = canvas.getBoundingClientRect();
  const v = new THREE.Vector3(((clientX - box.left) / box.width) * 2 - 1, -((clientY - box.top) / box.height) * 2 + 1, 0);
  v.unproject(camera);
  return v;
}
const snapR = () => Math.max(1.2, 16 * unitsPerPx());

const pointers = new Map<number, { x: number; y: number }>();
let drag: { x: number; y: number; sx: number; sy: number } | null = null;
let pinchDist = 0;
let pinchMid: { x: number; y: number } | null = null;

function hover(cx: number, cy: number) {
  const p = toWorld(cx, cy);
  if (tool === "track") {
    const s = world.snapAt(p.x, p.y, snapR());
    showSnap(snapA, s);
    if (s.kind === "node" && s.node.outs.length === 2) setStatus(`Fork ${s.node.split}% / ${100 - s.node.split}% — tap to change`, "");
    else if (statusEl.textContent?.startsWith("Fork ")) setStatus("");
  } else if (tool === "train") {
    trainPlan = world.planTrain(p.x, p.y, snapR());
    setStatus(trainPlan.ok ? "Tap to place a train" : trainPlan.reason, trainPlan.ok ? "" : "bad");
  } else {
    clearGroup(deleteGroup);
    const t = world.trainAt(p.x, p.y, 2);
    if (t) for (const [x, y, a] of world.carPoses(t.path, t.s)) rect(deleteGroup, CAR_LEN + 0.6, CAR_W + 0.6, "#ef4444", x, y, 0.29, 0.8).rotation.z = a;
    else {
      const q = world.nearestSeg(p.x, p.y, snapR());
      if (q) trackMeshes(samplePts(q.seg.p), deleteGroup, 0.36, { bed: "#b91c1c", rail: "#fecaca" }, 0.8);
    }
  }
}

canvas.addEventListener("pointerdown", (e) => {
  try {
    canvas.setPointerCapture(e.pointerId);
  } catch {
    /* synthetic events */
  }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2) {
    drag = null;
    showTrackPlan(null);
    const [a, b] = [...pointers.values()];
    pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
    pinchMid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    return;
  }
  if (e.button === 1 || e.button === 2) return;
  const p = toWorld(e.clientX, e.clientY);
  if (tool === "track") {
    drag = { x: p.x, y: p.y, sx: e.clientX, sy: e.clientY };
    showSnap(snapA, world.snapAt(p.x, p.y, snapR()));
  } else hover(e.clientX, e.clientY);
});

canvas.addEventListener("pointermove", (e) => {
  const prev = pointers.get(e.pointerId);
  if (prev && pointers.size === 2) {
    prev.x = e.clientX;
    prev.y = e.clientY;
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    if (pinchMid) {
      const w0 = toWorld(pinchMid.x, pinchMid.y),
        w1 = toWorld(mid.x, mid.y);
      view.cx -= w1.x - w0.x;
      view.cy -= w1.y - w0.y;
    }
    if (pinchDist > 0) zoom = Math.max(1, Math.min(10, zoom * (d / pinchDist)));
    pinchDist = d;
    pinchMid = mid;
    clampView();
    updateCamera();
    return;
  }
  if (prev) {
    prev.x = e.clientX;
    prev.y = e.clientY;
  }
  if (prev && (e.buttons & 6) !== 0) {
    // right / middle drag pans
    const a = toWorld(e.clientX - e.movementX, e.clientY - e.movementY),
      b = toWorld(e.clientX, e.clientY);
    view.cx -= b.x - a.x;
    view.cy -= b.y - a.y;
    clampView();
    updateCamera();
    return;
  }
  if (tool === "track" && drag) {
    const p = toWorld(e.clientX, e.clientY);
    showTrackPlan(world.planTrack(drag.x, drag.y, p.x, p.y, snapR()));
  } else hover(e.clientX, e.clientY);
});

function endPointer(e: PointerEvent, cancelled: boolean) {
  const wasPinch = pointers.size === 2;
  pointers.delete(e.pointerId);
  if (wasPinch) {
    pinchMid = null;
    return;
  }
  if (cancelled || e.button === 1 || e.button === 2) return;
  const p = toWorld(e.clientX, e.clientY);
  if (tool === "track") {
    const tap = drag && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 8;
    const fork = tap ? world.snapAt(drag!.x, drag!.y, snapR()) : null;
    if (fork && fork.kind === "node" && fork.node.outs.length === 2) {
      world.cycleFork(fork.node);
      markChange();
      setStatus(`Fork ${fork.node.split}% / ${100 - fork.node.split}%`, "good");
    } else if (drag && plan?.ok) {
      world.commitTrack(plan);
      markChange();
      setStatus(plan.stops.length ? `Stop created at ${plan.stops.map((b) => b.name).join(" and ")}` : "", "good");
    } else if (drag && plan && !plan.ok) setStatus(plan.reason, "bad");
    drag = null;
    showTrackPlan(null);
    snapA.visible = false;
  } else if (tool === "train") {
    const tp = world.planTrain(p.x, p.y, snapR());
    if (tp.ok) {
      world.placeTrain(tp);
      markChange();
      setStatus("Train placed", "good");
    } else setStatus(tp.reason, "bad");
  } else {
    const t = world.trainAt(p.x, p.y, 2);
    if (t) world.removeTrain(t);
    else {
      const q = world.nearestSeg(p.x, p.y, snapR());
      if (q) world.deleteSeg(q.seg);
    }
    if (t || world.version !== builtVersion) markChange();
    clearGroup(deleteGroup);
  }
}
canvas.addEventListener("pointerup", (e) => endPointer(e, false));
canvas.addEventListener("pointercancel", (e) => endPointer(e, true));
canvas.addEventListener("pointerleave", () => {
  if (!drag) {
    snapA.visible = false;
    clearGroup(deleteGroup);
    trainPlan = null;
  }
});
canvas.addEventListener("contextmenu", (e) => e.preventDefault());
function clampView() {
  view.cx = Math.max(0, Math.min(W, view.cx));
  view.cy = Math.max(0, Math.min(H, view.cy));
  if (zoom <= 1) {
    view.cx = W / 2;
    view.cy = H / 2;
  }
}
canvas.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    const before = toWorld(e.clientX, e.clientY);
    zoom = Math.max(1, Math.min(10, zoom * Math.exp(-e.deltaY * 0.0015)));
    updateCamera();
    const after = toWorld(e.clientX, e.clientY);
    view.cx += before.x - after.x;
    view.cy += before.y - after.y;
    clampView();
    updateCamera();
  },
  { passive: false },
);

// ---------- panel ----------

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
let speed = 1;
const speedEl = $<HTMLInputElement>("#speed");
const setSpeed = () => {
  speed = Number(speedEl.value);
  $("#speedLabel").textContent = speed === 0 ? "paused" : `${speed}×`;
};
speedEl.addEventListener("input", setSpeed);
setSpeed();

$("#clearTrains").addEventListener("click", () => {
  [...world.trains].forEach((t) => world.removeTrain(t));
  markChange();
});
$("#clearTrack").addEventListener("click", () => {
  if (!world.segs.size || confirm("Remove all track and trains?")) {
    world.clearTrack();
    markChange();
  }
});
$("#newMap").addEventListener("click", () => {
  if (world.segs.size && !confirm("Start a new map? Your track will be removed.")) return;
  world = new World();
  changeTicks.length = 0;
  buildMap();
  buildTrack();
  save();
});

const statsEl = $("#stats");
function updateStats() {
  $("#clock").textContent = `tick ${Math.floor(world.time)}`;
  $("#per10").textContent = world.rate().toFixed(2);
  const onTrains = world.trains.reduce((a, t) => a + t.cargo, 0);
  const atMines = world.mines.reduce((a, m) => a + m.cargo, 0);
  const rows: [string, string][] = [
    ["Delivered total", String(world.delivered)],
    ["Trains", String(world.trains.length)],
    ["Cargo on trains", String(onTrains)],
    ["Cargo waiting at mines", String(atMines)],
    ["Stops", String([...world.segs.values()].reduce((a, s) => a + s.stops.length, 0))],
  ];
  statsEl.innerHTML = rows.map(([k, v]) => `<span>${k}</span><b>${v}</b>`).join("");
  drawGraph();
}
setInterval(updateStats, 250);

const graph = $<HTMLCanvasElement>("#graph");
function niceMax(v: number) {
  const mag = Math.pow(10, Math.floor(Math.log10(Math.max(v, 1))));
  for (const k of [1, 2, 2.5, 5, 10]) if (k * mag >= v) return k * mag;
  return 10 * mag;
}
function drawGraph() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const Wc = graph.clientWidth,
    Hc = graph.clientHeight;
  if (!Wc || !Hc) return;
  if (graph.width !== Math.round(Wc * dpr)) {
    graph.width = Math.round(Wc * dpr);
    graph.height = Math.round(Hc * dpr);
  }
  const g = graph.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, Wc, Hc);
  const hist = world.history;
  const pad = { l: 30, r: 6, t: 8, b: 6 };
  const pw = Wc - pad.l - pad.r,
    ph = Hc - pad.t - pad.b;
  const top = niceMax(Math.max(1, ...hist) * 1.1);
  const xOf = (i: number) => pad.l + (i / (HISTORY - 1)) * pw;
  const yOf = (v: number) => pad.t + ph - (v / top) * ph;
  g.font = "10px system-ui, sans-serif";
  g.textAlign = "right";
  g.textBaseline = "middle";
  for (let k = 0; k <= 4; k++) {
    const v = (top * k) / 4,
      y = yOf(v);
    g.strokeStyle = k === 0 ? "#3a4350" : "#262c35";
    g.beginPath();
    g.moveTo(pad.l, y);
    g.lineTo(Wc - pad.r, y);
    g.stroke();
    if (k % 2 === 0) {
      g.fillStyle = "#9aa3ae";
      g.fillText(String(+v.toFixed(2)), pad.l - 4, y);
    }
  }
  const now = Math.floor(world.time);
  g.strokeStyle = "#4ea8de88";
  g.setLineDash([3, 3]);
  for (const t of changeTicks) {
    const i = HISTORY - 1 - (now - t);
    if (i < 0) continue;
    g.beginPath();
    g.moveTo(xOf(i), pad.t);
    g.lineTo(xOf(i), pad.t + ph);
    g.stroke();
  }
  g.setLineDash([]);
  if (!hist.length) return;
  const off = HISTORY - hist.length;
  g.beginPath();
  hist.forEach((v, k) => (k ? g.lineTo(xOf(off + k), yOf(v)) : g.moveTo(xOf(off + k), yOf(v))));
  g.strokeStyle = "#fbbf24";
  g.lineWidth = 1.8;
  g.stroke();
  g.lineWidth = 1;
}

// ---------- frame loop ----------

const mtx = new THREE.Matrix4();
const col = new THREE.Color();
function place(m: THREE.InstancedMesh, i: number, x: number, y: number, a: number, lx: number, ly: number, sx: number, sy: number) {
  const c = Math.cos(a),
    s = Math.sin(a);
  mtx.makeRotationZ(a);
  mtx.scale(new THREE.Vector3(sx, sy, 1));
  mtx.setPosition(x + c * lx - s * ly, y + s * lx + c * ly, 0);
  m.setMatrixAt(i, mtx);
}

function drawTrains() {
  let n = 0,
    nl = 0,
    nc = 0;
  for (const t of world.trains) {
    const poses = world.carPoses(t.path, t.s);
    poses.forEach(([x, y, a], ci) => {
      place(carBodies, n, x, y, a, 0, 0, CAR_LEN, CAR_W);
      col.setHex(t.color);
      if (ci > 0) col.multiplyScalar(0.82);
      carBodies.setColorAt(n, col);
      n++;
      const fill = Math.max(0, Math.min(CAR_CAP, t.cargo - ci * CAR_CAP)) / CAR_CAP;
      if (fill > 0) place(carLoads, nl++, x, y, a, (-(1 - fill) * (CAR_LEN - 0.5)) / 2, 0, (CAR_LEN - 0.5) * fill, CAR_W - 0.45);
      if (ci === 0) place(carCabs, nc++, x, y, a, CAR_LEN / 2 - 0.3, 0, 0.4, CAR_W - 0.3);
    });
  }
  carBodies.count = n;
  carLoads.count = nl;
  carCabs.count = nc;
  for (const m of [carBodies, carLoads, carCabs]) m.instanceMatrix.needsUpdate = true;
  if (carBodies.instanceColor) carBodies.instanceColor.needsUpdate = true;
  // placement ghost
  ghost.count = 0;
  if (tool === "train" && trainPlan && trainPlan.path.length) {
    const poses = world.carPoses(trainPlan.path, trainPlan.s);
    poses.forEach(([x, y, a], i) => place(ghost, i, x, y, a, 0, 0, CAR_LEN, CAR_W));
    ghost.count = poses.length;
    (ghost.material as THREE.MeshBasicMaterial).color.set(trainPlan.ok ? "#ffffff" : "#ef4444");
    ghost.instanceMatrix.needsUpdate = true;
  }
}

function drawArrows(now: number) {
  const off = ((now / 1000) * 1.6) % ARROW_GAP;
  let n = 0;
  for (const seg of world.segs.values())
    for (let s = off + 0.8; s < seg.len - 0.4 && n < MAX_ARROWS; s += ARROW_GAP) {
      const [x, y, a] = world.at(seg, s);
      place(arrows, n++, x, y, a, 0, 0, 1, 1);
    }
  arrows.count = n;
  arrows.instanceMatrix.needsUpdate = true;
}

function drawBuildings(now: number) {
  const pulse = 1 + 0.06 * Math.sin(now / 150);
  for (const v of bviews) {
    v.rangeRing.visible = tool === "track";
    if (v.previewRing.visible) v.previewRing.scale.set(pulse, pulse, 1);
    if (v.bar && v.count) {
      const f = v.b.cargo / MINE_CAP;
      v.bar.scale.x = Math.max(0.001, 3.6 * f);
      v.bar.position.x = -1.8 + 1.8 * f;
      (v.bar.material as THREE.MeshBasicMaterial).color.set(f >= 1 ? "#ef4444" : "#f59e0b");
      v.count.set(String(v.b.cargo));
    }
  }
}

const STEP = 0.05; // ticks per simulation step
let acc = 0;
let last = performance.now();
function frame(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  acc += dt * speed;
  let n = 0;
  while (acc >= STEP && n < 400) {
    world.step(STEP);
    acc -= STEP;
    n++;
  }
  if (acc >= STEP) acc = 0;
  if (world.version !== builtVersion) buildTrack();
  drawArrows(now);
  drawTrains();
  drawBuildings(now);
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

buildMap();
buildTrack();
setTool("track");
updateCamera();
updateStats();
requestAnimationFrame(frame);

// for poking at in the console
(window as unknown as { world: () => World }).world = () => world;
