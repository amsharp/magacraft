// MAGACraft — survival item / inventory system (pure logic + data).
//
// This module is intentionally self-contained: NO DOM, NO Three.js, no imports.
// The integrator (UI / world code) consumes the exported data + functions to:
//   - look up item metadata (ITEMS)
//   - decide what a broken block yields (blockDrop)
//   - decide how long a block takes to break (breakTime)
//   - resolve crafting (RECIPES + matchCrafting)
//   - manage the player's bag + hotbar + XP (Inventory)
//
// Block ID table (canonical, matches world.js BLOCKS):
//   0 air · 1 Patriot Grass · 2 Swamp Dirt · 3 Deep State Stone · 4 Liberty Log ·
//   5 Covfefe Leaves · 6 Bedminster Sand · 7 Mar-a-Lago Planks · 8 Border Cobble ·
//   9 Trump Tower Glass · 10 The Wall (Bricks) · 11 Swamp Water · 12 Combover Snow ·
//   13 Trump Gold · 14 Big Mac Block · 15 Covfefe Ore · 16 Clean Coal Ore ·
//   17 Steel Ore · 18 Liberty Gem Ore · 19 Mar-a-Lago Marble · 20 Red Hat Block ·
//   21 Old Glory (Flag) · 22 Truth Social Block · 23 Golden Throne ·
//   24 Fake News Screen · 25 Swamp Lava · 26 Deep State Bedrock

// ---------------------------------------------------------------------------
// Block id constants (for readability below)
// ---------------------------------------------------------------------------
export const B = {
  AIR: 0,
  GRASS: 1,
  DIRT: 2,
  STONE: 3,
  LOG: 4,
  LEAVES: 5,
  SAND: 6,
  PLANKS: 7,
  COBBLE: 8,
  GLASS: 9,
  WALL_BRICKS: 10,
  WATER: 11,
  SNOW: 12,
  GOLD_BLOCK: 13,
  BIGMAC_BLOCK: 14,
  COVFEFE_ORE: 15,
  COAL_ORE: 16,
  STEEL_ORE: 17,
  GEM_ORE: 18,
  MARBLE: 19,
  RED_HAT: 20,
  FLAG: 21,
  TRUTH_SOCIAL: 22,
  GOLDEN_THRONE: 23,
  FAKE_NEWS: 24,
  LAVA: 25,
  BEDROCK: 26,
};

// Tool tier numbers. 0 = bare hand.
export const TIER = { HAND: 0, WOOD: 1, STEEL: 2, GOLD: 3, GEM: 4 };

// ---------------------------------------------------------------------------
// 1. ITEM REGISTRY
// ---------------------------------------------------------------------------
// Every item the player can hold. Keyed by string id.
// Shapes by kind:
//   block    -> { id, name, kind:"block", maxStack, block:<blockId> }
//   material -> { id, name, kind:"material", maxStack }
//   food     -> { id, name, kind:"food", maxStack, heal, saturation }
//   tool     -> { id, name, kind:"tool", maxStack:1, toolType, tier, speed, durability }
export const ITEMS = {};

// --- helper builders (kept local; not exported) ---
function defBlock(id, name, blockId, maxStack = 64) {
  ITEMS[id] = { id, name, kind: "block", maxStack, block: blockId };
}
function defMaterial(id, name, maxStack = 64) {
  ITEMS[id] = { id, name, kind: "material", maxStack };
}
function defFood(id, name, heal, saturation, maxStack = 64) {
  ITEMS[id] = { id, name, kind: "food", maxStack, heal, saturation };
}
function defTool(id, name, toolType, tier, speed, durability) {
  ITEMS[id] = { id, name, kind: "tool", maxStack: 1, toolType, tier, speed, durability };
}

// --- placeable blocks (one item per placeable block id) ---
// Note: water(11), lava(25) and air(0) are NOT placeable inventory items.
defBlock("grass", "Patriot Grass", B.GRASS);
defBlock("dirt", "Swamp Dirt", B.DIRT);
defBlock("stone", "Deep State Stone", B.STONE);
defBlock("log", "Liberty Log", B.LOG);
defBlock("leaves", "Covfefe Leaves", B.LEAVES);
defBlock("sand", "Bedminster Sand", B.SAND);
defBlock("planks", "Mar-a-Lago Planks", B.PLANKS);
defBlock("cobblestone", "Border Cobble", B.COBBLE);
defBlock("glass", "Trump Tower Glass", B.GLASS);
defBlock("wall_bricks", "The Wall (Bricks)", B.WALL_BRICKS);
defBlock("snow", "Combover Snow", B.SNOW);
defBlock("gold_block", "Trump Gold", B.GOLD_BLOCK);
defBlock("bigmac_block", "Big Mac Block", B.BIGMAC_BLOCK);
defBlock("covfefe_ore", "Covfefe Ore", B.COVFEFE_ORE);
defBlock("coal_ore", "Clean Coal Ore", B.COAL_ORE);
defBlock("steel_ore", "Steel Ore", B.STEEL_ORE);
defBlock("gem_ore", "Liberty Gem Ore", B.GEM_ORE);
defBlock("marble", "Mar-a-Lago Marble", B.MARBLE);
defBlock("red_hat", "Red Hat Block", B.RED_HAT);
defBlock("flag", "Old Glory", B.FLAG);
defBlock("truth_social", "Truth Social Block", B.TRUTH_SOCIAL);
defBlock("golden_throne", "Golden Throne", B.GOLDEN_THRONE);
defBlock("fake_news", "Fake News Screen", B.FAKE_NEWS);

// --- crafted / structural block items that map to existing blocks ---
// "Wall Gate" and "Mar-a-Lago Door" are flavor placeables; they place wall bricks /
// planks respectively (the integrator may swap in dedicated block ids later).
defBlock("wall_gate", "Wall Gate", B.WALL_BRICKS);
defBlock("door", "Mar-a-Lago Door", B.PLANKS);

// --- raw materials (mining / mob drops / smelting outputs) ---
defMaterial("covfefe", "Covfefe");
defMaterial("clean_coal", "Clean Coal");
defMaterial("steel_raw", "Raw Steel"); // smelt -> steel_ingot
defMaterial("steel_ingot", "Steel Ingot");
defMaterial("liberty_gem", "Liberty Gem");
defMaterial("gold", "Gold Nugget");
defMaterial("stick", "Liberty Stick");
defMaterial("sapling", "Covfefe Sapling");
// mob drops (names mirror mobs.js drop labels)
defMaterial("gunpowder", "Gunpowder");
defMaterial("gator_hide", "Gator Hide");
defMaterial("eagle_feather", "Eagle Feather");
defMaterial("horn", "Horn");
defMaterial("classified_doc", "Classified Doc");
defMaterial("golden_crown", "Golden Crown");

// --- food ---
defFood("big_mac", "Big Mac", 8, 12);
defFood("covfefe_drink", "Covfefe Boost", 3, 4); // optional fun buff item
defFood("bun", "Sesame Bun", 1, 1);
defFood("patty", "Beef Patty", 2, 3);

// --- tools (4 types × 4 material tiers) ---
// speed: how fast the tool mines its matching block type (higher = faster).
// durability: number of uses before breaking.
const TOOL_TIERS = [
  // [tierKey, prefix, tier, speed, durability]
  ["wood", "Liberty Wood", TIER.WOOD, 2, 60],
  ["steel", "Steel", TIER.STEEL, 4, 250],
  ["gold", "Trump Gold", TIER.GOLD, 8, 90], // gold = fast but fragile, MC-style
  ["gem", "Liberty Gem", TIER.GEM, 6, 800],
];
for (const [key, prefix, tier, speed, dur] of TOOL_TIERS) {
  defTool(`${key}_pickaxe`, `${prefix} Pickaxe`, "pickaxe", tier, speed, dur);
  defTool(`${key}_axe`, `${prefix} Axe`, "axe", tier, speed, dur);
  defTool(`${key}_shovel`, `${prefix} Shovel`, "shovel", tier, speed, dur);
  defTool(`${key}_sword`, `${prefix} Sword`, "sword", tier, speed, dur);
}

// ---------------------------------------------------------------------------
// Block metadata tables (hardness, best tool type, required tier, drop)
// ---------------------------------------------------------------------------
// hardness: base seconds to break by HAND with the *correct* tool concept removed.
//           Used by breakTime(); unbreakable blocks use Infinity.
// tool:     which tool TYPE mines it efficiently (null = no tool helps; hand-speed only).
// requiresTier: minimum tool tier required to drop anything (default 0 = hand ok).
const BLOCK_META = {
  [B.AIR]: { hardness: 0, tool: null },
  [B.GRASS]: { hardness: 0.6, tool: "shovel" },
  [B.DIRT]: { hardness: 0.5, tool: "shovel" },
  [B.STONE]: { hardness: 3.0, tool: "pickaxe", requiresTier: TIER.WOOD },
  [B.LOG]: { hardness: 1.5, tool: "axe" },
  [B.LEAVES]: { hardness: 0.3, tool: null },
  [B.SAND]: { hardness: 0.5, tool: "shovel" },
  [B.PLANKS]: { hardness: 1.5, tool: "axe" },
  [B.COBBLE]: { hardness: 3.0, tool: "pickaxe", requiresTier: TIER.WOOD },
  [B.GLASS]: { hardness: 0.4, tool: null },
  [B.WALL_BRICKS]: { hardness: 3.5, tool: "pickaxe", requiresTier: TIER.WOOD },
  [B.WATER]: { hardness: Infinity, tool: null },
  [B.SNOW]: { hardness: 0.4, tool: "shovel" },
  [B.GOLD_BLOCK]: { hardness: 3.0, tool: "pickaxe", requiresTier: TIER.STEEL },
  [B.BIGMAC_BLOCK]: { hardness: 0.8, tool: null },
  [B.COVFEFE_ORE]: { hardness: 4.0, tool: "pickaxe", requiresTier: TIER.WOOD },
  [B.COAL_ORE]: { hardness: 4.0, tool: "pickaxe", requiresTier: TIER.WOOD },
  [B.STEEL_ORE]: { hardness: 4.5, tool: "pickaxe", requiresTier: TIER.STEEL },
  [B.GEM_ORE]: { hardness: 5.0, tool: "pickaxe", requiresTier: TIER.STEEL },
  [B.MARBLE]: { hardness: 3.0, tool: "pickaxe", requiresTier: TIER.WOOD },
  [B.RED_HAT]: { hardness: 0.8, tool: null },
  [B.FLAG]: { hardness: 0.5, tool: null },
  [B.TRUTH_SOCIAL]: { hardness: 1.0, tool: null },
  [B.GOLDEN_THRONE]: { hardness: 3.0, tool: "pickaxe", requiresTier: TIER.STEEL },
  [B.FAKE_NEWS]: { hardness: 1.0, tool: null },
  [B.LAVA]: { hardness: Infinity, tool: null },
  [B.BEDROCK]: { hardness: Infinity, tool: null },
};

// requiresTier lookup (drops nothing below this tier). Derived from BLOCK_META.
function blockRequiredTier(blockId) {
  const m = BLOCK_META[blockId];
  return m && m.requiresTier ? m.requiresTier : TIER.HAND;
}

// ---------------------------------------------------------------------------
// 2. BLOCK DROPS
// ---------------------------------------------------------------------------
// What item a broken block yields. Returns { item, count } or null.
// Most blocks drop their own block-item; ores drop materials; some need a
// minimum pickaxe tier (return null if the tool is too weak / wrong type).

// Direct map blockId -> { item, count } for "drops material/itself" cases.
// Functions / random drops are handled specially in blockDrop().
const DROP_TABLE = {
  [B.GRASS]: { item: "dirt", count: 1 }, // grass tilled -> dirt
  [B.DIRT]: { item: "dirt", count: 1 },
  [B.STONE]: { item: "cobblestone", count: 1 }, // stone -> cobble
  [B.LOG]: { item: "log", count: 1 },
  [B.SAND]: { item: "sand", count: 1 },
  [B.PLANKS]: { item: "planks", count: 1 },
  [B.COBBLE]: { item: "cobblestone", count: 1 },
  [B.GLASS]: null, // glass shatters with no silk-touch
  [B.WALL_BRICKS]: { item: "wall_bricks", count: 1 },
  [B.SNOW]: { item: "snow", count: 1 },
  [B.GOLD_BLOCK]: { item: "gold", count: 9 }, // gold block -> 9 nuggets
  [B.BIGMAC_BLOCK]: { item: "bigmac_block", count: 1 },
  [B.COVFEFE_ORE]: { item: "covfefe", count: 1 },
  [B.COAL_ORE]: { item: "clean_coal", count: 1 },
  [B.STEEL_ORE]: { item: "steel_raw", count: 1 }, // needs smelting -> steel_ingot
  [B.GEM_ORE]: { item: "liberty_gem", count: 1 },
  [B.MARBLE]: { item: "marble", count: 1 },
  [B.RED_HAT]: { item: "red_hat", count: 1 },
  [B.FLAG]: { item: "flag", count: 1 },
  [B.TRUTH_SOCIAL]: { item: "truth_social", count: 1 },
  [B.GOLDEN_THRONE]: { item: "golden_throne", count: 1 },
  [B.FAKE_NEWS]: { item: "fake_news", count: 1 },
};

/**
 * What a broken block drops.
 * @param {number} blockId
 * @param {string|null} toolItemId  - the item id of the tool used (or null/hand)
 * @returns {{item:string, count:number}|null}
 */
export function blockDrop(blockId, toolItemId = null) {
  const meta = BLOCK_META[blockId];
  if (!meta) return null;
  // Unbreakable / fluid blocks never drop.
  if (blockId === B.BEDROCK || blockId === B.WATER || blockId === B.LAVA || blockId === B.AIR) {
    return null;
  }

  const tool = toolItemId ? ITEMS[toolItemId] : null;
  const toolTier = tool && tool.kind === "tool" ? tool.tier : TIER.HAND;

  // Tier gate: too weak a tool -> the block breaks but yields nothing.
  if (toolTier < blockRequiredTier(blockId)) return null;

  // Leaves: occasional sapling, usually nothing.
  if (blockId === B.LEAVES) {
    // ~10% sapling, otherwise nothing (deterministic-friendly: uses Math.random).
    return Math.random() < 0.1 ? { item: "sapling", count: 1 } : null;
  }

  const entry = DROP_TABLE[blockId];
  if (entry === undefined) return null;
  if (entry === null) return null;
  // Return a fresh object so callers can't mutate the table.
  return { item: entry.item, count: entry.count };
}

// ---------------------------------------------------------------------------
// 3. BREAK TIME
// ---------------------------------------------------------------------------
/**
 * Seconds to break a block, Minecraft-style.
 * - Right tool type + higher tier dramatically reduces time (÷ tool.speed).
 * - Wrong/absent tool mines at hand speed; stone-like blocks are very slow by hand.
 * - Bedrock / water / lava -> Infinity (unbreakable).
 * @param {number} blockId
 * @param {string|null} toolItemId
 * @returns {number} seconds (>0), or Infinity for unbreakable
 */
export function breakTime(blockId, toolItemId = null) {
  const meta = BLOCK_META[blockId];
  if (!meta) return 0.5; // unknown block: trivial fallback, never throw
  if (!isFinite(meta.hardness)) return Infinity;
  if (meta.hardness <= 0) return 0; // instant (e.g. air)

  const tool = toolItemId ? ITEMS[toolItemId] : null;
  const isTool = tool && tool.kind === "tool";
  const correctTool = isTool && meta.tool && tool.toolType === meta.tool;

  // Base time. Blocks that "need" a tool (pickaxe blocks like stone/ore) are
  // punishingly slow by hand to encourage tool use.
  let time = meta.hardness;

  if (correctTool) {
    // Correct tool type: divide by the tool's speed multiplier.
    time = meta.hardness / tool.speed;
  } else if (meta.tool === "pickaxe") {
    // Hard mineral block mined without a pickaxe: ~5x slower.
    time = meta.hardness * 5;
  } else if (meta.tool && isTool) {
    // Right idea (some tool) but wrong type: a mild speedup over bare hand.
    time = meta.hardness / Math.max(1, tool.speed * 0.4);
  } else {
    // No tool helps this block (tool:null) OR bare hand on a tool-block that
    // isn't a pickaxe block: just base hardness (hand speed).
    time = meta.hardness;
  }

  // Floor so nothing is literally instant unless hardness was 0.
  return Math.max(0.05, time);
}

// ---------------------------------------------------------------------------
// 4. CRAFTING
// ---------------------------------------------------------------------------
// Recipes are either:
//   - shaped:    { result, count, pattern:[9 of itemId|null] }   (3x3 row-major)
//   - shapeless: { result, count, shapeless:[itemId, ...] }
// Shaped recipes are matched with offset-normalization so a small pattern can
// sit anywhere in the 3x3 grid.

export const RECIPES = [
  // --- basics ---
  { result: "planks", count: 4, shapeless: ["log"] }, // 1 log -> 4 planks
  { result: "stick", count: 4, pattern: [null, "planks", null, null, "planks", null, null, null, null] }, // 2 planks stacked -> 4 sticks

  // --- wood tools (planks + sticks) ---
  {
    result: "wood_pickaxe", count: 1,
    pattern: ["planks", "planks", "planks", null, "stick", null, null, "stick", null],
  },
  {
    result: "wood_axe", count: 1,
    pattern: ["planks", "planks", null, "planks", "stick", null, null, "stick", null],
  },
  {
    result: "wood_shovel", count: 1,
    pattern: [null, "planks", null, null, "stick", null, null, "stick", null],
  },
  {
    result: "wood_sword", count: 1,
    pattern: [null, "planks", null, null, "planks", null, null, "stick", null],
  },

  // --- steel tools (steel ingots + sticks) ---
  {
    result: "steel_pickaxe", count: 1,
    pattern: ["steel_ingot", "steel_ingot", "steel_ingot", null, "stick", null, null, "stick", null],
  },
  {
    result: "steel_axe", count: 1,
    pattern: ["steel_ingot", "steel_ingot", null, "steel_ingot", "stick", null, null, "stick", null],
  },
  {
    result: "steel_shovel", count: 1,
    pattern: [null, "steel_ingot", null, null, "stick", null, null, "stick", null],
  },
  {
    result: "steel_sword", count: 1,
    pattern: [null, "steel_ingot", null, null, "steel_ingot", null, null, "stick", null],
  },

  // --- gold tools (gold nuggets + sticks) ---
  {
    result: "gold_pickaxe", count: 1,
    pattern: ["gold", "gold", "gold", null, "stick", null, null, "stick", null],
  },
  {
    result: "gold_axe", count: 1,
    pattern: ["gold", "gold", null, "gold", "stick", null, null, "stick", null],
  },
  {
    result: "gold_shovel", count: 1,
    pattern: [null, "gold", null, null, "stick", null, null, "stick", null],
  },
  {
    result: "gold_sword", count: 1,
    pattern: [null, "gold", null, null, "gold", null, null, "stick", null],
  },

  // --- liberty gem tools (gems + sticks) ---
  {
    result: "gem_pickaxe", count: 1,
    pattern: ["liberty_gem", "liberty_gem", "liberty_gem", null, "stick", null, null, "stick", null],
  },
  {
    result: "gem_axe", count: 1,
    pattern: ["liberty_gem", "liberty_gem", null, "liberty_gem", "stick", null, null, "stick", null],
  },
  {
    result: "gem_shovel", count: 1,
    pattern: [null, "liberty_gem", null, null, "stick", null, null, "stick", null],
  },
  {
    result: "gem_sword", count: 1,
    pattern: [null, "liberty_gem", null, null, "liberty_gem", null, null, "stick", null],
  },

  // --- structural / themed builds ---
  // 4 steel ingots in a 2x2 -> 4 The Wall bricks
  {
    result: "wall_bricks", count: 4,
    pattern: ["steel_ingot", "steel_ingot", null, "steel_ingot", "steel_ingot", null, null, null, null],
  },
  // 6 planks (2 wide x 3 tall) -> Mar-a-Lago Door
  {
    result: "door", count: 1,
    pattern: ["planks", "planks", null, "planks", "planks", null, "planks", "planks", null],
  },
  // 8 wall bricks ringed around an empty center -> Wall Gate
  {
    result: "wall_gate", count: 1,
    pattern: [
      "wall_bricks", "wall_bricks", "wall_bricks",
      "wall_bricks", null, "wall_bricks",
      "wall_bricks", "wall_bricks", "wall_bricks",
    ],
  },
  // 9 gold nuggets -> Golden Throne (item)
  {
    result: "golden_throne", count: 1,
    pattern: ["gold", "gold", "gold", "gold", "gold", "gold", "gold", "gold", "gold"],
  },
  // Big Mac: 2 buns + 1 patty (shapeless, fun)
  { result: "big_mac", count: 1, shapeless: ["bun", "bun", "patty"] },
  // Covfefe buff drink: 3 covfefe -> 1 boost (shapeless, optional)
  { result: "covfefe_drink", count: 1, shapeless: ["covfefe", "covfefe", "covfefe"] },
];

// --- shaped matching helpers ---

// Crop a 3x3 grid down to its non-null bounding box and return the trimmed
// pattern as a (w*h) flat array plus its width — so equal shapes compare equal
// regardless of where they sit in the grid.
function normalizeGrid(grid) {
  let minR = 3, maxR = -1, minC = 3, maxC = -1;
  for (let i = 0; i < 9; i++) {
    if (grid[i]) {
      const r = (i / 3) | 0, c = i % 3;
      if (r < minR) minR = r;
      if (r > maxR) maxR = r;
      if (c < minC) minC = c;
      if (c > maxC) maxC = c;
    }
  }
  if (maxR < 0) return { flat: [], w: 0, h: 0 }; // empty grid
  const w = maxC - minC + 1;
  const h = maxR - minR + 1;
  const flat = [];
  for (let r = minR; r <= maxR; r++) {
    for (let c = minC; c <= maxC; c++) {
      flat.push(grid[r * 3 + c] || null);
    }
  }
  return { flat, w, h };
}

function patternsEqual(a, b) {
  if (a.w !== b.w || a.h !== b.h) return false;
  for (let i = 0; i < a.flat.length; i++) {
    if (a.flat[i] !== b.flat[i]) return false;
  }
  return true;
}

// Build a sorted multiset string for shapeless comparison.
function multisetKey(items) {
  return items.filter(Boolean).slice().sort().join("|");
}

// Pre-normalize shaped recipes once at module load for speed.
const _shapedCache = RECIPES.map((r) =>
  r.pattern ? normalizeGrid(r.pattern) : null
);
const _shapelessCache = RECIPES.map((r) =>
  r.shapeless ? multisetKey(r.shapeless) : null
);

/**
 * Match a 3x3 crafting grid against RECIPES.
 * @param {Array<string|null>} grid - 9 entries, row-major (itemId or null)
 * @returns {{result:string, count:number}|null} first match, or null
 */
export function matchCrafting(grid) {
  if (!Array.isArray(grid) || grid.length !== 9) return null;
  const norm = normalizeGrid(grid);
  const allKey = multisetKey(grid);
  if (norm.h === 0 && !allKey) return null; // empty grid

  for (let i = 0; i < RECIPES.length; i++) {
    const recipe = RECIPES[i];
    if (recipe.shapeless) {
      if (_shapelessCache[i] === allKey) {
        return { result: recipe.result, count: recipe.count };
      }
    } else if (recipe.pattern) {
      if (patternsEqual(norm, _shapedCache[i])) {
        return { result: recipe.result, count: recipe.count };
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 5. INVENTORY
// ---------------------------------------------------------------------------
const MAIN_SLOTS = 36; // includes the 9 hotbar slots (indices 0..8)
const HOTBAR_SIZE = 9;

// XP curve tuning: level = floor(sqrt(xp) / DIVISOR).
const XP_DIVISOR = 4;

function maxStackFor(itemId) {
  const it = ITEMS[itemId];
  return it ? it.maxStack : 64;
}

export class Inventory {
  constructor() {
    /** @type {Array<{item:string,count:number}|null>} */
    this.slots = new Array(MAIN_SLOTS).fill(null);
    this._xp = 0;
  }

  /** First 9 slots = the hotbar. */
  get hotbar() {
    return this.slots.slice(0, HOTBAR_SIZE);
  }

  /**
   * Add items, stacking into existing matching slots first, then empty slots.
   * @returns {number} leftover count that did not fit.
   */
  add(itemId, count = 1) {
    if (!ITEMS[itemId]) return count; // unknown item -> nothing added
    let remaining = Math.max(0, Math.floor(count));
    if (remaining === 0) return 0;
    const max = maxStackFor(itemId);

    // Pass 1: top up existing stacks of the same item.
    for (let i = 0; i < this.slots.length && remaining > 0; i++) {
      const s = this.slots[i];
      if (s && s.item === itemId && s.count < max) {
        const space = max - s.count;
        const moved = Math.min(space, remaining);
        s.count += moved;
        remaining -= moved;
      }
    }
    // Pass 2: fill empty slots.
    for (let i = 0; i < this.slots.length && remaining > 0; i++) {
      if (this.slots[i] === null) {
        const moved = Math.min(max, remaining);
        this.slots[i] = { item: itemId, count: moved };
        remaining -= moved;
      }
    }
    return remaining; // > 0 means inventory was full
  }

  /**
   * Remove up to `count` from a specific slot.
   * @returns {number} how many were actually removed.
   */
  removeAt(slotIndex, count = 1) {
    if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= this.slots.length) return 0;
    const s = this.slots[slotIndex];
    if (!s) return 0;
    const removed = Math.min(s.count, Math.max(0, Math.floor(count)));
    s.count -= removed;
    if (s.count <= 0) this.slots[slotIndex] = null;
    return removed;
  }

  /** Total count of an item across the whole inventory. */
  count(itemId) {
    let total = 0;
    for (const s of this.slots) {
      if (s && s.item === itemId) total += s.count;
    }
    return total;
  }

  /**
   * Do we have at least these materials?
   * @param {Object<string,number>} map itemId -> required count
   */
  hasMaterials(map) {
    if (!map || typeof map !== "object") return false;
    for (const itemId of Object.keys(map)) {
      if (this.count(itemId) < map[itemId]) return false;
    }
    return true;
  }

  /**
   * Atomically consume materials. No-op + false if any are missing.
   * @param {Object<string,number>} map itemId -> count
   * @returns {boolean} success
   */
  consume(map) {
    if (!this.hasMaterials(map)) return false;
    for (const itemId of Object.keys(map)) {
      let need = map[itemId];
      for (let i = 0; i < this.slots.length && need > 0; i++) {
        const s = this.slots[i];
        if (s && s.item === itemId) {
          const take = Math.min(s.count, need);
          s.count -= take;
          need -= take;
          if (s.count <= 0) this.slots[i] = null;
        }
      }
    }
    return true;
  }

  // --- XP / leveling ---
  /** Add XP (clamped to >= 0). */
  addXP(n) {
    const amt = Number(n);
    if (!isFinite(amt) || amt <= 0) return;
    this._xp += amt;
  }
  get xp() {
    return this._xp;
  }
  get level() {
    return Math.floor(Math.sqrt(this._xp) / XP_DIVISOR);
  }
}
