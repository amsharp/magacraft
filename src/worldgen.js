// MAGACraft world decoration — operates on an already-generated `world`.
// Self-contained, deterministic from world.seed, bounds-checked, never throws.

import { Noise } from "./noise.js";

// ---- Block ids -------------------------------------------------------------
const AIR = 0;
const GRASS = 1;
const DIRT = 2;
const STONE = 3;
const SAND = 6;
const PLANKS = 7;
const GLASS = 9;
const WATER = 11;
const GOLD = 13;
const COVFEFE_ORE = 15;
const CLEAN_COAL_ORE = 16;
const STEEL_ORE = 17;
const LIBERTY_GEM_ORE = 18;
const MARBLE = 19;
const FLAG = 21;
const FAKE_NEWS_SCREEN = 24;
const SWAMP_LAVA = 25;
const BEDROCK = 26;

// ---- Small deterministic RNG (independent of Noise perm table) -------------
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Safe setter: only writes inside bounds.
function place(world, x, y, z, id) {
  x |= 0; y |= 0; z |= 0;
  if (world.inBounds(x, y, z)) world.setRaw(x, y, z, id);
}

function getSafe(world, x, y, z) {
  x |= 0; y |= 0; z |= 0;
  if (!world.inBounds(x, y, z)) return -1;
  return world.get(x, y, z);
}

// ---------------------------------------------------------------------------
// buildBedrock — solid unbreakable floor at y=0, ragged at y=1.
// ---------------------------------------------------------------------------
export function buildBedrock(world) {
  const { SX, SZ } = world;
  const rand = mulberry32((world.seed ^ 0x9e3779b9) >>> 0);
  for (let x = 0; x < SX; x++) {
    for (let z = 0; z < SZ; z++) {
      place(world, x, 0, z, BEDROCK);
      // ~40% chance of a second bedrock bump so the floor isn't a flat plane.
      if (rand() < 0.4) place(world, x, 1, z, BEDROCK);
    }
  }
}

// ---------------------------------------------------------------------------
// carveCaves — 3D-ish noise carving of stone/dirt below the surface.
// Call BEFORE scatterOres. Leaves a solid layer near bedrock; may dribble
// a little Swamp Lava into the deepest pockets.
// ---------------------------------------------------------------------------
export function carveCaves(world, seed = world.seed) {
  const { SX, SY, SZ } = world;
  const nA = new Noise((seed ^ 0x1234567) >>> 0);
  const nB = new Noise((seed ^ 0x89abcde) >>> 0);

  const minY = 3; // keep a couple solid layers above bedrock
  const SCALE = 0.09;
  const VSCALE = 0.12;

  for (let x = 0; x < SX; x++) {
    for (let z = 0; z < SZ; z++) {
      let surf = world.surfaceHeight(x, z);
      if (surf < 0) surf = 0;
      // Stay a few blocks under the surface so we don't punch the grass roof.
      const top = Math.min(SY - 1, surf - 4);
      for (let y = minY; y <= top; y++) {
        const id = getSafe(world, x, y, z);
        if (id !== STONE && id !== DIRT) continue;

        // Combine two 2D perlin lookups offset by y to fake 3D noise.
        const a = nA.perlin2((x + y * 0.7) * SCALE, (z - y * 0.7) * SCALE);
        const b = nB.perlin2((x - y * 1.3) * SCALE, (z + y * 1.3) * SCALE);
        const v = a * b + (nA.perlin2(x * VSCALE, z * VSCALE) * 0.15) - y * 0.002;

        // Worm/cavern threshold — the product of two noises gives ridged tunnels.
        if (v > 0.16) {
          // Deepest pockets near bedrock get a chance of lava instead of air.
          if (y <= minY + 2 && (a + b) > 0.4) {
            place(world, x, y, z, SWAMP_LAVA);
          } else {
            place(world, x, y, z, AIR);
          }
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// scatterOres — small clustered veins inside stone (id 3), by depth band.
// ---------------------------------------------------------------------------
export function scatterOres(world, seed = world.seed) {
  const { SX, SY, SZ } = world;
  const rand = mulberry32((seed ^ 0x5a5a5a5a) >>> 0);

  // Flood a small blob of `id` outward from (x,y,z), only into stone.
  function vein(x, y, z, id, size) {
    let placed = 0;
    let cx = x, cy = y, cz = z;
    for (let i = 0; i < size; i++) {
      if (getSafe(world, cx, cy, cz) === STONE) {
        place(world, cx, cy, cz, id);
        placed++;
      }
      // random walk to an adjacent voxel
      const dir = (rand() * 6) | 0;
      if (dir === 0) cx++;
      else if (dir === 1) cx--;
      else if (dir === 2) cy++;
      else if (dir === 3) cy--;
      else if (dir === 4) cz++;
      else cz--;
    }
    return placed;
  }

  // Ore bands: {id, yMin, yMax, chance-per-column, sizeMin, sizeMax}
  const bands = [
    { id: LIBERTY_GEM_ORE, yMin: 2, yMax: 12, chance: 0.010, sMin: 2, sMax: 4 }, // very deep, rare
    { id: GOLD,            yMin: 6, yMax: 26, chance: 0.014, sMin: 3, sMax: 6 }, // rich veins mid-deep
    { id: STEEL_ORE,       yMin: 8, yMax: 30, chance: 0.030, sMin: 3, sMax: 6 }, // mid
    { id: CLEAN_COAL_ORE,  yMin: 14, yMax: 42, chance: 0.055, sMin: 4, sMax: 8 }, // common shallow-mid
    { id: COVFEFE_ORE,     yMin: 18, yMax: 52, chance: 0.065, sMin: 3, sMax: 7 }, // shallow & common
  ];

  // One pass over columns; cheap chance roll per band per column.
  for (let x = 0; x < SX; x++) {
    for (let z = 0; z < SZ; z++) {
      for (let b = 0; b < bands.length; b++) {
        const band = bands[b];
        if (rand() >= band.chance) continue;
        const yMax = Math.min(band.yMax, SY - 1);
        if (band.yMin > yMax) continue;
        const y = band.yMin + ((rand() * (yMax - band.yMin + 1)) | 0);
        if (getSafe(world, x, y, z) !== STONE) continue;
        const size = band.sMin + ((rand() * (band.sMax - band.sMin + 1)) | 0);
        vein(x, y, z, band.id, size);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Helpers for surface structures.
// ---------------------------------------------------------------------------

// Flatten a footprint to a target height, filling below with dirt and clearing above.
function flatten(world, x0, z0, w, d, targetY) {
  const { SY } = world;
  for (let x = x0; x < x0 + w; x++) {
    for (let z = z0; z < z0 + d; z++) {
      // clear above target
      for (let y = targetY + 1; y < SY; y++) {
        const id = getSafe(world, x, y, z);
        if (id === AIR || id === -1) break;
        place(world, x, y, z, AIR);
      }
      // ensure ground up to target
      for (let y = 1; y <= targetY; y++) {
        const id = getSafe(world, x, y, z);
        if (id === AIR || id === WATER) place(world, x, y, z, DIRT);
      }
      place(world, x, targetY, z, GRASS);
    }
  }
}

// Average solid surface height over a footprint (ignores water).
function avgGroundHeight(world, x0, z0, w, d) {
  let sum = 0, n = 0;
  for (let x = x0; x < x0 + w; x += 2) {
    for (let z = z0; z < z0 + d; z += 2) {
      const h = world.surfaceHeight(x, z);
      if (h >= 0) { sum += h; n++; }
    }
  }
  if (n === 0) return world.waterLevel + 1;
  return Math.round(sum / n);
}

// ---------------------------------------------------------------------------
// buildMarALago — gaudy marble + gold mansion, offset from map center.
// ---------------------------------------------------------------------------
export function buildMarALago(world) {
  const { SX, SZ, SY } = world;
  const W = 13, D = 11, Hwall = 6;
  // Offset from center so it doesn't overlap a Trump Tower at exact center.
  const x0 = Math.max(2, Math.min(SX - W - 2, ((SX / 2) | 0) + 18));
  const z0 = Math.max(2, Math.min(SZ - D - 2, ((SZ / 2) | 0) - 14));

  let baseY = avgGroundHeight(world, x0, z0, W, D);
  baseY = Math.max(world.waterLevel + 1, Math.min(SY - Hwall - 6, baseY));

  flatten(world, x0, z0, W, D, baseY);

  const floorY = baseY + 1;

  // Planks floor.
  for (let x = x0; x < x0 + W; x++)
    for (let z = z0; z < z0 + D; z++)
      place(world, x, floorY, z, PLANKS);

  // Marble walls with glass windows; gold corner columns.
  const yTop = floorY + Hwall;
  for (let y = floorY + 1; y <= yTop; y++) {
    for (let x = x0; x < x0 + W; x++) {
      for (let z = z0; z < z0 + D; z++) {
        const edge = (x === x0 || x === x0 + W - 1 || z === z0 || z === z0 + D - 1);
        if (!edge) continue;
        const corner = (x === x0 || x === x0 + W - 1) && (z === z0 || z === z0 + D - 1);
        if (corner) {
          place(world, x, y, z, GOLD);
        } else if (y >= floorY + 2 && y <= floorY + 4 && ((x + z) % 2 === 0)) {
          place(world, x, y, z, GLASS);
        } else {
          place(world, x, y, z, MARBLE);
        }
      }
    }
  }

  // Gold-trimmed marble roof.
  for (let x = x0; x < x0 + W; x++) {
    for (let z = z0; z < z0 + D; z++) {
      const edge = (x === x0 || x === x0 + W - 1 || z === z0 || z === z0 + D - 1);
      place(world, x, yTop + 1, z, edge ? GOLD : MARBLE);
    }
  }

  // Doorway (clear a 2-tall opening in a wall).
  const doorX = x0 + (W >> 1);
  place(world, doorX, floorY + 1, z0, AIR);
  place(world, doorX, floorY + 2, z0, AIR);

  // Golden throne inside, on a small gold dais.
  const tx = x0 + (W >> 1), tz = z0 + (D >> 1);
  place(world, tx, floorY + 1, tz, GOLD);
  place(world, tx, floorY + 2, tz, 23); // golden throne

  // Flag on top.
  const fx = x0 + (W >> 1), fz = z0 + (D >> 1);
  for (let y = yTop + 2; y <= yTop + 4; y++) place(world, fx, y, fz, GOLD);
  place(world, fx, yTop + 5, fz, FLAG);
}

// ---------------------------------------------------------------------------
// buildWallGates — cut arched gates in the 4 perimeter walls + gold pillars.
// ---------------------------------------------------------------------------
export function buildWallGates(world) {
  const { SX, SZ } = world;
  const wallH = 6; // perimeter wall is 6 high

  // Carve a gate at a perimeter line. `axis` = 'x' (wall runs along x at fixed z)
  // or 'z' (wall runs along z at fixed x). `fixed` is the perimeter coordinate.
  function gate(axis, fixed, center) {
    const halfW = 1; // opening ~3 wide (center-1 .. center+1)
    const baseY = findWallBase(world, axis, fixed, center);
    if (baseY < 0) return;
    const openTop = baseY + 4; // 4 tall opening
    for (let o = -halfW; o <= halfW; o++) {
      const cc = center + o;
      for (let y = baseY; y < openTop; y++) {
        if (axis === "x") clearIfBrick(world, cc, y, fixed);
        else clearIfBrick(world, fixed, y, cc);
      }
      // keep the brick row above as the arch (y = openTop .. baseY+wallH-1 stay).
    }
    // Round the arch: clear the very top corners' outer block to suggest an arch curve.
    if (axis === "x") {
      clearIfBrick(world, center - halfW, openTop, fixed);
      clearIfBrick(world, center + halfW, openTop, fixed);
    } else {
      clearIfBrick(world, fixed, openTop, center - halfW);
      clearIfBrick(world, fixed, openTop, center + halfW);
    }

    // Gold pillars flanking the gate (just inside the opening).
    const pA = center - halfW - 1;
    const pB = center + halfW + 1;
    for (let y = baseY; y < baseY + wallH; y++) {
      if (axis === "x") {
        place(world, pA, y, fixed, GOLD);
        place(world, pB, y, fixed, GOLD);
      } else {
        place(world, fixed, y, pA, GOLD);
        place(world, fixed, y, pB, GOLD);
      }
    }
  }

  // Find the y of the lowest brick in this perimeter column.
  function findWallBase(world, axis, fixed, center) {
    const SY = world.SY;
    for (let y = 0; y < SY; y++) {
      const id = (axis === "x") ? getSafe(world, center, y, fixed)
                                : getSafe(world, fixed, y, center);
      if (id === 10) return y; // first brick from bottom
    }
    return -1;
  }

  function clearIfBrick(world, x, y, z) {
    if (getSafe(world, x, y, z) === 10) place(world, x, y, z, AIR);
  }

  const cx = SX >> 1;
  const cz = SZ >> 1;
  // South wall (z=0) and North wall (z=SZ-1): run along x.
  gate("x", 0, cx);
  gate("x", SZ - 1, cx);
  // West wall (x=0) and East wall (x=SX-1): run along z.
  gate("z", 0, cz);
  gate("z", SX - 1, cz);
}

// ---------------------------------------------------------------------------
// buildStatues — ~5 gold figures on marble pedestals around the map.
// ---------------------------------------------------------------------------
export function buildStatues(world) {
  const { SX, SZ } = world;
  const rand = mulberry32((world.seed ^ 0x7777abcd) >>> 0);
  const cx = SX >> 1, cz = SZ >> 1;
  const margin = 8;

  let made = 0, tries = 0;
  while (made < 5 && tries < 60) {
    tries++;
    const x = margin + ((rand() * (SX - 2 * margin)) | 0);
    const z = margin + ((rand() * (SZ - 2 * margin)) | 0);
    // Avoid the exact center region.
    if (Math.abs(x - cx) < 10 && Math.abs(z - cz) < 10) continue;

    const surf = world.surfaceHeight(x, z);
    if (surf < 0) continue;
    const ground = getSafe(world, x, surf, z);
    // Avoid water/sand-edge spots.
    if (ground === WATER || ground === -1 || surf <= world.waterLevel) continue;

    // Marble pedestal (2 tall) + gold blocky figure (4-6 tall).
    let y = surf + 1;
    place(world, x, y, z, MARBLE);
    place(world, x, y + 1, z, MARBLE);
    const figH = 4 + ((rand() * 3) | 0);
    const top = y + 1 + figH;
    for (let fy = y + 2; fy <= top; fy++) place(world, x, fy, z, GOLD);
    // Arms.
    const armY = top - 1;
    place(world, x - 1, armY, z, GOLD);
    place(world, x + 1, armY, z, GOLD);
    made++;
  }
}

// ---------------------------------------------------------------------------
// buildRallyStage — raised planks platform with throne, screens, glass, flags.
// ---------------------------------------------------------------------------
export function buildRallyStage(world) {
  const { SX, SZ, SY } = world;
  const rand = mulberry32((world.seed ^ 0x3133731) >>> 0);
  const W = 9, D = 7;

  // Pick a flat-ish spot offset from center.
  let x0 = -1, z0 = -1, baseY = 0;
  for (let attempt = 0; attempt < 40; attempt++) {
    const tx = 8 + ((rand() * (SX - W - 16)) | 0);
    const tz = 8 + ((rand() * (SZ - D - 16)) | 0);
    const cx = SX >> 1, cz = SZ >> 1;
    if (Math.abs(tx - cx) < 16 && Math.abs(tz - cz) < 16) continue;
    const h = avgGroundHeight(world, tx, tz, W, D);
    if (h <= world.waterLevel) continue;
    x0 = tx; z0 = tz; baseY = h;
    break;
  }
  if (x0 < 0) { x0 = 4; z0 = 4; baseY = Math.max(world.waterLevel + 1, avgGroundHeight(world, 4, 4, W, D)); }

  baseY = Math.max(world.waterLevel + 1, Math.min(SY - 10, baseY));
  flatten(world, x0, z0, W, D, baseY);

  const stageY = baseY + 2; // raised platform top
  // Support legs filled with planks.
  for (let x = x0; x < x0 + W; x++)
    for (let z = z0; z < z0 + D; z++)
      for (let y = baseY + 1; y <= stageY; y++)
        place(world, x, y, z, PLANKS);

  // Golden throne centered at the back.
  const tx = x0 + (W >> 1);
  const tz = z0 + 1;
  place(world, tx, stageY + 1, tz, GOLD);
  place(world, tx, stageY + 2, tz, 23); // throne

  // Fake News Screens flanking the throne.
  place(world, x0 + 1, stageY + 1, z0 + 1, FAKE_NEWS_SCREEN);
  place(world, x0 + 1, stageY + 2, z0 + 1, FAKE_NEWS_SCREEN);
  place(world, x0 + W - 2, stageY + 1, z0 + 1, FAKE_NEWS_SCREEN);
  place(world, x0 + W - 2, stageY + 2, z0 + 1, FAKE_NEWS_SCREEN);

  // Glass podium front-center.
  const px = x0 + (W >> 1), pz = z0 + D - 2;
  place(world, px, stageY + 1, pz, GLASS);

  // Flags on poles at the front corners.
  for (const [cxp, czp] of [[x0, z0 + D - 1], [x0 + W - 1, z0 + D - 1]]) {
    for (let y = stageY + 1; y <= stageY + 3; y++) place(world, cxp, y, czp, PLANKS);
    place(world, cxp, stageY + 4, czp, FLAG);
  }
}

// ---------------------------------------------------------------------------
// decorate — run everything in dependency order.
// ---------------------------------------------------------------------------
export function decorate(world) {
  buildBedrock(world);
  carveCaves(world, world.seed);
  scatterOres(world, world.seed);
  buildMarALago(world);
  buildWallGates(world);
  buildStatues(world);
  buildRallyStage(world);
}
