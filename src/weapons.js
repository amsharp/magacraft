// weapons.js — WAW "Nacht der Untoten" ZOMBIES weapon system for MAGACraft.
//
// Self-contained ES module. Owns:
//   - WEAPONS registry (id -> stat block) for World-at-War-era guns + the Ray Gun.
//   - Hitscan firing logic (fire-rate / ammo / reload / spread / semi-vs-auto).
//   - A blocky low-res first-person GUN VIEWMODEL drawn as an overlay pass
//     (same technique as src/viewmodel.js: autoClear=false + clearDepth +
//      our own Scene + fixed PerspectiveCamera) with recoil / reload anim / muzzle flash.
//   - Procedural gunshot + reload sounds via the Web Audio API (no asset files).
//
// The integrator drives it like:
//   const weapons = new Weapons(renderer);
//   weapons.giveWeapon("m1911");
//   // each frame:
//   weapons.update(dt, { moving });
//   const shot = weapons.tryFire(dt, mouseHeld);   // -> SHOT descriptor or null
//   if (shot) { /* integrator raycasts world+zombies using shot, applies damage */ }
//   // ... render main world ...
//   weapons.render(camera);                        // draws the gun overlay on top
//   // HUD: weapons.hud() -> { name, mag, reserve, reloading }
//
// SHOT shape returned by tryFire():
//   { pellets:int, damage:number, range:number, headshotMult:number, spreadRad:number }
//
// Robustness: update()/render()/tryFire() never throw; audio guarded if context
// is suspended; temp vectors reused.

import * as THREE from "three";

// ---------------------------------------------------------------------------
// tiny math helpers (all NaN-guarded so the overlay can never kill the frame)
// ---------------------------------------------------------------------------
const TAU = Math.PI * 2;
function lerp(a, b, t) { return a + (b - a) * t; }
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
function safe(v, fallback = 0) { return Number.isFinite(v) ? v : fallback; }
function damp(current, target, rate, dt) {
  const t = 1 - Math.exp(-rate * dt);
  return lerp(current, target, t);
}
function easeOutCubic(t) { const u = 1 - clamp01(t); return 1 - u * u * u; }
function deg(d) { return (d * Math.PI) / 180; }

// ---------------------------------------------------------------------------
// WEAPONS registry. ids are EXACT (wall-buy ids come from the map module).
//
// fields: name, auto, damage, mag, reserve, rpm, reloadTime, pellets, spreadRad,
//         range(blocks), headshotMult, wallCost(null for box-only), boxWeight,
//         klass(drives sound + viewmodel silhouette).
// ---------------------------------------------------------------------------
export const WEAPONS = {
  // ---- Wall buys ----
  m1911: {
    name: "M1911", auto: false, damage: 40, mag: 8, reserve: 64,
    rpm: 360, reloadTime: 1.6, pellets: 1, spreadRad: deg(1.2),
    range: 64, headshotMult: 2.0, wallCost: 0, boxWeight: 0, klass: "pistol",
  },
  kar98k: {
    name: "Kar98k", auto: false, damage: 200, mag: 5, reserve: 50,
    rpm: 60, reloadTime: 3.2, pellets: 1, spreadRad: deg(0.4),
    range: 96, headshotMult: 3.0, wallCost: 200, boxWeight: 0, klass: "bolt",
  },
  m1carbine: {
    name: "M1A1 Carbine", auto: false, damage: 60, mag: 15, reserve: 105,
    rpm: 350, reloadTime: 2.4, pellets: 1, spreadRad: deg(0.9),
    range: 80, headshotMult: 2.0, wallCost: 600, boxWeight: 0, klass: "rifle",
  },
  doublebarrel: {
    name: "Double-Barreled Shotgun", auto: false, damage: 55, mag: 2, reserve: 30,
    rpm: 180, reloadTime: 2.6, pellets: 8, spreadRad: deg(8.0),
    range: 22, headshotMult: 1.5, wallCost: 1200, boxWeight: 0, klass: "shotgun",
  },
  trenchgun: {
    name: "M1897 Trench Gun", auto: false, damage: 50, mag: 6, reserve: 36,
    rpm: 90, reloadTime: 3.6, pellets: 7, spreadRad: deg(7.0),
    range: 26, headshotMult: 1.5, wallCost: 1500, boxWeight: 0, klass: "shotgun",
  },
  bar: {
    name: "BAR", auto: true, damage: 100, mag: 20, reserve: 120,
    rpm: 480, reloadTime: 3.0, pellets: 1, spreadRad: deg(2.0),
    range: 88, headshotMult: 2.5, wallCost: 1800, boxWeight: 0, klass: "bar",
  },
  grenades: {
    name: "Grenades", auto: false, damage: 1000, mag: 1, reserve: 3,
    rpm: 40, reloadTime: 1.0, pellets: 1, spreadRad: deg(0),
    range: 12, headshotMult: 1.0, wallCost: 250, boxWeight: 0,
    klass: "grenade", splash: 4,
  },

  // ---- Mystery box pool ----
  thompson: {
    name: "Thompson", auto: true, damage: 70, mag: 30, reserve: 180,
    rpm: 700, reloadTime: 2.6, pellets: 1, spreadRad: deg(2.6),
    range: 70, headshotMult: 2.0, wallCost: null, boxWeight: 10, klass: "smg",
  },
  mp40: {
    name: "MP40", auto: true, damage: 75, mag: 32, reserve: 192,
    rpm: 540, reloadTime: 2.5, pellets: 1, spreadRad: deg(2.2),
    range: 74, headshotMult: 2.0, wallCost: null, boxWeight: 10, klass: "smg",
  },
  ppsh: {
    name: "PPSh-41", auto: true, damage: 70, mag: 71, reserve: 213,
    rpm: 900, reloadTime: 3.2, pellets: 1, spreadRad: deg(3.0),
    range: 66, headshotMult: 2.0, wallCost: null, boxWeight: 8, klass: "smg",
  },
  stg44: {
    name: "STG-44", auto: true, damage: 95, mag: 30, reserve: 180,
    rpm: 560, reloadTime: 2.8, pellets: 1, spreadRad: deg(1.8),
    range: 84, headshotMult: 2.5, wallCost: null, boxWeight: 10, klass: "rifle",
  },
  m1garand: {
    name: "M1 Garand", auto: false, damage: 150, mag: 8, reserve: 80,
    rpm: 240, reloadTime: 2.6, pellets: 1, spreadRad: deg(0.7),
    range: 92, headshotMult: 2.5, wallCost: null, boxWeight: 10, klass: "rifle",
  },
  m1919: {
    name: "M1919 Browning", auto: true, damage: 110, mag: 125, reserve: 250,
    rpm: 600, reloadTime: 4.2, pellets: 1, spreadRad: deg(2.4),
    range: 90, headshotMult: 2.5, wallCost: null, boxWeight: 8, klass: "bar",
  },
  fg42: {
    name: "FG-42", auto: true, damage: 105, mag: 20, reserve: 120,
    rpm: 750, reloadTime: 2.9, pellets: 1, spreadRad: deg(2.2),
    range: 86, headshotMult: 2.5, wallCost: null, boxWeight: 9, klass: "rifle",
  },
  raygun: {
    name: "Ray Gun", auto: true, damage: 1000, mag: 20, reserve: 160,
    rpm: 240, reloadTime: 3.0, pellets: 1, spreadRad: deg(1.0),
    range: 70, headshotMult: 2.0, wallCost: null, boxWeight: 9,
    klass: "raygun", splash: 2,
  },
};

// The mystery box pool: every weapon with boxWeight > 0.
const BOX_POOL = Object.keys(WEAPONS).filter((id) => (WEAPONS[id].boxWeight || 0) > 0);

// ---------------------------------------------------------------------------
// Procedural audio. One shared noise buffer; per-shot synthesized envelopes.
// All guarded so a suspended/missing AudioContext is a no-op, never a throw.
// ---------------------------------------------------------------------------
class GunAudio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.noiseBuf = null;
    this.muted = false;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.gain.value = 0.6;
        this.master.connect(this.ctx.destination);
        this.noiseBuf = this._makeNoise(0.5);
      }
    } catch (_e) {
      this.ctx = null;
    }
  }

  setMuted(m) {
    this.muted = !!m;
    try {
      if (this.master) this.master.gain.value = this.muted ? 0 : 0.6;
    } catch (_e) { /* ignore */ }
  }

  _ready() {
    if (!this.ctx || this.muted) return false;
    // Try to resume if the page gesture-suspended it; tolerate failure silently.
    if (this.ctx.state === "suspended") {
      try { this.ctx.resume(); } catch (_e) { /* ignore */ }
    }
    return this.ctx.state === "running";
  }

  _makeNoise(seconds) {
    const len = Math.max(1, Math.floor(this.ctx.sampleRate * seconds));
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  // A short filtered-noise burst: the core of most gunshots.
  _burst(t0, { dur = 0.12, gain = 0.8, type = "lowpass", freq = 1800, q = 0.7 }) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const filt = ctx.createBiquadFilter();
    filt.type = type;
    filt.frequency.value = freq;
    filt.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.001, gain), t0 + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0008, t0 + dur);
    src.connect(filt); filt.connect(g); g.connect(this.master);
    src.start(t0);
    src.stop(t0 + dur + 0.02);
  }

  // A pitched tone with an ADSR-ish exponential decay (used for thump/zap bodies).
  _tone(t0, { freq = 120, endFreq = null, dur = 0.14, gain = 0.5, type = "triangle" }) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freq), t0);
    if (endFreq != null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + dur);
    }
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.001, gain), t0 + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0008, t0 + dur);
    osc.connect(g); g.connect(this.master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  // A tiny click (bolt cycle / reload clack).
  _click(t0, { freq = 2400, gain = 0.25, dur = 0.03 }) {
    this._burst(t0, { dur, gain, type: "highpass", freq, q: 1.0 });
  }

  // Deterministic per-weapon pitch/gain tweak so two guns of the same class
  // still sound individually distinct (Thompson vs MP40 vs PPSh, etc.).
  _idTone(id) {
    let h = 0;
    const s = String(id || "x");
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return { p: 0.84 + (h % 100) / 100 * 0.34, g: 0.92 + ((h >> 7) % 100) / 100 * 0.18 };
  }

  shot(klass, id) {
    if (!this._ready()) return;
    const t = this.ctx.currentTime;
    const v = this._idTone(id);
    const P = v.p, G = v.g;
    const burst = (o) => this._burst(t, { ...o, freq: (o.freq || 1000) * P, gain: (o.gain || 0.5) * G });
    const tn = (o) => this._tone(t, { ...o, freq: (o.freq || 200) * P, endFreq: (o.endFreq || 100) * P, gain: (o.gain || 0.3) * G });
    try {
      switch (klass) {
        case "pistol":
          burst({ dur: 0.09, gain: 0.7, type: "bandpass", freq: 1700, q: 0.8 });
          tn({ freq: 220, endFreq: 90, dur: 0.08, gain: 0.35, type: "square" });
          break;
        case "bolt":
          burst({ dur: 0.22, gain: 0.95, type: "lowpass", freq: 1100, q: 0.6 });
          tn({ freq: 130, endFreq: 60, dur: 0.2, gain: 0.5, type: "triangle" });
          this._click(t + 0.18, { freq: 3000 * P, gain: 0.18, dur: 0.04 });
          this._click(t + 0.27, { freq: 2200 * P, gain: 0.16, dur: 0.04 });
          break;
        case "rifle":
          burst({ dur: 0.13, gain: 0.85, type: "lowpass", freq: 1500, q: 0.6 });
          tn({ freq: 170, endFreq: 80, dur: 0.1, gain: 0.4, type: "triangle" });
          break;
        case "smg":
          burst({ dur: 0.07, gain: 0.62, type: "bandpass", freq: 2100, q: 0.9 });
          tn({ freq: 200, endFreq: 110, dur: 0.06, gain: 0.28, type: "square" });
          break;
        case "bar":
          burst({ dur: 0.16, gain: 0.95, type: "lowpass", freq: 900, q: 0.5 });
          tn({ freq: 110, endFreq: 55, dur: 0.14, gain: 0.55, type: "triangle" });
          break;
        case "shotgun":
          burst({ dur: 0.2, gain: 1.0, type: "lowpass", freq: 1300, q: 0.5 });
          burst({ dur: 0.1, gain: 0.5, type: "highpass", freq: 2500, q: 0.6 });
          tn({ freq: 90, endFreq: 45, dur: 0.18, gain: 0.5, type: "triangle" });
          break;
        case "raygun":
          tn({ freq: 1400, endFreq: 220, dur: 0.18, gain: 0.5, type: "sawtooth" });
          tn({ freq: 2100, endFreq: 330, dur: 0.16, gain: 0.25, type: "square" });
          burst({ dur: 0.12, gain: 0.2, type: "bandpass", freq: 1800, q: 4 });
          break;
        case "grenade":
          burst({ dur: 0.05, gain: 0.4, type: "lowpass", freq: 1200, q: 0.6 });
          break;
        default:
          burst({ dur: 0.1, gain: 0.7, type: "lowpass", freq: 1600, q: 0.6 });
      }
    } catch (_e) { /* never throw from audio */ }
  }

  // Class-accurate reload foley, lightly de-tuned per weapon.
  reload(klass = "rifle", id = "", rounds = 1, dur = 2.0) {
    if (!this._ready()) return;
    const t = this.ctx.currentTime;
    const P = this._idTone(id).p;
    const ck = (dt, freq, gain = 0.22, d = 0.04) => this._click(t + dt, { freq: freq * P, gain, dur: d });
    try {
      switch (klass) {
        case "shotgun": {
          // Pump action: rack, then load shells one-by-one across the reload window.
          ck(0.04, 2200, 0.2, 0.05);
          const n = Math.min(8, Math.max(1, rounds));
          const span = Math.max(0.2, dur - 0.5);
          for (let i = 0; i < n; i++) ck(0.18 + (i / n) * span, 1500 + (i % 2) * 300, 0.24, 0.05);
          ck(dur - 0.12, 2600, 0.22, 0.05); // pump close
          break;
        }
        case "bolt":
          ck(0.05, 1700, 0.22, 0.05);                 // open bolt
          for (let i = 0; i < Math.min(5, rounds); i++) ck(0.2 + i * 0.18, 2000, 0.18, 0.04); // stripper clip
          ck(dur - 0.15, 3000, 0.2, 0.05);            // close bolt
          break;
        case "raygun": {
          // Electronic battery swap + rising charge whine.
          this._click(t + 0.05, { freq: 1400 * P, gain: 0.2, dur: 0.05 });
          this._tone(t + 0.2, { freq: 300 * P, endFreq: 1200 * P, dur: Math.max(0.4, dur - 0.6), gain: 0.16, type: "sawtooth" });
          this._click(t + dur - 0.1, { freq: 2400 * P, gain: 0.2, dur: 0.05 });
          break;
        }
        case "bar":
        case "smg":
          ck(0.03, 1700, 0.24, 0.05);                 // mag out
          ck(Math.min(dur - 0.5, 0.45), 1300, 0.28, 0.06); // mag in (heavy)
          ck(dur - 0.12, 2600, 0.22, 0.04);           // charging handle
          break;
        case "pistol":
          ck(0.03, 2000, 0.2, 0.04);                  // mag out
          ck(0.28, 1600, 0.24, 0.05);                 // mag in
          ck(0.5, 2800, 0.18, 0.03);                  // slide
          break;
        default:
          ck(0.02, 1800, 0.22, 0.04);
          ck(0.32, 1400, 0.26, 0.05);
          ck(0.55, 2600, 0.2, 0.03);
      }
    } catch (_e) { /* ignore */ }
  }

  dryFire() {
    if (!this._ready()) return;
    const t = this.ctx.currentTime;
    try { this._click(t, { freq: 3200, gain: 0.12, dur: 0.025 }); } catch (_e) { /* ignore */ }
  }
}

// ---------------------------------------------------------------------------
// Per-weapon viewmodel construction. Each gun is a distinct blocky group built
// from BoxGeometry + MeshLambertMaterial, parented under one pivot we animate.
// A muzzle flash quad lives at each gun's barrel tip.
// ---------------------------------------------------------------------------
const MAT = {
  metal: () => new THREE.MeshLambertMaterial({ color: 0x3a3d42 }),
  darkmetal: () => new THREE.MeshLambertMaterial({ color: 0x222428 }),
  wood: () => new THREE.MeshLambertMaterial({ color: 0x7a4a22 }),
  darkwood: () => new THREE.MeshLambertMaterial({ color: 0x5a3417 }),
  brass: () => new THREE.MeshLambertMaterial({ color: 0xb08828 }),
  green: () => new THREE.MeshLambertMaterial({ color: 0x33ff66, emissive: 0x22aa44, emissiveIntensity: 1.0 }),
  greenshell: () => new THREE.MeshLambertMaterial({ color: 0x2f6f3a }),
};

function box(w, h, d, mat, x, y, z) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  return m;
}

// Returns { group, muzzle:THREE.Object3D } — muzzle marks the barrel tip for the flash.
function buildGunModel(id) {
  const w = WEAPONS[id];
  const klass = w ? w.klass : "pistol";
  const g = new THREE.Group();
  let muzzleZ = -0.9;
  let muzzleY = 0;
  let muzzleX = 0;

  switch (klass) {
    case "pistol": {
      g.add(box(0.14, 0.16, 0.5, MAT.darkmetal(), 0, 0.02, -0.25)); // slide
      g.add(box(0.12, 0.26, 0.16, MAT.metal(), 0, -0.18, 0.05));    // grip
      g.add(box(0.06, 0.06, 0.2, MAT.darkmetal(), 0, 0.02, -0.55)); // barrel
      muzzleZ = -0.66; muzzleY = 0.02;
      break;
    }
    case "bolt": {
      g.add(box(0.12, 0.14, 1.3, MAT.metal(), 0, 0, -0.3));         // receiver/barrel
      g.add(box(0.16, 0.2, 0.7, MAT.wood(), 0, -0.06, 0.25));       // stock
      g.add(box(0.14, 0.12, 0.5, MAT.darkwood(), 0, -0.04, -0.6));  // fore-grip
      g.add(box(0.06, 0.14, 0.06, MAT.darkmetal(), 0.1, 0.06, 0.0));// bolt handle
      muzzleZ = -1.0;
      break;
    }
    case "rifle": {
      g.add(box(0.13, 0.16, 1.1, MAT.metal(), 0, 0, -0.25));
      g.add(box(0.16, 0.22, 0.55, MAT.wood(), 0, -0.07, 0.3));
      g.add(box(0.07, 0.07, 0.3, MAT.darkmetal(), 0, 0.0, -0.85));  // barrel tip
      g.add(box(0.12, 0.18, 0.16, MAT.metal(), 0, -0.16, 0.08));    // mag/trigger
      muzzleZ = -1.0;
      break;
    }
    case "smg": {
      g.add(box(0.14, 0.18, 0.85, MAT.metal(), 0, 0, -0.2));        // body
      g.add(box(0.1, 0.4, 0.14, MAT.darkmetal(), 0, -0.32, -0.05)); // mag (sticks down)
      g.add(box(0.06, 0.06, 0.32, MAT.darkmetal(), 0, 0.02, -0.7)); // barrel
      g.add(box(0.13, 0.2, 0.16, MAT.darkwood(), 0, -0.12, 0.3));   // grip/stock
      muzzleZ = -0.88; muzzleY = 0.02;
      break;
    }
    case "bar": {
      g.add(box(0.16, 0.2, 1.25, MAT.metal(), 0, 0, -0.25));        // long body
      g.add(box(0.14, 0.34, 0.18, MAT.darkmetal(), 0, -0.26, -0.05));// box mag
      g.add(box(0.07, 0.07, 0.4, MAT.darkmetal(), 0, 0.02, -0.95)); // barrel
      g.add(box(0.18, 0.22, 0.55, MAT.darkwood(), 0, -0.06, 0.42)); // stock
      g.add(box(0.1, 0.16, 0.16, MAT.metal(), 0, -0.18, 0.34));     // grip
      muzzleZ = -1.18;
      break;
    }
    case "shotgun": {
      g.add(box(0.1, 0.1, 1.0, MAT.darkmetal(), -0.06, 0.03, -0.3));// barrel 1
      g.add(box(0.1, 0.1, 1.0, MAT.darkmetal(), 0.06, 0.03, -0.3)); // barrel 2
      g.add(box(0.22, 0.16, 0.5, MAT.wood(), 0, -0.05, 0.3));       // wood body
      g.add(box(0.16, 0.2, 0.4, MAT.darkwood(), 0, -0.08, 0.55));   // stock
      muzzleZ = -0.85; muzzleY = 0.03;
      break;
    }
    case "raygun": {
      g.add(box(0.2, 0.2, 0.55, MAT.greenshell(), 0, 0, -0.1));     // body shell
      g.add(box(0.14, 0.14, 0.3, MAT.green(), 0, 0.0, -0.42));      // glowing core
      g.add(box(0.1, 0.1, 0.25, MAT.greenshell(), 0, 0.02, -0.62)); // emitter
      g.add(box(0.12, 0.26, 0.16, MAT.darkmetal(), 0, -0.2, 0.1));  // grip
      g.add(box(0.16, 0.1, 0.18, MAT.green(), 0, 0.16, 0.0));       // fins
      muzzleZ = -0.78;
      break;
    }
    case "grenade": {
      g.add(box(0.18, 0.24, 0.18, MAT.greenshell(), 0, -0.1, -0.1));// grenade body
      g.add(box(0.06, 0.1, 0.06, MAT.darkmetal(), 0, 0.06, -0.1));  // fuse/lever
      muzzleZ = -0.3; muzzleY = -0.1;
      break;
    }
    default: {
      g.add(box(0.14, 0.16, 0.6, MAT.metal(), 0, 0, -0.25));
      g.add(box(0.12, 0.26, 0.16, MAT.metal(), 0, -0.18, 0.05));
    }
  }

  // Muzzle flash quad (additive, hidden until a shot). Color tints green for the raygun.
  const flashColor = klass === "raygun" ? 0x66ff88 : 0xffd060;
  const flashMat = new THREE.MeshBasicMaterial({
    color: flashColor, transparent: true, opacity: 0,
    blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false,
  });
  const flash = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.5), flashMat);
  flash.position.set(muzzleX, muzzleY, muzzleZ - 0.06);
  flash.renderOrder = 10;
  flash.visible = false;
  g.add(flash);

  return { group: g, flash };
}

// ---------------------------------------------------------------------------
// Weapons — public class.
// ---------------------------------------------------------------------------
export class Weapons {
  constructor(renderer) {
    this.renderer = renderer || null;

    // ---- Overlay scene + fixed camera (its own little screen-locked world) ----
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(60, 1, 0.01, 20);
    this.camera.position.set(0, 0, 0);

    this.scene.add(new THREE.AmbientLight(0xffffff, 0.7));
    const key = new THREE.DirectionalLight(0xffffff, 0.9);
    key.position.set(0.5, 1.0, 0.8);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0xaaccff, 0.35);
    fill.position.set(-0.8, -0.3, 0.4);
    this.scene.add(fill);

    // Pivot holds the currently-shown gun model in the lower-right.
    this.pivot = new THREE.Group();
    this.pivot.position.set(0.55, -0.5, -1.1);
    this.scene.add(this.pivot);
    this._restPos = this.pivot.position.clone();
    this._restRot = this.pivot.rotation.clone();

    // Pre-build a model per weapon id; only the equipped one is added to the pivot.
    this._models = {};
    for (const id of Object.keys(WEAPONS)) {
      this._models[id] = buildGunModel(id);
    }
    this._activeModel = null;
    this._flash = null;

    // ---- Audio ----
    this.audio = new GunAudio();

    // ---- Inventory: up to 2 carried weapons (WAW style) ----
    this.carried = [];        // array of ids, most-recently-given last
    this.ammo = {};           // id -> { mag, reserve }
    this._current = null;

    // ---- Firing / animation state ----
    this._fireCooldown = 0;   // seconds until next allowed shot
    this._triggerWasHeld = false; // for semi-auto edge detection
    this.reloading = false;
    this._reloadT = 0;        // 0..reloadTime elapsed
    this._reloadDur = 0;
    this._reloadPending = 0;  // rounds to load when reload completes

    this.recoil = 0;          // 0..1 eased recoil amount
    this.flashT = 0;          // muzzle-flash timer (seconds remaining)
    this.flashDur = 0.05;

    this.bobPhase = Math.random() * TAU;
    this.bobAmount = 0;
    this.idlePhase = Math.random() * TAU;
    this.moving = false;
    this._dt = 0.016;

    // reusable temp objects
    this._tmpVec2 = new THREE.Vector2();
    this._tmpColor = new THREE.Color();
  }

  // -------------------------------------------------------------------------
  // Inventory management
  // -------------------------------------------------------------------------
  giveWeapon(id) {
    if (!WEAPONS[id]) return false;
    try {
      if (this.owns(id)) {
        // refill reserve to full (Pack-a-Punch / re-buy behavior).
        const w = WEAPONS[id];
        const a = this.ammo[id] || { mag: w.mag, reserve: 0 };
        a.reserve = w.reserve;
        this.ammo[id] = a;
        this._equip(id);
        return true;
      }
      // New weapon. Initialize full ammo.
      const w = WEAPONS[id];
      this.ammo[id] = { mag: w.mag, reserve: w.reserve };

      if (this.carried.length < 2) {
        this.carried.push(id);
      } else {
        // Swap out the *other* slot (the one not currently equipped), i.e. the
        // oldest non-current weapon — keeps the gun you're holding.
        let idx = this.carried.findIndex((c) => c !== this._current);
        if (idx < 0) idx = 0;
        const dropped = this.carried[idx];
        if (dropped) delete this.ammo[dropped];
        this.carried[idx] = id;
      }
      this._equip(id);
      return true;
    } catch (_e) {
      return false;
    }
  }

  switchWeapon() {
    if (this.carried.length < 2) return this._current;
    const i = this.carried.indexOf(this._current);
    const next = this.carried[(i + 1) % this.carried.length];
    this._equip(next);
    return this._current;
  }

  _equip(id) {
    if (!WEAPONS[id]) return;
    // detach previous model
    if (this._activeModel && this._activeModel.group.parent) {
      this.pivot.remove(this._activeModel.group);
    }
    this._current = id;
    this._activeModel = this._models[id] || null;
    this._flash = this._activeModel ? this._activeModel.flash : null;
    if (this._activeModel) this.pivot.add(this._activeModel.group);
    // cancel any in-progress reload on swap; reset cadence so you can fire immediately.
    this.reloading = false;
    this._reloadT = 0;
    this._reloadPending = 0;
    this._fireCooldown = 0;
    this.recoil = 0;
    this.flashT = 0;
    // small equip raise via recoil-return easing reuse: start the gun slightly low.
    this._equipRaise = 1;
  }

  get currentId() { return this._current; }
  owns(id) { return this.carried.indexOf(id) >= 0; }
  get carriedIds() { return this.carried.slice(); }

  // -------------------------------------------------------------------------
  // Firing
  // -------------------------------------------------------------------------
  tryFire(dt, triggerHeld) {
    try {
      const id = this._current;
      const w = WEAPONS[id];
      if (!w) { this._triggerWasHeld = !!triggerHeld; return null; }
      const a = this.ammo[id];
      if (!a) { this._triggerWasHeld = !!triggerHeld; return null; }

      // Can't fire while reloading.
      if (this.reloading) { this._triggerWasHeld = !!triggerHeld; return null; }

      // Determine whether THIS frame counts as a trigger pull.
      const held = !!triggerHeld;
      const edge = held && !this._triggerWasHeld; // fresh press this frame
      const wantsFire = w.auto ? held : edge;
      this._triggerWasHeld = held;

      if (!wantsFire) return null;
      if (this._fireCooldown > 0) return null;

      // Out of ammo in mag?
      if (a.mag <= 0) {
        if (a.reserve > 0) {
          this.reload(); // auto-reload
        } else if (edge) {
          this.audio.dryFire();
        }
        return null;
      }

      // ---- FIRE ----
      a.mag -= 1;
      const period = w.rpm > 0 ? 60 / w.rpm : 0.2;
      this._fireCooldown = period;

      // recoil + muzzle flash + sound
      this.recoil = Math.min(1, this.recoil + (w.klass === "smg" ? 0.55 : 0.9));
      this.flashT = this.flashDur;
      this.audio.shot(w.klass, id);

      // auto-reload if that emptied the mag and we have reserve.
      if (a.mag <= 0 && a.reserve > 0) this.reload();

      // Return the SHOT descriptor for the integrator to resolve.
      const shot = {
        pellets: Math.max(1, w.pellets | 0),
        damage: w.damage,
        range: w.range,
        headshotMult: w.headshotMult,
        spreadRad: w.spreadRad,
      };
      if (w.splash) shot.splash = w.splash;
      return shot;
    } catch (_e) {
      return null;
    }
  }

  reload() {
    try {
      const id = this._current;
      const w = WEAPONS[id];
      const a = this.ammo[id];
      if (!w || !a) return;
      if (this.reloading) return;
      if (a.mag >= w.mag) return;       // already full
      if (a.reserve <= 0) return;       // nothing to load
      this.reloading = true;
      this._reloadDur = Math.max(0.2, w.reloadTime);
      this._reloadT = 0;
      // how many rounds we'll move from reserve into the mag when it completes.
      const need = w.mag - a.mag;
      this._reloadPending = Math.min(need, a.reserve);
      this.audio.reload(w.klass, id, this._reloadPending, this._reloadDur);
    } catch (_e) { /* ignore */ }
  }

  _finishReload() {
    const id = this._current;
    const a = this.ammo[id];
    if (a) {
      const give = Math.min(this._reloadPending, a.reserve);
      a.mag += give;
      a.reserve -= give;
    }
    this.reloading = false;
    this._reloadT = 0;
    this._reloadPending = 0;
  }

  // -------------------------------------------------------------------------
  // Per-frame update (game logic + animation timers). Never throws.
  // -------------------------------------------------------------------------
  update(dt, state) {
    try {
      const d = safe(dt, 0.016);
      this._dt = d;
      this.moving = !!(state && state.moving);

      if (this._fireCooldown > 0) this._fireCooldown = Math.max(0, this._fireCooldown - d);

      if (this.reloading) {
        this._reloadT += d;
        if (this._reloadT >= this._reloadDur) this._finishReload();
      }

      if (this.flashT > 0) this.flashT = Math.max(0, this.flashT - d);

      // recoil eases back to 0 quickly.
      this.recoil = damp(this.recoil, 0, 12, d);
      if (this._equipRaise > 0) this._equipRaise = damp(this._equipRaise, 0, 8, d);

      // bob amount ramps with movement.
      this.bobAmount = damp(this.bobAmount, this.moving ? 1 : 0, this.moving ? 9 : 6, d);
      const freq = 7.5;
      this.bobPhase = (this.bobPhase + d * freq) % TAU;
      this.idlePhase = (this.idlePhase + d * 1.3) % TAU;
    } catch (_e) { /* never throw */ }
  }

  // -------------------------------------------------------------------------
  // Animation + overlay render. Never throws.
  // -------------------------------------------------------------------------
  render(camera) {
    try {
      this._animate(this._dt);
      this._drawOverlay();
    } catch (_e) { /* never let the gun glitch kill the frame */ }
  }

  _animate(dt) {
    if (!this._activeModel) return;

    // --- bob ---
    const amp = 0.03 * this.bobAmount;
    const bobY = -Math.abs(Math.sin(this.bobPhase)) * amp;
    const bobX = Math.cos(this.bobPhase) * amp * 0.9;
    const bobRoll = Math.cos(this.bobPhase) * 0.04 * this.bobAmount;

    // --- idle breathing ---
    const idleY = Math.sin(this.idlePhase) * 0.01;
    const idleRot = Math.sin(this.idlePhase * 0.7) * 0.015;

    // --- recoil: kick gun back (+Z toward camera) and pitch up ---
    const r = clamp01(this.recoil);
    const recoilZ = r * 0.18;
    const recoilPitch = r * 0.35;
    const recoilY = r * 0.04;

    // --- reload animation: drop + tilt + return over reload duration ---
    let reloadDrop = 0, reloadTilt = 0, reloadYaw = 0;
    if (this.reloading && this._reloadDur > 0) {
      const p = clamp01(this._reloadT / this._reloadDur);
      // there-and-back arc: dips down/tilts mid-reload, returns by the end.
      const arc = Math.sin(p * Math.PI);
      reloadDrop = -arc * 0.45;
      reloadTilt = arc * 0.6;
      reloadYaw = arc * 0.25;
    }

    // --- equip raise (gun slides up into view when switched) ---
    const eq = clamp01(this._equipRaise || 0);
    const equipDrop = -eq * 0.5;
    const equipTilt = eq * 0.4;

    const px = this._restPos.x + bobX;
    const py = this._restPos.y + bobY + idleY + recoilY + reloadDrop + equipDrop;
    const pz = this._restPos.z + recoilZ;
    this.pivot.position.set(safe(px), safe(py), safe(pz));
    this.pivot.rotation.set(
      safe(this._restRot.x + recoilPitch + reloadTilt + equipTilt + idleRot),
      safe(this._restRot.y + reloadYaw),
      safe(this._restRot.z + bobRoll)
    );

    // --- muzzle flash ---
    if (this._flash) {
      if (this.flashT > 0) {
        this._flash.visible = true;
        const k = clamp01(this.flashT / this.flashDur);
        this._flash.material.opacity = k;
        const s = 0.7 + (1 - k) * 0.6 + Math.random() * 0.2;
        this._flash.scale.setScalar(safe(s, 1));
        this._flash.rotation.z = Math.random() * TAU; // flicker
      } else {
        this._flash.visible = false;
        this._flash.material.opacity = 0;
      }
    }
  }

  _drawOverlay() {
    const renderer = this.renderer;
    if (!renderer) return;

    const size = renderer.getSize(this._tmpVec2);
    const aspect = size.y > 0 ? size.x / size.y : 1;
    if (Math.abs(this.camera.aspect - aspect) > 1e-3 && Number.isFinite(aspect)) {
      this.camera.aspect = aspect;
      this.camera.updateProjectionMatrix();
    }

    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
    renderer.autoClear = prevAutoClear;
  }

  // -------------------------------------------------------------------------
  // HUD + utilities
  // -------------------------------------------------------------------------
  hud() {
    const id = this._current;
    const w = WEAPONS[id];
    const a = this.ammo[id] || { mag: 0, reserve: 0 };
    return {
      name: w ? w.name : "—",
      mag: a.mag | 0,
      reserve: a.reserve | 0,
      reloading: !!this.reloading,
    };
  }

  setMuted(m) { this.audio.setMuted(m); }

  // Weighted random pull from the mystery box pool (raygun is rare via low weight).
  mysteryRoll() {
    let total = 0;
    for (const id of BOX_POOL) total += WEAPONS[id].boxWeight || 0;
    if (total <= 0) return BOX_POOL[0] || null;
    let r = Math.random() * total;
    for (const id of BOX_POOL) {
      r -= WEAPONS[id].boxWeight || 0;
      if (r <= 0) return id;
    }
    return BOX_POOL[BOX_POOL.length - 1];
  }
}
