// Procedurally drawn 16x16 texture atlas so the game ships with zero binary assets.
import * as THREE from "three";

export const TILE = 16; // pixels per tile
export const ATLAS_COLS = 8;
export const ATLAS_ROWS = 8;

// Tile indices into the atlas grid (col + row * ATLAS_COLS).
export const TILES = {
  grass_top: 0,
  grass_side: 1,
  dirt: 2,
  stone: 3,
  wood_top: 4,
  wood_side: 5,
  leaves: 6,
  sand: 7,
  planks: 8,
  cobblestone: 9,
  glass: 10,
  bricks: 11,
  water: 12,
  snow: 13,
  gold: 14,
  burger: 15,
  covfefe_ore: 16,
  coal_ore: 17,
  steel_ore: 18,
  gem_ore: 19,
  marble: 20,
  red_hat: 21,
  flag: 22,
  truth_social: 23,
  throne: 24,
  tv: 25,
  lava: 26,
  bedrock: 27,
};

// A small seeded RNG so the noisy textures look the same every run.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shade(hex, amt) {
  const r = Math.max(0, Math.min(255, (hex >> 16) + amt));
  const g = Math.max(0, Math.min(255, ((hex >> 8) & 255) + amt));
  const b = Math.max(0, Math.min(255, (hex & 255) + amt));
  return `rgb(${r},${g},${b})`;
}

// Fill a tile with a noisy speckled base color.
function speckle(ctx, ox, oy, base, variance, seed) {
  const rand = rng(seed);
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const amt = Math.floor((rand() - 0.5) * variance);
      ctx.fillStyle = shade(base, amt);
      ctx.fillRect(ox + x, oy + y, 1, 1);
    }
  }
}

let _atlasCanvas = null;

export function buildAtlasCanvas() {
  if (_atlasCanvas) return _atlasCanvas;
  const canvas = document.createElement("canvas");
  canvas.width = TILE * ATLAS_COLS;
  canvas.height = TILE * ATLAS_ROWS;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = false;

  const draw = (name, fn) => {
    const idx = TILES[name];
    const ox = (idx % ATLAS_COLS) * TILE;
    const oy = Math.floor(idx / ATLAS_COLS) * TILE;
    fn(ox, oy);
  };

  draw("grass_top", (ox, oy) => speckle(ctx, ox, oy, 0x4a8f3a, 40, 1));
  draw("dirt", (ox, oy) => speckle(ctx, ox, oy, 0x8a6440, 30, 2));
  draw("grass_side", (ox, oy) => {
    speckle(ctx, ox, oy, 0x8a6440, 30, 2);
    // green grass lip across the top few rows
    const rand = rng(3);
    for (let x = 0; x < TILE; x++) {
      const h = 3 + Math.floor(rand() * 3);
      for (let y = 0; y < h; y++) {
        ctx.fillStyle = shade(0x4a8f3a, Math.floor((rand() - 0.5) * 40));
        ctx.fillRect(ox + x, oy + y, 1, 1);
      }
    }
  });
  draw("stone", (ox, oy) => speckle(ctx, ox, oy, 0x808080, 26, 4));
  draw("cobblestone", (ox, oy) => {
    speckle(ctx, ox, oy, 0x707070, 36, 5);
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    for (const [cx, cy] of [[0, 0], [8, 0], [4, 5], [0, 10], [9, 10]]) {
      ctx.strokeStyle = "rgba(40,40,40,0.8)";
      ctx.strokeRect(ox + cx + 0.5, oy + cy + 0.5, 6, 4);
    }
  });
  draw("wood_top", (ox, oy) => {
    speckle(ctx, ox, oy, 0xa9824f, 18, 6);
    ctx.strokeStyle = "rgba(90,60,30,0.7)";
    for (let r = 6; r > 0; r -= 2) {
      ctx.beginPath();
      ctx.arc(ox + 8, oy + 8, r, 0, Math.PI * 2);
      ctx.stroke();
    }
  });
  draw("wood_side", (ox, oy) => {
    speckle(ctx, ox, oy, 0x6e4f2a, 16, 7);
    ctx.fillStyle = "rgba(50,32,16,0.6)";
    for (let x = 2; x < TILE; x += 5) ctx.fillRect(ox + x, oy, 1, TILE);
  });
  draw("leaves", (ox, oy) => {
    speckle(ctx, ox, oy, 0x3f7a2e, 50, 8);
    const rand = rng(9);
    ctx.fillStyle = "rgba(0,0,0,0.25)";
    for (let i = 0; i < 30; i++) {
      ctx.fillRect(ox + Math.floor(rand() * TILE), oy + Math.floor(rand() * TILE), 1, 1);
    }
  });
  draw("sand", (ox, oy) => speckle(ctx, ox, oy, 0xd9cf8f, 18, 10));
  draw("planks", (ox, oy) => {
    speckle(ctx, ox, oy, 0xb08a4f, 16, 11);
    ctx.fillStyle = "rgba(60,40,20,0.6)";
    for (let y = 0; y < TILE; y += 4) ctx.fillRect(ox, oy + y, TILE, 1);
    ctx.fillRect(ox + 8, oy, 1, 4);
    ctx.fillRect(ox + 4, oy + 4, 1, 4);
    ctx.fillRect(ox + 12, oy + 8, 1, 4);
    ctx.fillRect(ox + 6, oy + 12, 1, 4);
  });
  draw("glass", (ox, oy) => {
    ctx.clearRect(ox, oy, TILE, TILE);
    ctx.fillStyle = "rgba(180,220,235,0.25)";
    ctx.fillRect(ox, oy, TILE, TILE);
    ctx.strokeStyle = "rgba(200,235,245,0.9)";
    ctx.strokeRect(ox + 0.5, oy + 0.5, TILE - 1, TILE - 1);
    ctx.beginPath();
    ctx.moveTo(ox + 3, oy + 12);
    ctx.lineTo(ox + 10, oy + 3);
    ctx.stroke();
  });
  draw("bricks", (ox, oy) => {
    speckle(ctx, ox, oy, 0x9c4a3a, 20, 12);
    ctx.strokeStyle = "rgba(220,220,220,0.5)";
    for (let y = 0; y < TILE; y += 4) {
      ctx.beginPath();
      ctx.moveTo(ox, oy + y + 0.5);
      ctx.lineTo(ox + TILE, oy + y + 0.5);
      ctx.stroke();
    }
    let offset = 0;
    for (let y = 0; y < TILE; y += 4) {
      for (let x = (offset ? 4 : 0); x < TILE; x += 8) {
        ctx.beginPath();
        ctx.moveTo(ox + x + 0.5, oy + y);
        ctx.lineTo(ox + x + 0.5, oy + y + 4);
        ctx.stroke();
      }
      offset ^= 1;
    }
  });
  draw("water", (ox, oy) => {
    ctx.fillStyle = "rgba(50,110,200,0.7)";
    ctx.fillRect(ox, oy, TILE, TILE);
    speckle(ctx, ox, oy, 0x3a78d0, 14, 14);
    ctx.globalAlpha = 0.7;
  });
  draw("snow", (ox, oy) => speckle(ctx, ox, oy, 0xeef2f6, 10, 15));
  // Trump Gold — solid gold bullion block.
  draw("gold", (ox, oy) => {
    speckle(ctx, ox, oy, 0xe7c14a, 22, 16);
    ctx.strokeStyle = "rgba(255,245,180,0.9)";
    ctx.strokeRect(ox + 1.5, oy + 1.5, TILE - 3, TILE - 3);
    ctx.fillStyle = "rgba(255,255,210,0.85)";
    ctx.fillRect(ox + 3, oy + 3, 3, 1); // sparkle
    ctx.fillStyle = "rgba(150,110,20,0.5)";
    ctx.fillRect(ox + 2, oy + TILE - 3, TILE - 4, 1);
  });
  // Big Mac / freedom burger block.
  draw("burger", (ox, oy) => {
    ctx.fillStyle = "#caa24a"; ctx.fillRect(ox, oy, TILE, 5);          // top bun
    ctx.fillStyle = "#3f8f2e"; ctx.fillRect(ox, oy + 5, TILE, 2);      // lettuce
    ctx.fillStyle = "#7a2b1f"; ctx.fillRect(ox, oy + 7, TILE, 4);      // patty
    ctx.fillStyle = "#e7b53a"; ctx.fillRect(ox, oy + 11, TILE, 2);     // cheese
    ctx.fillStyle = "#b0822f"; ctx.fillRect(ox, oy + 13, TILE, 3);     // bottom bun
    const rand = rng(17);
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    for (let i = 0; i < 5; i++) ctx.fillRect(ox + Math.floor(rand() * TILE), oy + Math.floor(rand() * 4), 1, 1);
  });

  // ---- Ore blocks: stone base + colored specks ----
  const oreBlobs = (ox, oy, color, blobs, seed) => {
    const rand = rng(seed);
    ctx.fillStyle = color;
    for (let i = 0; i < blobs; i++) {
      const x = 2 + Math.floor(rand() * (TILE - 4));
      const y = 2 + Math.floor(rand() * (TILE - 4));
      const s = 1 + Math.floor(rand() * 2);
      ctx.fillRect(ox + x, oy + y, s, s);
      ctx.fillRect(ox + x + 1, oy + y + 1, 1, 1);
    }
  };
  draw("covfefe_ore", (ox, oy) => { speckle(ctx, ox, oy, 0x808080, 26, 4); oreBlobs(ox, oy, "#6b4a26", 7, 30); });
  draw("coal_ore", (ox, oy) => { speckle(ctx, ox, oy, 0x808080, 26, 4); oreBlobs(ox, oy, "#1a1a1a", 8, 31); });
  draw("steel_ore", (ox, oy) => { speckle(ctx, ox, oy, 0x808080, 26, 4); oreBlobs(ox, oy, "#d8d8e0", 7, 32); });
  draw("gem_ore", (ox, oy) => { speckle(ctx, ox, oy, 0x808080, 26, 4); oreBlobs(ox, oy, "#39d6e0", 7, 33); });
  draw("marble", (ox, oy) => {
    speckle(ctx, ox, oy, 0xf0ece0, 8, 40);
    ctx.strokeStyle = "rgba(200,180,120,0.5)";
    const rand = rng(41);
    for (let i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.moveTo(ox + rand() * TILE, oy);
      ctx.lineTo(ox + rand() * TILE, oy + TILE);
      ctx.stroke();
    }
  });
  draw("red_hat", (ox, oy) => {
    ctx.fillStyle = "#b22234"; ctx.fillRect(ox, oy, TILE, TILE);
    ctx.fillStyle = "#7a0f1d"; ctx.fillRect(ox, oy + 11, TILE, 2); // brim shadow
    ctx.fillStyle = "#ffffff"; ctx.font = "bold 7px sans-serif"; ctx.textBaseline = "top";
    ctx.fillText("MAGA", ox + 1, oy + 4);
  });
  draw("flag", (ox, oy) => {
    for (let i = 0; i < 7; i++) {
      ctx.fillStyle = i % 2 === 0 ? "#b22234" : "#ffffff";
      ctx.fillRect(ox, oy + i * 2 + 2, TILE, 2);
    }
    ctx.fillStyle = "#1f3a93"; ctx.fillRect(ox, oy + 2, 7, 7);
    ctx.fillStyle = "#fff";
    const rand = rng(50);
    for (let i = 0; i < 6; i++) ctx.fillRect(ox + 1 + Math.floor(rand() * 5), oy + 3 + Math.floor(rand() * 5), 1, 1);
  });
  draw("truth_social", (ox, oy) => {
    ctx.fillStyle = "#0d1b3e"; ctx.fillRect(ox, oy, TILE, TILE);
    ctx.fillStyle = "#5b8def"; ctx.font = "bold 13px Georgia, serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText("T", ox + TILE / 2, oy + TILE / 2 + 1);
    ctx.textAlign = "start";
  });
  draw("throne", (ox, oy) => {
    speckle(ctx, ox, oy, 0xe7c14a, 16, 60);
    ctx.fillStyle = "#7a5e10"; ctx.fillRect(ox + 2, oy + 6, TILE - 4, 2);
    ctx.fillStyle = "#b22234"; ctx.fillRect(ox + 4, oy + 8, TILE - 8, 5); // velvet cushion
    ctx.strokeStyle = "rgba(255,250,200,0.8)"; ctx.strokeRect(ox + 1.5, oy + 1.5, TILE - 3, TILE - 3);
  });
  draw("tv", (ox, oy) => {
    ctx.fillStyle = "#111"; ctx.fillRect(ox, oy, TILE, TILE);
    const rand = rng(70);
    for (let y = 2; y < TILE - 2; y++)
      for (let x = 2; x < TILE - 2; x++) {
        const v = Math.floor(rand() * 200);
        ctx.fillStyle = `rgb(${v},${v},${v})`;
        ctx.fillRect(ox + x, oy + y, 1, 1);
      }
    ctx.fillStyle = "#b22234"; ctx.fillRect(ox + 2, oy + TILE - 5, TILE - 4, 3); // news ticker
  });
  draw("lava", (ox, oy) => {
    speckle(ctx, ox, oy, 0xff7714, 50, 80);
    ctx.fillStyle = "rgba(255,230,80,0.8)";
    const rand = rng(81);
    for (let i = 0; i < 8; i++) ctx.fillRect(ox + Math.floor(rand() * TILE), oy + Math.floor(rand() * TILE), 2, 1);
  });
  draw("bedrock", (ox, oy) => { speckle(ctx, ox, oy, 0x3a3a3a, 40, 90); oreBlobs(ox, oy, "#1a1a1a", 10, 91); });

  _atlasCanvas = canvas;
  return canvas;
}

export function buildAtlasTexture() {
  const texture = new THREE.CanvasTexture(buildAtlasCanvas());
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

// Render a single atlas tile into a target canvas — used for HUD/inventory icons.
export function drawTileIcon(targetCanvas, tileIndex) {
  const atlas = buildAtlasCanvas();
  const ctx = targetCanvas.getContext("2d");
  ctx.imageSmoothingEnabled = false;
  const col = tileIndex % ATLAS_COLS;
  const row = Math.floor(tileIndex / ATLAS_COLS);
  ctx.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
  ctx.drawImage(
    atlas, col * TILE, row * TILE, TILE, TILE,
    0, 0, targetCanvas.width, targetCanvas.height
  );
}

// UV rectangle for a given tile, with a tiny inset to avoid atlas bleeding.
export function tileUV(tileIndex) {
  const col = tileIndex % ATLAS_COLS;
  const row = Math.floor(tileIndex / ATLAS_COLS);
  const pad = 0.001;
  const u0 = col / ATLAS_COLS + pad;
  const v0 = 1 - (row + 1) / ATLAS_ROWS + pad;
  const u1 = (col + 1) / ATLAS_COLS - pad;
  const v1 = 1 - row / ATLAS_ROWS - pad;
  return { u0, v0, u1, v1 };
}
