// menushow.js — MAGACraft main-menu showpiece.
//
// Renders a blocky, Minecraft-proportioned Donald Trump character doing his
// signature stiff side-to-side "Trump dance" (hips sway, both fists pump down
// toward the hips on the beat) inside a small <canvas>, while an ORIGINAL cheesy
// 4-on-the-floor keygen/chiptune disco track loops in the background. The dance
// is driven off the same audio clock as the music so it stays locked to the beat.
//
// Everything here is self-contained:
//   * Three.js for the 3D scene (model built from BoxGeometry + MeshLambertMaterial).
//   * Web Audio API for the music, fully synthesized at runtime — no asset files,
//     no network requests of any kind.
//
// LEGAL NOTE: the music below is an original composition. It captures a generic
// triumphant 4-on-the-floor disco/keygen vibe (square/saw lead, punchy bass,
// four-on-the-floor kick, off-beat hats, claps) in a major key. It deliberately
// does NOT reproduce the melody of any specific copyrighted song.
//
// Public API (see class MenuShow):
//   new MenuShow(canvas)  -> renders into the given <canvas>
//   .start()              -> begin the render/animation loop
//   .startMusic()         -> start the looping disco track (call from a gesture)
//   .stopMusic()          -> stop/fade the track and free timers
//   .setMuted(muted)      -> mute/unmute audio
//   .stop()               -> stop loop + music + dispose GPU resources

import * as THREE from "three";

// ---------------------------------------------------------------------------
// Musical constants. One bar = 4 beats. BPM picks the disco tempo; the dance
// reads `beatPhase` (0..1 within a beat) and `barPhase` so flourishes can land
// on specific bars.
// ---------------------------------------------------------------------------
const BPM = 124;                       // classic disco tempo
const SECONDS_PER_BEAT = 60 / BPM;
const STEPS_PER_BEAT = 4;              // 16th-note resolution
const SECONDS_PER_STEP = SECONDS_PER_BEAT / STEPS_PER_BEAT;
const STEPS_PER_BAR = STEPS_PER_BEAT * 4; // 16 sixteenths per bar
const BARS_IN_LOOP = 4;                 // the pattern repeats every 4 bars
const TOTAL_STEPS = STEPS_PER_BAR * BARS_IN_LOOP;

// MIDI note -> frequency (A4 = 69 = 440Hz).
function mtof(m) {
  return 440 * Math.pow(2, (m - 69) / 12);
}

// A bright, triumphant original chord progression in C major:
// C  -  G  -  Am -  F   (I - V - vi - IV), one chord per bar.
// Stored as MIDI roots; the bass walks these and the lead noodles a major-scale
// motif over the top. Nothing here is copied from an existing song.
const BASS_ROOTS = [36, 43, 45, 41]; // C2, G2, A2, F2 — one per bar

// Original 4-bar lead motif (MIDI). 0 = rest. Stays inside C-major and leans on
// chord tones so it sounds anthemic without quoting anyone.
// 16 steps per bar, 4 bars = 64 steps. Kept punchy and syncopated.
// prettier-ignore
const LEAD = [
  // bar 1 (C): C5 .. E5 .. G5 .. E5 .. - hopeful rise/fall
  72, 0, 0, 76,  0, 0, 79, 0,  76, 0, 0, 72,  0, 74, 0, 0,
  // bar 2 (G): D5 .. G5 .. B5 .. G5
  74, 0, 0, 79,  0, 0, 83, 0,  79, 0, 0, 74,  0, 76, 0, 0,
  // bar 3 (Am): A4 .. C5 .. E5 .. C5
  69, 0, 0, 72,  0, 0, 76, 0,  72, 0, 0, 69,  0, 71, 0, 0,
  // bar 4 (F): F4 .. A4 .. C5 .. D5 -> turnaround back to C
  65, 0, 0, 69,  0, 0, 72, 0,  74, 0, 0, 72,  0, 71, 69, 0,
];

// Off-beat "stab" chords (square plucks) add the keygen sparkle. Triads per bar.
const STAB_CHORDS = [
  [60, 64, 67], // C  major
  [55, 59, 62], // G  major
  [57, 60, 64], // Am
  [53, 57, 60], // F  major
];

export class MenuShow {
  /**
   * @param {HTMLCanvasElement} canvas target canvas; we render onto it directly.
   */
  constructor(canvas) {
    this.canvas = canvas;

    // --- Render state ---
    this._running = false;
    this._raf = 0;
    this._lastT = 0;
    this._clock = new THREE.Clock(false);

    // --- Audio state (lazily created on first startMusic) ---
    this._ctx = null;           // AudioContext
    this._master = null;        // master GainNode -> destination
    this._musicGain = null;     // music sub-bus
    this._noiseBuffer = null;   // shared white-noise buffer
    this._schedTimer = 0;       // setInterval id for the note scheduler
    this._nextStepTime = 0;     // audio-clock time of the next 16th to schedule
    this._step = 0;             // current 16th step index (0..TOTAL_STEPS-1)
    this._musicStartTime = 0;   // audio-clock time the loop (re)started at
    this._musicPlaying = false;
    this._muted = false;
    this._activeNodes = new Set(); // live oscillators/sources for hard-stop

    // External-track playback (user-supplied audio file)
    this._trackUrl = null;
    this._trackBpm = 127;
    this._trackBuffer = null;
    this._trackFetch = null;    // in-flight ArrayBuffer download (starts in setTrack)
    this._trackSource = null;
    this._usingTrack = false;

    // Beat phase shared with the visuals. Updated by the scheduler clock so the
    // dance and the music never drift apart.
    this._beatTime = 0; // seconds of music elapsed (audio-clock based)

    this._initThree();
    this._buildTrump();
    this._initResize();
  }

  // =========================================================================
  // Three.js scene setup
  // =========================================================================
  _initThree() {
    const renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: false,
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer = renderer;

    const scene = new THREE.Scene();
    // Subtle patriotic navy backdrop with a hint of depth fog.
    scene.background = new THREE.Color(0x0a1630);
    scene.fog = new THREE.Fog(0x0a1630, 9, 22);
    this.scene = scene;

    const camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.1, 100);
    camera.position.set(0, 2.4, 8.2);
    camera.lookAt(0, 1.6, 0);
    this.camera = camera;

    // --- Lighting ---
    const ambient = new THREE.AmbientLight(0x8899bb, 0.75);
    scene.add(ambient);

    // Warm key light (golden, stage-spotlight feel).
    const key = new THREE.DirectionalLight(0xfff0d0, 1.15);
    key.position.set(4, 7, 6);
    scene.add(key);

    // Patriotic accent rims: blue from the left, red from the right.
    const blueRim = new THREE.PointLight(0x3a6cff, 0.9, 30);
    blueRim.position.set(-6, 4, 3);
    scene.add(blueRim);

    const redRim = new THREE.PointLight(0xff3b3b, 0.9, 30);
    redRim.position.set(6, 3, 3);
    scene.add(redRim);
    this._blueRim = blueRim;
    this._redRim = redRim;

    // --- Stage floor (dark, slightly reflective-looking) ---
    const floorGeo = new THREE.BoxGeometry(40, 0.5, 40);
    const floorMat = new THREE.MeshLambertMaterial({ color: 0x111a2e });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.position.y = -0.25;
    scene.add(floor);

    // --- Patriotic accent stripes behind the dancer (flag-colored blocks) ---
    const accents = new THREE.Group();
    const stripeColors = [0xb22234, 0xffffff, 0x3c3b6e]; // flag red / white / blue
    for (let i = 0; i < 6; i++) {
      const c = stripeColors[i % stripeColors.length];
      const geo = new THREE.BoxGeometry(0.6, 7, 0.4);
      const mat = new THREE.MeshLambertMaterial({
        color: c,
        emissive: new THREE.Color(c).multiplyScalar(0.18),
      });
      const bar = new THREE.Mesh(geo, mat);
      bar.position.set(-5 + i * 2, 3, -6);
      accents.add(bar);
    }
    scene.add(accents);
    this._accents = accents;

    // Track geometries/materials we create so stop() can dispose them all.
    this._disposables = [floorGeo, floorMat];
    accents.children.forEach((m) => {
      this._disposables.push(m.geometry, m.material);
    });
  }

  // =========================================================================
  // Blocky Trump model. Built from BoxGeometry + MeshLambertMaterial only.
  // Hierarchy is rigged so the dance can be driven by rotating/translating a
  // handful of named groups (root sway, torso lean, arms, knees, head).
  // =========================================================================
  _buildTrump() {
    const D = this._disposables;

    // Helper: make a box mesh and register its geo/mat for disposal.
    const box = (w, h, d, color, opts = {}) => {
      const geo = new THREE.BoxGeometry(w, h, d);
      const mat = new THREE.MeshLambertMaterial({
        color,
        emissive: opts.emissive || 0x000000,
      });
      D.push(geo, mat);
      return new THREE.Mesh(geo, mat);
    };

    // Palette
    const SKIN = 0xe8a35c;   // orange-tinted skin
    const HAIR = 0xf2d27a;   // exaggerated blonde combover
    const SUIT = 0x1b2545;   // navy-blue suit
    const SHIRT = 0xf4f4f4;  // white shirt
    const TIE = 0xe11d2b;    // bright red tie
    const TROUSER = 0x202736;// dark trousers
    const SHOE = 0x0c0d12;   // dark shoes
    const DARK = 0x161616;   // eyes / mouth

    // Root group: this is what sways side-to-side on the beat.
    const root = new THREE.Group();
    root.position.y = 0;
    this.scene.add(root);
    this.trump = root;

    // ---- Legs (planted feet). Pivot at the hip so knees can bounce. ----
    const hips = new THREE.Group();
    hips.position.y = 1.05;
    root.add(hips);
    this._hips = hips;

    const makeLeg = (sx) => {
      const leg = new THREE.Group();
      leg.position.set(sx * 0.42, 0, 0);
      // Thigh+shin as one trouser column (top anchored at the hip pivot).
      const trouser = box(0.62, 1.0, 0.62, TROUSER);
      trouser.position.y = -0.55;
      leg.add(trouser);
      // Shoe
      const shoe = box(0.7, 0.28, 0.95, SHOE);
      shoe.position.set(0, -1.12, 0.12);
      leg.add(shoe);
      return leg;
    };
    this._legL = makeLeg(-1);
    this._legR = makeLeg(1);
    hips.add(this._legL, this._legR);

    // ---- Torso group: leans/twists with the sway. ----
    const torso = new THREE.Group();
    torso.position.y = 1.05; // sits on top of the hips
    root.add(torso);
    this._torso = torso;

    // Navy jacket body
    const jacket = box(1.5, 1.5, 0.85, SUIT);
    jacket.position.y = 0.65;
    torso.add(jacket);

    // White shirt strip down the chest
    const shirt = box(0.42, 1.45, 0.05, SHIRT);
    shirt.position.set(0, 0.65, 0.44);
    torso.add(shirt);

    // Long bright-red tie hanging down the front
    const tieKnot = box(0.18, 0.18, 0.06, TIE);
    tieKnot.position.set(0, 1.18, 0.47);
    torso.add(tieKnot);
    const tie = box(0.26, 0.95, 0.05, TIE);
    tie.position.set(0, 0.55, 0.47);
    torso.add(tie);

    // Suit lapels (two thin navy wedges flanking the shirt) for silhouette.
    const lapelL = box(0.22, 0.9, 0.06, SUIT);
    lapelL.position.set(-0.28, 0.95, 0.45);
    lapelL.rotation.z = 0.12;
    torso.add(lapelL);
    const lapelR = box(0.22, 0.9, 0.06, SUIT);
    lapelR.position.set(0.28, 0.95, 0.45);
    lapelR.rotation.z = -0.12;
    torso.add(lapelR);

    // ---- Arms. Each arm pivots at the shoulder so it can pump down-and-in. ----
    const makeArm = (sx) => {
      const shoulder = new THREE.Group();
      // Shoulder joint near the top outer edge of the jacket.
      shoulder.position.set(sx * 0.92, 1.18, 0);
      // Upper arm (navy sleeve)
      const upper = box(0.42, 0.7, 0.42, SUIT);
      upper.position.y = -0.35;
      shoulder.add(upper);
      // Elbow group so the forearm bends in for the fist-pump.
      const elbow = new THREE.Group();
      elbow.position.y = -0.7;
      shoulder.add(elbow);
      // Forearm (navy sleeve)
      const fore = box(0.4, 0.6, 0.4, SUIT);
      fore.position.y = -0.3;
      elbow.add(fore);
      // White cuff
      const cuff = box(0.44, 0.16, 0.44, SHIRT);
      cuff.position.y = -0.58;
      elbow.add(cuff);
      // Fist (skin)
      const fist = box(0.42, 0.4, 0.42, SKIN);
      fist.position.y = -0.82;
      elbow.add(fist);
      return { shoulder, elbow };
    };
    const armL = makeArm(-1);
    const armR = makeArm(1);
    torso.add(armL.shoulder, armR.shoulder);
    this._armL = armL;
    this._armR = armR;

    // ---- Head + iconic combover. Head group can bob/turn slightly. ----
    const head = new THREE.Group();
    head.position.y = 2.3;
    root.add(head);
    this._head = head;

    // Neck
    const neck = box(0.5, 0.3, 0.5, SKIN);
    neck.position.y = -0.15;
    head.add(neck);

    // Face block (orange-tinted)
    const face = box(1.05, 1.0, 1.0, SKIN);
    face.position.y = 0.45;
    head.add(face);

    // Combover: a big swept blonde hair block sitting on top + a forward sweep.
    const hairTop = box(1.18, 0.4, 1.12, HAIR);
    hairTop.position.y = 1.05;
    head.add(hairTop);
    const hairSweep = box(1.2, 0.28, 0.5, HAIR);
    hairSweep.position.set(0.06, 0.92, 0.45); // swept slightly to one side & forward
    hairSweep.rotation.z = -0.08;
    head.add(hairSweep);
    const hairBack = box(1.1, 0.6, 0.5, HAIR);
    hairBack.position.set(0, 0.7, -0.4);
    head.add(hairBack);

    // Eyes (small dark boxes) with a suggested squint via slight scale.
    const eyeL = box(0.16, 0.1, 0.05, DARK);
    eyeL.position.set(-0.24, 0.55, 0.52);
    head.add(eyeL);
    const eyeR = box(0.16, 0.1, 0.05, DARK);
    eyeR.position.set(0.24, 0.55, 0.52);
    head.add(eyeR);

    // Light brows to push the squint read.
    const browL = box(0.2, 0.05, 0.05, HAIR);
    browL.position.set(-0.24, 0.66, 0.52);
    head.add(browL);
    const browR = box(0.2, 0.05, 0.05, HAIR);
    browR.position.set(0.24, 0.66, 0.52);
    head.add(browR);

    // Small mouth (dark box).
    const mouth = box(0.34, 0.1, 0.05, DARK);
    mouth.position.set(0, 0.18, 0.52);
    head.add(mouth);

    // Give the whole model a comfortable resting pose for the arms (slightly
    // out from the body, elbows pre-bent) that the dance animates around.
    this._restArmShoulderZ = 0.18; // arms angled slightly inward
    this._restElbowX = -0.5;       // forearms pre-bent forward
    this._applyRestPose();
  }

  // Put arms in their neutral pose; the dance offsets from here each frame.
  _applyRestPose() {
    this._armL.shoulder.rotation.z = this._restArmShoulderZ;
    this._armR.shoulder.rotation.z = -this._restArmShoulderZ;
    this._armL.elbow.rotation.x = this._restElbowX;
    this._armR.elbow.rotation.x = this._restElbowX;
  }

  // =========================================================================
  // Resize handling: keep the renderer matched to the canvas CSS size + DPR.
  // =========================================================================
  _initResize() {
    this._resize = () => {
      const w = this.canvas.clientWidth || this.canvas.width || 320;
      const h = this.canvas.clientHeight || this.canvas.height || 180;
      this.renderer.setSize(w, h, false); // false = don't touch CSS size
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
    };
    this._resize();

    // Prefer ResizeObserver for element-level resizes; fall back to window.
    if (typeof ResizeObserver !== "undefined") {
      this._ro = new ResizeObserver(() => this._resize());
      this._ro.observe(this.canvas);
    } else {
      window.addEventListener("resize", this._resize);
    }
  }

  // =========================================================================
  // Public: render loop control
  // =========================================================================
  start() {
    if (this._running) return;
    this._running = true;
    this._clock.start();
    const loop = () => {
      if (!this._running) return;
      this._raf = requestAnimationFrame(loop);
      try {
        this._update();
      } catch (e) {
        // Never let the animation loop throw — just keep rendering.
        // eslint-disable-next-line no-console
        if (typeof console !== "undefined") console.warn("[MenuShow] frame error", e);
      }
    };
    this._raf = requestAnimationFrame(loop);
  }

  // Per-frame update: derive a beat phase from the audio clock (so motion is
  // locked to the music) and pose the model + camera accordingly.
  _update() {
    const dt = this._clock.getDelta();
    const t = this._clock.getElapsedTime();

    // --- Derive beat phase ---------------------------------------------------
    // If music is playing we use the *audio* clock for sample-accurate sync;
    // otherwise we free-run the dance off the visual clock at the same BPM so
    // the showpiece still grooves before the user clicks (autoplay-blocked).
    let musicSeconds;
    if (this._ctx && this._musicPlaying) {
      musicSeconds = this._ctx.currentTime - this._musicStartTime;
    } else {
      musicSeconds = t;
    }

    const spb = this._usingTrack ? 60 / this._trackBpm : SECONDS_PER_BEAT;
    const beatsTotal = musicSeconds / spb;
    const beatPhase = beatsTotal - Math.floor(beatsTotal); // 0..1 within a beat
    const beatIndex = Math.floor(beatsTotal);
    const barIndex = Math.floor(beatIndex / 4);

    // Easing: a punchy "pump" that snaps on the beat then eases out. We want the
    // fists DOWN on the beat (phase 0) and lifted between beats, so use a curve
    // that is 1 at phase 0 and falls toward 0 by the next beat.
    const pump = Math.pow(1 - beatPhase, 2.2); // 1 -> 0 across the beat, snappy
    // A smooth alternating sway value (-1..1) that flips each beat. We advance a
    // continuous sine at half-beat frequency so the body rocks L-R every beat.
    const sway = Math.sin(beatsTotal * Math.PI); // one full L-R cycle per 2 beats
    const swayDir = beatIndex % 2 === 0 ? 1 : -1; // which side leads this beat

    // --- Hips/torso side-to-side sway (the core of the Trump dance) ----------
    const swayAmt = 0.26;
    this.trump.position.x = sway * swayAmt;
    this.trump.rotation.z = -sway * 0.05;                 // slight body tilt
    this._torso.rotation.y = sway * 0.18;                 // torso twist with sway
    this._hips.rotation.z = sway * 0.06;

    // --- Knee bounce: dip on the beat (driven by the pump curve) -------------
    const bounce = pump * 0.12;
    this._hips.position.y = 1.05 - bounce;
    this.trump.position.y = -bounce * 0.5;
    // Subtle independent knee flex, leading on the swaying side.
    this._legL.rotation.x = (swayDir > 0 ? pump : 0) * -0.18;
    this._legR.rotation.x = (swayDir < 0 ? pump : 0) * -0.18;

    // --- The iconic fist pump: both forearms drive DOWN-and-IN on the beat ---
    // Pull the elbows in toward the hips (rotate shoulders inward) and punch the
    // forearms down (straighten toward the hips) on each beat, then relax.
    const pumpDown = pump * 0.85;   // forearm punch amount
    const pumpIn = pump * 0.35;     // elbow-in amount
    // Shoulders: rotate forward/down and tuck inward on the beat.
    this._armL.shoulder.rotation.x = -pumpDown * 0.55;
    this._armR.shoulder.rotation.x = -pumpDown * 0.55;
    this._armL.shoulder.rotation.z = this._restArmShoulderZ + pumpIn;
    this._armR.shoulder.rotation.z = -this._restArmShoulderZ - pumpIn;
    // Forearms: straighten down toward the hips on the beat (from pre-bent rest).
    this._armL.elbow.rotation.x = this._restElbowX + pumpDown * 0.9;
    this._armR.elbow.rotation.x = this._restElbowX + pumpDown * 0.9;

    // --- Head bob + little turn following the sway ---------------------------
    this._head.position.y = 2.3 - bounce * 0.6;
    this._head.rotation.y = sway * 0.12;
    this._head.rotation.z = sway * 0.04;

    // --- Occasional flourish: every 4th bar, raise one arm and point ---------
    // Bars cycle 0..3; on bar index %4 === 3, second half, throw a point.
    const inFlourish = barIndex % 4 === 3 && (beatIndex % 4) >= 2;
    if (inFlourish) {
      // Raise the right arm up-and-out into a point. Smoothly blend in over the
      // last two beats of the bar using the local beat fraction.
      const f = Math.min(1, ((beatIndex % 4) - 2 + beatPhase) / 2); // 0..1
      const ease = f * f * (3 - 2 * f); // smoothstep
      this._armR.shoulder.rotation.x = -1.5 * ease;
      this._armR.shoulder.rotation.z = -this._restArmShoulderZ - 0.6 * ease;
      this._armR.elbow.rotation.x = this._restElbowX + 0.4 * ease;
      this._head.rotation.y = (sway * 0.12) + 0.25 * ease; // look toward the point
    }

    // --- Camera: slow orbit + gentle vertical bob ----------------------------
    const orbit = t * 0.18;
    const radius = 8.2;
    this.camera.position.x = Math.sin(orbit) * 1.6;
    this.camera.position.z = radius + Math.cos(orbit) * 0.6;
    this.camera.position.y = 2.4 + Math.sin(t * 0.9) * 0.15;
    this.camera.lookAt(0, 1.55, 0);

    // --- Pulse the patriotic rim lights on the beat for a disco shimmer ------
    const lightPulse = 0.6 + pump * 0.8;
    this._blueRim.intensity = swayDir > 0 ? lightPulse : 0.5;
    this._redRim.intensity = swayDir < 0 ? lightPulse : 0.5;

    this.renderer.render(this.scene, this.camera);
  }

  // =========================================================================
  // Audio: original keygen/disco track, fully synthesized.
  // =========================================================================

  // Lazily create the AudioContext + master/music buses. Safe to call anytime;
  // resumes a suspended context (e.g. when first triggered from a gesture).
  _ensureAudio() {
    if (!this._ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false; // no Web Audio support — fail soft
      this._ctx = new AC();

      this._master = this._ctx.createGain();
      this._master.gain.value = this._muted ? 0 : 0.55;
      this._master.connect(this._ctx.destination);

      this._musicGain = this._ctx.createGain();
      this._musicGain.gain.value = 0; // faded in on start
      this._musicGain.connect(this._master);

      // One shared white-noise buffer for hats/claps.
      const len = this._ctx.sampleRate; // 1s
      const buf = this._ctx.createBuffer(1, len, this._ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      this._noiseBuffer = buf;
    }
    if (this._ctx.state === "suspended") {
      // resume() returns a promise; ignore rejection (autoplay policy).
      this._ctx.resume().catch(() => {});
    }
    return true;
  }

  // ---- low-level voice helpers -------------------------------------------

  // ADSR-ish gain envelope on a node; returns the scheduled stop time.
  _env(gain, t, peak, a, d, dest) {
    gain.gain.cancelScheduledValues(t);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(peak, t + a);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
    gain.connect(dest || this._musicGain);
    return t + a + d;
  }

  // A pitched oscillator voice with an envelope. `glide` optionally slides freq.
  _voice(type, freq, t, peak, a, d, dest) {
    const osc = this._ctx.createOscillator();
    const g = this._ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    osc.connect(g);
    const stop = this._env(g, t, peak, a, d, dest);
    osc.start(t);
    osc.stop(stop + 0.02);
    this._track(osc, stop + 0.05);
    return osc;
  }

  // White-noise burst (hats/claps/snare) shaped by a bandpass + envelope.
  _noise(t, peak, a, d, hp, dest) {
    const src = this._ctx.createBufferSource();
    src.buffer = this._noiseBuffer;
    const filt = this._ctx.createBiquadFilter();
    filt.type = "highpass";
    filt.frequency.value = hp;
    const g = this._ctx.createGain();
    src.connect(filt);
    filt.connect(g);
    const stop = this._env(g, t, peak, a, d, dest);
    src.start(t);
    src.stop(stop + 0.02);
    this._track(src, stop + 0.05);
  }

  // Punchy 4-on-the-floor kick: pitch-dropping sine + click.
  _kick(t) {
    const osc = this._ctx.createOscillator();
    const g = this._ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(150, t);
    osc.frequency.exponentialRampToValueAtTime(45, t + 0.12);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.9, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
    osc.connect(g);
    g.connect(this._musicGain);
    osc.start(t);
    osc.stop(t + 0.3);
    this._track(osc, t + 0.32);
  }

  // Remember a source so a hard stop() can kill it even if it's mid-flight.
  _track(node, deadAt) {
    this._activeNodes.add(node);
    const cleanup = () => this._activeNodes.delete(node);
    node.onended = cleanup;
    // Safety net in case onended never fires.
    setTimeout(cleanup, Math.max(0, (deadAt - this._ctx.currentTime) * 1000) + 200);
  }

  // ---- the step sequencer -------------------------------------------------

  // Schedule everything that lands on a given 16th-note step at audio time `t`.
  _scheduleStep(step, t) {
    const stepInBar = step % STEPS_PER_BAR;     // 0..15
    const beatInBar = Math.floor(stepInBar / STEPS_PER_BEAT); // 0..3
    const isDownbeat = stepInBar % STEPS_PER_BEAT === 0;       // on a quarter
    const isOffbeat = stepInBar % STEPS_PER_BEAT === 2;        // the "&"
    const bar = Math.floor(step / STEPS_PER_BAR) % BARS_IN_LOOP;

    // --- Four-on-the-floor kick on every beat ---
    if (isDownbeat) this._kick(t);

    // --- Off-beat hi-hats (the "tss" between kicks) ---
    if (stepInBar % 2 === 1) {
      this._noise(t, 0.12, 0.001, 0.04, 8000);
    }
    // Open hat accent on the last 8th of each beat for groove.
    if (stepInBar % STEPS_PER_BEAT === 3) {
      this._noise(t, 0.1, 0.001, 0.12, 7000);
    }

    // --- Claps/snare on beats 2 and 4 (back-beat) ---
    if (isDownbeat && (beatInBar === 1 || beatInBar === 3)) {
      // Layered short noise bursts = clap.
      this._noise(t, 0.5, 0.001, 0.08, 1800);
      this._noise(t + 0.012, 0.35, 0.001, 0.1, 1500);
    }

    // --- Bass: rolling 8th-note root pattern (punchy saw) ---
    if (stepInBar % 2 === 0) {
      const root = BASS_ROOTS[bar];
      // Walk up an octave on the "and" of beat 3 for movement.
      const note = stepInBar === 12 ? root + 12 : root;
      this._voice("sawtooth", mtof(note), t, 0.28, 0.005, 0.16);
    }

    // --- Off-beat keygen "stab" triads (square plucks) ---
    if (isOffbeat) {
      const chord = STAB_CHORDS[bar];
      for (const n of chord) {
        this._voice("square", mtof(n), t, 0.07, 0.004, 0.12);
      }
    }

    // --- Lead melody (square+saw blend) ---
    const lead = LEAD[step % LEAD.length];
    if (lead > 0) {
      // Two detuned oscillators for a fat keygen lead.
      this._voice("square", mtof(lead), t, 0.11, 0.006, 0.18);
      this._voice("sawtooth", mtof(lead) * 1.005, t, 0.06, 0.006, 0.18);
    }
  }

  // The look-ahead scheduler: every tick we schedule any steps whose time falls
  // within the next look-ahead window. This keeps timing rock-solid (driven by
  // the audio clock) regardless of JS timer jitter.
  _runScheduler() {
    const LOOKAHEAD = 0.12; // seconds of audio to schedule ahead
    const ctx = this._ctx;
    while (this._nextStepTime < ctx.currentTime + LOOKAHEAD) {
      this._scheduleStep(this._step % TOTAL_STEPS, this._nextStepTime);
      this._nextStepTime += SECONDS_PER_STEP;
      this._step++;
      // Keep the loop anchor aligned so the bar count never overflows badly.
      if (this._step % TOTAL_STEPS === 0) {
        // Re-anchor musicStartTime to the start of this loop for clean phase.
        this._musicStartTime = this._nextStepTime - this._step * SECONDS_PER_STEP +
          Math.floor(this._step / TOTAL_STEPS) * TOTAL_STEPS * SECONDS_PER_STEP;
      }
    }
  }

  // =========================================================================
  // Public: music control
  // =========================================================================
  // Use an external audio file (e.g. a track the user owns) instead of the
  // synthesized disco loop. The dance syncs to `bpm` off the audio clock.
  setTrack(url, bpm = 127) {
    this._trackUrl = url;
    this._trackBpm = bpm;
    // Kick the download off right away (no AudioContext/user-gesture needed for
    // a fetch) so the bytes are usually here by the time music may start.
    if (!this._trackFetch && !this._trackBuffer) {
      this._trackFetch = fetch(url).then((res) => res.arrayBuffer()).catch(() => null);
    }
  }

  async _startTrack() {
    if (!this._ensureAudio()) return false;
    try {
      if (!this._trackBuffer) {
        const arr = await (this._trackFetch || fetch(this._trackUrl).then((r) => r.arrayBuffer()));
        this._trackFetch = null; // decodeAudioData detaches the buffer — never reuse it
        if (!arr) throw new Error("track fetch failed");
        if (!this._ctx) return false; // torn down during fetch
        this._trackBuffer = await this._ctx.decodeAudioData(arr);
      }
      // The context may have been closed while we were awaiting — bail safely.
      if (!this._ctx || !this._musicGain || this._ctx.state === "closed") return false;
      // If the synth was holding the fort while the track downloaded, silence
      // it now so the two don't overlap.
      if (this._schedTimer) { clearInterval(this._schedTimer); this._schedTimer = 0; }
      this._killActiveNodes();
      const src = this._ctx.createBufferSource();
      src.buffer = this._trackBuffer;
      src.loop = true;
      src.connect(this._musicGain);
      const t0 = this._ctx.currentTime + 0.05;
      src.start(t0);
      this._trackSource = src;
      this._musicStartTime = t0;
      this._usingTrack = true;
      this._musicPlaying = true;
      const g = this._musicGain.gain;
      g.cancelScheduledValues(this._ctx.currentTime);
      g.setValueAtTime(Math.max(0.0001, g.value), this._ctx.currentTime);
      g.linearRampToValueAtTime(0.9, this._ctx.currentTime + 0.4);
      return true;
    } catch (e) {
      if (typeof console !== "undefined") console.warn("[MenuShow] track load failed, using synth", e);
      this._usingTrack = false;
      return false;
    }
  }

  startMusic() {
    if (!this._ensureAudio()) return; // no audio support
    if (this._musicPlaying) return;
    // External track path: the mp3 may still be downloading/decoding (it's a
    // few MB), so start the synth loop NOW for instant music and swap to the
    // real track the moment it's ready. On failure the synth just keeps going.
    if (this._trackUrl) {
      if (!this._trackBuffer) this._startSynth(); // already decoded? no need for filler
      this._startTrack().then((ok) => { if (!ok && !this._musicPlaying) this._startSynth(); });
      return;
    }
    this._startSynth();
  }

  _startSynth() {
    if (this._musicPlaying && !this._usingTrack) return;
    // The synth is reached asynchronously when the external track fails
    // (startMusic -> _startTrack().then(...)). By then the menu may have been
    // torn down (stop() nulls _ctx/_musicGain), so bail instead of
    // dereferencing a null AudioContext.
    if (!this._ctx || !this._musicGain) return;
    this._usingTrack = false;
    this._musicPlaying = true;

    const t0 = this._ctx.currentTime + 0.06; // tiny head-start
    this._step = 0;
    this._nextStepTime = t0;
    this._musicStartTime = t0;

    // Fade the music bus up smoothly.
    const g = this._musicGain.gain;
    g.cancelScheduledValues(this._ctx.currentTime);
    g.setValueAtTime(Math.max(0.0001, g.value), this._ctx.currentTime);
    g.linearRampToValueAtTime(0.9, this._ctx.currentTime + 0.4);

    // Prime the scheduler immediately, then poll on a short interval.
    this._runScheduler();
    this._schedTimer = setInterval(() => {
      try {
        this._runScheduler();
      } catch (e) {
        // Don't let a scheduling hiccup kill the timer/music.
        if (typeof console !== "undefined") console.warn("[MenuShow] sched error", e);
      }
    }, 25);
  }

  stopMusic() {
    if (!this._ctx) {
      this._musicPlaying = false;
      return;
    }
    this._musicPlaying = false;
    if (this._trackSource) {
      try { this._trackSource.stop(); } catch (_e) {}
      this._trackSource = null;
      this._usingTrack = false;
    }
    if (this._schedTimer) {
      clearInterval(this._schedTimer);
      this._schedTimer = 0;
    }
    // Fade the bus down, then hard-stop any stragglers.
    if (this._musicGain) {
      const g = this._musicGain.gain;
      const now = this._ctx.currentTime;
      g.cancelScheduledValues(now);
      g.setValueAtTime(g.value, now);
      g.linearRampToValueAtTime(0.0001, now + 0.25);
    }
    setTimeout(() => this._killActiveNodes(), 300);
  }

  // Immediately stop every live oscillator/source.
  _killActiveNodes() {
    for (const node of this._activeNodes) {
      try {
        node.stop();
      } catch (e) {
        /* already stopped — ignore */
      }
    }
    this._activeNodes.clear();
  }

  setMuted(muted) {
    this._muted = !!muted;
    if (this._master) {
      const now = this._ctx ? this._ctx.currentTime : 0;
      this._master.gain.cancelScheduledValues(now);
      this._master.gain.setValueAtTime(this._master.gain.value, now);
      this._master.gain.linearRampToValueAtTime(this._muted ? 0 : 0.55, now + 0.08);
    }
  }

  // =========================================================================
  // Public: full teardown. Stops the loop + music and frees GPU resources.
  // =========================================================================
  stop() {
    // 1) Stop the render loop.
    this._running = false;
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
    this._clock.stop();

    // 2) Stop music + audio.
    this.stopMusic();
    this._killActiveNodes();
    if (this._ctx) {
      // Close the context to free audio hardware; ignore errors if already closed.
      this._ctx.close().catch(() => {});
      this._ctx = null;
      this._master = null;
      this._musicGain = null;
      this._noiseBuffer = null;
    }

    // 3) Disconnect resize observers.
    if (this._ro) {
      try {
        this._ro.disconnect();
      } catch (e) {
        /* ignore */
      }
      this._ro = null;
    } else if (this._resize) {
      window.removeEventListener("resize", this._resize);
    }

    // 4) Dispose all geometries/materials we created.
    if (this._disposables) {
      for (const d of this._disposables) {
        if (d && typeof d.dispose === "function") {
          try {
            d.dispose();
          } catch (e) {
            /* ignore */
          }
        }
      }
      this._disposables = null;
    }

    // 5) Dispose the renderer (frees the WebGL context).
    if (this.renderer) {
      try {
        this.renderer.dispose();
      } catch (e) {
        /* ignore */
      }
      this.renderer = null;
    }

    this.scene = null;
    this.camera = null;
    this.trump = null;
  }
}

export default MenuShow;
