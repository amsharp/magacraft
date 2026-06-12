// MAGACraft — integration layer: boot menu, render loop, HUD, survival inventory,
// crafting, hold-to-mine, day/night, mob combat + drops, viewmodel, and P2P multiplayer.
import * as THREE from "three";
import { World, BLOCKS, AIR, LAVA, BEDROCK } from "./world.js";
import { Player } from "./player.js";
import { Net } from "./net.js";
import Sound from "./sound.js";
import { Particles } from "./particles.js";
import { Sky } from "./sky.js";
import { MobManager } from "./mobs.js";
import { ViewModel } from "./viewmodel.js";
import { drawTileIcon } from "./textures.js";
import { Inventory, ITEMS, blockDrop, breakTime, RECIPES, matchCrafting } from "./inventory.js";
import { MenuShow } from "./menushow.js";
import { Weapons, WEAPONS } from "./weapons.js";
import { Zombies } from "./zombies.js";
import { buildNacht } from "./nacht.js";
import { CABINET, makeCabinetAvatar, cabinetMember, cabinetCount, drawMemberFace } from "./cabinet.js";

// ---------- Config ----------
const WORLD_CHUNKS = 8;
const WORLD_HEIGHT = 64;
const DAY_LENGTH = 600;        // seconds per full day/night cycle
const MOVE_SEND_HZ = 14;
const REACH = 7;

// ---------- Globals ----------
let renderer, scene, camera;
let world = null, player = null, sky = null, particles = null, mobs = null, viewmodel = null;
let net = null;
const remotePlayers = new Map();
let highlight = null;

let running = false;
let timeOfDay = 0.28;
let lastT = performance.now();
let moveAccum = 0, stepAccum = 0;

// Survival
let health = 20, hunger = 20, hungerTimer = 0, regenTimer = 0, hurtCooldown = 0;
let dead = false;
let wallBlocks = 0;

// Inventory / crafting
let inventory = null;
let selectedSlot = 0;
const craftGrid = new Array(9).fill(null);
let cursorStack = null;

// Mining
let mouseDownLeft = false;
let mining = null; // { x,y,z, progress, total }

// Mode + menu showpiece + character
let gameMode = "sandbox";          // "sandbox" | "zombies"
let selectedMember = 0;            // cabinet character index
let menuShow = null;
let menuMusicStarted = false;

// Zombies mode
let weapons = null, zombies = null, nachtMeta = null, zLantern = null;
let zPoints = 0;                   // local player's points
let zHealth = 100, zHurtCd = 0;
let zDowned = false, zBleedout = 0, zGameOver = false;
let zPromptAction = null;          // pending interaction { kind, ... }
let snapAccum = 0;
let boxUses = 0;                   // mystery box uses before it can relocate
let boxPos = null;                 // current mystery box position
const peerPoints = new Map();      // host: peerId -> points (co-op)
const peerAlive = new Map();       // host: peerId -> alive bool
const openedDebris = new Set();    // ids of cleared debris

// Block -> item lookup (built from ITEMS)
const blockToItem = new Map();
for (const id in ITEMS) { const it = ITEMS[id]; if (it.kind === "block") if (!blockToItem.has(it.block)) blockToItem.set(it.block, id); }

const $ = (id) => document.getElementById(id);
const menu = $("menu"), hud = $("hud"), inventoryEl = $("inventory");

// ============================================================
//  Menu / boot
// ============================================================
function randomName() {
  const a = ["Big", "Patriot", "Eagle", "Freedom", "Maga", "Don", "Liberty", "Covfefe"];
  const b = ["Don", "47", "Patriot", "Builder", "76", "1776", "Gold"];
  return a[(Math.random() * a.length) | 0] + b[(Math.random() * b.length) | 0];
}
function initMenu() {
  $("nameInput").value = randomName();
  $("btnSolo").onclick = startSolo;
  $("btnHost").onclick = startHost;
  $("btnJoin").onclick = startJoin;
  $("codeInput").addEventListener("keydown", (e) => { if (e.key === "Enter") startJoin(); });

  // Mode toggle
  $("modeBuild").onclick = () => setMode("sandbox");
  $("modeZombies").onclick = () => setMode("zombies");
  // Character picker
  selectedMember = Math.floor(Math.random() * cabinetCount());
  $("charPrev").onclick = () => cycleChar(-1);
  $("charNext").onclick = () => cycleChar(1);
  renderCharPreview();

  // Trump dancer + keygen music (music starts on first interaction for autoplay rules)
  try {
    menuShow = new MenuShow($("dancer"));
    // Play the user-supplied YMCA track if present; the dance syncs to it.
    if (menuShow.setTrack) menuShow.setTrack("assets/ymca.mp3", 127);
    menuShow.start();
  } catch (e) { console.warn("menu show failed", e); }
  const kickMusic = () => {
    if (menuMusicStarted || !menuShow) return;
    menuMusicStarted = true;
    try { menuShow.startMusic(); } catch (_e) {}
  };
  window.addEventListener("pointerdown", kickMusic, { once: true });
  window.addEventListener("keydown", kickMusic, { once: true });

  setupThree();
}

function setMode(mode) {
  gameMode = mode;
  $("modeBuild").classList.toggle("active", mode === "sandbox");
  $("modeZombies").classList.toggle("active", mode === "zombies");
  $("tag") && null;
}
function cycleChar(d) {
  selectedMember = (selectedMember + d + cabinetCount()) % cabinetCount();
  renderCharPreview();
  if (menuShow && menuMusicStarted) try { /* keep groove */ } catch (_e) {}
}
function renderCharPreview() {
  const m = CABINET[selectedMember];
  $("charName").textContent = m ? m.name : "Patriot";
  try { drawMemberFace($("charFace"), selectedMember); }
  catch (_e) { const ctx = $("charFace").getContext("2d"); ctx.fillStyle = "#888"; ctx.fillRect(0, 0, 128, 128); }
}
function playerName() { return ($("nameInput").value || "Patriot").slice(0, 16); }
function menuStatus(m) { $("menuStatus").textContent = m || ""; }

function startSolo() { net = null; startGame((Math.random() * 1e9) | 0, [], gameMode); }

function startHost() {
  menuStatus("Opening the rally…");
  net = new Net(); wireNet();
  const seed = (Math.random() * 1e9) | 0;
  net.onReady = (code) => {
    showRoom(code); startGame(seed, [], gameMode);
    toast("Rally open! Share code " + code + " with friends.");
  };
  net.host(seed, playerName(), selectedMember, gameMode);
}
function startJoin() {
  const code = $("codeInput").value.trim().toUpperCase();
  if (code.length < 3) { menuStatus("Enter a rally code first."); return; }
  menuStatus("Connecting to rally " + code + "…");
  net = new Net(); wireNet();
  net.onWorldInit = (seed, edits, mode) => { showRoom(code); startGame(seed, edits, mode || "sandbox"); toast("Joined the rally!"); };
  net.join(code, playerName(), selectedMember);
}
function showRoom(code) { const b = $("roomBadge"); b.textContent = "RALLY: " + code; b.classList.remove("hidden"); }

function wireNet() {
  net.onError = (m) => { menuStatus(m); toast(m); };
  net.onPeerJoin = (id, name, member) => { addRemote(id, name, member); updatePeerBadge(); chat("•", name + " joined the rally"); };
  net.onPeerLeave = (id) => { removeRemote(id); peerPoints.delete(id); updatePeerBadge(); };
  net.onMove = (id, t) => { const r = remotePlayers.get(id); if (r) r.setTarget(t); };
  net.onRemoteBlock = (x, y, z, id) => {
    if (!world) return;
    world.setBlock(x, y, z, id);
    if (particles) particles.burst(new THREE.Vector3(x + 0.5, y + 0.5, z + 0.5), iconColor(id), 8);
  };
  net.onChat = (name, text) => chat(name, text);
  net.onGame = (fromId, d) => onGameMessage(fromId, d);
}
function updatePeerBadge() {
  const c = net ? net.playerCount : 1;
  $("peerBadge").textContent = c > 1 ? `${c} patriots` : "Solo";
}

// ============================================================
//  Three.js
// ============================================================
function setupThree() {
  const canvas = $("game");
  renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 1000);
  window.addEventListener("resize", onResize);
}
function onResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
}

// ============================================================
//  Game start
// ============================================================
function startGame(seed, edits, mode = "sandbox") {
  if (running) return;
  gameMode = mode;
  Sound.init();
  if (menuShow) { try { menuShow.stop(); } catch (_e) {} menuShow = null; }

  world = new World(seed, WORLD_CHUNKS, WORLD_HEIGHT);
  for (const e of edits) world.setRaw(e.x, e.y, e.z, e.id);

  sky = new Sky(scene, renderer);
  particles = new Particles(scene);

  if (mode === "zombies") startZombies(seed);
  else startSandbox(seed, edits);

  setupInput();
  menu.classList.add("hidden");
  updatePeerBadge();

  running = true;
  lastT = performance.now();
  requestAnimationFrame(loop);
  exposeDebug();
}

function startSandbox(seed, edits) {
  world.buildAllChunks(scene);
  mobs = new MobManager(world, scene);
  if (mobs.setCamera) mobs.setCamera(camera);
  if (mobs.setDropCallback) mobs.setDropCallback(onMobDrop);
  viewmodel = new ViewModel(renderer, scene);

  const sx = Math.floor(world.SX / 2) + 7, sz = Math.floor(world.SZ / 2) + 7;
  player = new Player(world, camera, new THREE.Vector3(sx + 0.5, world.surfaceHeight(sx, sz) + 2, sz + 0.5));

  const edgesGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.004, 1.004, 1.004));
  highlight = new THREE.LineSegments(edgesGeo, new THREE.LineBasicMaterial({ color: 0x111111 }));
  highlight.visible = false;
  scene.add(highlight);

  inventory = new Inventory();
  giveStarterKit();
  buildHotbar();
  buildInventoryUI();
  renderVitals();
  updateXP();
  startNewsTicker();

  hud.classList.remove("hidden");
  Sound.startMusic();
  toast("Left-click: mine (hold) · Right-click: build/eat · E: inventory & crafting · F: fly");
}

// Debug/screenshot hook: teleport the camera and frame landmarks without pointer lock.
function exposeDebug() {
  window.MAGACRAFT = {
    faceFrom(x, y, z, tx, ty, tz) {
      player.pos.set(x, y, z);
      const dx = tx - x, dy = ty - y, dz = tz - z;
      const len = Math.hypot(dx, dy, dz) || 1;
      player.pitch = Math.asin(Math.max(-1, Math.min(1, dy / len)));
      player.yaw = Math.atan2(-dx / len, -dz / len);
      player.vel.set(0, 0, 0); player.syncCamera();
    },
    setTime(t) { timeOfDay = t; if (sky) sky.update(t); },
    surface: (x, z) => world.surfaceHeight(x, z),
    tower: () => world.towerBase,
    dims: () => ({ SX: world.SX, SY: world.SY, SZ: world.SZ }),
    mode: () => gameMode,
    meta: () => nachtMeta,
    getBlock: (x, y, z) => world.get(x, y, z),
    setBlock: (x, y, z, id) => world.setBlock(x, y, z, id),
    spawnZombies: (n) => { if (zombies && zombies.isHost) for (let i = 0; i < (n || 6); i++) zombies.spawnOne(); },
  };
}

// ============================================================
//  ZOMBIES MODE — "Nacht der Establishment"
// ============================================================
let reviveProg = 0;
function localId() { return net ? net.localId : "solo"; }
function isHostMode() { return !net || net.isHost; }
function isSolo() { return !net; }
function wname(id) { return WEAPONS[id] ? WEAPONS[id].name : id; }

function startZombies(seed) {
  nachtMeta = buildNacht(world);
  world.buildAllChunks(scene);
  boxPos = nachtMeta.mysteryBox;
  timeOfDay = 0.02; // perpetual night

  weapons = new Weapons(renderer);
  weapons.giveWeapon("m1911");

  const sp = nachtMeta.playerSpawn;
  player = new Player(world, camera, new THREE.Vector3(sp.x + 0.5, sp.y, sp.z + 0.5));

  // Dim moonlit ambient + a warm lantern that follows the player (visibility + WAW mood).
  scene.add(new THREE.AmbientLight(0x5a6a8a, 0.6));
  zLantern = new THREE.PointLight(0xffc890, 1.5, 28, 1.5);
  scene.add(zLantern);

  zombies = new Zombies(world, scene, nachtMeta, { isHost: isHostMode() });
  zombies.onWorldEdit = (x, y, z, id) => { if (net) net.sendBlock(x, y, z, id); };
  zombies.onRoundChange = (r) => showRoundBanner(r);
  zombies.onSound = (n) => Sound.play(n);
  zombies.onPlayerDamage = (id, amt) => hostDamagePlayer(id, amt);
  zombies.onPointsAward = (id, n) => hostAwardPoints(id, n);
  zombies.onPowerup = (type, byId) => { showPowerupBanner(type); };
  zombies.onMaxAmmo = (byId) => hostMaxAmmo(byId);

  zPoints = 500; zHealth = 100; zDowned = false; zGameOver = false; reviveProg = 0;
  peerPoints.set(localId(), 500);

  $("zhud").classList.remove("hidden");
  hud.classList.add("hidden");
  updateZHud();

  if (isHostMode()) zombies.start();
  toast("Survive! Left-click shoot · R reload · E buy/interact · Q swap gun");
}

// ---- Points + damage (host authoritative for co-op) ----
function hostAwardPoints(id, n) {
  if (id === localId()) { zPoints += n; peerPoints.set(id, zPoints); updateZHud(); Sound.play("point"); }
  else { peerPoints.set(id, (peerPoints.get(id) || 0) + n); if (net) net.sendGame({ k: "pts", id, set: peerPoints.get(id) }); }
}
function spend(n) { zPoints = Math.max(0, zPoints - n); peerPoints.set(localId(), zPoints); updateZHud(); }
function deny() { Sound.play("deny"); }

function hostDamagePlayer(id, amt) {
  if (id === localId()) zApplyDamage(amt);
  else if (net) net.sendGame({ k: "dmg", id, amt });
}
function hostMaxAmmo() { if (net) net.sendGame({ k: "maxammo", id: "all" }); maxAmmoLocal(); }
function maxAmmoLocal() {
  if (!weapons) return;
  const ids = weapons.carriedIds ? weapons.carriedIds : [weapons.currentId];
  for (const id of ids) weapons.giveWeapon(id);
  showPowerupBanner("maxammo");
}

function zApplyDamage(amt) {
  if (zDowned || zGameOver) return;
  zHealth = Math.max(0, zHealth - amt); zHurtCd = 0;
  Sound.play("hurt"); flashDamage();
  if (zHealth <= 0) goDown();
}
function goDown() {
  if (isSolo()) { showGameOver(); return; }
  zDowned = true; zBleedout = 30; reviveProg = 0; Sound.play("downed");
  if (net && !net.isHost) net.sendGame({ k: "down" });
  setZBanner("DOWNED", "Hold on for a revive…");
}
function tickDowned(dt) {
  zBleedout -= dt;
  let nearMate = false;
  for (const r of remotePlayers.values()) {
    const dx = r.render.x - player.pos.x, dy = r.render.y - player.pos.y, dz = r.render.z - player.pos.z;
    if (dx * dx + dy * dy + dz * dz < 6.25) { nearMate = true; break; }
  }
  if (nearMate) { reviveProg += dt; if (reviveProg > 3) zRevive(); } else reviveProg = 0;
  if (zBleedout <= 0) showGameOver();
}
function zRevive() {
  zDowned = false; zHealth = 100; reviveProg = 0; Sound.play("revive");
  $("zBanner").classList.add("hidden");
  if (net && !net.isHost) net.sendGame({ k: "revived" });
}
function showGameOver() {
  zGameOver = true; zDowned = false; Sound.play("round_end");
  setZBanner("GAME OVER", "You reached Round " + (zombies ? zombies.round : 1) + " — reloading…");
  try { document.exitPointerLock(); } catch (_e) {}
  setTimeout(() => location.reload(), 6500);
}

// ---- Shooting ----
function doShot(shot) {
  const origin = camera.position.clone();
  const fwd = new THREE.Vector3(); camera.getWorldDirection(fwd);
  for (let i = 0; i < (shot.pellets || 1); i++) {
    const dir = spreadDir(fwd, shot.spreadRad || 0);
    if (isHostMode()) zombies.hitscan(localId(), origin, dir, { damage: shot.damage, range: shot.range, headshotMult: shot.headshotMult });
    else net.sendGame({ k: "shoot", o: [origin.x, origin.y, origin.z], d: [dir.x, dir.y, dir.z], dmg: shot.damage, range: shot.range, hs: shot.headshotMult });
  }
}
function spreadDir(fwd, rad) {
  if (!rad) return fwd.clone();
  return fwd.clone().add(new THREE.Vector3((Math.random() - 0.5) * rad * 2, (Math.random() - 0.5) * rad * 2, (Math.random() - 0.5) * rad * 2)).normalize();
}

function buildPlayersMap() {
  const m = new Map();
  m.set(localId(), { pos: player.pos, alive: !zDowned });
  for (const [id, r] of remotePlayers) m.set(id, { pos: new THREE.Vector3(r.render.x, r.render.y, r.render.z), alive: peerAlive.get(id) !== false });
  return m;
}

// ---- Interaction (buy / box / debris / repair) ----
function updateInteraction() {
  zPromptAction = null;
  const p = player.pos;
  const near = (c, r = 2.6) => (c.x + 0.5 - p.x) ** 2 + (c.y + 0.5 - p.y) ** 2 + (c.z + 0.5 - p.z) ** 2 < r * r;
  for (const ww of nachtMeta.wallWeapons) if (near(ww)) { zPromptAction = { kind: "wall", ww }; break; }
  if (!zPromptAction && boxPos && near(boxPos)) zPromptAction = { kind: "box" };
  if (!zPromptAction) for (const d of nachtMeta.debris) if (!openedDebris.has(d.id) && d.blocks.some((b) => near(b, 3))) { zPromptAction = { kind: "debris", d }; break; }
  if (!zPromptAction) for (const w of nachtMeta.windows) {
    for (const b of w.boards) if (world.get(b.x, b.y, b.z) === AIR && near(b, 2.8)) { zPromptAction = { kind: "repair" }; break; }
    if (zPromptAction) break;
  }
  showPrompt(zPromptAction);
}
function doInteract() {
  if (!zPromptAction || zDowned || zGameOver) return;
  const a = zPromptAction;
  if (a.kind === "wall") buyWall(a.ww);
  else if (a.kind === "box") buyBox();
  else if (a.kind === "debris") buyDebris(a.d);
  else if (a.kind === "repair") doRepair();
}
function buyWall(ww) {
  const owns = weapons.owns(ww.weaponId);
  const cost = owns ? Math.round(ww.cost / 2) : ww.cost;
  if (zPoints < cost) return deny();
  spend(cost); weapons.giveWeapon(ww.weaponId); Sound.play("purchase");
  toast((owns ? "Ammo: " : "Bought ") + wname(ww.weaponId));
}
function buyBox() {
  if (zPoints < 950) return deny();
  spend(950); Sound.play("purchase");
  const id = weapons.mysteryRoll(); weapons.giveWeapon(id);
  setZBanner(wname(id) + "!", "Mystery Box"); setTimeout(() => $("zBanner").classList.add("hidden"), 2500);
  toast("Mystery Box: " + wname(id) + "!");
  if (++boxUses >= 4 + (Math.random() * 4 | 0)) relocateBox();
}
function relocateBox() {
  boxUses = 0;
  const spots = [nachtMeta.mysteryBox, ...nachtMeta.windows.map((w) => ({ x: w.x, y: w.y, z: w.z }))];
  boxPos = spots[(Math.random() * spots.length) | 0];
  toast("📦 The Mystery Box has moved!");
}
function buyDebris(d) {
  if (zPoints < d.cost) return deny();
  if (!isHostMode()) { net.sendGame({ k: "buyDebris", id: d.id }); spend(d.cost); return; }
  spend(d.cost); clearDebris(d); Sound.play("purchase");
}
function clearDebris(d) {
  for (const b of d.blocks) { world.setBlock(b.x, b.y, b.z, AIR); if (net) net.sendBlock(b.x, b.y, b.z, AIR); }
  openedDebris.add(d.id);
  toast("Path cleared: " + (d.opensPath || "new area"));
}
function doRepair() {
  if (isHostMode()) zombies.repair(localId(), player.pos);
  else net.sendGame({ k: "repair", p: [player.pos.x, player.pos.y, player.pos.z] });
}

// ---- Co-op game-channel messages ----
function onGameMessage(fromId, d) {
  if (!d) return;
  if (isHostMode()) {
    switch (d.k) {
      case "shoot": {
        const o = new THREE.Vector3(d.o[0], d.o[1], d.o[2]);
        const dir = new THREE.Vector3(d.d[0], d.d[1], d.d[2]);
        zombies.hitscan(fromId, o, dir, { damage: d.dmg, range: d.range, headshotMult: d.hs });
        break;
      }
      case "buyDebris": { const deb = nachtMeta.debris.find((x) => x.id === d.id); if (deb && !openedDebris.has(d.id)) clearDebris(deb); break; }
      case "repair": zombies.repair(fromId, new THREE.Vector3(d.p[0], d.p[1], d.p[2])); break;
      case "down": peerAlive.set(fromId, false); break;
      case "revived": peerAlive.set(fromId, true); break;
    }
  } else {
    switch (d.k) {
      case "snap": if (zombies) zombies.applySnapshot(d.s); break;
      case "pts": if (d.id === localId()) { zPoints = d.set; updateZHud(); } break;
      case "dmg": if (d.id === localId()) zApplyDamage(d.amt); break;
      case "pu": showPowerupBanner(d.type); break;
      case "maxammo": if (d.id === "all" || d.id === localId()) maxAmmoLocal(); break;
    }
  }
}

// ---- Zombies HUD ----
function updateZHud() {
  if (gameMode !== "zombies") return;
  $("zRoundNum").textContent = zombies ? zombies.round : 1;
  $("zPoints").textContent = zPoints;
  const h = weapons ? weapons.hud() : null;
  if (h) { $("zWeaponName").textContent = h.name + (h.reloading ? " ⟳" : ""); $("zAmmo").textContent = h.mag + " / " + h.reserve; }
  const pu = $("zPowerups"); pu.innerHTML = "";
  if (zombies && zombies.instaKill) pu.appendChild(puChip("INSTA-KILL"));
  if (zombies && zombies.doublePoints) pu.appendChild(puChip("2X"));
}
function puChip(t) { const d = document.createElement("div"); d.className = "pu"; d.textContent = t; return d; }
function showPrompt(a) {
  const el = $("zPrompt");
  if (!a) { el.classList.add("hidden"); return; }
  let txt = "";
  if (a.kind === "wall") { const owns = weapons.owns(a.ww.weaponId); const c = owns ? Math.round(a.ww.cost / 2) : a.ww.cost; txt = `<b>[E]</b> ${owns ? "Refill " + wname(a.ww.weaponId) : "Buy " + wname(a.ww.weaponId)} — $${c}`; }
  else if (a.kind === "box") txt = `<b>[E]</b> Mystery Box — $950`;
  else if (a.kind === "debris") txt = `<b>[E]</b> Clear debris — $${a.d.cost}`;
  else if (a.kind === "repair") txt = `<b>[E]</b> Rebuild barricade — +10`;
  el.innerHTML = txt; el.classList.remove("hidden");
}
function showRoundBanner(r) {
  if (r == null) return;
  const b = $("zBanner"); b.classList.remove("hidden", "sub"); b.textContent = "ROUND " + r;
  clearTimeout(showRoundBanner._t); showRoundBanner._t = setTimeout(() => b.classList.add("hidden"), 2400);
}
function showPowerupBanner(type) {
  const labels = { maxammo: "MAX AMMO!", instakill: "INSTA-KILL!", doublepoints: "DOUBLE POINTS!", nuke: "NUKE!", carpenter: "CARPENTER!" };
  const b = $("zBanner"); b.classList.remove("hidden"); b.classList.add("sub"); b.textContent = labels[type] || "POWER-UP!";
  Sound.play("powerup");
  clearTimeout(showPowerupBanner._t); showPowerupBanner._t = setTimeout(() => b.classList.add("hidden"), 1800);
}
function setZBanner(text, sub) {
  const b = $("zBanner"); b.classList.remove("hidden"); b.classList.toggle("sub", false);
  b.innerHTML = `${text}<br><span style="font-size:22px;color:#e7c14a">${sub || ""}</span>`;
}

function giveStarterKit() {
  // Hotbar-friendly building blocks first (slots fill from 0).
  for (const id of ["grass", "dirt", "cobblestone", "planks", "log", "glass", "wall_bricks", "gold_block", "big_mac"])
    inventory.add(id, id === "big_mac" ? 8 : 64);
  // Tools + extras into the main inventory.
  for (const id of ["wood_pickaxe", "wood_axe", "wood_shovel", "wood_sword"]) inventory.add(id, 1);
  for (const id of ["marble", "red_hat", "flag", "golden_throne", "fake_news", "sand", "snow", "leaves"]) inventory.add(id, 64);
}

// ============================================================
//  Input
// ============================================================
function setupInput() {
  const canvas = $("game");
  canvas.addEventListener("click", () => {
    if (!isOverlayOpen() && document.pointerLockElement !== canvas) canvas.requestPointerLock();
  });
  document.addEventListener("pointerlockchange", () => {
    if (document.pointerLockElement !== canvas) { mouseDownLeft = false; mining = null; }
  });
  document.addEventListener("mousemove", (e) => {
    if (document.pointerLockElement === canvas && player) player.onMouseMove(e.movementX, e.movementY);
    if (cursorStack) moveCursorEl(e.clientX, e.clientY);
  });
  document.addEventListener("mousedown", (e) => {
    if (isOverlayOpen() || document.pointerLockElement !== canvas) return;
    if (gameMode === "zombies") { if (e.button === 0) mouseDownLeft = true; return; }
    if (dead) return;
    if (e.button === 0) { mouseDownLeft = true; startMineOrAttack(); }
    else if (e.button === 2) placeOrEat();
  });
  document.addEventListener("mouseup", (e) => {
    if (e.button === 0) { mouseDownLeft = false; mining = null; if (viewmodel) viewmodel.setBreakProgress(false); }
  });
  document.addEventListener("contextmenu", (e) => e.preventDefault());
  window.addEventListener("wheel", (e) => {
    if (!running || isOverlayOpen()) return;
    selectedSlot = (selectedSlot + (e.deltaY > 0 ? 1 : -1) + 9) % 9;
    refreshHotbar(); Sound.play("select");
  }, { passive: true });
  document.addEventListener("keydown", onKeyDown);
  document.addEventListener("keyup", (e) => { if (player && !chatOpen()) player.setKey(e.code, false); });
}

function onKeyDown(e) {
  if (chatOpen()) {
    if (e.key === "Enter") sendChatInput();
    else if (e.key === "Escape") closeChat();
    return;
  }
  // Zombies-mode controls
  if (gameMode === "zombies") {
    switch (e.code) {
      case "KeyR": if (weapons) weapons.reload(); return;
      case "KeyQ": if (weapons) { weapons.switchWeapon(); updateZHud(); Sound.play("select"); } return;
      case "KeyE": doInteract(); return;
      case "KeyT": openChat(); return;
      default: if (player) player.setKey(e.code, true); return;
    }
  }
  if (e.code >= "Digit1" && e.code <= "Digit9") {
    selectedSlot = parseInt(e.code.slice(5), 10) - 1; refreshHotbar(); Sound.play("select"); return;
  }
  switch (e.code) {
    case "KeyE": toggleInventory(); break;
    case "KeyF": if (player) { player.toggleFly(); toast(player.flying ? "Fly mode ON — Air Force One engaged" : "Fly mode OFF"); } break;
    case "KeyT": openChat(); break;
    case "Slash": openChat("/"); break;
    case "Escape": if (!inventoryEl.classList.contains("hidden")) toggleInventory(); break;
    default: if (player) player.setKey(e.code, true);
  }
}

// ============================================================
//  Mining / building
// ============================================================
function lookRay() {
  const origin = camera.position.clone();
  const dir = new THREE.Vector3();
  camera.getWorldDirection(dir);
  return { origin, dir };
}
function selectedStack() { return inventory.slots[selectedSlot]; }
function selectedToolId() {
  const s = selectedStack();
  return s && ITEMS[s.item] && ITEMS[s.item].kind === "tool" ? s.item : null;
}

function startMineOrAttack() {
  if (viewmodel) viewmodel.swing();
  const { origin, dir } = lookRay();
  if (mobs && mobs.attack) {
    const hit = mobs.attack(origin, dir);
    if (hit) {
      Sound.play("mobHurt");
      if (hit.killed) { inventory.addXP(5); updateXP(); }
      mining = null;
      return;
    }
  }
  mining = null; // (re)acquired in the loop while held
}

function tickMining(dt) {
  if (!mouseDownLeft || dead) return;
  const { origin, dir } = lookRay();
  const r = world.raycast(origin, dir, REACH);
  if (!r) { mining = null; if (viewmodel) viewmodel.setBreakProgress(false); return; }
  const blockId = world.get(r.x, r.y, r.z);
  if (BLOCKS[blockId] && BLOCKS[blockId].unbreakable) {
    if (viewmodel) viewmodel.setBreakProgress(false);
    return;
  }
  // (re)start progress if the target changed
  if (!mining || mining.x !== r.x || mining.y !== r.y || mining.z !== r.z) {
    const total = breakTime(blockId, selectedToolId());
    mining = { x: r.x, y: r.y, z: r.z, progress: 0, total: isFinite(total) ? Math.max(0.05, total) : Infinity };
  }
  if (!isFinite(mining.total)) { if (viewmodel) viewmodel.setBreakProgress(false); return; }
  mining.progress += dt;
  if (viewmodel) viewmodel.setBreakProgress(true, mining.x, mining.y, mining.z, Math.min(1, mining.progress / mining.total));
  if (mining.progress >= mining.total) finishBreak(blockId, mining.x, mining.y, mining.z);
}

function finishBreak(blockId, x, y, z) {
  const toolId = selectedToolId();
  const drop = blockDrop(blockId, toolId);
  world.setBlock(x, y, z, AIR);
  particles.burst(new THREE.Vector3(x + 0.5, y + 0.5, z + 0.5), iconColor(blockId), 16);
  Sound.play("break");
  if (net) net.sendBlock(x, y, z, AIR);
  if (drop && drop.item) { inventory.add(drop.item, drop.count || 1); toast("+ " + dropLabel(drop)); }
  inventory.addXP(2); updateXP();
  damageTool(toolId);
  refreshHotbar(); refreshInventoryGrids();
  mining = null;
  if (viewmodel) viewmodel.setBreakProgress(false);
}

function damageTool(toolId) {
  if (!toolId) return;
  const s = selectedStack();
  if (!s || s.item !== toolId) return;
  if (s.dur === undefined) s.dur = ITEMS[toolId].durability || 1;
  s.dur -= 1;
  if (s.dur <= 0) { inventory.slots[selectedSlot] = null; Sound.play("deny"); toast(ITEMS[toolId].name + " broke!"); }
}

function dropLabel(drop) {
  const it = ITEMS[drop.item];
  return (drop.count > 1 ? drop.count + "× " : "") + (it ? it.name : drop.item);
}

function placeOrEat() {
  const s = selectedStack();
  if (!s) return;
  const item = ITEMS[s.item];
  if (!item) return;
  if (item.kind === "food") { eat(item, selectedSlot); return; }
  if (item.kind !== "block") { return; }
  const { origin, dir } = lookRay();
  const r = world.raycast(origin, dir, REACH);
  if (!r) return;
  const x = r.x + r.nx, y = r.y + r.ny, z = r.z + r.nz;
  if (world.get(x, y, z) !== AIR) return;
  if (overlapsPlayer(x, y, z)) { Sound.play("deny"); return; }
  world.setBlock(x, y, z, item.block);
  Sound.play("place");
  if (viewmodel) viewmodel.swing();
  if (net) net.sendBlock(x, y, z, item.block);
  inventory.removeAt(selectedSlot, 1);
  if (item.block === 10) { wallBlocks++; if (wallBlocks % 50 === 0) toast(`The Wall: ${wallBlocks} blocks and counting! 🧱`); }
  refreshHotbar();
}

function overlapsPlayer(x, y, z) {
  const p = player.pos;
  return x >= Math.floor(p.x - 0.3) && x <= Math.floor(p.x + 0.3) &&
         z >= Math.floor(p.z - 0.3) && z <= Math.floor(p.z + 0.3) &&
         y >= Math.floor(p.y) && y <= Math.floor(p.y + 1.8);
}

function eat(item, slot) {
  if (hunger >= 20 && health >= 20) { toast("Already stuffed — very full, the best."); return; }
  hunger = Math.min(20, hunger + (item.saturation || 4));
  health = Math.min(20, health + (item.heal || 2) / 2);
  renderVitals(); Sound.play("eat");
  inventory.removeAt(slot, 1);
  refreshHotbar();
  toast("Mmm, " + item.name + " — tremendous.");
}

// ============================================================
//  Mob drops
// ============================================================
function onMobDrop(itemName, count, position) {
  const id = String(itemName).toLowerCase().replace(/\s+/g, "_");
  if (ITEMS[id]) {
    const left = inventory.add(id, count || 1);
    if (left < (count || 1)) { toast("+ " + (count > 1 ? count + "× " : "") + ITEMS[id].name); refreshHotbar(); refreshInventoryGrids(); }
  }
  inventory.addXP(4); updateXP();
}

// ============================================================
//  Survival
// ============================================================
function tickSurvival(dt) {
  if (dead) return;
  hungerTimer += dt;
  const sprint = player.keys.has("ShiftLeft") || player.keys.has("ShiftRight");
  if (hungerTimer > (sprint ? 4 : 8)) { hungerTimer = 0; if (hunger > 0) { hunger -= 1; renderVitals(); } }
  if (hunger <= 0) { regenTimer += dt; if (regenTimer > 2) { regenTimer = 0; damage(1, "starvation"); } }
  else if (hunger > 16 && health < 20) { regenTimer += dt; if (regenTimer > 3) { regenTimer = 0; health = Math.min(20, health + 1); renderVitals(); } }
  if (hurtCooldown > 0) hurtCooldown -= dt;

  // Lava damage
  const feet = world.get(Math.floor(player.pos.x), Math.floor(player.pos.y), Math.floor(player.pos.z));
  if (feet === LAVA && hurtCooldown <= 0) { damage(3, "the drained swamp lava"); hurtCooldown = 0.6; }
}

function damage(amount, cause) {
  if (dead || amount <= 0) return;
  health = Math.max(0, health - amount);
  renderVitals(); flashDamage(); Sound.play("hurt");
  if (health <= 0) die(cause);
}
function die(cause) {
  dead = true; mining = null;
  toast("You got drained by " + (cause || "the swamp") + "! Respawning…");
  setTimeout(respawn, 1800);
}
function respawn() {
  health = 20; hunger = 20; dead = false; hungerTimer = 0; regenTimer = 0;
  const sx = Math.floor(world.SX / 2) + 7, sz = Math.floor(world.SZ / 2) + 7;
  player.pos.set(sx + 0.5, world.surfaceHeight(sx, sz) + 2, sz + 0.5);
  player.vel.set(0, 0, 0); renderVitals();
}
function flashDamage() {
  const c = $("game");
  c.style.transition = "filter .05s";
  c.style.filter = "brightness(1.35) sepia(0.5) hue-rotate(-30deg)";
  setTimeout(() => { c.style.filter = "none"; }, 110);
}
function renderVitals() {
  const hearts = $("hearts"), hungerEl = $("hunger");
  hearts.innerHTML = ""; hungerEl.innerHTML = "";
  for (let i = 0; i < 10; i++) {
    const full = health >= (i + 1) * 2, half = !full && health >= i * 2 + 1;
    const s = document.createElement("span"); s.className = "pip";
    s.textContent = full ? "❤️" : half ? "💗" : "🖤"; hearts.appendChild(s);
  }
  for (let i = 0; i < 10; i++) {
    const s = document.createElement("span"); s.className = "pip";
    s.textContent = hunger >= (i + 1) * 2 ? "🍔" : "🤍"; hungerEl.appendChild(s);
  }
}
function updateXP() {
  const lvl = inventory ? inventory.level : 0;
  const xp = inventory ? inventory.xp : 0;
  const cur = lvl * lvl * 16, next = (lvl + 1) * (lvl + 1) * 16;
  const pct = Math.max(0, Math.min(100, ((xp - cur) / Math.max(1, next - cur)) * 100));
  $("xpfill").style.width = pct + "%";
  $("xpLevel").textContent = "Lv " + lvl;
}

// ============================================================
//  Icons
// ============================================================
function iconTile(blockId) {
  const b = BLOCKS[blockId];
  return b.all !== undefined ? b.all : (b.side !== undefined ? b.side : b.top);
}
function iconColor(blockId) {
  const map = { 1: 0x4a8f3a, 2: 0x8a6440, 3: 0x808080, 4: 0x6e4f2a, 5: 0x3f7a2e, 6: 0xd9cf8f,
    7: 0xb08a4f, 8: 0x707070, 9: 0xbfe0ea, 10: 0x9c4a3a, 11: 0x3a78d0, 12: 0xeef2f6, 13: 0xe7c14a,
    14: 0xcaa24a, 15: 0x6b4a26, 16: 0x222222, 17: 0xd8d8e0, 18: 0x39d6e0, 19: 0xf0ece0, 20: 0xb22234,
    21: 0x1f3a93, 22: 0x5b8def, 23: 0xe7c14a, 24: 0x888888, 25: 0xff7714, 26: 0x3a3a3a };
  return map[blockId] || 0xffffff;
}
function makeItemIcon(itemId, size = 40) {
  const c = document.createElement("canvas"); c.width = c.height = size;
  const it = ITEMS[itemId];
  if (it && it.kind === "block") { drawTileIcon(c, iconTile(it.block)); return c; }
  // Non-block items: simple colored badge with initials.
  const ctx = c.getContext("2d");
  const palette = { tool: "#5a6b9a", material: "#7a5a30", food: "#b06a30" };
  ctx.fillStyle = (it && palette[it.kind]) || "#444"; ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = "rgba(255,255,255,0.85)";
  ctx.font = "bold " + Math.floor(size * 0.5) + "px sans-serif";
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  const name = it ? it.name : itemId;
  const initials = name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  ctx.fillText(initials, size / 2, size / 2 + 1);
  return c;
}

// ============================================================
//  Hotbar
// ============================================================
function buildHotbar() {
  const bar = $("hotbar"); bar.innerHTML = "";
  for (let i = 0; i < 9; i++) {
    const slot = document.createElement("div");
    slot.className = "slot" + (i === selectedSlot ? " active" : "");
    const num = document.createElement("div"); num.className = "num"; num.textContent = i + 1; slot.appendChild(num);
    fillSlotEl(slot, inventory.slots[i]);
    slot.onclick = () => { selectedSlot = i; refreshHotbar(); };
    bar.appendChild(slot);
  }
}
function fillSlotEl(el, stack) {
  // remove any prior icon/count
  el.querySelectorAll("canvas,.count").forEach((n) => n.remove());
  if (!stack) return;
  el.appendChild(makeItemIcon(stack.item));
  if (stack.count > 1) { const c = document.createElement("div"); c.className = "count"; c.textContent = stack.count; el.appendChild(c); }
}
function refreshHotbar() {
  buildHotbar();
  const sel = inventory.slots[selectedSlot];
  const name = $("selName");
  name.textContent = sel ? (ITEMS[sel.item] ? ITEMS[sel.item].name : sel.item) : "";
  name.style.opacity = "1";
  clearTimeout(refreshHotbar._t);
  refreshHotbar._t = setTimeout(() => { name.style.opacity = "0"; }, 1400);
}

// ============================================================
//  Inventory + crafting UI (cursor-stack model)
// ============================================================
function buildInventoryUI() {
  $("invClose").onclick = toggleInventory;
  refreshInventoryGrids();
  buildCreativePalette();
  buildQuickCraft();
  inventoryEl.addEventListener("mousemove", (e) => { if (cursorStack) moveCursorEl(e.clientX, e.clientY); });
}

function refreshInventoryGrids() {
  if (inventoryEl.classList.contains("hidden")) return;
  renderSlotContainer($("invMain"), inventory.slots, "inv");
  renderSlotContainer($("craftGrid"), craftGrid, "craft");
  renderResultSlot();
}

function renderSlotContainer(container, arr, kind) {
  container.innerHTML = "";
  for (let i = 0; i < arr.length; i++) {
    const el = document.createElement("div");
    el.className = "islot";
    fillSlotEl(el, arr[i]);
    el.onclick = (e) => { e.stopPropagation(); slotClick(arr, i, kind); };
    container.appendChild(el);
  }
}
function renderResultSlot() {
  const el = $("craftResult"); el.innerHTML = "";
  const res = matchCrafting(craftGrid.map((s) => (s ? s.item : null)));
  if (res) { fillSlotEl(el, { item: res.result, count: res.count }); el.dataset.ok = "1"; }
  else delete el.dataset.ok;
  el.onclick = (e) => { e.stopPropagation(); takeCraftResult(); };
}

function slotClick(arr, i, kind) {
  const stack = arr[i];
  if (!cursorStack) {
    if (stack) { cursorStack = stack; arr[i] = null; showCursor(); }
  } else {
    if (!stack) { arr[i] = cursorStack; cursorStack = null; hideCursor(); }
    else if (stack.item === cursorStack.item) {
      const max = ITEMS[stack.item] ? ITEMS[stack.item].maxStack : 64;
      const room = max - stack.count;
      const move = Math.min(room, cursorStack.count);
      stack.count += move; cursorStack.count -= move;
      if (cursorStack.count <= 0) { cursorStack = null; hideCursor(); } else showCursor();
    } else { arr[i] = cursorStack; cursorStack = stack; showCursor(); }
  }
  if (kind === "craft") renderResultSlot();
  refreshInventoryGrids(); refreshHotbar();
}

function takeCraftResult() {
  const res = matchCrafting(craftGrid.map((s) => (s ? s.item : null)));
  if (!res) return;
  if (cursorStack && (cursorStack.item !== res.result)) return;
  if (cursorStack && cursorStack.item === res.result) cursorStack.count += res.count;
  else cursorStack = { item: res.result, count: res.count };
  for (let i = 0; i < 9; i++) if (craftGrid[i]) { craftGrid[i].count -= 1; if (craftGrid[i].count <= 0) craftGrid[i] = null; }
  Sound.play("select"); showCursor();
  renderResultSlot(); refreshInventoryGrids();
}

function buildCreativePalette() {
  const pal = $("creativePalette"); pal.innerHTML = "";
  const ids = Object.keys(ITEMS).filter((k) => ITEMS[k].kind === "block" || ITEMS[k].kind === "tool" || ITEMS[k].kind === "food");
  for (const id of ids) {
    const it = ITEMS[id];
    const el = document.createElement("div");
    el.className = "inv-item";
    el.appendChild(makeItemIcon(id, 34));
    const span = document.createElement("span"); span.textContent = it.name; el.appendChild(span);
    el.onclick = (e) => {
      e.stopPropagation();
      cursorStack = { item: id, count: it.maxStack > 1 ? it.maxStack : 1 };
      showCursor(); moveCursorEl(e.clientX, e.clientY);
    };
    pal.appendChild(el);
  }
}

function buildQuickCraft() {
  const list = $("quickCraft"); list.innerHTML = "";
  for (const r of RECIPES) {
    const ing = recipeIngredients(r);
    const row = document.createElement("div");
    row.className = "recipe";
    const resIt = ITEMS[r.result];
    const ingText = Object.entries(ing).map(([k, v]) => `${v}× ${ITEMS[k] ? ITEMS[k].name : k}`).join(" + ");
    row.innerHTML = `<span class="rname">${resIt ? resIt.name : r.result}${r.count > 1 ? " ×" + r.count : ""}</span>
      <span class="ring">${ingText}</span>`;
    const btn = document.createElement("button"); btn.className = "craftbtn"; btn.textContent = "Craft";
    btn.onclick = (e) => {
      e.stopPropagation();
      if (inventory.hasMaterials(ing)) { inventory.consume(ing); inventory.add(r.result, r.count); Sound.play("select"); refreshHotbar(); refreshInventoryGrids(); buildQuickCraft(); }
      else { Sound.play("deny"); toast("Not enough materials, sad!"); }
    };
    row.appendChild(btn);
    list.appendChild(row);
  }
}
function recipeIngredients(r) {
  const m = {};
  const entries = r.shapeless || (r.pattern ? r.pattern.filter(Boolean) : []);
  for (const it of entries) m[it] = (m[it] || 0) + 1;
  return m;
}

// Floating cursor stack
function showCursor() {
  let el = $("cursorItem");
  if (!el) { el = document.createElement("div"); el.id = "cursorItem"; document.body.appendChild(el); }
  el.innerHTML = "";
  if (!cursorStack) { el.style.display = "none"; return; }
  el.style.display = "block";
  el.appendChild(makeItemIcon(cursorStack.item, 38));
  if (cursorStack.count > 1) { const c = document.createElement("div"); c.className = "count"; c.textContent = cursorStack.count; el.appendChild(c); }
}
function hideCursor() { const el = $("cursorItem"); if (el) el.style.display = "none"; }
function moveCursorEl(x, y) { const el = $("cursorItem"); if (el) { el.style.left = x + 12 + "px"; el.style.top = y + 12 + "px"; } }

function toggleInventory() {
  const open = inventoryEl.classList.toggle("hidden") === false;
  if (open) { document.exitPointerLock(); Sound.play("open"); refreshInventoryGrids(); buildQuickCraft(); }
  else {
    // return any held stack and clear the crafting grid back to inventory
    if (cursorStack) { inventory.add(cursorStack.item, cursorStack.count); cursorStack = null; hideCursor(); }
    for (let i = 0; i < 9; i++) if (craftGrid[i]) { inventory.add(craftGrid[i].item, craftGrid[i].count); craftGrid[i] = null; }
    refreshHotbar();
  }
}
function isOverlayOpen() { return !inventoryEl.classList.contains("hidden") || !menu.classList.contains("hidden"); }

// ============================================================
//  Chat + toast + news
// ============================================================
function chatOpen() { return !$("chatInput").classList.contains("hidden"); }
function openChat(prefill = "") { const i = $("chatInput"); i.classList.remove("hidden"); i.value = prefill; document.exitPointerLock(); i.focus(); }
function closeChat() { const i = $("chatInput"); i.value = ""; i.classList.add("hidden"); }
function sendChatInput() {
  const text = $("chatInput").value.trim();
  if (text) { if (net) net.sendChat(text); else chat(playerName(), text); }
  closeChat();
}
function chat(name, text) {
  const log = $("chatLog");
  const line = document.createElement("div"); line.className = "line";
  line.innerHTML = `<b>${escapeHtml(name)}:</b> ${escapeHtml(text)}`;
  log.appendChild(line);
  while (log.children.length > 8) log.removeChild(log.firstChild);
}
function escapeHtml(s) { return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }

let toastTimer = null;
function toast(msg) {
  const t = $("toast"); t.textContent = msg; t.style.opacity = "1";
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.style.opacity = "0"; }, 2600);
}

const HEADLINES = [
  "BREAKING: Local patriot mines record haul of Trump Gold — 'tremendous,' sources say",
  "Swamp officials baffled as The Wall reaches historic new heights",
  "Sleepy Joe spotted shambling near spawn after dark — stay alert, folks",
  "Fake News Creepers blamed for mysterious craters across the map",
  "Covfefe reserves hit all-time high; experts still unsure what it is",
  "Mar-a-Lago expansion underway — 'very luxurious,' insiders confirm",
  "Deep State Agents lurking in the caves; bring a torch and a strong pickaxe",
  "Bald Eagle sightings soar — morale at the rally never higher",
  "The Swamp Thing rumored to roam at midnight. Many such cases!",
  "Border gates now OPEN for trade between rallies. Bigly news.",
];
function startNewsTicker() {
  let i = 0;
  const el = $("newsText");
  const tick = () => { el.textContent = "📺 " + HEADLINES[i % HEADLINES.length]; i++; };
  tick(); setInterval(tick, 12000);
}

// ============================================================
//  Remote players
// ============================================================
class RemotePlayer {
  constructor(name, member) {
    this.group = new THREE.Group();
    let avatar;
    try { avatar = makeCabinetAvatar(member || 0); } catch (_e) { avatar = new THREE.Group(); }
    this.group.add(avatar);
    const m = cabinetMember(member || 0);
    const label = name && name !== "Patriot" && m ? `${name} (${m.name})` : (m ? m.name : name);
    this.nametag = makeNametag(label); this.nametag.position.y = 2.25; this.group.add(this.nametag);
    this.target = null; this.render = { x: 0, y: 0, z: 0, yaw: 0 };
    scene.add(this.group);
  }
  setTarget(t) { this.target = t; if (!this._init) { Object.assign(this.render, t); this._init = true; } }
  update(dt) {
    if (!this.target) return;
    const k = Math.min(1, dt * 10);
    this.render.x += (this.target.x - this.render.x) * k;
    this.render.y += (this.target.y - this.render.y) * k;
    this.render.z += (this.target.z - this.render.z) * k;
    this.render.yaw += (this.target.yaw - this.render.yaw) * k;
    this.group.position.set(this.render.x, this.render.y, this.render.z);
    this.group.rotation.y = this.render.yaw + Math.PI; // cabinet avatar faces +Z
  }
  dispose() { scene.remove(this.group); }
}
function makeNametag(text) {
  const canvas = document.createElement("canvas"); canvas.width = 256; canvas.height = 64;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "rgba(10,14,30,0.7)"; ctx.fillRect(0, 16, 256, 32);
  ctx.font = "bold 26px Trebuchet MS, sans-serif"; ctx.fillStyle = "#e7c14a";
  ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(text.slice(0, 16), 128, 33);
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), depthTest: false }));
  spr.scale.set(1.6, 0.4, 1); return spr;
}
function addRemote(id, name, member) { if (!remotePlayers.has(id)) remotePlayers.set(id, new RemotePlayer(name || "Patriot", member || 0)); }
function removeRemote(id) { const r = remotePlayers.get(id); if (r) { r.dispose(); remotePlayers.delete(id); } }

// ============================================================
//  Loop
// ============================================================
function updateHighlight() {
  const { origin, dir } = lookRay();
  const r = world.raycast(origin, dir, REACH);
  if (r) { highlight.position.set(r.x + 0.5, r.y + 0.5, r.z + 0.5); highlight.visible = true; }
  else highlight.visible = false;
}
function updateClockBadge() {
  const totalMin = Math.floor(timeOfDay * 24 * 60);
  const hh = String(Math.floor(totalMin / 60)).padStart(2, "0");
  const mm = String(totalMin % 60).padStart(2, "0");
  const icon = timeOfDay > 0.25 && timeOfDay < 0.75 ? "☀" : "🌙";
  $("clockBadge").textContent = `${icon} ${hh}:${mm}`;
}

function loop(now) {
  if (!running) return;
  const dt = Math.min(0.05, (now - lastT) / 1000);
  lastT = now;

  try {
    if (gameMode === "zombies") loopZombies(dt);
    else loopSandbox(dt);
  } catch (e) { console.error("loop error", e); }

  for (const r of remotePlayers.values()) { r.update(dt); r.nametag.quaternion.copy(camera.quaternion); }
  if (particles) particles.update(dt);

  if (net) {
    moveAccum += dt;
    if (moveAccum > 1 / MOVE_SEND_HZ) {
      moveAccum = 0;
      net.sendMove({ x: player.pos.x, y: player.pos.y, z: player.pos.z, yaw: player.yaw, pitch: player.pitch });
    }
  }

  renderer.autoClear = true;
  renderer.render(scene, camera);
  if (gameMode === "zombies") { if (weapons) weapons.render(camera); }
  else if (viewmodel) viewmodel.render(camera);

  requestAnimationFrame(loop);
}

function loopSandbox(dt) {
  timeOfDay = (timeOfDay + dt / DAY_LENGTH) % 1;
  if (sky) sky.update(timeOfDay);

  const canFocus = !isOverlayOpen() && !dead && document.pointerLockElement === $("game");
  if (canFocus) {
    player.update(dt);
    if (player.onGround && (Math.abs(player.vel.x) + Math.abs(player.vel.z) > 0.5)) {
      stepAccum += dt; if (stepAccum > 0.34) { stepAccum = 0; Sound.play("step"); }
    }
    tickMining(dt);
  } else if (player) player.syncCamera();

  tickSurvival(dt);
  if (mobs) {
    if (mobs.setTimeOfDay) mobs.setTimeOfDay(timeOfDay);
    const dmg = mobs.update(dt, player.pos);
    if (dmg > 0 && hurtCooldown <= 0) { damage(dmg, "a swamp creature"); hurtCooldown = 0.5; }
  }
  if (viewmodel) {
    const moving = canFocus && player.onGround && (Math.abs(player.vel.x) + Math.abs(player.vel.z) > 0.5);
    const sprinting = player.keys.has("ShiftLeft") || player.keys.has("ShiftRight");
    viewmodel.setState(dt, moving, sprinting);
    const sel = inventory.slots[selectedSlot];
    viewmodel.setHeldBlock(sel && ITEMS[sel.item] && ITEMS[sel.item].kind === "block" ? ITEMS[sel.item].block : null);
  }
  updateHighlight();
  updateClockBadge();
}

function loopZombies(dt) {
  if (sky) sky.update(timeOfDay);
  const focused = document.pointerLockElement === $("game") && !zGameOver;
  if (focused && !zDowned) {
    player.update(dt);
    if (player.onGround && (Math.abs(player.vel.x) + Math.abs(player.vel.z) > 0.5)) {
      stepAccum += dt; if (stepAccum > 0.34) { stepAccum = 0; Sound.play("step"); }
    }
  } else if (player) player.syncCamera();
  if (zLantern) zLantern.position.set(camera.position.x, camera.position.y + 0.3, camera.position.z);
  zombiesUpdate(dt, focused);
}

function zombiesUpdate(dt, focused) {
  if (!zombies || !weapons) return;
  const moving = player.onGround && (Math.abs(player.vel.x) + Math.abs(player.vel.z) > 0.5);
  weapons.update(dt, { moving });
  const trigger = mouseDownLeft && focused && !zDowned;
  const shot = weapons.tryFire(dt, trigger);
  if (shot) doShot(shot);

  if (isHostMode()) {
    zombies.hostUpdate(dt, buildPlayersMap());
    if (net) { snapAccum += dt; if (snapAccum > 1 / 12) { snapAccum = 0; net.sendGame({ k: "snap", s: zombies.snapshot() }); } }
  } else {
    zombies.clientUpdate(dt);
  }

  if (!zDowned && !zGameOver) {
    zHurtCd += dt;
    if (zHurtCd > 4 && zHealth < 100) zHealth = Math.min(100, zHealth + 35 * dt);
  }
  if (zDowned) tickDowned(dt);
  updateInteraction();
  updateZHud();
  $("zhud").classList.toggle("low", zHealth < 45 && !zGameOver);
}

window.addEventListener("DOMContentLoaded", initMenu);
