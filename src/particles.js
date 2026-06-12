// Block-break & effect particles: small cube bursts with gravity, drag, fade-out.
// Uses one shared InstancedMesh so hundreds of particles cost a single draw call.
import * as THREE from "three";

const MAX_PARTICLES = 400;     // hard cap on live particles (framerate guard)
const GRAVITY = 22;            // blocks/sec^2 pulling particles down
const AIR_DRAG = 0.86;         // per-second velocity damping (a little air resistance)
const LIFETIME = 0.8;          // seconds before a particle is culled
const BASE_SIZE = 0.12;        // edge length of a freshly spawned particle cube

// Scratch objects reused every frame so update() allocates nothing.
const _mat = new THREE.Matrix4();
const _quat = new THREE.Quaternion();
const _pos = new THREE.Vector3();
const _scl = new THREE.Vector3();
const _color = new THREE.Color();

export class Particles {
  constructor(scene) {
    this.scene = scene;

    // A unit cube; per-instance matrices handle position + scale.
    const geo = new THREE.BoxGeometry(1, 1, 1);
    // Vertex colors via instanceColor; flat shading keeps the chunky voxel look.
    const mat = new THREE.MeshLambertMaterial({
      transparent: true,
      opacity: 1,
      vertexColors: false,
    });

    this.mesh = new THREE.InstancedMesh(geo, mat, MAX_PARTICLES);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false; // particles are scattered; skip per-instance culling cost
    this.mesh.count = 0;             // grows as particles spawn
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;

    // Per-instance color buffer (so each burst can be its own block color).
    const colors = new Float32Array(MAX_PARTICLES * 3);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(colors, 3);

    scene.add(this.mesh);

    // Parallel arrays describing each live particle (index < this.count is alive).
    this.count = 0;
    this.pos = new Float32Array(MAX_PARTICLES * 3);
    this.vel = new Float32Array(MAX_PARTICLES * 3);
    this.life = new Float32Array(MAX_PARTICLES);   // remaining seconds
    this.maxLife = new Float32Array(MAX_PARTICLES); // for fade ratio
    this.size = new Float32Array(MAX_PARTICLES);
  }

  // Spawn a burst of `count` cube particles at world `pos` with `color` (THREE.Color or hex).
  // Used for block breaking and mob death puffs.
  burst(pos, color, count = 14) {
    _color.set(color !== undefined && color !== null ? color : 0xffffff);
    for (let n = 0; n < count; n++) {
      const i = this.count;
      if (i >= MAX_PARTICLES) break; // respect the cap; drop extras silently
      this.count++;

      const p = i * 3;
      this.pos[p] = pos.x;
      this.pos[p + 1] = pos.y;
      this.pos[p + 2] = pos.z;

      // Random outward velocity: spread in all directions, biased a touch upward.
      const speed = 2 + Math.random() * 3;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      this.vel[p] = Math.sin(phi) * Math.cos(theta) * speed;
      this.vel[p + 1] = Math.abs(Math.cos(phi)) * speed + 1.5; // pop up
      this.vel[p + 2] = Math.sin(phi) * Math.sin(theta) * speed;

      const life = LIFETIME * (0.7 + Math.random() * 0.6);
      this.life[i] = life;
      this.maxLife[i] = life;
      this.size[i] = BASE_SIZE * (0.6 + Math.random() * 0.8);

      // Slight per-particle color jitter so the burst reads as many shards.
      const j = 0.85 + Math.random() * 0.3;
      this.mesh.instanceColor.setXYZ(
        i,
        Math.min(1, _color.r * j),
        Math.min(1, _color.g * j),
        Math.min(1, _color.b * j)
      );
    }
    this.mesh.instanceColor.needsUpdate = true;
  }

  // Bigger, faster, fierier burst for the "Fake News Creeper" explosion.
  explode(pos, count = 40) {
    // Orange/red explosion palette, several quick bursts of varying color.
    const palette = [0xff5a1f, 0xffb347, 0xffe08a, 0x9a9a9a];
    const each = Math.max(1, Math.floor(count / palette.length));
    for (const c of palette) {
      // Reuse burst but with a wider, faster spread by nudging velocities after.
      const start = this.count;
      this.burst(pos, c, each);
      for (let i = start; i < this.count; i++) {
        const p = i * 3;
        this.vel[p] *= 1.8;
        this.vel[p + 1] = this.vel[p + 1] * 1.4 + 1;
        this.vel[p + 2] *= 1.8;
        this.size[i] *= 1.4;
      }
    }
  }

  // Integrate velocities, apply gravity & drag, fade/shrink, cull expired particles.
  // Must never throw (called every frame).
  update(dt) {
    try {
      if (!(dt > 0)) dt = 0.016;
      const drag = Math.pow(AIR_DRAG, dt);

      let i = 0;
      while (i < this.count) {
        this.life[i] -= dt;
        if (this.life[i] <= 0) {
          // Swap-remove: move the last live particle into slot i, shrink count.
          const last = this.count - 1;
          if (i !== last) this._copyParticle(last, i);
          this.count--;
          continue; // re-process slot i (now holds the swapped particle)
        }

        const p = i * 3;
        // Gravity + drag.
        this.vel[p] *= drag;
        this.vel[p + 1] = this.vel[p + 1] * drag - GRAVITY * dt;
        this.vel[p + 2] *= drag;
        // Integrate position.
        this.pos[p] += this.vel[p] * dt;
        this.pos[p + 1] += this.vel[p + 1] * dt;
        this.pos[p + 2] += this.vel[p + 2] * dt;

        // Fade by shrinking scale over the back half of the particle's life.
        const ratio = this.life[i] / this.maxLife[i]; // 1 -> 0
        const shrink = ratio > 0.5 ? 1 : ratio * 2;    // hold full size, then shrink out
        const s = Math.max(0.0001, this.size[i] * shrink);

        _pos.set(this.pos[p], this.pos[p + 1], this.pos[p + 2]);
        _scl.set(s, s, s);
        _mat.compose(_pos, _quat, _scl);
        this.mesh.setMatrixAt(i, _mat);

        i++;
      }

      this.mesh.count = this.count;
      this.mesh.instanceMatrix.needsUpdate = true;
    } catch (e) {
      // Never let particle math break the render loop.
      // (Reset to a safe empty state if something went sideways.)
      this.count = 0;
      if (this.mesh) this.mesh.count = 0;
    }
  }

  // Copy all per-particle data from index `from` to index `to` (used by swap-remove).
  _copyParticle(from, to) {
    const f = from * 3, t = to * 3;
    this.pos[t] = this.pos[f]; this.pos[t + 1] = this.pos[f + 1]; this.pos[t + 2] = this.pos[f + 2];
    this.vel[t] = this.vel[f]; this.vel[t + 1] = this.vel[f + 1]; this.vel[t + 2] = this.vel[f + 2];
    this.life[to] = this.life[from];
    this.maxLife[to] = this.maxLife[from];
    this.size[to] = this.size[from];
    this.mesh.instanceColor.setXYZ(
      to,
      this.mesh.instanceColor.getX(from),
      this.mesh.instanceColor.getY(from),
      this.mesh.instanceColor.getZ(from)
    );
    this.mesh.instanceColor.needsUpdate = true;
  }

  // Remove from scene and free GPU resources.
  dispose() {
    if (!this.mesh) return;
    this.scene.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh = null;
    this.count = 0;
  }
}
