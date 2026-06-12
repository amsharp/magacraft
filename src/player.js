// First-person controller: pointer-lock look, WASD movement, gravity, AABB collision.
import * as THREE from "three";

const SPEED = 5.6;       // blocks/sec walking
const SPRINT = 9.0;
const JUMP = 8.2;
const GRAVITY = 26;
const FLY_SPEED = 12;

// Player AABB (half-width, height). Eye is near the top.
const HALF = 0.3;
const HEIGHT = 1.8;
const EYE = 1.62;

export class Player {
  constructor(world, camera, spawn) {
    this.world = world;
    this.camera = camera;
    this.pos = spawn.clone();      // feet position
    this.vel = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0;
    this.onGround = false;
    this.flying = false;
    this.keys = new Set();
    this.sensitivity = 0.0022;
  }

  onMouseMove(dx, dy) {
    this.yaw -= dx * this.sensitivity;
    this.pitch -= dy * this.sensitivity;
    const lim = Math.PI / 2 - 0.01;
    this.pitch = Math.max(-lim, Math.min(lim, this.pitch));
  }

  setKey(code, down) {
    if (down) this.keys.add(code);
    else this.keys.delete(code);
  }

  toggleFly() {
    this.flying = !this.flying;
    this.vel.set(0, 0, 0);
  }

  // World-collision check for the player AABB at a candidate position.
  collides(p) {
    const minX = Math.floor(p.x - HALF), maxX = Math.floor(p.x + HALF);
    const minY = Math.floor(p.y), maxY = Math.floor(p.y + HEIGHT);
    const minZ = Math.floor(p.z - HALF), maxZ = Math.floor(p.z + HALF);
    for (let x = minX; x <= maxX; x++)
      for (let y = minY; y <= maxY; y++)
        for (let z = minZ; z <= maxZ; z++)
          if (this.world.isSolid(x, y, z)) return true;
    return false;
  }

  update(dt) {
    dt = Math.min(dt, 0.05); // clamp big frame gaps
    const forward = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const right = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));

    const wish = new THREE.Vector3();
    if (this.keys.has("KeyW")) wish.add(forward);
    if (this.keys.has("KeyS")) wish.sub(forward);
    if (this.keys.has("KeyD")) wish.add(right);
    if (this.keys.has("KeyA")) wish.sub(right);
    if (wish.lengthSq() > 0) wish.normalize();

    const sprint = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight");

    if (this.flying) {
      const speed = FLY_SPEED * (sprint ? 2 : 1);
      this.vel.x = wish.x * speed;
      this.vel.z = wish.z * speed;
      this.vel.y = 0;
      if (this.keys.has("Space")) this.vel.y = speed;
      if (this.keys.has("ControlLeft")) this.vel.y = -speed;
    } else {
      // Smooth acceleration toward the desired velocity (weaker control mid-air).
      const speed = sprint ? SPRINT : SPEED;
      const tvx = wish.x * speed, tvz = wish.z * speed;
      const accel = this.onGround ? 13 : 3.5;
      const k = 1 - Math.exp(-accel * dt);
      this.vel.x += (tvx - this.vel.x) * k;
      this.vel.z += (tvz - this.vel.z) * k;
      this.vel.y -= GRAVITY * dt;
      if (this.keys.has("Space") && this.onGround) {
        this.vel.y = JUMP;
        this.onGround = false;
      }
    }

    // Per-axis movement with collision resolution.
    this.moveAxis("x", this.vel.x * dt);
    this.moveAxis("z", this.vel.z * dt);
    this.onGround = false;
    this.moveAxis("y", this.vel.y * dt);

    // Keep inside world bounds horizontally.
    this.pos.x = Math.max(0.4, Math.min(this.world.SX - 0.4, this.pos.x));
    this.pos.z = Math.max(0.4, Math.min(this.world.SZ - 0.4, this.pos.z));
    if (this.pos.y < -20) { this.pos.y = this.world.SY; this.vel.y = 0; } // respawn fall

    this.syncCamera();
  }

  moveAxis(axis, amount) {
    if (amount === 0) return;
    const next = this.pos.clone();
    next[axis] += amount;
    if (!this.collides(next)) {
      this.pos.copy(next);
      return;
    }
    // Blocked: zero out velocity on that axis; record ground contact.
    if (axis === "y") {
      if (amount < 0) this.onGround = true;
      this.vel.y = 0;
    } else {
      this.vel[axis] = 0;
    }
  }

  syncCamera() {
    this.camera.position.set(this.pos.x, this.pos.y + EYE, this.pos.z);
    const dir = new THREE.Vector3(
      -Math.sin(this.yaw) * Math.cos(this.pitch),
      Math.sin(this.pitch),
      -Math.cos(this.yaw) * Math.cos(this.pitch)
    );
    this.camera.lookAt(this.camera.position.clone().add(dir));
  }
}
