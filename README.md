# MAGACraft 🇺🇸⛏️

**Make Voxels Great Again** — a browser-based, peer-to-peer multiplayer Minecraft-style
voxel sandbox with an (intentionally cheesy) Trump/MAGA theme. No build step, no game
server, no downloads. Just open `index.html`.

## Run it

It's pure static files using ES modules + an importmap, so it needs to be served over HTTP
(not opened as a `file://` URL). From this folder:

```bash
# any static server works — pick one
python3 -m http.server 8080
#   or:  npx serve .
```

Then open <http://localhost:8080>.

> Three.js and PeerJS load from a CDN (unpkg), so the page needs internet access the first
> time. Everything else is generated locally — terrain, textures, sounds, and mob models are
> all procedural, so there are **zero binary assets** in this repo.

## Multiplayer (peer-to-peer)

- Click **Host a Rally** to generate a 5-letter rally code. Share it.
- Friends click **Join Rally**, type the code, and connect **directly to you** over WebRTC.
- There's no central game server — only PeerJS's free signaling broker introduces peers.
  The host is the source of truth for the world seed and block edits and relays movement,
  edits, and chat between everyone (star topology).
- Everyone shares one world, sees each other move (with a little red MAGA cap), and block
  edits + chat sync live.

## Controls

| Input | Action |
|---|---|
| `WASD` | Move |
| `Space` | Jump (hold to ascend while flying) |
| `Shift` | Sprint |
| Mouse | Look (click the canvas to lock the pointer) |
| Left click | Mine a block / attack a mob |
| Right click | Place a block / eat (when holding a Big Mac Block) |
| `1`–`9`, scroll | Select hotbar slot |
| `E` | Open the build palette / crafting |
| `F` | Toggle fly mode |
| `T` | Chat |

## Features

- **Voxel engine** — chunked terrain with face-culled meshing, DDA voxel raycasting for
  block break/place, and a procedural texture atlas (drawn on a canvas at runtime).
- **Procedural world** — Perlin/fBm terrain with a swamp water level, beaches, snowy peaks,
  scattered trees, a brick **border wall** around the whole map, and a gaudy gold-and-glass
  **Trump Tower** at spawn.
- **Survival** — health + hunger, starvation damage, eating to heal, death & respawn.
- **Themed mobs** — Sleepy Joe (zombie), Fake News Creeper (explodes), Deep State Agent,
  Swamp Gator (neutral), RINO (flees), and a friendly Bald Eagle.
- **Day/night cycle** — orbiting sun & moon, star field, drifting clouds, dynamic lighting
  and fog.
- **Procedural audio** — all SFX and a patriotic chiptune music bed synthesized with the
  Web Audio API.
- **Particles** — block-break bursts and mob-death puffs.

## MAGA-themed block palette

| Block | What it really is |
|---|---|
| Patriot Grass | grass |
| Swamp Dirt | dirt |
| Deep State Stone | stone |
| Liberty Log | wood |
| Covfefe Leaves | leaves |
| Bedminster Sand | sand |
| Mar-a-Lago Planks | planks |
| Border Cobble | cobblestone |
| Trump Tower Glass | glass |
| The Wall (Bricks) | bricks |
| Swamp Water | water |
| Combover Snow | snow |
| Trump Gold | gold block |
| Big Mac Block | edible food block |

## Project layout

| File | Purpose |
|---|---|
| `index.html` / `styles.css` | Shell + HUD/menu UI |
| `src/main.js` | Boot, game loop, HUD, inventory, survival, multiplayer wiring |
| `src/world.js` | Voxel world: terrain gen, meshing, raycast, block registry |
| `src/player.js` | First-person controller + physics/collision |
| `src/net.js` | PeerJS WebRTC P2P (star topology) |
| `src/mobs.js` | Themed mobs + AI + combat |
| `src/sky.js` | Day/night cycle, sun/moon, stars, clouds, fog |
| `src/particles.js` | Break/death particle bursts |
| `src/sound.js` | Procedural Web Audio SFX + music |
| `src/textures.js` | Procedural texture atlas + HUD icons |
| `src/noise.js` | Seedable Perlin/fBm noise |

*Parody. Not affiliated with anyone. Built for fun.*
