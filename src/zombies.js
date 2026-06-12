// Co-op Zombies mode — "Nacht der Establishment".
//
// Host-authoritative: the host runs the full simulation (round logic, zombie AI,
// barricade breaking, damage, points) and broadcasts snapshots. Clients render
// proxy zombies from snapshots and forward inputs (shots, repairs, buys) to the host.
import * as THREE from "three";
import { AIR } from "./world.js";

const PLANKS = 7;
const ZOMBIE_TYPES = {
  establishment: { name: "Establishment Zombie", skin: 0x6f8f5a, suit: 0x222a3a, tie: 0xb22234, speed: 1.5 },
  lobbyist:      { name: "Lobbyist Ghoul",       skin: 0x7a9a63, suit: 0x3a3320, tie: 0x888822, speed: 1.7 },
  swamp:         { name: "Swamp Creature",       skin: 0x4f7a4a, suit: 0x2a3a2a, tie: 0x335533, speed: 1.3 },
  crawler:       { name: "Deep State Crawler",   skin: 0x5a6f5a, suit: 0x111111, tie: 0x444444, speed: 1.1, low: true },
};

let _id = 1;

function buildZombieMesh(type) {
  const t = ZOMBIE_TYPES[type] || ZOMBIE_TYPES.establishment;
  const g = new THREE.Group();
  const mat = (c) => new THREE.MeshLambertMaterial({ color: c });
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), mat(t.skin));
  head.position.y = 1.55;
  const eyeL = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.08, 0.04), mat(0xffdd33));
  eyeL.position.set(-0.12, 1.6, 0.26);
  const eyeR = eyeL.clone(); eyeR.position.x = 0.12;
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.9, 0.3), mat(t.suit));
  body.position.y = 0.95;
  const tie = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.5, 0.04), mat(t.tie));
  tie.position.set(0, 1.0, 0.17);
  const armL = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.7, 0.16), mat(t.suit));
  armL.position.set(-0.36, 1.15, 0.25); armL.rotation.x = -1.4; // arms outstretched
  const armR = armL.clone(); armR.position.x = 0.36;
  const legL = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.8, 0.18), mat(0x222222));
  legL.position.set(-0.14, 0.4, 0); legL.geometry.translate(0, 0.4, 0); legL.position.y = 0.0;
  const legR = legL.clone(); legR.position.x = 0.14;
  g.add(head, eyeL, eyeR, body, tie, armL, armR, legL, legR);
  g.userData.legL = legL; g.userData.legR = legR; g.userData.armL = armL; g.userData.armR = armR;
  if (t.low) g.scale.set(1, 0.6, 1);
  g.scale.multiplyScalar(0.95);
  return g;
}

class Zombie {
  constructor(type, spawn, hp, speed) {
    this.id = _id++;
    this.type = type;
    this.pos = new THREE.Vector3(spawn.x + 0.5, spawn.y, spawn.z + 0.5);
    this.vel = new THREE.Vector3();
    this.hp = hp; this.maxHp = hp;
    this.speed = speed;
    this.inside = false;
    this.breakTimer = 0;
    this.attackCd = 0;
    this.targetId = null;
    this.mesh = buildZombieMesh(type);
    this.anim = 0;
  }
}

export class Zombies {
  constructor(world, scene, meta, { isHost }) {
    this.world = world; this.scene = scene; this.meta = meta; this.isHost = isHost;
    this.zombies = new Map();        // id -> Zombie (host) ; id -> proxy {mesh,target} (client)
    this.boardSet = new Set();       // "x,y,z" of barricade boards
    this.brokenBoards = [];          // boards currently removed (for repair)
    for (const w of meta.windows) for (const b of w.boards) this.boardSet.add(`${b.x},${b.y},${b.z}`);

    this.round = 0;
    this.state = "idle";             // idle | spawning | active | intermission | over
    this.toSpawn = 0;
    this.spawnTimer = 0;
    this.interTimer = 0;
    this.tmp = new THREE.Vector3();

    // Power-ups + global modifiers (WAW parity)
    this.powerups = [];              // host: floating drops
    this.instaKillT = 0;
    this.doublePointsT = 0;
    this.kills = 0;

    // Hooks (wired by main.js)
    this.onWorldEdit = () => {};
    this.onRoundChange = () => {};
    this.onPlayerDamage = () => {};
    this.onPointsAward = () => {};
    this.onSound = () => {};
    this.onPowerup = () => {};       // (type, collectorId)
    this.onMaxAmmo = () => {};       // (collectorId)
  }

  // Apply double-points and award.
  award(id, n) { this.onPointsAward(id, this.doublePointsT > 0 ? n * 2 : n); }

  // ---------------- HOST ----------------
  start() {
    if (!this.isHost) return;
    this.round = 0;
    this.beginRound();
  }
  beginRound() {
    this.round++;
    this.state = "spawning";
    const playerFactor = 1; // scales loosely with players; kept modest
    this.toSpawn = Math.floor((6 + this.round * 3) * playerFactor);
    this.spawnTimer = 0;
    this.onRoundChange(this.round);
    this.onSound("round_start");
  }
  zombieHp() { return Math.floor(40 + this.round * 18 + Math.max(0, this.round - 9) * 30); }
  zombieSpeed(type) {
    const base = (ZOMBIE_TYPES[type] || ZOMBIE_TYPES.establishment).speed;
    return base * (1 + Math.min(0.6, this.round * 0.04));
  }
  maxAlive() { return Math.min(24, 6 + this.round * 2); }

  spawnOne() {
    const spawns = this.meta.spawns;
    const s = spawns[(Math.random() * spawns.length) | 0];
    const types = this.round > 5 && Math.random() < 0.25 ? "crawler"
      : ["establishment", "lobbyist", "swamp"][(Math.random() * 3) | 0];
    const z = new Zombie(types, s, this.zombieHp(), this.zombieSpeed(types));
    this.zombies.set(z.id, z);
    this.scene.add(z.mesh);
    this.onSound("zombie_growl");
  }

  hostUpdate(dt, players) {
    if (this.state === "over") return;
    if (this.instaKillT > 0) this.instaKillT -= dt;
    if (this.doublePointsT > 0) this.doublePointsT -= dt;
    // Round flow
    if (this.state === "spawning") {
      this.spawnTimer -= dt;
      if (this.toSpawn > 0 && this.spawnTimer <= 0 && this.zombies.size < this.maxAlive()) {
        this.spawnOne(); this.toSpawn--;
        this.spawnTimer = Math.max(0.35, 1.6 - this.round * 0.05);
      }
      if (this.toSpawn <= 0) this.state = "active";
    } else if (this.state === "active") {
      if (this.zombies.size === 0) {
        this.state = "intermission"; this.interTimer = 7; this.onSound("round_end");
      }
    } else if (this.state === "intermission") {
      this.interTimer -= dt;
      if (this.interTimer <= 0) this.beginRound();
    }

    // Build a list of alive players
    const alive = [];
    for (const [id, p] of players) if (p.alive) alive.push({ id, pos: p.pos });

    for (const z of this.zombies.values()) {
      this.stepZombie(z, dt, alive);
      // mesh sync (host renders too)
      z.mesh.position.copy(z.pos);
      this.animateMesh(z, dt);
    }
    this.updatePowerups(dt, alive);
  }

  // ---- Power-ups ----
  maybeDropPowerup(pos) {
    if (this.powerups.length >= 2) return;
    if (Math.random() > 0.04 && !(this.kills % 90 === 0)) return; // ~4% + a pity drop
    const types = ["maxammo", "instakill", "doublepoints", "nuke", "carpenter"];
    const weights = [30, 20, 22, 10, 18];
    let r = Math.random() * weights.reduce((a, b) => a + b, 0);
    let type = types[0];
    for (let i = 0; i < types.length; i++) { r -= weights[i]; if (r <= 0) { type = types[i]; break; } }
    const colors = { maxammo: 0xff4444, instakill: 0xff8800, doublepoints: 0x44aaff, nuke: 0x222222, carpenter: 0x8a5a2a };
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5),
      new THREE.MeshLambertMaterial({ color: colors[type], emissive: colors[type], emissiveIntensity: 0.8 }));
    mesh.position.copy(pos); mesh.position.y += 0.6;
    this.scene.add(mesh);
    this.powerups.push({ type, pos: pos.clone(), mesh, t: 0, life: 18 });
  }
  updatePowerups(dt, alive) {
    for (let i = this.powerups.length - 1; i >= 0; i--) {
      const pu = this.powerups[i];
      pu.t += dt;
      pu.mesh.rotation.y += dt * 2;
      pu.mesh.position.y = pu.pos.y + 0.6 + Math.sin(pu.t * 3) * 0.12;
      pu.mesh.visible = pu.t < pu.life - 3 || Math.floor(pu.t * 6) % 2 === 0; // blink before expiry
      let collector = null;
      for (const a of alive) if (a.pos.distanceToSquared(pu.pos) < 3.2) { collector = a.id; break; }
      if (collector || pu.t > pu.life) {
        if (collector) this.applyPowerup(pu.type, collector);
        this.scene.remove(pu.mesh); pu.mesh.geometry.dispose();
        this.powerups.splice(i, 1);
      }
    }
  }
  applyPowerup(type, byId) {
    this.onPowerup(type, byId);
    this.onSound("powerup");
    if (type === "instakill") this.instaKillT = 30;
    else if (type === "doublepoints") this.doublePointsT = 30;
    else if (type === "maxammo") this.onMaxAmmo(byId);
    else if (type === "nuke") {
      this.award(byId, 400);
      for (const z of [...this.zombies.values()]) this.killZombie(z);
    } else if (type === "carpenter") {
      this.award(byId, 200);
      for (const b of [...this.brokenBoards]) { this.world.setBlock(b.x, b.y, b.z, PLANKS); this.onWorldEdit(b.x, b.y, b.z, PLANKS); }
      this.brokenBoards.length = 0;
    }
  }

  stepZombie(z, dt, alive) {
    if (z.attackCd > 0) z.attackCd -= dt;
    // pick nearest player
    let target = null, best = Infinity;
    for (const a of alive) {
      const d = a.pos.distanceToSquared(z.pos);
      if (d < best) { best = d; target = a; }
    }
    if (!target) return;
    z.targetId = target.id;

    const dir = this.tmp.copy(target.pos).sub(z.pos); dir.y = 0;
    const dist = dir.length();
    z.mesh.rotation.y = Math.atan2(dir.x, dir.z);
    if (dist > 0.01) dir.multiplyScalar(1 / dist);

    // attack if in range
    if (dist < 1.3 && z.attackCd <= 0) {
      this.onPlayerDamage(target.id, 12 + this.round);
      z.attackCd = 0.9;
    }

    // Horizontal move with simple collision + board breaking
    const step = z.speed * dt;
    this.moveZombieAxis(z, "x", dir.x * step);
    this.moveZombieAxis(z, "z", dir.z * step);

    // gravity
    z.vel.y -= 24 * dt;
    let ny = z.pos.y + z.vel.y * dt;
    if (this.solidAt(z.pos.x, ny, z.pos.z) || this.solidAt(z.pos.x, ny + 1.4, z.pos.z)) {
      if (z.vel.y < 0) { ny = Math.ceil(ny); z.vel.y = 0; }
      else z.vel.y = 0;
    }
    z.pos.y = ny;
    if (z.pos.y < -20) z.pos.y = this.meta.bounds.upperY + 4;
  }

  moveZombieAxis(z, axis, amt) {
    if (amt === 0) return;
    const next = z.pos.clone(); next[axis] += amt;
    if (!this.zombieBlocked(next)) { z.pos[axis] = next[axis]; z.breakTimer = 0; return; }
    // blocked — is it a barricade board we can tear?
    const board = this.boardInFront(z, axis, Math.sign(amt));
    if (board) {
      z.breakTimer += 0.016 + 0.016; // approx; tuned below by dt-less accumulation
      z.breakTimer += 0.02;
      if (z.breakTimer > 0.9) {
        z.breakTimer = 0;
        this.removeBoard(board);
        this.onSound("zombie_growl");
      }
    } else {
      // try a small hop over a 1-block lip
      const up = z.pos.clone(); up[axis] += amt; up.y += 1;
      if (!this.zombieBlocked(up)) { z.pos.y += 1; }
    }
  }

  zombieBlocked(p) {
    return this.solidAt(p.x, p.y + 0.1, p.z) || this.solidAt(p.x, p.y + 1.0, p.z);
  }
  solidAt(x, y, z) { return this.world.isSolid(Math.floor(x), Math.floor(y), Math.floor(z)); }

  boardInFront(z, axis, sign) {
    const c = { x: Math.floor(z.pos.x), y: Math.floor(z.pos.y), z: Math.floor(z.pos.z) };
    c[axis] += sign;
    for (let dy = 0; dy <= 1; dy++) {
      const key = `${c.x},${c.y + dy},${c.z}`;
      if (this.boardSet.has(key) && this.world.get(c.x, c.y + dy, c.z) === PLANKS) return { x: c.x, y: c.y + dy, z: c.z };
    }
    return null;
  }
  removeBoard(b) {
    this.world.setBlock(b.x, b.y, b.z, AIR);
    this.onWorldEdit(b.x, b.y, b.z, AIR);
    this.brokenBoards.push(b);
  }

  // Player repairs nearest broken board within reach -> points
  repair(byId, playerPos) {
    if (!this.isHost) return 0;
    let idx = -1, best = 16;
    for (let i = 0; i < this.brokenBoards.length; i++) {
      const b = this.brokenBoards[i];
      const d = (b.x + 0.5 - playerPos.x) ** 2 + (b.y - playerPos.y) ** 2 + (b.z + 0.5 - playerPos.z) ** 2;
      if (d < best) { best = d; idx = i; }
    }
    if (idx < 0) return 0;
    const b = this.brokenBoards.splice(idx, 1)[0];
    this.world.setBlock(b.x, b.y, b.z, PLANKS);
    this.onWorldEdit(b.x, b.y, b.z, PLANKS);
    this.award(byId, 10);
    this.onSound("place");
    return 10;
  }

  // Host resolves a shot. Returns nothing; awards points via callback.
  hitscan(byId, origin, dir, opt) {
    if (!this.isHost) return;
    const { damage = 50, range = 60, headshotMult = 2 } = opt;
    let hitZ = null, bestT = range;
    for (const z of this.zombies.values()) {
      const t = this.rayHitsZombie(origin, dir, z, range);
      if (t != null && t < bestT) { bestT = t; hitZ = z; }
    }
    if (!hitZ) return;
    // headshot if the hit point is near head height
    const hy = origin.y + dir.y * bestT;
    const head = hy > hitZ.pos.y + 1.3;
    const dmg = this.instaKillT > 0 ? hitZ.hp : damage * (head ? headshotMult : 1);
    hitZ.hp -= dmg;
    this.award(byId, 10);
    this.onSound("mobHurt");
    if (hitZ.hp <= 0) {
      this.award(byId, head ? 90 : 50);
      this.kills++;
      const where = hitZ.pos.clone();
      this.killZombie(hitZ);
      this.maybeDropPowerup(where);
    }
  }
  rayHitsZombie(o, d, z, range) {
    // ray vs the zombie's vertical capsule-ish AABB
    const min = { x: z.pos.x - 0.4, y: z.pos.y, z: z.pos.z - 0.4 };
    const max = { x: z.pos.x + 0.4, y: z.pos.y + 1.9, z: z.pos.z + 0.4 };
    let tmin = 0, tmax = range;
    for (const ax of ["x", "y", "z"]) {
      const inv = 1 / (d[ax] || 1e-9);
      let t1 = (min[ax] - o[ax]) * inv, t2 = (max[ax] - o[ax]) * inv;
      if (t1 > t2) { const s = t1; t1 = t2; t2 = s; }
      tmin = Math.max(tmin, t1); tmax = Math.min(tmax, t2);
      if (tmin > tmax) return null;
    }
    return tmin;
  }
  killZombie(z) {
    this.scene.remove(z.mesh);
    z.mesh.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    this.zombies.delete(z.id);
  }

  animateMesh(z, dt) {
    z.anim += dt * (4 + z.speed);
    const s = Math.sin(z.anim) * 0.5;
    if (z.mesh.userData.legL) {
      z.mesh.userData.legL.rotation.x = s;
      z.mesh.userData.legR.rotation.x = -s;
      z.mesh.userData.armL.rotation.x = -1.4 + Math.sin(z.anim * 1.3) * 0.15;
      z.mesh.userData.armR.rotation.x = -1.4 - Math.sin(z.anim * 1.3) * 0.15;
    }
  }

  // Serialize alive zombies for clients.
  snapshot() {
    const zb = [];
    for (const z of this.zombies.values())
      zb.push([z.id, ttoi(z.type), Math.round(z.pos.x * 32), Math.round(z.pos.y * 32), Math.round(z.pos.z * 32),
        Math.round(z.mesh.rotation.y * 100), Math.round((z.hp / z.maxHp) * 100)]);
    const pu = this.powerups.map((p) => [ptoi(p.type), Math.round(p.pos.x * 32), Math.round((p.pos.y + 0.6) * 32), Math.round(p.pos.z * 32)]);
    return {
      r: this.round, st: this.state, it: Math.max(0, Math.round(this.interTimer)), zb, pu,
      ik: this.instaKillT > 0 ? 1 : 0, dp: this.doublePointsT > 0 ? 1 : 0,
    };
  }

  // ---------------- CLIENT ----------------
  applySnapshot(snap) {
    if (this.isHost) return;
    if (snap.r !== this.round) {
      const prev = this.round; this.round = snap.r;
      this.onRoundChange(this.round);
      this.onSound(snap.r > prev && prev > 0 ? "round_start" : "round_start");
    }
    if (snap.st !== this.state) {
      if (snap.st === "intermission" && this.state === "active") this.onSound("round_end");
      this.state = snap.st;
    }
    this.interTimer = snap.it;
    this.instaKillT = snap.ik ? 1 : 0;
    this.doublePointsT = snap.dp ? 1 : 0;
    // power-up proxies (rebuild each snapshot — counts are tiny)
    if (!this._clientPU) this._clientPU = [];
    for (const m of this._clientPU) this.scene.remove(m);
    this._clientPU.length = 0;
    const puColors = [0xff4444, 0xff8800, 0x44aaff, 0x222222, 0x8a5a2a];
    for (const p of (snap.pu || [])) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5),
        new THREE.MeshLambertMaterial({ color: puColors[p[0]] || 0xffffff, emissive: puColors[p[0]] || 0x444444, emissiveIntensity: 0.8 }));
      m.position.set(p[1] / 32, p[2] / 32, p[3] / 32);
      this.scene.add(m); this._clientPU.push(m);
    }
    const seen = new Set();
    for (const e of snap.zb) {
      const [id, ti, x, y, z, ry, hpPct] = e;
      seen.add(id);
      let proxy = this.zombies.get(id);
      if (!proxy) {
        proxy = { mesh: buildZombieMesh(itot(ti)), target: new THREE.Vector3(), ry: 0, anim: 0 };
        this.scene.add(proxy.mesh);
        this.zombies.set(id, proxy);
      }
      proxy.target.set(x / 32, y / 32, z / 32);
      proxy.ry = ry / 100;
    }
    for (const [id, proxy] of this.zombies) {
      if (!seen.has(id)) { this.scene.remove(proxy.mesh); this.zombies.delete(id); }
    }
  }
  clientUpdate(dt) {
    if (this.isHost) return;
    const k = Math.min(1, dt * 12);
    for (const proxy of this.zombies.values()) {
      proxy.mesh.position.lerp(proxy.target, k);
      proxy.mesh.rotation.y = proxy.ry;
      proxy.anim = (proxy.anim || 0) + dt * 6;
      const s = Math.sin(proxy.anim) * 0.5;
      if (proxy.mesh.userData.legL) { proxy.mesh.userData.legL.rotation.x = s; proxy.mesh.userData.legR.rotation.x = -s; }
    }
  }

  get aliveCount() { return this.zombies.size; }
  get instaKill() { return this.instaKillT > 0; }
  get doublePoints() { return this.doublePointsT > 0; }
  dispose() { for (const z of this.zombies.values()) this.scene.remove(z.mesh); this.zombies.clear(); }
}

function ttoi(t) { return ["establishment", "lobbyist", "swamp", "crawler"].indexOf(t); }
function itot(i) { return ["establishment", "lobbyist", "swamp", "crawler"][i] || "establishment"; }
function ptoi(t) { return ["maxammo", "instakill", "doublepoints", "nuke", "carpenter"].indexOf(t); }
