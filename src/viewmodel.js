// viewmodel.js — first-person held-item viewmodel + view-bob + swing + block-break crack.
//
// This module renders a SEPARATE overlay scene on top of the main world render so the
// held item/hand can never clip into geometry. It also owns a "break crack" mesh that
// lives in the MAIN world scene (added in the constructor) and tracks the targeted block.
//
// Design goals (the whole point): make it FEEL like Minecraft — everything is time-based,
// eased, and smoothly interpolated. No popping, no jerky steps.
//
//   import { ViewModel } from "./viewmodel.js";
//   const vm = new ViewModel(renderer, scene);
//   // each frame:
//   vm.setState(dt, playerMoving, playerSprinting);
//   vm.setHeldBlock(selectedBlockId);     // cheap if unchanged
//   vm.setBreakProgress(mining, bx, by, bz, progress01);
//   // ... render main scene ...
//   vm.render(camera);                    // draws the hand overlay on top
//   // on mine/use click: vm.swing();

import * as THREE from "three";
import { drawTileIcon } from "./textures.js";
import { BLOCKS } from "./world.js";

// ---- tiny math helpers (all guarded against NaN so render() never throws) ----
const TAU = Math.PI * 2;

function lerp(a, b, t) {
  return a + (b - a) * t;
}
// Frame-rate independent exponential smoothing. `rate` is roughly "how snappy" (1/sec).
// Returns the new value approached toward `target` over `dt`.
function damp(current, target, rate, dt) {
  const t = 1 - Math.exp(-rate * dt);
  return lerp(current, target, t);
}
function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
function safe(v, fallback = 0) {
  return Number.isFinite(v) ? v : fallback;
}
// easeOutCubic — fast start, gentle settle. Good for swings.
function easeOutCubic(t) {
  const u = 1 - clamp01(t);
  return 1 - u * u * u;
}

// Pick a representative atlas tile for a held block id.
function iconTileForBlock(blockId) {
  const b = BLOCKS[blockId];
  if (!b) return 0;
  return b.all ?? b.side ?? b.top ?? 0;
}

export class ViewModel {
  /**
   * @param {THREE.WebGLRenderer} renderer  shared renderer (we draw an overlay pass)
   * @param {THREE.Scene} mainScene          the world scene; the break-crack mesh is added here
   */
  constructor(renderer, mainScene) {
    this.renderer = renderer;
    this.mainScene = mainScene || null;

    // ---- Overlay scene + camera (its own little world, locked to the screen) ----
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(70, 1, 0.01, 10);
    this.camera.position.set(0, 0, 0);

    // Lights so MeshLambertMaterial actually shades. Warm key + cool fill + ambient.
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.65));
    const key = new THREE.DirectionalLight(0xffffff, 0.85);
    key.position.set(0.6, 1.0, 0.8);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0x99bbff, 0.35);
    fill.position.set(-0.8, -0.2, 0.4);
    this.scene.add(fill);

    // ---- Hand/arm + held cube live under one pivot we animate as a unit ----
    // The pivot sits in the lower-right of the view; bob/swing transform the pivot,
    // and the held cube also gets its own swing tilt for a layered feel.
    this.pivot = new THREE.Group();
    this.pivot.position.set(0.62, -0.55, -1.1); // lower-right, in front of camera
    this.scene.add(this.pivot);

    this._buildArm();
    this._buildHeldCube();

    // ---- Animation state ----
    this.bobPhase = 0;        // running sine phase for footstep bob
    this.bobAmount = 0;       // eased 0..1 amount of bob currently applied
    this.idlePhase = Math.random() * TAU; // desync breathing across reloads
    this.swingTime = 1;       // 1 == finished/at rest; counts 0->1 during a swing
    this.swingDuration = 0.26;
    this.equipTime = 1;       // 1 == finished; drives the small raise on block change
    this.equipDuration = 0.22;
    this.moving = false;
    this.sprinting = false;

    // Cache rest pose so swing/bob are offsets from it (keeps blending clean).
    this._restPos = this.pivot.position.clone();
    this._restRot = this.pivot.rotation.clone();

    // ---- Held-block material cache (one shared cube, swappable materials) ----
    this._materialCache = new Map(); // blockId -> THREE.Material[]
    this._currentBlockId = null;
    this.setHeldBlock(1); // default to grass-ish so something shows immediately

    // ---- Break-crack overlay (lives in the MAIN scene) ----
    this._buildCrack();
  }

  // ---------------------------------------------------------------------------
  // Construction helpers
  // ---------------------------------------------------------------------------

  _buildArm() {
    // Blocky skin-colored forearm, angled in from the bottom-right like Minecraft's hand.
    const skin = new THREE.MeshLambertMaterial({ color: 0xe0a878 });
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.7, 0.26), skin);
    arm.position.set(0.04, -0.42, 0.06);
    arm.rotation.set(0.32, 0.18, 0.42); // tilt up toward the held item
    this.pivot.add(arm);
    this.arm = arm;

    // Tiny red MAGA cuff at the wrist for theme.
    const cuffMat = new THREE.MeshLambertMaterial({ color: 0xc0282d });
    const cuff = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.12, 0.3), cuffMat);
    cuff.position.set(0, 0.3, 0); // top of the arm = wrist
    arm.add(cuff);
  }

  _buildHeldCube() {
    // One reusable cube; we swap its material array when the held block changes.
    this.heldCube = new THREE.Mesh(
      new THREE.BoxGeometry(0.34, 0.34, 0.34),
      new THREE.MeshLambertMaterial({ color: 0xffffff })
    );
    // Sit it just above/forward of the fist; jaunty Minecraft-y angle.
    this.heldCube.position.set(0.02, 0.02, 0.0);
    this.heldCube.rotation.set(0.18, -0.5, 0.06);
    this.pivot.add(this.heldCube);
    this._heldRestRot = this.heldCube.rotation.clone();
  }

  // Build a 6-material array (one per cube face) for a block id, using the atlas icon.
  _materialsForBlock(blockId) {
    const cached = this._materialCache.get(blockId);
    if (cached) return cached;

    const tile = iconTileForBlock(blockId);
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    drawTileIcon(canvas, tile); // blit the 16px atlas tile, scaled up

    const tex = new THREE.CanvasTexture(canvas);
    tex.magFilter = THREE.NearestFilter; // crisp pixels, no blur
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.colorSpace = THREE.SRGBColorSpace;

    const mat = new THREE.MeshLambertMaterial({ map: tex });
    // All six faces share the same icon — simple and reads fine at hand scale.
    const materials = [mat, mat, mat, mat, mat, mat];
    this._materialCache.set(blockId, materials);
    return materials;
  }

  _buildCrack() {
    // Pre-render 10 crack stages (0 = none, 1..9 = progressively cracked) onto canvases,
    // each as a texture. We swap the texture as mining progresses — like Minecraft's
    // destroy_stage_0..9. Cracks are dark lines on transparent so the block shows through.
    this._crackTextures = [];
    for (let stage = 0; stage <= 9; stage++) {
      this._crackTextures.push(this._makeCrackTexture(stage));
    }

    // Slightly-larger-than-block cube so the crack overlay sits just outside the surface
    // (avoids z-fighting). Transparent material; multiply-ish dark cracks via the texture's
    // own alpha. depthWrite off so it never blocks the world behind it.
    this._crackMat = new THREE.MeshBasicMaterial({
      map: this._crackTextures[0],
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    this.crackMesh = new THREE.Mesh(new THREE.BoxGeometry(1.002, 1.002, 1.002), this._crackMat);
    this.crackMesh.visible = false;
    this.crackMesh.renderOrder = 2;
    this._crackStage = 0;
    this._crackTarget = new THREE.Vector3();
    this._crackShown = false;

    if (this.mainScene) this.mainScene.add(this.crackMesh);
  }

  // Draw one crack stage onto a 16x16 canvas -> CanvasTexture.
  _makeCrackTexture(stage) {
    const S = 16;
    const canvas = document.createElement("canvas");
    canvas.width = S;
    canvas.height = S;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, S, S);

    if (stage > 0) {
      // Deterministic crack growth: more/longer dark lines as the stage climbs.
      // Seeded so the pattern is stable and grows monotonically-ish.
      let seed = 1337;
      const rand = () => {
        seed = (Math.imul(seed ^ (seed >>> 13), 0x5bd1e995) ^ (seed >>> 7)) >>> 0;
        return seed / 4294967296;
      };
      const cracks = stage; // number of crack strokes scales with stage
      const cx = 8, cy = 8;
      ctx.lineCap = "round";
      for (let i = 0; i < cracks; i++) {
        const ang = rand() * TAU;
        const len = 3 + rand() * (2 + stage); // longer as it progresses
        const jitter = () => (rand() - 0.5) * 3;
        let x = cx + jitter();
        let y = cy + jitter();
        ctx.strokeStyle = "rgba(15,15,15," + (0.45 + stage * 0.045) + ")";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, y);
        // Branchy little fracture: a couple of jagged segments outward.
        const segs = 2 + Math.floor(rand() * 2);
        for (let s = 0; s < segs; s++) {
          x += Math.cos(ang) * (len / segs) + jitter() * 0.6;
          y += Math.sin(ang) * (len / segs) + jitter() * 0.6;
          ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    return tex;
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  /** Swap the held cube to show `blockId`. Cheap/no-op if unchanged. Triggers equip raise. */
  setHeldBlock(blockId) {
    if (blockId == null || blockId === this._currentBlockId) return;
    this._currentBlockId = blockId;
    this.heldCube.material = this._materialsForBlock(blockId);
    this.equipTime = 0; // play the small raise-in animation
  }

  /**
   * Per-frame movement state from the game.
   * @param {number} dt        seconds since last frame
   * @param {boolean} moving   player walking on the ground (drives bob)
   * @param {boolean} sprinting faster/bigger bob
   */
  setState(dt, moving, sprinting) {
    this._dt = Math.min(0.1, Math.max(0, safe(dt, 0))); // clamp huge/NaN dt spikes
    this.moving = !!moving;
    this.sprinting = !!sprinting;
  }

  /** Trigger a use/mine swing. Re-triggerable mid-swing (just restarts the arc). */
  swing() {
    this.swingTime = 0;
  }

  /**
   * Show/position/advance the block-break crack overlay.
   * @param {boolean} show    is the player currently mining a block
   * @param {number} x,y,z    integer block coords of the targeted block
   * @param {number} progress 0..1 mining progress
   */
  setBreakProgress(show, x, y, z, progress) {
    if (!this.crackMesh) return;
    this._crackShown = !!show;
    if (!show) {
      this.crackMesh.visible = false;
      return;
    }
    // Block center in world space (+0.5 to center on the unit cube).
    this._crackTarget.set(safe(x) + 0.5, safe(y) + 0.5, safe(z) + 0.5);

    // Map progress 0..1 -> stage 0..9. Only swap the texture when the stage changes
    // (avoids needless GPU uploads every frame).
    const stage = Math.max(0, Math.min(9, Math.floor(clamp01(safe(progress)) * 10)));
    if (stage !== this._crackStage) {
      this._crackStage = stage;
      this._crackMat.map = this._crackTextures[stage];
      this._crackMat.needsUpdate = true;
    }
  }

  // ---------------------------------------------------------------------------
  // Per-frame: advance animation, draw overlay. Never throws.
  // ---------------------------------------------------------------------------

  /** Call AFTER the main scene render. Advances easing + draws the hand overlay on top. */
  render(mainCamera) {
    const dt = this._dt ?? 0.016;
    try {
      this._updateCrack(dt);
      this._animate(dt);
      this._drawOverlay(mainCamera);
    } catch (_e) {
      // Never let viewmodel glitches kill the frame loop.
    }
  }

  // Smoothly snap the crack overlay onto the targeted block and pulse it a touch.
  _updateCrack(dt) {
    if (!this.crackMesh || !this._crackShown) return;
    this.crackMesh.visible = true;
    // Ease the crack mesh toward the target block so re-targeting glides rather than pops.
    const p = this.crackMesh.position;
    p.x = damp(p.x, this._crackTarget.x, 22, dt);
    p.y = damp(p.y, this._crackTarget.y, 22, dt);
    p.z = damp(p.z, this._crackTarget.z, 22, dt);
    // Subtle "wobble" so an in-progress break reads as active even at a fixed stage.
    const wob = 1.002 + Math.sin(performance.now() * 0.02) * 0.0015;
    this.crackMesh.scale.setScalar(safe(wob, 1.002));
  }

  // The heart of the "feel": layer idle breathing + footstep bob + swing arc + equip raise.
  _animate(dt) {
    // ---- target bob amount: ramp up while moving, ease back to 0 when idle ----
    const targetBob = this.moving ? 1 : 0;
    this.bobAmount = damp(this.bobAmount, targetBob, this.moving ? 9 : 6, dt);

    // Footstep cadence + amplitude scale with sprinting.
    const freq = this.sprinting ? 11.5 : 7.5;   // steps/sec-ish
    const amp = (this.sprinting ? 0.05 : 0.032) * this.bobAmount;
    this.bobPhase = (this.bobPhase + dt * freq) % TAU;

    // Classic Minecraft bob: vertical at 2x the horizontal frequency (figure-8 feel).
    const bobY = -Math.abs(Math.sin(this.bobPhase)) * amp;          // dip on each step
    const bobX = Math.cos(this.bobPhase) * amp * 0.9;               // side-to-side sway
    const bobRoll = Math.cos(this.bobPhase) * 0.05 * this.bobAmount; // slight wrist roll

    // ---- idle breathing: tiny always-on motion so it never looks frozen ----
    this.idlePhase = (this.idlePhase + dt * 1.3) % TAU;
    const idleY = Math.sin(this.idlePhase) * 0.012;
    const idleRot = Math.sin(this.idlePhase * 0.7) * 0.02;

    // ---- swing arc: quick eased dip+rotate, ~0.26s, blends on top of the rest ----
    let swingDip = 0, swingFwd = 0, swingRotZ = 0, swingRotX = 0, cubeSpin = 0;
    if (this.swingTime < 1) {
      this.swingTime = clamp01(this.swingTime + dt / this.swingDuration);
      // A there-and-back arc: rise to peak at the middle, ease out to rest.
      const e = easeOutCubic(this.swingTime);
      const arc = Math.sin(e * Math.PI); // 0 -> 1 -> 0 over the swing
      swingDip = -arc * 0.22;            // punch the hand down/forward
      swingFwd = -arc * 0.14;
      swingRotZ = arc * 0.5;             // wrist twist
      swingRotX = arc * 0.7;             // pitch the hand over
      cubeSpin = arc * 0.6;              // the cube tilts harder than the arm
    }

    // ---- equip raise: small up-into-view motion when the block changes ----
    let equipDrop = 0, equipRot = 0;
    if (this.equipTime < 1) {
      this.equipTime = clamp01(this.equipTime + dt / this.equipDuration);
      const e = 1 - easeOutCubic(this.equipTime); // starts low, settles to 0
      equipDrop = -e * 0.4;
      equipRot = e * 0.5;
    }

    // ---- compose final pivot transform (rest + all layers) ----
    const px = this._restPos.x + bobX;
    const py = this._restPos.y + bobY + idleY + swingDip + equipDrop;
    const pz = this._restPos.z + swingFwd;
    this.pivot.position.set(safe(px), safe(py), safe(pz));

    this.pivot.rotation.set(
      safe(this._restRot.x + swingRotX + equipRot + idleRot),
      safe(this._restRot.y),
      safe(this._restRot.z + bobRoll + swingRotZ)
    );

    // Held cube gets extra swing spin layered over its rest rotation for depth.
    this.heldCube.rotation.set(
      safe(this._heldRestRot.x + cubeSpin),
      safe(this._heldRestRot.y),
      safe(this._heldRestRot.z - cubeSpin * 0.5)
    );
  }

  // Draw the overlay scene on top of whatever was already rendered.
  _drawOverlay(mainCamera) {
    const renderer = this.renderer;
    if (!renderer) return;

    // Match the overlay camera aspect to the canvas so the hand isn't stretched.
    const size = renderer.getSize(new THREE.Vector2());
    const aspect = size.y > 0 ? size.x / size.y : 1;
    if (Math.abs(this.camera.aspect - aspect) > 1e-3 && Number.isFinite(aspect)) {
      this.camera.aspect = aspect;
      this.camera.updateProjectionMatrix();
    }

    // Keep the main scene's render output, just clear the depth buffer so the hand
    // draws on top of (never clipped by) the world, then render our overlay scene.
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
    renderer.autoClear = prevAutoClear;
  }

  // Clean up GPU resources if the game ever tears the viewmodel down.
  dispose() {
    if (this.mainScene && this.crackMesh) this.mainScene.remove(this.crackMesh);
    this.crackMesh?.geometry.dispose();
    this._crackMat?.dispose();
    this._crackTextures?.forEach((t) => t.dispose());
    for (const mats of this._materialCache.values()) {
      mats[0].map?.dispose();
      mats[0].dispose();
    }
    this.heldCube?.geometry.dispose();
    this.arm?.geometry.dispose();
  }
}
