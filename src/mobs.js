// MAGACraft mobs: blocky procedural creatures with AI, gravity, collision,
// floating nametags, melee + contact combat. Self-contained ES module.
//
// Public API (see MobManager):
//   new MobManager(world, scene)
//   manager.setCamera(camera)
//   manager.update(dt, playerPos) -> number   // contact damage dealt to player this frame
//   manager.attack(origin, dir)   -> { name, killed } | null
//   manager.count                 -> number    // live mob count
import * as THREE from "three";

// ---------------------------------------------------------------------------
// Tuning constants
// ---------------------------------------------------------------------------
const MAX_MOBS = 28;            // hard cap on live mobs
const SPAWN_INTERVAL = 2.2;     // seconds between spawn attempts
const SPAWN_RADIUS = 40;        // spawn within this many blocks of the player
const SPAWN_MIN_RADIUS = 10;    // don't spawn right on top of the player
const DESPAWN_RADIUS = 70;      // remove mobs farther than this from the player
const GRAVITY = 26;             // blocks/sec^2 (matches player.js)
const CONTACT_RANGE = 1.1;      // horizontal distance for a hostile contact hit
const CONTACT_COOLDOWN = 0.8;   // seconds between contact damage ticks
const ATTACK_RANGE = 4.5;       // melee reach in blocks
const KNOCKBACK = 6.0;          // horizontal knockback impulse on melee hit
const CREEPER_FUSE_RANGE = 2.0; // distance at which the creeper begins detonation
const CREEPER_FUSE_TIME = 1.2;  // seconds of fuse before it blows
const CREEPER_BLAST_RANGE = 4.0;// radius of the creeper's explosion damage
const CREEPER_BLAST_DAMAGE = 14;// burst damage if player is in the blast

// --- smoothing / easing tuning ---
const TURN_LERP = 7.0;          // facing lerp speed (higher = snappier turns)
const ACCEL = 10.0;             // horizontal acceleration toward target velocity
const ANIM_LERP = 10.0;         // limb/wing angle easing toward target pose

// --- day/night-aware spawning ---
const NIGHT_DESPAWN_GRACE = 8.0;   // daylight seconds before a hostile may despawn
const HOSTILE_DAY_DESPAWN_CHANCE = 0.25; // per eligible mob per spawn tick

// --- ranged attack (Deep State Agent) ---
const RANGED_RANGE = 18;        // max distance to consider a ranged shot
const RANGED_MIN_RANGE = 4;     // don't snipe at point-blank
const RANGED_COOLDOWN = 3.2;    // seconds between shots
const PROJECTILE_SPEED = 14;    // blocks/sec
const PROJECTILE_LIFE = 4.0;    // seconds before a projectile expires
const PROJECTILE_HIT_RANGE = 1.0; // proximity to player that counts as a hit
const PROJECTILE_DAMAGE = 5;    // damage per projectile hit

// --- boss ---
const BOSS_KEY = "swampThing";
const BOSS_SPAWN_CHANCE = 0.06; // chance per night spawn attempt when none alive
const BOSS_CONTACT_DAMAGE = 12;

// Reused temp objects so the hot loop avoids per-frame allocations.
const _tmpV = new THREE.Vector3();
const _tmpV2 = new THREE.Vector3();
const _tmpV3 = new THREE.Vector3();
const _tmpBox = new THREE.Box3();
const _camPos = new THREE.Vector3();

// Frame-rate independent exponential smoothing factor.
function smoothFactor(rate, dt) { return 1 - Math.exp(-rate * dt); }
// Shortest-path angular lerp (handles wraparound).
function lerpAngle(a, b, t) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  else if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

// Deterministic-ish helpers ---------------------------------------------------
function rand(min, max) { return min + Math.random() * (max - min); }
function randInt(min, max) { return Math.floor(rand(min, max + 1)); }
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function safe(n, fallback = 0) { return Number.isFinite(n) ? n : fallback; }

// ---------------------------------------------------------------------------
// Mob type definitions (cheesy MAGA roster). Each builder returns a THREE.Group
// holding the blocky model plus references to animatable parts on group.userData.
// ---------------------------------------------------------------------------
const HOSTILE = "hostile";
const NEUTRAL = "neutral";
const FRIENDLY = "friendly";

// Small helper to make a colored Lambert box centered at a given offset.
function box(w, h, d, color, x, y, z) {
  const geo = new THREE.BoxGeometry(w, h, d);
  const mat = new THREE.MeshLambertMaterial({ color });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  return mesh;
}

// Each definition: model height (for AABB), and a build() that returns a group
// whose origin is at the mob's FEET (y=0 is ground contact).
const MOB_TYPES = {
  sleepyJoe: {
    displayName: "Sleepy Joe",
    faction: HOSTILE,
    moveSpeed: 1.4,
    maxHealth: 20,
    height: 1.8,
    half: 0.35,
    nameColor: "#9ecbff",
    drop: { item: "Covfefe", min: 1, max: 2 },
    build() {
      const g = new THREE.Group();
      const skin = 0xdcb594, suit = 0x26324a;
      // legs
      const lLeg = box(0.28, 0.7, 0.28, suit, -0.16, 0.35, 0);
      const rLeg = box(0.28, 0.7, 0.28, suit, 0.16, 0.35, 0);
      // torso (slumped forward a touch)
      const torso = box(0.62, 0.7, 0.34, suit, 0, 1.05, 0.04);
      torso.rotation.x = 0.18;
      // arms hanging
      const lArm = box(0.2, 0.7, 0.22, suit, -0.42, 1.0, 0.02);
      const rArm = box(0.2, 0.7, 0.22, suit, 0.42, 1.0, 0.02);
      // head + aviator sunglasses (dark box across the eyes)
      const head = box(0.46, 0.46, 0.46, skin, 0, 1.62, 0.04);
      const shades = box(0.48, 0.14, 0.06, 0x101014, 0, 1.66, 0.27);
      const hair = box(0.5, 0.12, 0.5, 0xf2f2f2, 0, 1.84, 0.04);
      g.add(lLeg, rLeg, torso, lArm, rArm, head, shades, hair);
      g.userData.legs = [lLeg, rLeg];
      g.userData.arms = [lArm, rArm];
      return g;
    },
  },

  fakeNewsCreeper: {
    displayName: "Fake News Creeper",
    faction: HOSTILE,
    moveSpeed: 1.8,        // base; speeds up near player
    maxHealth: 14,
    height: 1.7,
    half: 0.33,
    nameColor: "#7CFC7C",
    creeper: true,
    drop: { item: "Gunpowder", min: 1, max: 1 },
    build() {
      const g = new THREE.Group();
      const green = 0x4caf50;
      const lLeg = box(0.3, 0.5, 0.3, green, -0.18, 0.25, 0);
      const rLeg = box(0.3, 0.5, 0.3, green, 0.18, 0.25, 0);
      const body = box(0.6, 0.9, 0.36, green, 0, 1.0, 0);
      const head = box(0.5, 0.5, 0.5, green, 0, 1.65, 0);
      // creeper face: dark voids
      const eyeL = box(0.14, 0.14, 0.04, 0x111111, -0.13, 1.72, 0.26);
      const eyeR = box(0.14, 0.14, 0.04, 0x111111, 0.13, 1.72, 0.26);
      const mouth = box(0.18, 0.22, 0.04, 0x111111, 0, 1.55, 0.26);
      g.add(lLeg, rLeg, body, head, eyeL, eyeR, mouth);
      g.userData.legs = [lLeg, rLeg];
      g.userData.body = body; // pulsed during fuse
      g.userData.baseColor = green;
      return g;
    },
  },

  deepState: {
    displayName: "Deep State Agent",
    faction: HOSTILE,
    moveSpeed: 2.4,
    maxHealth: 18,
    height: 1.85,
    half: 0.34,
    nameColor: "#cccccc",
    ranged: true,
    drop: { item: "Classified Doc", min: 1, max: 1 },
    build() {
      const g = new THREE.Group();
      const suit = 0x14161c, skin = 0xc79a78;
      const lLeg = box(0.26, 0.75, 0.26, suit, -0.16, 0.37, 0);
      const rLeg = box(0.26, 0.75, 0.26, suit, 0.16, 0.37, 0);
      const torso = box(0.6, 0.75, 0.32, suit, 0, 1.12, 0);
      const tie = box(0.1, 0.4, 0.04, 0x8a0000, 0, 1.18, 0.17);
      const lArm = box(0.2, 0.72, 0.22, suit, -0.41, 1.1, 0);
      const rArm = box(0.2, 0.72, 0.22, suit, 0.41, 1.1, 0);
      const head = box(0.44, 0.44, 0.44, skin, 0, 1.7, 0);
      const glasses = box(0.46, 0.1, 0.05, 0x050505, 0, 1.72, 0.24);
      const earpiece = box(0.06, 0.06, 0.06, 0x222222, 0.24, 1.68, 0.0);
      g.add(lLeg, rLeg, torso, tie, lArm, rArm, head, glasses, earpiece);
      g.userData.legs = [lLeg, rLeg];
      g.userData.arms = [lArm, rArm];
      return g;
    },
  },

  swampGator: {
    displayName: "Swamp Gator",
    faction: NEUTRAL,
    moveSpeed: 1.2,
    maxHealth: 16,
    height: 0.8,
    half: 0.45,
    nameColor: "#6fae5a",
    drop: { item: "Gator Hide", min: 1, max: 1 },
    build() {
      const g = new THREE.Group();
      const green = 0x3e6b3a, belly = 0x6a8f4f;
      const body = box(0.7, 0.4, 1.3, green, 0, 0.35, 0);
      const bellyBox = box(0.55, 0.12, 1.1, belly, 0, 0.2, 0);
      // four stubby legs
      const fl = box(0.16, 0.3, 0.16, green, -0.3, 0.15, 0.45);
      const fr = box(0.16, 0.3, 0.16, green, 0.3, 0.15, 0.45);
      const bl = box(0.16, 0.3, 0.16, green, -0.3, 0.15, -0.45);
      const br = box(0.16, 0.3, 0.16, green, 0.3, 0.15, -0.45);
      // snout + tail
      const snout = box(0.4, 0.22, 0.5, green, 0, 0.32, 0.85);
      const eyeL = box(0.1, 0.1, 0.1, 0xffeb3b, -0.14, 0.5, 0.55);
      const eyeR = box(0.1, 0.1, 0.1, 0xffeb3b, 0.14, 0.5, 0.55);
      const tail = box(0.36, 0.28, 0.6, green, 0, 0.34, -0.85);
      g.add(body, bellyBox, fl, fr, bl, br, snout, eyeL, eyeR, tail);
      g.userData.legs = [fl, br]; // diagonal gait pair
      g.userData.legs2 = [fr, bl];
      return g;
    },
  },

  rino: {
    displayName: "RINO",
    faction: NEUTRAL,
    flees: true,
    moveSpeed: 2.8,
    maxHealth: 22,
    height: 1.2,
    half: 0.5,
    nameColor: "#b8b8b8",
    drop: { item: "Horn", min: 1, max: 1 },
    build() {
      const g = new THREE.Group();
      const gray = 0x9a9a9a, dark = 0x707070;
      const body = box(0.9, 0.7, 1.4, gray, 0, 0.75, 0);
      const head = box(0.55, 0.5, 0.55, gray, 0, 0.8, 0.85);
      const horn = box(0.12, 0.34, 0.12, 0xe8e0d0, 0, 1.05, 1.1);
      horn.rotation.x = -0.5;
      const fl = box(0.22, 0.55, 0.22, dark, -0.3, 0.27, 0.45);
      const fr = box(0.22, 0.55, 0.22, dark, 0.3, 0.27, 0.45);
      const bl = box(0.22, 0.55, 0.22, dark, -0.3, 0.27, -0.45);
      const br = box(0.22, 0.55, 0.22, dark, 0.3, 0.27, -0.45);
      const tail = box(0.1, 0.1, 0.4, dark, 0, 0.8, -0.85);
      g.add(body, head, horn, fl, fr, bl, br, tail);
      g.userData.legs = [fl, br];
      g.userData.legs2 = [fr, bl];
      return g;
    },
  },

  baldEagle: {
    displayName: "Bald Eagle",
    faction: FRIENDLY,
    moveSpeed: 1.6,
    maxHealth: 8,
    height: 0.9,
    half: 0.35,
    nameColor: "#fff6c0",
    eagle: true,
    drop: { item: "Eagle Feather", min: 1, max: 1 },
    build() {
      const g = new THREE.Group();
      const brown = 0x5a3a1e, white = 0xf5f5f5, beak = 0xffc107;
      const body = box(0.4, 0.5, 0.5, brown, 0, 0.45, 0);
      const head = box(0.34, 0.34, 0.34, white, 0, 0.85, 0.05);
      const beakBox = box(0.12, 0.12, 0.2, beak, 0, 0.82, 0.27);
      const lWing = box(0.5, 0.1, 0.4, brown, -0.42, 0.5, 0);
      const rWing = box(0.5, 0.1, 0.4, brown, 0.42, 0.5, 0);
      const tail = box(0.3, 0.1, 0.3, white, 0, 0.4, -0.32);
      const lLeg = box(0.1, 0.2, 0.1, beak, -0.1, 0.1, 0);
      const rLeg = box(0.1, 0.2, 0.1, beak, 0.1, 0.1, 0);
      g.add(body, head, beakBox, lWing, rWing, tail, lLeg, rLeg);
      g.userData.wings = [lWing, rWing];
      return g;
    },
  },

  swampThing: {
    displayName: "The Swamp Thing",
    faction: HOSTILE,
    moveSpeed: 1.1,          // slow heavy chaser
    maxHealth: 120,
    height: 5.2,
    half: 1.1,
    nameColor: "#7fff7f",
    boss: true,
    build() {
      const g = new THREE.Group();
      // Roughly 3x the scale of a humanoid: big blocky swamp creature.
      const moss = 0x2f5d34, dark = 0x1f3d22, vine = 0x3f7a3a, eye = 0xffd23f;
      const lLeg = box(0.9, 1.9, 0.9, dark, -0.6, 0.95, 0);
      const rLeg = box(0.9, 1.9, 0.9, dark, 0.6, 0.95, 0);
      const torso = box(2.0, 2.2, 1.1, moss, 0, 3.0, 0);
      const lArm = box(0.7, 2.1, 0.7, dark, -1.45, 3.0, 0);
      const rArm = box(0.7, 2.1, 0.7, dark, 1.45, 3.0, 0);
      const head = box(1.3, 1.3, 1.3, moss, 0, 4.55, 0);
      const eyeL = box(0.26, 0.26, 0.1, eye, -0.32, 4.7, 0.66);
      const eyeR = box(0.26, 0.26, 0.1, eye, 0.32, 4.7, 0.66);
      // moss/vine details
      const v1 = box(1.9, 0.3, 1.0, vine, 0, 3.7, 0.06);
      const v2 = box(1.9, 0.3, 1.0, vine, 0, 2.3, 0.06);
      g.add(lLeg, rLeg, torso, lArm, rArm, head, eyeL, eyeR, v1, v2);
      g.userData.legs = [lLeg, rLeg];
      g.userData.arms = [lArm, rArm];
      g.userData.boss = true;
      return g;
    },
    drop: { item: "Golden Crown", min: 1, max: 1 },
  },
};

const MOB_KEYS = Object.keys(MOB_TYPES);

// ---------------------------------------------------------------------------
// Nametag sprite: a small canvas-drawn label that billboards toward the camera.
// ---------------------------------------------------------------------------
function makeNametag(text, color) {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  ctx.font = "bold 32px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  // soft dark backing for readability
  const metrics = ctx.measureText(text);
  const pad = 16;
  const w = clamp(metrics.width + pad * 2, 40, 256);
  ctx.fillStyle = "rgba(0,0,0,0.55)";
  ctx.fillRect((256 - w) / 2, 8, w, 48);
  ctx.fillStyle = color || "#ffffff";
  ctx.fillText(text, 128, 34);

  const tex = new THREE.CanvasTexture(canvas);
  tex.minFilter = THREE.LinearFilter;
  const mat = new THREE.SpriteMaterial({ map: tex, depthTest: true, transparent: true });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(1.6, 0.4, 1);
  return sprite;
}

// ---------------------------------------------------------------------------
// Floating health bar: a thin red background quad with a green foreground quad
// that scales to currentHealth/maxHealth. Both are Sprites so they billboard
// toward the camera automatically. Returns a small group with update/setVisible.
// ---------------------------------------------------------------------------
function makeHealthBar(width) {
  const W = width || 1.3;
  const H = 0.16;
  const group = new THREE.Group();

  const bgMat = new THREE.SpriteMaterial({ color: 0x3a0000, depthTest: true, transparent: true });
  const bg = new THREE.Sprite(bgMat);
  bg.scale.set(W, H, 1);

  const fgMat = new THREE.SpriteMaterial({ color: 0x2ecf3a, depthTest: true, transparent: true });
  const fg = new THREE.Sprite(fgMat);
  fg.scale.set(W, H * 0.7, 1);
  // Render foreground slightly in front so it never z-fights with the backing.
  fg.position.z = 0.001;

  group.add(bg, fg);
  group.userData.fg = fg;
  group.userData.bg = bg;
  group.userData.fullWidth = W;
  group.userData.set = function (frac) {
    frac = clamp(safe(frac, 0), 0, 1);
    fg.scale.x = W * frac;
    // Left-anchor the shrinking bar so it drains from the right.
    fg.position.x = -W * (1 - frac) * 0.5;
    // Tint green -> yellow -> red as health drops.
    const c = fgMat.color;
    if (frac > 0.5) c.setRGB(1 - (frac - 0.5) * 2 * 0.82, 0.81, 0.227);
    else c.setRGB(0.85, 0.18 + frac * 1.26, 0.18);
  };
  return group;
}

// ---------------------------------------------------------------------------
// A single mob instance: holds state, model group, AABB half-extents, etc.
// ---------------------------------------------------------------------------
class Mob {
  constructor(def, key, pos) {
    this.def = def;
    this.key = key;
    this.displayName = def.displayName;
    this.faction = def.faction;
    this.maxHealth = def.maxHealth;
    this.health = def.maxHealth;
    this.half = def.half;
    this.heightBlocks = def.height;

    this.group = def.build();
    this.group.position.copy(pos);

    // Nametag floats above the head.
    this.nametag = makeNametag(def.displayName, def.nameColor);
    this.nametag.position.set(0, def.height + 0.55, 0);
    this.group.add(this.nametag);

    // Floating health bar, just above the nametag.
    this.healthBar = makeHealthBar(def.boss ? 2.4 : 1.3);
    this.healthBar.position.set(0, def.height + 0.92, 0);
    this.healthBar.userData.set(1);
    this.group.add(this.healthBar);
    // Hostiles (and the boss) always show their bar; others reveal it on damage.
    this.healthBarVisible = def.faction === HOSTILE || !!def.boss;
    this.healthBar.visible = this.healthBarVisible;

    this.vel = new THREE.Vector3();
    this.targetVel = new THREE.Vector3(); // desired horizontal velocity (eased toward)
    this.onGround = false;
    this.yaw = rand(0, Math.PI * 2);
    this.targetYaw = this.yaw;    // facing eased toward this
    this.animPhase = rand(0, Math.PI * 2);
    this.animAmt = 0;             // eased animation amplitude (0 idle .. 1 moving)
    this.wanderTimer = 0;
    this.wanderDir = new THREE.Vector3();
    this.provoked = false;       // neutral mobs turned hostile after being hit
    this.contactCooldown = 0;
    this.fuse = 0;               // creeper detonation timer
    this.detonating = false;
    this.dead = false;
    this.rangedCooldown = rand(1.0, RANGED_COOLDOWN); // ranged attacker fire timer
    this.daylightTimer = 0;      // accumulated daylight seconds (for despawn grace)
    this.isBoss = !!def.boss;
  }

  get pos() { return this.group.position; }
}

// ---------------------------------------------------------------------------
// MobManager — owns all mobs, spawning, AI, combat.
// ---------------------------------------------------------------------------
export class MobManager {
  constructor(world, scene) {
    this.world = world;
    this.scene = scene;
    this.camera = null;
    this.mobs = [];
    this.spawnTimer = SPAWN_INTERVAL;
    // explosion damage that should be applied to the player on the next update.
    this._pendingPlayerDamage = 0;
    // Day/night: 0=midnight, 0.5=noon. Default noon (safe for friendlies).
    this.timeOfDay = 0.5;
    // Loot drop callback: fn(itemName, count, position).
    this._dropCallback = null;
    // Active projectiles (Deep State ranged shots).
    this.projectiles = [];
    // Optional flash hook set when the boss dies (consumed by integrator if read).
    this.bossFlash = 0;
  }

  setCamera(camera) { this.camera = camera; }

  // t in [0,1): 0=midnight, 0.5=noon. Drives hostile spawn gating.
  setTimeOfDay(t) {
    t = safe(t, 0.5);
    // wrap into [0,1)
    t = t - Math.floor(t);
    this.timeOfDay = t;
  }

  // fn(itemName, count, position) invoked whenever a mob dies.
  setDropCallback(fn) { this._dropCallback = (typeof fn === "function") ? fn : null; }

  // Is it night right now? (used to gate hostile spawns)
  get isNight() { return this.timeOfDay < 0.25 || this.timeOfDay > 0.78; }

  get count() { return this.mobs.length; }

  // Emit a mob's themed loot drop via the registered callback.
  _emitDrop(mob) {
    const cb = this._dropCallback;
    if (!cb) return;
    const drop = mob.def && mob.def.drop;
    if (!drop) return;
    const count = randInt(drop.min || 1, drop.max || 1);
    if (count <= 0) return;
    _tmpV3.copy(mob.pos);
    _tmpV3.y += mob.heightBlocks * 0.5;
    try { cb(drop.item, count, _tmpV3); } catch (e) { /* never throw from update */ }
  }

  // ---- collision: is the mob's AABB colliding with solid voxels at pos? ----
  collides(mob, x, y, z) {
    const h = mob.half;
    const minX = Math.floor(x - h), maxX = Math.floor(x + h);
    const minY = Math.floor(y), maxY = Math.floor(y + mob.heightBlocks);
    const minZ = Math.floor(z - h), maxZ = Math.floor(z + h);
    for (let bx = minX; bx <= maxX; bx++)
      for (let by = minY; by <= maxY; by++)
        for (let bz = minZ; bz <= maxZ; bz++)
          if (this.world.isSolid(bx, by, bz)) return true;
    return false;
  }

  // Move a mob along one axis with simple collision resolution.
  // Returns true if movement was blocked on that axis.
  moveAxis(mob, axis, amount) {
    if (amount === 0 || !Number.isFinite(amount)) return false;
    const p = mob.pos;
    const nx = axis === "x" ? p.x + amount : p.x;
    const ny = axis === "y" ? p.y + amount : p.y;
    const nz = axis === "z" ? p.z + amount : p.z;
    if (!this.collides(mob, nx, ny, nz)) {
      p[axis] += amount;
      return false;
    }
    if (axis === "y") {
      if (amount < 0) mob.onGround = true;
      mob.vel.y = 0;
    } else {
      mob.vel[axis] = 0;
    }
    return true;
  }

  // ---- spawning ----
  trySpawn(playerPos) {
    if (this.mobs.length >= MAX_MOBS) return;
    const w = this.world;
    for (let attempt = 0; attempt < 8; attempt++) {
      const ang = rand(0, Math.PI * 2);
      const dist = rand(SPAWN_MIN_RADIUS, SPAWN_RADIUS);
      const x = Math.floor(playerPos.x + Math.cos(ang) * dist);
      const z = Math.floor(playerPos.z + Math.sin(ang) * dist);
      if (x < 1 || x >= w.SX - 1 || z < 1 || z >= w.SZ - 1) continue;
      const surf = w.surfaceHeight(x, z);
      if (surf <= 0 || surf >= w.SY - 3) continue;
      const groundId = w.get(x, surf, z);
      if (groundId === 0 || groundId === 11) continue;       // need solid, non-water ground
      const feetY = surf + 1;
      // must be open air for the mob to stand in
      if (w.isSolid(x, feetY, z) || w.isSolid(x, feetY + 1, z)) continue;

      const key = this.pickMobFor(groundId);
      if (!key) continue;                  // nothing eligible to spawn right now
      const def = MOB_TYPES[key];
      _tmpV.set(x + 0.5, feetY, z + 0.5);
      const mob = new Mob(def, key, _tmpV);
      if (this.collides(mob, _tmpV.x, _tmpV.y, _tmpV.z)) continue; // wedged in geometry
      this.mobs.push(mob);
      this.scene.add(mob.group);
      return;
    }
  }

  // Count how many mobs of a given key are currently alive.
  countOfKey(key) {
    let n = 0;
    for (const m of this.mobs) if (m.key === key) n++;
    return n;
  }

  // Weighted pick, biased slightly by terrain (gators near swamp dirt/sand).
  // Day/night aware: hostiles only spawn at night; neutrals/friendlies anytime.
  // Returns null if nothing eligible was rolled (caller retries next attempt).
  pickMobFor(groundId) {
    const night = this.isNight;

    // Rare boss roll: night only, max 1 alive.
    if (night && this.countOfKey(BOSS_KEY) === 0 && Math.random() < BOSS_SPAWN_CHANCE) {
      return BOSS_KEY;
    }

    const swampy = groundId === 2 || groundId === 6; // dirt / sand
    if (swampy && Math.random() < 0.22) return "swampGator"; // neutral, anytime

    // Build a weighted table; hostiles drop out entirely during daylight.
    const table = night
      ? [
          ["sleepyJoe", 0.2],
          ["fakeNewsCreeper", 0.18],
          ["deepState", 0.16],
          ["swampGator", 0.12],
          ["rino", 0.12],
          ["baldEagle", 0.16],
        ]
      : [
          // daytime: neutral + friendly only
          ["swampGator", 0.34],
          ["rino", 0.3],
          ["baldEagle", 0.36],
        ];

    let total = 0;
    for (const [, wgt] of table) total += wgt;
    let r = Math.random() * total;
    for (const [k, wgt] of table) {
      if (r < wgt) return k;
      r -= wgt;
    }
    return table.length ? table[table.length - 1][0] : null;
  }

  // ---- per-frame update ----
  update(dt, playerPos) {
    dt = clamp(safe(dt, 0), 0, 0.05); // clamp big frame gaps; never NaN
    if (!playerPos) return 0;

    let damage = this._pendingPlayerDamage;
    this._pendingPlayerDamage = 0;

    // Spawn pacing.
    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0) {
      this.spawnTimer = SPAWN_INTERVAL;
      this.trySpawn(playerPos);
    }

    if (this.camera) this.camera.getWorldPosition(_camPos);

    const daylight = !this.isNight;

    for (let i = this.mobs.length - 1; i >= 0; i--) {
      const mob = this.mobs[i];

      // Despawn distant mobs (cheap to keep the population local).
      const dx = mob.pos.x - playerPos.x;
      const dz = mob.pos.z - playerPos.z;
      const horizDist = Math.hypot(dx, dz);
      if (horizDist > DESPAWN_RADIUS) {
        this.remove(i);
        continue;
      }

      // Hostiles (but not the boss) slowly despawn in daylight, once they've
      // weathered a short grace period and the player isn't looking too close.
      const hostileType = mob.faction === HOSTILE;
      if (daylight && hostileType && !mob.isBoss && !mob.detonating) {
        mob.daylightTimer += dt;
        if (mob.daylightTimer > NIGHT_DESPAWN_GRACE && horizDist > 24 &&
            Math.random() < HOSTILE_DAY_DESPAWN_CHANCE * dt) {
          this.remove(i);
          continue;
        }
      } else {
        mob.daylightTimer = 0;
      }

      const result = this.updateMob(mob, dt, playerPos);
      damage += result;

      // A mob that died this frame (creeper blast / boss collapse) drops loot.
      if (mob.dead) {
        this._emitDrop(mob);
        if (mob.isBoss) this.bossFlash = 0.6;
        this.remove(i);
      }
    }

    // Advance projectiles and fold any hits into the player's damage.
    damage += this.updateProjectiles(dt, playerPos);

    // Decay the boss death flash hint.
    if (this.bossFlash > 0) this.bossFlash = Math.max(0, this.bossFlash - dt);

    return safe(damage, 0);
  }

  // ---- ranged projectiles (Deep State Agent) ----
  // Spawn a small projectile mesh aimed at the player's position at fire time.
  spawnProjectile(mob, playerPos) {
    const geo = new THREE.SphereGeometry(0.12, 6, 6);
    const mat = new THREE.MeshBasicMaterial({ color: 0xff3030 });
    const mesh = new THREE.Mesh(geo, mat);
    // Origin: roughly the agent's chest/eye height.
    mesh.position.set(mob.pos.x, mob.pos.y + mob.heightBlocks * 0.7, mob.pos.z);
    // Aim at the player's torso.
    _tmpV2.set(playerPos.x, playerPos.y + 0.9, playerPos.z).sub(mesh.position);
    const len = _tmpV2.length();
    if (len < 1e-4) { geo.dispose(); mat.dispose(); return; }
    _tmpV2.multiplyScalar(1 / len);
    this.scene.add(mesh);
    this.projectiles.push({
      mesh,
      vx: _tmpV2.x * PROJECTILE_SPEED,
      vy: _tmpV2.y * PROJECTILE_SPEED,
      vz: _tmpV2.z * PROJECTILE_SPEED,
      life: PROJECTILE_LIFE,
    });
  }

  // Returns total projectile-hit damage to the player this frame.
  updateProjectiles(dt, playerPos) {
    let dmg = 0;
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      const m = p.mesh;
      m.position.x += p.vx * dt;
      m.position.y += p.vy * dt;
      m.position.z += p.vz * dt;
      p.life -= dt;

      // Proximity hit on the player.
      const dx = m.position.x - playerPos.x;
      const dy = m.position.y - (playerPos.y + 0.9);
      const dz = m.position.z - playerPos.z;
      const hit = (dx * dx + dy * dy + dz * dz) < PROJECTILE_HIT_RANGE * PROJECTILE_HIT_RANGE;

      // Expire on hit, on lifetime, on falling out of bounds, or on hitting a wall.
      const out = m.position.y < -5 || m.position.y > this.world.SY + 4;
      const blocked = this.world.isSolid(
        Math.floor(m.position.x), Math.floor(m.position.y), Math.floor(m.position.z));

      if (hit) dmg += PROJECTILE_DAMAGE;
      if (hit || p.life <= 0 || out || blocked) {
        this.disposeProjectile(p);
        this.projectiles.splice(i, 1);
      }
    }
    return dmg;
  }

  disposeProjectile(p) {
    this.scene.remove(p.mesh);
    if (p.mesh.geometry) p.mesh.geometry.dispose();
    if (p.mesh.material) p.mesh.material.dispose();
  }

  // Drive AI + physics + animation for one mob. Returns contact damage to player.
  updateMob(mob, dt, playerPos) {
    const def = mob.def;
    let dmg = 0;

    // Horizontal vector toward the player (feet-to-feet).
    _tmpV.set(playerPos.x - mob.pos.x, 0, playerPos.z - mob.pos.z);
    const distToPlayer = _tmpV.length();
    if (distToPlayer > 0.0001) _tmpV.multiplyScalar(1 / distToPlayer);

    const hostile = mob.faction === HOSTILE || mob.provoked;
    let speed = def.moveSpeed;
    let moving = false;

    if (mob.detonating) {
      // Creeper frozen + pulsing while the fuse burns down.
      mob.fuse -= dt;
      this.pulseCreeper(mob);
      mob.targetVel.set(0, 0, 0);
      if (mob.fuse <= 0) {
        dmg += this.detonate(mob, playerPos);
        mob.dead = true;
      }
    } else if (def.creeper && hostile && distToPlayer < CREEPER_FUSE_RANGE) {
      // Begin the fuse once close enough.
      mob.detonating = true;
      mob.fuse = CREEPER_FUSE_TIME;
      mob.targetVel.set(0, 0, 0);
    } else if (hostile) {
      // Chase: steer toward the player (set a TARGET velocity; physics eases in).
      if (def.creeper) speed *= distToPlayer < 8 ? 1.8 : 1.0; // creeper accelerates
      mob.targetVel.x = _tmpV.x * speed;
      mob.targetVel.z = _tmpV.z * speed;
      mob.targetYaw = Math.atan2(_tmpV.x, _tmpV.z);
      moving = true;

      // Ranged attacker: occasional aimed projectile at mid distance.
      if (def.ranged) {
        mob.rangedCooldown -= dt;
        if (mob.rangedCooldown <= 0 && distToPlayer > RANGED_MIN_RANGE &&
            distToPlayer < RANGED_RANGE) {
          mob.rangedCooldown = RANGED_COOLDOWN;
          this.spawnProjectile(mob, playerPos);
        }
      }

      // Contact damage on a cooldown when touching the player.
      mob.contactCooldown -= dt;
      const reach = CONTACT_RANGE + (mob.isBoss ? mob.half : 0);
      if (distToPlayer < reach && Math.abs(mob.pos.y - playerPos.y) < (mob.isBoss ? 5 : 2) &&
          mob.contactCooldown <= 0) {
        mob.contactCooldown = CONTACT_COOLDOWN;
        dmg += this.contactDamage(def);
      }
    } else if (def.flees && distToPlayer < 16) {
      // RINO flees: move directly away from the player.
      mob.targetVel.x = -_tmpV.x * speed;
      mob.targetVel.z = -_tmpV.z * speed;
      mob.targetYaw = Math.atan2(-_tmpV.x, -_tmpV.z);
      moving = true;
    } else {
      // Wander (passive/friendly idle roaming).
      moving = this.wander(mob, dt);
    }

    if (!mob.detonating) this.applyPhysics(mob, dt, _tmpV.set(0, 0, 0), moving);

    // Keep within world bounds.
    mob.pos.x = clamp(safe(mob.pos.x, 1), 0.5, this.world.SX - 0.5);
    mob.pos.z = clamp(safe(mob.pos.z, 1), 0.5, this.world.SZ - 0.5);
    if (!Number.isFinite(mob.pos.y) || mob.pos.y < -10) {
      // Recover from any fall-through by snapping to the surface.
      const surf = this.world.surfaceHeight(
        clamp(Math.floor(mob.pos.x), 0, this.world.SX - 1),
        clamp(Math.floor(mob.pos.z), 0, this.world.SZ - 1)
      );
      mob.pos.y = surf + 1;
      mob.vel.set(0, 0, 0);
    }

    // Smoothly turn toward the target heading (no snapping).
    mob.yaw = lerpAngle(safe(mob.yaw, 0), safe(mob.targetYaw, mob.yaw),
      smoothFactor(TURN_LERP, dt));
    mob.group.rotation.y = safe(mob.yaw, 0);

    this.animate(mob, dt, moving);

    // Update the floating health bar (billboards automatically — sprites).
    this.updateHealthBar(mob);

    if (this.camera) {
      // Sprites auto-face the camera in Three.js, but nudge orientation cleanly.
      mob.nametag.material.rotation = 0;
    }

    return dmg;
  }

  // Reflect currentHealth/maxHealth into the floating bar; manage visibility.
  updateHealthBar(mob) {
    const bar = mob.healthBar;
    if (!bar) return;
    const frac = clamp(safe(mob.health / mob.maxHealth, 1), 0, 1);
    if (!mob.healthBarVisible) {
      // Friendly/neutral: hidden at full health, appears once damaged.
      bar.visible = frac < 0.999;
    } else {
      bar.visible = true;
    }
    if (bar.visible) bar.userData.set(frac);
  }

  // Gravity + per-axis movement. `moving` toggles whether horizontal vel applies.
  applyPhysics(mob, dt, _unused, moving) {
    // Ease the actual horizontal velocity toward the target (accel/decel) rather
    // than snapping. When idle, the target is zero so the mob coasts to a stop.
    if (!moving) { mob.targetVel.x = 0; mob.targetVel.z = 0; }
    const a = smoothFactor(ACCEL, dt);
    mob.vel.x += (mob.targetVel.x - mob.vel.x) * a;
    mob.vel.z += (mob.targetVel.z - mob.vel.z) * a;
    if (!moving) {
      if (Math.abs(mob.vel.x) < 0.01) mob.vel.x = 0;
      if (Math.abs(mob.vel.z) < 0.01) mob.vel.z = 0;
    }
    mob.vel.y -= GRAVITY * dt;

    // Horizontal move first; if blocked and grounded, attempt a small hop.
    const blockedX = this.moveAxis(mob, "x", mob.vel.x * dt);
    const blockedZ = this.moveAxis(mob, "z", mob.vel.z * dt);
    if ((blockedX || blockedZ) && mob.onGround && moving) {
      mob.vel.y = 7.5; // hop over a one-block ledge
    }

    mob.onGround = false;
    this.moveAxis(mob, "y", mob.vel.y * dt);
  }

  // Lazy wander: pick a new heading occasionally, drift toward it.
  wander(mob, dt) {
    mob.wanderTimer -= dt;
    if (mob.wanderTimer <= 0) {
      mob.wanderTimer = rand(2, 5);
      // 40% chance to just stand still
      if (Math.random() < 0.4) {
        mob.wanderDir.set(0, 0, 0);
      } else {
        const a = rand(0, Math.PI * 2);
        mob.wanderDir.set(Math.cos(a), 0, Math.sin(a));
        mob.targetYaw = Math.atan2(mob.wanderDir.x, mob.wanderDir.z);
      }
    }
    if (mob.wanderDir.lengthSq() < 0.01) { mob.targetVel.set(0, 0, 0); return false; }
    const s = mob.def.moveSpeed * 0.5;
    mob.targetVel.x = mob.wanderDir.x * s;
    mob.targetVel.z = mob.wanderDir.z * s;
    return true;
  }

  contactDamage(def) {
    // Base contact damage varies by type.
    if (def.boss) return BOSS_CONTACT_DAMAGE;       // big heavy hits
    if (def.key === "deepState" || def === MOB_TYPES.deepState) return 4;
    if (def === MOB_TYPES.sleepyJoe) return 3;
    if (def === MOB_TYPES.swampGator) return 5; // provoked gator bites hard
    return 3;
  }

  // Creeper explosion: flash, damage player if in range, return burst damage.
  detonate(mob, playerPos) {
    // Visual flash: swap body to bright then it gets removed this frame.
    if (mob.group.userData.body) {
      mob.group.userData.body.material.color.set(0xffffff);
    }
    _tmpV.set(playerPos.x - mob.pos.x, playerPos.y - mob.pos.y, playerPos.z - mob.pos.z);
    const d = _tmpV.length();
    if (d < CREEPER_BLAST_RANGE) {
      // Linear falloff with distance.
      return Math.round(CREEPER_BLAST_DAMAGE * (1 - d / CREEPER_BLAST_RANGE));
    }
    return 0;
  }

  pulseCreeper(mob) {
    // Throb the body bigger/whiter as the fuse burns.
    const t = 1 - clamp(mob.fuse / CREEPER_FUSE_TIME, 0, 1);
    const s = 1 + 0.3 * Math.abs(Math.sin(t * 18));
    if (mob.group.userData.body) {
      mob.group.userData.body.scale.set(s, 1, s);
      const c = mob.group.userData.body.material.color;
      c.setRGB(0.3 + t, 0.6, 0.3); // shifts toward red/white
    }
  }

  // ---- procedural walk/flap animation (eased, no jerky steps) ----
  animate(mob, dt, moving) {
    // Ease the animation amplitude toward 1 (moving) or 0 (idle) so limbs ramp
    // their swing up and down smoothly instead of snapping speed/amplitude.
    const targetAmt = moving ? 1 : 0;
    mob.animAmt += (targetAmt - mob.animAmt) * smoothFactor(ANIM_LERP, dt);
    // Phase speed blends with amplitude: faster stride when actually moving.
    mob.animPhase += dt * (2 + mob.animAmt * 7);

    const swing = Math.sin(mob.animPhase) * (0.05 + mob.animAmt * 0.55);
    const ud = mob.group.userData;
    if (ud.legs) {
      for (const leg of ud.legs) leg.rotation.x = swing;
      if (ud.legs2) for (const leg of ud.legs2) leg.rotation.x = -swing;
      else if (ud.legs.length === 2) ud.legs[1].rotation.x = -swing;
    }
    if (ud.arms) {
      ud.arms[0].rotation.x = -swing;
      ud.arms[1].rotation.x = swing;
    }
    if (ud.wings) {
      // Eagle flaps; flap depth eases with the amplitude for a gliding feel.
      const flap = Math.sin(mob.animPhase * 2) * (0.2 + mob.animAmt * 0.5);
      ud.wings[0].rotation.z = flap;
      ud.wings[1].rotation.z = -flap;
    }
  }

  // ---- player melee attack ----
  // Raycast against mob AABBs; damage + knockback the nearest hit.
  attack(origin, dir) {
    if (!origin || !dir) return null;
    _tmpV.copy(dir);
    if (_tmpV.lengthSq() < 1e-6) return null;
    _tmpV.normalize();

    let best = null;
    let bestT = ATTACK_RANGE;

    for (const mob of this.mobs) {
      if (mob.dead) continue;
      // Build the mob's world AABB.
      const h = mob.half;
      _tmpBox.min.set(mob.pos.x - h, mob.pos.y, mob.pos.z - h);
      _tmpBox.max.set(mob.pos.x + h, mob.pos.y + mob.heightBlocks, mob.pos.z + h);
      const t = this.rayBox(origin, _tmpV, _tmpBox);
      if (t !== null && t >= 0 && t < bestT) {
        bestT = t;
        best = mob;
      }
    }

    if (!best) return null;

    best.health -= 7; // a few hits kills most mobs
    // Provoke neutral mobs so they fight back.
    if (best.faction === NEUTRAL) best.provoked = true;

    // Knockback along the attack direction (horizontal + slight lift). The boss
    // is heavy, so it barely budges.
    const kb = best.isBoss ? KNOCKBACK * 0.15 : KNOCKBACK;
    best.vel.x += _tmpV.x * kb;
    best.vel.z += _tmpV.z * kb;
    best.vel.y = Math.max(best.vel.y, best.isBoss ? 1.5 : 4);

    const killed = best.health <= 0;
    if (killed) {
      // Themed loot drop, then (for the boss) a flash hint, then removal.
      this._emitDrop(best);
      if (best.isBoss) this.bossFlash = 0.6;
      const idx = this.mobs.indexOf(best);
      if (idx !== -1) this.remove(idx);
    }
    return { name: best.displayName, killed };
  }

  // Slab-method ray/AABB intersection. Returns entry distance t, or null.
  rayBox(origin, dir, box) {
    let tmin = 0, tmax = Infinity;
    for (const axis of ["x", "y", "z"]) {
      const o = origin[axis], d = dir[axis];
      const lo = box.min[axis], hi = box.max[axis];
      if (Math.abs(d) < 1e-8) {
        if (o < lo || o > hi) return null; // parallel & outside the slab
      } else {
        let t1 = (lo - o) / d;
        let t2 = (hi - o) / d;
        if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
        if (t1 > tmin) tmin = t1;
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) return null;
      }
    }
    return tmin;
  }

  // Remove a mob by index: pull from scene + dispose geometry/material/textures.
  remove(i) {
    const mob = this.mobs[i];
    if (!mob) return;
    this.scene.remove(mob.group);
    mob.group.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        if (obj.material.map) obj.material.map.dispose();
        obj.material.dispose();
      }
    });
    this.mobs.splice(i, 1);
  }
}
