// nacht.js — "Nacht der Untoten" voxel arena for MAGACraft.
//
// A faithful, low-res homage to Call of Duty: World at War's first zombies map:
// a bombed-out two-story military bunker/house. Self-contained ES module — no
// Three.js, no network. Pure voxel placement + round-loop metadata.
//
// World API used (all bounds-checked, never throws):
//   world.SX, world.SY, world.SZ        — dimensions
//   world.get(x,y,z)                    — read block id (Air=0)
//   world.setRaw(x,y,z,id)              — write block id
//   world.surfaceHeight(x,z)            — top solid y at column
//   world.inBounds(x,y,z)              — bounds test
//
// Block id palette (no new blocks introduced):
//   3  stone        — concrete exterior/interior walls
//   8  cobblestone  — rubble / debris piles / bomb-damaged concrete
//   10 bricks       — "The Wall" / brick walls
//   7  planks       — floors + window barricade boards + weapon frames
//   4  log          — support beams / pillars / frames
//   9  glass        — rare flavor
//   26 bedrock      — unbreakable foundation ring
//   6  sand         — dirt ground outside
//   1  grass        — outdoor ground
//   24 Fake News Screen — flavor
//   13 gold         — mystery box marker / accents
//
// =============================== LAYOUT MAP ===============================
//
//   Plan view (ground floor). Building is ~18 x 18 footprint, centered on map.
//   N is -Z (we call the -Z wall the "back"). Player spawns center of the
//   main room. Back room (mystery box) is the NE quadrant. Stairwell debris
//   leads up to the partial upper floor over the back/east half.
//
//        -Z (back / north)
//     +----W----+----W----+         W = boarded window
//     |  BACK ROOM (box)  |D        D = debris doorway (cleared for points)
//     W   [GOLD BOX]      W         S = stairwell debris (up to upper floor)
//     |        D          |
//   -X+----D----+         + width   ground floor:
//     |                   W           - main room (spawn) center/south/west
//     W   MAIN ROOM       |           - back room NE has mystery box
//     |   (playerSpawn)   S           - stairwell (S) climbs to upper floor
//     W        @          W
//     +----W---------W----+
//        +Z (front / south)
//
//   Upper floor: a planks deck over the back (north) half, reached by a
//   ramp once the stairwell debris is cleared. Two more boarded windows up
//   there. Roof above is bomb-damaged: ragged plank/cobble with open gaps.
//
// ==========================================================================

// ---- Block id constants -------------------------------------------------
const AIR = 0;
const GRASS = 1;
const STONE = 3;
const LOG = 4;
const SAND = 6;
const PLANKS = 7;
const COBBLE = 8;
const GLASS = 9;
const BRICKS = 10;
const GOLD = 13;
const SCREEN = 24;
const BEDROCK = 26;

// ---- Tunables -----------------------------------------------------------
const HALF = 9; // half-footprint -> building is (2*HALF+1) = 19 wide
const WALL_H = 5; // ground-floor interior wall height (floor -> ceiling)
const SILL = 2; // window sill height above floor (chest height)
const WIN_H = 2; // window opening height

// =========================================================================
//  Helpers — rectangular box fill/clear. All bounds-checked; never throw.
// =========================================================================

// Fill an inclusive box [x0..x1]x[y0..y1]x[z0..z1] with `id`.
function fillBox(world, x0, y0, z0, x1, y1, z1, id) {
  const xa = Math.min(x0, x1), xb = Math.max(x0, x1);
  const ya = Math.min(y0, y1), yb = Math.max(y0, y1);
  const za = Math.min(z0, z1), zb = Math.max(z0, z1);
  for (let x = xa; x <= xb; x++)
    for (let y = ya; y <= yb; y++)
      for (let z = za; z <= zb; z++)
        if (world.inBounds(x, y, z)) world.setRaw(x, y, z, id);
}

// Clear (set to AIR) an inclusive box.
function clearBox(world, x0, y0, z0, x1, y1, z1) {
  fillBox(world, x0, y0, z0, x1, y1, z1, AIR);
}

// Place a single block if in bounds.
function setB(world, x, y, z, id) {
  if (world.inBounds(x, y, z)) world.setRaw(x, y, z, id);
}

// Deterministic tiny PRNG so the ragged roof/rubble is stable across runs.
function makeRng(seed) {
  let s = seed >>> 0;
  return function () {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// =========================================================================
//  buildNacht — clears a flat arena and builds the bunker centered on map.
// =========================================================================
export function buildNacht(world) {
  const rng = makeRng(0x4e414348); // "NACH"

  // ---- Pick a center and a flat floor level near the surface -----------
  const cx = Math.floor(world.SX / 2);
  const cz = Math.floor(world.SZ / 2);
  // Floor sits a few blocks above bedrock; keep headroom for two storeys + roof.
  // Clamp so the whole structure (foundation .. roof) fits in bounds.
  const needTop = 1 /*found*/ + 1 /*floor*/ + WALL_H + 1 /*upper floor*/ + WALL_H + 2 /*roof*/;
  let floorY = 5;
  if (floorY + needTop >= world.SY) floorY = Math.max(2, world.SY - needTop - 2);

  const foundY = floorY - 1; // bedrock foundation slab sits just below floor
  const groundY = floorY;    // ground-floor walking surface (top of floor slab)
  const ceilY = floorY + WALL_H;        // ground-floor ceiling / upper-floor slab
  const upperY = ceilY + 1;             // upper-floor walking surface
  const upperCeilY = upperY + WALL_H;   // roof level

  const minX = cx - HALF, maxX = cx + HALF;
  const minZ = cz - HALF, maxZ = cz + HALF;

  // =====================================================================
  //  1. Flatten the arena: clear everything, lay outdoor ground + plaza.
  // =====================================================================
  const pad = 8; // outdoor apron around the building for spawns/walking
  const aMinX = minX - pad, aMaxX = maxX + pad;
  const aMinZ = minZ - pad, aMaxZ = maxZ + pad;

  // Clear all air above the foundation across the whole arena.
  clearBox(world, aMinX, foundY, aMinZ, aMaxX, world.SY - 1, aMaxZ);

  // Solid base under the whole arena (bedrock cap) so nothing can dig out.
  fillBox(world, aMinX, foundY - 1, aMinZ, aMaxX, foundY - 1, aMaxZ, BEDROCK);
  // Outdoor ground: dirt/sand with a grass skin at floor level outside footprint.
  fillBox(world, aMinX, foundY, aMinZ, aMaxX, foundY, aMaxZ, SAND);
  fillBox(world, aMinX, groundY - 1, aMinZ, aMaxX, groundY - 1, aMaxZ, SAND);
  // Outdoor walking surface (grass) at the same level as the interior floor top.
  for (let x = aMinX; x <= aMaxX; x++)
    for (let z = aMinZ; z <= aMaxZ; z++)
      setB(world, x, groundY - 1, z, GRASS);

  // =====================================================================
  //  2. Foundation ring (bedrock) — unbreakable outer footprint.
  // =====================================================================
  // Full bedrock slab under the building footprint.
  fillBox(world, minX, foundY, minZ, maxX, foundY, maxZ, BEDROCK);

  // =====================================================================
  //  3. Ground floor slab (planks), and the interior void above it.
  // =====================================================================
  fillBox(world, minX, groundY - 1, minZ, maxX, groundY - 1, maxZ, PLANKS);
  // Hollow the interior up to the ground ceiling (we re-add walls next).
  clearBox(world, minX + 1, groundY, minZ + 1, maxX - 1, ceilY - 1, maxZ - 1);

  // =====================================================================
  //  4. Exterior walls — thick, mixed stone + brick, two storeys tall.
  //     North half leans brick ("The Wall"), south/sides concrete stone.
  // =====================================================================
  const wallTop = upperCeilY; // exterior rises past the upper floor to the roof
  for (let x = minX; x <= maxX; x++) {
    for (let z = minZ; z <= maxZ; z++) {
      const onEdge = x === minX || x === maxX || z === minZ || z === maxZ;
      if (!onEdge) continue;
      const northish = z <= cz; // back/north half -> brick accent
      const id = northish ? BRICKS : STONE;
      fillBox(world, x, groundY, z, x, wallTop - 1, z, id);
    }
  }

  // Corner support beams (logs) for that braced-bunker look.
  for (const [bx, bz] of [[minX, minZ], [maxX, minZ], [minX, maxZ], [maxX, maxZ]]) {
    fillBox(world, bx, groundY, bz, bx, wallTop - 1, bz, LOG);
  }

  // =====================================================================
  //  5. Interior partition: back room (NE quadrant) wall + doorway debris.
  //     A stone partition splits the building into MAIN ROOM and BACK ROOM.
  // =====================================================================
  const partZ = cz - 2;            // east-west partition wall (back room is z<partZ)
  const partXgap = cx + 3;         // doorway gap location in the partition
  // Partition wall on the back/east side only (so main room is open & large).
  for (let x = cx; x <= maxX - 1; x++) {
    if (Math.abs(x - partXgap) <= 1) continue; // leave a doorway gap
    fillBox(world, x, groundY, partZ, x, ceilY - 1, partZ, STONE);
  }
  // A short return wall to enclose the back room's west side.
  for (let z = minZ + 1; z <= partZ; z++) {
    if (Math.abs(z - (partZ - 2)) <= 1) continue; // second doorway (to box) gap
    fillBox(world, cx, groundY, z, cx, ceilY - 1, z, STONE);
  }

  // ---- DEBRIS #1: doorway between main room and back room (cobblestone) --
  const debris = [];
  {
    const blocks = [];
    for (let x = partXgap - 1; x <= partXgap + 1; x++)
      for (let y = groundY; y <= groundY + 1; y++)
        blocks.push({ x, y, z: partZ });
    for (const b of blocks) setB(world, b.x, b.y, b.z, COBBLE);
    debris.push({ id: 'doorway_backroom', cost: 750, blocks, opensPath: 'main->backroom' });
  }

  // =====================================================================
  //  6. Stairwell + upper floor — partial deck over the back/north half.
  // =====================================================================
  // Upper-floor plank deck covers the north half (z from minZ+1 .. cz+1).
  const deckMaxZ = cz + 1;
  fillBox(world, minX + 1, upperY - 1, minZ + 1, maxX - 1, upperY - 1, deckMaxZ, PLANKS);
  // Clear headroom on the upper floor.
  clearBox(world, minX + 1, upperY, minZ + 1, maxX - 1, upperCeilY - 1, deckMaxZ);
  // Open a stairwell hole near the SE corner of the deck (the climb point).
  const stairX = maxX - 3;
  const stairZ = cz; // at the edge of the deck, reachable from main room
  clearBox(world, stairX - 1, upperY - 1, stairZ - 1, stairX + 1, upperY - 1, stairZ + 1);

  // Build a stepped ramp from ground floor up to the deck edge.
  for (let i = 0; i < WALL_H + 1; i++) {
    const sy = groundY + i;
    const sz = stairZ + 1 - i; // ramp marches north as it rises
    if (sy >= upperY) break;
    fillBox(world, stairX - 1, sy, sz, stairX + 1, sy, sz, COBBLE);
  }

  // ---- DEBRIS #2: stairwell blockage (cobblestone) — clear to go upstairs.
  {
    const blocks = [];
    for (let x = stairX - 1; x <= stairX + 1; x++)
      for (let y = groundY; y <= groundY + 2; y++)
        blocks.push({ x, y, z: stairZ + 1 });
    for (const b of blocks) setB(world, b.x, b.y, b.z, COBBLE);
    debris.push({ id: 'stairwell_upper', cost: 1000, blocks, opensPath: 'ground->upper' });
  }

  // =====================================================================
  //  7. Bomb-damaged roof: ragged planks + cobble with open gaps.
  // =====================================================================
  for (let x = minX; x <= maxX; x++) {
    for (let z = minZ; z <= maxZ; z++) {
      // Only roof over the north (decked) half; south half is open-air collapse.
      if (z > deckMaxZ + 1) continue;
      const r = rng();
      if (r < 0.28) continue; // ragged gap (bomb damage)
      const id = r < 0.6 ? COBBLE : PLANKS;
      setB(world, x, upperCeilY, z, id);
    }
  }
  // Scatter rubble piles on both floors for that wrecked look.
  for (let i = 0; i < 14; i++) {
    const rx = minX + 1 + Math.floor(rng() * (maxX - minX - 1));
    const rz = minZ + 1 + Math.floor(rng() * (maxZ - minZ - 1));
    const onDeck = rz <= deckMaxZ && rng() < 0.4;
    const baseY = onDeck ? upperY : groundY;
    const h = 1 + Math.floor(rng() * 2);
    fillBox(world, rx, baseY, rz, rx, baseY + h - 1, rz, COBBLE);
  }

  // =====================================================================
  //  8. WINDOWS — boarded openings around the perimeter. Each is a 2-wide
  //     gap at chest height; barricaded with planks (the boards). The
  //     interior floor cell is recorded; inward normal points into building.
  // =====================================================================
  const windows = [];
  const spawns = [];

  // Carve one window: wall side defined by (nx,nz) inward normal.
  // (wx,wz) = the wall cell column the opening sits in; w = opening width (1-2).
  function carveWindow(wallCells, nx, nz, y0) {
    // wallCells: array of {x,z} exterior-wall positions forming the opening.
    const boards = [];
    for (const c of wallCells) {
      // Clear the opening (gap in the wall) at sill..sill+WIN_H-1.
      clearBox(world, c.x, y0, c.z, c.x, y0 + WIN_H - 1, c.z);
      // Board it up: planks fill the opening (start = boarded).
      for (let y = y0; y < y0 + WIN_H; y++) {
        setB(world, c.x, y, c.z, PLANKS);
        boards.push({ x: c.x, y, z: c.z });
      }
      // Small outside ledge so zombies have a lip to climb onto.
      setB(world, c.x - nx, y0 - 1, c.z - nz, COBBLE);
    }
    // Interior floor cell just inside the opening (use first wall cell).
    const c0 = wallCells[Math.floor(wallCells.length / 2)] || wallCells[0];
    const ix = c0.x + nx, iz = c0.z + nz;
    windows.push({ x: ix, y: groundY, z: iz, nx, nz, boards });

    // Spawn point: just outside the opening on the (-nx,-nz) side, on ground.
    const sx = c0.x - nx, sz = c0.z - nz;
    spawns.push({ x: sx, y: groundY, z: sz });
  }

  // --- Ground-floor windows (aim ~6) -----------------------------------
  // South wall (front, z = maxZ): inward normal points -Z.
  carveWindow([{ x: cx - 4, z: maxZ }, { x: cx - 3, z: maxZ }], 0, -1, groundY + SILL);
  carveWindow([{ x: cx + 3, z: maxZ }, { x: cx + 4, z: maxZ }], 0, -1, groundY + SILL);
  // West wall (x = minX): inward normal +X.
  carveWindow([{ x: minX, z: cz - 2 }, { x: minX, z: cz - 1 }], 1, 0, groundY + SILL);
  carveWindow([{ x: minX, z: cz + 3 }, { x: minX, z: cz + 4 }], 1, 0, groundY + SILL);
  // East wall (x = maxX): inward normal -X.
  carveWindow([{ x: maxX, z: cz + 2 }, { x: maxX, z: cz + 3 }], -1, 0, groundY + SILL);
  // North wall (back, z = minZ): inward normal +Z (into back room).
  carveWindow([{ x: cx - 3, z: minZ }, { x: cx - 2, z: minZ }], 0, 1, groundY + SILL);

  // --- Upper-floor windows (a couple) ----------------------------------
  function carveUpperWindow(wallCells, nx, nz) {
    const y0 = upperY + SILL;
    const boards = [];
    for (const c of wallCells) {
      clearBox(world, c.x, y0, c.z, c.x, y0 + WIN_H - 1, c.z);
      for (let y = y0; y < y0 + WIN_H; y++) {
        setB(world, c.x, y, c.z, PLANKS);
        boards.push({ x: c.x, y, z: c.z });
      }
      setB(world, c.x - nx, y0 - 1, c.z - nz, COBBLE);
    }
    const c0 = wallCells[Math.floor(wallCells.length / 2)] || wallCells[0];
    windows.push({ x: c0.x + nx, y: upperY, z: c0.z + nz, nx, nz, boards });
    // Upper-floor spawn: zombies drop in from the wrecked exterior scaffolding.
    spawns.push({ x: c0.x - nx, y: upperY, z: c0.z - nz });
  }
  carveUpperWindow([{ x: minX, z: cz - 3 }, { x: minX, z: cz - 2 }], 1, 0); // west upper
  carveUpperWindow([{ x: cx + 1, z: minZ }, { x: cx + 2, z: minZ }], 0, 1); // north upper

  // =====================================================================
  //  9. MYSTERY BOX — back room, marked with a gold accent frame.
  // =====================================================================
  const boxX = maxX - 2, boxZ = minZ + 2;
  // Gold pad under/around the box; a single gold marker block beneath.
  setB(world, boxX, groundY - 1, boxZ, GOLD);
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]])
    setB(world, boxX + dx, groundY - 1, boxZ + dz, GOLD);
  // A log-frame plinth corner accent so the spot reads as "special".
  setB(world, boxX, groundY, boxZ, AIR); // keep the cell itself walkable/empty
  const mysteryBox = { x: boxX, y: groundY, z: boxZ };

  // =====================================================================
  //  10. WALL WEAPONS — interior wall-buy mounts with recessed log/plank
  //      frames behind each spot. (weaponId/cost strings must match exactly.)
  // =====================================================================
  const wallWeapons = [];

  // Mount: (ax,az)=air cell in front of wall; (nx,nz)=facing (out of wall,
  // toward the player). The wall block is at (ax-nx, *, az-nz).
  function mountWeapon(ax, az, nx, nz, weaponId, cost, y0) {
    const wx = ax - nx, wz = az - nz; // wall cell behind the spot
    // Recessed frame: log border + planks backing on the wall, at weapon height.
    const yb = y0;          // bottom of frame
    const yt = y0 + 2;      // top of frame
    // Plank backing
    for (let y = yb; y <= yt; y++) setB(world, wx, y, wz, PLANKS);
    // Log accents above/below the backing for the "recessed frame" look.
    setB(world, wx, yb - 1, wz, LOG);
    setB(world, wx, yt + 1, wz, LOG);
    // A Fake News Screen as the weapon "poster" flourish in the middle.
    setB(world, wx, y0 + 1, wz, SCREEN);
    wallWeapons.push({ x: ax, y: y0, z: az, nx, nz, weaponId, cost });
  }

  // Place ~6 spots on interior wall faces around the main + back rooms.
  // Heights line up around chest/eye level on the ground floor.
  const wy = groundY; // weapon prompt cell at floor level (player stands here)
  // South interior wall faces (facing -Z into room from the south wall).
  mountWeapon(cx + 5, maxZ - 1, 0, -1, 'kar98k', 200, wy);
  mountWeapon(cx - 5, maxZ - 1, 0, -1, 'm1carbine', 600, wy);
  // West interior wall (facing +X into room).
  mountWeapon(minX + 1, cz + 6, 1, 0, 'doublebarrel', 1200, wy);
  // East interior wall (facing -X into room).
  mountWeapon(maxX - 1, cz + 5, -1, 0, 'trenchgun', 1500, wy);
  // Back room: north interior wall (facing +Z), and east wall.
  mountWeapon(cx + 4, minZ + 1, 0, 1, 'bar', 1800, wy);
  mountWeapon(maxX - 1, minZ + 3, -1, 0, 'grenades', 250, wy);

  // =====================================================================
  //  11. Player spawn — center of the main room, standing on solid floor
  //      with headroom. Make sure the cell + head cell are clear.
  // =====================================================================
  const spawnX = cx - 2, spawnZ = cz + 4;
  // Guarantee solid floor beneath and 2 cells of headroom.
  setB(world, spawnX, groundY - 1, spawnZ, PLANKS);
  clearBox(world, spawnX, groundY, spawnZ, spawnX, groundY + 2, spawnZ);
  const playerSpawn = { x: spawnX, y: groundY, z: spawnZ };

  // A little flavor: a Fake News Screen propaganda board on the main wall.
  setB(world, cx, groundY + 2, maxZ - 1, SCREEN);
  // Rare glass shard left in one window-adjacent frame.
  setB(world, minX, groundY + SILL + WIN_H, cz - 1, GLASS);

  // =====================================================================
  //  12. Return metadata for the round loop.
  // =====================================================================
  const meta = {
    playerSpawn,
    windows,
    spawns,
    debris,
    mysteryBox,
    wallWeapons,
    bounds: {
      minX, minZ, maxX, maxZ,
      floorY: groundY,
      upperY,
    },
  };
  return meta;
}

export default buildNacht;
