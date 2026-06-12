// cabinet.js — MAGACraft player avatars.
//
// Every multiplayer player avatar is a blocky, Minecraft-style body wearing a
// suit, but topped with a comically high-resolution caricature FACE of a Trump
// cabinet member / MAGA-world figure painted procedurally onto a <canvas> and
// mapped onto the FRONT (+Z) face of the head cube. The smooth, high-res face
// pops against the chunky blocky body so it's instantly obvious who it is.
//
// Public API:
//   CABINET                       -> roster array of { id, name, ...style }
//   makeCabinetAvatar(memberIndex)-> THREE.Group (index wraps via modulo)
//   cabinetMember(memberIndex)    -> { id, name } (wrapped)
//   cabinetCount()                -> number
//
// Satirical, good-natured caricatures of public political figures.

import * as THREE from "three";

// ---------------------------------------------------------------------------
// Caricature helpers — simple vector shapes on a 2D canvas context.
// ---------------------------------------------------------------------------

function ellipse(ctx, x, y, rx, ry, fill) {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
}

function eye(ctx, x, y, r, squint) {
  // white
  ellipse(ctx, x, y, r, squint ? r * 0.55 : r, "#ffffff");
  // iris + pupil
  ellipse(ctx, x, y, r * 0.55, r * 0.55, "#5a4632");
  ellipse(ctx, x, y, r * 0.28, r * 0.28, "#1a1a1a");
  // glint
  ellipse(ctx, x - r * 0.18, y - r * 0.18, r * 0.12, r * 0.12, "#ffffff");
}

function brow(ctx, x1, y1, x2, y2, w, color) {
  ctx.strokeStyle = color;
  ctx.lineWidth = w;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

// Draw the shared "face base" (skin oval + ears + neck + cheek shading) for a
// given skin tone, then the per-member features paint over it.
function faceBase(ctx, size, skin, shade) {
  const cx = size / 2;
  const cy = size * 0.5;
  // ears
  ellipse(ctx, cx - size * 0.40, cy + size * 0.02, size * 0.07, size * 0.10, skin);
  ellipse(ctx, cx + size * 0.40, cy + size * 0.02, size * 0.07, size * 0.10, skin);
  // head/face oval
  ellipse(ctx, cx, cy, size * 0.36, size * 0.44, skin);
  // soft cheek/jaw shading on the sides
  ctx.save();
  ctx.globalAlpha = 0.18;
  ellipse(ctx, cx - size * 0.22, cy + size * 0.16, size * 0.14, size * 0.18, shade);
  ellipse(ctx, cx + size * 0.22, cy + size * 0.16, size * 0.14, size * 0.18, shade);
  ctx.restore();
}

// Nose: a simple shaded soft triangle/blob.
function nose(ctx, size, skin, shade) {
  const cx = size / 2;
  const ny = size * 0.55;
  ctx.save();
  ctx.globalAlpha = 0.35;
  ellipse(ctx, cx, ny, size * 0.05, size * 0.11, shade);
  ctx.restore();
  ellipse(ctx, cx - size * 0.035, ny + size * 0.07, size * 0.02, size * 0.02, shade);
  ellipse(ctx, cx + size * 0.035, ny + size * 0.07, size * 0.02, size * 0.02, shade);
}

function comicLabel(ctx, size, name) {
  ctx.save();
  ctx.fillStyle = "rgba(15,23,42,0.85)";
  ctx.fillRect(0, size * 0.88, size, size * 0.12);
  ctx.fillStyle = "#ffe66d";
  ctx.font = `900 ${Math.round(size * 0.085)}px Impact, "Arial Black", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.strokeStyle = "rgba(0,0,0,0.6)";
  ctx.lineWidth = size * 0.012;
  const ty = size * 0.94;
  ctx.strokeText(name.toUpperCase(), size / 2, ty);
  ctx.fillText(name.toUpperCase(), size / 2, ty);
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Per-member face painters. Each gets (ctx, size); skin/hair come from member.
// ---------------------------------------------------------------------------

function drawTrump(ctx, size, m) {
  faceBase(ctx, size, m.skin, m.shade);
  const cx = size / 2;
  // signature blonde combover swooping right-to-left, forehead exposed
  ctx.fillStyle = m.hair;
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.40, size * 0.30);
  ctx.bezierCurveTo(cx - size * 0.55, size * 0.02, cx + size * 0.30, size * -0.02,
    cx + size * 0.46, size * 0.20);
  ctx.bezierCurveTo(cx + size * 0.30, size * 0.16, cx + size * 0.10, size * 0.20,
    cx - size * 0.05, size * 0.24);
  ctx.bezierCurveTo(cx - size * 0.18, size * 0.20, cx - size * 0.30, size * 0.22,
    cx - size * 0.40, size * 0.30);
  ctx.closePath();
  ctx.fill();
  // squinty eyes
  eye(ctx, cx - size * 0.16, size * 0.45, size * 0.055, true);
  eye(ctx, cx + size * 0.16, size * 0.45, size * 0.055, true);
  // light, angled brows
  brow(ctx, cx - size * 0.24, size * 0.39, cx - size * 0.08, size * 0.40, size * 0.02, "#caa24a");
  brow(ctx, cx + size * 0.08, size * 0.40, cx + size * 0.24, size * 0.39, size * 0.02, "#caa24a");
  nose(ctx, size, m.skin, m.shade);
  // pursed small mouth
  ctx.fillStyle = "#b25c5c";
  ellipse(ctx, cx, size * 0.71, size * 0.07, size * 0.028, "#b25c5c");
  comicLabel(ctx, size, "Trump");
}

function drawVance(ctx, size, m) {
  faceBase(ctx, size, m.skin, m.shade);
  const cx = size / 2;
  // dark hair, parted
  ctx.fillStyle = m.hair;
  ctx.beginPath();
  ctx.ellipse(cx, size * 0.26, size * 0.40, size * 0.24, 0, Math.PI, 0);
  ctx.fill();
  ctx.fillRect(cx - size * 0.40, size * 0.10, size * 0.80, size * 0.16);
  // full dark beard
  ctx.fillStyle = m.hair;
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.34, size * 0.52);
  ctx.bezierCurveTo(cx - size * 0.36, size * 0.86, cx + size * 0.36, size * 0.86,
    cx + size * 0.34, size * 0.52);
  ctx.bezierCurveTo(cx + size * 0.20, size * 0.66, cx - size * 0.20, size * 0.66,
    cx - size * 0.34, size * 0.52);
  ctx.fill();
  eye(ctx, cx - size * 0.16, size * 0.44, size * 0.05, false);
  eye(ctx, cx + size * 0.16, size * 0.44, size * 0.05, false);
  brow(ctx, cx - size * 0.24, size * 0.37, cx - size * 0.08, size * 0.37, size * 0.025, m.hair);
  brow(ctx, cx + size * 0.08, size * 0.37, cx + size * 0.24, size * 0.37, size * 0.025, m.hair);
  nose(ctx, size, m.skin, m.shade);
  // mustache + mouth over beard
  ctx.fillStyle = "#7a5c3a";
  ellipse(ctx, cx, size * 0.65, size * 0.05, size * 0.018, "#7a5c3a");
  comicLabel(ctx, size, "Vance");
}

function drawMusk(ctx, size, m) {
  faceBase(ctx, size, m.skin, m.shade);
  const cx = size / 2;
  // short brown hair, thinning at front
  ctx.fillStyle = m.hair;
  ctx.beginPath();
  ctx.ellipse(cx, size * 0.30, size * 0.36, size * 0.20, 0, Math.PI, 0);
  ctx.fill();
  ctx.fillRect(cx - size * 0.34, size * 0.18, size * 0.68, size * 0.12);
  eye(ctx, cx - size * 0.15, size * 0.45, size * 0.05, false);
  eye(ctx, cx + size * 0.15, size * 0.45, size * 0.05, false);
  brow(ctx, cx - size * 0.23, size * 0.38, cx - size * 0.07, size * 0.39, size * 0.018, m.hair);
  brow(ctx, cx + size * 0.07, size * 0.39, cx + size * 0.23, size * 0.38, size * 0.018, m.hair);
  nose(ctx, size, m.skin, m.shade);
  // slight smirk (asymmetric curve up-right)
  ctx.strokeStyle = "#a06a6a";
  ctx.lineWidth = size * 0.02;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.09, size * 0.71);
  ctx.quadraticCurveTo(cx + size * 0.04, size * 0.75, cx + size * 0.12, size * 0.68);
  ctx.stroke();
  comicLabel(ctx, size, "Musk");
}

function drawRFK(ctx, size, m) {
  faceBase(ctx, size, m.skin, m.shade);
  const cx = size / 2;
  // gray slicked hair
  ctx.fillStyle = m.hair;
  ctx.beginPath();
  ctx.ellipse(cx, size * 0.27, size * 0.40, size * 0.22, 0, Math.PI, 0);
  ctx.fill();
  ctx.fillRect(cx - size * 0.40, size * 0.14, size * 0.80, size * 0.14);
  // hair texture streaks
  ctx.strokeStyle = "rgba(255,255,255,0.4)";
  ctx.lineWidth = size * 0.008;
  for (let i = -3; i <= 3; i++) {
    ctx.beginPath();
    ctx.moveTo(cx + i * size * 0.10, size * 0.10);
    ctx.lineTo(cx + i * size * 0.10 + size * 0.06, size * 0.24);
    ctx.stroke();
  }
  // strong/gravelly jaw — wider chin shading
  ctx.save();
  ctx.globalAlpha = 0.22;
  ellipse(ctx, cx, size * 0.74, size * 0.30, size * 0.14, m.shade);
  ctx.restore();
  eye(ctx, cx - size * 0.16, size * 0.46, size * 0.05, true);
  eye(ctx, cx + size * 0.16, size * 0.46, size * 0.05, true);
  brow(ctx, cx - size * 0.24, size * 0.40, cx - size * 0.08, size * 0.40, size * 0.022, "#8a8a8a");
  brow(ctx, cx + size * 0.08, size * 0.40, cx + size * 0.24, size * 0.40, size * 0.022, "#8a8a8a");
  nose(ctx, size, m.skin, m.shade);
  ctx.strokeStyle = "#9a5c5c";
  ctx.lineWidth = size * 0.02;
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.10, size * 0.72);
  ctx.lineTo(cx + size * 0.10, size * 0.72);
  ctx.stroke();
  comicLabel(ctx, size, "RFK Jr.");
}

function drawRubio(ctx, size, m) {
  faceBase(ctx, size, m.skin, m.shade);
  const cx = size / 2;
  // dark youthful hair, neat
  ctx.fillStyle = m.hair;
  ctx.beginPath();
  ctx.ellipse(cx, size * 0.28, size * 0.38, size * 0.22, 0, Math.PI, 0);
  ctx.fill();
  ctx.fillRect(cx - size * 0.38, size * 0.16, size * 0.76, size * 0.13);
  eye(ctx, cx - size * 0.15, size * 0.46, size * 0.05, false);
  eye(ctx, cx + size * 0.15, size * 0.46, size * 0.05, false);
  brow(ctx, cx - size * 0.23, size * 0.39, cx - size * 0.07, size * 0.39, size * 0.02, m.hair);
  brow(ctx, cx + size * 0.07, size * 0.39, cx + size * 0.23, size * 0.39, size * 0.02, m.hair);
  nose(ctx, size, m.skin, m.shade);
  // friendly small smile
  ctx.strokeStyle = "#a85f5f";
  ctx.lineWidth = size * 0.02;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.10, size * 0.70);
  ctx.quadraticCurveTo(cx, size * 0.75, cx + size * 0.10, size * 0.70);
  ctx.stroke();
  comicLabel(ctx, size, "Rubio");
}

function drawHegseth(ctx, size, m) {
  faceBase(ctx, size, m.skin, m.shade);
  const cx = size / 2;
  // slick dark hair, swept side part
  ctx.fillStyle = m.hair;
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.40, size * 0.30);
  ctx.bezierCurveTo(cx - size * 0.42, size * 0.06, cx + size * 0.42, size * 0.06,
    cx + size * 0.40, size * 0.30);
  ctx.lineTo(cx + size * 0.20, size * 0.24);
  ctx.bezierCurveTo(cx, size * 0.16, cx - size * 0.10, size * 0.20, cx - size * 0.30, size * 0.26);
  ctx.closePath();
  ctx.fill();
  // clean strong jaw shading
  ctx.save();
  ctx.globalAlpha = 0.15;
  ellipse(ctx, cx, size * 0.70, size * 0.30, size * 0.14, m.shade);
  ctx.restore();
  eye(ctx, cx - size * 0.15, size * 0.46, size * 0.05, false);
  eye(ctx, cx + size * 0.15, size * 0.46, size * 0.05, false);
  brow(ctx, cx - size * 0.23, size * 0.40, cx - size * 0.07, size * 0.40, size * 0.022, m.hair);
  brow(ctx, cx + size * 0.07, size * 0.40, cx + size * 0.23, size * 0.40, size * 0.022, m.hair);
  nose(ctx, size, m.skin, m.shade);
  ctx.strokeStyle = "#a85f5f";
  ctx.lineWidth = size * 0.02;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.09, size * 0.71);
  ctx.lineTo(cx + size * 0.09, size * 0.71);
  ctx.stroke();
  comicLabel(ctx, size, "Hegseth");
}

function drawGabbard(ctx, size, m) {
  faceBase(ctx, size, m.skin, m.shade);
  const cx = size / 2;
  // long dark hair framing the face
  ctx.fillStyle = m.hair;
  ctx.beginPath();
  ctx.ellipse(cx, size * 0.30, size * 0.44, size * 0.30, 0, Math.PI, 0);
  ctx.fill();
  // long side panels
  ctx.fillRect(cx - size * 0.46, size * 0.22, size * 0.14, size * 0.62);
  ctx.fillRect(cx + size * 0.32, size * 0.22, size * 0.14, size * 0.62);
  // signature white/gray streak
  ctx.fillStyle = "#e8e8ea";
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.30, size * 0.16);
  ctx.lineTo(cx - size * 0.22, size * 0.16);
  ctx.lineTo(cx - size * 0.30, size * 0.50);
  ctx.lineTo(cx - size * 0.40, size * 0.48);
  ctx.closePath();
  ctx.fill();
  eye(ctx, cx - size * 0.15, size * 0.46, size * 0.052, false);
  eye(ctx, cx + size * 0.15, size * 0.46, size * 0.052, false);
  brow(ctx, cx - size * 0.23, size * 0.39, cx - size * 0.07, size * 0.40, size * 0.018, m.hair);
  brow(ctx, cx + size * 0.07, size * 0.40, cx + size * 0.23, size * 0.39, size * 0.018, m.hair);
  nose(ctx, size, m.skin, m.shade);
  ctx.strokeStyle = "#b25c6c";
  ctx.lineWidth = size * 0.02;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.09, size * 0.70);
  ctx.quadraticCurveTo(cx, size * 0.74, cx + size * 0.09, size * 0.70);
  ctx.stroke();
  comicLabel(ctx, size, "Gabbard");
}

function drawVivek(ctx, size, m) {
  faceBase(ctx, size, m.skin, m.shade);
  const cx = size / 2;
  // thick dark hair
  ctx.fillStyle = m.hair;
  ctx.beginPath();
  ctx.ellipse(cx, size * 0.28, size * 0.40, size * 0.24, 0, Math.PI, 0);
  ctx.fill();
  ctx.fillRect(cx - size * 0.40, size * 0.16, size * 0.80, size * 0.14);
  eye(ctx, cx - size * 0.15, size * 0.45, size * 0.052, false);
  eye(ctx, cx + size * 0.15, size * 0.45, size * 0.052, false);
  brow(ctx, cx - size * 0.23, size * 0.38, cx - size * 0.07, size * 0.39, size * 0.02, m.hair);
  brow(ctx, cx + size * 0.07, size * 0.39, cx + size * 0.23, size * 0.38, size * 0.02, m.hair);
  nose(ctx, size, m.skin, m.shade);
  // big toothy grin
  ctx.fillStyle = "#7a3a3a";
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.16, size * 0.68);
  ctx.quadraticCurveTo(cx, size * 0.82, cx + size * 0.16, size * 0.68);
  ctx.quadraticCurveTo(cx, size * 0.72, cx - size * 0.16, size * 0.68);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.14, size * 0.685);
  ctx.quadraticCurveTo(cx, size * 0.74, cx + size * 0.14, size * 0.685);
  ctx.quadraticCurveTo(cx, size * 0.70, cx - size * 0.14, size * 0.685);
  ctx.fill();
  comicLabel(ctx, size, "Ramaswamy");
}

function drawNoem(ctx, size, m) {
  faceBase(ctx, size, m.skin, m.shade);
  const cx = size / 2;
  // brown wavy hair, voluminous
  ctx.fillStyle = m.hair;
  ctx.beginPath();
  ctx.ellipse(cx, size * 0.28, size * 0.46, size * 0.30, 0, Math.PI, 0);
  ctx.fill();
  // wavy side volume
  ellipse(ctx, cx - size * 0.42, size * 0.40, size * 0.12, size * 0.22, m.hair);
  ellipse(ctx, cx + size * 0.42, size * 0.40, size * 0.12, size * 0.22, m.hair);
  ellipse(ctx, cx - size * 0.38, size * 0.60, size * 0.09, size * 0.16, m.hair);
  ellipse(ctx, cx + size * 0.38, size * 0.60, size * 0.09, size * 0.16, m.hair);
  eye(ctx, cx - size * 0.15, size * 0.46, size * 0.052, false);
  eye(ctx, cx + size * 0.15, size * 0.46, size * 0.052, false);
  brow(ctx, cx - size * 0.23, size * 0.39, cx - size * 0.07, size * 0.40, size * 0.016, m.hair);
  brow(ctx, cx + size * 0.07, size * 0.40, cx + size * 0.23, size * 0.39, size * 0.016, m.hair);
  nose(ctx, size, m.skin, m.shade);
  ctx.strokeStyle = "#c05c6c";
  ctx.lineWidth = size * 0.022;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.10, size * 0.70);
  ctx.quadraticCurveTo(cx, size * 0.75, cx + size * 0.10, size * 0.70);
  ctx.stroke();
  comicLabel(ctx, size, "Noem");
}

function drawMiller(ctx, size, m) {
  faceBase(ctx, size, m.skin, m.shade);
  const cx = size / 2;
  // receding hairline — hair only on the sides/back, high forehead
  ctx.fillStyle = m.hair;
  ctx.beginPath();
  ctx.ellipse(cx, size * 0.20, size * 0.34, size * 0.12, 0, Math.PI, 0);
  ctx.fill();
  ellipse(ctx, cx - size * 0.34, size * 0.30, size * 0.07, size * 0.14, m.hair);
  ellipse(ctx, cx + size * 0.34, size * 0.30, size * 0.07, size * 0.14, m.hair);
  // narrow face shading (pull cheeks in)
  ctx.save();
  ctx.globalAlpha = 0.20;
  ellipse(ctx, cx - size * 0.26, size * 0.55, size * 0.10, size * 0.22, m.shade);
  ellipse(ctx, cx + size * 0.26, size * 0.55, size * 0.10, size * 0.22, m.shade);
  ctx.restore();
  // light stubble
  ctx.save();
  ctx.globalAlpha = 0.18;
  ellipse(ctx, cx, size * 0.70, size * 0.24, size * 0.14, "#555");
  ctx.restore();
  eye(ctx, cx - size * 0.14, size * 0.47, size * 0.048, true);
  eye(ctx, cx + size * 0.14, size * 0.47, size * 0.048, true);
  brow(ctx, cx - size * 0.22, size * 0.41, cx - size * 0.06, size * 0.41, size * 0.02, m.hair);
  brow(ctx, cx + size * 0.06, size * 0.41, cx + size * 0.22, size * 0.41, size * 0.02, m.hair);
  nose(ctx, size, m.skin, m.shade);
  ctx.strokeStyle = "#9a5c5c";
  ctx.lineWidth = size * 0.018;
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.08, size * 0.72);
  ctx.lineTo(cx + size * 0.08, size * 0.72);
  ctx.stroke();
  comicLabel(ctx, size, "Miller");
}

// ---------------------------------------------------------------------------
// Roster
// ---------------------------------------------------------------------------

// Only characters we have real photos for. Drop the photo into
// assets/faces/<id>.(jpg|png) and it maps onto the avatar's face.
export const CABINET = [
  { id: "trump",   name: "Donald Trump",  skin: "#e8a76b", shade: "#c07b3a", hair: "#f2d06b", suit: "#1c2a4a", draw: drawTrump },
  { id: "vance",   name: "JD Vance",      skin: "#e8c4a0", shade: "#b88a5c", hair: "#2a221c", suit: "#23304f", draw: drawVance },
  { id: "rfk",     name: "RFK Jr.",       skin: "#d6a878", shade: "#a87a4c", hair: "#9a9a9a", suit: "#21304a", draw: drawRFK },
];

// ---------------------------------------------------------------------------
// Face texture cache — build once per member, reuse for repeated avatars.
// ---------------------------------------------------------------------------

const FACE_SIZE = 256;
const _faceTextureCache = new Map();
const FACE_EXTS = ["png", "jpg", "jpeg", "webp"];

// Attempt to load a user-supplied photo for this member and cover-fit it over the
// drawn fallback face. Tries several extensions; silently keeps the fallback if none exist.
function tryLoadRealFace(ctx, texture, id, extIdx = 0) {
  if (extIdx >= FACE_EXTS.length) return;
  const img = new Image();
  img.onload = () => {
    try {
      const cw = ctx.canvas.width, ch = ctx.canvas.height;
      // cover-fit (center-crop) the photo into the square face canvas
      const scale = Math.max(cw / img.width, ch / img.height);
      const dw = img.width * scale, dh = img.height * scale;
      ctx.drawImage(img, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
      texture.needsUpdate = true;
    } catch (_e) { /* keep fallback */ }
  };
  img.onerror = () => tryLoadRealFace(ctx, texture, id, extIdx + 1);
  img.src = `assets/faces/${id}.${FACE_EXTS[extIdx]}`;
}

function makeFaceTexture(member) {
  const cached = _faceTextureCache.get(member.id);
  if (cached) return cached;

  let texture;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = FACE_SIZE;
    canvas.height = FACE_SIZE;
    const ctx = canvas.getContext("2d");

    // background = skin tone (so head silhouette + texture edges blend)
    ctx.fillStyle = member.skin;
    ctx.fillRect(0, 0, FACE_SIZE, FACE_SIZE);

    if (typeof member.draw === "function") {
      member.draw(ctx, FACE_SIZE, member);
    }

    texture = new THREE.CanvasTexture(canvas);
    // Try to overlay a REAL photo the user dropped in assets/faces/<id>.(jpg|png|jpeg|webp).
    // If present, it cover-fits over the drawn fallback and the texture refreshes live.
    tryLoadRealFace(ctx, texture, member.id);
    // smooth / high-res look against the blocky body (NearestFilter OFF):
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = 4;
    if (THREE.SRGBColorSpace) texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;
  } catch (err) {
    // Never throw — fall back to a flat skin-tone texture stand-in.
    texture = null;
  }

  _faceTextureCache.set(member.id, texture);
  return texture;
}

// Draw a member's face (caricature + real-photo overlay if present) into a 2D
// canvas — used by the menu character preview.
export function drawMemberFace(canvas, memberIndex) {
  const member = CABINET[wrapIndex(memberIndex)];
  const ctx = canvas.getContext("2d");
  const cw = canvas.width, ch = canvas.height;
  ctx.clearRect(0, 0, cw, ch);
  ctx.fillStyle = member.skin; ctx.fillRect(0, 0, cw, ch);
  try { if (typeof member.draw === "function") member.draw(ctx, cw, member); } catch (_e) {}
  let i = 0;
  const tryNext = () => {
    if (i >= FACE_EXTS.length) return;
    const im = new Image();
    im.onload = () => {
      const s = Math.max(cw / im.width, ch / im.height);
      const dw = im.width * s, dh = im.height * s;
      ctx.drawImage(im, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
    };
    im.onerror = () => { i++; tryNext(); };
    im.src = `assets/faces/${member.id}.${FACE_EXTS[i]}`;
  };
  tryNext();
}

// ---------------------------------------------------------------------------
// Avatar builder
// ---------------------------------------------------------------------------

function wrapIndex(memberIndex) {
  const n = CABINET.length;
  let i = Math.floor(Number(memberIndex) || 0) % n;
  if (i < 0) i += n;
  return i;
}

function box(w, h, d, color) {
  const geo = new THREE.BoxGeometry(w, h, d);
  const mat = new THREE.MeshLambertMaterial({ color });
  return new THREE.Mesh(geo, mat);
}

/**
 * Build a full blocky cabinet-member avatar.
 * Roughly 1.8 blocks tall, feet at y=0, facing +Z.
 * @param {number} memberIndex index into CABINET (wraps via modulo)
 * @returns {THREE.Group}
 */
export function makeCabinetAvatar(memberIndex) {
  const member = CABINET[wrapIndex(memberIndex)];
  const group = new THREE.Group();
  group.name = `cabinet:${member.id}`;

  try {
    const skinColor = new THREE.Color(member.skin);
    const suitColor = new THREE.Color(member.suit);
    const legColor = new THREE.Color(0x1a1a22);

    // ---- Legs (two) ----  feet at y=0
    const legH = 0.7;
    const legW = 0.22;
    const legL = box(legW, legH, legW, legColor);
    legL.position.set(-0.13, legH / 2, 0);
    const legR = box(legW, legH, legW, legColor);
    legR.position.set(0.13, legH / 2, 0);
    group.add(legL, legR);

    // ---- Torso (suit jacket) ----
    const torsoH = 0.6;
    const torsoW = 0.55;
    const torsoD = 0.28;
    const torsoY = legH + torsoH / 2;
    const torso = box(torsoW, torsoH, torsoD, suitColor);
    torso.position.set(0, torsoY, 0);
    group.add(torso);

    // white shirt strip down the front
    const shirt = box(0.16, torsoH * 0.92, 0.02, 0xf2f2f2);
    shirt.position.set(0, torsoY, torsoD / 2 + 0.01);
    group.add(shirt);

    // red tie over the shirt (slightly proud of the shirt)
    const tie = box(0.07, torsoH * 0.7, 0.02, 0xc0202a);
    tie.position.set(0, torsoY - 0.03, torsoD / 2 + 0.025);
    group.add(tie);

    // tie knot
    const knot = box(0.06, 0.06, 0.02, 0xa01820);
    knot.position.set(0, torsoY + torsoH * 0.32, torsoD / 2 + 0.03);
    group.add(knot);

    // ---- Arms (suit sleeves + skin hands) ----
    const armH = 0.55;
    const armW = 0.16;
    const armY = torsoY + 0.02;
    const armX = torsoW / 2 + armW / 2 - 0.01;
    for (const sign of [-1, 1]) {
      const sleeve = box(armW, armH * 0.78, armW, suitColor);
      sleeve.position.set(sign * armX, armY + armH * 0.11, 0);
      group.add(sleeve);
      const hand = box(armW, armH * 0.22, armW, skinColor);
      hand.position.set(sign * armX, armY - armH * 0.39, 0);
      group.add(hand);
    }

    // ---- Head ----
    const headSize = 0.5;
    const headY = torsoY + torsoH / 2 + headSize / 2;

    const faceTex = makeFaceTexture(member);
    const skinMat = new THREE.MeshLambertMaterial({ color: skinColor });
    const faceMat = faceTex
      ? new THREE.MeshLambertMaterial({ map: faceTex })
      : skinMat;

    // BoxGeometry material order: +X, -X, +Y, -Y, +Z, -Z.
    // Caricature on the FRONT (+Z); skin tone everywhere else.
    const headMats = [skinMat, skinMat, skinMat, skinMat, faceMat, skinMat];
    const headGeo = new THREE.BoxGeometry(headSize, headSize, headSize);
    const head = new THREE.Mesh(headGeo, headMats);
    head.position.set(0, headY, 0);
    head.name = "cabinet-head";
    group.add(head);

    // Optional flair: Musk gets a slightly different (techy gray) jacket sheen
    // handled purely via suit color in the roster — nothing extra required.

    // shadows (cheap, matches other meshes if the scene uses them)
    group.traverse((o) => {
      if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; }
    });

    group.userData.cabinet = { id: member.id, name: member.name };
  } catch (err) {
    // Never throw — return whatever we have (possibly partial/empty group).
  }

  return group;
}

/**
 * Lightweight identity lookup (wraps via modulo).
 * @param {number} memberIndex
 * @returns {{id:string,name:string}}
 */
export function cabinetMember(memberIndex) {
  const m = CABINET[wrapIndex(memberIndex)];
  return { id: m.id, name: m.name };
}

/** Number of distinct caricatures in the roster. */
export function cabinetCount() {
  return CABINET.length;
}

export default { CABINET, makeCabinetAvatar, cabinetMember, cabinetCount };
