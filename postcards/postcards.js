// KCC AR postcards (/postcards/, 2026-11-18). Each postcard front is one MindAR target
// (data/postcards.mind, index i == data/cards.json[i]). A flat card tracks well, so unlike
// the cup page the full anchor pose is used: the landmark's splat model stands upright on
// the card (model +Y along the card's normal) and "rises" when the card is found.
// Cards without a model yet show their text and "coming soon".
// 2026-11-22 (iPhone video: the model lay on the card held in the hand, seen from the top, small):
// like on the cup, the model now stands ABOVE the card's top edge, upright by the phone's gravity,
// leaning a little towards the viewer, and bigger. ?oncard = the old placement (on the card).
// 2026-11-22 (2): bigger (footprint 0.3 -> 0.45), a little higher (gap 0.03 -> 0.08), and above the
// top edge also when the card lies on a table (then it stands upright just behind the far edge) —
// the "on the card" mode switched on too often with the card held at an angle.
// 2026-11-22 (3) (video: looking down at the card, the upright model was seen from the top as a big
// blob over the card): the model is now stood up relative to the SCREEN — seen from the side with a
// slight lean, whatever the card's angle — and placed above the card's highest point on screen with a
// gap, so it never covers the card, in the hand or on a table.
// ?debug shows a status line; ?full / ?mid / ?lite pick the model quality (Android: mid,
// the quality chosen on the cup test page 2026-11-14).
import * as THREE from "three";
import * as GS from "splats";
import { MindARThree } from "mindar-image-three";

const params = new URLSearchParams(location.search);
const ANDROID = /Android/i.test(navigator.userAgent);
const QUALITY = params.has("full") ? "full" : params.has("mid") ? "mid" : params.has("lite") ? "lite" : ANDROID ? "mid" : "full";
const DEBUG = params.has("debug");
const FOOTPRINT = 0.55 * (params.has("size") ? parseFloat(params.get("size")) : 1);   // model ground radius, card widths
const RISE_MS = 900;
const ONCARD = params.has("oncard");
const LEAN = 0.25;        // rad, top towards the viewer (cup page 13d: 0.2-0.28); a card may set its own "lean"
const LEAN_PARAM = params.has("lean") ? parseFloat(params.get("lean")) : null;   // ?lean=0.4 to try a value on the phone
const TILT = params.has("tilt") ? parseFloat(params.get("tilt")) : 0.85;   // Butter Slip: forward lean × 0.85 (user 14.12: 15% less)
const BS_GAP = params.has("gap") ? parseFloat(params.get("gap")) : 0;   // Butter Slip: card widths card edge → ground (user 14.12: 0)
const FOLLOW = new Set(["butter-slip"]);   // cards on the new placement (user 14.12: only Butter Slip; the rest stay as approved 12.12)
const MIN_ELEV = 0.15;  // rad, Butter Slip: the camera stays at least this far above the model's ground plane
const YAW_MAX = (params.has("yawmax") ? parseFloat(params.get("yawmax")) : 35) * Math.PI / 180;   // Butter Slip: max turn with the card
const GAP = 0.15;         // card widths between the card's top edge and the model's ground

// Gravity "up" in camera axes (x right, y up, z towards the viewer), as on the cup page.
const gravityUp = new THREE.Vector3(0, 1, 0);
let hasGravity = false;
const _g = new THREE.Vector3();
addEventListener("deviceorientation", (e) => {
  if (e.beta == null || e.gamma == null) return;
  const b = THREE.MathUtils.degToRad(e.beta), g = THREE.MathUtils.degToRad(e.gamma);
  _g.set(-Math.sin(g) * Math.cos(b), Math.sin(b), Math.cos(g) * Math.cos(b));
  const a = THREE.MathUtils.degToRad(screen.orientation?.angle || 0);
  _g.set(_g.x * Math.cos(a) + _g.y * Math.sin(a), -_g.x * Math.sin(a) + _g.y * Math.cos(a), _g.z).normalize();
  if (!hasGravity) { gravityUp.copy(_g); hasGravity = true; } else gravityUp.lerp(_g, 0.2).normalize();
});

const $ = (s) => document.querySelector(s);
const hint = $("#hint"), card = $("#card"), dbg = $("#debug");
const state = { target: "-", model: "-", load: "-", fps: 0 };
window.kccPostcards = state;
if (DEBUG) dbg.style.display = "block";
const show = () => { if (DEBUG) dbg.textContent = `target ${state.target} · ${state.model} · load ${state.load} · ${state.fps} fps · ${ANDROID ? "android" : "ios"} ${QUALITY} · ${state.mode || "-"} · ${hasGravity ? "gravity" : "no gravity"}`; };

function showCard(c) {
  if (!c) { card.style.display = "none"; hint.classList.remove("hidden"); return; }
  card.querySelector("h2").textContent = c.name;
  card.querySelector(".blurb").textContent = c.blurb;
  card.querySelector(".soon").classList.toggle("hidden", !!c.model);
  card.style.display = "block"; hint.classList.add("hidden");
}

const viewer = new GS.DropInViewer({
  gpuAcceleratedSort: false, sharedMemoryForWorkers: false, integerBasedSort: true,
  dynamicScene: true, sphericalHarmonicsDegree: 0, logLevel: GS.LogLevel.None,
});
// rig = where the model stands (card widths) with +Y = its up and +Z towards the camera;
// holder = lean + lift; spin = turn.
const rig = new THREE.Group(), holder = new THREE.Group(), spin = new THREE.Group();
spin.add(viewer); holder.add(spin); rig.add(holder);
rig.visible = false;
state.mode = "-";

let current = null, loadedUrl = null, riseAt = 0, userYaw = 0, phase = 0, drag = null;
const MAX_LEAN = 1.0;   // rad, cap of the anti-cellar lean below
addEventListener("pointerdown", (e) => { if (e.target.id !== "start") drag = e.clientX; });
addEventListener("pointermove", (e) => { if (drag !== null) { userYaw += (e.clientX - drag) * 0.01; drag = e.clientX; } });
addEventListener("pointerup", () => { drag = null; });
addEventListener("pointercancel", () => { drag = null; });

const modelUrl = (c) => QUALITY === "full" ? c.model : c.model.replace(".compressed.ply", `-${QUALITY}.compressed.ply`);
async function loadModel(c) {
  const url = modelUrl(c);
  if (loadedUrl === url) return;
  loadedUrl = url;
  const t0 = performance.now();
  state.load = "…"; show();
  if (viewer.getSceneCount() > 0) await viewer.removeSplatScene(0, false);
  // This renderer treats +Y as down, so turn the model upright (180° about X) — as on the cup page.
  await viewer.addSplatScene(url, { showLoadingUI: false, splatAlphaRemovalThreshold: 5, rotation: [1, 0, 0, 0] });
  if (loadedUrl !== url) return;   // another card took over while loading
  state.load = ((performance.now() - t0) / 1000).toFixed(1) + " s"; show();
  riseAt = performance.now();
}

async function start() {
  const err = $("#err");
  try { if (typeof DeviceOrientationEvent?.requestPermission === "function") await DeviceOrientationEvent.requestPermission(); } catch {}
  const cards = await (await fetch("data/cards.json" + new URL(import.meta.url).search)).json();   // ?v= of this build
  const mindar = new MindARThree({
    container: $("#stage"), imageTargetSrc: "data/postcards.mind", maxTrack: 1,
    uiLoading: "no", uiScanning: "no", uiError: "no",
    filterMinCF: 0.0005, filterBeta: 0.01, missTolerance: 10,
  });
  const { renderer, scene, camera } = mindar;
  renderer.setPixelRatio(1);   // cup test 2026-11-03: full Retina resolution halves the frame rate
  // MindAR works in target pixels, far too large for the splat sort: the model gets its own
  // scene at card-width scale with the anchor pose shrunk to match (as on the cup page).
  const splatScene = new THREE.Scene(), splatCamera = new THREE.PerspectiveCamera();
  splatScene.add(rig);
  renderer.autoClear = false;
  const pos = new THREE.Vector3(), size = new THREE.Vector3(), rot = new THREE.Quaternion();
  const nrm = new THREE.Vector3(), cy = new THREE.Vector3(), up = new THREE.Vector3(), toCam = new THREE.Vector3(),
    side = new THREE.Vector3(), goal = new THREE.Vector3(), basis = new THREE.Matrix4(), goalQ = new THREE.Quaternion();
  let trackedIndex = -1;
  let tracked = null;
  cards.forEach((c, i) => {
    const anchor = mindar.addAnchor(i);
    anchor.onTargetFound = () => {
      tracked = anchor; trackedIndex = i; state.target = c.slug; showCard(c);
      rig.userData.placed = false;
      if (!c.model) { current = null; rig.visible = false; state.model = "none"; show(); return; }
      current = c; state.model = c.name; rig.visible = true; show();
      userYaw = 0; phase = 0; riseAt = performance.now();
      loadModel(c).catch((e) => { state.load = "ERROR " + e.message; show(); });
    };
    anchor.onTargetLost = () => {
      if (tracked !== anchor) return;
      tracked = null; rig.visible = false; state.target = "lost"; showCard(null); show();
    };
  });
  await mindar.start();
  $("#intro").classList.add("hidden"); hint.classList.remove("hidden");
  let n = 0, t0 = performance.now();
  renderer.setAnimationLoop(() => {
    renderer.clear();
    renderer.render(scene, camera);
    if (tracked && current && tracked.group.visible) {
      tracked.group.updateWorldMatrix(true, false);
      tracked.group.matrixWorld.decompose(pos, rot, size);
      pos.divideScalar(size.x);                       // card centre, card widths
      nrm.set(0, 0, 1).applyQuaternion(rot);          // card face normal
      cy.set(0, 1, 0).applyQuaternion(rot);           // card "up" (top edge of the picture)
      const dims = mindar.controller?.markerDimensions?.[trackedIndex];
      const halfH = dims ? dims[1] / dims[0] / 2 : 0.35;
      if (!FOLLOW.has(current.slug)) {
      // ── approved 13q placement (12.12) — all cards except Butter Slip; do not change ──
        const flat = ONCARD;
        state.mode = flat ? "on card" : "above";
        if (flat) { up.copy(nrm); goal.copy(pos).addScaledVector(nrm, 0.01); }
        else {
          // highest point of the card on screen (screen y = y / -z), at the card centre's depth
          const cx = side.set(1, 0, 0).applyQuaternion(rot);
          let top = -Infinity;
          for (const [a, b] of [[0.5, halfH], [-0.5, halfH], [0.5, -halfH], [-0.5, -halfH]]) {
            goal.copy(pos).addScaledVector(cx, a).addScaledVector(cy, b);
            if (goal.z < -1e-3) top = Math.max(top, goal.y / -goal.z);
          }
          const depth = Math.max(0.05, -pos.z);
          goal.copy(pos);
          if (top > -Infinity) goal.y = top * depth;
          goal.y += GAP;
          up.set(0, 1, 0);   // screen up: the model is always seen from the side
        }
        toCam.copy(goal).negate().addScaledVector(up, goal.dot(up));   // towards the camera, level
        if (toCam.lengthSq() < 1e-8) toCam.copy(nrm);
        toCam.normalize(); side.crossVectors(up, toCam).normalize(); toCam.crossVectors(side, up);
        goalQ.setFromRotationMatrix(basis.makeBasis(side, up, toCam));
        if (rig.userData.placed && rig.userData.flat === flat) { rig.position.lerp(goal, 0.35); rig.quaternion.slerp(goalQ, 0.35); }
        else { rig.position.copy(goal); rig.quaternion.copy(goalQ); rig.userData.placed = true; rig.userData.flat = flat; }
        // Rise: grow with an ease-out over RISE_MS, then turn slowly.
        const t = Math.min(1, (performance.now() - riseAt) / RISE_MS), ease = 1 - Math.pow(1 - t, 3);
        const k = Math.max(0.001, (FOOTPRINT / current.r) * ease);
        holder.scale.setScalar(k);
        // Anti-cellar (user 12.12: tipping the card back lifted the model on screen, we looked up at it and saw
        // under the ground). elev = the camera's height angle over the model in the screen-up frame (< 0 = looking
        // up at it): lean more when looking up, less when looking down, so the ground always faces the camera
        // (elev + lean > 0). Gravity is NOT used here on purpose — see 2026-11-22 (3) above.
        let lean = LEAN_PARAM ?? current.lean ?? LEAN;
        if (!flat) {
          const elev = Math.asin(Math.max(-1, Math.min(1, -goal.clone().normalize().dot(up))));
          lean = Math.max(0, Math.min(MAX_LEAN, lean - elev, Math.max(lean, 0.15 - elev)));
        }
        holder.rotation.x = rig.userData.lean = flat ? 0 : (rig.userData.lean ?? lean) + (lean - (rig.userData.lean ?? lean)) * 0.15;
        lean = holder.rotation.x;
        // leaning tips the front of the ground disc down: lift it so it stays over the edge
        holder.position.set(0, flat ? 0 : current.r * k * Math.sin(lean), 0);
        if (drag === null) phase += 0.004;
        // sweep (Smithwick's, Butter Slip — seen from one side only): sway ±sweep° instead of a full turn
        spin.rotation.y = userYaw + (current.sweep ? Math.sin(phase * 2.2) * current.sweep * Math.PI / 180 : phase);
      } else {
      // ── Butter Slip only (user 14.12; not approved yet): follows the card's turn, no cellar, 15% less lean,
      // ground exactly on the card's top edge ──
        const flat = ONCARD;
        state.mode = flat ? "on card" : "above";
        if (flat) { up.copy(nrm); goal.copy(pos).addScaledVector(nrm, 0.01); }
        else {
          // highest point of the card on screen (screen y = y / -z), at the card centre's depth
          const cx = side.set(1, 0, 0).applyQuaternion(rot);
          let top = -Infinity;
          for (const [a, b] of [[0.5, halfH], [-0.5, halfH], [0.5, -halfH], [-0.5, -halfH]]) {
            goal.copy(pos).addScaledVector(cx, a).addScaledVector(cy, b);
            if (goal.z < -1e-3) top = Math.max(top, goal.y / -goal.z);
          }
          // User 14.12: the model starts exactly where the card ends — its ground's lowest point on screen sits on
          // the card's top edge (set below, after the lean is known); x and depth follow the card.
          const depth = Math.max(0.05, -pos.z);
          goal.copy(pos);
          if (top > -Infinity) goal.y = top * depth; else { top = (pos.y + halfH) / depth; goal.y = pos.y + halfH; }
          rig.userData.top = top; rig.userData.depth = depth;
          up.set(0, 1, 0);   // screen up: the model is always seen from the side
        }
        toCam.copy(goal).negate().addScaledVector(up, goal.dot(up));   // towards the camera, level
        if (toCam.lengthSq() < 1e-8) toCam.copy(nrm);
        toCam.normalize();
        // User 12.12 (3): the model repeats the card's turn in the hand. Yaw = the card face's turn about screen-up
        // relative to "facing the camera" (one-sided scans — cards with sweep — capped at ±YAW_MAX); pitch = the
        // card's tip towards/away from the viewer, added to the card's lean, but never less than needed to keep
        // the camera MIN_ELEV above the ground (no "cellar" when the card is tipped back).
        let yaw = 0, pitch = 0;
        if (!flat) {
          const fx = nrm.dot(side.crossVectors(up, toCam).normalize()), fz = nrm.dot(toCam);
          if (fx * fx + fz * fz > 1e-4) yaw = Math.atan2(fx, fz);   // card face turned +θ about up → model turns +θ
          if (current.sweep) yaw = Math.max(-YAW_MAX, Math.min(YAW_MAX, yaw));
          pitch = Math.atan2(cy.dot(toCam), cy.dot(up));
          toCam.applyAxisAngle(up, yaw);
        }
        side.crossVectors(up, toCam).normalize(); toCam.crossVectors(side, up);
        goalQ.setFromRotationMatrix(basis.makeBasis(side, up, toCam));
        // Rise: grow with an ease-out over RISE_MS, then turn slowly.
        const t = Math.min(1, (performance.now() - riseAt) / RISE_MS), ease = 1 - Math.pow(1 - t, 3);
        const k = Math.max(0.001, (FOOTPRINT / current.r) * ease);
        holder.scale.setScalar(k);
        // lean = card lean + card pitch, clamped: e0 = the camera's height angle over the level model (< 0 = we look
        // up at it); the ground faces us while e0 + lean·cos(yaw) >= MIN_ELEV.
        let lean = 0;
        if (!flat) {
          const e0 = Math.asin(Math.max(-1, Math.min(1, -goal.clone().normalize().dot(up))));
          const minLean = (MIN_ELEV - e0) / Math.max(0.5, Math.cos(yaw));
          lean = Math.max(0, minLean, Math.min(MAX_LEAN, ((LEAN_PARAM ?? current.lean ?? LEAN) + pitch) * TILT));
          lean = Math.min(lean, Math.max(MAX_LEAN, minLean));
          rig.userData.lean = rig.userData.lean === undefined ? lean : rig.userData.lean + (lean - rig.userData.lean) * 0.3;
          lean = rig.userData.lean;
        }
        if (!flat) {
          // Sit the ground on the card's top edge: the lowest on-screen point of the model's ground ring (radius r,
          // leaned, turned) must be at the card's top. Two passes (moving the model changes the projection a little).
          const cl = Math.cos(lean), sl = Math.sin(lean), R = current.r * k;
          for (let pass = 0; pass < 2; pass++) {
            let low = Infinity;
            for (let i = 0; i < 24; i++) {
              const ph = i * Math.PI / 12, z = R * Math.sin(ph);
              cy.set(R * Math.cos(ph), -z * sl, z * cl).applyQuaternion(goalQ).add(goal);
              if (cy.z < -1e-3) low = Math.min(low, cy.y / -cy.z);
            }
            if (low < Infinity) goal.y += (rig.userData.top - low) * rig.userData.depth;
          }
          goal.y += BS_GAP;
        }
        if (rig.userData.placed && rig.userData.flat === flat) { rig.position.lerp(goal, 0.35); rig.quaternion.slerp(goalQ, 0.35); }
        else { rig.position.copy(goal); rig.quaternion.copy(goalQ); rig.userData.placed = true; rig.userData.flat = flat; }
        holder.rotation.x = lean;
        holder.position.set(0, 0, 0);   // the ground ring is placed on the card edge above
        if (drag === null) phase += 0.004;
        // one-sided scans (sweep: Smithwick's, Butter Slip): no automatic sway any more (user 12.12 (3)) — they turn
        // only with the card (yaw above) or a finger drag; all-round models keep their slow turn on top of that.
        spin.rotation.y = userYaw + (current.sweep ? 0 : phase);
      }
      splatCamera.projectionMatrix.copy(camera.projectionMatrix);
      // MindAR's near plane is 10, past the shrunk model; use near 0.01, far 100.
      splatCamera.projectionMatrix.elements[10] = -100.01 / 99.99;
      splatCamera.projectionMatrix.elements[14] = -2 / 99.99;
      splatCamera.projectionMatrixInverse.copy(splatCamera.projectionMatrix).invert();
      renderer.render(splatScene, splatCamera);
    }
    if (++n === 30) { const now = performance.now(); state.fps = Math.round(30000 / (now - t0)); n = 0; t0 = now; show(); }
  });
}

show();
$("#start").onclick = () => {
  $("#start").disabled = true;
  start().catch((e) => {
    $("#err").textContent = "Camera could not start: " + e.message;
    $("#start").disabled = false;
  });
};
