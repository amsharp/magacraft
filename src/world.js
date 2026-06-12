// Voxel world: finite island, chunked greedy-ish meshing, DDA raycast, terrain gen.
import * as THREE from "three";
import { Noise } from "./noise.js";
import { buildAtlasTexture, TILES, tileUV } from "./textures.js";
import { decorate } from "./worldgen.js";

// ---- Block registry (cheesy MAGACraft palette) ----
export const AIR = 0;
export const BLOCKS = {
  0: { name: "Air", solid: false },
  1: { name: "Patriot Grass", top: TILES.grass_top, side: TILES.grass_side, bottom: TILES.dirt },
  2: { name: "Swamp Dirt", all: TILES.dirt },
  3: { name: "Deep State Stone", all: TILES.stone },
  4: { name: "Liberty Log", top: TILES.wood_top, side: TILES.wood_side, bottom: TILES.wood_top },
  5: { name: "Covfefe Leaves", all: TILES.leaves },
  6: { name: "Bedminster Sand", all: TILES.sand },
  7: { name: "Mar-a-Lago Planks", all: TILES.planks },
  8: { name: "Border Cobble", all: TILES.cobblestone },
  9: { name: "Trump Tower Glass", all: TILES.glass, transparent: true },
  10: { name: "The Wall (Bricks)", all: TILES.bricks },
  11: { name: "Swamp Water", all: TILES.water, transparent: true, solid: false },
  12: { name: "Combover Snow", all: TILES.snow },
  13: { name: "Trump Gold", all: TILES.gold },
  14: { name: "Big Mac Block", all: TILES.burger },
  15: { name: "Covfefe Ore", all: TILES.covfefe_ore },
  16: { name: "Clean Coal Ore", all: TILES.coal_ore },
  17: { name: "Steel Ore", all: TILES.steel_ore },
  18: { name: "Liberty Gem Ore", all: TILES.gem_ore },
  19: { name: "Mar-a-Lago Marble", all: TILES.marble },
  20: { name: "Red Hat Block", all: TILES.red_hat },
  21: { name: "Old Glory Block", all: TILES.flag },
  22: { name: "Truth Social Block", all: TILES.truth_social },
  23: { name: "Golden Throne", all: TILES.throne },
  24: { name: "Fake News Screen", all: TILES.tv },
  25: { name: "Swamp Lava", all: TILES.lava, solid: false, light: true },
  26: { name: "Deep State Bedrock", all: TILES.bedrock, unbreakable: true },
};
export const LAVA = 25;
export const BEDROCK = 26;

function blockTile(id, face) {
  const b = BLOCKS[id];
  if (!b) return 0;
  if (b.all !== undefined) return b.all;
  if (face === "top") return b.top;
  if (face === "bottom") return b.bottom;
  return b.side;
}
export function isSolidBlock(id) {
  const b = BLOCKS[id];
  return b ? b.solid !== false && id !== AIR : false;
}
function isTransparent(id) {
  return id === AIR || (BLOCKS[id] && BLOCKS[id].transparent);
}
// Does neighbor fully hide the face between it and `self`?
function occludes(neighbor, self) {
  if (neighbor === AIR) return false;
  if (!isTransparent(neighbor)) return true;
  return neighbor === self; // glass-vs-glass / water-vs-water culls
}

export const CHUNK = 16;

// Cube face definitions: corners (CCW) + normal + face key.
const FACES = [
  { dir: [0, 1, 0], key: "top", corners: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]] },
  { dir: [0, -1, 0], key: "bottom", corners: [[0, 0, 1], [0, 0, 0], [1, 0, 0], [1, 0, 1]] },
  { dir: [0, 0, 1], key: "side", corners: [[1, 0, 1], [0, 0, 1], [0, 1, 1], [1, 1, 1]] },
  { dir: [0, 0, -1], key: "side", corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] },
  { dir: [1, 0, 0], key: "side", corners: [[1, 0, 0], [1, 0, 1], [1, 1, 1], [1, 1, 0]] },
  { dir: [-1, 0, 0], key: "side", corners: [[0, 0, 1], [0, 0, 0], [0, 1, 0], [0, 1, 1]] },
];

export class World {
  constructor(seed, sizeChunks = 6, height = 64) {
    this.seed = seed >>> 0;
    this.SX = sizeChunks * CHUNK;
    this.SZ = sizeChunks * CHUNK;
    this.SY = height;
    this.sizeChunks = sizeChunks;
    this.waterLevel = 21;
    this.data = new Uint8Array(this.SX * this.SY * this.SZ);

    this.group = new THREE.Group();
    const tex = buildAtlasTexture();
    this.opaqueMat = new THREE.MeshLambertMaterial({ map: tex, side: THREE.FrontSide, vertexColors: true });
    this.transMat = new THREE.MeshLambertMaterial({
      map: tex, transparent: true, side: THREE.DoubleSide, depthWrite: false, vertexColors: true,
    });
    this.chunkMeshes = new Map(); // "cx,cz" -> { opaque, trans }

    this.generate();
  }

  idx(x, y, z) {
    return x + z * this.SX + y * this.SX * this.SZ;
  }
  inBounds(x, y, z) {
    return x >= 0 && x < this.SX && y >= 0 && y < this.SY && z >= 0 && z < this.SZ;
  }
  get(x, y, z) {
    if (!this.inBounds(x, y, z)) return AIR;
    return this.data[this.idx(x, y, z)];
  }
  setRaw(x, y, z, id) {
    if (!this.inBounds(x, y, z)) return;
    this.data[this.idx(x, y, z)] = id;
  }
  isSolid(x, y, z) {
    return isSolidBlock(this.get(x, y, z));
  }

  // ---- Terrain generation ----
  generate() {
    const n = new Noise(this.seed);
    const detail = new Noise(this.seed ^ 0x9e3779b9);
    const base = 18;
    for (let x = 0; x < this.SX; x++) {
      for (let z = 0; z < this.SZ; z++) {
        const e = n.fbm(x / 48, z / 48, 4, 2, 0.5);
        const ridge = detail.fbm(x / 22, z / 22, 3, 2, 0.5) * 0.4;
        let h = Math.floor(base + (e + ridge) * 14);
        h = Math.max(3, Math.min(this.SY - 6, h));
        for (let y = 0; y <= h; y++) {
          let id;
          if (y === h) {
            if (h <= this.waterLevel + 1) id = 6; // sand shoreline
            else if (h > 34) id = 12;             // snowy peaks
            else id = 1;                          // grass
          } else if (y > h - 4) {
            id = h <= this.waterLevel + 1 ? 6 : 2;
          } else {
            id = 3;
          }
          this.setRaw(x, y, z, id);
        }
        // flood swamp water up to the water level
        for (let y = h + 1; y <= this.waterLevel; y++) this.setRaw(x, y, z, 11);
      }
    }
    this.plantTrees(n);
    this.buildBorderWall();
    this.buildTrumpTower();
    // Caves, ores, bedrock floor, Mar-a-Lago, wall gates, statues, rally stage.
    try { decorate(this); } catch (e) { console.warn("worldgen decorate failed", e); }
  }

  surfaceHeight(x, z) {
    for (let y = this.SY - 1; y >= 0; y--) {
      const id = this.get(x, y, z);
      if (id !== AIR && id !== 11) return y;
    }
    return 0;
  }

  plantTrees(n) {
    const rng = mulberry(this.seed ^ 0xa5a5a5);
    for (let i = 0; i < this.SX * this.SZ * 0.012; i++) {
      const x = 2 + Math.floor(rng() * (this.SX - 4));
      const z = 2 + Math.floor(rng() * (this.SZ - 4));
      const h = this.surfaceHeight(x, z);
      if (this.get(x, h, z) !== 1) continue; // grass only
      const trunk = 4 + Math.floor(rng() * 3);
      for (let y = 1; y <= trunk; y++) this.setRaw(x, h + y, z, 4);
      const top = h + trunk;
      for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
          for (let dy = -1; dy <= 1; dy++) {
            if (Math.abs(dx) + Math.abs(dz) + Math.abs(dy) > 3) continue;
            const lx = x + dx, ly = top + dy, lz = z + dz;
            if (this.get(lx, ly, lz) === AIR) this.setRaw(lx, ly, lz, 5);
          }
        }
      }
      this.setRaw(x, top + 1, z, 5);
    }
  }

  // Cheesy border wall of bricks around the whole map — "we're gonna build a wall".
  buildBorderWall() {
    const wallH = 6;
    for (let x = 0; x < this.SX; x++) {
      for (const z of [0, this.SZ - 1]) {
        const h = this.surfaceHeight(x, z);
        for (let y = 1; y <= wallH; y++) this.setRaw(x, h + y, z, 10);
      }
    }
    for (let z = 0; z < this.SZ; z++) {
      for (const x of [0, this.SX - 1]) {
        const h = this.surfaceHeight(x, z);
        for (let y = 1; y <= wallH; y++) this.setRaw(x, h + y, z, 10);
      }
    }
  }

  // A gaudy gold-and-glass Trump Tower at spawn.
  buildTrumpTower() {
    const cx = Math.floor(this.SX / 2);
    const cz = Math.floor(this.SZ / 2);
    const ground = this.surfaceHeight(cx, cz);
    this.towerBase = { x: cx, z: cz, y: ground };
    const floors = 14;
    const half = 3;
    for (let f = 0; f < floors; f++) {
      const y = ground + 1 + f;
      const shrink = Math.floor(f / 5); // taper as it rises
      const r = half - shrink;
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          const edge = Math.abs(dx) === r || Math.abs(dz) === r;
          let id = edge ? 13 : AIR; // gold shell
          // glass windows on a banding pattern
          if (edge && f % 2 === 0 && (Math.abs(dx) !== r || Math.abs(dz) !== r)) id = 9;
          if (f === 0) id = 13;
          this.setRaw(cx + dx, y, cz + dz, id);
        }
      }
    }
    // golden crown spire
    const topY = ground + floors;
    for (let y = 1; y <= 3; y++) this.setRaw(cx, topY + y, cz, 13);
  }

  // ---- Meshing ----
  buildAllChunks(scene) {
    for (let cx = 0; cx < this.sizeChunks; cx++) {
      for (let cz = 0; cz < this.sizeChunks; cz++) {
        this.buildChunk(cx, cz);
      }
    }
    scene.add(this.group);
  }

  buildChunk(cx, cz) {
    const key = `${cx},${cz}`;
    const old = this.chunkMeshes.get(key);
    if (old) {
      if (old.opaque) { this.group.remove(old.opaque); old.opaque.geometry.dispose(); }
      if (old.trans) { this.group.remove(old.trans); old.trans.geometry.dispose(); }
    }
    const opaque = { pos: [], norm: [], uv: [], col: [] };
    const trans = { pos: [], norm: [], uv: [], col: [] };
    const x0 = cx * CHUNK, z0 = cz * CHUNK;

    for (let x = x0; x < x0 + CHUNK; x++) {
      for (let z = z0; z < z0 + CHUNK; z++) {
        for (let y = 0; y < this.SY; y++) {
          const id = this.get(x, y, z);
          if (id === AIR) continue;
          const bucket = isTransparent(id) ? trans : opaque;
          for (const f of FACES) {
            const nb = this.get(x + f.dir[0], y + f.dir[1], z + f.dir[2]);
            if (occludes(nb, id)) continue;
            this.emitFace(bucket, x, y, z, f, id);
          }
        }
      }
    }
    const meshes = {};
    meshes.opaque = this.makeMesh(opaque, this.opaqueMat);
    meshes.trans = this.makeMesh(trans, this.transMat);
    if (meshes.opaque) this.group.add(meshes.opaque);
    if (meshes.trans) this.group.add(meshes.trans);
    this.chunkMeshes.set(key, meshes);
  }

  emitFace(bucket, x, y, z, f, id) {
    const { u0, v0, u1, v1 } = tileUV(blockTile(id, f.key));
    const c = f.corners;
    const uvCoords = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
    const order = [0, 1, 2, 0, 2, 3];
    // Directional face shading (top brightest, bottom darkest) — the Minecraft look.
    let shade;
    if (f.dir[1] > 0) shade = 1.0;
    else if (f.dir[1] < 0) shade = 0.5;
    else if (f.dir[0] !== 0) shade = 0.62;
    else shade = 0.8;
    const fullBright = BLOCKS[id] && BLOCKS[id].light; // lava etc. ignore AO
    // Per-corner ambient occlusion brightness.
    const AO = [0.42, 0.66, 0.84, 1.0];
    const cb = [];
    for (let i = 0; i < 4; i++) {
      const level = fullBright ? 3 : this.vertexAO(x, y, z, f.dir, c[i]);
      cb[i] = AO[level] * shade;
    }
    for (const i of order) {
      bucket.pos.push(x + c[i][0], y + c[i][1], z + c[i][2]);
      bucket.norm.push(f.dir[0], f.dir[1], f.dir[2]);
      bucket.uv.push(uvCoords[i][0], uvCoords[i][1]);
      const b = cb[i];
      bucket.col.push(b, b, b);
    }
  }

  // Classic voxel ambient occlusion: sample the 3 neighbors around each face corner.
  vertexAO(x, y, z, dir, corner) {
    // Tangent axes (the two axes perpendicular to the face normal).
    let ua, va;
    if (dir[1] !== 0) { ua = 0; va = 2; }
    else if (dir[2] !== 0) { ua = 0; va = 1; }
    else { ua = 2; va = 1; }
    const su = corner[ua] ? 1 : -1;
    const sv = corner[va] ? 1 : -1;
    const base = [x + dir[0], y + dir[1], z + dir[2]];
    const at = (du, dv) => {
      const p = [base[0], base[1], base[2]];
      p[ua] += du; p[va] += dv;
      const bid = this.get(p[0], p[1], p[2]);
      return bid !== AIR && !(BLOCKS[bid] && BLOCKS[bid].transparent) ? 1 : 0;
    };
    const s1 = at(su, 0), s2 = at(0, sv), sc = at(su, sv);
    if (s1 && s2) return 0;
    return 3 - (s1 + s2 + sc);
  }

  makeMesh(b, material) {
    if (b.pos.length === 0) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(b.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(b.norm, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(b.uv, 2));
    g.setAttribute("color", new THREE.Float32BufferAttribute(b.col, 3));
    const mesh = new THREE.Mesh(g, material);
    mesh.frustumCulled = true;
    return mesh;
  }

  // Rebuild the chunk that owns (x,z), plus neighbors if the block is on a seam.
  rebuildAround(x, z) {
    const cx = Math.floor(x / CHUNK);
    const cz = Math.floor(z / CHUNK);
    const dirty = new Set([`${cx},${cz}`]);
    if (x % CHUNK === 0) dirty.add(`${cx - 1},${cz}`);
    if (x % CHUNK === CHUNK - 1) dirty.add(`${cx + 1},${cz}`);
    if (z % CHUNK === 0) dirty.add(`${cx},${cz - 1}`);
    if (z % CHUNK === CHUNK - 1) dirty.add(`${cx},${cz + 1}`);
    for (const key of dirty) {
      const [a, b] = key.split(",").map(Number);
      if (a >= 0 && a < this.sizeChunks && b >= 0 && b < this.sizeChunks) this.buildChunk(a, b);
    }
  }

  // Place/break a block and refresh affected meshes.
  setBlock(x, y, z, id) {
    if (!this.inBounds(x, y, z)) return false;
    this.setRaw(x, y, z, id);
    this.rebuildAround(x, z);
    return true;
  }

  // ---- DDA voxel raycast ----
  raycast(origin, dir, maxDist = 8) {
    let x = Math.floor(origin.x), y = Math.floor(origin.y), z = Math.floor(origin.z);
    const stepX = Math.sign(dir.x), stepY = Math.sign(dir.y), stepZ = Math.sign(dir.z);
    const tDeltaX = stepX !== 0 ? Math.abs(1 / dir.x) : Infinity;
    const tDeltaY = stepY !== 0 ? Math.abs(1 / dir.y) : Infinity;
    const tDeltaZ = stepZ !== 0 ? Math.abs(1 / dir.z) : Infinity;
    const fb = (v, s) => (s > 0 ? Math.ceil(v) - v : v - Math.floor(v));
    let tMaxX = stepX !== 0 ? fb(origin.x, stepX) * tDeltaX : Infinity;
    let tMaxY = stepY !== 0 ? fb(origin.y, stepY) * tDeltaY : Infinity;
    let tMaxZ = stepZ !== 0 ? fb(origin.z, stepZ) * tDeltaZ : Infinity;
    let nx = 0, ny = 0, nz = 0;
    let t = 0;
    while (t <= maxDist) {
      const id = this.get(x, y, z);
      if (id !== AIR && id !== 11 && id !== LAVA) {
        return { x, y, z, nx, ny, nz, id };
      }
      if (tMaxX < tMaxY && tMaxX < tMaxZ) {
        x += stepX; t = tMaxX; tMaxX += tDeltaX; nx = -stepX; ny = 0; nz = 0;
      } else if (tMaxY < tMaxZ) {
        y += stepY; t = tMaxY; tMaxY += tDeltaY; nx = 0; ny = -stepY; nz = 0;
      } else {
        z += stepZ; t = tMaxZ; tMaxZ += tDeltaZ; nx = 0; ny = 0; nz = -stepZ;
      }
    }
    return null;
  }
}

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
