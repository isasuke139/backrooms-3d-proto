/**
 * Presentation, Three.js WebGL PBR renderer, dynamic shadows, PMREM reflections,
 * world-scaled UV builders, high-poly level architecture, dual texture loader,
 * and HUD binding.
 *
 * Intentionally separated from pure domain modules:
 *   - ./lore_data.js
 *   - ./world_gen.js
 *   - ./transition_rules.js
 *   - ./audio_synth.js
 *
 * Source: The Backrooms Wiki (Fandom) — https://backrooms.fandom.com/wiki/Backrooms_Wiki
 * License: CC-BY-SA-3.0 — https://creativecommons.org/licenses/by-sa/3.0/
 */

import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { APP_VERSION, LEVELS, LICENSE_INFO, getLevelData } from "./lore_data.js";
import {
  CELL_SIZE,
  CELL_TYPES,
  CHUNK_CELLS,
  CHUNK_WORLD_SIZE,
  ChunkManager,
  SOLID_CELL_TYPES,
  createProceduralTextureCanvas,
  hashStringToSeed,
  resolveTextureCandidates,
} from "./world_gen.js";
import { TRIGGER_TYPES, evaluateTransition } from "./transition_rules.js";
import { BackroomsAudio } from "./audio_synth.js";

const STAND_EYE_HEIGHT = 1.68;
const CROUCH_EYE_HEIGHT = 1.02;
const PLAYER_EYE_HEIGHT = STAND_EYE_HEIGHT;
const PLAYER_RADIUS = 0.42;
const WALK_SPEED = 5.2;
const SPRINT_SPEED = 8.0;
const CROUCH_SPEED = 2.7;
const JUMP_VELOCITY = 5.6;
const GRAVITY = 15.5;
const POINT_LIGHT_POOL_SIZE = 6;
export const ENABLE_L0_NON_EUCLIDEAN_SHIFT = false;

// ---------------------------------------------------------------------------
// DOM References
// ---------------------------------------------------------------------------
const ui = {
  viewport: document.getElementById("viewport"),
  camcorderVignette: document.getElementById("camcorder-vignette"),
  underwaterVignette: document.getElementById("underwater-vignette"),
  overlay: document.getElementById("start-overlay"),
  btnEnter: document.getElementById("btn-enter"),
  btnWikiModal: document.getElementById("btn-wiki-modal"),
  btnCloseModal: document.getElementById("btn-close-modal"),
  wikiModal: document.getElementById("wiki-modal"),
  wikiModalBody: document.getElementById("wiki-modal-body"),
  seedInput: document.getElementById("seed-input"),
  levelSelect: document.getElementById("level-select"),
  entitiesToggle: document.getElementById("entities-toggle"),
  spectatorToggle: document.getElementById("spectator-toggle"),
  hud: document.getElementById("hud"),
  hudBadge: document.getElementById("hud-class-badge"),
  hudLevelName: document.getElementById("hud-level-name"),
  hudLevelSub: document.getElementById("hud-level-sub"),
  hudClassLabel: document.getElementById("hud-class-label"),
  hudCoords: document.getElementById("hud-coords"),
  hudChunk: document.getElementById("hud-chunk"),
  hudActiveChunks: document.getElementById("hud-active-chunks"),
  hudSeed: document.getElementById("hud-seed"),
  hudTexStatus: document.getElementById("hud-tex-status"),
  hudKeyStatus: document.getElementById("hud-key-status"),
  hudL3999Label: document.getElementById("hud-l3999-label"),
  hudL3999Status: document.getElementById("hud-l3999-status"),
  hudFlashlight: document.getElementById("hud-flashlight"),
  natatoriumCharge: document.getElementById("natatorium-charge"),
  natatoriumChargeLabel: document.getElementById("natatorium-charge-label"),
  natatoriumChargeFill: document.getElementById("natatorium-charge-fill"),
  l3999Modal: document.getElementById("l3999-modal"),
  l3999ModalTitle: document.getElementById("l3999-modal-title"),
  l3999ModalBody: document.getElementById("l3999-modal-body"),
  btnCloseL3999Modal: document.getElementById("btn-close-l3999-modal"),
  hudMode: document.getElementById("hud-mode"),
  hudMmoMode: document.getElementById("hud-mmo-mode"),
  startVersion: document.getElementById("start-version"),
  hudVersion: document.getElementById("hud-version"),
  hudPrompt: document.getElementById("hud-prompt"),
  hudLogs: document.getElementById("hud-logs"),
  hudAttribution: document.getElementById("hud-attribution"),
  glitchFlash: document.getElementById("glitch-flash"),
  blackoutBanner: document.getElementById("blackout-banner"),
  spectatorBanner: document.getElementById("spectator-banner"),
  compassNeedle: document.getElementById("compass-needle"),
};

// ---------------------------------------------------------------------------
// Geometry & Canvas Procedural Helpers (World-Scaled UVs, Signage, Halos)
// ---------------------------------------------------------------------------

/**
 * Rescale BoxGeometry UVs to world meters so thin walls, end-caps, pillars,
 * and wide partitions share uniform texture density without squishing.
 */
function createWorldScaledBoxGeometry(w, h, d, tileSize = 3.0) {
  const geo = new THREE.BoxGeometry(w, h, d);
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const uv = geo.attributes.uv;

  for (let i = 0; i < pos.count; i += 1) {
    const nx = Math.abs(norm.getX(i));
    const ny = Math.abs(norm.getY(i));
    const x = pos.getX(i) + w * 0.5;
    const y = pos.getY(i) + h * 0.5;
    const z = pos.getZ(i) + d * 0.5;

    if (nx > 0.5) {
      uv.setXY(i, z / tileSize, y / tileSize);
    } else if (ny > 0.5) {
      uv.setXY(i, x / tileSize, z / tileSize);
    } else {
      uv.setXY(i, x / tileSize, y / tileSize);
    }
  }
  uv.needsUpdate = true;
  return geo;
}

/**
 * Build true curved colonnade wall section with arched cutout (Level 0 alt.png).
 */
function createArchedDividerGeometry(width, height, depth, tileSize = 3.0) {
  const shape = new THREE.Shape();
  const hw = width * 0.5;
  const kneeH = 1.05;
  const pillarW = 0.34;
  const archHalfSpan = Math.max(0.45, hw - pillarW);
  const springY = Math.max(kneeH + 0.15, height - 0.65 - archHalfSpan * 0.72);
  const archR = archHalfSpan;

  // Outer rectangle
  shape.moveTo(-hw, 0);
  shape.lineTo(hw, 0);
  shape.lineTo(hw, height);
  shape.lineTo(-hw, height);
  shape.closePath();

  // Inner arched opening hole
  const hole = new THREE.Path();
  hole.moveTo(-archHalfSpan, kneeH);
  hole.lineTo(-archHalfSpan, springY);
  hole.absarc(0, springY, archR, Math.PI, 0, true);
  hole.lineTo(archHalfSpan, kneeH);
  hole.closePath();
  shape.holes.push(hole);

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: 0.02,
    bevelSize: 0.02,
    bevelSegments: 2,
    curveSegments: 14,
  });
  geo.translate(0, 0, -depth * 0.5);

  // World-scale UVs for clean wallpaper projection
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i += 1) {
    const nx = Math.abs(norm.getX(i));
    const ny = Math.abs(norm.getY(i));
    if (nx > 0.5) uv.setXY(i, (pos.getZ(i) + depth * 0.5) / tileSize, pos.getY(i) / tileSize);
    else if (ny > 0.5) uv.setXY(i, (pos.getX(i) + hw) / tileSize, (pos.getZ(i) + depth * 0.5) / tileSize);
    else uv.setXY(i, (pos.getX(i) + hw) / tileSize, pos.getY(i) / tileSize);
  }
  uv.needsUpdate = true;
  return geo;
}

/**
 * Sculpted unbranded sedan body profile (Level 1 parking lot).
 */
function createSedanBodyGeometry(length = 2.2, width = 1.6) {
  const shape = new THREE.Shape();
  const hl = length * 0.5;
  shape.moveTo(-hl, 0.25);
  shape.lineTo(hl, 0.25);
  shape.lineTo(hl, 0.68);
  shape.lineTo(hl * 0.56, 0.78);
  shape.lineTo(hl * 0.28, 1.24);
  shape.lineTo(-hl * 0.42, 1.24);
  shape.lineTo(-hl * 0.72, 0.80);
  shape.lineTo(-hl, 0.74);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: width,
    bevelEnabled: true,
    bevelThickness: 0.04,
    bevelSize: 0.04,
    bevelSegments: 2,
  });
  geo.translate(0, 0, -width * 0.5);
  return geo;
}

let GEO_BATCH_SEQ = 0;
let MAT_BATCH_SEQ = 0;

function markSharedGeo(geo) {
  geo.userData = { ...(geo.userData || {}), sharedGeo: true };
  return geo;
}

const SHARED_GEOS = {
  box: markSharedGeo(new THREE.BoxGeometry(1, 1, 1)),
  plane: markSharedGeo(new THREE.PlaneGeometry(1, 1)),
  cyl10: markSharedGeo(new THREE.CylinderGeometry(1, 1, 1, 10)),
  wheelStop: markSharedGeo(new THREE.CylinderGeometry(0.13, 0.17, 1.75, 4)),
  arrowHead: markSharedGeo(new THREE.ConeGeometry(0.38, 0.55, 3)),
  torusValve: markSharedGeo(new THREE.TorusGeometry(0.15, 0.03, 7, 14)),
  foliage: markSharedGeo(new THREE.IcosahedronGeometry(0.65, 1)),
};

const SHARED_BOX_CACHE = new Map();
function getSharedBoxGeo(w, h, d, tileSize = 3.0) {
  const key = `${w.toFixed(2)}:${h.toFixed(2)}:${d.toFixed(2)}:${tileSize.toFixed(1)}`;
  if (SHARED_BOX_CACHE.has(key)) return SHARED_BOX_CACHE.get(key);
  const geo = markSharedGeo(createWorldScaledBoxGeometry(w, h, d, tileSize));
  SHARED_BOX_CACHE.set(key, geo);
  return geo;
}

const SHARED_PLANE_CACHE = new Map();
function getSharedWorldPlaneGeo(w, d, tileSize = 2.4) {
  const key = `${w.toFixed(2)}:${d.toFixed(2)}:${tileSize.toFixed(2)}`;
  if (SHARED_PLANE_CACHE.has(key)) return SHARED_PLANE_CACHE.get(key);
  const geo = new THREE.PlaneGeometry(w, d);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i += 1) {
    uv.setXY(i, (pos.getX(i) + w * 0.5) / tileSize, (pos.getY(i) + d * 0.5) / tileSize);
  }
  uv.needsUpdate = true;
  markSharedGeo(geo);
  SHARED_PLANE_CACHE.set(key, geo);
  return geo;
}

const SHARED_ARCH_CACHE = new Map();
function getSharedArchedDividerGeo(w, h, d, tileSize = 3.0) {
  const key = `${w.toFixed(2)}:${h.toFixed(2)}:${d.toFixed(2)}:${tileSize.toFixed(2)}`;
  if (SHARED_ARCH_CACHE.has(key)) return SHARED_ARCH_CACHE.get(key);
  const geo = markSharedGeo(createArchedDividerGeometry(w, h, d, tileSize));
  SHARED_ARCH_CACHE.set(key, geo);
  return geo;
}

const L37_TILE_SIZE = 1.8; // tex_l37_white_tile.jpg is 10x10 -> exact 18cm x 18cm square ceramic pool tiles everywhere

function applyWorldPlanarUV(geo, tileSize = L37_TILE_SIZE) {
  geo.computeVertexNormals();
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const uv = geo.attributes.uv;
  if (!pos || !norm || !uv) return geo;
  for (let i = 0; i < pos.count; i += 1) {
    const nx = Math.abs(norm.getX(i));
    const ny = Math.abs(norm.getY(i));
    if (nx > 0.5) {
      uv.setXY(i, pos.getZ(i) / tileSize, pos.getY(i) / tileSize);
    } else if (ny > 0.5) {
      uv.setXY(i, pos.getX(i) / tileSize, pos.getZ(i) / tileSize);
    } else {
      uv.setXY(i, pos.getX(i) / tileSize, pos.getY(i) / tileSize);
    }
  }
  uv.needsUpdate = true;
  return geo;
}

const SHARED_L37_CYL_CACHE = new Map();
function getL37CylinderGeo(radius, height, radialSegs = 28, openEnded = false, tileSize = L37_TILE_SIZE) {
  const key = `${radius.toFixed(3)}:${height.toFixed(2)}:${radialSegs}:${openEnded ? 1 : 0}:${tileSize.toFixed(2)}`;
  if (SHARED_L37_CYL_CACHE.has(key)) return SHARED_L37_CYL_CACHE.get(key);
  const geo = new THREE.CylinderGeometry(radius, radius, height, radialSegs, 1, openEnded);
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const uv = geo.attributes.uv;
  const circ = 2 * Math.PI * radius;
  for (let i = 0; i < pos.count; i += 1) {
    const ny = Math.abs(norm.getY(i));
    if (ny > 0.5) {
      // Flat top/bottom caps: planar XZ world scale
      uv.setXY(i, pos.getX(i) / tileSize, pos.getZ(i) / tileSize);
    } else {
      // Side wall: exact square tiles around circumference & vertically
      uv.setXY(i, (uv.getX(i) * circ) / tileSize, (uv.getY(i) * height) / tileSize);
    }
  }
  uv.needsUpdate = true;
  markSharedGeo(geo);
  SHARED_L37_CYL_CACHE.set(key, geo);
  return geo;
}

const SHARED_CURVE_CACHE = new Map();
function getSharedCurvedWallGeo(innerR, thickness, height, startAng, endAng, segs = 32, tileSize = L37_TILE_SIZE) {
  const key = `${innerR.toFixed(2)}:${thickness.toFixed(2)}:${height.toFixed(2)}:${startAng.toFixed(2)}:${endAng.toFixed(2)}:${segs}:${tileSize.toFixed(2)}`;
  if (SHARED_CURVE_CACHE.has(key)) return SHARED_CURVE_CACHE.get(key);
  const outerR = innerR + thickness;
  const shape = new THREE.Shape();
  shape.absarc(0, 0, outerR, startAng, endAng, false);
  shape.absarc(0, 0, innerR, endAng, startAng, true);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false, curveSegments: segs });
  // Rotate so XY arc lies flat on XZ floor, extruding vertically along +Y (0..height)
  geo.rotateX(Math.PI / 2);
  geo.translate(0, height, 0);
  // Seamless cylindrical arc UVs so white ceramic tile grout flows naturally around curves
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const midR = innerR + thickness * 0.5;
  for (let i = 0; i < pos.count; i += 1) {
    const px = pos.getX(i);
    const py = pos.getY(i);
    const pz = pos.getZ(i);
    const ang = Math.atan2(pz, px);
    uv.setXY(i, (ang * midR) / tileSize, py / tileSize);
  }
  uv.needsUpdate = true;
  geo.computeVertexNormals();
  markSharedGeo(geo);
  SHARED_CURVE_CACHE.set(key, geo);
  return geo;
}

function createPortholeWallGeometry(width, height, depth, holeCount = 3, holeR = 0.72) {
  const shape = new THREE.Shape();
  const hw = width * 0.5;
  shape.moveTo(-hw, 0);
  shape.lineTo(hw, 0);
  shape.lineTo(hw, height);
  shape.lineTo(-hw, height);
  shape.closePath();
  const usable = width - holeR * 2 - 0.3;
  for (let i = 0; i < holeCount; i += 1) {
    const hx = holeCount === 1 ? 0 : -usable * 0.5 + (usable * i) / (holeCount - 1);
    const hole = new THREE.Path();
    hole.absarc(hx, Math.min(height * 0.44, 2.2), holeR, 0, Math.PI * 2, true);
    shape.holes.push(hole);
  }
  const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 16 });
  geo.translate(0, 0, -depth * 0.5);
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i += 1) {
    if (Math.abs(norm.getX(i)) > 0.5) uv.setXY(i, (pos.getZ(i) + depth * 0.5) / L37_TILE_SIZE, pos.getY(i) / L37_TILE_SIZE);
    else if (Math.abs(norm.getY(i)) > 0.5) uv.setXY(i, (pos.getX(i) + hw) / L37_TILE_SIZE, (pos.getZ(i) + depth * 0.5) / L37_TILE_SIZE);
    else uv.setXY(i, (pos.getX(i) + hw) / L37_TILE_SIZE, pos.getY(i) / L37_TILE_SIZE);
  }
  uv.needsUpdate = true;
  markSharedGeo(geo);
  return geo;
}

const SHARED_PIPE_CACHE = new Map();
function getSharedPipeGeometry(radius, length, radialSegs = 12) {
  const key = `${radius.toFixed(3)}:${length.toFixed(2)}:${radialSegs}`;
  if (SHARED_PIPE_CACHE.has(key)) return SHARED_PIPE_CACHE.get(key);
  const geo = new THREE.CylinderGeometry(radius, radius, length, radialSegs);
  const uv = geo.attributes.uv;
  const vScale = Math.max(1, length / 1.6);
  for (let i = 0; i < uv.count; i += 1) {
    uv.setXY(i, uv.getX(i), uv.getY(i) * vScale);
  }
  uv.needsUpdate = true;
  markSharedGeo(geo);
  SHARED_PIPE_CACHE.set(key, geo);
  return geo;
}

/**
 * Collects repeated per-chunk geometries and flushes one InstancedMesh per
 * (geometry, material, receiveShadow, castShadow) bucket to dramatically slash draw calls.
 */
class ChunkInstanceBatcher {
  constructor() {
    this.buckets = new Map();
    this._mat4 = new THREE.Matrix4();
    this._quat = new THREE.Quaternion();
    this._euler = new THREE.Euler();
    this._pos = new THREE.Vector3();
    this._scale = new THREE.Vector3();
  }

  add(geo, mat, { x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1, receiveShadow = false, castShadow = false } = {}) {
    if (!geo._batchId) geo._batchId = ++GEO_BATCH_SEQ;
    if (!mat._batchId) mat._batchId = ++MAT_BATCH_SEQ;
    const key = `${geo._batchId}:${mat._batchId}:${receiveShadow ? 1 : 0}:${castShadow ? 1 : 0}`;
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { geo, mat, receiveShadow, castShadow, matrices: [] };
      this.buckets.set(key, bucket);
    }
    this._pos.set(x, y, z);
    this._euler.set(rx, ry, rz, "XYZ");
    this._quat.setFromEuler(this._euler);
    this._scale.set(sx, sy, sz);
    this._mat4.compose(this._pos, this._quat, this._scale);
    bucket.matrices.push(this._mat4.clone());
  }

  flushTo(group) {
    for (const bucket of this.buckets.values()) {
      const count = bucket.matrices.length;
      if (count === 0) continue;
      const inst = new THREE.InstancedMesh(bucket.geo, bucket.mat, count);
      inst.castShadow = Boolean(bucket.castShadow);
      inst.receiveShadow = Boolean(bucket.receiveShadow);
      for (let i = 0; i < count; i += 1) {
        inst.setMatrixAt(i, bucket.matrices[i]);
      }
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingBox();
      inst.computeBoundingSphere();
      group.add(inst);
    }
  }
}

function createPuddleFallbackTexture(isFalsePuddle = false) {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d");
  const grad = ctx.createRadialGradient(64, 64, 10, 64, 64, 60);
  if (isFalsePuddle) {
    grad.addColorStop(0, "rgba(104, 122, 130, 0.92)");
    grad.addColorStop(0.68, "rgba(62, 74, 80, 0.72)");
    grad.addColorStop(1, "rgba(32, 38, 40, 0)");
  } else {
    grad.addColorStop(0, "rgba(24, 32, 30, 0.85)");
    grad.addColorStop(0.7, "rgba(38, 46, 44, 0.45)");
    grad.addColorStop(1, "rgba(38, 46, 44, 0)");
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createDetailTexture(kind, repeatX = 1, repeatY = 1) {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d");

  if (kind === "wood_grain") {
    ctx.fillStyle = "#5c3d24";
    ctx.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 256; y += 6) {
      ctx.fillStyle = y % 18 === 0 ? "#482e18" : "#6c482c";
      ctx.fillRect(0, y, 256, 2 + (y % 3));
    }
    ctx.strokeStyle = "rgba(35, 20, 10, 0.35)";
    ctx.lineWidth = 2;
    for (let x = 0; x < 256; x += 64) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, 256);
      ctx.stroke();
    }
  } else if (kind === "cubicle_fabric") {
    ctx.fillStyle = "#697987";
    ctx.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 256; y += 4) {
      for (let x = 0; x < 256; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.07)";
        ctx.fillRect(x, y, 2, 2);
      }
    }
  } else if (kind === "arcade_carpet") {
    // Official File:Arcade2-scaled.jpg — woven navy/royal/slate blue patchwork carpet tiles
    const tones = ["#14244d", "#1a3066", "#214084", "#0f1c3d", "#2a4c94", "#1b336b"];
    const step = 32;
    for (let gy = 0; gy < 256; gy += step) {
      for (let gx = 0; gx < 256; gx += step) {
        const ti = ((gx / step) * 5 + (gy / step) * 7) % tones.length;
        ctx.fillStyle = tones[ti];
        ctx.fillRect(gx, gy, step, step);
        const grad = ctx.createLinearGradient(gx, gy, gx + step, gy + step);
        grad.addColorStop(0, "rgba(110, 155, 255, 0.12)");
        grad.addColorStop(0.5, "rgba(0, 0, 0, 0.0)");
        grad.addColorStop(1, "rgba(6, 12, 32, 0.24)");
        ctx.fillStyle = grad;
        ctx.fillRect(gx, gy, step, step);
        ctx.strokeStyle = "rgba(8, 14, 34, 0.35)";
        ctx.strokeRect(gx + 0.5, gy + 0.5, step - 1, step - 1);
      }
    }
    for (let y = 0; y < 256; y += 2) {
      ctx.fillStyle = y % 4 === 0 ? "rgba(255,255,255,0.035)" : "rgba(0,0,0,0.06)";
      ctx.fillRect(0, y, 256, 1);
    }
  } else if (kind === "foodcourt_color_tile") {
    // Official File:Level 3999.png — bright white/cream grid accented with purple, mint & charcoal square tiles
    ctx.fillStyle = "#524a58";
    ctx.fillRect(0, 0, 256, 256);
    const step = 32;
    const palette = ["#e9e4ec", "#e4dfe8", "#efeaf2", "#d9d3df", "#6c488f", "#7f5aa3", "#8ac3bf", "#453e4e"];
    for (let gy = 0; gy < 256; gy += step) {
      for (let gx = 0; gx < 256; gx += step) {
        const ix = gx / step;
        const iy = gy / step;
        const hVal = (ix * 17 + iy * 31 + ix * iy * 7) % 23;
        let col = palette[hVal % 4];
        if (hVal === 5 || hVal === 12 || hVal === 19) col = palette[4];
        else if (hVal === 8 || hVal === 16) col = palette[5];
        else if (hVal === 3 || hVal === 14) col = palette[6];
        else if (hVal === 10 || hVal === 21) col = palette[7];
        ctx.fillStyle = col;
        ctx.fillRect(gx + 1.5, gy + 1.5, step - 3, step - 3);
        ctx.fillStyle = "rgba(255,255,255,0.16)";
        ctx.fillRect(gx + 1.5, gy + 1.5, step - 3, 2);
      }
    }
  } else if (kind === "rosatin_panel_pink" || kind === "rosatin_panel_cyan") {
    // Official File:The_promised_Land.png — diffuser panel glowing bright white at rim with saturated center
    const isPink = kind === "rosatin_panel_pink";
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 256, 256);
    const gr = ctx.createRadialGradient(128, 128, 18, 128, 128, 126);
    if (isPink) {
      gr.addColorStop(0, "#ff48c8");
      gr.addColorStop(0.45, "#ff8ae0");
      gr.addColorStop(0.82, "#ffe5f8");
      gr.addColorStop(1, "#ffffff");
    } else {
      gr.addColorStop(0, "#2be8ff");
      gr.addColorStop(0.48, "#7ef4ff");
      gr.addColorStop(0.84, "#dffcff");
      gr.addColorStop(1, "#ffffff");
    }
    ctx.fillStyle = gr;
    ctx.fillRect(0, 0, 256, 256);
    ctx.strokeStyle = "#d0ccd6";
    ctx.lineWidth = 10;
    ctx.strokeRect(5, 5, 246, 246);
  } else if (kind === "walkway_belt") {
    // High-res 512px brushed anodized dark aluminum moving-walkway tread pallets (sterile modern airport/mall craft)
    c.width = 512;
    c.height = 512;
    ctx.fillStyle = "#262930";
    ctx.fillRect(0, 0, 512, 512);
    // Fine longitudinal anti-slip machined aluminum cleats
    for (let x = 22; x < 490; x += 8) {
      ctx.fillStyle = x % 16 === 0 ? "#3a3f4a" : "#2f333c";
      ctx.fillRect(x, 0, 4, 512);
      ctx.fillStyle = "rgba(18, 20, 24, 0.65)";
      ctx.fillRect(x + 4, 0, 2, 512);
    }
    // Pallet seam breaks (4 crisp horizontal anodized joints per tile)
    for (let y = 0; y < 512; y += 128) {
      ctx.fillStyle = "#16181d";
      ctx.fillRect(0, y, 512, 5);
      ctx.fillStyle = "rgba(210, 218, 228, 0.14)";
      ctx.fillRect(0, y + 5, 512, 2);
      ctx.fillStyle = "rgba(255, 255, 255, 0.04)";
      ctx.fillRect(0, y + 7, 512, 34);
    }
    // Pure sleek brushed dark aluminum cleats (NO flat blue game-pad chevrons — direction signaled by newel green/red LED pods!)
    ctx.fillStyle = "#191b20";
    ctx.fillRect(0, 0, 22, 512);
    ctx.fillRect(490, 0, 22, 512);
    ctx.fillStyle = "#d9bc4a";
    ctx.fillRect(13, 0, 6, 512);
    ctx.fillRect(493, 0, 6, 512);
  } else if (kind === "pink_cloud_sea") {
    // Solid rose-pink cloud sea with Cloud Trees under vivid blue sky ("The Plane of Clouds" outside Rosatin Hotel 2F+)
    const sky = ctx.createLinearGradient(0, 0, 0, 256);
    sky.addColorStop(0.0, "#4ea8ff");
    sky.addColorStop(0.46, "#9dd4ff");
    sky.addColorStop(0.56, "#ffc8e6");
    sky.addColorStop(0.76, "#ff90cb");
    sky.addColorStop(1.0, "#ee68b2");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 20; i += 1) {
      const cx = (i * 53) % 256;
      const cy = 132 + ((i * 19) % 78);
      const r = 24 + (i % 4) * 12;
      const cg = ctx.createRadialGradient(cx, cy - 4, 2, cx, cy, r);
      cg.addColorStop(0, "rgba(255, 236, 248, 0.96)");
      cg.addColorStop(0.65, "rgba(255, 160, 212, 0.93)");
      cg.addColorStop(1, "rgba(238, 104, 178, 0.0)");
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }
    // Clean pastel sky-to-cloud horizon ("The Plane of Clouds" outside Rosatin Hotel 2F+) — 3D Cloud Trees live in scene!
    for (let i = 0; i < 24; i += 1) {
      const cx = (i * 53 + 17) % 256;
      const cy = 140 + ((i * 19) % 86);
      const r = 24 + (i % 4) * 12;
      const cg = ctx.createRadialGradient(cx, cy - 4, 2, cx, cy, r);
      cg.addColorStop(0, "rgba(255, 240, 250, 0.96)");
      cg.addColorStop(0.62, "rgba(255, 168, 218, 0.90)");
      cg.addColorStop(1, "rgba(238, 104, 178, 0.0)");
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (kind === "void_starfield") {
    // High-res deep black-violet Void dotted with crisp tiny pinpoint stars seen through Neon Natatorium windows
    c.width = 512;
    c.height = 512;
    const vg = ctx.createLinearGradient(0, 0, 0, 512);
    vg.addColorStop(0.0, "#04010a");
    vg.addColorStop(0.45, "#0d041d");
    vg.addColorStop(1.0, "#190730");
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 7; i += 1) {
      const nx = (i * 89 + 47) % 512;
      const ny = 60 + ((i * 73) % 360);
      const ng = ctx.createRadialGradient(nx, ny, 6, nx, ny, 118);
      ng.addColorStop(0, i % 2 === 0 ? "rgba(182, 66, 255, 0.14)" : "rgba(76, 172, 255, 0.09)");
      ng.addColorStop(1, "rgba(0, 0, 0, 0.0)");
      ctx.fillStyle = ng;
      ctx.fillRect(0, 0, 512, 512);
    }
    for (let i = 0; i < 420; i += 1) {
      const sx = (i * 197 + (i % 11) * 37) % 512;
      const sy = (i * 131 + (i % 7) * 53) % 512;
      const r = i % 29 === 0 ? 1.55 : i % 9 === 0 ? 1.05 : 0.6;
      const alpha = i % 29 === 0 ? 0.96 : i % 9 === 0 ? 0.82 : 0.52;
      ctx.fillStyle = i % 13 === 0 ? `rgba(255, 200, 250, ${alpha})` : i % 11 === 0 ? `rgba(170, 238, 255, ${alpha})` : `rgba(255,255,255,${alpha})`;
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (kind === "car_wheel_spoke") {
    // Crisp 5-spoke metallic alloy wheel rim face (eliminates flat grey circular coin!)
    c.width = 128; c.height = 128;
    ctx.fillStyle = "#1c1e24"; ctx.fillRect(0, 0, 128, 128);
    ctx.fillStyle = "#b4bcc8";
    ctx.beginPath(); ctx.arc(64, 64, 58, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#262830";
    ctx.beginPath(); ctx.arc(64, 64, 48, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "#cdd4df";
    ctx.lineWidth = 11;
    ctx.lineCap = "round";
    for (let i = 0; i < 5; i += 1) {
      const a = (i / 5) * Math.PI * 2 - Math.PI / 2;
      ctx.beginPath();
      ctx.moveTo(64, 64);
      ctx.lineTo(64 + Math.cos(a) * 52, 64 + Math.sin(a) * 52);
      ctx.stroke();
    }
    ctx.fillStyle = "#9aa2b0";
    ctx.beginPath(); ctx.arc(64, 64, 14, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#3a3e48";
    ctx.beginPath(); ctx.arc(64, 64, 6, 0, Math.PI * 2); ctx.fill();
  } else if (kind === "tree_grate_metal") {
    // Architectural cast-iron radial-slot tree grate seated cleanly inside curb frame (brighter steel ribs!)
    c.width = 256;
    c.height = 256;
    ctx.fillStyle = "#36353d";
    ctx.fillRect(0, 0, 256, 256);
    ctx.strokeStyle = "#7c7a86";
    ctx.lineWidth = 7;
    for (let r = 38; r <= 122; r += 16) {
      ctx.beginPath(); ctx.arc(128, 128, r, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.lineWidth = 6;
    for (let i = 0; i < 16; i += 1) {
      const a = (i / 16) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(128 + Math.cos(a) * 32, 128 + Math.sin(a) * 32);
      ctx.lineTo(128 + Math.cos(a) * 145, 128 + Math.sin(a) * 145);
      ctx.stroke();
    }
    ctx.fillStyle = "#221f1c";
    ctx.beginPath(); ctx.arc(128, 128, 28, 0, Math.PI * 2); ctx.fill();
  } else if (kind === "horizon_bldg_facade") {
    // Crisp high-contrast commercial mid-rise curtain wall clearly readable through sunset haze
    c.width = 256;
    c.height = 256;
    ctx.fillStyle = "#6e6a7c";
    ctx.fillRect(0, 0, 256, 256);
    for (let row = 0; row < 6; row += 1) {
      const y0 = row * 42 + 4;
      ctx.fillStyle = "#8a8598";
      ctx.fillRect(0, y0, 256, 10);
      ctx.fillStyle = "#2a3046";
      ctx.fillRect(0, y0 + 10, 256, 24);
      for (let col = 0; col < 8; col += 1) {
        const bx = col * 32;
        const litHash = (row * 17 + col * 11) % 9;
        if (litHash === 0 || litHash === 4) {
          ctx.fillStyle = litHash === 0 ? "rgba(255, 214, 152, 0.58)" : "rgba(196, 178, 248, 0.42)";
          ctx.fillRect(bx + 4, y0 + 13, 24, 18);
        }
        ctx.fillStyle = "#807b8e";
        ctx.fillRect(bx, y0 + 10, 3, 24);
      }
      ctx.fillStyle = "#524d5e";
      ctx.fillRect(0, y0 + 34, 256, 4);
    }
  } else if (kind === "car_taillight_lens") {
    c.width = 64; c.height = 32;
    ctx.fillStyle = "#261418"; ctx.fillRect(0, 0, 64, 32);
    ctx.fillStyle = "#cf3646"; ctx.fillRect(4, 4, 36, 24);
    ctx.fillStyle = "#e88a30"; ctx.fillRect(42, 4, 10, 24);
    ctx.fillStyle = "#eceef2"; ctx.fillRect(54, 4, 6, 24);
  } else if (kind === "tree_leaf_card") {
    // Crisp alpha-cutout olive/oak foliage twig cluster (zero smooth green spheres!)
    c.width = 256;
    c.height = 256;
    ctx.clearRect(0, 0, 256, 256);
    // Fine branching twigs
    ctx.strokeStyle = "#3a3228";
    ctx.lineCap = "round";
    for (const [x0, y0, x1, y1, lw] of [
      [128, 240, 128, 60, 5],
      [128, 178, 56, 112, 3.5],
      [128, 168, 200, 108, 3.5],
      [128, 122, 74, 58, 2.5],
      [128, 116, 184, 54, 2.5],
      [88, 140, 44, 152, 2],
      [168, 136, 214, 148, 2],
    ]) {
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
    // 62 individual organic elliptical leaves with twilight olive depth & warm sunset rim tint
    for (let i = 0; i < 62; i += 1) {
      const a = i * 2.39996;
      const r = 18 + Math.sqrt((i + 0.5) / 62) * 96;
      const lx = 128 + Math.cos(a) * r * 1.02;
      const ly = 122 + Math.sin(a) * r * 0.88;
      if (lx < 14 || lx > 242 || ly < 14 || ly > 236) continue;
      const w = 12 + (i % 5) * 3.2;
      const h = 6 + (i % 4) * 1.8;
      const rot = Math.atan2(ly - 135, lx - 128) + ((i % 3) - 1) * 0.45;
      const lit = (256 - ly) / 256;
      const cr = Math.round(52 + lit * 44 + (i % 7) * 2);
      const cg = Math.round(74 + lit * 48 + (i % 5) * 2);
      const cb = Math.round(44 + lit * 26);
      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(rot);
      ctx.fillStyle = `rgb(${cr},${cg},${cb})`;
      ctx.beginPath();
      ctx.ellipse(0, 0, w, h, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(${Math.min(255, cr + 28)},${Math.min(255, cg + 22)},${cb + 8},0.45)`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(-w * 0.7, 0);
      ctx.lineTo(w * 0.7, 0);
      ctx.stroke();
      ctx.restore();
    }
  } else if (kind === "contact_ao_soft") {
    c.width = 128;
    c.height = 128;
    ctx.clearRect(0, 0, 128, 128);
    const g = ctx.createRadialGradient(64, 64, 14, 64, 64, 62);
    g.addColorStop(0.0, "rgba(8, 6, 12, 0.72)");
    g.addColorStop(0.55, "rgba(10, 8, 14, 0.42)");
    g.addColorStop(1.0, "rgba(10, 8, 14, 0.0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
  } else if (kind === "lamp_ground_pool") {
    c.width = 128;
    c.height = 128;
    ctx.clearRect(0, 0, 128, 128);
    const g = ctx.createRadialGradient(64, 64, 6, 64, 64, 62);
    g.addColorStop(0.0, "rgba(255, 224, 168, 0.72)");
    g.addColorStop(0.35, "rgba(255, 194, 118, 0.36)");
    g.addColorStop(0.72, "rgba(255, 166, 92, 0.09)");
    g.addColorStop(1.0, "rgba(255, 152, 82, 0.0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
  } else if (kind === "mall_tower_facade") {
    // Architectural commercial curtain wall: cool taupe-slate precast spandrels, aluminum mullions, sky-reflecting ribbon glass
    c.width = 512;
    c.height = 512;
    ctx.fillStyle = "#6c6676";
    ctx.fillRect(0, 0, 512, 512);
    const floors = 8;
    const fh = 512 / floors;
    for (let fi = 0; fi < floors; fi += 1) {
      const y0 = fi * fh;
      ctx.fillStyle = "#857f90";
      ctx.fillRect(0, y0, 512, 18);
      ctx.fillStyle = "#4c4654";
      ctx.fillRect(0, y0 + 18, 512, 3);
      ctx.fillStyle = "#2b3246";
      ctx.fillRect(0, y0 + 21, 512, fh - 25);
      // Horizontal sunset horizon sky reflection gradient inside ribbon glass
      const wg = ctx.createLinearGradient(0, y0 + 21, 0, y0 + fh - 4);
      wg.addColorStop(0, "rgba(182, 148, 188, 0.24)");
      wg.addColorStop(0.55, "rgba(92, 112, 152, 0.14)");
      wg.addColorStop(1, "rgba(255, 198, 156, 0.18)");
      ctx.fillStyle = wg;
      ctx.fillRect(0, y0 + 21, 512, fh - 25);
      for (let bi = 0; bi < 16; bi += 1) {
        const bx = bi * 32;
        const h = (fi * 31 + bi * 17) % 19;
        if (h === 0 || h === 7) {
          ctx.fillStyle = h === 0 ? "rgba(255, 212, 160, 0.28)" : "rgba(196, 164, 248, 0.22)";
          ctx.fillRect(bx + 3, y0 + 24, 26, fh - 31);
        }
        ctx.fillStyle = "#9aa0b0";
        ctx.fillRect(bx, y0 + 18, 2, fh - 18);
      }
      ctx.fillStyle = "#625c6c";
      ctx.fillRect(0, y0 + fh - 4, 512, 4);
    }
    for (let pi = 0; pi < 512; pi += 128) {
      ctx.fillStyle = "#90899c";
      ctx.fillRect(pi, 0, 12, 512);
      ctx.fillStyle = "#565060";
      ctx.fillRect(pi + 12, 0, 2, 512);
    }
  } else if (kind === "vending_front_aw") {
    // Crisp upright backlit Almond Water vending front with neat shelves & pricing strips
    c.width = 256;
    c.height = 384;
    ctx.fillStyle = "#102033";
    ctx.fillRect(0, 0, 256, 384);
    ctx.fillStyle = "#183b5c";
    ctx.fillRect(10, 12, 236, 48);
    ctx.strokeStyle = "#78f4ff";
    ctx.lineWidth = 4;
    ctx.strokeRect(10, 12, 236, 48);
    ctx.fillStyle = "#d8fbff";
    ctx.font = "bold 22px monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("ALMOND WATER", 128, 36);
    // Display window shelves
    const sg = ctx.createLinearGradient(0, 74, 0, 290);
    sg.addColorStop(0, "#1c3852");
    sg.addColorStop(1, "#0d2236");
    ctx.fillStyle = sg;
    ctx.fillRect(16, 72, 224, 218);
    const cols = ["#78f4ff", "#ff8ee0", "#ffd778", "#9ef7b0", "#b89bff"];
    for (let row = 0; row < 4; row += 1) {
      const sy = 122 + row * 52;
      ctx.fillStyle = "#c9d4e0";
      ctx.fillRect(18, sy, 220, 5);
      for (let col = 0; col < 6; col += 1) {
        const bx = 28 + col * 34;
        ctx.fillStyle = cols[(row * 3 + col) % cols.length];
        ctx.fillRect(bx, sy - 32, 20, 30);
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(bx + 2, sy - 24, 16, 8);
      }
    }
    ctx.strokeStyle = "#48c9ff";
    ctx.lineWidth = 3;
    ctx.strokeRect(16, 72, 224, 218);
    // Dispense flap
    ctx.fillStyle = "#080e16";
    ctx.fillRect(24, 308, 208, 56);
    ctx.strokeStyle = "#3a4c60";
    ctx.lineWidth = 4;
    ctx.strokeRect(24, 308, 208, 56);
  } else if (kind === "pastel_art_frame") {
    c.width = 256;
    c.height = 192;
    const pg = ctx.createLinearGradient(0, 0, 0, 192);
    pg.addColorStop(0, "#a8d8ff");
    pg.addColorStop(0.52, "#ffd1ec");
    pg.addColorStop(1, "#ff99cf");
    ctx.fillStyle = pg;
    ctx.fillRect(0, 0, 256, 192);
    ctx.fillStyle = "rgba(255, 250, 240, 0.85)";
    ctx.beginPath();
    ctx.arc(174, 72, 26, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(255, 210, 236, 0.88)";
    ctx.beginPath();
    ctx.arc(76, 134, 46, 0, Math.PI * 2);
    ctx.arc(138, 128, 54, 0, Math.PI * 2);
    ctx.arc(204, 140, 42, 0, Math.PI * 2);
    ctx.fill();
  } else if (kind === "nat_deck_porcelain") {
    // Clean large-format satin pearl-white porcelain spa tile (subtle barely-there grout, zero noisy blue mosaic!)
    c.width = 256;
    c.height = 256;
    ctx.fillStyle = "#f2f0f6";
    ctx.fillRect(0, 0, 256, 256);
    for (let gy = 0; gy < 256; gy += 128) {
      for (let gx = 0; gx < 256; gx += 128) {
        const v = ((gx * 3 + gy * 7) % 5) - 2;
        ctx.fillStyle = `rgb(${240 + v}, ${238 + v}, ${245 + v})`;
        ctx.fillRect(gx + 2, gy + 2, 124, 124);
      }
    }
    ctx.strokeStyle = "rgba(130, 118, 152, 0.16)";
    ctx.lineWidth = 2;
    for (let p = 0; p <= 256; p += 128) {
      ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, 256); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(256, p); ctx.stroke();
    }
  } else if (kind === "nat_cove_glow") {
    // Seamless single-plane rectangular cove wash (zero overlapping corner seams!)
    c.width = 256;
    c.height = 256;
    ctx.clearRect(0, 0, 256, 256);
    const rg = ctx.createRadialGradient(128, 128, 20, 128, 128, 168);
    rg.addColorStop(0.0, "rgba(232, 138, 255, 0.08)");
    rg.addColorStop(0.55, "rgba(218, 108, 255, 0.28)");
    rg.addColorStop(0.78, "rgba(255, 168, 248, 0.42)");
    rg.addColorStop(1.0, "rgba(196, 92, 232, 0.0)");
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, 256, 256);
  } else if (kind === "natatorium_wall_tile") {
    c.width = 256;
    c.height = 256;
    ctx.fillStyle = "#cfc4dc";
    ctx.fillRect(0, 0, 256, 256);
    ctx.strokeStyle = "rgba(86, 68, 110, 0.28)";
    ctx.lineWidth = 2;
    for (let x = 0; x <= 256; x += 32) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 256); ctx.stroke();
    }
    for (let y = 0; y <= 256; y += 32) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(256, y); ctx.stroke();
    }
    for (let y = 0; y < 256; y += 32) {
      for (let x = 0; x < 256; x += 32) {
        const v = ((x * 7 + y * 13) % 19) - 9;
        ctx.fillStyle = `rgba(${210 + v}, ${198 + v}, ${228 + v}, 0.16)`;
        ctx.fillRect(x + 2, y + 2, 28, 28);
      }
    }
  } else if (kind === "roof_membrane") {
    c.width = 256;
    c.height = 256;
    // Spotless architectural light-gray TPO cool-roof membrane (pops sharply from dark parking asphalt!)
    ctx.fillStyle = "#a8aeb6";
    ctx.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 650; i += 1) {
      const gx = (i * 73) % 256;
      const gy = (i * 137) % 256;
      const g = 158 + (i % 24);
      ctx.fillStyle = `rgb(${g}, ${g + 3}, ${g + 8})`;
      ctx.fillRect(gx, gy, 3, 3);
    }
    // Crisp architectural welded TPO membrane expansion seams & light clean grain (clearly readable from aerial views!)
    ctx.strokeStyle = "rgba(86, 94, 106, 0.62)";
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, 252, 252);
    ctx.beginPath(); ctx.moveTo(0, 128); ctx.lineTo(256, 128); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(128, 0); ctx.lineTo(128, 256); ctx.stroke();
  } else if (kind.startsWith("movie_poster_")) {
    const pi = Number(kind.slice(-1)) || 0;
    const schemes = [
      ["#120b2e", "#ff4da6", "#ffd66b", "SUNSET DRIFT", "COMING SOON"],
      ["#071b24", "#4cf0ff", "#ff8d5c", "NEON HORIZON", "NOW SHOWING"],
      ["#1c0d18", "#c85cff", "#ffe8a6", "LAST ARCADE", "MIDNIGHT"],
    ];
    const [bg, ac1, ac2, title, sub] = schemes[pi % schemes.length];
    const pg = ctx.createLinearGradient(0, 0, 0, 256);
    pg.addColorStop(0, bg);
    pg.addColorStop(0.55, ac1);
    pg.addColorStop(1, "#0b0812");
    ctx.fillStyle = pg;
    ctx.fillRect(0, 0, 256, 256);
    ctx.fillStyle = ac2;
    ctx.beginPath();
    ctx.arc(128, 118, 48, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(8, 6, 16, 0.78)";
    ctx.fillRect(0, 128, 256, 20);
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 20px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(title, 128, 212);
    ctx.fillStyle = ac2;
    ctx.font = "bold 11px sans-serif";
    ctx.fillText(sub, 128, 232);
    ctx.strokeStyle = "rgba(255,255,255,0.28)";
    ctx.lineWidth = 4;
    ctx.strokeRect(8, 8, 240, 240);
  } else if (kind === "pc_desktop_2000s") {
    // Realistic early-2000s CRT desktop (soft sky/meadow gradient, crisp icons, browser window, taskbar clock)
    const dg = ctx.createLinearGradient(0, 0, 0, 228);
    dg.addColorStop(0, "#1c54bd");
    dg.addColorStop(0.56, "#6ea9f5");
    dg.addColorStop(0.59, "#6bb34e");
    dg.addColorStop(0.75, "#428b31");
    dg.addColorStop(1, "#2a611e");
    ctx.fillStyle = dg;
    ctx.fillRect(0, 0, 256, 256);
    // Soft clouds
    ctx.fillStyle = "rgba(255,255,255,0.48)";
    ctx.beginPath(); ctx.ellipse(90, 56, 46, 14, 0, 0, Math.PI * 2); ctx.ellipse(190, 42, 34, 10, 0, 0, Math.PI * 2); ctx.fill();
    for (let i = 0; i < 4; i += 1) {
      ctx.fillStyle = i % 2 === 0 ? "#ffe37d" : "#dceeff";
      ctx.fillRect(18, 16 + i * 38, 18, 15);
      ctx.fillStyle = "rgba(255,255,255,0.8)";
      ctx.fillRect(12, 35 + i * 38, 30, 3);
    }
    ctx.fillStyle = "#ece9d8";
    ctx.fillRect(70, 48, 158, 124);
    ctx.fillStyle = "#0a51d1";
    ctx.fillRect(70, 48, 158, 16);
    ctx.fillStyle = "#d9432d";
    ctx.fillRect(212, 51, 12, 10);
    ctx.fillStyle = "#f9faff";
    ctx.fillRect(74, 68, 150, 100);
    ctx.fillStyle = "#cfd8e8";
    ctx.fillRect(82, 78, 134, 12);
    ctx.fillRect(82, 98, 96, 8);
    ctx.fillRect(82, 112, 118, 8);
    // Subtle taskbar + clock
    ctx.fillStyle = "#1d57c7";
    ctx.fillRect(0, 228, 256, 28);
    ctx.fillStyle = "#3ba137";
    ctx.fillRect(0, 228, 52, 28);
    ctx.fillStyle = "#1391e8";
    ctx.fillRect(204, 228, 52, 28);
    ctx.fillStyle = "#eef6ff";
    ctx.font = "bold 11px monospace";
    ctx.textAlign = "center";
    ctx.fillText("17:42", 230, 246);
  } else if (kind === "tree_bark") {
    // Matte grey-brown vertical fissured bark (zero glossy orange indoor-wood look!)
    c.width = 256; c.height = 256;
    ctx.fillStyle = "#48423d";
    ctx.fillRect(0, 0, 256, 256);
    for (let x = 0; x < 256; x += 6) {
      const shade = 52 + ((x * 23) % 28);
      ctx.fillStyle = `rgb(${shade + 6}, ${shade + 2}, ${shade - 2})`;
      ctx.fillRect(x, 0, 4, 256);
    }
    ctx.fillStyle = "rgba(24, 20, 18, 0.55)";
    for (let i = 0; i < 120; i += 1) {
      ctx.fillRect((i * 47) % 256, (i * 83) % 256, 2 + (i % 3), 16 + (i % 24));
    }
  } else if (kind === "palm_bark") {
    // Subtle ringed tan-grey palm trunk bark
    c.width = 256; c.height = 256;
    ctx.fillStyle = "#7a6d5e";
    ctx.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 256; y += 14) {
      ctx.fillStyle = y % 28 === 0 ? "#685c4f" : "#897c6d";
      ctx.fillRect(0, y, 256, 6);
      ctx.fillStyle = "rgba(42, 36, 30, 0.35)";
      ctx.fillRect(0, y + 6, 256, 2);
    }
  } else if (kind === "sand_patch_alpha") {
    // Organic radial-feathered damp sand patch (no hard brown cracker disc!)
    c.width = 256; c.height = 256;
    ctx.clearRect(0, 0, 256, 256);
    const rg = ctx.createRadialGradient(128, 128, 18, 128, 128, 118);
    rg.addColorStop(0.0, "rgba(218, 198, 158, 0.94)");
    rg.addColorStop(0.55, "rgba(202, 182, 144, 0.72)");
    rg.addColorStop(0.84, "rgba(182, 162, 126, 0.25)");
    rg.addColorStop(1.0, "rgba(182, 162, 126, 0.0)");
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 650; i += 1) {
      const a = (i * 2.3999) % (Math.PI * 2);
      const r = Math.sqrt((i + 1) / 650) * 106;
      const sx = 128 + Math.cos(a) * r;
      const sy = 128 + Math.sin(a) * r;
      const v = 165 + (i % 55);
      ctx.fillStyle = `rgba(${v + 18}, ${v + 4}, ${v - 24}, ${(1 - r / 118) * 0.55})`;
      ctx.fillRect(sx, sy, 2, 2);
    }
  } else if (kind === "megacolony_flag") {
    // Ultra-crisp 1024px luxury mall pillar plaque strictly inside column width (zero oblique blur!)
    c.width = 1024; c.height = 1280;
    ctx.fillStyle = "#1c1f28";
    ctx.fillRect(0, 0, 1024, 1280);
    ctx.strokeStyle = "rgba(226, 230, 240, 0.42)";
    ctx.lineWidth = 8;
    ctx.strokeRect(52, 52, 920, 1176);
    ctx.strokeStyle = "rgba(226, 230, 240, 0.26)";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(160, 684);
    ctx.lineTo(864, 684);
    ctx.stroke();
    ctx.fillStyle = "#f8f8fc";
    ctx.font = "500 292px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("399", 512, 548);
    ctx.fillStyle = "#f2f3f8";
    ctx.font = "700 72px sans-serif";
    ctx.fillText("THE FINAL ARCADE", 512, 824);
    ctx.fillStyle = "rgba(222, 226, 238, 0.92)";
    ctx.font = "600 50px sans-serif";
    ctx.fillText("LEVEL 399 · CONCOURSE", 512, 924);
    ctx.fillStyle = "rgba(196, 204, 218, 0.80)";
    ctx.font = "600 42px sans-serif";
    ctx.fillText("1F · 49 FLOORS · 24°C", 512, 1076);
  } else if (kind === "chess_board") {
    const step = 32;
    for (let gy = 0; gy < 256; gy += step) {
      for (let gx = 0; gx < 256; gx += step) {
        ctx.fillStyle = ((gx + gy) / step) % 2 === 0 ? "#f0ece6" : "#221e28";
        ctx.fillRect(gx, gy, step, step);
      }
    }
  } else if (kind === "rosatin_carpet") {
    // Official File:The_promised_Land.png clean pale rose-grey hotel carpet
    ctx.fillStyle = "#ddd6e0";
    ctx.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 256; y += 64) {
      for (let x = 0; x < 256; x += 64) {
        ctx.fillStyle = (x + y) % 128 === 0 ? "rgba(255,255,255,0.08)" : "rgba(180,150,190,0.08)";
        ctx.fillRect(x, y, 64, 64);
      }
    }
    for (let i = 0; i < 600; i += 1) {
      ctx.fillStyle = i % 2 === 0 ? "rgba(255,245,255,0.12)" : "rgba(95,78,108,0.08)";
      ctx.fillRect((i * 47) % 256, (i * 83) % 256, 2, 2);
    }
  } else if (kind === "mall_map_sign") {
    // Ultra-crisp 1024x1280 commercial architectural floorplan wayfinding map (canon: Neon Natatorium strictly excluded — unmapped!)
    c.width = 1024;
    c.height = 1280;
    const bgGrad = ctx.createLinearGradient(0, 0, 0, 1280);
    bgGrad.addColorStop(0.0, "#05070c");
    bgGrad.addColorStop(1.0, "#020306");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, 1024, 1280);
    ctx.strokeStyle = "rgba(198, 218, 232, 0.38)";
    ctx.lineWidth = 4;
    ctx.strokeRect(28, 28, 968, 1224);
    ctx.fillStyle = "#f8faff";
    ctx.font = "700 60px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("THE  FINAL  ARCADE", 512, 118);
    ctx.fillStyle = "rgba(218, 214, 236, 0.95)";
    ctx.font = "600 28px sans-serif";
    ctx.fillText("LEVEL 399  ·  1F CONCOURSE  ·  49 FLOORS  ·  24°C", 512, 170);
    ctx.fillStyle = "rgba(182, 206, 218, 0.34)";
    ctx.fillRect(72, 202, 880, 3);
    ctx.fillStyle = "#eccba6";
    ctx.font = "700 26px sans-serif";
    ctx.fillText("▲  NORTH  —  SUNSET PARKING & REVOLVING EXIT", 512, 248);

    // Schematic architectural floorplan box (y=282..838)
    ctx.fillStyle = "#0e1420";
    ctx.fillRect(72, 282, 880, 556);
    ctx.strokeStyle = "rgba(186, 208, 228, 0.36)";
    ctx.lineWidth = 3;
    ctx.strokeRect(72, 282, 880, 556);

    // Food Court West wing
    ctx.fillStyle = "#2b2a40"; ctx.fillRect(92, 304, 210, 512);
    ctx.strokeStyle = "rgba(218,218,242,0.48)"; ctx.strokeRect(92, 304, 210, 512);
    // Game Areas East wing
    ctx.fillStyle = "#1d324f"; ctx.fillRect(722, 304, 210, 326);
    ctx.strokeStyle = "rgba(156,216,246,0.48)"; ctx.strokeRect(722, 304, 210, 326);
    // PC Lounge SE
    ctx.fillStyle = "#19263c"; ctx.fillRect(722, 650, 210, 166);
    ctx.strokeRect(722, 650, 210, 166);
    // Grand Lobby North
    ctx.fillStyle = "#1a4256"; ctx.fillRect(322, 304, 380, 178);
    ctx.strokeStyle = "rgba(148,236,252,0.92)"; ctx.lineWidth = 4; ctx.strokeRect(322, 304, 380, 178);
    // Structural lobby column grid dots
    ctx.fillStyle = "rgba(220,242,255,0.45)";
    for (const cx0 of [360, 440, 584, 664]) for (const cy0 of [336, 448]) {
      ctx.fillRect(cx0 - 4, cy0 - 4, 8, 8);
    }
    // Moving Walkway connector + subtle direction chevrons
    ctx.fillStyle = "#2d3b50"; ctx.fillRect(486, 482, 52, 86);
    ctx.strokeStyle = "rgba(148,232,250,0.68)"; ctx.lineWidth = 2; ctx.strokeRect(486, 482, 52, 86);
    ctx.strokeStyle = "rgba(160,242,255,0.85)"; ctx.lineWidth = 3;
    for (const chY of [504, 528, 550]) {
      ctx.beginPath(); ctx.moveTo(498, chY - 6); ctx.lineTo(512, chY + 4); ctx.lineTo(526, chY - 6); ctx.stroke();
    }
    // Central Rosatin Hotel massive pillar
    ctx.fillStyle = "#512c59"; ctx.fillRect(392, 568, 240, 200);
    ctx.strokeStyle = "rgba(238,176,250,0.88)"; ctx.lineWidth = 4; ctx.strokeRect(392, 568, 240, 200);
    // W / E Elevators
    ctx.fillStyle = "#3a4254"; ctx.fillRect(318, 634, 56, 68); ctx.fillRect(650, 634, 56, 68);
    ctx.strokeStyle = "rgba(228,236,248,0.62)"; ctx.lineWidth = 2; ctx.strokeRect(318, 634, 56, 68); ctx.strokeRect(650, 634, 56, 68);
    // Revolving door semicircle icon (North wall)
    ctx.fillStyle = "#f0cea8"; ctx.beginPath(); ctx.arc(544, 304, 20, 0, Math.PI); ctx.fill();
    ctx.fillStyle = "#090c14"; ctx.font = "700 14px sans-serif"; ctx.fillText("EXIT", 544, 319);

    // Map labels (large legible weights)
    ctx.fillStyle = "#f6f9ff"; ctx.font = "700 30px sans-serif";
    ctx.fillText("FOOD", 197, 536); ctx.fillText("COURT", 197, 574);
    ctx.fillText("GAME", 827, 450); ctx.fillText("AREAS", 827, 488);
    ctx.font = "700 26px sans-serif"; ctx.fillText("PC LOUNGE", 827, 742);
    ctx.fillStyle = "#c4f4ff"; ctx.font = "700 30px sans-serif";
    ctx.fillText("GRAND LOBBY", 512, 376);
    ctx.fillStyle = "#f8d8ff"; ctx.font = "700 28px sans-serif";
    ctx.fillText("ROSATIN HOTEL", 512, 656);
    ctx.font = "600 22px sans-serif"; ctx.fillStyle = "rgba(246,224,255,0.92)";
    ctx.fillText("399F · 3,999 ROOMS", 512, 692);
    ctx.fillStyle = "#e4ecfa"; ctx.font = "700 18px sans-serif";
    ctx.fillText("W-EL", 346, 675); ctx.fillText("E-EL", 678, 675);

    // YOU ARE HERE pin inside lobby
    ctx.fillStyle = "#68ecfa";
    ctx.beginPath(); ctx.arc(416, 424, 15, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 3.5; ctx.stroke();
    ctx.fillStyle = "#d4f8ff"; ctx.font = "700 22px sans-serif";
    ctx.fillText("YOU ARE HERE", 534, 432);

    // Clean legend cards below map (generous 26px gutters!)
    const legend = [
      [72, 868, "#1e5068", "1F LOBBY", "ARRIVAL / EXIT"],
      [378, 868, "#3e3a52", "SERVICES", "INFO & LOCKERS"],
      [684, 868, "#283a56", "EAST WING", "ARCADE / PC"],
      [72, 1014, "#34364a", "WEST WING", "FOOD COURT"],
      [378, 1014, "#232b3c", "TRANSIT", "WALKWAY / ELEV"],
      [684, 1014, "#1e2434", "SOUTH PLAZA", "PROMENADE"],
    ];
    for (const [lx0, ly0, col, t1, t2] of legend) {
      ctx.fillStyle = col;
      ctx.fillRect(lx0, ly0, 268, 120);
      ctx.strokeStyle = "rgba(222, 230, 240, 0.36)";
      ctx.lineWidth = 2.5;
      ctx.strokeRect(lx0, ly0, 268, 120);
      ctx.fillStyle = "#f9fbff"; ctx.font = "700 28px sans-serif";
      ctx.fillText(t1, lx0 + 134, ly0 + 52);
      ctx.fillStyle = "rgba(222, 228, 240, 0.90)"; ctx.font = "600 22px sans-serif";
      ctx.fillText(t2, lx0 + 134, ly0 + 90);
    }
    // Crisp modern interactive floorplan touch-tab bar (clean separation above footer captions — ZERO overlap!)
    ctx.fillStyle = "rgba(255, 255, 255, 0.14)";
    ctx.fillRect(72, 1144, 880, 2);
    ctx.fillStyle = "rgba(104, 236, 250, 0.24)";
    ctx.fillRect(72, 1152, 206, 36);
    ctx.strokeStyle = "rgba(104, 236, 250, 0.55)";
    ctx.lineWidth = 2;
    ctx.strokeRect(72, 1152, 206, 36);
    ctx.fillStyle = "#c8f8ff"; ctx.font = "700 18px sans-serif";
    ctx.fillText("1F CONCOURSE", 175, 1176);
    ctx.fillStyle = "rgba(214, 224, 238, 0.80)"; ctx.font = "600 18px sans-serif";
    ctx.fillText("2F–49F", 386, 1176);
    ctx.fillText("DIRECTORY", 608, 1176);
    ctx.fillText("HELP", 832, 1176);
    ctx.fillStyle = "rgba(255, 255, 255, 0.10)";
    ctx.fillRect(72, 1196, 880, 1.5);
    ctx.fillStyle = "rgba(196, 208, 224, 0.78)";
    ctx.font = "600 17px sans-serif";
    ctx.fillText("SELF-REGENERATING SAFE ZONE  ·  MEGACOLONY DIRECTORY", 512, 1218);
    ctx.fillStyle = "rgba(168, 182, 204, 0.65)";
    ctx.font = "500 15px sans-serif";
    ctx.fillText("* Shifting Zones (Neon Natatorium) are not included in maps", 512, 1240);
  } else if (kind === "parking_asphalt") {
    ctx.fillStyle = "#4d4a54";
    ctx.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 1400; i += 1) {
      const shade = 64 + (i % 28);
      ctx.fillStyle = `rgb(${shade},${shade - 2},${shade + 4})`;
      ctx.fillRect((i * 53) % 256, (i * 97) % 256, 2, 2);
    }
  } else if (kind === "lobby_grid_tile") {
    // Clean single-module 600mm honed neutral porcelain tiles (zero macro patch variance or double grid!)
    ctx.fillStyle = "#8a8a8d";
    ctx.fillRect(0, 0, 256, 256);
    const step = 64;
    for (let gy = 0; gy < 256; gy += step) {
      for (let gx = 0; gx < 256; gx += step) {
        ctx.fillStyle = "rgb(186, 185, 184)";
        ctx.fillRect(gx + 1, gy + 1, step - 2, step - 2);
        ctx.fillStyle = "rgba(255, 254, 252, 0.05)";
        ctx.fillRect(gx + 1, gy + 1, step - 2, 1);
      }
    }
    for (let i = 0; i < 240; i += 1) {
      ctx.fillStyle = i % 2 === 0 ? "rgba(255,254,252,0.025)" : "rgba(40,40,42,0.025)";
      ctx.fillRect((i * 59) % 256, (i * 97) % 256, 2, 2);
    }
  } else if (kind === "velvet_fabric") {
    // Spotless fine-woven dusty heather-mauve commercial upholstery (zero blotches, zero black crush!)
    ctx.fillStyle = "#8a7a96";
    ctx.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 256; y += 2) {
      ctx.fillStyle = y % 4 === 0 ? "rgba(255,250,255,0.055)" : "rgba(42,32,52,0.05)";
      ctx.fillRect(0, y, 256, 1);
    }
    for (let x = 0; x < 256; x += 2) {
      ctx.fillStyle = x % 4 === 0 ? "rgba(255,252,255,0.035)" : "rgba(46,34,56,0.035)";
      ctx.fillRect(x, 0, 1, 256);
    }
  } else if (kind === "sunbeam_grad") {
    ctx.clearRect(0, 0, 256, 256);
    const vGrad = ctx.createLinearGradient(0, 0, 0, 256);
    // Feathered top AND bottom edges (zero hard trapezoid line slicing across curtain wall!)
    vGrad.addColorStop(0.0, "rgba(255, 224, 160, 0.0)");
    vGrad.addColorStop(0.18, "rgba(255, 210, 140, 0.42)");
    vGrad.addColorStop(0.45, "rgba(255, 178, 92, 0.32)");
    vGrad.addColorStop(0.78, "rgba(255, 130, 68, 0.09)");
    vGrad.addColorStop(1.0, "rgba(255, 110, 60, 0.0)");
    ctx.fillStyle = vGrad;
    ctx.fillRect(0, 0, 256, 256);
    ctx.globalCompositeOperation = "destination-in";
    const hGrad = ctx.createLinearGradient(0, 0, 256, 0);
    hGrad.addColorStop(0.0, "rgba(0,0,0,0.0)");
    hGrad.addColorStop(0.28, "rgba(0,0,0,1.0)");
    hGrad.addColorStop(0.72, "rgba(0,0,0,1.0)");
    hGrad.addColorStop(1.0, "rgba(0,0,0,0.0)");
    ctx.fillStyle = hGrad;
    ctx.fillRect(0, 0, 256, 256);
    ctx.globalCompositeOperation = "source-over";
  } else if (kind === "shirakawa_gravel") {
    ctx.fillStyle = "#d5d1c6";
    ctx.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 256; y += 8) {
      ctx.fillStyle = "#c0bcb0";
      ctx.fillRect(0, y, 256, 3);
      ctx.fillStyle = "#e6e2d8";
      ctx.fillRect(0, y + 4, 256, 2);
    }
    for (let i = 0; i < 400; i += 1) {
      ctx.fillStyle = i % 2 === 0 ? "rgba(90,85,78,0.22)" : "rgba(255,255,255,0.25)";
      ctx.fillRect((i * 53) % 256, (i * 97) % 256, 2, 2);
    }
  } else if (kind === "kyoto_moss") {
    ctx.fillStyle = "#466434";
    ctx.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 500; i += 1) {
      ctx.fillStyle = i % 3 === 0 ? "#5a7e42" : i % 3 === 1 ? "#354d27" : "#678d4b";
      ctx.beginPath();
      ctx.arc((i * 41) % 256, (i * 73) % 256, 2 + (i % 3), 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (kind === "kawara_tile") {
    ctx.fillStyle = "#2b3038";
    ctx.fillRect(0, 0, 256, 256);
    for (let x = 0; x < 256; x += 24) {
      ctx.fillStyle = "#3c434d";
      ctx.fillRect(x, 0, 12, 256);
      ctx.fillStyle = "#1f2329";
      ctx.fillRect(x + 12, 0, 12, 256);
    }
    for (let y = 0; y < 256; y += 32) {
      ctx.fillStyle = "rgba(10, 12, 16, 0.5)";
      ctx.fillRect(0, y, 256, 3);
    }
  } else if (kind === "granite_stone") {
    ctx.fillStyle = "#7a7d79";
    ctx.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 700; i += 1) {
      ctx.fillStyle = i % 3 === 0 ? "#5a5d59" : i % 3 === 1 ? "#999d98" : "#676a66";
      ctx.fillRect((i * 37) % 256, (i * 61) % 256, 3, 2);
    }
  } else if (kind === "office_blinds") {
    // Horizontal commercial venetian blind slats with realistic tilt shading
    ctx.fillStyle = "#c9ced0";
    ctx.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 256; y += 12) {
      ctx.fillStyle = "#e8eceb";
      ctx.fillRect(0, y, 256, 7);
      ctx.fillStyle = "#b5bcbe";
      ctx.fillRect(0, y + 7, 256, 3);
      ctx.fillStyle = "#7a8286";
      ctx.fillRect(0, y + 10, 256, 2);
    }
    // Subtle vertical ladder cords
    ctx.fillStyle = "rgba(95, 100, 104, 0.45)";
    for (const cx of [48, 128, 208]) {
      ctx.fillRect(cx, 0, 2, 256);
    }
  } else if (kind === "rain_window") {
    const g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, "#75858c");
    g.addColorStop(0.55, "#8b9aa0");
    g.addColorStop(1, "#4e5d64");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 256, 256);
    // Soft overcast distant city silhouettes blurred by heavy rain & fog
    ctx.fillStyle = "rgba(62, 74, 80, 0.35)";
    for (const [bx, bw, bh] of [[10, 44, 120], [64, 38, 155], [116, 54, 105], [182, 48, 140], [234, 24, 90]]) {
      ctx.fillRect(bx, 256 - bh, bw, bh);
    }
    ctx.fillStyle = "rgba(210, 222, 226, 0.14)";
    ctx.fillRect(0, 140, 256, 116);
    // Layered diagonal heavy rain streaks & droplet beads
    ctx.lineWidth = 1.4;
    for (let i = 0; i < 120; i += 1) {
      const rx = (i * 47) % 256;
      const ry = (i * 83) % 235;
      ctx.strokeStyle = i % 3 === 0 ? "rgba(225, 238, 244, 0.42)" : "rgba(185, 205, 214, 0.25)";
      ctx.beginPath();
      ctx.moveTo(rx, ry);
      ctx.lineTo(rx - 3, ry + 16 + (i % 16));
      ctx.stroke();
    }
  } else if (kind === "city_brick_tower") {
    ctx.fillStyle = "#914132";
    ctx.fillRect(0, 0, 256, 256);
    ctx.fillStyle = "#8e918f";
    for (let x = 0; x < 256; x += 64) ctx.fillRect(x, 0, 12, 256);
    for (let y = 0; y < 256; y += 32) ctx.fillRect(0, y, 256, 7);
    ctx.fillStyle = "#222528";
    for (let y = 10; y < 256; y += 32) {
      for (let x = 22; x < 256; x += 64) ctx.fillRect(x, y, 20, 16);
    }
  } else if (kind === "city_stripe_tower") {
    ctx.fillStyle = "#d6b06f";
    ctx.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 256; y += 32) {
      ctx.fillStyle = "#b35832";
      ctx.fillRect(0, y, 256, 9);
      ctx.fillStyle = "#2b2f33";
      for (let x = 14; x < 256; x += 48) ctx.fillRect(x, y + 13, 22, 13);
    }
  } else if (kind === "city_hollow_concrete") {
    ctx.fillStyle = "#8a8c89";
    ctx.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 600; i += 1) {
      ctx.fillStyle = i % 2 === 0 ? "rgba(40,42,40,0.12)" : "rgba(240,240,235,0.1)";
      ctx.fillRect((i * 59) % 256, (i * 89) % 256, 5, 3);
    }
  } else if (kind.startsWith("arcade_screen_")) {
    const idx = Number(kind.slice(-1)) || 0;
    const bgPal = ["#0a112e", "#1b092b", "#09211b"][idx % 3];
    const fgPal = ["#52f5ff", "#ff4fc3", "#ffe047"][idx % 3];
    ctx.fillStyle = bgPal;
    ctx.fillRect(0, 0, 256, 256);
    ctx.fillStyle = fgPal;
    for (let row = 0; row < 5; row += 1) {
      for (let col = 0; col < 6; col += 1) {
        if ((row + col + idx) % 2 === 0) ctx.fillRect(28 + col * 34, 34 + row * 28, 22, 16);
      }
    }
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(24, 210, 208, 12);
    ctx.font = "bold 24px monospace";
    ctx.textAlign = "center";
    ctx.fillText(["STAR INVADERS", "NEON RACER 399", "SUPER ARCADE"][idx % 3], 128, 196);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createPoolWaterNormalTexture() {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d");
  const img = ctx.createImageData(256, 256);
  for (let y = 0; y < 256; y += 1) {
    for (let x = 0; x < 256; x += 1) {
      const u = (x / 256) * Math.PI * 2;
      const v = (y / 256) * Math.PI * 2;
      const dx = Math.cos(u * 4 + v * 2) * 0.45 + Math.cos(u * 7 - v * 3) * 0.3;
      const dy = Math.sin(v * 4 - u * 2) * 0.45 + Math.sin(v * 6 + u * 5) * 0.3;
      const idx = (y * 256 + x) * 4;
      img.data[idx] = Math.round((dx * 0.5 + 0.5) * 255);
      img.data[idx + 1] = Math.round((dy * 0.5 + 0.5) * 255);
      img.data[idx + 2] = 242;
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 4);
  return tex;
}

function createPoolCausticsTexture() {
  const size = 256;
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d");
  const img = ctx.createImageData(size, size);
  // Seamless multi-wave ridge interference approximating refractive water caustics
  for (let y = 0; y < size; y += 1) {
    const v = (y / size) * Math.PI * 2;
    for (let x = 0; x < size; x += 1) {
      const u = (x / size) * Math.PI * 2;
      const w1 = Math.sin(u * 3 + Math.sin(v * 2) * 1.15);
      const w2 = Math.sin(v * 3 - Math.cos(u * 2) * 1.15);
      const w3 = Math.sin((u + v) * 2 + Math.sin((u - v) * 3) * 0.8);
      const w4 = Math.cos((u * 2 - v * 3) + Math.sin(u * 4) * 0.6);
      const ridgeA = 1 - Math.abs(w1 + w2) * 0.52;
      const ridgeB = 1 - Math.abs(w3 + w4) * 0.52;
      const intensity = Math.pow(Math.max(0, Math.min(1, ridgeA * 0.62 + ridgeB * 0.52 - 0.14)), 3.2);
      const idx = (y * size + x) * 4;
      img.data[idx] = Math.round(170 + intensity * 85);
      img.data[idx + 1] = Math.round(238 + intensity * 17);
      img.data[idx + 2] = Math.round(235 + intensity * 20);
      img.data[idx + 3] = Math.round(intensity * 210);
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  return tex;
}

/**
 * Generates a real analytical water-depth DataTexture (128x128 linear-filtered, 0..5.0m range)
 * for Level 37 Beer-Lambert spectral absorption shader.
 */
function createL37DepthTexture(chunkData, waterY = 0.28) {
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  const ox = chunkData.cx * CHUNK_WORLD_SIZE;
  const oz = chunkData.cz * CHUNK_WORLD_SIZE;
  const basins = (chunkData.subZones || []).filter((z) => z.kind === "sunken_basin");
  const ledges = (chunkData.props || []).filter((p) => p.kind === "L37_TILE_LEDGE");
  const octBasins = (chunkData.props || []).filter((p) => p.kind === "L37_SUNKEN_BASIN" && p.octagonal);
  const pits = (chunkData.props || []).filter((p) => p.kind === "L37_DEEP_PIT");
  const ramps = (chunkData.subZones || []).filter((z) => z.kind === "stair_ramp");

  for (let iz = 0; iz < size; iz += 1) {
    const wz = oz + ((iz + 0.5) / size) * CHUNK_WORLD_SIZE;
    for (let ix = 0; ix < size; ix += 1) {
      const wx = ox + ((ix + 0.5) / size) * CHUNK_WORLD_SIZE;
      let floorY = 0.0;

      for (const b of basins) {
        if (octBasins.some((ob) => Math.abs(ob.x - (b.minX + b.maxX) * 0.5) < 0.2 && Math.abs(ob.z - (b.minZ + b.maxZ) * 0.5) < 0.2)) {
          continue;
        }
        if (wx >= b.minX && wx <= b.maxX && wz >= b.minZ && wz <= b.maxZ) {
          floorY = Math.min(floorY, b.floorY ?? -0.55);
        }
      }
      for (const ob of octBasins) {
        const dx = Math.abs(wx - ob.x);
        const dz = Math.abs(wz - ob.z);
        const r = (ob.w || 7.4) * 0.5;
        const dOct = Math.max(dx, dz, (dx + dz) * 0.70710678);
        if (dOct < r * 0.52) floorY = Math.min(floorY, -(ob.depth ?? 0.66));
        else if (dOct < r * 0.74) floorY = Math.min(floorY, -(ob.depth ?? 0.66) * 0.67);
        else if (dOct < r * 0.96) floorY = Math.min(floorY, -(ob.depth ?? 0.66) * 0.34);
      }
      for (const pit of pits) {
        const pitR = pit.r || 1.88;
        const pitDepth = pit.depth || 4.8;
        const d = Math.hypot(wx - pit.x, wz - pit.z);
        if (d < pitR) {
          const t = 1 - d / pitR;
          floorY = Math.min(floorY, -pitDepth * Math.pow(t, 1.25));
        }
      }
      for (const l of ledges) {
        const hw = (l.w || 3.2) * 0.5;
        const hd = (l.d || 1.1) * 0.5;
        if (wx >= l.x - hw && wx <= l.x + hw && wz >= l.z - hd && wz <= l.z + hd) {
          floorY = Math.max(floorY, l.h ?? 0.52);
        }
      }
      for (const rm of ramps) {
        if (wx >= rm.minX && wx <= rm.maxX && wz >= rm.minZ && wz <= rm.maxZ) {
          const span = rm.axis === "z" ? rm.endZ - rm.startZ : rm.endX - rm.startX;
          const pos = rm.axis === "z" ? wz : wx;
          const start = rm.axis === "z" ? rm.startZ : rm.startX;
          const t = Math.max(0, Math.min(1, span !== 0 ? (pos - start) / span : 0));
          floorY = Math.max(floorY, (rm.startY ?? 0) + t * ((rm.endY ?? 1) - (rm.startY ?? 0)));
        }
      }

      const depthM = Math.max(0, waterY - floorY);
      const byteVal = Math.max(0, Math.min(255, Math.round((depthM / 5.0) * 255)));
      const idx = (iz * size + ix) * 4;
      data[idx] = byteVal;
      data[idx + 1] = byteVal;
      data[idx + 2] = byteVal;
      data[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function createL37WaterShaderMaterial(depthTex, normalTex, originX, originZ, fogColorHex = 0x1e4441, fogDensity = 0.019) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uDepthTex: { value: depthTex },
      uNormalTex: { value: normalTex },
      uOriginXZ: { value: new THREE.Vector2(originX, originZ) },
      uTime: { value: 0 },
      uFogColor: { value: new THREE.Color(fogColorHex) },
      uFogDensity: { value: fogDensity },
    },
    vertexShader: `
      varying vec2 vWorldXZ;
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldXZ = wp.xz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform sampler2D uDepthTex;
      uniform sampler2D uNormalTex;
      uniform vec2 uOriginXZ;
      uniform float uTime;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      varying vec2 vWorldXZ;
      varying vec3 vWorldPos;
      void main() {
        vec2 depthUV = clamp((vWorldXZ - uOriginXZ) / 24.0, 0.0, 1.0);
        float depthM = texture2D(uDepthTex, depthUV).r * 5.0;
        if (depthM < 0.012) discard;

        // Dual counter-scrolling normal ripples for organic Poolrooms calm surface
        vec2 uvA = vWorldXZ * 0.14 + vec2(uTime * 0.032, uTime * 0.021);
        vec2 uvB = vWorldXZ * 0.21 + vec2(-uTime * 0.023, uTime * 0.029);
        vec3 nA = texture2D(uNormalTex, uvA).rgb * 2.0 - 1.0;
        vec3 nB = texture2D(uNormalTex, uvB).rgb * 2.0 - 1.0;
        vec3 N = normalize(vec3((nA.x + nB.x) * 0.14, 1.0, (nA.y + nB.y) * 0.14));
        vec3 V = normalize(cameraPosition - vWorldPos);
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.6);

        // Physical Beer-Lambert round-trip spectral absorption (canonical Poolrooms jade-emerald clarity)
        // Red absorbed fastest, green slowest -> pristine white floor tiles read vivid emerald-turquoise even at 0.28m
        vec3 sigma = vec3(1.22, 0.14, 0.24);
        vec3 transmittance = exp(-depthM * sigma * 2.0);
        vec3 shallowTint = vec3(0.08, 0.68, 0.56);
        vec3 deepScatter = vec3(0.012, 0.19, 0.15);
        vec3 bodyColor = mix(shallowTint, deepScatter, smoothstep(0.16, 3.8, depthM));

        // Gentle specular glint from warm cream overhead skylight
        vec3 L = normalize(vec3(0.55, 0.78, -0.35));
        vec3 H = normalize(L + V);
        float spec = pow(max(dot(N, H), 0.0), 56.0) * 0.44;

        // Subtle emerald glaze overlay so shallow submerged white tiles keep crisp dark grout lines
        vec3 col = bodyColor * (1.0 - transmittance * 0.58) + vec3(0.88, 0.96, 0.92) * fresnel * 0.34 + vec3(1.0, 0.96, 0.86) * spec;
        float alpha = clamp(0.24 + (1.0 - dot(transmittance, vec3(0.58, 0.24, 0.18))) * 0.74 + fresnel * 0.12, 0.22, 0.96);

        float dist = length(cameraPosition - vWorldPos);
        float fogF = 1.0 - exp(-pow(uFogDensity * dist, 2.0));
        col = mix(col, uFogColor, clamp(fogF, 0.0, 1.0));

        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

const skyDomeTexCache = new Map();
const skyDomeRequested = new Set();
const skyDomeLoader = new THREE.TextureLoader();

function getSkyDomeTexture(levelId) {
  if (skyDomeTexCache.has(levelId)) return skyDomeTexCache.get(levelId);
  const c = document.createElement("canvas");
  c.width = 1024;
  c.height = 512;
  const ctx = c.getContext("2d");
  const grad = ctx.createLinearGradient(0, 0, 0, 512);

  if (levelId === "level_11") {
    grad.addColorStop(0.0, "#7b8c99");
    grad.addColorStop(0.36, "#adbcc7");
    grad.addColorStop(0.55, "#c9d4dc");
    grad.addColorStop(1.0, "#9ba6af");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1024, 512);
    const sunG = ctx.createRadialGradient(260, 185, 8, 260, 185, 110);
    sunG.addColorStop(0, "rgba(255,252,240,0.85)");
    sunG.addColorStop(1, "rgba(205,216,224,0)");
    ctx.fillStyle = sunG;
    ctx.fillRect(140, 65, 240, 240);
    ctx.fillStyle = "rgba(235, 240, 245, 0.25)";
    for (let i = 0; i < 24; i += 1) {
      ctx.beginPath();
      ctx.ellipse((i * 117) % 1024, 90 + ((i * 43) % 130), 75 + (i % 4) * 28, 18, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (levelId === "level_178_eta") {
    grad.addColorStop(0.0, "#6e9bc4");
    grad.addColorStop(0.35, "#a6c5dc");
    grad.addColorStop(0.52, "#f0dfc8");
    grad.addColorStop(1.0, "#c8baa6");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1024, 512);
    ctx.fillStyle = "rgba(255, 246, 232, 0.36)";
    for (let i = 0; i < 18; i += 1) {
      ctx.beginPath();
      ctx.ellipse((i * 139) % 1024, 70 + ((i * 37) % 140), 90 + (i % 3) * 35, 16, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    grad.addColorStop(0.0, "#1d163b");
    grad.addColorStop(0.24, "#59356e");
    grad.addColorStop(0.42, "#b8557d");
    grad.addColorStop(0.51, "#ffd28a");
    grad.addColorStop(0.62, "#ff9f6b");
    grad.addColorStop(1.0, "#38234f");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1024, 512);
    const sunGlow = ctx.createRadialGradient(768, 256, 12, 768, 256, 180);
    sunGlow.addColorStop(0.0, "rgba(255, 255, 235, 1.0)");
    sunGlow.addColorStop(0.22, "rgba(255, 215, 130, 0.92)");
    sunGlow.addColorStop(0.6, "rgba(255, 120, 130, 0.35)");
    sunGlow.addColorStop(1.0, "rgba(180, 70, 120, 0.0)");
    ctx.fillStyle = sunGlow;
    ctx.fillRect(560, 60, 420, 390);
    ctx.fillStyle = "rgba(255, 175, 215, 0.32)";
    for (let i = 0; i < 22; i += 1) {
      ctx.beginPath();
      ctx.ellipse((i * 113) % 1024, 110 + ((i * 29) % 115), 85 + (i % 4) * 30, 14, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  skyDomeTexCache.set(levelId, tex);

  if (
    (levelId === "level_11" || levelId === "level_178_eta" || levelId === "level_3999") &&
    !skyDomeRequested.has(levelId)
  ) {
    skyDomeRequested.add(levelId);
    skyDomeLoader.load(
      `./assets/textures/sky_${levelId}.jpg`,
      (photoTex) => {
        photoTex.colorSpace = THREE.SRGBColorSpace;
        photoTex.wrapS = THREE.RepeatWrapping;
        photoTex.wrapT = THREE.ClampToEdgeWrapping;
        skyDomeTexCache.set(levelId, photoTex);
        if (typeof state !== "undefined" && state.currentLevelId === levelId && typeof skyDomeMat !== "undefined") {
          skyDomeMat.map = photoTex;
          skyDomeMat.needsUpdate = true;
        }
      },
      undefined,
      () => {
        /* keep canvas sky fallback */
      }
    );
  }
  return tex;
}

function createGlowSpriteTexture(hexColor = "#fff2c2") {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d");
  const grad = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
  grad.addColorStop(0, hexColor);
  grad.addColorStop(0.28, `${hexColor}88`);
  grad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createHazardStripeTexture() {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#d9a21b";
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = "#181818";
  for (let i = -128; i < 256; i += 32) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + 16, 0);
    ctx.lineTo(i - 48, 128);
    ctx.lineTo(i - 64, 128);
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 1);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createCorrugatedTexture() {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d");
  for (let x = 0; x < 128; x += 8) {
    const g = ctx.createLinearGradient(x, 0, x + 8, 0);
    g.addColorStop(0, "#7f878f");
    g.addColorStop(0.5, "#cfd6dc");
    g.addColorStop(1, "#6a727a");
    ctx.fillStyle = g;
    ctx.fillRect(x, 0, 8, 128);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 1);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSignTexture(kind, text = "", bg = "#16181c", fg = "#ffffff") {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext("2d");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 256, 128);

  if (kind === "TRIANGLE_WARN") {
    ctx.strokeStyle = "#ff3229";
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(128, 18);
    ctx.lineTo(192, 110);
    ctx.lineTo(64, 110);
    ctx.closePath();
    ctx.stroke();
    ctx.fillStyle = "#ff3229";
    ctx.fillRect(123, 50, 10, 32);
    ctx.fillRect(123, 90, 10, 10);
  } else if (kind === "RED_X") {
    ctx.strokeStyle = "#ff2b2b";
    ctx.lineWidth = 16;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(82, 24);
    ctx.lineTo(174, 104);
    ctx.moveTo(174, 24);
    ctx.lineTo(82, 104);
    ctx.stroke();
  } else if (kind === "BLUE_EXIT") {
    ctx.fillStyle = "#1263c9";
    ctx.fillRect(0, 0, 256, 128);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 6;
    ctx.strokeRect(8, 8, 240, 112);
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(105, 38, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(96, 52, 18, 34);
    ctx.fillRect(72, 62, 54, 10);
    ctx.fillRect(142, 28, 42, 74);
  } else {
    ctx.strokeStyle = fg;
    ctx.lineWidth = 5;
    ctx.strokeRect(6, 6, 244, 116);
    ctx.fillStyle = fg;
    ctx.font = "bold 40px monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, 128, 66, 224);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createTileGridTexture(bg = "#edf4f8", lineColor = "#adc7d4") {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = lineColor;
  ctx.lineWidth = 2;
  for (let i = 0; i <= 128; i += 16) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 128);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(128, i);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const NEWS_BROADCASTS = [
  { lang: "EN", header: "CH-04 WORLD NEWS", line1: "TRAFFIC & WEATHER ALERT", line2: "TEMP: -3.8C // NO SIGNALS", accent: "#2268b8" },
  { lang: "JP", header: "NHK-BACKROOMS 臨時", line1: "地下連絡網 気温マイナス3.8度", line2: "外部通信途絶 // 換気稼働中", accent: "#b82e2e" },
  { lang: "ES", header: "TELE-NEXUS 24H", line1: "BOLETIN METEOROLOGICO", line2: "SIN TRANSITO EN TUNEL", accent: "#b8741e" },
  { lang: "FR", header: "INFO MONDE DIRECT", line1: "METEO SOUTERRAINE -3.8C", line2: "SECTEUR CENTRAL STABLE", accent: "#276e8c" },
  { lang: "DE", header: "TAGESSCHAU AKTUELL", line1: "TUNNELNETZ TEMPERATUR", line2: "LUEFTUNGSSYSTEM AKTIV", accent: "#3d6b42" },
  { lang: "RU", header: "НОВОСТИ КАНАЛ-1", line1: "СВОДКА ПО ТОННЕЛЯМ", line2: "СВЯЗЬ ОТСУТСТВУЕТ", accent: "#6d3b87" },
];

function paintNewsBroadcastCanvas(canvas, idx) {
  const b = NEWS_BROADCASTS[idx % NEWS_BROADCASTS.length];
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#101622";
  ctx.fillRect(0, 0, 256, 128);
  ctx.fillStyle = b.accent;
  ctx.fillRect(0, 0, 256, 30);
  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 16px monospace";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(`[${b.lang}] ${b.header}`, 10, 15);
  ctx.fillStyle = "#dce8f5";
  ctx.font = "bold 14px sans-serif";
  ctx.fillText(b.line1, 10, 56);
  ctx.fillStyle = "#96adc4";
  ctx.font = "12px monospace";
  ctx.fillText(b.line2, 10, 82);
  ctx.fillStyle = "#c92b2b";
  ctx.fillRect(0, 104, 256, 24);
  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 12px monospace";
  ctx.fillText("LIVE BROADCAST // HUB MONITORING", 10, 116);
}

// ---------------------------------------------------------------------------
// Dual PBR Texture Loader (AI Albedo + Normal + Roughness + Canvas Fallback)
// ---------------------------------------------------------------------------
class LevelMaterialCache {
  constructor(onStatusChange) {
    this.loader = new THREE.TextureLoader();
    this.cache = new Map();
    this.shared = null;
    this.onStatusChange = onStatusChange;
  }

  getMaterials(levelId) {
    if (this.cache.has(levelId)) {
      return this.cache.get(levelId);
    }

    const levelData = getLevelData(levelId);
    const seed = hashStringToSeed(levelId);
    const slots = ["wall", "floor", "ceiling", "door", "accent"];
    const materials = {};
    const status = { total: slots.length, wikiLoaded: 0, proceduralFallback: slots.length };
    const maxAniso = Math.min(8, renderer?.capabilities?.getMaxAnisotropy?.() || 4);
    const pendingLoads = [];

    for (const slot of slots) {
      const spec = levelData.textures[slot];
      const canvas = createProceduralTextureCanvas(
        spec?.proceduralStyle || "level0_wallpaper",
        256,
        256,
        seed + slot.length * 97
      );
      const isSinglePanel =
        slot === "accent" || (slot === "door" && levelId !== "level_0");
      // Ceiling slabs, L178E raised floors & L37 submerged white-tile floor use world-scaled getSharedBoxGeo(..., 2.0/3.0), so repeat stays [1, 1]
      const repeat =
        slot === "floor" && (levelId === "level_178_eta" || levelId === "level_37")
          ? [1, 1]
          : slot === "floor" && (levelId === "the_hub" || levelId === "level_1")
            ? [10, 10]
            : slot === "floor" && levelId === "level_188"
              ? [5, 5]
              : slot === "floor"
                ? [8, 8]
                : [1, 1];

      const procTex = new THREE.CanvasTexture(canvas);
      procTex.wrapS = isSinglePanel ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
      procTex.wrapT = isSinglePanel ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
      procTex.anisotropy = maxAniso;
      procTex.colorSpace = THREE.SRGBColorSpace;
      procTex.repeat.set(repeat[0], repeat[1]);

      const mat = new THREE.MeshStandardMaterial({
        map: procTex,
        color:
          levelId === "level_4" && slot === "wall"
            ? 0xe3edf0
            : levelId === "level_37" && (slot === "wall" || slot === "ceiling")
              ? 0xf4f3ea
              : levelId === "level_37" && slot === "floor"
                ? 0xeaf4f0
                : 0xffffff,
        roughness:
          levelId === "level_3999" && slot === "floor"
            ? 0.38
            : levelId === "level_3999" && (slot === "wall" || slot === "ceiling")
              ? 0.72
              : levelId === "level_37" && slot === "floor"
                ? 0.30
                : levelId === "level_37" && slot === "ceiling"
                  ? 0.52
                  : levelId === "level_37" && slot === "wall"
                    ? 0.32
                    : levelId === "level_4" && slot === "floor"
                      ? 0.72
                      : slot === "floor"
                        ? 0.88
                        : slot === "door"
                          ? 0.45
                          : 0.85,
        metalness:
          levelId === "level_3999" && slot === "floor"
            ? 0.10
            : levelId === "level_37" && (slot === "wall" || slot === "ceiling" || slot === "floor")
              ? 0.05
              : slot === "door" && levelId !== "level_0"
                ? 0.62
                : 0.05,
        envMapIntensity:
          levelId === "level_3999" && slot === "floor"
            ? 1.32
            : levelId === "level_3999" && (slot === "wall" || slot === "ceiling")
              ? 0.65
              : levelId === "level_37" && slot === "ceiling"
                ? 0.36
                : levelId === "level_37" && (slot === "wall" || slot === "floor")
                  ? 0.58
                  : levelId === "level_4" && slot === "floor"
                    ? 0.65
                    : slot === "door"
                      ? 0.9
                      : levelId === "the_hub" && slot === "floor"
                        ? 1.15
                        : levelId === "level_1" && slot === "floor"
                          ? 1.05
                          : 0.45,
      });
      if (spec?.normalScale) {
        mat.normalScale = new THREE.Vector2(spec.normalScale, spec.normalScale);
      }
      if (levelId === "level_3999" && slot === "ceiling") {
        mat.emissive.setHex(0x28242e);
        mat.emissiveIntensity = 0.48;
      }

      materials[slot] = mat;
      pendingLoads.push({
        slot,
        spec,
        mat,
        procTex,
        isSinglePanel,
        repeat,
        candidates: resolveTextureCandidates(levelId, slot),
      });
    }

    const ceilingEmissiveMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(levelData.environment.lightColor),
    });
    const glitchMat = new THREE.MeshStandardMaterial({
      map: materials.wall.map,
      color: 0xc2b278,
      emissive: 0x161206,
      emissiveIntensity: 0.16,
      transparent: true,
      opacity: 0.94,
      roughness: 0.72,
    });

    for (const item of pendingLoads) {
      this._tryLoadCandidates(
        item.candidates,
        item.slot,
        item.mat,
        item.procTex,
        status,
        {
          isSinglePanel: item.isSinglePanel,
          anisotropy: maxAniso,
          repeat: item.repeat,
          onUpgrade: item.slot === "wall" ? (tex) => {
            glitchMat.map = tex;
            glitchMat.needsUpdate = true;
          } : null,
        }
      );

      // Load paired tangent-space Normal Map
      if (item.spec?.normalPath) {
        this._loadAuxMap(item.spec.normalPath, {
          isSinglePanel: item.isSinglePanel,
          anisotropy: maxAniso,
          repeat: item.repeat,
          onLoaded: (nTex) => {
            item.mat.normalMap = nTex;
            item.mat.needsUpdate = true;
            if (item.slot === "wall") {
              glitchMat.normalMap = nTex;
              glitchMat.needsUpdate = true;
            }
          },
        });
      }

      // Load paired Roughness Map
      if (item.spec?.roughnessPath) {
        this._loadAuxMap(item.spec.roughnessPath, {
          isSinglePanel: item.isSinglePanel,
          anisotropy: maxAniso,
          repeat: item.repeat,
          onLoaded: (rTex) => {
            item.mat.roughnessMap = rTex;
            item.mat.roughness = 1.0; // modulated cleanly by roughnessMap
            item.mat.needsUpdate = true;
          },
        });
      }
    }

    const pipeMat = new THREE.MeshStandardMaterial({
      color: levelId === "the_hub" ? 0x8b9098 : 0x6b3b24,
      roughness: 0.42,
      metalness: 0.72,
      envMapIntensity: 0.9,
    });
    const stairsMat = new THREE.MeshStandardMaterial({
      color: 0x5c6066,
      roughness: 0.82,
      metalness: 0.18,
    });

    if (!this.shared) {
      const loadSharedPbr = (mat, albedoUrl, normalUrl, roughUrl, { repeat = [1, 1], slotName = "shared" } = {}) => {
        this._tryLoadCandidates(
          [albedoUrl],
          slotName,
          mat,
          mat.map,
          { total: 1, wikiLoaded: 0, proceduralFallback: 1 },
          { isSinglePanel: false, anisotropy: maxAniso, repeat }
        );
        this._loadAuxMap(normalUrl, {
          isSinglePanel: false,
          anisotropy: maxAniso,
          repeat,
          onLoaded: (nTex) => {
            mat.normalMap = nTex;
            mat.needsUpdate = true;
          },
        });
        this._loadAuxMap(roughUrl, {
          isSinglePanel: false,
          anisotropy: maxAniso,
          repeat,
          onLoaded: (rTex) => {
            mat.roughnessMap = rTex;
            mat.roughness = 1.0;
            mat.needsUpdate = true;
          },
        });
      };

      const makeFallbackTex = (style, seedOffset, repeat = [1, 1]) => {
        const c = createProceduralTextureCanvas(style, 256, 256, seedOffset);
        const t = new THREE.CanvasTexture(c);
        t.wrapS = THREE.RepeatWrapping;
        t.wrapT = THREE.RepeatWrapping;
        t.repeat.set(repeat[0], repeat[1]);
        t.colorSpace = THREE.SRGBColorSpace;
        return t;
      };

      const hubConcreteMat = new THREE.MeshStandardMaterial({
        map: makeFallbackTex("level1_concrete", 777, [6, 5]),
        color: 0xd0ba94,
        roughness: 0.92,
        metalness: 0.06,
        normalScale: new THREE.Vector2(1.1, 1.1),
        side: THREE.BackSide,
      });
      loadSharedPbr(
        hubConcreteMat,
        "./assets/textures/tex_l1_concrete_wall.jpg",
        "./assets/textures/tex_l1_concrete_wall_nrm.jpg",
        "./assets/textures/tex_l1_concrete_wall_rgh.jpg",
        { repeat: [6, 5], slotName: "hub_concrete" }
      );

      const hubRoadMat = new THREE.MeshStandardMaterial({
        map: makeFallbackTex("hub_road", 778, [1, 1]),
        color: 0xffffff,
        roughness: 0.78,
        metalness: 0.06,
        envMapIntensity: 1.25,
        normalScale: new THREE.Vector2(1.35, 1.35),
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });
      loadSharedPbr(
        hubRoadMat,
        "./assets/textures/tex_hub_asphalt.jpg",
        "./assets/textures/tex_hub_asphalt_nrm.jpg",
        "./assets/textures/tex_hub_asphalt_rgh.jpg",
        { repeat: [1, 1], slotName: "hub_road" }
      );

      const sidewalkMat = new THREE.MeshStandardMaterial({
        map: makeFallbackTex("level1_concrete", 779, [1, 1]),
        color: 0xd8d2c6,
        roughness: 0.88,
        metalness: 0.04,
        envMapIntensity: 0.55,
        normalScale: new THREE.Vector2(1.15, 1.15),
      });
      loadSharedPbr(
        sidewalkMat,
        "./assets/textures/tex_hub_sidewalk.jpg",
        "./assets/textures/tex_hub_sidewalk_nrm.jpg",
        "./assets/textures/tex_hub_sidewalk_rgh.jpg",
        { repeat: [1, 1], slotName: "hub_sidewalk" }
      );

      const l2WoodMat = new THREE.MeshStandardMaterial({
        map: makeFallbackTex("level1_concrete", 888, [1, 1]),
        color: 0xffffff,
        roughness: 0.9,
        metalness: 0.04,
        normalScale: new THREE.Vector2(1.1, 1.1),
      });
      loadSharedPbr(
        l2WoodMat,
        "./assets/textures/tex_l2_wood_wall.jpg",
        "./assets/textures/tex_l2_wood_wall_nrm.jpg",
        "./assets/textures/tex_l2_wood_wall_rgh.jpg",
        { repeat: [1, 1], slotName: "l2_wood" }
      );

      const rustPipeMat = new THREE.MeshStandardMaterial({
        map: makeFallbackTex("level2_rust_pipe", 999, [1, 1]),
        color: 0xffffff,
        roughness: 0.78,
        metalness: 0.45,
        envMapIntensity: 0.9,
        normalScale: new THREE.Vector2(1.15, 1.15),
      });
      loadSharedPbr(
        rustPipeMat,
        "./assets/textures/tex_pipe_rust.jpg",
        "./assets/textures/tex_pipe_rust_nrm.jpg",
        "./assets/textures/tex_pipe_rust_rgh.jpg",
        { repeat: [1, 1], slotName: "rust_pipe" }
      );

      const makeSteelPipeMat = (colorHex, roughness = 0.44, metalness = 0.68) =>
        new THREE.MeshStandardMaterial({
          map: makeFallbackTex("hub_door", 512, [1, 1]),
          color: colorHex,
          roughness,
          metalness,
          envMapIntensity: 1.05,
          normalScale: new THREE.Vector2(0.95, 0.95),
        });

      const darkPipeMat = makeSteelPipeMat(0x50565d, 0.44, 0.72);
      const hubPipeMat = makeSteelPipeMat(0x9ca4ad, 0.4, 0.74);
      const l1OrangePipeMat = makeSteelPipeMat(0xd06236, 0.48, 0.52);
      const l1GreyPipeMat = makeSteelPipeMat(0xa4acb5, 0.46, 0.6);
      const steelPipeMats = [darkPipeMat, hubPipeMat, l1OrangePipeMat, l1GreyPipeMat];

      this.loader.load("./assets/textures/tex_pipe_metal.jpg", (tex) => {
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.anisotropy = maxAniso;
        tex.colorSpace = THREE.SRGBColorSpace;
        for (const pm of steelPipeMats) {
          const old = pm.map;
          pm.map = tex;
          pm.needsUpdate = true;
          if (old && old !== tex) old.dispose();
        }
      });
      this._loadAuxMap("./assets/textures/tex_pipe_metal_nrm.jpg", {
        isSinglePanel: false,
        anisotropy: maxAniso,
        repeat: [1, 1],
        onLoaded: (nTex) => {
          for (const pm of steelPipeMats) {
            pm.normalMap = nTex;
            pm.needsUpdate = true;
          }
        },
      });
      this._loadAuxMap("./assets/textures/tex_pipe_metal_rgh.jpg", {
        isSinglePanel: false,
        anisotropy: maxAniso,
        repeat: [1, 1],
        onLoaded: (rTex) => {
          for (const pm of steelPipeMats) {
            pm.roughnessMap = rTex;
            pm.roughness = 1.0;
            pm.needsUpdate = true;
          }
        },
      });

      const hydrolitisPuddleMat = new THREE.MeshStandardMaterial({
        map: createPuddleFallbackTexture(false),
        roughness: 0.03,
        metalness: 0.12,
        envMapIntensity: 2.8,
        normalScale: new THREE.Vector2(0.22, 0.22),
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
      const falsePuddleMat = new THREE.MeshStandardMaterial({
        map: createPuddleFallbackTexture(true),
        roughness: 0.16,
        metalness: 0.06,
        envMapIntensity: 1.35,
        normalScale: new THREE.Vector2(0.2, 0.2),
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3,
      });
      this.loader.load("./assets/textures/tex_puddle_hydrolitis.png", (tex) => {
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.anisotropy = maxAniso;
        tex.colorSpace = THREE.SRGBColorSpace;
        const old = hydrolitisPuddleMat.map;
        hydrolitisPuddleMat.map = tex;
        hydrolitisPuddleMat.needsUpdate = true;
        if (old) old.dispose();
      });
      this.loader.load("./assets/textures/tex_puddle_false.png", (tex) => {
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.anisotropy = maxAniso;
        tex.colorSpace = THREE.SRGBColorSpace;
        const old = falsePuddleMat.map;
        falsePuddleMat.map = tex;
        falsePuddleMat.needsUpdate = true;
        if (old) old.dispose();
      });
      this._loadAuxMap("./assets/textures/tex_puddle_nrm.jpg", {
        isSinglePanel: true,
        anisotropy: maxAniso,
        repeat: [1, 1],
        onLoaded: (nTex) => {
          hydrolitisPuddleMat.normalMap = nTex;
          hydrolitisPuddleMat.needsUpdate = true;
          falsePuddleMat.normalMap = nTex;
          falsePuddleMat.needsUpdate = true;
        },
      });

      const makeHubLeafMat = (tintHex) => {
        const m = new THREE.MeshStandardMaterial({
          map: makeFallbackTex("hub_door", 404, [1, 1]),
          color: tintHex,
          roughness: 0.48,
          metalness: 0.58,
          envMapIntensity: 0.95,
          normalScale: new THREE.Vector2(1.0, 1.0),
        });
        loadSharedPbr(
          m,
          "./assets/textures/tex_metal_door.jpg",
          "./assets/textures/tex_metal_door_nrm.jpg",
          "./assets/textures/tex_metal_door_rgh.jpg",
          { repeat: [1, 1], slotName: "hub_door_leaf" }
        );
        return m;
      };

      const newsTvCanvas = document.createElement("canvas");
      newsTvCanvas.width = 256;
      newsTvCanvas.height = 128;
      paintNewsBroadcastCanvas(newsTvCanvas, 0);
      const newsTvTex = new THREE.CanvasTexture(newsTvCanvas);
      newsTvTex.colorSpace = THREE.SRGBColorSpace;

      const hazardTex = createHazardStripeTexture();
      hazardTex.anisotropy = maxAniso;
      const corrugatedTex = createCorrugatedTexture();
      corrugatedTex.anisotropy = maxAniso;
      const glowOrange = createGlowSpriteTexture("#ff9c47");
      const glowCool = createGlowSpriteTexture("#dceeff");
      const glowCold = createGlowSpriteTexture("#e6f5ea");

      const maintWhiteWallMat = new THREE.MeshStandardMaterial({
        map: makeFallbackTex("level1_concrete", 812, [1, 1]),
        color: 0xf1f4f7,
        roughness: 0.82,
        metalness: 0.03,
        normalScale: new THREE.Vector2(0.75, 0.75),
      });
      loadSharedPbr(
        maintWhiteWallMat,
        "./assets/textures/tex_l1_concrete_wall.jpg",
        "./assets/textures/tex_l1_concrete_wall_nrm.jpg",
        "./assets/textures/tex_l1_concrete_wall_rgh.jpg",
        { repeat: [1, 1], slotName: "maint_white_wall" }
      );

      const steamSpriteMat = new THREE.SpriteMaterial({
        map: glowCold,
        color: 0xeaf2ee,
        transparent: true,
        opacity: 0.2,
        depthWrite: false,
      });
      steamSpriteMat.userData = { sharedMat: true };

      const keyGlintMat = new THREE.SpriteMaterial({
        map: glowCool,
        color: 0xfff6d2,
        transparent: true,
        opacity: 0.16,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      keyGlintMat.userData = { sharedMat: true };

      const engawaWoodMat = new THREE.MeshStandardMaterial({
        map: makeFallbackTex("level1_concrete", 778, [1, 1]),
        color: 0xffffff,
        roughness: 0.72,
        metalness: 0.04,
        normalScale: new THREE.Vector2(0.9, 0.9),
      });
      loadSharedPbr(
        engawaWoodMat,
        "./assets/textures/tex_l178e_engawa_wood.jpg",
        "./assets/textures/tex_l178e_engawa_wood_nrm.jpg",
        "./assets/textures/tex_l178e_engawa_wood_rgh.jpg",
        { repeat: [1, 1], slotName: "l178e_engawa_wood" }
      );

      const l3999PoolTileMat = new THREE.MeshStandardMaterial({
        map: makeFallbackTex("level1_concrete", 779, [1, 1]),
        color: 0xe6e4ec,
        roughness: 0.16,
        metalness: 0.08,
        envMapIntensity: 1.55,
        normalScale: new THREE.Vector2(0.55, 0.55),
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });
      loadSharedPbr(
        l3999PoolTileMat,
        "./assets/textures/tex_l3999_pool_tile.jpg",
        "./assets/textures/tex_l3999_pool_tile_nrm.jpg",
        "./assets/textures/tex_l3999_pool_tile_rgh.jpg",
        { repeat: [1, 1], slotName: "l3999_pool_tile" }
      );

      const l3999NatDeckMat = new THREE.MeshStandardMaterial({
        map: createDetailTexture("nat_deck_porcelain", 1, 1),
        color: 0xffffff,
        roughness: 0.26,
        metalness: 0.04,
        envMapIntensity: 1.25,
      });
      const l3999NatCoveWashMat = new THREE.MeshBasicMaterial({
        map: createDetailTexture("nat_cove_glow", 1, 1),
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });

      const l3999MallMarbleMat = new THREE.MeshStandardMaterial({
        map: makeFallbackTex("level1_concrete", 778, [1, 1]),
        color: 0xcfd3de,
        roughness: 0.48,
        metalness: 0.04,
        envMapIntensity: 1.25,
        normalScale: new THREE.Vector2(0.75, 0.75),
      });
      loadSharedPbr(
        l3999MallMarbleMat,
        "./assets/textures/tex_l3999_limestone.jpg",
        "./assets/textures/tex_l3999_limestone_nrm.jpg",
        "./assets/textures/tex_l3999_limestone_rgh.jpg",
        { repeat: [1, 1], slotName: "l3999_limestone" }
      );
      const l3999SoffitWallMat = new THREE.MeshStandardMaterial({
        map: makeFallbackTex("level1_concrete", 777, [1, 1]),
        color: 0xc9cedc,
        roughness: 0.74,
        metalness: 0.02,
        envMapIntensity: 0.72,
        normalScale: new THREE.Vector2(0.55, 0.55),
      });
      loadSharedPbr(
        l3999SoffitWallMat,
        "./assets/textures/tex_l3999_plaster.jpg",
        "./assets/textures/tex_l3999_plaster_nrm.jpg",
        "./assets/textures/tex_l3999_plaster_rgh.jpg",
        { repeat: [1, 1], slotName: "l3999_plaster" }
      );
      const l3999AsphaltMatPbr = new THREE.MeshStandardMaterial({
        map: createDetailTexture("parking_asphalt", 6, 6),
        color: 0xdad6de,
        emissive: 0x16141d,
        emissiveIntensity: 0.32,
        roughness: 0.78,
        metalness: 0.05,
        envMapIntensity: 0.85,
        normalScale: new THREE.Vector2(0.95, 0.95),
        side: THREE.DoubleSide,
      });
      loadSharedPbr(
        l3999AsphaltMatPbr,
        "./assets/textures/tex_l3999_asphalt.jpg",
        "./assets/textures/tex_l3999_asphalt_nrm.jpg",
        "./assets/textures/tex_l3999_asphalt_rgh.jpg",
        { repeat: [2, 2], slotName: "l3999_asphalt" }
      );
      const l3999HorizonBldgMatPbr = new THREE.MeshStandardMaterial({
        map: createDetailTexture("horizon_bldg_facade", 1, 1),
        color: 0xe6dfe2,
        emissive: 0xc2b0be,
        emissiveIntensity: 0.34,
        roughness: 0.52,
        metalness: 0.14,
        envMapIntensity: 1.35,
        normalScale: new THREE.Vector2(0.85, 0.85),
      });
      loadSharedPbr(
        l3999HorizonBldgMatPbr,
        "./assets/textures/tex_l3999_tower.jpg",
        "./assets/textures/tex_l3999_tower_nrm.jpg",
        "./assets/textures/tex_l3999_tower_rgh.jpg",
        { repeat: [1, 1], slotName: "l3999_tower" }
      );
      new THREE.TextureLoader().load(`./assets/textures/tex_l3999_tower.jpg?v=${APP_VERSION.version}`, (t) => {
        t.colorSpace = THREE.SRGBColorSpace;
        l3999HorizonBldgMatPbr.emissiveMap = t;
        l3999HorizonBldgMatPbr.needsUpdate = true;
      });
      const l3999HorizonBldgAltMatPbr = new THREE.MeshStandardMaterial({
        map: createDetailTexture("horizon_bldg_facade", 1, 1),
        color: 0xcbd2dc,
        emissive: 0xaab4c8,
        emissiveIntensity: 0.08,
        roughness: 0.14,
        metalness: 0.62,
        envMapIntensity: 2.65,
        normalScale: new THREE.Vector2(0.85, 0.85),
      });
      loadSharedPbr(
        l3999HorizonBldgAltMatPbr,
        "./assets/textures/tex_l3999_tower_alt.jpg",
        "./assets/textures/tex_l3999_tower_alt_nrm.jpg",
        "./assets/textures/tex_l3999_tower_alt_rgh.jpg",
        { repeat: [1, 1], slotName: "l3999_tower_alt" }
      );
      new THREE.TextureLoader().load(`./assets/textures/tex_l3999_tower_alt.jpg?v=${APP_VERSION.version}`, (t) => {
        t.colorSpace = THREE.SRGBColorSpace;
        l3999HorizonBldgAltMatPbr.emissiveMap = t;
        l3999HorizonBldgAltMatPbr.needsUpdate = true;
      });
      const l3999CanopySignMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
      });
      new THREE.TextureLoader().load(`./assets/textures/tex_l3999_canopy_399.png?v=${APP_VERSION.version}`, (t) => {
        t.colorSpace = THREE.SRGBColorSpace;
        t.anisotropy = maxAniso;
        l3999CanopySignMat.map = t;
        l3999CanopySignMat.needsUpdate = true;
      });
      const l3999CarPlateMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
      });
      new THREE.TextureLoader().load(`./assets/textures/tex_l3999_car_plate.png?v=${APP_VERSION.version}`, (t) => {
        t.colorSpace = THREE.SRGBColorSpace;
        t.anisotropy = maxAniso;
        l3999CarPlateMat.map = t;
        l3999CarPlateMat.needsUpdate = true;
      });
      const l3999CarGlassMatPbr = new THREE.MeshPhysicalMaterial({
        color: 0x3b3e52,
        emissive: 0xdcc4d4,
        emissiveIntensity: 0.36,
        roughness: 0.025,
        metalness: 0.52,
        reflectivity: 1.0,
        clearcoat: 1.0,
        clearcoatRoughness: 0.025,
        envMapIntensity: 3.4,
      });
      new THREE.TextureLoader().load(`./assets/textures/tex_l3999_car_glass.jpg?v=${APP_VERSION.version}`, (t) => {
        t.colorSpace = THREE.SRGBColorSpace;
        l3999CarGlassMatPbr.map = t;
        l3999CarGlassMatPbr.emissiveMap = t;
        l3999CarGlassMatPbr.needsUpdate = true;
      });
      const l3999TreeLeafCardMatPbr = new THREE.MeshLambertMaterial({
        map: createDetailTexture("tree_leaf_card", 1, 1),
        color: 0xe6e8d4,
        emissive: 0x42402c,
        emissiveIntensity: 0.56,
        vertexColors: true,
        alphaTest: 0.36,
        side: THREE.DoubleSide,
      });
      new THREE.TextureLoader().load(`./assets/textures/tex_l3999_olive_cluster.png?v=${APP_VERSION.version}`, (t) => {
        t.colorSpace = THREE.SRGBColorSpace;
        t.anisotropy = maxAniso;
        l3999TreeLeafCardMatPbr.map = t;
        l3999TreeLeafCardMatPbr.needsUpdate = true;
      });

      this.shared = {
        hubConcreteMat,
        hubRoadMat,
        sidewalkMat,
        l2WoodMat,
        maintWhiteWallMat,
        engawaWoodMat,
        l3999PoolTileMat,
        l3999NatDeckMat,
        l3999NatCoveWashMat,
        corrugatedWallMat: new THREE.MeshStandardMaterial({
          map: corrugatedTex,
          color: 0xc2c8ce,
          roughness: 0.48,
          metalness: 0.48,
          envMapIntensity: 0.85,
        }),
        warehouseSteelMat: new THREE.MeshStandardMaterial({ color: 0x3a4046, roughness: 0.56, metalness: 0.65 }),
        truckWhiteMat: new THREE.MeshStandardMaterial({ color: 0xdee2e6, roughness: 0.42, metalness: 0.25, envMapIntensity: 0.95 }),
        almondWaterMat: new THREE.MeshStandardMaterial({
          color: 0xd8cba8,
          roughness: 0.12,
          metalness: 0.08,
          transparent: true,
          opacity: 0.84,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        }),
        frostMat: new THREE.MeshStandardMaterial({
          color: 0xd6ecff,
          roughness: 0.72,
          metalness: 0.04,
          transparent: true,
          opacity: 0.68,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        }),
        brickFragmentMat: new THREE.MeshStandardMaterial({ color: 0x6b4537, roughness: 0.9, metalness: 0.03 }),
        warehouseLightMat: new THREE.MeshBasicMaterial({ color: 0xffe4b8 }),
        maintLightMat: new THREE.MeshBasicMaterial({ color: 0xf6fbff }),
        stairsSignMat: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "STAIRS", "#1d2226", "#e6edf2") }),
        upFloorSignMat: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "UP FLOOR", "#1d2226", "#ffcf66") }),
        steamSpriteMat,
        keyGlintMat,
        rustPipeMat,
        darkPipeMat,
        hubPipeMat,
        l1OrangePipeMat,
        l1GreyPipeMat,
        hydrolitisPuddleMat,
        falsePuddleMat,
        newsTvCanvas,
        newsTvTex,
        newsTvMat: new THREE.MeshBasicMaterial({ map: newsTvTex }),
        hubDoorLeafMats: {
          level_0: makeHubLeafMat(0xe6da9e),
          level_1: makeHubLeafMat(0xaeb6be),
          level_2: makeHubLeafMat(0x8c7b6e),
          level_3: makeHubLeafMat(0xa85d32),
          level_4: makeHubLeafMat(0x6b9c87),
          level_11: makeHubLeafMat(0x8c969e),
          level_37: makeHubLeafMat(0x52c4cc),
          level_178_eta: makeHubLeafMat(0xd99b43),
          level_188: makeHubLeafMat(0x9aa4ad),
          level_3999: makeHubLeafMat(0xd13bf7),
        },
        goldPhiMat: new THREE.MeshStandardMaterial({ color: 0xd9a832, roughness: 0.25, metalness: 0.88, envMapIntensity: 1.3 }),
        tileL37Mat: new THREE.MeshStandardMaterial({
          map: createTileGridTexture("#f4f3ea", "#a6aba6"),
          color: 0xf4f3ea,
          roughness: 0.30,
          metalness: 0.05,
          envMapIntensity: 0.56,
          normalScale: new THREE.Vector2(0.88, 0.88),
        }),
        l37WaterlineBandMat: new THREE.MeshStandardMaterial({
          color: 0x3b665d,
          roughness: 0.14,
          metalness: 0.08,
          transparent: true,
          opacity: 0.28,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        }),
        neonL154Mat: new THREE.MeshStandardMaterial({ color: 0x1d1a2c, emissive: 0x7c2ae8, emissiveIntensity: 0.35, roughness: 0.35, metalness: 0.6 }),
        carpetIndentMat: new THREE.MeshStandardMaterial({ color: 0x5e5028, roughness: 0.96, transparent: true, opacity: 0.42, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
        rebarMat: new THREE.MeshStandardMaterial({ color: 0x5c2f1b, roughness: 0.65, metalness: 0.7 }),
        maintBlackDoorMat: new THREE.MeshStandardMaterial({ color: 0x101214, roughness: 0.38, metalness: 0.78, envMapIntensity: 0.9 }),
        warehouseWoodDoorMat: new THREE.MeshStandardMaterial({ color: 0x6b4528, roughness: 0.82, metalness: 0.04 }),
        warehousePinkDoorMat: new THREE.MeshStandardMaterial({ color: 0xb98d96, roughness: 0.84, metalness: 0.04 }),
        warehouseWhiteDoorMat: new THREE.MeshStandardMaterial({ color: 0xd2d4d1, roughness: 0.8, metalness: 0.04 }),
        alcoveVoidMat: new THREE.MeshStandardMaterial({ color: 0x100c08, roughness: 0.95 }),
        crawlWireMat: new THREE.MeshBasicMaterial({ color: 0x141418 }),
        crawlSparkMat: new THREE.MeshBasicMaterial({ color: 0x6ce5ff }),
        manilaLightPoolMat: new THREE.MeshBasicMaterial({
          map: glowOrange,
          transparent: true,
          opacity: 0.22,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
        hazardStripeMat: new THREE.MeshStandardMaterial({ map: hazardTex, roughness: 0.72 }),
        baseboardMat: new THREE.MeshStandardMaterial({ color: 0x8d8147, roughness: 0.78 }),
        outletMat: new THREE.MeshStandardMaterial({ color: 0xded6b5, roughness: 0.55 }),
        socketDarkMat: new THREE.MeshBasicMaterial({ color: 0x1b1a16 }),
        crownTrimMat: new THREE.MeshStandardMaterial({ color: 0x9c6e46, roughness: 0.65 }),
        woodMat: new THREE.MeshStandardMaterial({ map: createDetailTexture("wood_grain", 1, 1), color: 0xeae0d5, roughness: 0.72, normalScale: new THREE.Vector2(0.85, 0.85) }),
        paperMat: new THREE.MeshStandardMaterial({ color: 0xeae2c8, roughness: 0.9 }),
        brassMat: new THREE.MeshStandardMaterial({ color: 0xd4a442, roughness: 0.3, metalness: 0.88 }),
        pillarBandMat: new THREE.MeshStandardMaterial({ color: 0x6e2c36, roughness: 0.72 }),
        hazardYellowMat: new THREE.MeshStandardMaterial({ color: 0xd9a520, roughness: 0.6 }),
        barrierOrangeMat: new THREE.MeshStandardMaterial({ color: 0xd95826, roughness: 0.65 }),
        roadLineMat: new THREE.MeshBasicMaterial({ color: 0xe6e3d8, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
        curbRedGlowMat: new THREE.MeshBasicMaterial({ color: 0xff3b2f }),
        gantryMat: new THREE.MeshStandardMaterial({ color: 0x17181c, roughness: 0.45, metalness: 0.75 }),
        warnSignMat: new THREE.MeshBasicMaterial({ map: createSignTexture("TRIANGLE_WARN") }),
        redXSignMat: new THREE.MeshBasicMaterial({ map: createSignTexture("RED_X") }),
        blueExitSignMat: new THREE.MeshBasicMaterial({ map: createSignTexture("BLUE_EXIT") }),
        exitSignMat: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "EXIT", "#0d381e", "#52ff91") }),
        fireExitSignMat: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "FIRE EXIT", "#3a100c", "#ff775e") }),
        lorePhiSignMat: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "PHI (Φ)", "#45330a", "#ffd966") }),
        lore37SignMat: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "LVL 37", "#193647", "#d6f2ff") }),
        lore154SignMat: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "LVL 154", "#23123a", "#e49eff") }),
        doorLabelMats: {
          level_0: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "LEVEL 0", "#3a3216", "#ffe375") }),
          level_1: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "LEVEL 1", "#232629", "#d8e0e8") }),
          level_2: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "LEVEL 2", "#331a0f", "#ff9e66") }),
          level_3: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "LEVEL 3", "#381c0d", "#ffae6b") }),
          level_4: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "LEVEL 4", "#182d26", "#9be0c4") }),
          level_11: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "LEVEL 11", "#22272c", "#d0dae3") }),
          level_37: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "LEVEL 37", "#0d3540", "#9ff4ff") }),
          level_178_eta: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "LVL 178η", "#2d1d0d", "#ffd88f") }),
          level_188: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "LVL 188", "#1d2226", "#e6eaee") }),
          level_3999: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "LVL 3999", "#2a0e3d", "#f59bff") }),
          manila_room: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "MANILA", "#332211", "#ffc375") }),
        },
        transformerMat: new THREE.MeshStandardMaterial({ color: 0x3b4248, roughness: 0.46, metalness: 0.72 }),
        warningLedMat: new THREE.MeshBasicMaterial({ color: 0xff8a2b }),
        l3IronGateMat: new THREE.MeshStandardMaterial({ color: 0xd8dde2, roughness: 0.45, metalness: 0.72 }),
        l3GrateMat: new THREE.MeshStandardMaterial({ color: 0x30363c, roughness: 0.45, metalness: 0.75 }),
        l3OutOfBoundsMat: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "OUT OF BOUNDS", "#161614", "#ffcc29") }),
        l3ConeOrangeMat: new THREE.MeshStandardMaterial({ color: 0xff5a1f, roughness: 0.55 }),
        l3Sign447Mat: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "ELECTRICAL 447", "#3a1a0c", "#ffbb66") }),
        l3DeepWaterMat: new THREE.MeshStandardMaterial({
          color: 0x283834,
          roughness: 0.12,
          metalness: 0.18,
          transparent: true,
          opacity: 0.82,
          depthWrite: false,
        }),
        rainWindowMat: new THREE.MeshStandardMaterial({
          map: createDetailTexture("rain_window", 2, 1),
          color: 0xd8e3e6,
          emissive: 0x5c7280,
          emissiveIntensity: 0.48,
          roughness: 0.14,
          metalness: 0.18,
          transparent: true,
          opacity: 0.86,
          depthWrite: false,
          normalScale: new THREE.Vector2(0.85, 0.85),
        }),
        cubicleMat: new THREE.MeshStandardMaterial({ map: createDetailTexture("cubicle_fabric", 1, 1), color: 0xe6ebee, roughness: 0.9, normalScale: new THREE.Vector2(0.85, 0.85) }),
        deskWoodMat: new THREE.MeshStandardMaterial({ map: createDetailTexture("wood_grain", 1, 1), color: 0xdfd3c4, roughness: 0.68, normalScale: new THREE.Vector2(0.8, 0.8) }),
        monitorScreenMat: new THREE.MeshBasicMaterial({ color: 0x264857 }),
        l4OfficeChairMat: new THREE.MeshStandardMaterial({ color: 0x26292e, roughness: 0.84, metalness: 0.08 }),
        l4GlassFrameMat: new THREE.MeshStandardMaterial({ color: 0x23272c, roughness: 0.40, metalness: 0.58 }),
        l4GlassPaneMat: new THREE.MeshStandardMaterial({
          color: 0xaab9b8,
          roughness: 0.14,
          metalness: 0.12,
          transparent: true,
          opacity: 0.28,
          depthWrite: false,
        }),
        l4CurtainMat: new THREE.MeshStandardMaterial({ color: 0xcfc9be, roughness: 0.92, side: THREE.DoubleSide }),
        l4BlindsMat: new THREE.MeshStandardMaterial({ map: createDetailTexture("office_blinds", 3, 1), color: 0xffffff, roughness: 0.78, normalScale: new THREE.Vector2(0.8, 0.8) }),
        l4WhitePillarMat: new THREE.MeshStandardMaterial({ color: 0xc5cdcc, roughness: 0.86 }),
        l4BaseboardMat: new THREE.MeshStandardMaterial({ color: 0x262a2f, roughness: 0.78, metalness: 0.08 }),
        l4DoorFrameMat: new THREE.MeshStandardMaterial({ color: 0x879194, roughness: 0.44, metalness: 0.46 }),
        l4KickplateMat: new THREE.MeshStandardMaterial({ color: 0x9fa7a9, roughness: 0.34, metalness: 0.72 }),
        l4OfficeDoorMat: new THREE.MeshStandardMaterial({ color: 0xc8d0cb, roughness: 0.62, metalness: 0.06 }),
        l4CeilingGapMat: new THREE.MeshStandardMaterial({ color: 0x0b0e11, roughness: 0.96, metalness: 0.02 }),
        l4DeadTrofferMat: new THREE.MeshStandardMaterial({ color: 0x8f9698, roughness: 0.56, metalness: 0.12 }),
        l4ExitSignMat: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "EXIT", "#4d1212", "#ff7066") }),
        l4CoolerBodyMat: new THREE.MeshStandardMaterial({ color: 0xe6ebec, roughness: 0.46, metalness: 0.14 }),
        l4CoolerBottleMat: new THREE.MeshStandardMaterial({ color: 0x5ca4d6, roughness: 0.14, metalness: 0.08, transparent: true, opacity: 0.72 }),
        vendingChassisMat: new THREE.MeshStandardMaterial({ color: 0x566573, roughness: 0.46, metalness: 0.34 }),
        vendingFrontMat: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "ALMOND H2O", "#132c3d", "#9be2ff") }),
        trafficRedMat: new THREE.MeshBasicMaterial({ color: 0xff2b2b }),
        trafficYellowMat: new THREE.MeshBasicMaterial({ color: 0xffcc22 }),
        trafficGreenMat: new THREE.MeshBasicMaterial({ color: 0x22eb6b }),
        l11SignMat: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "CITY AVE", "#133622", "#d8f5e3") }),
        l11CrosswalkMat: new THREE.MeshBasicMaterial({ color: 0xe6e4dc, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
        l11YellowLineMat: new THREE.MeshBasicMaterial({ color: 0xe8b92c, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
        l11StorefrontGlassMat: new THREE.MeshStandardMaterial({ color: 0x263540, roughness: 0.08, metalness: 0.72, envMapIntensity: 1.8 }),
        l11BrickTowerMat: new THREE.MeshStandardMaterial({ map: createDetailTexture("city_brick_tower", 1, 1), color: 0xffffff, roughness: 0.86, normalScale: new THREE.Vector2(1.05, 1.05) }),
        l11StripeTowerMat: new THREE.MeshStandardMaterial({ map: createDetailTexture("city_stripe_tower", 1, 1), color: 0xffffff, roughness: 0.84, normalScale: new THREE.Vector2(0.95, 0.95) }),
        l11HollowConcreteMat: new THREE.MeshStandardMaterial({ map: createDetailTexture("city_hollow_concrete", 1, 1), color: 0xeaece9, roughness: 0.92, normalScale: new THREE.Vector2(1.0, 1.0) }),
        l11PlanterSoilMat: new THREE.MeshStandardMaterial({ color: 0x3b2d22, roughness: 0.95 }),
        l11DeadTreeMat: new THREE.MeshStandardMaterial({ color: 0x4d3c2e, roughness: 0.92 }),
        l11LobbyFloorMat: new THREE.MeshStandardMaterial({ map: createDetailTexture("city_hollow_concrete", 1, 1), color: 0xf0eee8, roughness: 0.72, normalScale: new THREE.Vector2(0.85, 0.85) }),
        l11JpPlasterMat: new THREE.MeshStandardMaterial({ color: 0xe3dccb, roughness: 0.88 }),
        l11JpRoofMat: new THREE.MeshStandardMaterial({ map: createDetailTexture("kawara_tile", 1, 1), color: 0xf0f2f5, roughness: 0.72, normalScale: new THREE.Vector2(1.1, 1.1) }),
        poolWaterNormalTex: createPoolWaterNormalTexture(),
        l37CausticsTex: createPoolCausticsTexture(),
        l37CausticsTexB: createPoolCausticsTexture(),
        l37WaterMat: new THREE.MeshStandardMaterial({
          color: 0x16bba8,
          emissive: 0x063833,
          emissiveIntensity: 0.09,
          roughness: 0.03,
          metalness: 0.26,
          envMapIntensity: 2.6,
          normalScale: new THREE.Vector2(0.32, 0.32),
          transparent: true,
          opacity: 0.50,
          depthWrite: false,
        }),
        l37DeepWaterMat: new THREE.MeshStandardMaterial({
          color: 0x097367,
          emissive: 0x032420,
          emissiveIntensity: 0.08,
          roughness: 0.06,
          metalness: 0.22,
          transparent: true,
          opacity: 0.72,
          depthWrite: false,
        }),
        l37CausticsMat: null,
        l37CausticsMatB: null,
        l37PitVoidMat: new THREE.MeshStandardMaterial({ color: 0x021211, roughness: 0.96 }),
        l37PitWallMat: new THREE.MeshStandardMaterial({ color: 0x0d5c55, roughness: 0.42, metalness: 0.06 }),
        l37SteelMat: new THREE.MeshStandardMaterial({ color: 0xd0d8da, roughness: 0.22, metalness: 0.88 }),
        l37WarmGlowMat: new THREE.MeshBasicMaterial({ color: 0xffbc75 }),
        l37CoolSlitMat: new THREE.MeshBasicMaterial({ color: 0x9fc2ff }),
        l37DaySlitMat: new THREE.MeshBasicMaterial({ color: 0xfffdf2 }),
        l37SkylightMat: new THREE.MeshBasicMaterial({ color: 0xfffef8 }),
        l37SunBeamMat: new THREE.MeshBasicMaterial({
          map: createDetailTexture("sunbeam_grad", 1, 1),
          color: 0xfff6e0,
          transparent: true,
          opacity: 0.065,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
        l37MagentaArchMat: new THREE.MeshStandardMaterial({ color: 0xd938b8, emissive: 0xb01e94, emissiveIntensity: 0.65, roughness: 0.25 }),
        l37SunPatchMat: new THREE.MeshBasicMaterial({
          map: createGlowSpriteTexture("#fff3d4"),
          color: 0xfff7e2,
          transparent: true,
          opacity: 0.16,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
        l178eGravelMat: new THREE.MeshStandardMaterial({
          map: createDetailTexture("shirakawa_gravel", 1, 1),
          color: 0xf8f6f0,
          roughness: 0.96,
          normalScale: new THREE.Vector2(1.15, 1.15),
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        }),
        l178eMossMat: new THREE.MeshStandardMaterial({
          map: createDetailTexture("kyoto_moss", 1, 1),
          color: 0xeef5e8,
          roughness: 0.94,
          normalScale: new THREE.Vector2(1.0, 1.0),
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        }),
        l178eNorenMat: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "秘  湯", "#182c4f", "#f7f3e6") }),
        l178eLightPaperMat: new THREE.MeshBasicMaterial({ color: 0xfff0cc }),
        l178eRockMat: new THREE.MeshStandardMaterial({ map: createDetailTexture("granite_stone", 1, 1), color: 0x9fa39c, roughness: 0.92, normalScale: new THREE.Vector2(1.15, 1.15) }),
        l178eOnsenWaterMat: new THREE.MeshStandardMaterial({
          color: 0x58c7bd,
          emissive: 0x0f3b38,
          emissiveIntensity: 0.22,
          roughness: 0.07,
          metalness: 0.18,
          normalScale: new THREE.Vector2(0.35, 0.35),
          transparent: true,
          opacity: 0.78,
          depthWrite: false,
        }),
        l178eStoneToroMat: new THREE.MeshStandardMaterial({ map: createDetailTexture("granite_stone", 1, 1), color: 0xdcded8, roughness: 0.88, normalScale: new THREE.Vector2(1.1, 1.1) }),
        l178eMapleLeafMat: new THREE.MeshStandardMaterial({ map: createDetailTexture("kyoto_moss", 2, 2), color: 0xd95b38, roughness: 0.8 }),
        l178ePineLeafMat: new THREE.MeshStandardMaterial({ map: createDetailTexture("kyoto_moss", 2, 2), color: 0x528858, roughness: 0.82 }),
        l178eAndonPaperMat: new THREE.MeshBasicMaterial({ color: 0xffe6b3 }),
        l178ePotteryMat: new THREE.MeshStandardMaterial({ color: 0x2c221e, roughness: 0.35, metalness: 0.1 }),
        l178eHearthEmberMat: new THREE.MeshBasicMaterial({ color: 0xff6a24 }),
        l178eFusumaMat: new THREE.MeshStandardMaterial({ color: 0xdccbb0, roughness: 0.9 }),
        l178eJurakuMat: new THREE.MeshStandardMaterial({ color: 0xa89f8e, roughness: 0.94 }),
        l178eVermilionMat: new THREE.MeshStandardMaterial({ color: 0xa62a1f, roughness: 0.42, metalness: 0.12 }),
        l178eLanternWarmMat: new THREE.MeshBasicMaterial({ color: 0xffd25a }),
        l178eShrubMat: new THREE.MeshStandardMaterial({ map: createDetailTexture("kyoto_moss", 2, 2), color: 0x3f7a3e, roughness: 0.86, normalScale: new THREE.Vector2(1.0, 1.0) }),
        l178eBambooMat: new THREE.MeshStandardMaterial({ color: 0x7b9648, roughness: 0.55 }),
        l178eYakisugiMat: new THREE.MeshStandardMaterial({ map: createDetailTexture("wood_grain", 1, 1), color: 0x2b221c, roughness: 0.88, metalness: 0.06 }),
        l178eDomaMat: new THREE.MeshStandardMaterial({ map: createDetailTexture("city_hollow_concrete", 1, 1), color: 0x6b645c, roughness: 0.94, metalness: 0.02 }),
        l178eUndercroftMat: new THREE.MeshStandardMaterial({ color: 0x17120e, roughness: 0.95, metalness: 0.0 }),
        l178eYukimiGlassMat: new THREE.MeshStandardMaterial({
          color: 0xdff0ec,
          roughness: 0.06,
          metalness: 0.14,
          transparent: true,
          opacity: 0.22,
          depthWrite: false,
        }),
        l188CarpetMat: new THREE.MeshStandardMaterial({
          map: makeFallbackTex("level188_carpet", 881, [2, 2]),
          color: 0xffffff,
          roughness: 0.92,
          normalScale: new THREE.Vector2(0.85, 0.85),
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        }),
        l188TurfMat: new THREE.MeshStandardMaterial({
          map: makeFallbackTex("level188_turf", 882, [2, 2]),
          color: 0xffffff,
          roughness: 0.94,
          normalScale: new THREE.Vector2(0.95, 0.95),
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        }),
        l188WindowFrameMat: new THREE.MeshStandardMaterial({ color: 0x222629, roughness: 0.48, metalness: 0.55 }),
        l188ClosedGlassMat: new THREE.MeshStandardMaterial({ map: makeFallbackTex("level188_window", 883, [1, 1]), color: 0xffffff, roughness: 0.24, metalness: 0.14, envMapIntensity: 1.0 }),
        l188LitWarmMat: new THREE.MeshBasicMaterial({ map: makeFallbackTex("level188_window_warm", 884, [1, 1]), color: 0xffffff }),
        l188LitCoolMat: new THREE.MeshBasicMaterial({ map: makeFallbackTex("level188_window_cool", 885, [1, 1]), color: 0xffffff }),
        l188LitSilhouetteMat: new THREE.MeshBasicMaterial({ map: makeFallbackTex("level188_window_silhouette", 886, [1, 1]), color: 0xffffff }),
        l188LitWhiteMat: new THREE.MeshBasicMaterial({ color: 0xf4f7fa }),
        l188SilhouetteMat: new THREE.MeshBasicMaterial({ color: 0x161a1d }),
        l188HotelWallMat: new THREE.MeshStandardMaterial({ map: makeFallbackTex("level188_wall", 887, [1, 1]), color: 0xe6e8ea, roughness: 0.86, normalScale: new THREE.Vector2(0.42, 0.42) }),
        l188BaseboardMat: new THREE.MeshStandardMaterial({ color: 0x2e343a, roughness: 0.65 }),
        l188SeamMat: new THREE.MeshStandardMaterial({ color: 0xb1b5b8, roughness: 0.9 }),
        l188StairSignMat: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "STAIRS  1F - 5F", "#1e2429", "#e6eaee") }),
        l188FloorSigns: [
          new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "1F  COURTYARD", "#1e2429", "#e6eaee") }),
          new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "2F  GALLERY", "#1e2429", "#e6eaee") }),
          new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "3F  ROOMS", "#1e2429", "#e6eaee") }),
          new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "4F  ROOMS", "#1e2429", "#e6eaee") }),
          new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "5F  TOP FLOOR", "#1e2429", "#e6eaee") }),
        ],
        l188GlassRailMat: new THREE.MeshStandardMaterial({
          color: 0xc8d8e0,
          roughness: 0.08,
          metalness: 0.18,
          transparent: true,
          opacity: 0.34,
          depthWrite: false,
        }),
        l188WoodDeckMat: new THREE.MeshStandardMaterial({ map: makeFallbackTex("level188_wood_deck", 888, [2, 2]), color: 0xffffff, roughness: 0.84, normalScale: new THREE.Vector2(0.9, 0.9) }),
        l188BedSheetMat: new THREE.MeshStandardMaterial({ color: 0xe8eaed, roughness: 0.9 }),
        l188DoorWhiteMat: new THREE.MeshStandardMaterial({ color: 0xdfe2e5, roughness: 0.68 }),
        l178eCopperMat: new THREE.MeshStandardMaterial({ color: 0x4e392a, roughness: 0.4, metalness: 0.72 }),
        l178eFutonQuiltMat: new THREE.MeshStandardMaterial({ color: 0x3b4f6e, roughness: 0.92 }),
        l178eFutonSheetMat: new THREE.MeshStandardMaterial({ color: 0xf0ece0, roughness: 0.9 }),
        l178eScrollMat: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "京 都 夢", "#ede4cf", "#4a5948") }),
        l178eFridgeMat: new THREE.MeshStandardMaterial({ color: 0xeae5d8, roughness: 0.28, metalness: 0.2 }),
        l3999MallMarbleMat,
        l3999SoffitWallMat,
        l3999BoothBodyMat: (() => {
          // Satin deep cool charcoal-plum paneled curved facade matching Regal Elmwood Center (File:Level_3999.jpg) — no black crush!
          const bc = document.createElement("canvas");
          bc.width = 512; bc.height = 256;
          const bctx = bc.getContext("2d");
          bctx.fillStyle = "#34242d";
          bctx.fillRect(0, 0, 512, 256);
          for (let x = 0; x < 512; x += 64) {
            bctx.fillStyle = x % 128 === 0 ? "rgba(245,235,245,0.05)" : "rgba(10,6,10,0.08)";
            bctx.fillRect(x + 2, 0, 60, 256);
            bctx.fillStyle = "rgba(12, 8, 12, 0.72)";
            bctx.fillRect(x, 0, 3.5, 256);
            bctx.fillStyle = "rgba(245, 228, 240, 0.12)";
            bctx.fillRect(x + 3.5, 0, 1.5, 256);
          }
          const bt = new THREE.CanvasTexture(bc);
          bt.colorSpace = THREE.SRGBColorSpace;
          bt.wrapS = THREE.RepeatWrapping;
          bt.wrapT = THREE.ClampToEdgeWrapping;
          bt.repeat.set(2, 1);
          return new THREE.MeshStandardMaterial({ map: bt, color: 0xffffff, roughness: 0.64, metalness: 0.06, envMapIntensity: 0.68 });
        })(),
        l3999GlassDoorMat: new THREE.MeshStandardMaterial({
          color: 0x99d6ff,
          roughness: 0.08,
          metalness: 0.2,
          transparent: true,
          opacity: 0.45,
          depthWrite: false,
        }),
        l3999PalmLeafMat: new THREE.MeshPhysicalMaterial({ color: 0x366c41, roughness: 0.30, metalness: 0.04, clearcoat: 0.45, clearcoatRoughness: 0.25, envMapIntensity: 1.45, side: THREE.DoubleSide }),
        l3999SolarGlassMat: new THREE.MeshPhysicalMaterial({
          color: 0x16263c,
          roughness: 0.08,
          metalness: 0.68,
          reflectivity: 1.0,
          clearcoat: 1.0,
          clearcoatRoughness: 0.04,
          envMapIntensity: 2.8,
        }),
        l3999SkylightGlassMat: new THREE.MeshPhysicalMaterial({
          color: 0x3b526d,
          roughness: 0.06,
          metalness: 0.45,
          clearcoat: 1.0,
          clearcoatRoughness: 0.04,
          transparent: true,
          opacity: 0.82,
          envMapIntensity: 3.0,
        }),
        l3999SunsetGlassMat: new THREE.MeshPhysicalMaterial({
          color: 0xe6d8e4,
          roughness: 0.032,
          metalness: 0.34,
          reflectivity: 1.0,
          clearcoat: 1.0,
          clearcoatRoughness: 0.03,
          transparent: true,
          opacity: 0.20,
          envMapIntensity: 2.35,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
        l3999LobbyTileMat: new THREE.MeshPhysicalMaterial({
          map: (() => {
            const mt = new THREE.TextureLoader().load(`./assets/textures/tex_l3999_marble.jpg?v=${APP_VERSION.version}`);
            mt.colorSpace = THREE.SRGBColorSpace;
            mt.wrapS = THREE.RepeatWrapping;
            mt.wrapT = THREE.RepeatWrapping;
            mt.repeat.set(1, 1);
            return mt;
          })(),
          color: 0xeceae8,
          roughness: 0.12,
          metalness: 0.04,
          clearcoat: 1.0,
          clearcoatRoughness: 0.09,
          envMapIntensity: 2.05,
        }),
        l3999TreeLeafMat: new THREE.MeshStandardMaterial({ color: 0x3b6339, emissive: 0x0b160a, emissiveIntensity: 0.16, roughness: 0.86, metalness: 0.02 }),
        l3999TreeBarkMat: new THREE.MeshStandardMaterial({ map: createDetailTexture("tree_bark", 1, 2), color: 0xffffff, roughness: 0.96, metalness: 0.0 }),
        l3999PalmBarkMat: new THREE.MeshStandardMaterial({ map: createDetailTexture("palm_bark", 1, 3), color: 0xffffff, roughness: 0.92, metalness: 0.0 }),
        l3999CubicleFabricMat: new THREE.MeshStandardMaterial({ color: 0x555d70, roughness: 0.92, metalness: 0.03 }),
        l3999CrtBeigeMat: new THREE.MeshStandardMaterial({ color: 0xd6d0c4, roughness: 0.62, metalness: 0.05 }),
        l3999PillowMat: new THREE.MeshStandardMaterial({ color: 0xcbc4cd, roughness: 0.9, metalness: 0.02 }),
        l3999SlideWhiteMat: new THREE.MeshPhysicalMaterial({ color: 0xeae8ee, roughness: 0.14, metalness: 0.04, clearcoat: 0.88, clearcoatRoughness: 0.1, envMapIntensity: 1.4 }),
        l3999NightMirrorGlassMat: new THREE.MeshPhysicalMaterial({ color: 0x0b0814, roughness: 0.04, metalness: 0.28, reflectivity: 1.0, clearcoat: 1.0, clearcoatRoughness: 0.04, transparent: true, opacity: 0.84, envMapIntensity: 2.2, depthWrite: false, side: THREE.DoubleSide }),
        l3999SandAlphaMat: new THREE.MeshStandardMaterial({ map: createDetailTexture("sand_patch_alpha", 1, 1), transparent: true, depthWrite: false, roughness: 0.96, metalness: 0.0 }),
        l3999MegacolonyMat: (() => {
          const mt = createDetailTexture("megacolony_flag", 1, 1);
          mt.anisotropy = 8;
          return new THREE.MeshStandardMaterial({ map: mt, roughness: 0.28, metalness: 0.14, envMapIntensity: 1.8 });
        })(),
        l3999ChessBoardMat: new THREE.MeshStandardMaterial({ map: createDetailTexture("chess_board", 1, 1), roughness: 0.38, metalness: 0.04 }),
        l3999SandMat: new THREE.MeshStandardMaterial({ color: 0xdcc79c, roughness: 0.96, metalness: 0.0 }),
        l3999RosatinRoomLightMat: new THREE.MeshBasicMaterial({ color: 0xff70d9 }),
        l3999RosatinCarpetMat: new THREE.MeshStandardMaterial({
          map: createDetailTexture("rosatin_carpet", 1, 1),
          color: 0xffffff,
          roughness: 0.88,
          metalness: 0.02,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        }),
        l3999MoviePosterMats: [
          new THREE.MeshBasicMaterial({ map: createDetailTexture("movie_poster_0", 1, 1) }),
          new THREE.MeshBasicMaterial({ map: createDetailTexture("movie_poster_1", 1, 1) }),
          new THREE.MeshBasicMaterial({ map: createDetailTexture("movie_poster_2", 1, 1) }),
        ],
        l3999PcScreenMat: new THREE.MeshBasicMaterial({ map: createDetailTexture("pc_desktop_2000s", 1, 1) }),
        l3999MullionMat: new THREE.MeshStandardMaterial({ color: 0x5c5766, emissive: 0x16141c, emissiveIntensity: 0.25, roughness: 0.28, metalness: 0.72, envMapIntensity: 1.55 }),
        l3999VoidStarMat: new THREE.MeshBasicMaterial({
          map: createDetailTexture("void_starfield", 1, 1),
          side: THREE.DoubleSide,
        }),
        l3999ShowerWaterMat: new THREE.MeshBasicMaterial({
          color: 0xb8f0ff,
          transparent: true,
          opacity: 0.34,
          depthWrite: false,
        }),
        l3999CarpetMat: new THREE.MeshStandardMaterial({
          map: createDetailTexture("arcade_carpet", 1, 1),
          color: 0xffffff,
          emissive: 0x0b1230,
          emissiveIntensity: 0.18,
          roughness: 0.9,
          normalScale: new THREE.Vector2(0.9, 0.9),
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        }),
        l3999RosatinMat: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "ROSATIN HOTEL 399F", "#140b29", "#72f5ff") }),
        l3999KitchenSignMat: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "KITCHEN", "#24140a", "#ffdf88") }),
        l3999ClawYellowMat: new THREE.MeshStandardMaterial({ color: 0xf7b722, emissive: 0x402a04, emissiveIntensity: 0.3, roughness: 0.35 }),
        l3999RedSeatMat: new THREE.MeshStandardMaterial({ color: 0xd4cfd4, roughness: 0.76, metalness: 0.04 }),
        l3999SunbeamMat: new THREE.MeshBasicMaterial({
          map: createDetailTexture("sunbeam_grad", 1, 1),
          color: 0xffc870,
          transparent: true,
          opacity: 0.16,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
        l3999NeonCoreWarm: new THREE.MeshBasicMaterial({ color: 0xffe45c }),
        l3999NeonCoreCyan: new THREE.MeshBasicMaterial({ color: 0x3ef0ff }),
        l3999NeonCoreMagenta: new THREE.MeshBasicMaterial({ color: 0xf7a0ff }),
        l3999NeonCoreRed: new THREE.MeshBasicMaterial({ color: 0xff6b86 }),
        l3999GlowPurple: new THREE.MeshBasicMaterial({ color: 0xd94fff, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
        l3999GlowCyan: new THREE.MeshBasicMaterial({ color: 0x1fdcff, transparent: true, opacity: 0.14, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
        l3999GlowWarm: new THREE.MeshBasicMaterial({ color: 0xffca3a, transparent: true, opacity: 0.24, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
        l3999GlowRed: new THREE.MeshBasicMaterial({ color: 0xff3b5c, transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
        l3999PinkLightMat: new THREE.MeshBasicMaterial({ map: createDetailTexture("rosatin_panel_pink", 1, 1) }),
        l3999CyanLightMat: new THREE.MeshBasicMaterial({ map: createDetailTexture("rosatin_panel_cyan", 1, 1) }),
        l3999MagentaCoveMat: new THREE.MeshBasicMaterial({ color: 0xe6d6e8 }),
        l3999FoodcourtTileMat: new THREE.MeshStandardMaterial({
          map: createDetailTexture("foodcourt_color_tile", 1, 1),
          color: 0xffffff,
          roughness: 0.22,
          metalness: 0.1,
          envMapIntensity: 1.45,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        }),
        l3999WalkwayBeltMat: (() => {
          const beltTex = createDetailTexture("walkway_belt", 1, 5);
          beltTex.anisotropy = 8;
          return new THREE.MeshStandardMaterial({
            map: beltTex,
            color: 0xffffff,
            roughness: 0.44,
            metalness: 0.36,
            emissive: 0x1e242e,
            emissiveIntensity: 0.24,
            envMapIntensity: 1.4,
          });
        })(),
        l3999AsphaltMat: l3999AsphaltMatPbr,
        l3999ContactAoMat: new THREE.MeshBasicMaterial({
          map: createDetailTexture("contact_ao_soft", 1, 1),
          transparent: true,
          opacity: 0.94,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        }),
        l3999LampPoolMat: new THREE.MeshBasicMaterial({
          map: createDetailTexture("lamp_ground_pool", 1, 1),
          color: 0xffd08e,
          transparent: true,
          opacity: 0.60,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        }),
        l3999TreeLeafCardMat: l3999TreeLeafCardMatPbr,
        l3999TreeGrateMat: new THREE.MeshStandardMaterial({
          map: createDetailTexture("tree_grate_metal", 1, 1),
          color: 0xc2c4cc,
          roughness: 0.42,
          metalness: 0.68,
        }),
        l3999TreePitDarkMat: new THREE.MeshStandardMaterial({
          color: 0x1a1715,
          roughness: 0.98,
          metalness: 0.0,
        }),
        l3999TreeCurbMat: new THREE.MeshStandardMaterial({
          color: 0x76717a,
          roughness: 0.86,
          metalness: 0.04,
        }),
        l3999HorizonBldgMat: l3999HorizonBldgMatPbr,
        l3999HorizonBldgAltMat: l3999HorizonBldgAltMatPbr,
        l3999CanopySignMat,
        l3999CarPlateMat,
        l3999CarTaillightLensMat: new THREE.MeshBasicMaterial({ map: createDetailTexture("car_taillight_lens", 1, 1) }),
        l3999CarGlassMat: l3999CarGlassMatPbr,
        l3999CarAlloyMat: new THREE.MeshStandardMaterial({ map: createDetailTexture("car_wheel_spoke", 1, 1), color: 0xffffff, roughness: 0.24, metalness: 0.78 }),
        l3999CarHeadlightMat: new THREE.MeshBasicMaterial({ color: 0xfff0cc }),
        l3999CarTaillightMat: new THREE.MeshBasicMaterial({ color: 0xc83a48 }),
        l3999CarTrimMat: new THREE.MeshStandardMaterial({ color: 0x1e2026, roughness: 0.55, metalness: 0.25 }),
        l3999CarChromeMat: new THREE.MeshStandardMaterial({ color: 0xd6dbe2, roughness: 0.14, metalness: 0.92, envMapIntensity: 2.2 }),
        l3999LampPoleMat: new THREE.MeshStandardMaterial({ color: 0x908c9a, emissive: 0x1a1822, emissiveIntensity: 0.22, roughness: 0.28, metalness: 0.76, envMapIntensity: 1.9 }),
        l3999DownlightLensMat: new THREE.MeshBasicMaterial({ color: 0xfff0dc }),
        l3999BaffleDarkMat: new THREE.MeshStandardMaterial({ color: 0x222028, roughness: 0.88, metalness: 0.18 }),
        l3999MallFacadeMat: new THREE.MeshStandardMaterial({
          map: createDetailTexture("mall_tower_facade", 2, 4),
          color: 0xffffff,
          roughness: 0.55,
          metalness: 0.18,
          side: THREE.DoubleSide,
        }),
        l3999RoofMat: new THREE.MeshStandardMaterial({
          map: createDetailTexture("roof_membrane", 4, 4),
          color: 0xe6e8ec,
          roughness: 0.86,
          metalness: 0.02,
        }),
        l3999RoomDoorMat: new THREE.MeshStandardMaterial({
          color: 0xc8d4e4,
          roughness: 0.42,
          metalness: 0.12,
        }),
        l3999RoomSign01Mat: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "ROOM 01", "#1d1030", "#7cf4ff") }),
        l3999RoomSign02Mat: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "ROOM 02", "#2c0e28", "#ff82df") }),
        l3999ExitSignMat: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "EXIT", "#5c0918", "#ffedf2") }),
        l3999PastelArtMat: new THREE.MeshBasicMaterial({ map: createDetailTexture("pastel_art_frame", 1, 1) }),
        l3999NatWallMat: new THREE.MeshStandardMaterial({
          map: createDetailTexture("natatorium_wall_tile", 4, 2),
          color: 0xffffff,
          roughness: 0.24,
          metalness: 0.08,
        }),
        l3999CloudSoftMat: new THREE.MeshStandardMaterial({
          color: 0xffeaf4,
          emissive: 0xf0a6cf,
          emissiveIntensity: 0.42,
          roughness: 0.96,
          metalness: 0.0,
          transparent: true,
          opacity: 0.88,
        }),
        l3999PinkCloudMat: new THREE.MeshBasicMaterial({
          map: createDetailTexture("pink_cloud_sea", 1, 1),
          side: THREE.DoubleSide,
        }),
        l3999CloudGroundMat: new THREE.MeshStandardMaterial({
          color: 0xffcce6,
          emissive: 0xe695c2,
          emissiveIntensity: 0.48,
          roughness: 0.94,
          metalness: 0.0,
        }),
        l3999MallMapMat: (() => {
          const mt = createDetailTexture("mall_map_sign", 1, 1);
          mt.anisotropy = 8;
          return new THREE.MeshBasicMaterial({
            map: mt,
            color: 0xffffff,
          });
        })(),
        l3999CandySignMat: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "CANDY", "#1f1826", "#f5d6e8") }),
        l3999NachosSignMat: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "NACHOS", "#221a14", "#f5e2bd") }),
        l3999TheatreSignMat: new THREE.MeshBasicMaterial({ map: createSignTexture("TEXT", "THEATRE ENTRANCE", "#200c2c", "#ff5f7e") }),
        l3999VendingMat: new THREE.MeshBasicMaterial({ map: createDetailTexture("vending_front_aw", 1, 1) }),
        l3999BenchWoodMat: new THREE.MeshStandardMaterial({ color: 0x8b623d, roughness: 0.65, metalness: 0.04 }),
        rustMat: new THREE.MeshStandardMaterial({ color: 0x6b3e2a, roughness: 0.9, metalness: 0.28 }),
        l3999AttendantBodyMat: new THREE.MeshStandardMaterial({ color: 0xf4f2f7, roughness: 0.22, metalness: 0.08 }),
        l3999AttendantUniformMat: new THREE.MeshStandardMaterial({ color: 0x24345c, roughness: 0.55, metalness: 0.12 }),
        l3999RosatinClearGlassMat: new THREE.MeshStandardMaterial({
          color: 0xdaf2ff,
          roughness: 0.06,
          metalness: 0.12,
          transparent: true,
          opacity: 0.18,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
        l3999RosatinWallMat: new THREE.MeshStandardMaterial({
          color: 0xe6e2ec,
          roughness: 0.68,
          metalness: 0.04,
          envMapIntensity: 0.72,
        }),
        l3999CarMats: [
          new THREE.MeshPhysicalMaterial({ color: 0x9aa4b2, emissive: 0x0d0f14, emissiveIntensity: 0.06, roughness: 0.16, metalness: 0.64, clearcoat: 1.0, clearcoatRoughness: 0.04, envMapIntensity: 2.65 }),
          new THREE.MeshPhysicalMaterial({ color: 0x2b3950, emissive: 0x080c14, emissiveIntensity: 0.08, roughness: 0.16, metalness: 0.64, clearcoat: 1.0, clearcoatRoughness: 0.04, envMapIntensity: 2.65 }),
          new THREE.MeshPhysicalMaterial({ color: 0x7b2c36, emissive: 0x14080a, emissiveIntensity: 0.08, roughness: 0.16, metalness: 0.58, clearcoat: 1.0, clearcoatRoughness: 0.04, envMapIntensity: 2.65 }),
          new THREE.MeshPhysicalMaterial({ color: 0xc8c7c4, emissive: 0x101012, emissiveIntensity: 0.05, roughness: 0.15, metalness: 0.44, clearcoat: 1.0, clearcoatRoughness: 0.04, envMapIntensity: 2.65 }),
        ],
        arcadeScreenMats: [
          new THREE.MeshBasicMaterial({ map: createDetailTexture("arcade_screen_0", 1, 1) }),
          new THREE.MeshBasicMaterial({ map: createDetailTexture("arcade_screen_1", 1, 1) }),
          new THREE.MeshBasicMaterial({ map: createDetailTexture("arcade_screen_2", 1, 1) }),
        ],
        paradisPoolMat: new THREE.MeshStandardMaterial({
          color: 0x181338,
          emissive: 0x260c4a,
          emissiveIntensity: 0.38,
          roughness: 0.025,
          metalness: 0.45,
          envMapIntensity: 2.8,
          normalScale: new THREE.Vector2(0.16, 0.16),
          transparent: true,
          opacity: 0.78,
          depthWrite: false,
        }),
        neonColors: [
          new THREE.MeshBasicMaterial({ color: 0x64e8f7 }),
          new THREE.MeshBasicMaterial({ color: 0xd13bf7 }),
          new THREE.MeshBasicMaterial({ color: 0xff4fa3 }),
          new THREE.MeshBasicMaterial({ color: 0xffd166 }),
        ],
        arcadeCabinetMat: new THREE.MeshStandardMaterial({ color: 0x332b4d, roughness: 0.42, metalness: 0.28 }),
        loungeMat: new THREE.MeshPhysicalMaterial({
          map: createDetailTexture("velvet_fabric", 3, 3),
          color: 0xffffff,
          emissive: 0x16101e,
          emissiveIntensity: 0.04,
          roughness: 0.84,
          metalness: 0.01,
          sheen: 0.52,
          sheenColor: new THREE.Color(0xc4b4d2),
          sheenRoughness: 0.62,
          envMapIntensity: 0.9,
        }),
        zoneStencilMatCache: new Map(),
        fakeExitSignMatCache: new Map(),
        greenExitMat: new THREE.MeshBasicMaterial({ color: 0x22d665 }),
        fanBodyMat: new THREE.MeshStandardMaterial({ color: 0x32363d, roughness: 0.4, metalness: 0.8 }),
        valveRedMat: new THREE.MeshStandardMaterial({ color: 0xb82924, roughness: 0.42, metalness: 0.4 }),
        extinguisherRedMat: new THREE.MeshStandardMaterial({ color: 0xc4221d, roughness: 0.35, metalness: 0.55 }),
        tireMat: new THREE.MeshStandardMaterial({ color: 0x16171a, roughness: 0.92 }),
        rimMat: new THREE.MeshStandardMaterial({ color: 0xb4bac2, roughness: 0.28, metalness: 0.9 }),
        windshieldMat: new THREE.MeshStandardMaterial({ color: 0x141d26, roughness: 0.12, metalness: 0.85, envMapIntensity: 1.3 }),
        headlightMat: new THREE.MeshBasicMaterial({ color: 0xdbe3eb }),
        taillightMat: new THREE.MeshBasicMaterial({ color: 0x801515 }),
        carColors: [
          new THREE.MeshStandardMaterial({ color: 0x7a2626, roughness: 0.32, metalness: 0.55, envMapIntensity: 1.1 }),
          new THREE.MeshStandardMaterial({ color: 0x243e63, roughness: 0.32, metalness: 0.55, envMapIntensity: 1.1 }),
          new THREE.MeshStandardMaterial({ color: 0xd1d4d9, roughness: 0.36, metalness: 0.45, envMapIntensity: 1.0 }),
          new THREE.MeshStandardMaterial({ color: 0x202226, roughness: 0.32, metalness: 0.55, envMapIntensity: 1.1 }),
        ],
        glowTextures: {
          warm: createGlowSpriteTexture("#fff0ad"),
          orange: glowOrange,
          cool: glowCool,
          cold: glowCold,
          amber: createGlowSpriteTexture("#ffbe55"),
        },
        tintMatCache: new Map(),
        haloMatCache: new Map(),
      };
      this.shared.l37WaterMat.normalMap = this.shared.poolWaterNormalTex;
      this.shared.l37CausticsTex.repeat.set(4.5, 4.5);
      this.shared.l37CausticsTexB.repeat.set(6.2, 6.2);
      this.shared.l37CausticsMat = new THREE.MeshBasicMaterial({
        map: this.shared.l37CausticsTex,
        color: 0xd2fff2,
        transparent: true,
        opacity: 0.19,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      this.shared.l37CausticsMatB = new THREE.MeshBasicMaterial({
        map: this.shared.l37CausticsTexB,
        color: 0x7be6cf,
        transparent: true,
        opacity: 0.13,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      this.shared.l178eOnsenWaterMat.normalMap = this.shared.poolWaterNormalTex;
      this.shared.paradisPoolMat.normalMap = this.shared.poolWaterNormalTex;

      const detailPbrBindings = [
        [this.shared.woodMat, "wood_grain", [1, 1]],
        [this.shared.deskWoodMat, "wood_grain", [1, 1]],
        [this.shared.rainWindowMat, "rain_window", [2, 1]],
        [this.shared.cubicleMat, "cubicle_fabric", [1, 1]],
        [this.shared.l4BlindsMat, "office_blinds", [3, 1]],
        [this.shared.l11BrickTowerMat, "city_brick_tower", [1, 1]],
        [this.shared.l11StripeTowerMat, "city_stripe_tower", [1, 1]],
        [this.shared.l11HollowConcreteMat, "city_hollow_concrete", [1, 1]],
        [this.shared.l11LobbyFloorMat, "city_hollow_concrete", [1, 1]],
        [this.shared.l11JpRoofMat, "kawara_tile", [1, 1]],
        [this.shared.l178eGravelMat, "shirakawa_gravel", [1, 1]],
        [this.shared.l178eMossMat, "kyoto_moss", [1, 1]],
        [this.shared.l178eRockMat, "granite_stone", [1, 1]],
        [this.shared.l178eStoneToroMat, "granite_stone", [1, 1]],
        [this.shared.l178eMapleLeafMat, "kyoto_moss", [2, 2]],
        [this.shared.l178ePineLeafMat, "kyoto_moss", [2, 2]],
        [this.shared.l178eShrubMat, "kyoto_moss", [2, 2]],
        [this.shared.l178eYakisugiMat, "wood_grain", [1, 1]],
        [this.shared.l178eDomaMat, "city_hollow_concrete", [1, 1]],
        [this.shared.l3999CarpetMat, "arcade_carpet", [1, 1]],
      ];
      loadSharedPbr(
        this.shared.tileL37Mat,
        "./assets/textures/tex_l37_white_tile.jpg",
        "./assets/textures/tex_l37_white_tile_nrm.jpg",
        "./assets/textures/tex_l37_white_tile_rgh.jpg",
        { repeat: [1, 1], slotName: "l37_white_tile" }
      );
      loadSharedPbr(
        this.shared.l188CarpetMat,
        "./assets/textures/tex_l188_carpet.jpg",
        "./assets/textures/tex_l188_carpet_nrm.jpg",
        "./assets/textures/tex_l188_carpet_rgh.jpg",
        { repeat: [1, 1], slotName: "l188_carpet" }
      );
      loadSharedPbr(
        this.shared.l188TurfMat,
        "./assets/textures/tex_l188_turf.jpg",
        "./assets/textures/tex_l188_turf_nrm.jpg",
        "./assets/textures/tex_l188_turf_rgh.jpg",
        { repeat: [1, 1], slotName: "l188_turf" }
      );
      loadSharedPbr(
        this.shared.l188WoodDeckMat,
        "./assets/textures/tex_l188_wood_deck.jpg",
        "./assets/textures/tex_l188_wood_deck_nrm.jpg",
        "./assets/textures/tex_l188_wood_deck_rgh.jpg",
        { repeat: [1, 1], slotName: "l188_wood_deck" }
      );
      loadSharedPbr(
        this.shared.l188HotelWallMat,
        "./assets/textures/tex_l188_wall.jpg",
        "./assets/textures/tex_l188_wall_nrm.jpg",
        "./assets/textures/tex_l188_wall_rgh.jpg",
        { repeat: [1, 1], slotName: "l188_hotel_wall" }
      );
      for (const [winMat, winFile, winSlot] of [
        [this.shared.l188ClosedGlassMat, "./assets/textures/tex_l188_win_closed.jpg", "l188_win_closed"],
        [this.shared.l188LitWarmMat, "./assets/textures/tex_l188_win_lit_warm.jpg", "l188_win_lit_warm"],
        [this.shared.l188LitCoolMat, "./assets/textures/tex_l188_win_lit_cool.jpg", "l188_win_lit_cool"],
        [this.shared.l188LitSilhouetteMat, "./assets/textures/tex_l188_win_silhouette.jpg", "l188_win_silhouette"],
      ]) {
        this._tryLoadCandidates(
          [winFile],
          winSlot,
          winMat,
          winMat.map,
          { total: 1, wikiLoaded: 0, proceduralFallback: 1 },
          { isSinglePanel: true, anisotropy: maxAniso }
        );
      }
      for (const [dMat, texKind, rep] of detailPbrBindings) {
        loadSharedPbr(
          dMat,
          `./assets/textures/tex_det_${texKind}.jpg`,
          `./assets/textures/tex_det_${texKind}_nrm.jpg`,
          `./assets/textures/tex_det_${texKind}_rgh.jpg`,
          { repeat: rep, slotName: `det_${texKind}` }
        );
      }
      this.shared.arcadeScreenMats.forEach((scrMat, scrIdx) => {
        this._tryLoadCandidates(
          [`./assets/textures/tex_det_arcade_screen_${scrIdx}.jpg`],
          `det_arcade_screen_${scrIdx}`,
          scrMat,
          scrMat.map,
          { total: 1, wikiLoaded: 0, proceduralFallback: 1 },
          { isSinglePanel: true, anisotropy: maxAniso }
        );
      });
    }

    const entry = {
      ...materials,
      ceilingEmissiveMat,
      glitchMat,
      puddleMat: this.shared.hydrolitisPuddleMat,
      pipeMat: levelId === "the_hub" ? this.shared.hubPipeMat : pipeMat,
      stairsMat,
      shared: this.shared,
      status,
    };
    this.cache.set(levelId, entry);
    return entry;
  }

  _loadAuxMap(url, { isSinglePanel, anisotropy, repeat, onLoaded }) {
    this.loader.load(
      url,
      (tex) => {
        tex.wrapS = isSinglePanel ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
        tex.wrapT = isSinglePanel ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
        tex.anisotropy = anisotropy || 4;
        tex.colorSpace = THREE.NoColorSpace;
        if (repeat) tex.repeat.set(repeat[0], repeat[1]);
        onLoaded(tex);
      },
      undefined,
      () => {
        // Silent fallback when offline
      }
    );
  }

  _tryLoadCandidates(candidates, slot, mat, fallbackTex, status, opts = {}) {
    if (!candidates || candidates.length === 0) return;

    const tryNext = (idx) => {
      if (idx >= candidates.length) return;
      const rawUrl = candidates[idx];
      const isHttp = typeof window !== "undefined" && /^https?:$/i.test(window.location?.protocol || "");
      const url = isHttp && !rawUrl.includes("?") ? `${rawUrl}?v=${encodeURIComponent(APP_VERSION.version)}` : rawUrl;
      this.loader.load(
        url,
        (tex) => {
          tex.wrapS = opts.isSinglePanel ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
          tex.wrapT = opts.isSinglePanel ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
          tex.anisotropy = opts.anisotropy || 4;
          tex.colorSpace = THREE.SRGBColorSpace;
          if (opts.repeat) {
            tex.repeat.set(opts.repeat[0], opts.repeat[1]);
          } else if (slot === "floor") {
            tex.repeat.set(8, 8);
          }
          mat.map = tex;
          mat.needsUpdate = true;
          if (typeof opts.onUpgrade === "function") {
            opts.onUpgrade(tex);
          }
          if (fallbackTex && typeof fallbackTex.dispose === "function") {
            fallbackTex.dispose();
          }
          status.wikiLoaded += 1;
          status.proceduralFallback = Math.max(0, status.total - status.wikiLoaded);
          if (typeof this.onStatusChange === "function") {
            this.onStatusChange(status);
          }
        },
        undefined,
        () => {
          tryNext(idx + 1);
        }
      );
    };

    tryNext(0);
  }
}

// ---------------------------------------------------------------------------
// Three.js Scene, PBR Reflections & Shadow-Enabled Renderer Setup
// ---------------------------------------------------------------------------
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false;
ui.viewport.appendChild(renderer.domElement);

const scene = new THREE.Scene();

const LEVEL_PMREM_PALETTES = {
  level_0: { bg: 0x685f33, top: 0xf7ffe8, side: 0xbca856 },
  manila_room: { bg: 0x2b1b0e, top: 0xd97d36, side: 0x7d5836 },
  level_1: { bg: 0x292e32, top: 0xe6f0fa, side: 0x596066 },
  the_hub: { bg: 0x1b1206, top: 0xffb43b, side: 0x6e471a },
  level_2: { bg: 0x0c100d, top: 0xb0c2b5, side: 0x252d27 },
  level_3: { bg: 0x3b2a1c, top: 0xffdcb8, side: 0x7a573d },
  level_4: { bg: 0x626b6e, top: 0xd8e0de, side: 0x8a9396 },
  level_11: { bg: 0xa7b0b8, top: 0xedf2f5, side: 0x879098 },
  level_37: { bg: 0x4b7068, top: 0xf9f3e3, side: 0x8fb8ad },
  level_178_eta: { bg: 0xb8c9cf, top: 0xfff0d4, side: 0x8f7458 },
  level_3999: { bg: 0x2f2d38, top: 0xf4dec9, side: 0x9aa4b8 },
};

const levelEnvTargets = new Map();

function getLevelEnvironmentTexture(levelId) {
  if (levelEnvTargets.has(levelId)) {
    return levelEnvTargets.get(levelId).texture;
  }
  const pal = LEVEL_PMREM_PALETTES[levelId] || LEVEL_PMREM_PALETTES.level_0;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(pal.bg);
  const disposables = [];

  if (levelId === "level_1") {
    // Three linear cool-white fluorescent strip panels so damp concrete & puddles reflect streaks (File:Level_1.jpg)
    const stripGeo = new THREE.PlaneGeometry(16, 1.15);
    const stripMat = new THREE.MeshBasicMaterial({ color: 0xf4faff, side: THREE.DoubleSide });
    disposables.push(stripGeo, stripMat);
    for (const sz of [-4.2, 0, 4.2]) {
      const strip = new THREE.Mesh(stripGeo, stripMat);
      strip.position.set(0, 5.8, sz);
      strip.rotation.x = Math.PI / 2;
      envScene.add(strip);
    }
    const wallGeo = new THREE.PlaneGeometry(18, 8);
    const wallMat = new THREE.MeshBasicMaterial({ color: 0x464b50, side: THREE.DoubleSide });
    disposables.push(wallGeo, wallMat);
    for (const wz of [-8, 8]) {
      const wMesh = new THREE.Mesh(wallGeo, wallMat);
      wMesh.position.set(0, 0, wz);
      envScene.add(wMesh);
    }
  } else if (levelId === "level_3999") {
    // Sunset orange-gold horizon panel reflecting on glossy lobby floor + purple/cyan/magenta neon ceiling strips
    envScene.background = new THREE.Color(0x1b122e);
    const sunGeo = new THREE.PlaneGeometry(20, 7);
    const sunMat = new THREE.MeshBasicMaterial({ color: 0xffaa52, side: THREE.DoubleSide });
    const sunPanel = new THREE.Mesh(sunGeo, sunMat);
    sunPanel.position.set(0, 1.2, -8);
    envScene.add(sunPanel);
    disposables.push(sunGeo, sunMat);
    const stripGeo = new THREE.PlaneGeometry(16, 1.4);
    for (const [sz, col] of [
      [-3.5, 0xb53dff],
      [0.0, 0x5ef0ff],
      [3.5, 0xff55b8],
    ]) {
      const stripMat = new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide });
      const strip = new THREE.Mesh(stripGeo, stripMat);
      strip.position.set(0, 6.0, sz);
      strip.rotation.x = Math.PI / 2;
      envScene.add(strip);
      disposables.push(stripMat);
    }
    disposables.push(stripGeo);
  } else if (levelId === "level_37") {
    // Canonical Poolrooms bounce: warm cream skylight overhead + deep muted sage-jade shadow walls & emerald water bounce
    envScene.background = new THREE.Color(0x415952);
    const floorGeo = new THREE.PlaneGeometry(24, 24);
    const floorMat = new THREE.MeshBasicMaterial({ color: 0x298c7a, side: THREE.DoubleSide });
    const floorBounce = new THREE.Mesh(floorGeo, floorMat);
    floorBounce.position.set(0, -6.0, 0);
    floorBounce.rotation.x = -Math.PI / 2;
    envScene.add(floorBounce);
    const slitGeo = new THREE.PlaneGeometry(14, 2.8);
    const slitMat = new THREE.MeshBasicMaterial({ color: 0xfff5dc, side: THREE.DoubleSide });
    for (const sz of [-3.4, 3.4]) {
      const slit = new THREE.Mesh(slitGeo, slitMat);
      slit.position.set(0, 6.0, sz);
      slit.rotation.x = Math.PI / 2;
      envScene.add(slit);
    }
    disposables.push(floorGeo, floorMat, slitGeo, slitMat);
  } else {
    const topGeo = new THREE.PlaneGeometry(18, 18);
    const topMat = new THREE.MeshBasicMaterial({ color: pal.top, side: THREE.DoubleSide });
    const topPanel = new THREE.Mesh(topGeo, topMat);
    topPanel.position.set(0, 6, 0);
    topPanel.rotation.x = Math.PI / 2;
    const sideGeo = new THREE.PlaneGeometry(18, 8);
    const sideMat = new THREE.MeshBasicMaterial({ color: pal.side, side: THREE.DoubleSide });
    const sidePanel = new THREE.Mesh(sideGeo, sideMat);
    sidePanel.position.set(0, 0, -8);
    envScene.add(topPanel, sidePanel);
    disposables.push(topGeo, topMat, sideGeo, sideMat);
  }

  const envRT = pmrem.fromScene(envScene, 0.04);
  levelEnvTargets.set(levelId, envRT);
  for (const d of disposables) d.dispose();
  pmrem.dispose();
  return envRT.texture;
}

scene.environment = getLevelEnvironmentTexture("level_0");
scene.environmentIntensity = 0.55;

const camera = new THREE.PerspectiveCamera(
  74,
  window.innerWidth / window.innerHeight,
  0.08,
  95
);
scene.add(camera);

const skyDomeMat = new THREE.MeshBasicMaterial({
  map: getSkyDomeTexture("level_11"),
  side: THREE.BackSide,
  fog: false,
  depthWrite: false,
});
const skyDomeMesh = new THREE.Mesh(new THREE.SphereGeometry(118, 32, 20), skyDomeMat);
skyDomeMesh.visible = false;
skyDomeMesh.frustumCulled = false;
scene.add(skyDomeMesh);

const ambientLight = new THREE.AmbientLight(0xfff0b5, 0.42);
scene.add(ambientLight);

const hemiLight = new THREE.HemisphereLight(0xfff2cc, 0x3b321b, 0.28);
scene.add(hemiLight);

// Low sunset directional backlight (active only in Level 3999)
const sunsetDirLight = new THREE.DirectionalLight(0xff9b42, 0);
sunsetDirLight.castShadow = false;
sunsetDirLight.shadow.mapSize.set(2048, 2048);
sunsetDirLight.shadow.bias = -0.0003;
sunsetDirLight.shadow.camera.left = -26;
sunsetDirLight.shadow.camera.right = 26;
sunsetDirLight.shadow.camera.top = 26;
sunsetDirLight.shadow.camera.bottom = -26;
sunsetDirLight.shadow.camera.near = 1;
sunsetDirLight.shadow.camera.far = 65;
sunsetDirLight.position.set(14, 7.2, -22);
sunsetDirLight.target.position.set(12, 0, 10);
scene.add(sunsetDirLight, sunsetDirLight.target);

// Shadow-casting player flashlight attached to camera (shadows only computed when ON)
const flashlight = new THREE.SpotLight(0xfff4d6, 4.0, 28, Math.PI * 0.24, 0.48, 1.35);
flashlight.position.set(0.14, -0.1, 0);
flashlight.castShadow = false;
flashlight.shadow.mapSize.set(512, 512);
flashlight.shadow.camera.near = 0.2;
flashlight.shadow.camera.far = 26;
flashlight.shadow.bias = -0.0008;
const flashlightTarget = new THREE.Object3D();
flashlightTarget.position.set(0, -0.12, -8);
camera.add(flashlight);
camera.add(flashlightTarget);
flashlight.target = flashlightTarget;
flashlight.visible = false;

// Fixed 6-PointLight pooled rig (allocated once to prevent shader recompiles)
const pointLightPool = Array.from({ length: POINT_LIGHT_POOL_SIZE }, () => {
  const pt = new THREE.PointLight(0xffffff, 0, 18, 1.5);
  scene.add(pt);
  return pt;
});

// Distant Smiler eyes & grin (active ONLY when entitiesEnabled === true)
const smilerGlowTex = createGlowSpriteTexture("#ffffff");
const smilerGroup = new THREE.Group();
const smilerEyeMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
const smilerLeftEye = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 8), smilerEyeMat);
const smilerRightEye = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 8), smilerEyeMat);
smilerLeftEye.position.set(-0.14, 0.12, 0);
smilerRightEye.position.set(0.14, 0.12, 0);
smilerGroup.add(smilerLeftEye, smilerRightEye);
for (let i = -3; i <= 3; i += 1) {
  const tooth = new THREE.Mesh(new THREE.SphereGeometry(0.032, 6, 6), smilerEyeMat);
  tooth.position.set(i * 0.065, -0.06 + Math.abs(i) * 0.014, 0);
  smilerGroup.add(tooth);
}
const smilerHalo = new THREE.Sprite(
  new THREE.SpriteMaterial({
    map: smilerGlowTex,
    color: 0xddeeff,
    transparent: true,
    opacity: 0.24,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  })
);
smilerHalo.position.set(0, 0.03, -0.04);
smilerHalo.scale.set(1.4, 1.1, 1);
smilerGroup.add(smilerHalo);
smilerGroup.visible = false;
scene.add(smilerGroup);

// Level 2 distant corridor Smiler stalker (active ONLY when entitiesEnabled === true)
const l2SmilerGroup = new THREE.Group();
const l2LeftEye = new THREE.Mesh(new THREE.SphereGeometry(0.042, 8, 8), smilerEyeMat);
const l2RightEye = new THREE.Mesh(new THREE.SphereGeometry(0.042, 8, 8), smilerEyeMat);
l2LeftEye.position.set(-0.11, 0.09, 0);
l2RightEye.position.set(0.11, 0.09, 0);
l2SmilerGroup.add(l2LeftEye, l2RightEye);
for (let i = -2; i <= 2; i += 1) {
  const tooth = new THREE.Mesh(new THREE.SphereGeometry(0.024, 6, 6), smilerEyeMat);
  tooth.position.set(i * 0.055, -0.05 + Math.abs(i) * 0.012, 0);
  l2SmilerGroup.add(tooth);
}
const l2Halo = new THREE.Sprite(
  new THREE.SpriteMaterial({
    map: smilerGlowTex,
    color: 0xcce4d4,
    transparent: true,
    opacity: 0.16,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  })
);
l2Halo.position.set(0, 0.02, -0.04);
l2Halo.scale.set(1.0, 0.85, 1);
l2SmilerGroup.add(l2Halo);
l2SmilerGroup.visible = false;
scene.add(l2SmilerGroup);

// ---------------------------------------------------------------------------
// Game State
// ---------------------------------------------------------------------------
const audio = new BackroomsAudio();
const chunkMeshes = new Map();
let keyPickupMeshes = [];
let keyGlintSprites = [];
let ventFanRotors = [];
let steamPlumes = [];
let sparkMeshes = [];
let l11TrafficLights = [];
let l3999RosatinWindowMeshes = [];
let l3999RosatinNorthPortalMesh = null;
let l3999CloudDioramaGroup = null;
let l3999KeyFobMeshes = [];
let l3999RoomDoorMeshes = [];
let l3999ElevatorDoorMeshes = [];
let l3999ElevatorDoorAnim = 0;
let l3999NatatoriumGroup = null;
let l3999NatatoriumData = null;
let l3999NatatoriumSteamSprites = [];
let l3999NatatoriumShowerStream = null;
let l3999NatatoriumWaterMat = null;
let l3999NatPortalDoorMesh = null;
let l3999RosatinUpperGroup = null;
let l3999CloudSeaSubGroup = null;
let l3999MallUpperGroup = null;
const L3999_NAT_ANCHOR_X = 12.0;
const L3999_NAT_ANCHOR_Z = 72.0;
const L3999_ROSATIN_SKY_Y = 22.0;
const L3999_CLOUD_SEA_Y = 15.5;
function toNatLocal(wx, wz) {
  return [L3999_NAT_ANCHOR_X - wx, L3999_NAT_ANCHOR_Z - wz];
}
function toNatWorld(lx, lz) {
  return [L3999_NAT_ANCHOR_X - lx, L3999_NAT_ANCHOR_Z - lz];
}
function getL3999MallUpperY(floor) {
  return floor <= 1 ? 0 : 10.5 + (Math.min(49, floor) - 2) * 0.9;
}
function isInRosatinFootprint(x, z) {
  return x >= 4.8 && x <= 19.2 && z >= 28.8 && z <= 43.2;
}
let l3999WheelGeo = null;
let l3999RimGeo = null;
let l3999BrakeDiscGeo = null;
let l3999SedanBodyGeo = null;
let l3999SedanGlassGeo = null;
let l3999SedanPillarsGeo = null;
function getL3999SedanPillarsGeo() {
  if (!l3999SedanPillarsGeo) {
    // Exact endpoint-to-endpoint 3D A/C pillars baked directly in car local space (ZERO Euler rotation bugs!)
    const segs = [
      [[ 0.81, 0.85,  0.90], [ 0.695, 1.305,  0.42], 0.036],
      [[-0.81, 0.85,  0.90], [-0.695, 1.305,  0.42], 0.036],
      [[ 0.82, 0.86, -1.20], [ 0.705, 1.265, -0.80], 0.048],
      [[-0.82, 0.86, -1.20], [-0.705, 1.265, -0.80], 0.048],
    ];
    const parts = segs.map(([a, b, r]) =>
      new THREE.TubeGeometry(
        new THREE.LineCurve3(new THREE.Vector3(...a), new THREE.Vector3(...b)),
        2,
        r,
        6,
        false
      )
    );
    let tv = 0, ti = 0;
    for (const p of parts) { tv += p.attributes.position.count; ti += p.index.count; }
    const pos = new Float32Array(tv * 3);
    const nrm = new Float32Array(tv * 3);
    const idx = new Uint16Array(ti);
    let vo = 0, io = 0;
    for (const p of parts) {
      pos.set(p.attributes.position.array, vo * 3);
      nrm.set(p.attributes.normal.array, vo * 3);
      const pi = p.index.array;
      for (let i = 0; i < pi.length; i += 1) idx[io + i] = pi[i] + vo;
      vo += p.attributes.position.count;
      io += pi.length;
      p.dispose();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    l3999SedanPillarsGeo = g;
  }
  return l3999SedanPillarsGeo;
}
let l3999LampArmGeo = null;
let l3999WheelArchGeo = null;
let l3999CurvedLeafGeo = null;
let l3999TreeClusterGeo = null;
let l3999TreeTrunkGeo = null;
const l3999TreeBranchGeoCache = new Map();
function getL3999TreeTrunkGeo() {
  if (!l3999TreeTrunkGeo) {
    // Seamless single-piece LatheGeometry trunk (flared root collar tapering organically upward)
    const pts = [
      new THREE.Vector2(0.25, 0.0),
      new THREE.Vector2(0.18, 0.22),
      new THREE.Vector2(0.148, 0.72),
      new THREE.Vector2(0.132, 1.48),
      new THREE.Vector2(0.11, 2.22),
      new THREE.Vector2(0.082, 2.75),
    ];
    l3999TreeTrunkGeo = new THREE.LatheGeometry(pts, 14);
  }
  return l3999TreeTrunkGeo;
}
function getL3999CurvedBranchGeo(variantIdx, branchIdx) {
  const key = `${variantIdx}_${branchIdx}`;
  if (!l3999TreeBranchGeoCache.has(key)) {
    const baseAngle = variantIdx * 0.85 + branchIdx * (Math.PI * 0.5) + ((branchIdx % 2) * 0.28 - 0.14);
    const reach = 0.72 + ((variantIdx + branchIdx) % 3) * 0.16;
    const rise = 0.85 + ((variantIdx * 2 + branchIdx) % 3) * 0.20;
    const midLift = 0.38 + (branchIdx % 2) * 0.12;
    const dx = Math.cos(baseAngle);
    const dz = Math.sin(baseAngle);
    const sx = -dz;
    const sz = dx;
    const sway = (branchIdx % 2 === 0 ? 1 : -1) * (0.08 + variantIdx * 0.03);
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(dx * 0.04, 2.25 + (branchIdx % 2) * 0.18, dz * 0.04),
      new THREE.Vector3(dx * reach * 0.42 + sx * sway, 2.25 + midLift + (branchIdx % 2) * 0.16, dz * reach * 0.42 + sz * sway),
      new THREE.Vector3(dx * reach * 0.88 - sx * sway * 0.4, 2.25 + rise * 0.78, dz * reach * 0.88 - sz * sway * 0.4),
      new THREE.Vector3(dx * reach * 1.15, 2.25 + rise, dz * reach * 1.15),
    ]);
    const g = new THREE.TubeGeometry(curve, 10, 0.052, 7, false);
    // Taper branch radius smoothly from base to tip
    const pos = g.attributes.position;
    const tmp = new THREE.Vector3();
    const ctr = new THREE.Vector3();
    for (let i = 0; i < pos.count; i += 1) {
      const segT = Math.min(1, Math.max(0, Math.floor(i / 8) / 10));
      curve.getPoint(segT, ctr);
      tmp.fromBufferAttribute(pos, i).sub(ctr).multiplyScalar(1.0 - segT * 0.62).add(ctr);
      pos.setXYZ(i, tmp.x, tmp.y, tmp.z);
    }
    pos.needsUpdate = true;
    g.computeVertexNormals();
    l3999TreeBranchGeoCache.set(key, g);
  }
  return l3999TreeBranchGeoCache.get(key);
}
function getL3999TreeClusterGeo() {
  if (!l3999TreeClusterGeo) {
    // Crossed 3-plane convex volumetric leaf cluster with bent sphere-outward normals & vertex-color AO!
    const parts = [];
    const rots = [
      [0.12, 0.0, 0.05],
      [-0.18, Math.PI * 0.33, -0.08],
      [0.16, -Math.PI * 0.33, 0.08],
    ];
    let totalVerts = 0;
    let totalIdx = 0;
    for (const [rx, ry, rz] of rots) {
      const p = new THREE.PlaneGeometry(1.0, 1.0, 3, 3);
      const pp = p.attributes.position;
      for (let i = 0; i < pp.count; i += 1) {
        const px = pp.getX(i), py = pp.getY(i);
        pp.setZ(i, -(px * px + py * py) * 0.28 + 0.05);
      }
      p.rotateX(rx);
      p.rotateY(ry);
      p.rotateZ(rz);
      parts.push(p);
      totalVerts += pp.count;
      totalIdx += p.index.count;
    }
    const posArr = new Float32Array(totalVerts * 3);
    const nrmArr = new Float32Array(totalVerts * 3);
    const uvArr = new Float32Array(totalVerts * 2);
    const colArr = new Float32Array(totalVerts * 3);
    const idxArr = new Uint16Array(totalIdx);
    let vo = 0, io = 0;
    const vTmp = new THREE.Vector3();
    for (const p of parts) {
      const pp = p.attributes.position;
      const uv = p.attributes.uv;
      for (let i = 0; i < pp.count; i += 1) {
        const x = pp.getX(i), y = pp.getY(i), z = pp.getZ(i);
        posArr[(vo + i) * 3] = x;
        posArr[(vo + i) * 3 + 1] = y;
        posArr[(vo + i) * 3 + 2] = z;
        uvArr[(vo + i) * 2] = uv.getX(i);
        uvArr[(vo + i) * 2 + 1] = uv.getY(i);
        // Bent sphere-outward normal eliminates harsh flat card flip/edge-on blackness!
        vTmp.set(x, y + 0.18, z).normalize();
        nrmArr[(vo + i) * 3] = vTmp.x;
        nrmArr[(vo + i) * 3 + 1] = vTmp.y;
        nrmArr[(vo + i) * 3 + 2] = vTmp.z;
        // Soft crown vertex-color AO (gentle twilight wrap — no black/yellow patches!)
        const ao = Math.min(1.0, Math.max(0.74, 0.82 + y * 0.22 + Math.hypot(x, z) * 0.14));
        colArr[(vo + i) * 3] = ao * 1.02;
        colArr[(vo + i) * 3 + 1] = ao * 1.0;
        colArr[(vo + i) * 3 + 2] = ao * 0.90;
      }
      const pi = p.index;
      for (let i = 0; i < pi.count; i += 1) {
        idxArr[io + i] = pi.getX(i) + vo;
      }
      vo += pp.count;
      io += pi.count;
      p.dispose();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(posArr, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(nrmArr, 3));
    g.setAttribute("uv", new THREE.BufferAttribute(uvArr, 2));
    g.setAttribute("color", new THREE.BufferAttribute(colArr, 3));
    g.setIndex(new THREE.BufferAttribute(idxArr, 1));
    l3999TreeClusterGeo = g;
  }
  return l3999TreeClusterGeo;
}
const l3999RoundedColGeoCache = new Map();
function getRoundedColGeo(w, h, d, r = 0.065) {
  const key = `${w.toFixed(2)}_${h.toFixed(2)}_${d.toFixed(2)}_${r.toFixed(2)}`;
  if (!l3999RoundedColGeoCache.has(key)) {
    const hw = w * 0.5;
    const hd = d * 0.5;
    const cr = Math.min(r, hw * 0.4, hd * 0.4);
    const sh = new THREE.Shape();
    sh.moveTo(-hw + cr, -hd);
    sh.lineTo(hw - cr, -hd);
    sh.quadraticCurveTo(hw, -hd, hw, -hd + cr);
    sh.lineTo(hw, hd - cr);
    sh.quadraticCurveTo(hw, hd, hw - cr, hd);
    sh.lineTo(-hw + cr, hd);
    sh.quadraticCurveTo(-hw, hd, -hw, hd - cr);
    sh.lineTo(-hw, -hd + cr);
    sh.quadraticCurveTo(-hw, -hd, -hw + cr, -hd);
    const g = new THREE.ExtrudeGeometry(sh, { depth: h, bevelEnabled: false, curveSegments: 6 });
    g.rotateX(-Math.PI / 2);
    // World-proportioned planar UVs so limestone veining tiles evenly around rounded columns!
    const pos = g.attributes.position;
    const nrm = g.attributes.normal;
    const uv = g.attributes.uv;
    for (let i = 0; i < pos.count; i += 1) {
      const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
      const nx = Math.abs(nrm.getX(i)), ny = Math.abs(nrm.getY(i));
      if (ny > 0.7) uv.setXY(i, px * 0.5 + 0.5, pz * 0.5 + 0.5);
      else if (nx > 0.5) uv.setXY(i, pz * 0.5 + 0.5, py * 0.35);
      else uv.setXY(i, px * 0.5 + 0.5, py * 0.35);
    }
    uv.needsUpdate = true;
    l3999RoundedColGeoCache.set(key, g);
  }
  return l3999RoundedColGeoCache.get(key);
}
function getCurvedLeafCardGeo() {
  if (!l3999CurvedLeafGeo) {
    const g = new THREE.PlaneGeometry(1.0, 1.0, 3, 3);
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i += 1) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      // Gentle convex dome curvature eliminates razor-flat paper edges
      pos.setZ(i, -(x * x + y * y) * 0.34 + 0.08);
    }
    pos.needsUpdate = true;
    g.computeVertexNormals();
    l3999CurvedLeafGeo = g;
  }
  return l3999CurvedLeafGeo;
}
function getL3999LampArmGeo() {
  if (!l3999LampArmGeo) {
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 5.95, 0),
      new THREE.Vector3(0, 6.28, 0.25),
      new THREE.Vector3(0, 6.26, 0.75),
      new THREE.Vector3(0, 6.08, 1.05),
    ]);
    l3999LampArmGeo = new THREE.TubeGeometry(curve, 28, 0.045, 10, false);
  }
  return l3999LampArmGeo;
}
function getL3999WheelArchGeo() {
  if (!l3999WheelArchGeo) {
    l3999WheelArchGeo = new THREE.TorusGeometry(0.35, 0.055, 8, 16, Math.PI);
    l3999WheelArchGeo.rotateY(Math.PI / 2);
  }
  return l3999WheelArchGeo;
}
function getL3999WheelGeo() {
  if (!l3999WheelGeo) {
    // Rounded-sidewall LatheGeometry tire profile (real curved shoulders, zero sharp coin cylinder!)
    const pts = [
      new THREE.Vector2(0.185, -0.095),
      new THREE.Vector2(0.245, -0.118),
      new THREE.Vector2(0.298, -0.115),
      new THREE.Vector2(0.315, -0.085),
      new THREE.Vector2(0.315, 0.085),
      new THREE.Vector2(0.298, 0.115),
      new THREE.Vector2(0.245, 0.118),
      new THREE.Vector2(0.185, 0.095),
    ];
    l3999WheelGeo = new THREE.LatheGeometry(pts, 20);
    l3999WheelGeo.rotateZ(Math.PI / 2);
  }
  return l3999WheelGeo;
}
function getL3999RimGeo() {
  if (!l3999RimGeo) {
    l3999RimGeo = new THREE.CylinderGeometry(0.195, 0.195, 0.21, 18);
    l3999RimGeo.rotateZ(Math.PI / 2);
  }
  return l3999RimGeo;
}
function getL3999BrakeDiscGeo() {
  if (!l3999BrakeDiscGeo) {
    l3999BrakeDiscGeo = new THREE.CylinderGeometry(0.145, 0.145, 0.228, 14);
    l3999BrakeDiscGeo.rotateZ(Math.PI / 2);
  }
  return l3999BrakeDiscGeo;
}
function getL3999SedanBodyGeo() {
  if (!l3999SedanBodyGeo) {
    // True multi-station LOFTED 3D sedan body with REAL tumblehome, plan-view bumper curvature & sculpted shoulders!
    // Each station: [z, yBottom, yBelt, yRoof, halfW_bot, halfW_mid, halfW_belt, halfW_roof]
    const stations = [
      [-2.04, 0.27, 0.50, 0.56, 0.64, 0.72, 0.68, 0.60], // curved rear bumper tip
      [-1.88, 0.22, 0.67, 0.78, 0.80, 0.88, 0.84, 0.72], // rear corner wrap
      [-1.56, 0.20, 0.79, 0.84, 0.88, 0.92, 0.88, 0.78], // trunk lip
      [-1.26, 0.20, 0.83, 0.87, 0.90, 0.93, 0.89, 0.80], // rear deck base
      [-0.82, 0.20, 0.85, 1.24, 0.90, 0.93, 0.88, 0.69], // C-pillar top (real tumblehome!)
      [-0.18, 0.20, 0.85, 1.35, 0.90, 0.93, 0.88, 0.67], // roof crown center
      [ 0.42, 0.20, 0.84, 1.30, 0.90, 0.93, 0.88, 0.68], // A-pillar top
      [ 0.96, 0.20, 0.81, 0.84, 0.90, 0.93, 0.89, 0.80], // cowl / windshield base
      [ 1.50, 0.20, 0.73, 0.76, 0.88, 0.92, 0.86, 0.76], // sculpted hood mid
      [ 1.90, 0.22, 0.60, 0.63, 0.80, 0.87, 0.81, 0.70], // front fender corner wrap
      [ 2.08, 0.27, 0.46, 0.50, 0.62, 0.69, 0.65, 0.57], // curved front nose tip
    ];
    // 16-point closed cross-section ring (CW looking toward +Z so normals point outward!)
    const ringPts = 14;
    const verts = [];
    const indices = [];
    const makeRing = (st) => {
      const [z, yb, ym, yr, wb, wm, wbl, wr] = st;
      const yMid = yb + (ym - yb) * 0.46;
      const yShl = ym - 0.04;
      const yCrn = ym + (yr - ym) * 0.86;
      return [
        [0, yb, z],
        [wb * 0.78, yb, z],
        [wb, yb + 0.08, z],
        [wm, yMid, z],
        [wbl, yShl, z],
        [wr * 1.06, yCrn, z],
        [wr * 0.62, yr, z],
        [0, yr + (yr > 0.95 ? 0.035 : 0.015), z],
        [-wr * 0.62, yr, z],
        [-wr * 1.06, yCrn, z],
        [-wbl, yShl, z],
        [-wm, yMid, z],
        [-wb, yb + 0.08, z],
        [-wb * 0.78, yb, z],
      ];
    };
    for (const st of stations) {
      for (const p of makeRing(st)) verts.push(p[0], p[1], p[2]);
    }
    for (let s = 0; s < stations.length - 1; s += 1) {
      const r0 = s * ringPts;
      const r1 = (s + 1) * ringPts;
      for (let i = 0; i < ringPts; i += 1) {
        const iNext = (i + 1) % ringPts;
        indices.push(r0 + i, r0 + iNext, r1 + iNext);
        indices.push(r0 + i, r1 + iNext, r1 + i);
      }
    }
    // Rear cap (-Z normal) & front cap (+Z normal)
    const rc = verts.length / 3;
    verts.push(0, 0.42, stations[0][0]);
    for (let i = 0; i < ringPts; i += 1) indices.push(rc, (i + 1) % ringPts, i);
    const last = (stations.length - 1) * ringPts;
    const fc = verts.length / 3;
    verts.push(0, 0.39, stations[stations.length - 1][0]);
    for (let i = 0; i < ringPts; i += 1) indices.push(fc, last + i, last + ((i + 1) % ringPts));

    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
    g.setIndex(indices);
    g.computeVertexNormals();
    l3999SedanBodyGeo = g;
  }
  return l3999SedanBodyGeo;
}
function getL3999SedanGlassGeo() {
  if (!l3999SedanGlassGeo) {
    // Watertight tapered glass greenhouse shell mathematically proud (+0.025m) of body on sides, front AND rear windshields!
    const stations = [
      [-1.24, 0.87, 0.925, 0.82, 0.76],
      [-0.80, 0.875, 1.268, 0.914, 0.712],
      [-0.18, 0.87, 1.345, 0.918, 0.692],
      [ 0.42, 0.86, 1.318, 0.914, 0.702],
      [ 0.95, 0.845, 0.895, 0.82, 0.76],
    ];
    const ringPts = 8;
    const verts = [];
    const indices = [];
    for (const [z, y0, y1, w0, w1] of stations) {
      const pts = [
        [0, y0, z],
        [w0, y0 + 0.01, z],
        [w1, y1 - 0.015, z],
        [w1 * 0.6, y1, z],
        [0, y1 + 0.018, z],
        [-w1 * 0.6, y1, z],
        [-w1, y1 - 0.015, z],
        [-w0, y0 + 0.01, z],
      ];
      for (const p of pts) verts.push(p[0], p[1], p[2]);
    }
    for (let s = 0; s < stations.length - 1; s += 1) {
      const r0 = s * ringPts;
      const r1 = (s + 1) * ringPts;
      for (let i = 0; i < ringPts; i += 1) {
        const iNext = (i + 1) % ringPts;
        indices.push(r0 + i, r0 + iNext, r1 + iNext);
        indices.push(r0 + i, r1 + iNext, r1 + i);
      }
    }
    // Close rear (-Z) & front (+Z) windshield caps so NO hollow edge ever shows
    const rc = verts.length / 3;
    verts.push(0, 0.89, stations[0][0]);
    for (let i = 0; i < ringPts; i += 1) indices.push(rc, (i + 1) % ringPts, i);
    const last = (stations.length - 1) * ringPts;
    const fc = verts.length / 3;
    verts.push(0, 0.86, stations[stations.length - 1][0]);
    for (let i = 0; i < ringPts; i += 1) indices.push(fc, last + i, last + ((i + 1) % ringPts));

    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
    g.setIndex(indices);
    g.computeVertexNormals();
    l3999SedanGlassGeo = g;
  }
  return l3999SedanGlassGeo;
}

let l3999GlbCache = null;
let l3999GlbLoadPromise = null;
let l3999GlbsReady = false;
function loadL3999Glbs() {
  if (l3999GlbLoadPromise) return l3999GlbLoadPromise;
  const loader = new GLTFLoader();
  const v = APP_VERSION.version;
  const loadOne = (file) =>
    new Promise((resolve) => {
      loader.load(
        `./assets/models/${file}?v=${v}`,
        (gltf) => resolve(gltf.scene),
        undefined,
        () => resolve(null)
      );
    });
  l3999GlbLoadPromise = Promise.all([
    loadOne("l3999_sedan.glb"),
    loadOne("l3999_suv.glb"),
    loadOne("l3999_tree_a.glb"),
    loadOne("l3999_tree_b.glb"),
    loadOne("l3999_tree_c.glb"),
    loadOne("l3999_tree_grate.glb"),
    loadOne("l3999_streetlamp.glb"),
    loadOne("l3999_skyline_a.glb"),
    loadOne("l3999_skyline_b.glb"),
    loadOne("l3999_skyline_c.glb"),
    loadOne("l3999_attendant.glb"),
  ]).then(([sedan, suv, treeA, treeB, treeC, treeGrate, streetlamp, skyA, skyB, skyC, attendant]) => {
    l3999GlbCache = {
      sedan,
      suv,
      trees: [treeA, treeB, treeC].filter(Boolean),
      treeGrate,
      streetlamp,
      skyline: [skyA, skyB, skyC].filter(Boolean),
      attendant,
    };
    // Mark ALL cached GLB geometries as shared so chunk unloading NEVER disposes them!
    for (const root of [sedan, suv, treeGrate, streetlamp, attendant, ...l3999GlbCache.trees, ...l3999GlbCache.skyline]) {
      if (!root) continue;
      root.traverse((obj) => {
        if (obj.isMesh && obj.geometry) {
          obj.geometry.userData = obj.geometry.userData || {};
          obj.geometry.userData.sharedGeo = true;
        }
      });
    }
    l3999GlbsReady = Boolean(sedan || suv || treeA || streetlamp || skyA || attendant);
    if (l3999GlbsReady && state.currentLevelId === "level_3999") {
      // Rebuild loaded chunks that use high-detail Blender GLBs (parking lot + interior attendant chunks)
      for (const [key, cData] of chunkManager.chunks.entries()) {
        if (
          cData.levelId === "level_3999" &&
          (cData.areaId === "sunset_parking_lot" ||
            cData.props?.some((p) => p.kind === "L3999_ARCADE_ATTENDANT"))
        ) {
          const oldGrp = chunkMeshes.get(key);
          if (oldGrp) {
            scene.remove(oldGrp);
            disposeChunkGroup(oldGrp);
            chunkMeshes.delete(key);
          }
          buildChunkGroup(cData);
        }
      }
      renderer.shadowMap.needsUpdate = true;
    }
    return l3999GlbCache;
  });
  return l3999GlbLoadPromise;
}
function cloneL3999Sedan(carMat, s, isSuv = false) {
  const src = isSuv && l3999GlbCache.suv ? l3999GlbCache.suv : l3999GlbCache.sedan;
  const root = src.clone(true);
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    const mn = obj.material.name || "";
    if (mn === "SedanPaint") {
      obj.material = carMat;
      obj.castShadow = true;
      obj.receiveShadow = true;
    } else if (mn === "SedanGlass") {
      obj.material = new THREE.MeshPhysicalMaterial({
        color: 0x3f546e,
        metalness: 0.50,
        roughness: 0.025,
        clearcoat: 1.0,
        clearcoatRoughness: 0.015,
        transparent: true,
        opacity: 0.90,
        envMapIntensity: 4.5,
      });
      obj.castShadow = false;
    } else if (mn === "SedanTrim") {
      obj.material = new THREE.MeshStandardMaterial({
        color: 0x14161c,
        metalness: 0.36,
        roughness: 0.28,
        envMapIntensity: 1.4,
      });
      obj.castShadow = true;
      obj.receiveShadow = true;
    } else if (mn === "SedanInterior") {
      obj.material = new THREE.MeshStandardMaterial({ color: 0x34373f, roughness: 0.86, metalness: 0.0 });
    } else if (mn === "SedanPlate" && obj.material.map) {
      obj.material = new THREE.MeshBasicMaterial({ map: obj.material.map });
    } else if (mn === "SedanTailRed") {
      obj.material = new THREE.MeshStandardMaterial({ color: 0xb81a28, emissive: 0xd92434, emissiveIntensity: 0.85, roughness: 0.12 });
    } else if (mn === "SedanHeadlight") {
      obj.material = s.l3999CarHeadlightMat;
    } else if (mn === "SedanHeadlightGlass") {
      obj.material = new THREE.MeshPhysicalMaterial({
        color: 0xe6effa,
        roughness: 0.025,
        metalness: 0.22,
        clearcoat: 1.0,
        clearcoatRoughness: 0.02,
        transparent: true,
        opacity: 0.44,
        envMapIntensity: 4.0,
      });
    } else if (mn === "SedanRotor") {
      obj.material = new THREE.MeshStandardMaterial({ color: 0x8e95a0, metalness: 0.85, roughness: 0.30, envMapIntensity: 1.9 });
    } else if (mn === "SedanTailAmber") {
      obj.material = new THREE.MeshStandardMaterial({ color: 0xc97b28, emissive: 0xd98020, emissiveIntensity: 0.45, roughness: 0.18 });
    } else if (mn === "SedanAlloy") {
      obj.material = new THREE.MeshStandardMaterial({ color: 0xc8ccd6, metalness: 0.90, roughness: 0.18, envMapIntensity: 2.1 });
      obj.castShadow = true;
    } else if (mn === "SedanTire") {
      obj.material = new THREE.MeshStandardMaterial({ color: 0x222225, metalness: 0.02, roughness: 0.90 });
      obj.castShadow = true;
      obj.receiveShadow = true;
    } else {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });
  return root;
}
function cloneL3999Tree(variantIdx, s) {
  const list = l3999GlbCache.trees;
  const root = list[variantIdx % list.length].clone(true);
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    const mn = obj.material.name || "";
    if (mn === "TreeBark") {
      obj.material = new THREE.MeshStandardMaterial({
        map: obj.material.map || null,
        bumpMap: obj.material.map || null,
        bumpScale: 0.035,
        color: obj.material.map ? 0x8e847a : 0x6c655c,
        roughness: 0.96,
        metalness: 0.0,
      });
      obj.castShadow = true;
      obj.receiveShadow = true;
    } else if (mn === "TreeLeaves") {
      // Natural deep forest-sage broadleaf reacting physically to golden sunset directional light (ZERO black shadow clip!)
      const m = new THREE.MeshStandardMaterial({
        map: obj.material.map || s.l3999TreeLeafCardMat.map,
        color: 0xc6dcc0,
        emissive: 0x2c4225,
        emissiveIntensity: 0.40,
        roughness: 0.78,
        metalness: 0.0,
        alphaTest: 0.36,
        side: THREE.DoubleSide,
      });
      obj.material = m;
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });
  return root;
}
function cloneL3999TreeGrate() {
  const root = l3999GlbCache.treeGrate.clone(true);
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    obj.receiveShadow = true;
    const mn = obj.material?.name || "";
    if (mn === "GrateGravel") {
      obj.material = new THREE.MeshStandardMaterial({ color: 0x4b4844, roughness: 0.96, metalness: 0.0 });
    } else {
      obj.material = new THREE.MeshStandardMaterial({
        color: 0x8e929c,
        roughness: 0.34,
        metalness: 0.78,
        envMapIntensity: 1.95,
      });
    }
  });
  return root;
}
function cloneL3999Skyline(idx) {
  const list = l3999GlbCache?.skyline;
  if (!list || !list.length) return null;
  const root = list[idx % list.length].clone(true);
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    const mn = obj.material.name || "";
    if (mn === "BldgGlassTex" && obj.material.map) {
      obj.material = new THREE.MeshStandardMaterial({
        map: obj.material.map,
        color: 0xeef2f8,
        metalness: 0.52,
        roughness: 0.14,
        envMapIntensity: 1.75,
      });
    } else if (mn === "BldgStoreTex" && obj.material.map) {
      obj.material = new THREE.MeshStandardMaterial({
        map: obj.material.map,
        color: 0xf4f0ec,
        metalness: 0.44,
        roughness: 0.17,
        envMapIntensity: 1.55,
      });
    } else if (mn === "BldgTrim") {
      obj.material = new THREE.MeshStandardMaterial({ color: 0x5c5e66, metalness: 0.52, roughness: 0.38 });
    } else if (mn === "BldgHVAC") {
      obj.material = new THREE.MeshStandardMaterial({ color: 0x8e8e94, metalness: 0.30, roughness: 0.62 });
    }
  });
  return root;
}
function cloneL3999Streetlamp() {
  const root = l3999GlbCache.streetlamp.clone(true);
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    const mn = obj.material.name || "";
    if (mn === "LampLED") {
      obj.material = new THREE.MeshBasicMaterial({ color: 0xfff0ce });
    } else if (mn === "LampSteel") {
      obj.material = new THREE.MeshStandardMaterial({ color: 0x9896a4, roughness: 0.24, metalness: 0.84, envMapIntensity: 1.9 });
      obj.castShadow = true;
    } else if (mn === "LampConcrete") {
      obj.material = new THREE.MeshStandardMaterial({ color: 0x86828b, roughness: 0.84, metalness: 0.04 });
      obj.castShadow = true;
      obj.receiveShadow = true;
    } else {
      obj.castShadow = true;
    }
  });
  return root;
}

const state = {
  started: false,
  pointerLocked: false,
  entitiesEnabled: false,
  spectatorMode: false,
  currentLevelId: "level_0",
  l1FloorNumber: 2,
  worldSeedStr: "1999",
  worldSeed: hashStringToSeed("1999"),
  player: {
    x: 1.5,
    y: STAND_EYE_HEIGHT,
    feetY: 0,
    vy: 0,
    eyeHeight: STAND_EYE_HEIGHT,
    grounded: true,
    swimming: false,
    crouching: false,
    landDip: 0,
    hazardDip: 0,
    knockbackVx: 0,
    knockbackVz: 0,
    falsePuddleCooldown: 0,
    z: 1.5,
    yaw: -Math.PI * 0.25,
    pitch: 0,
    bobPhase: 0,
    stepAccum: 0,
  },
  flashlightOn: false,
  hasLevelKey: false,
  hubSequenceStep: "none",
  blackoutActive: false,
  blackoutTimer: 0,
  smilerCooldown: 0,
  rebarCooldown: 0,
  thermalLogCooldown: 0,
  dripTimer: 0,
  l2ClankTimer: 0,
  currentSubZone: null,
  currentAreaId: null,
  manilaDwellSec: 0,
  manilaWarnStep: 0,
  tvChannelIdx: 0,
  tvTimer: 0,
  l2TremorTimer: 0,
  l2TremorActiveTimer: 0,
  l0ShiftTimer: 0,
  l0ShiftDistAccum: 0,
  l0ShiftLogCooldown: 0,
  l0LastChunkKey: "",
  l3999MallFloor: 1,
  l3999HotelFloor: 1,
  l3999HeldKey: null,
  l3999OtherKeys: new Set(["03"]),
  l3999UnlockedRooms: new Set(),
  l3999NatatoriumActive: false,
  l3999NatPortalOpen: false,
  l3999ElevRide: null,
  l3999ActiveUpperZone: null,
  l3999CrouchCharge: 0,
  l3999NatatoriumArmed: false,
  l3999ArmedYaw: 0,
  l3999SavedMallState: null,
  l3999FogBlend: 0,
  l3999HotelBlend: 0,
  l3999OtherKeyTimer: 0,
  l3999Tasks: { arcade: false, food: false, key: false, natatorium: false },
  l3999Snacks: 0,
  l3999Prizes: 0,
  l3999VendingCooldownUntil: 0,
  l3999RoomThemeIdx: 0,
  l3999SlideAnim: null,
  l3999NatatoriumRoomZ: 0,
  l3999NatatoriumRooms: new Map(),
  hudVisible: true,
  camcorderVisible: true,
  logs: [],
  keysPressed: new Set(),
};

const materialCache = new LevelMaterialCache(() => {
  updateTextureStatusHud();
});

function addLog(msg) {
  const timeStr = new Date().toISOString().slice(11, 19);
  state.logs.unshift(`[${timeStr}] ${msg}`);
  if (state.logs.length > 9) {
    state.logs.length = 9;
  }
  ui.hudLogs.innerHTML = state.logs
    .map((line, i) => `<div class="log-line ${i === 0 ? "latest" : ""}">${escapeHtml(line)}</div>`)
    .join("");
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// ---------------------------------------------------------------------------
// Chunk Mesh Builder & Strict Disposal (InstancedMesh Batched)
// ---------------------------------------------------------------------------
function disposeChunkGroup(group) {
  group.traverse((obj) => {
    if (obj.isInstancedMesh) {
      obj.dispose();
    }
    if (obj.isMesh && obj.geometry && !obj.userData?.sharedGeo && !obj.geometry.userData?.sharedGeo) {
      obj.geometry.dispose();
    }
    if (obj.isMesh && obj.userData?.ownMaterial && obj.material) {
      obj.material.dispose();
    }
    if (obj.userData?.ownDepthTex) {
      obj.userData.ownDepthTex.dispose();
    }
    if (obj.isSprite && obj.material && !obj.material.userData?.sharedMat) {
      obj.material.dispose();
    }
    if (obj.isLineSegments && obj.geometry) {
      obj.geometry.dispose();
      if (obj.material) obj.material.dispose();
    }
    if (obj.userData?.isVentRotor) {
      const rIdx = ventFanRotors.indexOf(obj);
      if (rIdx !== -1) ventFanRotors.splice(rIdx, 1);
    }
    if (obj.userData?.isKeyPickup) {
      const kIdx = keyPickupMeshes.indexOf(obj);
      if (kIdx !== -1) keyPickupMeshes.splice(kIdx, 1);
    }
    if (obj.userData?.isKeyGlint) {
      const gIdx = keyGlintSprites.indexOf(obj);
      if (gIdx !== -1) keyGlintSprites.splice(gIdx, 1);
    }
    if (obj.userData?.isSteamPlume) {
      const sIdx = steamPlumes.findIndex((p) => p.sprite === obj);
      if (sIdx !== -1) steamPlumes.splice(sIdx, 1);
    }
    if (obj.userData?.isSparkMesh) {
      const spIdx = sparkMeshes.indexOf(obj);
      if (spIdx !== -1) sparkMeshes.splice(spIdx, 1);
    }
    if (obj.userData?.isTrafficLight) {
      const tIdx = l11TrafficLights.findIndex((t) => t.group === obj);
      if (tIdx !== -1) l11TrafficLights.splice(tIdx, 1);
    }
  });
  scene.remove(group);
}

function getPlayerSubZone(x, z) {
  const { cx, cz } = chunkManager.worldToChunk(x, z);
  const chunk = chunkManager.chunks.get(`${state.currentLevelId}:${cx}:${cz}`);
  if (!chunk || !Array.isArray(chunk.subZones)) return null;
  for (const sz of chunk.subZones) {
    if (x >= sz.minX && x <= sz.maxX && z >= sz.minZ && z <= sz.maxZ) {
      return sz;
    }
  }
  return null;
}

function updateChunkVisibility() {
  const { cx: pcx, cz: pcz } = chunkManager.worldToChunk(state.player.x, state.player.z);
  const maxVisRadius =
    state.currentLevelId === "level_0" ||
    state.currentLevelId === "level_2" ||
    state.currentLevelId === "level_3" ||
    state.currentLevelId === "manila_room"
      ? 1
      : 2;
  for (const group of chunkMeshes.values()) {
    const dx = Math.abs(group.userData.cx - pcx);
    const dz = Math.abs(group.userData.cz - pcz);
    // Single continuous world: Level 3999 NEVER hides mall chunks when entering Natatorium or Rosatin 2F+!
    group.visible = state.currentLevelId === "level_3999" ? true : Math.max(dx, dz) <= maxVisRadius;
  }
}

function getSharedHaloMat(shared, levelId) {
  if (!shared.haloMatCache.has(levelId)) {
    const glowTex =
      levelId === "manila_room"
        ? shared.glowTextures.orange
        : levelId === "the_hub"
        ? shared.glowTextures.amber
        : levelId === "level_1"
        ? shared.glowTextures.cool
        : levelId === "level_2"
        ? shared.glowTextures.cold
        : shared.glowTextures.warm;
    const opacity =
      levelId === "the_hub"
        ? 0.56
        : levelId === "manila_room"
        ? 0.48
        : levelId === "level_2"
        ? 0.28
        : 0.24;
    const mat = new THREE.SpriteMaterial({
      map: glowTex,
      transparent: true,
      opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    mat.userData = { ...(mat.userData || {}), sharedMat: true };
    shared.haloMatCache.set(levelId, mat);
  }
  return shared.haloMatCache.get(levelId);
}

function getSharedTintMat(shared, hexColor) {
  if (!shared.tintMatCache.has(hexColor)) {
    shared.tintMatCache.set(hexColor, new THREE.MeshBasicMaterial({ color: hexColor }));
  }
  return shared.tintMatCache.get(hexColor);
}

function getZoneStencilMat(shared, zoneLabel) {
  const key = zoneLabel || "F";
  if (!shared.zoneStencilMatCache.has(key)) {
    shared.zoneStencilMatCache.set(
      key,
      new THREE.MeshStandardMaterial({
        map: createSignTexture("TEXT", key, "#9ca0a4", "#1b1d20"),
        roughness: 0.85,
      })
    );
  }
  return shared.zoneStencilMatCache.get(key);
}

function getFakeExitSignMat(shared, signLang = "EXIT") {
  const key = signLang || "EXIT";
  if (!shared.fakeExitSignMatCache.has(key)) {
    shared.fakeExitSignMatCache.set(
      key,
      new THREE.MeshBasicMaterial({
        map: createSignTexture("TEXT", key, "#0d381e", "#52ff91"),
      })
    );
  }
  return shared.fakeExitSignMatCache.get(key);
}

function buildChunkGroup(chunkData) {
  const levelData = getLevelData(chunkData.levelId);
  const mats = materialCache.getMaterials(chunkData.levelId);
  const s = mats.shared;
  const group = new THREE.Group();
  group.name = chunkData.key;
  group.userData = { cx: chunkData.cx, cz: chunkData.cz };
  if (chunkData.levelId === "level_3999" && chunkData.areaId === "sunset_parking_lot") {
    const pBatch = new ChunkInstanceBatcher();
    const ox = chunkData.cx * CHUNK_WORLD_SIZE;
    const oz = chunkData.cz * CHUNK_WORLD_SIZE;
    // Parking lot stays permanently anchored at y=0 (ZERO floating/dropped chunks!)
    group.position.y = 0;
    // Thick solid double-sided asphalt slab (never backface-culled from below or 49F side angles!)
    pBatch.add(getSharedBoxGeo(CHUNK_WORLD_SIZE + 0.04, 0.42, CHUNK_WORLD_SIZE + 0.04, 6.0), s.l3999AsphaltMat, {
      x: ox + 12.0,
      y: -0.29,
      z: oz + 12.0,
      receiveShadow: true,
    });
    // Wide outer horizon aprons tucked cleanly beneath campusDisk (ZERO diagonal overlapping fog triangles!)
    if (chunkData.cz === -2) {
      pBatch.add(getSharedBoxGeo(CHUNK_WORLD_SIZE + 0.4, 0.36, 120.0, 24.0), s.l3999AsphaltMat, {
        x: ox + 12.0,
        y: -0.56,
        z: oz - 60.0,
      });
    }
    if (chunkData.cx === -1) {
      pBatch.add(getSharedBoxGeo(110.0, 0.36, CHUNK_WORLD_SIZE + (chunkData.cz === -2 ? 120.0 : 0.4), 24.0), s.l3999AsphaltMat, {
        x: ox - 55.0,
        y: -0.56,
        z: oz + (chunkData.cz === -2 ? -48.0 : 12.0),
      });
    }
    if (chunkData.cx === 1) {
      pBatch.add(getSharedBoxGeo(110.0, 0.36, CHUNK_WORLD_SIZE + (chunkData.cz === -2 ? 120.0 : 0.4), 24.0), s.l3999AsphaltMat, {
        x: ox + CHUNK_WORLD_SIZE + 55.0,
        y: -0.56,
        z: oz + (chunkData.cz === -2 ? -48.0 : 12.0),
      });
    }
    if (chunkData.cz === -1) {
      pBatch.add(getSharedBoxGeo(CHUNK_WORLD_SIZE, 0.2, 3.2, 3.0), s.sidewalkMat, {
        x: ox + 12.0,
        y: -0.02,
        z: oz + 22.4,
        receiveShadow: true,
      });
    }
    // Crisp flat painted white parking stall stripes (zero thick 3D curb bars!)
    for (let sx = 2.5; sx <= 21.5; sx += 3.2) {
      pBatch.add(SHARED_GEOS.box, s.l4WhitePillarMat, {
        x: ox + sx,
        y: -0.074,
        z: oz + 15.8,
        sx: 0.11,
        sy: 0.008,
        sz: 5.2,
      });
      pBatch.add(SHARED_GEOS.box, s.l4WhitePillarMat, {
        x: ox + sx,
        y: -0.074,
        z: oz + 6.4,
        sx: 0.11,
        sy: 0.008,
        sz: 5.2,
      });
    }
    // Mix modern rounded sedans & crossover SUVs; clear the 399 main entrance canopy apron!
    const carSlots =
      chunkData.cz === -1
        ? chunkData.cx === 0
          ? [
              [4.1, 15.8, 0, 0, false],
              [7.3, 15.9, Math.PI, 2, true],
              [20.1, 15.9, 0, 1, true],
              [4.1, 6.5, 0, 3, true],
              [10.5, 6.4, Math.PI, 0, false],
            ]
          : [
              [4.1, 15.8, 0, 0, true],
              [10.5, 16.0, 0, 1, false],
              [16.9, 15.9, Math.PI, 2, true],
              [7.3, 6.5, 0, 3, false],
              [13.7, 6.4, Math.PI, 0, true],
            ]
        : chunkData.cz === -2
          ? [
              [4.1, 15.8, Math.PI, 2, false],
              [13.7, 15.8, 0, 1, true],
              [20.1, 6.4, 0, 3, false],
            ]
          : [];
    const wheelGeo = getL3999WheelGeo();
    const rimGeo = getL3999RimGeo();
    const brakeGeo = getL3999BrakeDiscGeo();
    const bodyGeo = getL3999SedanBodyGeo();
    const glassGeo = getL3999SedanGlassGeo();
    for (const [lx, lz, cry, ci, isSuv] of carSlots) {
      const carMat = s.l3999CarMats[(ci + Math.abs(chunkData.cx + chunkData.cz)) % s.l3999CarMats.length];
      const wx = ox + lx;
      const wz = oz + lz;
      const cosC = Math.cos(cry);
      const sinC = Math.sin(cry);
      const toCarW = (cx0, cz0) => [wx + cx0 * cosC + cz0 * sinC, wz - cx0 * sinC + cz0 * cosC];
      // Deep grounded underbody contact AO + tight bumper/sill skirt shadow + 4 tire AO ovals
      pBatch.add(SHARED_GEOS.plane, s.l3999ContactAoMat, { x: wx, y: -0.068, z: wz, rx: -Math.PI / 2, ry: cry, sx: isSuv ? 3.05 : 2.75, sy: 5.55 });
      pBatch.add(SHARED_GEOS.plane, s.l3999ContactAoMat, { x: wx, y: -0.065, z: wz, rx: -Math.PI / 2, ry: cry, sx: isSuv ? 2.38 : 2.14, sy: 4.72 });
      pBatch.add(SHARED_GEOS.plane, s.l3999ContactAoMat, { x: wx, y: -0.063, z: wz, rx: -Math.PI / 2, ry: cry, sx: isSuv ? 1.98 : 1.78, sy: 4.48 });
      for (const [tx, tz] of [[-0.88, -1.38], [0.88, -1.38], [-0.88, 1.38], [0.88, 1.38]]) {
        const [ttx, ttz] = toCarW(tx, tz);
        pBatch.add(SHARED_GEOS.plane, s.l3999ContactAoMat, { x: ttx, y: -0.061, z: ttz, rx: -Math.PI / 2, ry: cry, sx: 0.88, sy: 1.18 });
      }
      if (l3999GlbCache?.sedan || l3999GlbCache?.suv) {
        // Low chamfered concrete parking wheel-stop anchoring each occupied bay neatly inside white stripes
        const stopX = wx;
        const stopZ = wz + (lz > 10 ? 2.15 : -2.15);
        pBatch.add(getSharedBoxGeo(1.75, 0.11, 0.16, 1.0), s.l3999TreeCurbMat, { x: stopX, y: -0.025, z: stopZ, receiveShadow: true });
        const carObj = cloneL3999Sedan(carMat, s, isSuv);
        carObj.position.set(wx, -0.078, wz);
        carObj.rotation.y = cry;
        group.add(carObj);
        continue;
      }
      // Multi-station lofted sedan shell (castShadow!) + watertight reflective tapered greenhouse glass (ZERO protruding wing boxes!)
      pBatch.add(bodyGeo, carMat, { x: wx, y: -0.05, z: wz, ry: cry, castShadow: true, receiveShadow: true });
      pBatch.add(glassGeo, s.l3999CarGlassMat, { x: wx, y: -0.05, z: wz, ry: cry });
      // Subtle high-mount LED brake strip tucked cleanly at top edge of rear window
      const [hmsX, hmsZ] = toCarW(0, -0.82);
      pBatch.add(SHARED_GEOS.box, s.l3999CarTaillightMat, { x: hmsX, y: 1.21, z: hmsZ, ry: cry, sx: 0.34, sy: 0.025, sz: 0.03 });
      // Slim flush B-pillar + exact vertex-baked body-colored A/C pillars (ZERO Euler horn bugs!)
      const [bpX, bpZ] = toCarW(0, -0.08);
      pBatch.add(SHARED_GEOS.box, s.l3999CarTrimMat, { x: bpX, y: 1.03, z: bpZ, ry: cry, sx: 1.66, sy: 0.34, sz: 0.065 });
      pBatch.add(getL3999SedanPillarsGeo(), carMat, { x: wx, y: -0.05, z: wz, ry: cry });
      for (const sxOff of [-0.91, 0.91]) {
        const [rkX, rkZ] = toCarW(sxOff, 0.0);
        pBatch.add(SHARED_GEOS.box, s.l3999CarTrimMat, { x: rkX, y: 0.20, z: rkZ, ry: cry, sx: 0.03, sy: 0.05, sz: 1.98 });
        // Hairline door seam reveals
        for (const seamZ of [0.54, -0.08, -0.78]) {
          const [smX, smZ] = toCarW(sxOff * 1.018, seamZ);
          pBatch.add(SHARED_GEOS.box, s.l3999CarTrimMat, { x: smX, y: 0.51, z: smZ, ry: cry, sx: 0.006, sy: 0.54, sz: 0.008 });
        }
        // Dual flush body-color pull door handles (front & rear)
        for (const hzOff of [0.14, -0.56]) {
          const [dhX, dhZ] = toCarW(sxOff * 1.028, hzOff);
          pBatch.add(SHARED_GEOS.box, s.l3999CarTrimMat, { x: dhX, y: 0.68, z: dhZ, ry: cry, sx: 0.016, sy: 0.044, sz: 0.15 });
          pBatch.add(SHARED_GEOS.box, s.l3999CarChromeMat, { x: dhX + (sxOff > 0 ? 0.01 : -0.01) * cosC, y: 0.68, z: dhZ - (sxOff > 0 ? 0.01 : -0.01) * sinC, ry: cry, sx: 0.014, sy: 0.024, sz: 0.12 });
        }
        // Sculpted side mirror on angled black stalk
        const [stX, stZ] = toCarW(sxOff * 0.96, 0.70);
        const [mmX, mmZ] = toCarW(sxOff * 1.08, 0.67);
        pBatch.add(SHARED_GEOS.box, s.l3999CarTrimMat, { x: stX, y: 0.85, z: stZ, ry: cry, sx: 0.14, sy: 0.032, sz: 0.04 });
        pBatch.add(SHARED_GEOS.box, carMat, { x: mmX, y: 0.87, z: mmZ, ry: cry, sx: 0.17, sy: 0.088, sz: 0.12 });
      }
      // 4 rounded-sidewall Lathe tires + dark brake discs + 5-spoke concave alloy rims + wheel wells + tight wheel AO ovals
      const archGeo = getL3999WheelArchGeo();
      for (const [tx, tz] of [[-0.86, -1.26], [0.86, -1.26], [-0.86, 1.26], [0.86, 1.26]]) {
        const [ttx, ttz] = toCarW(tx, tz);
        pBatch.add(SHARED_GEOS.plane, s.l3999ContactAoMat, { x: ttx, y: -0.064, z: ttz, rx: -Math.PI / 2, ry: cry, sx: 0.74, sy: 1.02 });
        pBatch.add(archGeo, s.l3999CarTrimMat, { x: ttx + (tx > 0 ? 0.02 : -0.02) * cosC, y: 0.25, z: ttz - (tx > 0 ? 0.02 : -0.02) * sinC, ry: cry });
        pBatch.add(wheelGeo, s.tireMat, { x: ttx, y: 0.24, z: ttz, ry: cry });
        pBatch.add(brakeGeo, s.l3999CarTrimMat, { x: ttx, y: 0.24, z: ttz, ry: cry });
        pBatch.add(rimGeo, s.l3999CarAlloyMat, { x: ttx + (tx > 0 ? 0.015 : -0.015) * cosC, y: 0.24, z: ttz - (tx > 0 ? 0.015 : -0.015) * sinC, ry: cry });
      }
      // Flush front grille + headlights
      const [gxF, gzF] = toCarW(0, 2.04);
      pBatch.add(SHARED_GEOS.box, s.l3999CarTrimMat, { x: gxF, y: 0.36, z: gzF, ry: cry, sx: 0.86, sy: 0.13, sz: 0.07 });
      pBatch.add(SHARED_GEOS.box, s.l3999CarChromeMat, { x: gxF + 0.025 * sinC, y: 0.39, z: gzF + 0.025 * cosC, ry: cry, sx: 0.80, sy: 0.022, sz: 0.03 });
      // Rear flush license plate recess, crisp white PARADISE 399-LMT plate, chrome trunk bar, tucked diffuser & twin exhaust tips!
      const [lpX, lpZ] = toCarW(0, -1.97);
      pBatch.add(SHARED_GEOS.box, s.l3999CarTrimMat, { x: lpX, y: 0.43, z: lpZ, ry: cry, sx: 0.46, sy: 0.20, sz: 0.14 });
      pBatch.add(SHARED_GEOS.box, s.l3999CarPlateMat, { x: lpX - 0.068 * sinC, y: 0.43, z: lpZ - 0.068 * cosC, ry: cry, sx: 0.36, sy: 0.16, sz: 0.03 });
      const [cbX, cbZ] = toCarW(0, -1.96);
      pBatch.add(SHARED_GEOS.box, s.l3999CarChromeMat, { x: cbX, y: 0.56, z: cbZ, ry: cry, sx: 0.72, sy: 0.024, sz: 0.11 });
      const [dfX, dfZ] = toCarW(0, -1.98);
      pBatch.add(SHARED_GEOS.box, s.l3999CarTrimMat, { x: dfX, y: 0.21, z: dfZ, ry: cry, sx: 1.24, sy: 0.075, sz: 0.14 });
      for (const exOff of [-0.40, 0.40]) {
        const [exX, exZ] = toCarW(exOff, -2.06);
        pBatch.add(getSharedPipeGeometry(0.03, 0.09, 10), s.l3999CarChromeMat, { x: exX, y: 0.20, z: exZ, rx: Math.PI / 2, ry: cry });
      }
      // Dual front windshield wipers
      for (const wpOff of [-0.32, 0.22]) {
        const [wx0, wz0] = toCarW(wpOff, 0.89);
        pBatch.add(SHARED_GEOS.box, s.tireMat, { x: wx0, y: 0.85, z: wz0, ry: cry, rz: 0.12, sx: 0.44, sy: 0.022, sz: 0.026 });
      }
      // Beveled flush headlight & wraparound ruby/amber/white taillight housings
      for (const lxOff of [-0.52, 0.52]) {
        const [hx, hz] = toCarW(lxOff, 1.96);
        pBatch.add(SHARED_GEOS.box, s.l3999CarTrimMat, { x: hx, y: 0.45, z: hz, ry: cry, sx: 0.42, sy: 0.125, sz: 0.14 });
        pBatch.add(SHARED_GEOS.box, s.l3999CarHeadlightMat, { x: hx + 0.055 * sinC, y: 0.45, z: hz + 0.055 * cosC, ry: cry, sx: 0.35, sy: 0.085, sz: 0.07 });
        const [rx, rz] = toCarW(lxOff, -1.94);
        pBatch.add(SHARED_GEOS.box, s.l3999CarTrimMat, { x: rx, y: 0.55, z: rz, ry: cry, sx: 0.46, sy: 0.135, sz: 0.18 });
        pBatch.add(SHARED_GEOS.box, s.l3999CarTaillightLensMat, { x: rx - 0.068 * sinC, y: 0.55, z: rz - 0.068 * cosC, ry: cry, sx: 0.40, sy: 0.10, sz: 0.08 });
      }
    }
    // Architectural parking lot streetlamps: slimmer chamfered concrete plinth + bolted flange + tapered 2-stage pole + cutoff shoebox LED head!
    const lampArmGeo = getL3999LampArmGeo();
    for (const [lx, lz] of [[3.2, 11.2], [20.8, 11.2]]) {
      const wx = ox + lx;
      const wz = oz + lz;
      // Tight dark contact AO + small concrete curb collar hugging streetlamp plinth
      pBatch.add(SHARED_GEOS.plane, s.l3999ContactAoMat, { x: wx, y: -0.068, z: wz, rx: -Math.PI / 2, sx: 1.75, sy: 1.75 });
      pBatch.add(getSharedPipeGeometry(0.34, 0.045, 16), s.l3999TreeCurbMat, { x: wx, y: -0.056, z: wz, receiveShadow: true });
      // Subtle fixture glow halo tight around lens (7.3m commercial streetlamp height!)
      const lampHalo = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: createGlowSpriteTexture("#ffd08e"),
          transparent: true,
          opacity: 0.34,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      lampHalo.position.set(wx, 7.05, wz + 1.26);
      lampHalo.scale.set(2.1, 1.5, 1);
      group.add(lampHalo);
      // Physically aligned wide Type-III cutoff pool directly beneath luminaire head (plinth stays grounded w/ dark contact AO!)
      pBatch.add(SHARED_GEOS.plane, s.l3999LampPoolMat, { x: wx, y: -0.062, z: wz + 2.08, rx: -Math.PI / 2, sx: 8.8, sy: 7.6 });
      if (l3999GlbCache?.streetlamp) {
        const lampObj = cloneL3999Streetlamp();
        lampObj.position.set(wx, -0.08, wz);
        group.add(lampObj);
        continue;
      }
      pBatch.add(getSharedPipeGeometry(0.22, 0.58, 14), s.l3999TreeCurbMat, { x: wx, y: 0.21, z: wz, castShadow: true });
      pBatch.add(getSharedPipeGeometry(0.19, 0.055, 14), s.l3999TreeCurbMat, { x: wx, y: 0.52, z: wz });
      pBatch.add(getSharedBoxGeo(0.28, 0.04, 0.28, 1.0), s.l3999LampPoleMat, { x: wx, y: 0.57, z: wz });
      for (const [bx, bz] of [[-0.095, -0.095], [0.095, -0.095], [-0.095, 0.095], [0.095, 0.095]]) {
        pBatch.add(getSharedPipeGeometry(0.016, 0.036, 6), s.rimMat, { x: wx + bx, y: 0.61, z: wz + bz });
      }
      // Tapered 2-stage metallic pole + collar ring
      pBatch.add(getSharedPipeGeometry(0.068, 2.8, 12), s.l3999LampPoleMat, { x: wx, y: 1.98, z: wz, castShadow: true });
      pBatch.add(getSharedPipeGeometry(0.076, 0.08, 12), s.l3999CarTrimMat, { x: wx, y: 3.38, z: wz });
      pBatch.add(getSharedPipeGeometry(0.052, 2.65, 12), s.l3999LampPoleMat, { x: wx, y: 4.70, z: wz, castShadow: true });
      pBatch.add(lampArmGeo, s.l3999LampPoleMat, { x: wx, y: 0, z: wz });
      // Multi-part beveled cutoff shoebox luminaire + cooling fins + recessed 2x3 LED lens grid
      pBatch.add(SHARED_GEOS.box, s.l3999LampPoleMat, { x: wx, y: 6.09, z: wz + 1.15, sx: 0.58, sy: 0.09, sz: 0.74 });
      pBatch.add(SHARED_GEOS.box, s.l3999CarTrimMat, { x: wx, y: 6.01, z: wz + 1.15, sx: 0.54, sy: 0.065, sz: 0.70 });
      for (const lxC of [-0.12, 0.12]) {
        for (const lzC of [-0.18, 0.0, 0.18]) {
          pBatch.add(SHARED_GEOS.box, s.l3999CarHeadlightMat, { x: wx + lxC, y: 5.972, z: wz + 1.15 + lzC, sx: 0.14, sy: 0.018, sz: 0.13 });
        }
      }
      // Subtle fixture glow halo tight around lens (fallback)
      const lampHaloFb = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: createGlowSpriteTexture("#ffd08e"),
          transparent: true,
          opacity: 0.28,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      lampHaloFb.position.set(wx, 5.90, wz + 1.12);
      lampHaloFb.scale.set(1.85, 1.35, 1);
      group.add(lampHaloFb);
      // Physically aligned warm amber cutoff pool strictly beneath the glowing luminaire head (base plinth stays dark!)
      pBatch.add(SHARED_GEOS.plane, s.l3999LampPoolMat, { x: wx, y: -0.062, z: wz + 2.35, rx: -Math.PI / 2, sx: 5.4, sy: 4.8 });
    }
    // Organic multi-variant street trees pulled well forward from glass wall (ZERO interior leaf clipping!)
    const treeCoords =
      chunkData.cz === -1
        ? (Math.abs(chunkData.cx) >= 1 ? [[5.6, 21.15], [18.8, 21.15], [12.0, 2.2]] : [[3.8, 21.15], [21.0, 21.15]])
        : [[1.8, 11.2]];
    const clusterGeo = getL3999TreeClusterGeo();
    for (let ti = 0; ti < treeCoords.length; ti += 1) {
      const [tx, tz] = treeCoords[ti];
      const wx = ox + tx;
      const wz = oz + tz;
      const onCurb = chunkData.cz === -1 && tz > 20.5;
      const baseY = onCurb ? 0.08 : -0.08;
      const tSeed = Math.abs(chunkData.cx * 29 + chunkData.cz * 43 + ti * 19 + 11);
      const tVariant = (Math.abs(chunkData.cx) + ti + (chunkData.cz === -1 ? 0 : 2)) % 3;
      const tYaw = ((tSeed * 2.71 + ti * 2.61 + Math.abs(chunkData.cx) * 1.37) % (Math.PI * 2));
      const tScale = 0.80 + ((tSeed * 3 + ti * 2) % 5) * 0.105;
      // Flush embedded soil pit + contact AO + Blender 3D cast-iron radial grate + Blender organic tree!
      pBatch.add(SHARED_GEOS.plane, s.l3999ContactAoMat, { x: wx + 0.15, y: baseY + 0.008, z: wz + 0.25, rx: -Math.PI / 2, sx: 3.1 * tScale, sy: 3.1 * tScale });
      pBatch.add(getSharedBoxGeo(1.10, 0.018, 1.10, 1.0), s.l3999TreePitDarkMat, { x: wx, y: baseY + 0.009, z: wz });
      pBatch.add(SHARED_GEOS.plane, s.l3999ContactAoMat, { x: wx, y: baseY + 0.038, z: wz, rx: -Math.PI / 2, sx: 0.72 * tScale, sy: 0.72 * tScale });
      if (l3999GlbCache?.trees?.length && l3999GlbCache?.treeGrate) {
        const grObj = cloneL3999TreeGrate();
        grObj.position.set(wx, baseY + 0.002, wz);
        group.add(grObj);
        const trObj = cloneL3999Tree(tVariant, s);
        trObj.position.set(wx, baseY + 0.005, wz);
        trObj.rotation.set(
          (((tSeed * 7) % 5) - 2) * 0.012,
          tYaw,
          (((tSeed * 13) % 5) - 2) * 0.014
        );
        const tsX = tScale * (0.93 + ((tSeed * 3) % 4) * 0.055);
        const tsY = tScale * (0.92 + ((tVariant + tSeed) % 4) * 0.065);
        const tsZ = tScale * (0.93 + ((tSeed * 5) % 4) * 0.055);
        trObj.scale.set(tsX, tsY, tsZ);
        group.add(trObj);
        continue;
      }
      pBatch.add(getSharedBoxGeo(1.42, 0.025, 1.42, 1.0), s.l3999TreeCurbMat, { x: wx, y: baseY + 0.012, z: wz, receiveShadow: true });
      pBatch.add(getSharedBoxGeo(1.26, 0.018, 1.26, 1.0), s.l3999TreePitDarkMat, { x: wx, y: baseY + 0.018, z: wz });
      pBatch.add(getSharedBoxGeo(1.24, 0.022, 1.24, 1.0), s.l3999TreeGrateMat, { x: wx, y: baseY + 0.026, z: wz, receiveShadow: true });
      pBatch.add(SHARED_GEOS.plane, s.l3999ContactAoMat, { x: wx, y: baseY + 0.038, z: wz, rx: -Math.PI / 2, sx: 0.72 * tScale, sy: 0.72 * tScale });
      pBatch.add(getL3999TreeTrunkGeo(), s.l3999TreeBarkMat, { x: wx, y: baseY + 0.02, z: wz, ry: tYaw, sx: tScale * (0.95 + tVariant * 0.06), sy: tScale, sz: tScale * (0.95 + (2 - tVariant) * 0.06), castShadow: true, receiveShadow: true });
      // 4 organic curved TubeGeometry branches (3 unique skeletons eliminate clone silhouettes!)
      for (let li = 0; li < 4; li += 1) {
        pBatch.add(getL3999CurvedBranchGeo(tVariant, li), s.l3999TreeBarkMat, {
          x: wx,
          y: baseY + 0.02,
          z: wz,
          ry: tYaw,
          sx: tScale,
          sy: tScale,
          sz: tScale,
          castShadow: true,
        });
      }
      // 26 lush overlapping rounded canopy clusters filling inner crown smoothly (kills broccoli/Y-fork gaps!)
      for (let ci = 0; ci < 26; ci += 1) {
        const ca = tYaw + ci * 2.39996;
        const ring = ci < 5 ? 0 : ci < 14 ? 1 : 2;
        const jitter = ((tSeed + ci * 7) % 10) * 0.028 - 0.14;
        const rad = (ring === 0 ? 0.24 : ring === 1 ? 0.68 : 1.05 + jitter) * tScale;
        const cyOff = (ring === 0 ? 3.92 : ring === 1 ? 3.45 + jitter : 2.98 + ((ci + tVariant) % 4) * 0.22) * tScale;
        const cardS = (ring === 0 ? 1.15 : ring === 1 ? 1.05 : 0.88 + (ci % 3) * 0.12) * tScale;
        pBatch.add(clusterGeo, s.l3999TreeLeafCardMat, {
          x: wx + Math.cos(ca) * rad,
          y: baseY + cyOff,
          z: wz + Math.sin(ca) * rad,
          ry: ca + tVariant * 0.95 + jitter,
          rx: -0.22 + (ci % 5) * 0.11,
          sx: cardS,
          sy: cardS * (0.92 + (tVariant % 2) * 0.1),
          sz: cardS,
          castShadow: true,
        });
      }
    }
    // Low 1-2 story suburban commercial retail / roadside plaza buildings (File:Level 3999.jpg wide golden-hour sky!)
    if (chunkData.cz === -2) {
      // Continuous sidewalk + curb buffer separating asphalt from retail storefronts (no walls stabbing asphalt!)
      pBatch.add(getSharedBoxGeo(CHUNK_WORLD_SIZE + 0.4, 0.34, 3.2, 2.0), s.sidewalkMat, { x: ox + 12.0, y: 0.08, z: oz - 14.5 });
      const bSpecs =
        chunkData.cx === 0
          ? [[12.0, -21.0, 0, 1.0, 1.0]]
          : chunkData.cx === -1
            ? [[9.0, -22.5, 2, 1.0, 1.05]]
            : chunkData.cx < -1
              ? [[10.5, -24.0, 1, 0.95, 0.92]]
              : chunkData.cx === 1
                ? [[14.5, -22.0, 1, 0.92, 0.96]]
                : [[12.5, -23.0, 2, 1.05, 1.0]];
      for (let bi = 0; bi < bSpecs.length; bi += 1) {
        const [bx, bz, sKind, scXZ, scY] = bSpecs[bi];
        const skyObj = cloneL3999Skyline(sKind);
        if (skyObj) {
          skyObj.position.set(ox + bx, -0.08, oz + bz);
          skyObj.scale.set(scXZ, scY, scXZ);
          group.add(skyObj);
        }
      }
      // Subtle low manicured hedge berm bordering parking lot curb + scattered organic distant trees (NO flat black wall!)
      pBatch.add(getSharedBoxGeo(CHUNK_WORLD_SIZE, 0.68, 1.0, 2.0), s.l178eShrubMat || s.l3999TreePitDarkMat, { x: ox + 12.0, y: 0.24, z: oz - 12.8 });
      if (l3999GlbCache?.trees?.length) {
        const gapTrees = [
          [2.2, -26.5, 1.35],
          [11.5, -31.0, 1.55],
          [22.4, -27.0, 1.42],
        ];
        for (let gi = 0; gi < gapTrees.length; gi += 1) {
          const [gx, gz, gs] = gapTrees[gi];
          const gTree = cloneL3999Tree((Math.abs(chunkData.cx) + gi) % 3, s);
          gTree.position.set(ox + gx, -0.08, oz + gz);
          gTree.rotation.y = ((Math.abs(chunkData.cx) * 1.9 + gi * 2.3) % (Math.PI * 2));
          gTree.scale.set(gs * 1.15, gs, gs * 1.10);
          group.add(gTree);
        }
      }
    }
    // Gentle distant low-rise commercial wings & organic flanking trees east/west (open sunset horizon!)
    if (chunkData.cx === -2 || chunkData.cx === 2) {
      const sideSign = chunkData.cx < 0 ? -1 : 1;
      const sxOut = ox + (sideSign < 0 ? -16.0 : 40.0);
      const flank = cloneL3999Skyline(sideSign < 0 ? 0 : 2);
      if (flank) {
        flank.position.set(sxOut, -0.08, oz + 12.0);
        flank.rotation.y = Math.PI * 0.5;
        flank.scale.set(1.15, 0.95, 1.0);
        group.add(flank);
      }
      if (l3999GlbCache?.trees?.length) {
        for (let fi = 0; fi < 2; fi += 1) {
          const fTree = cloneL3999Tree((fi + (sideSign < 0 ? 0 : 1)) % 3, s);
          fTree.position.set(sxOut + sideSign * 11.5, -0.08, oz + (fi === 0 ? 2.0 : 21.0));
          fTree.rotation.y = fi * 2.2 + sideSign;
          fTree.scale.set(1.5, 1.32, 1.45);
          group.add(fTree);
        }
      }
    }
    pBatch.flushTo(group);
    scene.add(group);
    chunkMeshes.set(chunkData.key, group);
    return group;
  }
  if (chunkData.isSkyVoid || (chunkData.levelId === "level_188" && chunkData.areaId === "outer_edifice_void")) {
    return group;
  }
  const batch = new ChunkInstanceBatcher();

  const h = levelData.environment.ceilingHeight;
  const originX = chunkData.cx * CHUNK_WORLD_SIZE;
  const originZ = chunkData.cz * CHUNK_WORLD_SIZE;
  const centerX = originX + CHUNK_WORLD_SIZE * 0.5;
  const centerZ = originZ + CHUNK_WORLD_SIZE * 0.5;
  const hasHubArch =
    chunkData.levelId === "the_hub" &&
    chunkData.props.some((p) => p.kind === "TUNNEL_ARCH");

  // Floor & Solid 3D Architectural Ceiling Slabs
  if (chunkData.levelId === "level_178_eta") {
    // Traditional Kyoto machiya raised floor (y=0.0m) sliced around sunken courtyard & doma (-0.46m)
    const cutouts = (chunkData.subZones || []).filter((z) => z.kind === "courtyard" || z.kind === "doma");
    const dedupSorted = (vals) => {
      vals.sort((a, b) => a - b);
      const out = [];
      for (const v of vals) {
        const clamped = Math.max(originX - 0.01, Math.min(originX + CHUNK_WORLD_SIZE + 0.01, v));
        if (out.length === 0 || Math.abs(out[out.length - 1] - clamped) > 0.02) {
          out.push(clamped);
        }
      }
      return out;
    };
    const dedupSortedZ = (vals) => {
      vals.sort((a, b) => a - b);
      const out = [];
      for (const v of vals) {
        const clamped = Math.max(originZ - 0.01, Math.min(originZ + CHUNK_WORLD_SIZE + 0.01, v));
        if (out.length === 0 || Math.abs(out[out.length - 1] - clamped) > 0.02) {
          out.push(clamped);
        }
      }
      return out;
    };
    const xs = dedupSorted([originX, originX + CHUNK_WORLD_SIZE, ...cutouts.flatMap((c) => [c.minX, c.maxX])]);
    const zs = dedupSortedZ([originZ, originZ + CHUNK_WORLD_SIZE, ...cutouts.flatMap((c) => [c.minZ, c.maxZ])]);
    for (let xi = 0; xi < xs.length - 1; xi += 1) {
      for (let zi = 0; zi < zs.length - 1; zi += 1) {
        const x0 = xs[xi];
        const x1 = xs[xi + 1];
        const z0 = zs[zi];
        const z1 = zs[zi + 1];
        const sw = x1 - x0;
        const sd = z1 - z0;
        if (sw <= 0.05 || sd <= 0.05) continue;
        const mx = (x0 + x1) * 0.5;
        const mz = (z0 + z1) * 0.5;
        const inCutout = cutouts.some((c) => mx >= c.minX && mx <= c.maxX && mz >= c.minZ && mz <= c.maxZ);
        if (!inCutout) {
          batch.add(getSharedBoxGeo(sw, 0.08, sd, 3.0), mats.floor, {
            x: mx,
            y: -0.04,
            z: mz,
            receiveShadow: true,
          });
        }
      }
    }
    for (const c of cutouts) {
      const cW = c.maxX - c.minX;
      const cD = c.maxZ - c.minZ;
      const cCx = (c.minX + c.maxX) * 0.5;
      const cCz = (c.minZ + c.maxZ) * 0.5;
      const fy = c.floorY ?? -0.46;
      batch.add(getSharedBoxGeo(cW, 0.08, cD, 2.5), s.l178eDomaMat, {
        x: cCx,
        y: fy - 0.04,
        z: cCz,
        receiveShadow: true,
      });
      // Recessed dark foundation skirting (en-no-shita) & timber sill around sunken zone perimeter
      for (const [fx, fz, fw, fd] of [
        [cCx, c.minZ - 0.03, cW + 0.08, 0.06],
        [cCx, c.maxZ + 0.03, cW + 0.08, 0.06],
        [c.minX - 0.03, cCz, 0.06, cD],
        [c.maxX + 0.03, cCz, 0.06, cD],
      ]) {
        batch.add(SHARED_GEOS.box, s.l178eUndercroftMat, {
          x: fx,
          y: -0.25,
          z: fz,
          sx: fw,
          sy: 0.42,
          sz: fd,
        });
        batch.add(SHARED_GEOS.box, s.woodMat, {
          x: fx,
          y: -0.045,
          z: fz,
          sx: fw + 0.02,
          sy: 0.09,
          sz: fd + 0.02,
        });
      }
    }
  } else if (chunkData.levelId === "level_37") {
    // True 3D recessed floor cutouts around every sunken_basin & deep abyss pit (no flat y=0 floor blocking depth!)
    const rectCutouts = [];
    for (const sz of chunkData.subZones || []) {
      if (sz.kind === "sunken_basin") {
        rectCutouts.push({ minX: sz.minX, maxX: sz.maxX, minZ: sz.minZ, maxZ: sz.maxZ, floorY: sz.floorY ?? -0.55, kind: "basin" });
      }
    }
    for (const pit of chunkData.props || []) {
      if (pit.kind === "L37_DEEP_PIT") {
        const pitR = pit.r || 1.88;
        rectCutouts.push({ minX: pit.x - pitR, maxX: pit.x + pitR, minZ: pit.z - pitR, maxZ: pit.z + pitR, floorY: -(pit.depth || 4.2), kind: "pit", cx: pit.x, cz: pit.z, r: pitR });
      }
    }
    const dedup = (vals, minB, maxB) => {
      vals.sort((a, b) => a - b);
      const out = [];
      for (const v of vals) {
        const cl = Math.max(minB, Math.min(maxB, v));
        if (out.length === 0 || Math.abs(out[out.length - 1] - cl) > 0.02) out.push(cl);
      }
      return out;
    };
    const xs = dedup([originX, originX + CHUNK_WORLD_SIZE, ...rectCutouts.flatMap((c) => [c.minX, c.maxX])], originX, originX + CHUNK_WORLD_SIZE);
    const zs = dedup([originZ, originZ + CHUNK_WORLD_SIZE, ...rectCutouts.flatMap((c) => [c.minZ, c.maxZ])], originZ, originZ + CHUNK_WORLD_SIZE);
    for (let xi = 0; xi < xs.length - 1; xi += 1) {
      for (let zi = 0; zi < zs.length - 1; zi += 1) {
        const x0 = xs[xi];
        const x1 = xs[xi + 1];
        const z0 = zs[zi];
        const z1 = zs[zi + 1];
        const sw = x1 - x0;
        const sd = z1 - z0;
        if (sw <= 0.04 || sd <= 0.04) continue;
        const mx = (x0 + x1) * 0.5;
        const mz = (z0 + z1) * 0.5;
        const inCut = rectCutouts.some((c) => mx >= c.minX && mx <= c.maxX && mz >= c.minZ && mz <= c.maxZ);
        if (!inCut) {
          batch.add(getSharedBoxGeo(sw, 0.08, sd, L37_TILE_SIZE), mats.floor, { x: mx, y: -0.04, z: mz, receiveShadow: true });
          if (s.l37CausticsMat) {
            batch.add(SHARED_GEOS.plane, s.l37CausticsMat, { x: mx, y: 0.012, z: mz, rx: -Math.PI / 2, sx: sw, sy: sd });
          }
          if (s.l37CausticsMatB) {
            batch.add(SHARED_GEOS.plane, s.l37CausticsMatB, { x: mx, y: 0.018, z: mz, rx: -Math.PI / 2, sx: sw, sy: sd });
          }
        }
      }
    }
    // Fill flat corners outside circular abyss pit rim so square cutout has zero gap at y=0
    for (const c of rectCutouts) {
      if (c.kind === "pit") {
        const pr = c.r || 1.88;
        const sqShape = new THREE.Shape();
        sqShape.moveTo(-pr, -pr);
        sqShape.lineTo(pr, -pr);
        sqShape.lineTo(pr, pr);
        sqShape.lineTo(-pr, pr);
        sqShape.closePath();
        const pitHole = new THREE.Path();
        pitHole.absarc(0, 0, Math.max(0.5, pr - 0.06), 0, Math.PI * 2, true);
        sqShape.holes.push(pitHole);
        const capGeo = new THREE.ShapeGeometry(sqShape, 28);
        capGeo.rotateX(-Math.PI / 2);
        const capUv = capGeo.attributes.uv;
        for (let ui = 0; ui < capUv.count; ui += 1) {
          capUv.setXY(ui, capUv.getX(ui) / L37_TILE_SIZE, capUv.getY(ui) / L37_TILE_SIZE);
        }
        capUv.needsUpdate = true;
        const capMesh = new THREE.Mesh(capGeo, s.tileL37Mat);
        capMesh.position.set(c.cx, 0.002, c.cz);
        capMesh.receiveShadow = true;
        group.add(capMesh);
      }
    }
  } else if (chunkData.levelId === "level_3999" && chunkData.subZones?.some((z) => z.kind === "neon_pool")) {
    // True 3D floor cutout around recessed Neon Natatorium pool basin (zero Z-fighting!)
    const poolZone = chunkData.subZones.find((z) => z.kind === "neon_pool");
    const cMinX = originX;
    const cMaxX = originX + CHUNK_WORLD_SIZE;
    const cMinZ = originZ;
    const cMaxZ = originZ + CHUNK_WORLD_SIZE;
    for (const [x0, x1, z0, z1] of [
      [cMinX, cMaxX, cMinZ, poolZone.minZ],
      [cMinX, cMaxX, poolZone.maxZ, cMaxZ],
      [cMinX, poolZone.minX, poolZone.minZ, poolZone.maxZ],
      [poolZone.maxX, cMaxX, poolZone.minZ, poolZone.maxZ],
    ]) {
      const sw = x1 - x0;
      const sd = z1 - z0;
      if (sw <= 0.04 || sd <= 0.04) continue;
      batch.add(getSharedBoxGeo(sw, 0.08, sd, 3.0), mats.floor, {
        x: (x0 + x1) * 0.5,
        y: -0.04,
        z: (z0 + z1) * 0.5,
        receiveShadow: true,
      });
    }
  } else {
    const floorMesh = new THREE.Mesh(SHARED_GEOS.plane, mats.floor);
    floorMesh.scale.set(CHUNK_WORLD_SIZE, CHUNK_WORLD_SIZE, 1);
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.position.set(centerX, 0, centerZ);
    floorMesh.receiveShadow = true;
    group.add(floorMesh);
  }

  const isOutdoor = Boolean(levelData.environment.isOutdoor);
  if (!hasHubArch && !isOutdoor) {
    const slabT = chunkData.levelId === "level_178_eta" ? 0.48 : 0.42;
    const wz = chunkData.subZones?.find(
      (z) => z.kind === "warehouse" || z.kind === "courtyard" || z.kind === "lightwell"
    );
    if (wz) {
      const cMinX = originX;
      const cMaxX = originX + CHUNK_WORLD_SIZE;
      const cMinZ = originZ;
      const cMaxZ = originZ + CHUNK_WORLD_SIZE;
      const strips = [
        [cMinX, cMaxX, cMinZ, wz.minZ],
        [cMinX, cMaxX, wz.maxZ, cMaxZ],
        [cMinX, wz.minX, wz.minZ, wz.maxZ],
        [wz.maxX, cMaxX, wz.minZ, wz.maxZ],
      ];
      for (const [x0, x1, z0, z1] of strips) {
        const sw = x1 - x0;
        const sd = z1 - z0;
        if (sw <= 0.05 || sd <= 0.05) continue;
        batch.add(getSharedBoxGeo(sw, slabT, sd, 3.0), mats.ceiling, {
          x: (x0 + x1) * 0.5,
          y: h + slabT * 0.5,
          z: (z0 + z1) * 0.5,
          receiveShadow: true,
        });
        if (wz.kind === "courtyard") {
          batch.add(getSharedBoxGeo(sw, 0.14, sd, 3.0), s.l11JpRoofMat, {
            x: (x0 + x1) * 0.5,
            y: h + slabT + 0.07,
            z: (z0 + z1) * 0.5,
            receiveShadow: true,
          });
        } else if (wz.kind === "lightwell") {
          batch.add(getSharedBoxGeo(sw, 0.12, sd, 3.0), s.gantryMat, {
            x: (x0 + x1) * 0.5,
            y: h + slabT + 0.06,
            z: (z0 + z1) * 0.5,
          });
        }
      }

      // Thick perimeter fascia & eaves framing around atrium / courtyard / lightwell cutout
      const wW = wz.maxX - wz.minX;
      const wD = wz.maxZ - wz.minZ;
      const wCx = (wz.minX + wz.maxX) * 0.5;
      const wCz = (wz.minZ + wz.maxZ) * 0.5;
      if (wz.kind === "courtyard") {
        for (const [fx, fz, fw, fd] of [
          [wCx, wz.minZ, wW + 0.3, 0.26],
          [wCx, wz.maxZ, wW + 0.3, 0.26],
          [wz.minX, wCz, 0.26, wD],
          [wz.maxX, wCz, 0.26, wD],
        ]) {
          batch.add(getSharedBoxGeo(fw, slabT + 0.14, fd, 1.5), s.woodMat, {
            x: fx,
            y: h + (slabT - 0.04) * 0.5,
            z: fz,
            castShadow: true,
          });
          batch.add(getSharedBoxGeo(fw + 0.16, 0.22, fd + 0.16, 2.0), s.l11JpRoofMat, {
            x: fx,
            y: h + slabT + 0.12,
            z: fz,
          });
        }
        // Projecting 0.85m kawara eaves & exposed keshō-daruki rafters around all 4 courtyard sides
        const eaveD = 0.85;
        const eavesRects = [
          [wCx, wz.minZ + eaveD * 0.45, wW + 0.4, eaveD, true],
          [wCx, wz.maxZ - eaveD * 0.45, wW + 0.4, eaveD, true],
          [wz.minX + eaveD * 0.45, wCz, eaveD, wD - eaveD * 0.8, false],
          [wz.maxX - eaveD * 0.45, wCz, eaveD, wD - eaveD * 0.8, false],
        ];
        for (const [ex, ez, ew, ed, isNS] of eavesRects) {
          if (ew > 0.2 && ed > 0.2) {
            batch.add(getSharedBoxGeo(ew, 0.24, ed, 2.0), s.l11JpRoofMat, {
              x: ex,
              y: h - 0.02,
              z: ez,
              castShadow: true,
            });
            // Purlin keta beam supporting eave overhang
            batch.add(SHARED_GEOS.box, s.woodMat, {
              x: ex,
              y: h - 0.21,
              z: ez,
              sx: isNS ? ew : 0.09,
              sy: 0.09,
              sz: isNS ? 0.09 : ed,
            });
            // Exposed keshō-daruki rafters spaced every 0.55m beneath the kawara eaves
            const rSpan = isNS ? ew : ed;
            const rCount = Math.max(3, Math.floor(rSpan / 0.55));
            for (let ri = 0; ri <= rCount; ri += 1) {
              const rOff = -rSpan * 0.48 + (rSpan * 0.96 * ri) / rCount;
              batch.add(SHARED_GEOS.box, s.woodMat, {
                x: isNS ? ex + rOff : ex,
                y: h - 0.16,
                z: isNS ? ez : ez + rOff,
                sx: isNS ? 0.065 : eaveD + 0.08,
                sy: 0.075,
                sz: isNS ? eaveD + 0.08 : 0.065,
              });
            }
          }
        }
      } else if (wz.kind === "warehouse") {
        for (const [fx, fz, fw, fd] of [
          [wCx, wz.minZ, wW + 0.4, 0.38],
          [wCx, wz.maxZ, wW + 0.4, 0.38],
          [wz.minX, wCz, 0.38, wD],
          [wz.maxX, wCz, 0.38, wD],
        ]) {
          batch.add(getSharedBoxGeo(fw, 0.52, fd, 2.5), mats.ceiling, {
            x: fx,
            y: h + 0.2,
            z: fz,
          });
        }
      } else if (wz.kind === "lightwell") {
        for (const [fx, fz, fw, fd] of [
          [wCx, wz.minZ, wW + 0.24, 0.24],
          [wCx, wz.maxZ, wW + 0.24, 0.24],
          [wz.minX, wCz, 0.24, wD],
          [wz.maxX, wCz, 0.24, wD],
        ]) {
          batch.add(getSharedBoxGeo(fw, slabT + 0.18, fd, 1.5), s.l4GlassFrameMat, {
            x: fx,
            y: h + slabT * 0.5,
            z: fz,
          });
          batch.add(SHARED_GEOS.box, s.neonColors[0], {
            x: fx,
            y: h - 0.13,
            z: fz,
            sx: Math.max(0.08, fw - 0.02),
            sy: 0.07,
            sz: Math.max(0.08, fd - 0.02),
          });
        }
      }
      } else {
        // Level 188 hotel wing chunks get 5 stacked floor slabs (0.16m thick at y=3.12, 6.32, 9.52, 12.72, 15.92) + 18.6m edifice roofline
        if (chunkData.levelId === "level_188" && !(chunkData.cx === 0 && chunkData.cz === 0)) {
          batch.add(getSharedBoxGeo(CHUNK_WORLD_SIZE, slabT, CHUNK_WORLD_SIZE, 3.0), mats.ceiling, {
            x: centerX,
            y: h + slabT * 0.5,
            z: centerZ,
            receiveShadow: true,
          });
          const cx188 = chunkData.cx;
          const cz188 = chunkData.cz;
          const slabEntries = [];
          const pushAllFloors = (lx0, lx1, lz0, lz1, floors = [0, 1, 2, 3, 4]) => {
            for (const fi of floors) slabEntries.push([lx0, lx1, lz0, lz1, fi]);
          };
          if (cx188 === 0 && cz188 === -1) pushAllFloors(0.0, 24.0, -8.4, -0.4);
          else if (cx188 === -1 && cz188 === 0) pushAllFloors(-8.4, -0.4, 0.0, 24.0);
          else if (cx188 === 1 && cz188 === 0) pushAllFloors(24.4, 32.4, 0.0, 24.0);
          else if (cx188 === 0 && cz188 === 1) {
            pushAllFloors(0.0, 24.0, 29.4, 32.4);
            // South rooms slab only on 3F..5F (1F is gallery podium, 2F roof is L188_GALLERY_DECK)
            pushAllFloors(0.0, 24.0, 24.4, 29.0, [2, 3, 4]);
          } else if (cx188 === -1 && cz188 === -1) {
            pushAllFloors(-8.4, 0.0, -8.4, -5.4);
            pushAllFloors(-8.4, -5.4, -5.4, 0.0);
          } else if (cx188 === 1 && cz188 === -1) {
            pushAllFloors(24.0, 32.4, -8.4, -5.4);
            pushAllFloors(29.4, 32.4, -5.4, 0.0);
          } else if (cx188 === -1 && cz188 === 1) {
            pushAllFloors(-8.4, 0.0, 29.4, 32.4);
            pushAllFloors(-8.4, -5.4, 24.0, 29.4);
          } else if (cx188 === 1 && cz188 === 1) {
            // Leave stairwell shaft [24.4..29.4, 24.4..29.0] open between floors; L188_STAIRWELL draws its landings & 5F roof
            pushAllFloors(24.0, 32.4, 29.4, 32.4);
            pushAllFloors(29.4, 32.4, 24.0, 29.4);
          }
          for (const [lx0, lx1, lz0, lz1, fi] of slabEntries) {
            const slabY = (fi + 1) * 3.2 - 0.08;
            batch.add(getSharedBoxGeo(lx1 - lx0, 0.16, lz1 - lz0, 3.0), s.outletMat, {
              x: (lx0 + lx1) * 0.5,
              y: slabY,
              z: (lz0 + lz1) * 0.5,
              receiveShadow: true,
            });
          }
        } else if (chunkData.levelId === "level_37" && chunkData.props?.some((p) => p.kind === "L37_SPIRAL_STAIR")) {
          // Real circular ceiling hole directly above L37_SPIRAL_STAIR (exact Level-37-1.gif composition!)
          const sp = chunkData.props.find((p) => p.kind === "L37_SPIRAL_STAIR");
          const holeR = 1.66;
          const ceilShape = new THREE.Shape();
          ceilShape.moveTo(-CHUNK_WORLD_SIZE * 0.5, -CHUNK_WORLD_SIZE * 0.5);
          ceilShape.lineTo(CHUNK_WORLD_SIZE * 0.5, -CHUNK_WORLD_SIZE * 0.5);
          ceilShape.lineTo(CHUNK_WORLD_SIZE * 0.5, CHUNK_WORLD_SIZE * 0.5);
          ceilShape.lineTo(-CHUNK_WORLD_SIZE * 0.5, CHUNK_WORLD_SIZE * 0.5);
          ceilShape.closePath();
          const cHole = new THREE.Path();
          cHole.absarc(sp.x - centerX, -(sp.z - centerZ), holeR, 0, Math.PI * 2, true);
          ceilShape.holes.push(cHole);
          const ceilGeo = new THREE.ExtrudeGeometry(ceilShape, { depth: slabT, bevelEnabled: false, curveSegments: 28 });
          ceilGeo.rotateX(-Math.PI / 2);
          const cUv = ceilGeo.attributes.uv;
          for (let ui = 0; ui < cUv.count; ui += 1) {
            cUv.setXY(ui, cUv.getX(ui) / L37_TILE_SIZE, cUv.getY(ui) / L37_TILE_SIZE);
          }
          cUv.needsUpdate = true;
          const ceilMesh = new THREE.Mesh(ceilGeo, mats.ceiling);
          ceilMesh.position.set(centerX, h, centerZ);
          ceilMesh.receiveShadow = true;
          group.add(ceilMesh);
          // Hollow vertical tiled shaft wall rising upward inside the ceiling opening (exact 18cm square tiles!)
          const holeShaftGeo = getL37CylinderGeo(holeR, 2.2, 32, true);
          const holeShaftMat = s.tileL37Mat.clone();
          holeShaftMat.side = THREE.BackSide;
          const holeShaft = new THREE.Mesh(holeShaftGeo, holeShaftMat);
          holeShaft.position.set(sp.x, h + 1.1, sp.z);
          holeShaft.userData = { ownMaterial: true };
          group.add(holeShaft);
        } else {
          const ceilTile = chunkData.levelId === "level_37" ? L37_TILE_SIZE : 3.0;
          batch.add(getSharedBoxGeo(CHUNK_WORLD_SIZE, slabT, CHUNK_WORLD_SIZE, ceilTile), mats.ceiling, {
            x: centerX,
            y: h + slabT * 0.5,
            z: centerZ,
            receiveShadow: true,
          });
          if (chunkData.levelId === "level_3999") {
            // Clean seamless waterproof roof membrane (removed brownish chunk-grid walkway strips!)
            const roofTopY = h + slabT + 0.14;
            batch.add(getSharedBoxGeo(CHUNK_WORLD_SIZE + 0.08, 0.14, CHUNK_WORLD_SIZE + 0.08, 6.0), s.l3999RoofMat, {
              x: centerX,
              y: h + slabT + 0.07,
              z: centerZ,
              receiveShadow: true,
            });
            if (chunkData.cx === 0 && (chunkData.cz === 0 || chunkData.cz === 2)) {
              // Architectural glazed atrium skylight monitor bringing sunset/sky above Grand Lobby & Food Court!
              const skW = chunkData.cz === 0 ? 12.6 : 10.8;
              const skD = chunkData.cz === 0 ? 5.6 : 4.8;
              const skZ = chunkData.cz === 0 ? originZ + 10.2 : originZ + 12.4;
              batch.add(getSharedBoxGeo(skW + 0.6, 0.65, skD + 0.6, 2.0), s.l3999SoffitWallMat, { x: centerX, y: roofTopY + 0.325, z: skZ, castShadow: true });
              batch.add(getSharedBoxGeo(skW, 0.42, skD, 2.0), s.l3999SkylightGlassMat, { x: centerX, y: roofTopY + 0.84, z: skZ });
              batch.add(getSharedBoxGeo(skW + 0.2, 0.12, 0.22, 1.0), s.l3999MullionMat, { x: centerX, y: roofTopY + 1.08, z: skZ });
              for (const mxS of [-skW * 0.35, -skW * 0.12, skW * 0.12, skW * 0.35]) {
                batch.add(getSharedBoxGeo(0.14, 0.48, skD + 0.12, 1.0), s.l3999MullionMat, { x: centerX + mxS, y: roofTopY + 0.85, z: skZ });
              }
            } else if (!(chunkData.cx === 0 && chunkData.cz === 1)) {
              // Asymmetric realistic rooftop equipment grouping (breaks 4-quadrant copy-paste symmetry!)
              const isEast = chunkData.cx > 0;
              const isRear = chunkData.cz >= 2;
              const flipX = isEast ? 1 : -1;
              const flipZ = chunkData.cz === 0 ? 1 : -1;
              if (!isRear) {
                for (const [hx, hz, hw, hd, hh] of isEast
                  ? [[-4.8, -5.2, 3.8, 2.4, 1.55], [1.4, -5.2, 3.0, 2.2, 1.35], [6.2, -1.8, 3.6, 2.8, 1.75]]
                  : [[-6.2, -2.5, 3.4, 2.4, 1.45], [-1.0, -5.0, 3.8, 2.2, 1.65]]) {
                  batch.add(getSharedBoxGeo(hw, hh, hd, 2.0), s.l3999SoffitWallMat, { x: centerX + hx, y: roofTopY + hh * 0.5, z: centerZ + hz, castShadow: true, receiveShadow: true });
                  batch.add(getSharedBoxGeo(hw + 0.12, 0.10, hd + 0.12, 1.0), s.l3999MullionMat, { x: centerX + hx, y: roofTopY + hh + 0.05, z: centerZ + hz });
                  batch.add(getSharedPipeGeometry(Math.min(hw, hd) * 0.26, 0.08, 14), s.fanBodyMat, { x: centerX + hx, y: roofTopY + hh + 0.12, z: centerZ + hz });
                }
              }
              batch.add(getSharedBoxGeo(isRear ? 8.2 : 11.0, 0.42, 0.56, 2.0), s.rimMat, { x: centerX - 1.2 * flipX, y: roofTopY + 0.32, z: centerZ - 6.6 * flipZ });
              const rows = isRear ? 2 : 3;
              const cols = isEast ? 3 : 2;
              for (let sr = 0; sr < rows; sr += 1) {
                for (let sc = 0; sc < cols; sc += 1) {
                  const sxP = centerX + (-4.8 + sc * 3.5) * flipX;
                  const szP = centerZ + (1.8 + sr * 2.2) * flipZ;
                  batch.add(getSharedBoxGeo(2.92, 0.07, 1.77, 1.0), s.rimMat, { x: sxP, y: roofTopY + 0.44, z: szP, rx: -0.22 });
                  batch.add(getSharedBoxGeo(2.74, 0.08, 1.59, 1.0), s.l3999SolarGlassMat, { x: sxP, y: roofTopY + 0.46, z: szP, rx: -0.22, castShadow: true });
                }
              }
            }
            if (chunkData.cz === 0) {
              batch.add(getSharedBoxGeo(CHUNK_WORLD_SIZE, 0.85, 0.42, 3.0), s.l3999RoofMat, { x: centerX, y: h + slabT + 0.425, z: originZ + 0.21 });
              batch.add(getSharedBoxGeo(CHUNK_WORLD_SIZE + 0.1, 0.10, 0.54, 2.0), s.l3999MullionMat, { x: centerX, y: h + slabT + 0.89, z: originZ + 0.21 });
            }
            if (chunkData.cz === 2) {
              batch.add(getSharedBoxGeo(CHUNK_WORLD_SIZE, 0.85, 0.42, 3.0), s.l3999RoofMat, { x: centerX, y: h + slabT + 0.425, z: originZ + CHUNK_WORLD_SIZE - 0.21 });
              batch.add(getSharedBoxGeo(CHUNK_WORLD_SIZE + 0.1, 0.10, 0.54, 2.0), s.l3999MullionMat, { x: centerX, y: h + slabT + 0.89, z: originZ + CHUNK_WORLD_SIZE - 0.21 });
            }
            if (chunkData.cx === -1) {
              batch.add(getSharedBoxGeo(0.42, 0.85, CHUNK_WORLD_SIZE, 3.0), s.l3999RoofMat, { x: originX + 0.21, y: h + slabT + 0.425, z: centerZ });
              batch.add(getSharedBoxGeo(0.54, 0.10, CHUNK_WORLD_SIZE + 0.1, 2.0), s.l3999MullionMat, { x: originX + 0.21, y: h + slabT + 0.89, z: centerZ });
            }
            if (chunkData.cx === 1) {
              batch.add(getSharedBoxGeo(0.42, 0.85, CHUNK_WORLD_SIZE, 3.0), s.l3999RoofMat, { x: originX + CHUNK_WORLD_SIZE - 0.21, y: h + slabT + 0.425, z: centerZ });
              batch.add(getSharedBoxGeo(0.54, 0.10, CHUNK_WORLD_SIZE + 0.1, 2.0), s.l3999MullionMat, { x: originX + CHUNK_WORLD_SIZE - 0.21, y: h + slabT + 0.89, z: centerZ });
            }
          }
        }
      }
  }

  // Walls, Sculpted Arched Colonnades, Parking Pillars, High-Poly Sedans
  for (const w of chunkData.walls) {
    const width = w.maxX - w.minX;
    const depth = w.maxZ - w.minZ;
    const cx = (w.minX + w.maxX) * 0.5;
    const cz = (w.minZ + w.maxZ) * 0.5;

    if (w.cellType === CELL_TYPES.CAR) {
      const bodyMat = s.carColors[(w.lx + w.lz) % s.carColors.length];
      const carGroup = new THREE.Group();
      carGroup.position.set(cx, 0, cz);
      const gridRows = chunkData.grid;
      const adjWall =
        (w.lx > 0 && SOLID_CELL_TYPES.has(gridRows[w.lz]?.[w.lx - 1])) ||
        (w.lx < CHUNK_CELLS - 1 && SOLID_CELL_TYPES.has(gridRows[w.lz]?.[w.lx + 1])) ||
        (w.lz > 0 && SOLID_CELL_TYPES.has(gridRows[w.lz - 1]?.[w.lx])) ||
        (w.lz < CHUNK_CELLS - 1 && SOLID_CELL_TYPES.has(gridRows[w.lz + 1]?.[w.lx]));
      carGroup.rotation.y = adjWall
        ? (((w.lx + w.lz) % 2 === 0 ? 1 : -1) * 0.26)
        : ((w.lx + w.lz) % 2 === 0 ? 0 : Math.PI);

      const carBody = new THREE.Mesh(createSedanBodyGeometry(width * 0.96, depth * 0.72), bodyMat);
      carBody.castShadow = true;
      carBody.receiveShadow = true;
      carGroup.add(carBody);

      const glassCabin = new THREE.Mesh(
        new THREE.BoxGeometry(width * 0.42, 0.36, depth * 0.68),
        s.windshieldMat
      );
      glassCabin.position.set(-width * 0.05, 0.98, 0);
      carGroup.add(glassCabin);

      for (const [wx, wz] of [
        [-width * 0.3, -depth * 0.36],
        [width * 0.3, -depth * 0.36],
        [-width * 0.3, depth * 0.36],
        [width * 0.3, depth * 0.36],
      ]) {
        const tire = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.17, 16), s.tireMat);
        tire.rotation.x = Math.PI / 2;
        tire.position.set(wx, 0.24, wz);
        tire.castShadow = true;
        carGroup.add(tire);

        const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.18, 12), s.rimMat);
        rim.rotation.x = Math.PI / 2;
        rim.position.set(wx, 0.24, wz);
        carGroup.add(rim);
      }

      for (const zOff of [-depth * 0.23, depth * 0.23]) {
        const head = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.14, 0.22), s.headlightMat);
        head.position.set(width * 0.49, 0.5, zOff);
        carGroup.add(head);

        const tail = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.12, 0.22), s.taillightMat);
        tail.position.set(-width * 0.49, 0.54, zOff);
        carGroup.add(tail);
      }

      group.add(carGroup);
      continue;
    }

    if (w.wallStyle === "arched_divider") {
      batch.add(getSharedArchedDividerGeo(width, w.height, depth), mats.wall, {
        x: cx,
        y: 0,
        z: cz,
        receiveShadow: true,
        castShadow: true,
      });
      batch.add(SHARED_GEOS.box, s.baseboardMat, {
        x: cx,
        y: 0.06,
        z: cz,
        sx: width + 0.02,
        sy: 0.12,
        sz: depth + 0.04,
      });
      continue;
    }

    if (w.wallStyle === "office_pillar") {
      batch.add(getSharedBoxGeo(width, w.height, depth, 1.5), s.l4WhitePillarMat, {
        x: cx,
        y: w.height * 0.5,
        z: cz,
        receiveShadow: true,
        castShadow: true,
      });
      batch.add(SHARED_GEOS.box, s.l4BaseboardMat, {
        x: cx,
        y: 0.06,
        z: cz,
        sx: width + 0.04,
        sy: 0.12,
        sz: depth + 0.04,
      });
      continue;
    }

    if (w.wallStyle === "rosatin_wall") {
      const rMinY = w.minY || 0;
      batch.add(getSharedBoxGeo(width, w.height, depth, 2.0), s.l3999RosatinWallMat, {
        x: cx,
        y: rMinY + w.height * 0.5,
        z: cz,
        receiveShadow: true,
        castShadow: true,
      });
      if (rMinY === 0) {
        const isEwR = width >= depth;
        batch.add(SHARED_GEOS.box, s.l4BaseboardMat, {
          x: cx,
          y: 0.06,
          z: cz,
          sx: isEwR ? width : width + 0.03,
          sy: 0.12,
          sz: isEwR ? depth + 0.03 : depth,
        });
      }
      if (rMinY + w.height >= 5.5) {
        batch.add(SHARED_GEOS.box, s.l3999MagentaCoveMat, {
          x: cx,
          y: rMinY + w.height - 0.14,
          z: cz,
          sx: width + 0.04,
          sy: 0.09,
          sz: depth + 0.04,
        });
      }
      continue;
    }

    if (w.wallStyle === "mall_pillar") {
      // Smooth rounded-corner honed limestone PBR column with stepped anodized baseboard, shadow-line capital collar & floor contact AO
      batch.add(SHARED_GEOS.plane, s.l3999ContactAoMat, { x: cx, y: 0.012, z: cz, rx: -Math.PI / 2, sx: width + 1.25, sy: depth + 1.25 });
      batch.add(getRoundedColGeo(width + 0.09, 0.16, depth + 0.09, 0.08), s.l3999MullionMat, { x: cx, y: 0, z: cz });
      batch.add(getRoundedColGeo(width + 0.05, 0.035, depth + 0.05, 0.075), s.rimMat, { x: cx, y: 0.16, z: cz });
      batch.add(getRoundedColGeo(width, w.height, depth, 0.065), s.l3999MallMarbleMat, {
        x: cx,
        y: 0,
        z: cz,
        receiveShadow: true,
        castShadow: true,
      });
      batch.add(getRoundedColGeo(width + 0.05, 0.03, depth + 0.05, 0.072), s.l3999MullionMat, { x: cx, y: 3.15, z: cz });
      batch.add(getRoundedColGeo(width + 0.05, 0.03, depth + 0.05, 0.072), s.l3999MullionMat, { x: cx, y: w.height - 0.96, z: cz });
      batch.add(getRoundedColGeo(width + 0.14, 0.22, depth + 0.14, 0.08), s.l3999SoffitWallMat, { x: cx, y: w.height - 0.22, z: cz });
      batch.add(getRoundedColGeo(width + 0.04, 0.04, depth + 0.04, 0.07), s.rimMat, { x: cx, y: w.height - 0.26, z: cz });
      continue;
    }

    if (w.wallStyle === "shoji_wall") {
      // Wikidot Photo 1 machiya wall: lower wood wainscoting (0..0.44m) + translucent shoji paper + cedar kamoi/nageshi + shinkabe posts
      const isEW = width >= depth;
      const span = isEW ? width : depth;
      const transH = Math.max(0.20, w.height - 2.20);
      batch.add(getSharedBoxGeo(isEW ? width : depth, 0.42, isEW ? depth : width, 1.5), s.engawaWoodMat, {
        x: cx,
        y: 0.23,
        z: cz,
        ry: isEW ? 0 : Math.PI / 2,
        receiveShadow: true,
        castShadow: true,
      });
      batch.add(getSharedBoxGeo(width, 1.56, depth, 2.0), mats.wall, {
        x: cx,
        y: 1.22,
        z: cz,
        receiveShadow: true,
        castShadow: true,
      });
      batch.add(getSharedBoxGeo(width, transH, depth, 2.0), s.l11JpPlasterMat, {
        x: cx,
        y: 2.105 + transH * 0.5,
        z: cz,
        receiveShadow: true,
        castShadow: true,
      });
      for (const barY of [0.05, 0.44, 2.05, 2.16, w.height - 0.05]) {
        const isNageshi = barY === 2.16;
        batch.add(SHARED_GEOS.box, s.woodMat, {
          x: cx,
          y: barY,
          z: cz,
          sx: width + (isEW ? 0.04 : 0.06),
          sy: barY === 2.05 || isNageshi ? 0.11 : 0.09,
          sz: depth + (isEW ? 0.06 : 0.04),
        });
      }
      const postCount = span > 3.2 ? Math.max(2, Math.round(span / 2.4)) : 1;
      const usableSpan = Math.max(0.1, span - 0.15);
      for (let pi = 0; pi <= postCount; pi += 1) {
        const off = -usableSpan * 0.5 + (usableSpan * pi) / postCount;
        batch.add(SHARED_GEOS.box, s.woodMat, {
          x: cx + (isEW ? off : 0),
          y: w.height * 0.5,
          z: cz + (isEW ? 0 : off),
          sx: 0.14,
          sy: w.height,
          sz: 0.14,
        });
      }
      continue;
    }

    if (w.wallStyle === "yukimi_shoji_wall") {
      // Kyoto snow-viewing shoji: wood kick-panel (0..0.38m) + clear courtyard view glass (0.38..1.18m) + upper shoji paper (1.18..2.02m)
      const isEW = width >= depth;
      const span = isEW ? width : depth;
      const transH = Math.max(0.20, w.height - 2.20);
      batch.add(getSharedBoxGeo(isEW ? width : depth, 0.36, isEW ? depth : width, 1.5), s.engawaWoodMat, {
        x: cx,
        y: 0.20,
        z: cz,
        ry: isEW ? 0 : Math.PI / 2,
        receiveShadow: true,
        castShadow: true,
      });
      batch.add(SHARED_GEOS.box, s.l178eYukimiGlassMat, {
        x: cx,
        y: 0.78,
        z: cz,
        sx: isEW ? width : 0.04,
        sy: 0.78,
        sz: isEW ? 0.04 : depth,
      });
      const mullionCount = Math.max(2, Math.floor(span / 0.42));
      for (let mi = 1; mi < mullionCount; mi += 1) {
        const off = -span * 0.5 + (span * mi) / mullionCount;
        batch.add(SHARED_GEOS.box, s.woodMat, {
          x: cx + (isEW ? off : 0),
          y: 0.78,
          z: cz + (isEW ? 0 : off),
          sx: isEW ? 0.035 : 0.08,
          sy: 0.80,
          sz: isEW ? 0.08 : 0.035,
        });
      }
      batch.add(getSharedBoxGeo(width, 0.82, depth, 2.0), mats.wall, {
        x: cx,
        y: 1.61,
        z: cz,
        receiveShadow: true,
        castShadow: true,
      });
      batch.add(getSharedBoxGeo(width, transH, depth, 2.0), s.l11JpPlasterMat, {
        x: cx,
        y: 2.105 + transH * 0.5,
        z: cz,
        receiveShadow: true,
        castShadow: true,
      });
      for (const barY of [0.05, 0.39, 1.19, 2.05, 2.16, w.height - 0.05]) {
        const isNageshi = barY === 2.16;
        batch.add(SHARED_GEOS.box, s.woodMat, {
          x: cx,
          y: barY,
          z: cz,
          sx: width + (isEW ? 0.04 : 0.06),
          sy: barY === 2.05 || isNageshi ? 0.11 : 0.08,
          sz: depth + (isEW ? 0.06 : 0.04),
        });
      }
      const postCount = span > 3.2 ? Math.max(2, Math.round(span / 2.4)) : 1;
      const usableSpan = Math.max(0.1, span - 0.15);
      for (let pi = 0; pi <= postCount; pi += 1) {
        const off = -usableSpan * 0.5 + (usableSpan * pi) / postCount;
        batch.add(SHARED_GEOS.box, s.woodMat, {
          x: cx + (isEW ? off : 0),
          y: w.height * 0.5,
          z: cz + (isEW ? 0 : off),
          sx: 0.14,
          sy: w.height,
          sz: 0.14,
        });
      }
      continue;
    }

    if (w.wallStyle === "fusuma_wall") {
      // Wikidot Photo 1 inner room divider: warm ivory fusuma door + cedar kamoi/nageshi + muted juraku earth upper plaster + shinkabe posts
      const isEW = width >= depth;
      const span = isEW ? width : depth;
      const transH = Math.max(0.20, w.height - 2.20);
      batch.add(getSharedBoxGeo(width, 1.96, depth, 2.0), s.l178eFusumaMat, {
        x: cx,
        y: 1.03,
        z: cz,
        receiveShadow: true,
        castShadow: true,
      });
      batch.add(getSharedBoxGeo(width, transH, depth, 2.0), s.l178eJurakuMat, {
        x: cx,
        y: 2.105 + transH * 0.5,
        z: cz,
        receiveShadow: true,
        castShadow: true,
      });
      for (const barY of [0.05, 2.05, 2.16, w.height - 0.05]) {
        const isNageshi = barY === 2.16;
        batch.add(SHARED_GEOS.box, s.woodMat, {
          x: cx,
          y: barY,
          z: cz,
          sx: width + (isEW ? 0.04 : 0.06),
          sy: barY === 2.05 || isNageshi ? 0.11 : 0.09,
          sz: depth + (isEW ? 0.06 : 0.04),
        });
      }
      batch.add(SHARED_GEOS.box, s.gantryMat, {
        x: cx + (isEW ? width * 0.25 : 0),
        y: 0.98,
        z: cz + (isEW ? 0 : depth * 0.25),
        sx: isEW ? 0.09 : width + 0.03,
        sy: 0.12,
        sz: isEW ? depth + 0.03 : 0.09,
      });
      const postCount = span > 3.2 ? Math.max(2, Math.round(span / 2.4)) : 1;
      const usableSpan = Math.max(0.1, span - 0.15);
      for (let pi = 0; pi <= postCount; pi += 1) {
        const off = -usableSpan * 0.5 + (usableSpan * pi) / postCount;
        batch.add(SHARED_GEOS.box, s.woodMat, {
          x: cx + (isEW ? off : 0),
          y: w.height * 0.5,
          z: cz + (isEW ? 0 : off),
          sx: 0.14,
          sy: w.height,
          sz: 0.14,
        });
      }
      continue;
    }

    if (w.wallStyle === "machiya_plaster_wall") {
      // Kyoto machiya solid juraku earth-plaster wall with lower cedar wainscoting (koshi-ita) & inset shinkabe posts
      const isEW = width >= depth;
      const span = isEW ? width : depth;
      const hW = w.height;
      const upperH = Math.max(0.18, hW - 2.30);
      const railSx = width + (isEW ? 0 : 0.04);
      const railSz = depth + (isEW ? 0.04 : 0);
      // Lower cedar wainscoting (0.08..0.44)
      batch.add(getSharedBoxGeo(width, 0.36, depth, 2.0), s.engawaWoodMat, {
        x: cx,
        y: 0.26,
        z: cz,
        receiveShadow: true,
        castShadow: true,
      });
      // Main juraku earth-plaster field (0.48..2.10)
      batch.add(getSharedBoxGeo(width, 1.62, depth, 2.0), s.l178eJurakuMat, {
        x: cx,
        y: 1.29,
        z: cz,
        receiveShadow: true,
        castShadow: true,
      });
      // Upper juraku earth-plaster transom (2.22..hW-0.08)
      batch.add(getSharedBoxGeo(width, upperH, depth, 2.0), s.l178eJurakuMat, {
        x: cx,
        y: 2.22 + upperH * 0.5,
        z: cz,
        receiveShadow: true,
        castShadow: true,
      });
      // Horizontal cedar sill, chair rail, nageshi beam & top plate (flush with wall length to avoid corner overlaps)
      for (const [barY, barH, exT] of [
        [0.04, 0.08, 0.04],
        [0.46, 0.04, 0.04],
        [2.16, 0.12, 0.05],
        [hW - 0.04, 0.08, 0.04],
      ]) {
        batch.add(SHARED_GEOS.box, s.woodMat, {
          x: cx,
          y: barY,
          z: cz,
          sx: isEW ? railSx : width + exT,
          sy: barH,
          sz: isEW ? depth + exT : railSz,
        });
      }
      // Inset shinkabe vertical cedar posts strictly inside 0.18m wall thickness
      const postCount = span > 3.2 ? Math.max(2, Math.round(span / 2.4)) : 1;
      const usableSpan = Math.max(0.1, span - 0.16);
      for (let pi = 0; pi <= postCount; pi += 1) {
        const off = -usableSpan * 0.5 + (usableSpan * pi) / postCount;
        batch.add(SHARED_GEOS.box, s.woodMat, {
          x: cx + (isEW ? off : 0),
          y: hW * 0.5,
          z: cz + (isEW ? 0 : off),
          sx: 0.14,
          sy: hW,
          sz: 0.14,
        });
      }
      continue;
    }

    if (w.wallStyle === "l188_courtyard_facade") {
      // Photo-faithful 5-story pale-grey precast hotel courtyard facade with subtle hairline concrete panel joints
      const minY = w.minY || 0;
      batch.add(getSharedBoxGeo(width, w.height, depth, 6.0), mats.wall, {
        x: cx,
        y: minY + w.height * 0.5,
        z: cz,
        receiveShadow: true,
        castShadow: true,
      });
      const isEW = width >= depth;
      for (const seamY of [3.2, 6.4, 9.6, 12.8, 16.0]) {
        if (seamY <= minY + 0.1 || seamY >= minY + w.height - 0.1) continue;
        batch.add(SHARED_GEOS.box, s.l188SeamMat, {
          x: cx,
          y: seamY,
          z: cz,
          sx: isEW ? width : width + 0.018,
          sy: 0.025,
          sz: isEW ? depth + 0.018 : depth,
        });
      }
      continue;
    }

    if (w.wallStyle === "l188_hotel_wall") {
      // Clean matte modern airport-hotel interior drywall + sleek dark slate baseboard (flush ends for 0 corner overlap)
      const minY = w.minY || 0;
      batch.add(getSharedBoxGeo(width, w.height, depth, 3.0), s.l188HotelWallMat, {
        x: cx,
        y: minY + w.height * 0.5,
        z: cz,
        receiveShadow: true,
        castShadow: true,
      });
      const isEW = width >= depth;
      batch.add(SHARED_GEOS.box, s.l188BaseboardMat, {
        x: cx,
        y: minY + 0.06,
        z: cz,
        sx: isEW ? width : width + 0.02,
        sy: 0.12,
        sz: isEW ? depth + 0.02 : depth,
      });
      continue;
    }

    if (w.wallStyle === "parking_pillar" || w.wallStyle === "parking_pillar_round") {
      const hasSafetyTrim = Math.abs(w.lx * 7 + w.lz * 13) % 4 === 0;
      const hasExtinguisher = Math.abs(w.lx * 5 + w.lz * 9) % 4 === 1;
      if (w.wallStyle === "parking_pillar_round") {
        const rad = Math.min(width, depth) * 0.5;
        const col = new THREE.Mesh(new THREE.CylinderGeometry(rad, rad, w.height, 18), mats.wall);
        col.position.set(cx, w.height * 0.5, cz);
        col.castShadow = true;
        col.receiveShadow = true;
        group.add(col);

        const capLower = new THREE.Mesh(
          new THREE.CylinderGeometry(rad + 0.3, rad + 0.3, 0.18, 18),
          mats.ceiling
        );
        capLower.position.set(cx, w.height - 0.34, cz);
        group.add(capLower);

        const capUpper = new THREE.Mesh(
          new THREE.CylinderGeometry(rad + 0.52, rad + 0.52, 0.2, 18),
          mats.ceiling
        );
        capUpper.position.set(cx, w.height - 0.14, cz);
        group.add(capUpper);

        if (hasSafetyTrim) {
          const band = new THREE.Mesh(
            new THREE.CylinderGeometry(rad + 0.015, rad + 0.015, 0.42, 18),
            s.pillarBandMat
          );
          band.position.set(cx, w.height - 0.72, cz);
          group.add(band);

          const hazard = new THREE.Mesh(
            new THREE.CylinderGeometry(rad + 0.02, rad + 0.02, 0.88, 18),
            s.hazardStripeMat
          );
          hazard.position.set(cx, 0.44, cz);
          group.add(hazard);
        }
      } else {
        const col = new THREE.Mesh(createWorldScaledBoxGeometry(width, w.height, depth, 3.0), mats.wall);
        col.position.set(cx, w.height * 0.5, cz);
        col.castShadow = true;
        col.receiveShadow = true;
        group.add(col);

        // Two-tier beveled drop-capital slab
        const capLower = new THREE.Mesh(createWorldScaledBoxGeometry(width + 0.6, 0.18, depth + 0.6, 3.0), mats.ceiling);
        capLower.position.set(cx, w.height - 0.34, cz);
        group.add(capLower);

        const capUpper = new THREE.Mesh(createWorldScaledBoxGeometry(width + 1.05, 0.2, depth + 1.05, 3.0), mats.ceiling);
        capUpper.position.set(cx, w.height - 0.14, cz);
        group.add(capUpper);

        if (hasSafetyTrim) {
          const band = new THREE.Mesh(new THREE.BoxGeometry(width + 0.03, 0.42, depth + 0.03), s.pillarBandMat);
          band.position.set(cx, w.height - 0.72, cz);
          group.add(band);

          const hazard = new THREE.Mesh(new THREE.BoxGeometry(width + 0.04, 0.88, depth + 0.04), s.hazardStripeMat);
          hazard.position.set(cx, 0.44, cz);
          group.add(hazard);
        }
      }

      const stencil = new THREE.Mesh(
        new THREE.PlaneGeometry(0.68, 0.34),
        getZoneStencilMat(s, w.zoneLabel)
      );
      stencil.position.set(cx, 2.25, w.minZ - 0.02);
      stencil.rotation.y = Math.PI;
      group.add(stencil);

      if ((w.lx + w.lz) % 2 === 0) {
        const cage = new THREE.Mesh(new THREE.BoxGeometry(0.22, 1.5, 0.12), s.gantryMat);
        cage.position.set(cx, 2.8, w.minZ - 0.04);
        group.add(cage);
        const strip = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 1.38, 10), mats.ceilingEmissiveMat);
        strip.position.set(cx, 2.8, w.minZ - 0.08);
        group.add(strip);
        const stripHalo = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: s.glowTextures.cool,
            transparent: true,
            opacity: 0.36,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          })
        );
        stripHalo.position.set(cx, 2.8, w.minZ - 0.2);
        stripHalo.scale.set(1.6, 2.6, 1);
        group.add(stripHalo);
      } else if (hasExtinguisher) {
        // Sparse 3D Fire extinguisher mounted on pillar (File:SolusLevel1.jpg)
        const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.56, 14), s.extinguisherRedMat);
        tank.position.set(w.maxX + 0.12, 1.25, cz);
        tank.castShadow = true;
        group.add(tank);
        const valveTop = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.05, 0.1, 10), s.brassMat);
        valveTop.position.set(w.maxX + 0.12, 1.58, cz);
        group.add(valveTop);
      }
      continue;
    }

    const mat =
      w.cellType === CELL_TYPES.GLITCH_WALL
        ? (chunkData.levelId === "level_3999" ? mats.wall : mats.glitchMat)
        : w.wallStyle === "l2_wood"
        ? s.l2WoodMat
        : w.wallStyle === "l11_hollow_col"
        ? s.l11HollowConcreteMat
        : w.wallStyle === "l11_building_brick"
        ? s.l11BrickTowerMat
        : w.wallStyle === "l11_building_stripe"
        ? s.l11StripeTowerMat
        : mats.wall;

    const baseWallTileSize =
      w.wallStyle === "l11_building"
        ? 22.8
        : w.wallStyle === "l11_building_brick" || w.wallStyle === "l11_building_stripe"
          ? 15.2
          : 3.0;
    const wallTileSize = chunkData.levelId === "level_37" ? L37_TILE_SIZE : baseWallTileSize;
    const wallGeo = getSharedBoxGeo(width, w.height, depth, wallTileSize);
    batch.add(wallGeo, mat, {
      x: cx,
      y: (w.minY || 0) + w.height * 0.5,
      z: cz,
      receiveShadow: true,
      castShadow: true,
    });
    if (chunkData.levelId === "level_3999" && (w.minY || 0) === 0 && (w.wallStyle === "solid" || w.wallStyle === "rosatin_wall")) {
      const isEw3999 = width >= depth;
      // Architectural mall baseboard + brushed metal cap + pilasters every 4.0m + chair rail + cornice
      batch.add(SHARED_GEOS.box, s.l4BaseboardMat, {
        x: cx,
        y: 0.08,
        z: cz,
        sx: isEw3999 ? width : width + 0.04,
        sy: 0.16,
        sz: isEw3999 ? depth + 0.04 : depth,
      });
      batch.add(SHARED_GEOS.box, s.rimMat, {
        x: cx,
        y: 0.165,
        z: cz,
        sx: isEw3999 ? width : width + 0.05,
        sy: 0.022,
        sz: isEw3999 ? depth + 0.05 : depth,
      });
      if (w.wallStyle === "solid" && w.height >= 4.0) {
        const spanW = isEw3999 ? width : depth;
        if (spanW >= 5.0) {
          const pCount = Math.max(1, Math.floor(spanW / 4.2));
          for (let pi = 0; pi <= pCount; pi += 1) {
            const off = -spanW * 0.5 + (spanW * pi) / pCount;
            batch.add(getSharedBoxGeo(isEw3999 ? 0.24 : width + 0.12, w.height, isEw3999 ? depth + 0.12 : 0.24, 1.5), s.l3999SoffitWallMat, {
              x: isEw3999 ? cx + off : cx,
              y: w.height * 0.5,
              z: isEw3999 ? cz : cz + off,
              receiveShadow: true,
            });
          }
        }
        batch.add(SHARED_GEOS.box, s.l3999SoffitWallMat, {
          x: cx,
          y: 1.15,
          z: cz,
          sx: isEw3999 ? width : width + 0.05,
          sy: 0.075,
          sz: isEw3999 ? depth + 0.05 : depth,
        });
        batch.add(SHARED_GEOS.box, s.l4BaseboardMat, {
          x: cx,
          y: w.height - 0.14,
          z: cz,
          sx: isEw3999 ? width : width + 0.07,
          sy: 0.22,
          sz: isEw3999 ? depth + 0.07 : depth,
        });
      }
    }

    if (
      chunkData.levelId === "level_0" &&
      (w.wallStyle === "thin_x" ||
        w.wallStyle === "thin_z" ||
        w.wallStyle === "solid" ||
        w.wallStyle === "maze_wall_ew" ||
        w.wallStyle === "maze_wall_ns")
    ) {
      const isSolidBlock = w.wallStyle === "solid";
      const isEwWall = width >= depth;
      const bbSx = isSolidBlock ? width + 0.03 : isEwWall ? Math.max(0.05, width - 0.006) : width + 0.03;
      const bbSz = isSolidBlock ? depth + 0.03 : isEwWall ? depth + 0.03 : Math.max(0.05, depth - 0.006);
      const crSx = isSolidBlock ? width + 0.032 : isEwWall ? Math.max(0.05, width - 0.008) : width + 0.032;
      const crSz = isSolidBlock ? depth + 0.032 : isEwWall ? depth + 0.032 : Math.max(0.05, depth - 0.008);
      batch.add(SHARED_GEOS.box, s.baseboardMat, {
        x: cx,
        y: 0.065,
        z: cz,
        sx: bbSx,
        sy: 0.13,
        sz: bbSz,
      });
      batch.add(SHARED_GEOS.box, s.baseboardMat, {
        x: cx,
        y: 0.44,
        z: cz,
        sx: crSx,
        sy: 0.045,
        sz: crSz,
      });
    }

    if (chunkData.levelId === "level_4" && w.cellType !== CELL_TYPES.GLITCH_WALL) {
      const isEwWall4 = width >= depth;
      batch.add(SHARED_GEOS.box, s.l4BaseboardMat, {
        x: cx,
        y: 0.055,
        z: cz,
        sx: isEwWall4 ? Math.max(0.05, width - 0.006) : width + 0.026,
        sy: 0.11,
        sz: isEwWall4 ? depth + 0.026 : Math.max(0.05, depth - 0.006),
      });
    }

    if (w.wallStyle === "manila_wall") {
      batch.add(SHARED_GEOS.box, s.crownTrimMat, {
        x: cx,
        y: w.height - 0.095,
        z: cz,
        sx: width + 0.04,
        sy: 0.15,
        sz: depth + 0.04,
      });
    }

    if (
      w.wallStyle === "l11_building" ||
      w.wallStyle === "l11_building_brick" ||
      w.wallStyle === "l11_building_stripe"
    ) {
      const bHash = Math.abs(Math.round(cx * 3 + cz * 7 + w.height));
      const isBrick = w.wallStyle === "l11_building_brick";
      const isStripe = w.wallStyle === "l11_building_stripe";

      // 1F Ground-floor commercial podium: dark recessed storefront glazing + mullion + concrete corner/bay piers + awning canopy
      batch.add(SHARED_GEOS.box, s.l11StorefrontGlassMat, {
        x: cx,
        y: 1.9,
        z: cz,
        sx: width + 0.04,
        sy: 3.6,
        sz: depth + 0.04,
      });
      batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, {
        x: cx,
        y: 2.7,
        z: cz,
        sx: width + 0.09,
        sy: 0.14,
        sz: depth + 0.09,
      });
      // Structural 1F piers (below 1F canopy) + upper-story corner pilasters (above 1F canopy, zero Z-fighting)
      const pierMat = isStripe ? s.gantryMat : s.l11HollowConcreteMat;
      const upperPilasterH = Math.max(1.0, w.height - 4.07);
      for (const sxSign of [-1, 1]) {
        for (const szSign of [-1, 1]) {
          batch.add(getSharedBoxGeo(0.56, 3.77, 0.56, 2.0), s.l11HollowConcreteMat, {
            x: cx + sxSign * (width * 0.5 - 0.16),
            y: 1.885,
            z: cz + szSign * (depth * 0.5 - 0.16),
          });
          batch.add(getSharedBoxGeo(0.46, upperPilasterH, 0.46, 2.0), pierMat, {
            x: cx + sxSign * (width * 0.5 - 0.12),
            y: 4.07 + upperPilasterH * 0.5,
            z: cz + szSign * (depth * 0.5 - 0.12),
          });
        }
      }
      if (width >= 7.0) {
        const baysX = Math.max(2, Math.floor(width / 4.2));
        for (let bi = 1; bi < baysX; bi += 1) {
          const bx = cx - width * 0.5 + (width * bi) / baysX;
          for (const szSign of [-1, 1]) {
            batch.add(getSharedBoxGeo(0.44, 4.0, 0.34, 2.0), s.l11HollowConcreteMat, {
              x: bx,
              y: 2.0,
              z: cz + szSign * (depth * 0.5 - 0.02),
            });
          }
          if (!isBrick && !isStripe) {
            batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, {
              x: bx,
              y: 4.1 + (w.height - 4.2) * 0.5,
              z: cz,
              sx: 0.16,
              sy: w.height - 4.2,
              sz: depth + 0.18,
            });
          }
        }
      }
      if (!isBrick && !isStripe && depth >= 7.0) {
        const baysZ = Math.max(2, Math.floor(depth / 4.2));
        for (let bi = 1; bi < baysZ; bi += 1) {
          const bz = cz - depth * 0.5 + (depth * bi) / baysZ;
          batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, {
            x: cx,
            y: 4.1 + (w.height - 4.2) * 0.5,
            z: bz,
            sx: width + 0.18,
            sy: w.height - 4.2,
            sz: 0.16,
          });
        }
      }
      // 1F entrance canopy / awning slab + metallic fascia trim
      batch.add(SHARED_GEOS.box, s.gantryMat, {
        x: cx,
        y: 3.92,
        z: cz,
        sx: width + 0.72,
        sy: 0.30,
        sz: depth + 0.72,
      });
      batch.add(SHARED_GEOS.box, s.rimMat, {
        x: cx,
        y: 3.92,
        z: cz,
        sx: width + 0.76,
        sy: 0.08,
        sz: depth + 0.76,
      });

      // Floor-by-floor horizontal spandrel ledges / belt courses every 3.8m
      const ledgeExtend = isStripe ? 0.32 : 0.16;
      const ledgeH = isStripe ? 0.24 : 0.20;
      const ledgeMat = isStripe ? s.l11HollowConcreteMat : isBrick ? s.l11HollowConcreteMat : s.gantryMat;
      for (let ly = 7.6; ly < w.height - 1.5; ly += 3.8) {
        batch.add(SHARED_GEOS.box, ledgeMat, {
          x: cx,
          y: ly,
          z: cz,
          sx: width + ledgeExtend,
          sy: ledgeH,
          sz: depth + ledgeExtend,
        });
      }

      // Classical roof cornice & fire-escape balconies on brick tenements
      if (isBrick) {
        batch.add(getSharedBoxGeo(width + 0.44, 0.46, depth + 0.44, 2.0), s.l11HollowConcreteMat, {
          x: cx,
          y: w.height - 0.25,
          z: cz,
        });
        for (let fy = 7.6; fy < w.height - 3.5; fy += 7.6) {
          batch.add(SHARED_GEOS.box, s.gantryMat, {
            x: cx,
            y: fy,
            z: cz - depth * 0.5 - 0.55,
            sx: Math.min(3.6, width * 0.45),
            sy: 0.14,
            sz: 1.1,
          });
          batch.add(SHARED_GEOS.box, s.gantryMat, {
            x: cx,
            y: fy + 0.55,
            z: cz - depth * 0.5 - 1.06,
            sx: Math.min(3.6, width * 0.45),
            sy: 0.95,
            sz: 0.06,
          });
        }
      } else {
        batch.add(SHARED_GEOS.box, s.gantryMat, {
          x: cx,
          y: w.height - 0.26,
          z: cz,
          sx: width + 0.24,
          sy: 0.44,
          sz: depth + 0.24,
        });
      }

      // Upper-tier setback on tall towers (>= 34m) + realistic rooftop parapet, elevator penthouse, HVAC chillers, water tower & aviation beacon
      const hasSetback = w.height >= 34 && width >= 6.0 && depth >= 5.0;
      const setbackH = hasSetback ? 5.5 + (bHash % 3) * 1.2 : 0;
      const roofW = hasSetback ? width * 0.72 : width;
      const roofD = hasSetback ? depth * 0.72 : depth;
      const roofY = w.height + setbackH;

      if (hasSetback) {
        batch.add(getSharedBoxGeo(roofW, setbackH, roofD, wallTileSize), mat, {
          x: cx,
          y: w.height + setbackH * 0.5,
          z: cz,
          castShadow: true,
          receiveShadow: true,
        });
        batch.add(SHARED_GEOS.box, s.gantryMat, {
          x: cx,
          y: roofY - 0.22,
          z: cz,
          sx: roofW + 0.24,
          sy: 0.36,
          sz: roofD + 0.24,
        });
      }

      // 4-sided roof parapet wall framing waterproof membrane deck
      batch.add(SHARED_GEOS.box, s.fanBodyMat, {
        x: cx,
        y: roofY + 0.06,
        z: cz,
        sx: Math.max(0.8, roofW - 0.36),
        sy: 0.12,
        sz: Math.max(0.8, roofD - 0.36),
      });
      for (const [px, pz, pw, pd] of [
        [cx, cz - roofD * 0.5 + 0.18, roofW, 0.36],
        [cx, cz + roofD * 0.5 - 0.18, roofW, 0.36],
        [cx - roofW * 0.5 + 0.18, cz, 0.36, Math.max(0.4, roofD - 0.72)],
        [cx + roofW * 0.5 - 0.18, cz, 0.36, Math.max(0.4, roofD - 0.72)],
      ]) {
        batch.add(getSharedBoxGeo(pw, 1.1, pd, 2.0), s.l11HollowConcreteMat, {
          x: px,
          y: roofY + 0.55,
          z: pz,
        });
      }

      // Elevator mechanical penthouse + louver vent (resting cleanly above 0.12m roof membrane)
      const pentW = Math.max(1.8, roofW * 0.34);
      const pentD = Math.max(1.8, roofD * 0.32);
      const pentX = cx - roofW * 0.16;
      const pentZ = cz - roofD * 0.14;
      batch.add(getSharedBoxGeo(pentW, 2.8, pentD, 2.0), s.l11HollowConcreteMat, {
        x: pentX,
        y: roofY + 1.52,
        z: pentZ,
      });
      batch.add(SHARED_GEOS.box, s.gantryMat, {
        x: pentX,
        y: roofY + 1.82,
        z: pentZ + pentD * 0.5 + 0.03,
        sx: pentW * 0.58,
        sy: 0.9,
        sz: 0.08,
      });

      // Rooftop HVAC chiller units
      const hvacOffsets = [
        [roofW * 0.22, roofD * 0.18],
        [-roofW * 0.24, roofD * 0.22],
      ];
      for (const [hxOff, hzOff] of hvacOffsets) {
        batch.add(SHARED_GEOS.box, s.warehouseSteelMat, {
          x: cx + hxOff,
          y: roofY + 0.67,
          z: cz + hzOff,
          sx: 1.35,
          sy: 1.1,
          sz: 1.05,
        });
        batch.add(getSharedPipeGeometry(0.36, 0.12, 10), s.fanBodyMat, {
          x: cx + hxOff,
          y: roofY + 1.26,
          z: cz + hzOff,
        });
      }

      // Rooftop wooden water tower (brick buildings or every 3rd tower)
      if ((isBrick || bHash % 3 === 0) && roofW >= 4.0 && roofD >= 4.0) {
        const wtX = cx + roofW * 0.22;
        const wtZ = cz - roofD * 0.2;
        for (const lxOff of [-0.55, 0.55]) {
          for (const lzOff of [-0.55, 0.55]) {
            batch.add(SHARED_GEOS.box, s.gantryMat, {
              x: wtX + lxOff,
              y: roofY + 0.9,
              z: wtZ + lzOff,
              sx: 0.12,
              sy: 1.8,
              sz: 0.12,
            });
          }
        }
        batch.add(getSharedPipeGeometry(0.95, 2.1, 12), s.woodMat, {
          x: wtX,
          y: roofY + 2.85,
          z: wtZ,
        });
        batch.add(SHARED_GEOS.arrowHead, s.gantryMat, {
          x: wtX,
          y: roofY + 4.35,
          z: wtZ,
          sx: 3.1,
          sy: 3.2,
          sz: 3.1,
        });
      }

      // Slender rooftop antenna + red aviation obstruction beacon on high towers
      if (w.height >= 36) {
        batch.add(getSharedPipeGeometry(0.08, 7.5, 8), s.rimMat, {
          x: pentX,
          y: roofY + 6.5,
          z: pentZ,
        });
        batch.add(SHARED_GEOS.box, s.curbRedGlowMat, {
          x: pentX,
          y: roofY + 10.35,
          z: pentZ,
          sx: 0.26,
          sy: 0.26,
          sz: 0.26,
        });
      }
    }

    if (w.cellType === CELL_TYPES.OUTLET_WALL) {
      const plate = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.48, width + 0.06), s.outletMat);
      plate.position.set(cx, 0.65, cz);
      group.add(plate);
    }
  }

  // Props (Feathered Puddles, Pipes w/ World-Scaled UVs, Instanced Repeated Geometry)
  for (const prop of chunkData.props) {
    if (prop.kind === "PUDDLE") {
      const size = prop.radius * 2.2;
      const pMat = prop.isFalsePuddle ? s.falsePuddleMat : mats.puddleMat;
      const rotZ = (prop.x * 1.3 + prop.z * 0.7) % (Math.PI * 2);
      batch.add(SHARED_GEOS.plane, pMat, {
        x: prop.x,
        y: prop.yOffset ?? 0.014,
        z: prop.z,
        rx: -Math.PI / 2,
        rz: rotZ,
        sx: size,
        sy: size,
        receiveShadow: true,
      });
    } else if (prop.kind === "CARPET_INDENT") {
      batch.add(SHARED_GEOS.plane, s.carpetIndentMat, {
        x: prop.x,
        y: 0.008,
        z: prop.z,
        rx: -Math.PI / 2,
        rz: prop.rotY || 0,
        sx: prop.w || 0.9,
        sy: prop.d || 0.8,
      });
    } else if (prop.kind === "LEVEL0_WING_WALL") {
      const wh = prop.height ?? h;
      batch.add(getSharedBoxGeo(prop.w, wh, prop.d, 3.0), mats.wall, {
        x: prop.x,
        y: wh * 0.5,
        z: prop.z,
        receiveShadow: true,
        castShadow: true,
      });
      batch.add(SHARED_GEOS.box, s.baseboardMat, {
        x: prop.x,
        y: 0.065,
        z: prop.z,
        sx: prop.w + 0.025,
        sy: 0.13,
        sz: prop.d + 0.025,
      });
    } else if (prop.kind === "REBAR_CLUSTER") {
      const cosR = Math.cos(prop.rotY || 0);
      const sinR = Math.sin(prop.rotY || 0);
      for (const [rx, rz, ang, len] of [
        [0, 0, 0.22, 0.52],
        [0.08, -0.06, -0.28, 0.44],
        [-0.07, 0.07, 0.35, 0.58],
      ]) {
        batch.add(SHARED_GEOS.cyl10, s.rebarMat, {
          x: prop.x + rx * cosR + rz * sinR,
          y: len * 0.44,
          z: prop.z - rx * sinR + rz * cosR,
          ry: prop.rotY || 0,
          rz: ang,
          sx: 0.017,
          sy: len,
          sz: 0.017,
        });
      }
    } else if (prop.kind === "MAINT_DOOR" || prop.kind === "WAREHOUSE_DOOR") {
      const dGrp = new THREE.Group();
      dGrp.position.set(prop.x, 0, prop.z);
      dGrp.rotation.y = prop.rotY || 0;
      const frame = new THREE.Mesh(getSharedBoxGeo(1.38, 2.34, 0.09, 3.0), s.gantryMat);
      frame.position.set(0, 1.17, 0);
      const leafMat =
        prop.kind === "MAINT_DOOR"
          ? s.maintBlackDoorMat
          : prop.doorVariant === "pink"
            ? s.warehousePinkDoorMat
            : prop.doorVariant === "white"
              ? s.warehouseWhiteDoorMat
              : s.warehouseWoodDoorMat;
      const leaf = new THREE.Mesh(getSharedBoxGeo(1.22, 2.22, 0.06, 3.0), leafMat);
      leaf.position.set(0, 1.12, 0.035);
      const knob = new THREE.Mesh(getSharedBoxGeo(0.14, 0.04, 0.1, 1.0), s.brassMat);
      knob.position.set(0.42, 1.02, 0.08);
      dGrp.add(frame, leaf, knob);
      group.add(dGrp);
    } else if (prop.kind === "OVERHEAD_PIPE") {
      const pLen = prop.length || CELL_SIZE;
      const py = prop.y ?? h - 0.32;
      const pipeGeoMat = chunkData.levelId === "level_2" ? s.rustPipeMat : mats.pipeMat;
      const isX = prop.axis === "x";
      batch.add(getSharedPipeGeometry(0.14, pLen, 12), pipeGeoMat, {
        x: prop.x,
        y: py,
        z: prop.z,
        rx: isX ? 0 : Math.PI / 2,
        rz: isX ? Math.PI / 2 : 0,
      });
      if (pLen > CELL_SIZE * 2) {
        const flangeGeo = getSharedPipeGeometry(0.2, 0.1, 12);
        for (const off of [-8, 0, 8]) {
          batch.add(flangeGeo, s.gantryMat, {
            x: prop.x + (isX ? off : 0),
            y: py,
            z: prop.z + (isX ? 0 : off),
            rx: isX ? 0 : Math.PI / 2,
            rz: isX ? Math.PI / 2 : 0,
          });
        }
      }
    } else if (prop.kind === "LIGHT_TRACK") {
      const len = prop.length || CHUNK_WORLD_SIZE;
      const isX = prop.axis === "x";
      batch.add(SHARED_GEOS.box, s.gantryMat, {
        x: prop.x,
        y: prop.y || 5.48,
        z: prop.z,
        sx: isX ? len : 0.16,
        sy: 0.08,
        sz: isX ? 0.16 : len,
      });
    } else if (prop.kind === "WALL_TV") {
      const tvGrp = new THREE.Group();
      tvGrp.position.set(prop.x, 3.15, prop.z);
      tvGrp.rotation.y = prop.rotY || 0;
      const bracket = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, 0.28), s.gantryMat);
      bracket.position.set(0, 0.08, -0.14);
      const tiltGrp = new THREE.Group();
      tiltGrp.rotation.x = 0.22;
      const caseBox = new THREE.Mesh(new THREE.BoxGeometry(1.04, 0.68, 0.14), s.gantryMat);
      const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.92, 0.56), s.newsTvMat);
      screen.position.set(0, 0, 0.076);
      tiltGrp.add(caseBox, screen);
      tvGrp.add(bracket, tiltGrp);
      group.add(tvGrp);
    } else if (prop.kind === "WALL_ALCOVE") {
      batch.add(SHARED_GEOS.box, s.alcoveVoidMat, {
        x: prop.x,
        y: 0.72,
        z: prop.z,
        ry: prop.rotY || 0,
        sx: 1.12,
        sy: 1.38,
        sz: 0.18,
      });
      const cosR = Math.cos(prop.rotY || 0);
      const sinR = Math.sin(prop.rotY || 0);
      batch.add(SHARED_GEOS.box, s.sidewalkMat, {
        x: prop.x - sinR * -0.05,
        y: 0.72,
        z: prop.z + cosR * -0.05,
        ry: prop.rotY || 0,
        sx: 1.26,
        sy: 1.5,
        sz: 0.12,
      });
    } else if (prop.kind === "WALL_OUTLET") {
      const ry = prop.rotY || 0;
      const sinR = Math.sin(ry);
      const cosR = Math.cos(ry);
      batch.add(SHARED_GEOS.box, s.outletMat, {
        x: prop.x,
        y: 0.45,
        z: prop.z,
        ry,
        sx: 0.16,
        sy: 0.24,
        sz: 0.03,
      });
      for (const sy of [-0.045, 0.045]) {
        batch.add(SHARED_GEOS.box, s.socketDarkMat, {
          x: prop.x + sinR * 0.01,
          y: 0.45 + sy,
          z: prop.z + cosR * 0.01,
          ry,
          sx: 0.06,
          sy: 0.045,
          sz: 0.04,
        });
      }
    } else if (prop.kind === "WHEEL_STOP") {
      batch.add(SHARED_GEOS.wheelStop, s.hazardYellowMat, {
        x: prop.x,
        y: 0.09,
        z: prop.z,
        rx: Math.PI / 4,
        rz: Math.PI / 2,
        receiveShadow: true,
      });
    } else if (prop.kind === "PARKING_LINE") {
      batch.add(SHARED_GEOS.plane, s.roadLineMat, {
        x: prop.x,
        y: 0.011,
        z: prop.z,
        rx: -Math.PI / 2,
        sx: prop.w,
        sy: prop.d,
      });
    } else if (prop.kind === "FLOOR_ARROW") {
      batch.add(SHARED_GEOS.plane, s.hazardYellowMat, {
        x: prop.x,
        y: 0.012,
        z: prop.z,
        rx: -Math.PI / 2,
        rz: prop.rotY || 0,
        sx: 0.28,
        sy: 1.5,
      });
      const cosR = Math.cos(prop.rotY || 0);
      const sinR = Math.sin(prop.rotY || 0);
      batch.add(SHARED_GEOS.arrowHead, s.hazardYellowMat, {
        x: prop.x - sinR * 0.85,
        y: 0.015,
        z: prop.z - cosR * 0.85,
        rx: -Math.PI / 2,
        rz: prop.rotY || 0,
      });
    } else if (prop.kind === "TRAFFIC_BARRIER") {
      const base = new THREE.Mesh(getSharedBoxGeo(1.45, 0.22, 0.55, 2.0), s.barrierOrangeMat);
      base.position.set(prop.x, 0.11, prop.z);
      const topBar = new THREE.Mesh(getSharedBoxGeo(1.38, 0.62, 0.34, 2.0), s.barrierOrangeMat);
      topBar.position.set(prop.x, 0.52, prop.z);
      base.castShadow = true;
      topBar.castShadow = true;
      group.add(base, topBar);
    } else if (prop.kind === "PARKING_RAMP") {
      const rampGrp = new THREE.Group();
      rampGrp.position.set(prop.x, 0, prop.z);
      const ramp = new THREE.Mesh(getSharedBoxGeo(4.2, 0.28, 7.6, 3.0), mats.wall);
      ramp.position.set(0, 1.35, 0);
      ramp.rotation.x = -0.32;
      ramp.receiveShadow = true;
      rampGrp.add(ramp);
      for (const sideX of [-2.0, 2.0]) {
        const curb = new THREE.Mesh(getSharedBoxGeo(0.24, 0.68, 7.6, 3.0), mats.wall);
        curb.position.set(sideX, 1.78, 0);
        curb.rotation.x = -0.32;
        rampGrp.add(curb);
      }
      // Solid concrete underside support beneath upper slope
      const supportWall = new THREE.Mesh(getSharedBoxGeo(4.0, 2.1, 2.8, 3.0), mats.wall);
      supportWall.position.set(0, 1.05, -2.2);
      supportWall.castShadow = true;
      supportWall.receiveShadow = true;
      rampGrp.add(supportWall);
      for (let rz = -3.0; rz <= 3.0; rz += 0.75) {
        const rib = new THREE.Mesh(getSharedBoxGeo(3.6, 0.04, 0.08, 1.0), s.gantryMat);
        rib.position.set(0, 1.50 - rz * Math.sin(-0.32), rz);
        rib.rotation.x = -0.32;
        rampGrp.add(rib);
      }
      group.add(rampGrp);
    } else if (prop.kind === "OVERHEAD_BEAM") {
      const bw = prop.width || CHUNK_WORLD_SIZE;
      batch.add(getSharedBoxGeo(bw, 0.48, 0.42, 3.0), mats.ceiling, {
        x: prop.x,
        y: h - 0.24,
        z: prop.z,
      });
    } else if (prop.kind === "CEILING_PIPE") {
      const bw = prop.width || CHUNK_WORLD_SIZE;
      const pMat = prop.color === 0x9aa2ab ? s.l1GreyPipeMat : s.l1OrangePipeMat;
      batch.add(getSharedPipeGeometry(0.11, bw, 10), pMat, {
        x: prop.x,
        y: h - 0.52,
        z: prop.z,
        rz: Math.PI / 2,
      });
    } else if (prop.kind === "SPRINKLER_PIPE") {
      const len = prop.length || CHUNK_WORLD_SIZE;
      batch.add(getSharedPipeGeometry(0.045, len, 8), s.l1GreyPipeMat, {
        x: prop.x,
        y: h - 0.18,
        z: prop.z,
        rz: Math.PI / 2,
      });
      for (let ox = -len * 0.5 + 2.0; ox <= len * 0.5 - 2.0; ox += 4.0) {
        batch.add(SHARED_GEOS.box, s.extinguisherRedMat, {
          x: prop.x + ox,
          y: h - 0.24,
          z: prop.z,
          sx: 0.06,
          sy: 0.09,
          sz: 0.06,
        });
      }
    } else if (prop.kind === "CORRUGATED_WALL") {
      batch.add(getSharedBoxGeo(prop.w || 2.85, 3.2, 0.08, 2.0), s.corrugatedWallMat, {
        x: prop.x,
        y: 1.6,
        z: prop.z,
        ry: prop.rotY || 0,
        receiveShadow: true,
      });
    } else if (prop.kind === "SUBZONE_WALL") {
      const wMat = prop.style === "maint_white" ? s.maintWhiteWallMat : mats.wall;
      batch.add(getSharedBoxGeo(prop.w, prop.height || h, prop.d, 3.0), wMat, {
        x: prop.x,
        y: (prop.height || h) * 0.5,
        z: prop.z,
        receiveShadow: true,
        castShadow: true,
      });
    } else if (prop.kind === "WAREHOUSE_ENTRY_DOOR" || prop.kind === "MAINT_ENTRY_DOOR") {
      const isMaint = prop.kind === "MAINT_ENTRY_DOOR";
      const dGrp = new THREE.Group();
      dGrp.position.set(prop.x, 0, prop.z);
      const frameColor = isMaint ? s.gantryMat : s.warehouseSteelMat;
      for (const sx of [-1.24, 1.24]) {
        const jamb = new THREE.Mesh(getSharedBoxGeo(0.14, 2.7, 0.36, 2.0), frameColor);
        jamb.position.set(sx, 1.35, 0);
        dGrp.add(jamb);
      }
      const header = new THREE.Mesh(getSharedBoxGeo(2.62, 0.24, 0.38, 2.0), frameColor);
      header.position.set(0, 2.75, 0);
      const transom = new THREE.Mesh(
        getSharedBoxGeo(2.62, Math.max(0.2, h - 2.86), 0.30, 3.0),
        isMaint ? s.maintWhiteWallMat : mats.wall
      );
      transom.position.set(0, (2.86 + h) * 0.5, 0);
      dGrp.add(header, transom);

      // Propped open ajar door leaf swung into doorway edge (walkable opening!)
      const leafPivot = new THREE.Group();
      leafPivot.position.set(-1.14, 0, isMaint ? -0.04 : 0.04);
      leafPivot.rotation.y = isMaint ? -1.22 : 1.18;
      const leafMat = isMaint
        ? s.maintBlackDoorMat
        : prop.doorVariant === "pink"
          ? s.warehousePinkDoorMat
          : prop.doorVariant === "white"
            ? s.warehouseWhiteDoorMat
            : s.warehouseWoodDoorMat;
      const leaf = new THREE.Mesh(getSharedBoxGeo(1.18, 2.55, 0.07, 2.5), leafMat);
      leaf.position.set(0.59, 1.28, 0);
      leaf.castShadow = true;
      const handle = new THREE.Mesh(getSharedBoxGeo(0.14, 0.04, 0.14, 1.0), s.brassMat);
      handle.position.set(1.02, 1.05, 0);
      leafPivot.add(leaf, handle);
      dGrp.add(leafPivot);
      group.add(dGrp);
    } else if (prop.kind === "WAREHOUSE_VAULT") {
      const vBase = prop.baseHeight + 0.02;
      const vH = prop.topHeight - vBase;
      const vMidY = (vBase + prop.topHeight) * 0.5;
      const vw = prop.maxX - prop.minX;
      const vd = prop.maxZ - prop.minZ;
      const vCx = (prop.minX + prop.maxX) * 0.5;
      const vCz = (prop.minZ + prop.maxZ) * 0.5;
      const sideVd = Math.max(0.2, vd - 0.30);
      for (const [wx, wz, ww, wd] of [
        [vCx, prop.minZ, vw, 0.30],
        [vCx, prop.maxZ, vw, 0.30],
        [prop.minX, vCz, 0.30, sideVd],
        [prop.maxX, vCz, 0.30, sideVd],
      ]) {
        batch.add(getSharedBoxGeo(ww, vH, wd, 3.0), mats.wall, {
          x: wx,
          y: vMidY,
          z: wz,
          receiveShadow: true,
        });
      }
      const upperRoof = new THREE.Mesh(getSharedBoxGeo(vw + 0.4, 0.42, vd + 0.4, 3.0), mats.ceiling);
      upperRoof.position.set(vCx, prop.topHeight + 0.21, vCz);
      upperRoof.receiveShadow = true;
      group.add(upperRoof);
      for (const tz of [prop.minZ + vd * 0.33, prop.minZ + vd * 0.67]) {
        batch.add(getSharedBoxGeo(vw - 0.3, 0.36, 0.24, 2.0), s.warehouseSteelMat, {
          x: vCx,
          y: prop.topHeight - 0.22,
          z: tz,
        });
      }
    } else if (prop.kind === "WAREHOUSE_SHUTTER") {
      const shGrp = new THREE.Group();
      shGrp.position.set(prop.x, 0, prop.z);
      shGrp.rotation.y = prop.rotY || 0;
      const shutter = new THREE.Mesh(getSharedBoxGeo(prop.w || 3.4, 3.4, 0.12, 2.0), s.corrugatedWallMat);
      shutter.position.set(0, 1.7, 0);
      const hood = new THREE.Mesh(getSharedBoxGeo((prop.w || 3.4) + 0.25, 0.38, 0.36, 2.0), s.warehouseSteelMat);
      hood.position.set(0, 3.55, 0.08);
      shGrp.add(shutter, hood);
      group.add(shGrp);
    } else if (prop.kind === "WAREHOUSE_RACK") {
      const rw = prop.w || 1.1;
      const rd = prop.d || 2.5;
      for (const px of [-rw * 0.45, rw * 0.45]) {
        for (const pz of [-rd * 0.46, rd * 0.46]) {
          batch.add(SHARED_GEOS.box, s.warehouseSteelMat, {
            x: prop.x + px,
            y: 1.55,
            z: prop.z + pz,
            sx: 0.08,
            sy: 3.1,
            sz: 0.08,
          });
        }
      }
      for (const sy of [0.35, 1.45, 2.55]) {
        batch.add(getSharedBoxGeo(rw, 0.07, rd, 1.5), s.warehouseSteelMat, {
          x: prop.x,
          y: sy,
          z: prop.z,
          castShadow: true,
          receiveShadow: true,
        });
      }
    } else if (prop.kind === "WHITE_TRUCK") {
      const tGrp = new THREE.Group();
      tGrp.position.set(prop.x, 0, prop.z);
      const cargo = new THREE.Mesh(getSharedBoxGeo(2.25, 2.25, 3.8, 2.5), s.truckWhiteMat);
      cargo.position.set(0, 1.78, 0.65);
      cargo.castShadow = true;
      cargo.receiveShadow = true;
      const cab = new THREE.Mesh(getSharedBoxGeo(2.1, 1.48, 1.55, 2.0), s.truckWhiteMat);
      cab.position.set(0, 1.24, -1.95);
      cab.castShadow = true;
      const glass = new THREE.Mesh(SHARED_GEOS.box, s.windshieldMat);
      glass.scale.set(1.86, 0.62, 0.10);
      glass.position.set(0, 1.54, -2.72);
      const chassis = new THREE.Mesh(SHARED_GEOS.box, s.gantryMat);
      chassis.scale.set(1.9, 0.34, 5.1);
      chassis.position.set(0, 0.56, -0.15);
      tGrp.add(cargo, cab, glass, chassis);
      for (const [wx, wz] of [[-0.98, -2.0], [0.98, -2.0], [-1.02, 1.4], [1.02, 1.4]]) {
        const tire = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.28, 16), s.tireMat);
        tire.rotation.z = Math.PI / 2;
        tire.position.set(wx, 0.42, wz);
        tire.castShadow = true;
        const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.3, 12), s.rimMat);
        rim.rotation.z = Math.PI / 2;
        rim.position.set(wx, 0.42, wz);
        tGrp.add(tire, rim);
      }
      for (const lx of [-0.72, 0.72]) {
        const head = new THREE.Mesh(SHARED_GEOS.box, s.headlightMat);
        head.scale.set(0.28, 0.16, 0.08);
        head.position.set(lx, 0.78, -2.73);
        const tail = new THREE.Mesh(SHARED_GEOS.box, s.taillightMat);
        tail.scale.set(0.26, 0.14, 0.08);
        tail.position.set(lx, 0.78, 2.55);
        tGrp.add(head, tail);
      }
      group.add(tGrp);
    } else if (prop.kind === "MAINT_BREAKER") {
      const bGrp = new THREE.Group();
      bGrp.position.set(prop.x, 0, prop.z);
      bGrp.rotation.y = prop.rotY || 0;
      const box = new THREE.Mesh(getSharedBoxGeo(0.95, 1.35, 0.26, 1.5), s.warehouseSteelMat);
      box.position.set(0, 1.52, 0.12);
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(0.32, 0.22), s.warnSignMat);
      sign.position.set(0, 1.65, 0.26);
      bGrp.add(box, sign);
      for (const cxOff of [-0.22, 0.22]) {
        const conduit = new THREE.Mesh(getSharedPipeGeometry(0.032, h - 2.1, 8), s.l1GreyPipeMat);
        conduit.position.set(cxOff, 2.15 + (h - 2.1) * 0.5, 0.12);
        bGrp.add(conduit);
      }
      group.add(bGrp);
    } else if (prop.kind === "MAINT_ALMOND_PIPE") {
      const pGrp = new THREE.Group();
      pGrp.position.set(prop.x, 0, prop.z);
      pGrp.rotation.y = prop.rotY || 0;
      const vPipe = new THREE.Mesh(getSharedPipeGeometry(0.065, h - 0.6, 10), s.l1GreyPipeMat);
      vPipe.position.set(0, (h - 0.6) * 0.5 + 0.3, 0.12);
      const leak = new THREE.Mesh(new THREE.CircleGeometry(0.52, 16), s.almondWaterMat);
      leak.rotation.x = -Math.PI / 2;
      leak.position.set(0, 0.012, 0.36);
      pGrp.add(vPipe, leak);
      group.add(pGrp);
    } else if (prop.kind === "MAINT_CLUTTER") {
      const mGrp = new THREE.Group();
      mGrp.position.set(prop.x, 0, prop.z);
      const top = new THREE.Mesh(getSharedBoxGeo(1.75, 0.09, 0.95, 1.5), s.woodMat);
      top.position.set(0, 0.82, 0);
      top.castShadow = true;
      top.receiveShadow = true;
      mGrp.add(top);
      for (const [lx, lz] of [[-0.78, -0.38], [0.78, -0.38], [-0.78, 0.38], [0.78, 0.38]]) {
        const leg = new THREE.Mesh(SHARED_GEOS.box, s.warehouseSteelMat);
        leg.scale.set(0.08, 0.80, 0.08);
        leg.position.set(lx, 0.40, lz);
        mGrp.add(leg);
      }
      const toolbox = new THREE.Mesh(SHARED_GEOS.box, s.extinguisherRedMat);
      toolbox.scale.set(0.48, 0.24, 0.26);
      toolbox.position.set(-0.32, 0.98, 0.05);
      const plywood = new THREE.Mesh(getSharedBoxGeo(1.2, 1.5, 0.05, 1.5), s.woodMat);
      plywood.position.set(0.95, 0.72, -0.32);
      plywood.rotation.z = 0.16;
      plywood.rotation.y = 0.22;
      mGrp.add(toolbox, plywood);
      group.add(mGrp);
    } else if (prop.kind === "FAKE_EXIT_SIGN") {
      const signGrp = new THREE.Group();
      signGrp.position.set(prop.x, 3.1, prop.z);
      signGrp.rotation.y = prop.rotY !== undefined ? prop.rotY : Math.PI;
      const housing = new THREE.Mesh(new THREE.BoxGeometry(1.02, 0.44, 0.14), s.gantryMat);
      const face = new THREE.Mesh(
        new THREE.PlaneGeometry(0.92, 0.34),
        getFakeExitSignMat(s, prop.signLang || "EXIT")
      );
      face.position.set(0, 0, 0.08);
      signGrp.add(housing, face);
      group.add(signGrp);
    } else if (prop.kind === "TUNNEL_ARCH") {
      // 40-segment smooth concrete highway tunnel arch + curved structural ribs
      const archGeo = new THREE.CylinderGeometry(
        prop.radius,
        prop.radius,
        prop.length,
        40,
        1,
        true,
        0,
        Math.PI
      );
      const arch = new THREE.Mesh(archGeo, s.hubConcreteMat);
      arch.position.set(prop.centerX, 0.2, prop.centerZ);
      if (prop.axis === "x") {
        arch.rotation.z = Math.PI / 2;
        arch.rotation.x = -Math.PI / 2;
      } else {
        arch.rotation.x = Math.PI / 2;
        arch.rotation.z = Math.PI / 2;
      }
      group.add(arch);

      for (let off = -9; off <= 9; off += 6) {
        const ribGeo = new THREE.TorusGeometry(prop.radius - 0.08, 0.14, 8, 28, Math.PI);
        const rib = new THREE.Mesh(ribGeo, s.gantryMat);
        if (prop.axis === "x") {
          rib.position.set(prop.centerX + off, 0.2, prop.centerZ);
          rib.rotation.y = Math.PI / 2;
        } else {
          rib.position.set(prop.centerX, 0.2, prop.centerZ + off);
        }
        group.add(rib);
      }
    } else if (prop.kind === "HIGHWAY_ROAD") {
      const isX = prop.axis === "x";
      const roadW = isX ? prop.length : prop.width;
      const roadD = isX ? prop.width : prop.length;
      const road = new THREE.Mesh(getSharedWorldPlaneGeo(roadW, roadD, 2.4), s.hubRoadMat);
      road.rotation.x = -Math.PI / 2;
      road.position.set(prop.centerX, 0.02, prop.centerZ);
      road.receiveShadow = true;
      group.add(road);

      for (let seg = -9; seg <= 9; seg += 4.5) {
        batch.add(SHARED_GEOS.plane, s.roadLineMat, {
          x: prop.centerX + (isX ? seg : 0),
          y: 0.032,
          z: prop.centerZ + (isX ? 0 : seg),
          rx: -Math.PI / 2,
          sx: isX ? 2.2 : 0.16,
          sy: isX ? 0.16 : 2.2,
        });
      }
      for (const offset of [-prop.width * 0.44, prop.width * 0.44]) {
        batch.add(SHARED_GEOS.plane, s.roadLineMat, {
          x: prop.centerX + (isX ? 0 : offset),
          y: 0.032,
          z: prop.centerZ + (isX ? offset : 0),
          rx: -Math.PI / 2,
          sx: isX ? prop.length : 0.14,
          sy: isX ? 0.14 : prop.length,
        });
      }
    } else if (prop.kind === "SIDEWALK_CURB") {
      const curb = new THREE.Mesh(getSharedBoxGeo(prop.length, 0.22, prop.width, 2.4), s.sidewalkMat);
      curb.position.set(prop.x, 0.11, prop.z);
      curb.receiveShadow = true;
      group.add(curb);
      for (let sx = -9; sx <= 9; sx += 6) {
        batch.add(SHARED_GEOS.box, s.curbRedGlowMat, {
          x: prop.x + sx,
          y: 0.23,
          z: prop.z,
          sx: 0.14,
          sy: 0.08,
          sz: 0.14,
        });
      }
    } else if (prop.kind === "TRAFFIC_GANTRY") {
      const isX = prop.axis === "x";
      const bar = new THREE.Mesh(
        new THREE.BoxGeometry(isX ? 0.24 : 7.6, 0.24, isX ? 7.6 : 0.24),
        s.gantryMat
      );
      bar.position.set(prop.x, 4.25, prop.z);
      group.add(bar);
      for (const [idx, off] of [-2.0, -0.7, 0.7, 2.0].entries()) {
        const box = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.52, 0.14), s.gantryMat);
        box.position.set(prop.x + (isX ? 0 : off), 4.18, prop.z + (isX ? off : 0));
        if (isX) box.rotation.y = Math.PI / 2;
        group.add(box);

        const faceMat = idx % 2 === 0 ? s.warnSignMat : s.redXSignMat;
        const f1 = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.46), faceMat);
        f1.position.copy(box.position);
        f1.position.x += isX ? 0.08 : 0;
        f1.position.z += isX ? 0 : 0.08;
        if (isX) f1.rotation.y = Math.PI / 2;
        const f2 = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.46), faceMat);
        f2.position.copy(box.position);
        f2.position.x -= isX ? 0.08 : 0;
        f2.position.z -= isX ? 0 : 0.08;
        f2.rotation.y = isX ? -Math.PI / 2 : Math.PI;
        group.add(f1, f2);
      }
    } else if (prop.kind === "VENT_FAN") {
      // High-poly 20-segment jet fan shroud + ceiling struts + nose cone + 6-blade spinning rotor
      const shroud = new THREE.Mesh(new THREE.CylinderGeometry(0.64, 0.64, 1.55, 20, 1, true), s.fanBodyMat);
      shroud.rotation.z = Math.PI / 2;
      shroud.position.set(prop.x, prop.y, prop.z);
      group.add(shroud);

      const frontRing = new THREE.Mesh(new THREE.TorusGeometry(0.64, 0.045, 8, 24), s.gantryMat);
      frontRing.rotation.y = Math.PI / 2;
      frontRing.position.set(prop.x - 0.77, prop.y, prop.z);
      group.add(frontRing);

      for (const sx of [-0.45, 0.45]) {
        const strut = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.85, 0.1), s.gantryMat);
        strut.position.set(prop.x + sx, prop.y + 0.82, prop.z);
        group.add(strut);
      }

      const rotorGroup = new THREE.Group();
      rotorGroup.position.set(prop.x, prop.y, prop.z);
      rotorGroup.userData = { isVentRotor: true };
      const hubCone = new THREE.Mesh(new THREE.SphereGeometry(0.18, 12, 10), s.gantryMat);
      rotorGroup.add(hubCone);
      for (let b = 0; b < 6; b += 1) {
        const blade = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.56, 0.14), s.hazardYellowMat);
        const angle = (b / 6) * Math.PI * 2;
        blade.position.set(0, Math.cos(angle) * 0.3, Math.sin(angle) * 0.3);
        blade.rotation.x = angle;
        blade.rotation.y = 0.35;
        rotorGroup.add(blade);
      }
      group.add(rotorGroup);
      ventFanRotors.push(rotorGroup);
    } else if (prop.kind === "BLUE_TUNNEL_SIGN") {
      const frame = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.46, 0.1), s.gantryMat);
      frame.position.set(prop.x, 2.15, prop.z);
      const face = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.4), s.blueExitSignMat);
      face.position.set(prop.x, 2.15, prop.z + 0.06);
      group.add(frame, face);
    } else if (prop.kind === "CHAMFER_RIB") {
      const isZ = prop.axis === "z";
      const hw = isZ ? 0.62 : 0.36;
      const hd = isZ ? 0.36 : 0.62;
      const pw = isZ ? 0.22 : 0.28;
      const pd = isZ ? 0.28 : 0.22;
      const haunchGeo = getSharedBoxGeo(hw, 0.62, hd, 2.0);
      const pilasterGeo = getSharedBoxGeo(pw, h, pd, 2.0);

      for (const side of (prop.sides || [-1, 1])) {
        batch.add(haunchGeo, mats.ceiling, {
          x: prop.x + (isZ ? side * 1.24 : 0),
          y: h - 0.22,
          z: prop.z + (isZ ? 0 : side * 1.24),
          rx: isZ ? 0 : Math.PI / 4,
          rz: isZ ? Math.PI / 4 : 0,
        });
        batch.add(pilasterGeo, mats.wall, {
          x: prop.x + (isZ ? side * 1.38 : 0),
          y: h * 0.5,
          z: prop.z + (isZ ? 0 : side * 1.38),
          receiveShadow: true,
        });
      }
    } else if (prop.kind === "SIDE_PIPE_RUN") {
      const isX = prop.axis === "x";
      for (const [py, pRad, pMat] of [
        [0.85, 0.08, s.rustPipeMat],
        [1.45, 0.11, s.darkPipeMat],
        [2.05, 0.09, s.rustPipeMat],
      ]) {
        batch.add(getSharedPipeGeometry(pRad, CELL_SIZE, 10), pMat, {
          x: prop.x,
          y: py,
          z: prop.z,
          rx: isX ? 0 : Math.PI / 2,
          rz: isX ? Math.PI / 2 : 0,
        });
        batch.add(getSharedPipeGeometry(pRad * 1.55, 0.09, 10), s.gantryMat, {
          x: prop.x,
          y: py,
          z: prop.z,
          rx: isX ? 0 : Math.PI / 2,
          rz: isX ? Math.PI / 2 : 0,
        });
      }
      batch.add(SHARED_GEOS.box, s.gantryMat, {
        x: prop.x,
        y: 1.45,
        z: prop.z,
        sx: isX ? 0.12 : 0.22,
        sy: 1.55,
        sz: isX ? 0.22 : 0.12,
      });

      if (prop.hasValve) {
        batch.add(getSharedPipeGeometry(0.03, 0.16, 8), s.brassMat, {
          x: prop.x,
          y: 1.45,
          z: prop.z,
          rx: isX ? Math.PI / 2 : 0,
          rz: isX ? 0 : Math.PI / 2,
        });
        batch.add(SHARED_GEOS.torusValve, s.valveRedMat, {
          x: prop.x,
          y: 1.45,
          z: prop.z,
          ry: isX ? 0 : Math.PI / 2,
        });
      }
    } else if (prop.kind === "BRICK_FRAGMENT") {
      const cosR = Math.cos(prop.rotY || 0);
      const sinR = Math.sin(prop.rotY || 0);
      for (const [bx, by, sx, sy] of [[-0.55, 0.42, 0.28, 0.78], [0.0, 1.25, 0.22, 1.15], [0.58, 2.05, 0.26, 0.92]]) {
        batch.add(SHARED_GEOS.box, s.brickFragmentMat, {
          x: prop.x + bx * cosR,
          y: by,
          z: prop.z - bx * sinR,
          ry: prop.rotY || 0,
          sx,
          sy,
          sz: 0.14,
          receiveShadow: true,
        });
      }
    } else if (prop.kind === "RISER_PIPE_BUNDLE") {
      const cosR = Math.cos(prop.rotY || 0);
      const sinR = Math.sin(prop.rotY || 0);
      batch.add(getSharedPipeGeometry(0.065, h - 0.15, 10), s.darkPipeMat, {
        x: prop.x - 0.08 * cosR,
        y: (h - 0.15) * 0.5,
        z: prop.z + 0.08 * sinR,
      });
      batch.add(getSharedPipeGeometry(0.05, h - 0.15, 10), s.rustPipeMat, {
        x: prop.x + 0.08 * cosR,
        y: (h - 0.15) * 0.5,
        z: prop.z - 0.08 * sinR,
      });
      batch.add(SHARED_GEOS.cyl10, s.brassMat, {
        x: prop.x - 0.08 * cosR + 0.06 * sinR,
        y: 1.48,
        z: prop.z + 0.08 * sinR + 0.06 * cosR,
        rx: Math.PI / 2,
        ry: prop.rotY || 0,
        sx: 0.075,
        sy: 0.05,
        sz: 0.075,
      });
    } else if (prop.kind === "FLOOR_GRATE") {
      batch.add(SHARED_GEOS.box, s.gantryMat, {
        x: prop.x,
        y: 0.008,
        z: prop.z,
        sx: 0.94,
        sy: 0.016,
        sz: 0.94,
      });
      batch.add(SHARED_GEOS.box, s.alcoveVoidMat, {
        x: prop.x,
        y: 0.016,
        z: prop.z,
        sx: 0.80,
        sy: 0.014,
        sz: 0.80,
      });
      for (let bar = -0.3; bar <= 0.31; bar += 0.15) {
        batch.add(SHARED_GEOS.box, s.warehouseSteelMat, {
          x: prop.x,
          y: 0.024,
          z: prop.z + bar,
          sx: 0.80,
          sy: 0.014,
          sz: 0.04,
        });
      }
    } else if (prop.kind === "CONDUIT_CABLE") {
      const len = prop.length || CHUNK_WORLD_SIZE;
      const isX = prop.axis === "x";
      for (const off of [-0.07, 0.07]) {
        batch.add(getSharedPipeGeometry(0.02, len, 6), s.crawlWireMat, {
          x: prop.x + (isX ? 0 : off),
          y: prop.y || 2.52,
          z: prop.z + (isX ? off : 0),
          rx: isX ? 0 : Math.PI / 2,
          rz: isX ? Math.PI / 2 : 0,
        });
      }
    } else if (prop.kind === "COLD_VENT") {
      batch.add(SHARED_GEOS.box, s.fanBodyMat, {
        x: prop.x,
        y: h - 0.12,
        z: prop.z,
        sx: 0.95,
        sy: 0.22,
        sz: 0.95,
      });
      batch.add(SHARED_GEOS.box, s.frostMat, {
        x: prop.x,
        y: h - 0.22,
        z: prop.z,
        sx: 0.82,
        sy: 0.04,
        sz: 0.82,
      });
      batch.add(SHARED_GEOS.plane, s.frostMat, {
        x: prop.x,
        y: 0.009,
        z: prop.z,
        rx: -Math.PI / 2,
        rz: 0.35,
        sx: 1.85,
        sy: 1.65,
      });
    } else if (prop.kind === "STEAM_VENT") {
      batch.add(getSharedPipeGeometry(0.28, 0.4, 12), s.rustPipeMat, {
        x: prop.x,
        y: h - 0.2,
        z: prop.z,
      });
      for (const [spIdx, yOff] of [0.45, 0.95].entries()) {
        const wisp = new THREE.Sprite(s.steamSpriteMat);
        wisp.position.set(prop.x, h - yOff, prop.z);
        wisp.scale.set(1.15 + spIdx * 0.45, 1.15 + spIdx * 0.45, 1);
        wisp.userData = { isSteamPlume: true };
        group.add(wisp);
        steamPlumes.push({
          sprite: wisp,
          baseY: h - 0.4,
          phase: (Math.abs(prop.x + prop.z) + spIdx * 1.7) % 3.14,
        });
      }
    } else if (prop.kind === "L3_TRANSFORMER") {
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      batch.add(getSharedBoxGeo(0.96, 1.92, 0.92, 1.5), s.transformerMat, {
        x: prop.x,
        y: 0.96,
        z: prop.z,
        ry: rot,
        castShadow: true,
        receiveShadow: true,
      });
      // Cooling fins along sides + twin porcelain HV bushings on top + amber LED
      for (const finOff of [-0.32, -0.1, 0.12, 0.34]) {
        batch.add(SHARED_GEOS.box, s.gantryMat, {
          x: prop.x + finOff * cosR,
          y: 0.96,
          z: prop.z - finOff * sinR,
          ry: rot,
          sx: 0.06,
          sy: 1.65,
          sz: 1.02,
        });
      }
      for (const bushOff of [-0.26, 0.26]) {
        batch.add(getSharedPipeGeometry(0.08, 0.34, 8), s.l4WhitePillarMat, {
          x: prop.x + bushOff * cosR,
          y: 2.08,
          z: prop.z - bushOff * sinR,
        });
      }
      batch.add(SHARED_GEOS.box, s.warningLedMat, {
        x: prop.x + 0.49 * sinR,
        y: 1.56,
        z: prop.z + 0.49 * cosR,
        ry: rot,
        sx: 0.16,
        sy: 0.09,
        sz: 0.04,
      });
    } else if (prop.kind === "L3_WIRE_BUNDLE") {
      const isZ = prop.axis === "z";
      batch.add(getSharedPipeGeometry(0.06, prop.length, 8), s.crawlWireMat, {
        x: prop.x,
        y: prop.y,
        z: prop.z,
        rx: isZ ? Math.PI / 2 : 0,
        rz: isZ ? 0 : Math.PI / 2,
      });
    } else if (prop.kind === "L3_ROOM_SIGN") {
      batch.add(SHARED_GEOS.box, s.warnSignMat, {
        x: prop.x,
        y: 1.82,
        z: prop.z,
        ry: prop.rotY || 0,
        sx: 0.62,
        sy: 0.38,
        sz: 0.04,
      });
    } else if (prop.kind === "L3_IRON_GATE") {
      // Spans 2.4m bay doorway with right half latched and left side swung slightly ajar so corridor stays passable
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      for (const barOff of [0.15, 0.42, 0.69, 0.96]) {
        batch.add(getSharedPipeGeometry(0.028, h - 0.1, 8), s.l3IronGateMat, {
          x: prop.x + barOff * cosR,
          y: (h - 0.1) * 0.5,
          z: prop.z - barOff * sinR,
        });
      }
      for (const railY of [0.35, 1.45, h - 0.28]) {
        batch.add(SHARED_GEOS.box, s.l3IronGateMat, {
          x: prop.x + 0.55 * cosR,
          y: railY,
          z: prop.z - 0.55 * sinR,
          ry: rot,
          sx: 1.15,
          sy: 0.06,
          sz: 0.06,
        });
      }
      batch.add(SHARED_GEOS.box, s.l3OutOfBoundsMat, {
        x: prop.x,
        y: h - 0.18,
        z: prop.z,
        ry: rot,
        sx: 2.35,
        sy: 0.24,
        sz: 0.08,
      });
    } else if (prop.kind === "L3_TRAFFIC_CONE") {
      const rot = prop.rotY || 0;
      batch.add(SHARED_GEOS.box, s.fanBodyMat, {
        x: prop.x,
        y: 0.025,
        z: prop.z,
        ry: rot,
        sx: 0.38,
        sy: 0.05,
        sz: 0.38,
      });
      batch.add(SHARED_GEOS.arrowHead, s.l3ConeOrangeMat, {
        x: prop.x,
        y: 0.36,
        z: prop.z,
        sx: 0.85,
        sy: 2.6,
        sz: 0.85,
      });
      batch.add(getSharedPipeGeometry(0.11, 0.11, 10), s.l4WhitePillarMat, {
        x: prop.x,
        y: 0.34,
        z: prop.z,
      });
    } else if (prop.kind === "L3_ELEC_ROOM") {
      batch.add(getSharedBoxGeo(1.15, 2.05, 0.36, 1.5), s.transformerMat, {
        x: prop.x,
        y: 1.02,
        z: prop.z,
        ry: prop.rotY || 0,
        castShadow: true,
      });
      batch.add(SHARED_GEOS.box, s.l3Sign447Mat, {
        x: prop.x,
        y: 2.22,
        z: prop.z,
        ry: prop.rotY || 0,
        sx: 0.96,
        sy: 0.28,
        sz: 0.05,
      });
      batch.add(SHARED_GEOS.box, s.warningLedMat, {
        x: prop.x,
        y: 1.72,
        z: prop.z - 0.19,
        sx: 0.18,
        sy: 0.1,
        sz: 0.04,
      });
    } else if (prop.kind === "L3_WATER_TUNNEL") {
      batch.add(SHARED_GEOS.plane, s.l3DeepWaterMat, {
        x: prop.x,
        y: 0.018,
        z: prop.z,
        rx: -Math.PI / 2,
        sx: 4.2,
        sy: 3.0,
      });
      for (const dz of [-1.48, 1.48]) {
        batch.add(getSharedBoxGeo(4.3, 0.16, 0.16, 1.5), s.fanBodyMat, {
          x: prop.x,
          y: 0.08,
          z: prop.z + dz,
        });
      }
      for (let gx = -1.8; gx <= 1.8; gx += 0.45) {
        batch.add(SHARED_GEOS.box, s.l3GrateMat, {
          x: prop.x + gx,
          y: 0.045,
          z: prop.z,
          sx: 0.08,
          sy: 0.04,
          sz: 2.8,
        });
      }
    } else if (prop.kind === "L3_MANHOLE" || prop.kind === "L11_MANHOLE") {
      batch.add(getSharedPipeGeometry(0.48, 0.05, 14), s.fanBodyMat, {
        x: prop.x,
        y: 0.025,
        z: prop.z,
      });
    } else if (prop.kind === "L4_RAIN_WINDOW") {
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const inX = sinR;
      const inZ = cosR;
      // Full 4-sided aluminum sash frame (compact 3.04m width avoids corner clipping — IMG_2182/2183)
      batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: prop.x, y: 0.72, z: prop.z, ry: rot, sx: 3.08, sy: 0.1, sz: 0.15 });
      batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: prop.x, y: 2.72, z: prop.z, ry: rot, sx: 3.08, sy: 0.11, sz: 0.15 });
      // Rain glass plane slightly recessed behind blind valance (zero Z-fighting)
      batch.add(SHARED_GEOS.box, s.rainWindowMat, {
        x: prop.x - inX * 0.025,
        y: 1.72,
        z: prop.z - inZ * 0.025,
        ry: rot,
        sx: 2.94,
        sy: 1.9,
        sz: 0.04,
      });
      for (const mx of [-1.47, -0.49, 0.49, 1.47]) {
        batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, {
          x: prop.x + mx * cosR,
          y: 1.72,
          z: prop.z - mx * sinR,
          ry: rot,
          sx: 0.08,
          sy: 2.04,
          sz: 0.12,
        });
      }
      // Horizontal venetian blind valance offset cleanly inside room face
      batch.add(SHARED_GEOS.box, s.l4BlindsMat, {
        x: prop.x + inX * 0.05,
        y: 2.48,
        z: prop.z + inZ * 0.05,
        ry: rot,
        sx: 2.86,
        sy: 0.36,
        sz: 0.05,
      });
      // Subtle pleated office drapery panels tucked strictly inside outer sash jambs
      for (const sx of [-1.30, 1.30]) {
        batch.add(SHARED_GEOS.box, s.l4CurtainMat, {
          x: prop.x + sx * cosR + inX * 0.08,
          y: 1.72,
          z: prop.z - sx * sinR + inZ * 0.08,
          ry: rot,
          sx: 0.24,
          sy: 1.94,
          sz: 0.04,
        });
      }
    } else if (prop.kind === "L4_OFFICE_DOOR") {
      // Repeating commercial office doorway: upper lintel wall to ceiling + aluminum frame + inward-opening double doors
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const halfW = 0.9;
      const headerTopY = 2.23;
      const lintelH = Math.max(0.1, h - headerTopY);
      // Continuous upper lintel wall sealing opening up to ceiling (fixes vertical sky/ceiling slit)
      batch.add(getSharedBoxGeo(1.8, lintelH, 0.22, 3.0), mats.wall, {
        x: prop.x,
        y: headerTopY + lintelH * 0.5,
        z: prop.z,
        ry: rot,
        receiveShadow: true,
      });
      // Outer brushed pale aluminum header & jamb frame (softened vs stark black, Level4altbg.png)
      batch.add(SHARED_GEOS.box, s.l4DoorFrameMat, { x: prop.x, y: 2.18, z: prop.z, ry: rot, sx: 1.88, sy: 0.1, sz: 0.25 });
      for (const sgn of [-1, 1]) {
        batch.add(SHARED_GEOS.box, s.l4DoorFrameMat, {
          x: prop.x + cosR * halfW * sgn,
          y: 1.09,
          z: prop.z - sinR * halfW * sgn,
          ry: rot,
          sx: 0.08,
          sy: 2.18,
          sz: 0.25,
        });
      }
      if (!prop.openWide) {
        // Matched double doors (0.86m x 2 = 1.72m exact fit inside frame), both swinging ~68 deg INWARD toward rooms
        const leafW = 0.86;
        const leafH = 2.13;
        const swing = 1.18;
        // Left leaf hinged at inner left jamb (-0.86)
        const angL = rot - swing;
        const hxL = prop.x - cosR * 0.86;
        const hzL = prop.z + sinR * 0.86;
        batch.add(SHARED_GEOS.box, s.l4OfficeDoorMat, {
          x: hxL + Math.cos(angL) * (leafW * 0.5),
          y: leafH * 0.5,
          z: hzL - Math.sin(angL) * (leafW * 0.5),
          ry: angL,
          sx: leafW,
          sy: leafH,
          sz: 0.045,
        });
        batch.add(SHARED_GEOS.box, s.l4KickplateMat, {
          x: hxL + Math.cos(angL) * (leafW * 0.5),
          y: 0.14,
          z: hzL - Math.sin(angL) * (leafW * 0.5),
          ry: angL,
          sx: leafW - 0.02,
          sy: 0.22,
          sz: 0.052,
        });
        batch.add(SHARED_GEOS.box, s.rimMat, {
          x: hxL + Math.cos(angL) * 0.74,
          y: 0.98,
          z: hzL - Math.sin(angL) * 0.74,
          ry: angL,
          sx: 0.12,
          sy: 0.03,
          sz: 0.11,
        });
        // Right leaf hinged at inner right jamb (+0.86)
        const angR = rot + swing;
        const hxR = prop.x + cosR * 0.86;
        const hzR = prop.z - sinR * 0.86;
        batch.add(SHARED_GEOS.box, s.l4OfficeDoorMat, {
          x: hxR - Math.cos(angR) * (leafW * 0.5),
          y: leafH * 0.5,
          z: hzR + Math.sin(angR) * (leafW * 0.5),
          ry: angR,
          sx: leafW,
          sy: leafH,
          sz: 0.045,
        });
        batch.add(SHARED_GEOS.box, s.l4KickplateMat, {
          x: hxR - Math.cos(angR) * (leafW * 0.5),
          y: 0.14,
          z: hzR + Math.sin(angR) * (leafW * 0.5),
          ry: angR,
          sx: leafW - 0.02,
          sy: 0.22,
          sz: 0.052,
        });
        batch.add(SHARED_GEOS.box, s.rimMat, {
          x: hxR - Math.cos(angR) * 0.74,
          y: 0.98,
          z: hzR + Math.sin(angR) * 0.74,
          ry: angR,
          sx: 0.12,
          sy: 0.03,
          sz: 0.11,
        });
      }
    } else if (prop.kind === "L4_CLOSED_DOOR") {
      // Solid-backed closed corporate suite door (Level4altbg.png style, zero sightline leak)
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      batch.add(SHARED_GEOS.box, s.l4DoorFrameMat, { x: prop.x, y: 2.18, z: prop.z, ry: rot, sx: 1.06, sy: 0.09, sz: 0.09 });
      for (const sgn of [-1, 1]) {
        batch.add(SHARED_GEOS.box, s.l4DoorFrameMat, {
          x: prop.x + cosR * 0.50 * sgn,
          y: 1.09,
          z: prop.z - sinR * 0.50 * sgn,
          ry: rot,
          sx: 0.07,
          sy: 2.18,
          sz: 0.09,
        });
      }
      batch.add(SHARED_GEOS.box, s.l4OfficeDoorMat, { x: prop.x, y: 1.07, z: prop.z, ry: rot, sx: 0.93, sy: 2.14, sz: 0.065 });
      batch.add(SHARED_GEOS.box, s.l4KickplateMat, { x: prop.x + sinR * 0.008, y: 0.14, z: prop.z + cosR * 0.008, ry: rot, sx: 0.89, sy: 0.22, sz: 0.07 });
      batch.add(SHARED_GEOS.box, s.rimMat, {
        x: prop.x + cosR * 0.34 + sinR * 0.055,
        y: 0.98,
        z: prop.z - sinR * 0.34 + cosR * 0.055,
        ry: rot,
        sx: 0.11,
        sy: 0.03,
        sz: 0.06,
      });
      // Dead/missing switch plate next to door (Fandom lore detail)
      batch.add(SHARED_GEOS.box, s.l4WhitePillarMat, {
        x: prop.x + cosR * 0.68 + sinR * 0.04,
        y: 1.18,
        z: prop.z - sinR * 0.68 + cosR * 0.04,
        ry: rot,
        sx: 0.09,
        sy: 0.13,
        sz: 0.02,
      });
    } else if (prop.kind === "L4_CEILING_GAP") {
      // Missing dark acoustic ceiling panel cavity (Level4RewriteBackground.gif)
      batch.add(SHARED_GEOS.box, s.l4DoorFrameMat, { x: prop.x, y: h - 0.015, z: prop.z, sx: 1.24, sy: 0.03, sz: 0.64 });
      batch.add(SHARED_GEOS.box, s.l4CeilingGapMat, { x: prop.x, y: h - 0.025, z: prop.z, sx: 1.16, sy: 0.03, sz: 0.56 });
    } else if (prop.kind === "L4_DEAD_TROFFER") {
      // Unlit non-functional drop-ceiling fluorescent troffer
      batch.add(SHARED_GEOS.box, s.l4DoorFrameMat, { x: prop.x, y: h - 0.015, z: prop.z, sx: 1.24, sy: 0.03, sz: 0.64 });
      batch.add(SHARED_GEOS.box, s.l4DeadTrofferMat, { x: prop.x, y: h - 0.025, z: prop.z, sx: 1.16, sy: 0.025, sz: 0.56 });
    } else if (prop.kind === "L4_WATER_COOLER") {
      // Iconic Wikidot / Escape the Backrooms water cooler dispenser
      const rot = prop.rotY || 0;
      const sinR = Math.sin(rot);
      const cosR = Math.cos(rot);
      batch.add(SHARED_GEOS.box, s.l4CoolerBodyMat, { x: prop.x, y: 0.48, z: prop.z, ry: rot, sx: 0.34, sy: 0.96, sz: 0.34, castShadow: true });
      batch.add(SHARED_GEOS.box, s.l4DoorFrameMat, {
        x: prop.x + sinR * 0.14,
        y: 0.72,
        z: prop.z + cosR * 0.14,
        ry: rot,
        sx: 0.24,
        sy: 0.04,
        sz: 0.1,
      });
      batch.add(SHARED_GEOS.box, s.l4BaseboardMat, {
        x: prop.x + sinR * 0.145,
        y: 0.84,
        z: prop.z + cosR * 0.145,
        ry: rot,
        sx: 0.18,
        sy: 0.14,
        sz: 0.06,
      });
      batch.add(getSharedPipeGeometry(0.135, 0.38, 12), s.l4CoolerBottleMat, { x: prop.x, y: 1.15, z: prop.z });
      batch.add(getSharedPipeGeometry(0.055, 0.06, 10), s.l4CoolerBottleMat, { x: prop.x, y: 0.98, z: prop.z });
    } else if (prop.kind === "L4_EXIT_SIGN") {
      const rot = prop.rotY || 0;
      batch.add(SHARED_GEOS.box, s.l4WhitePillarMat, { x: prop.x, y: 2.48, z: prop.z, ry: rot, sx: 0.44, sy: 0.22, sz: 0.06 });
      batch.add(SHARED_GEOS.box, s.l4ExitSignMat, {
        x: prop.x + Math.sin(rot) * 0.032,
        y: 2.48,
        z: prop.z + Math.cos(rot) * 0.032,
        ry: rot,
        sx: 0.38,
        sy: 0.16,
        sz: 0.015,
      });
    } else if (prop.kind === "L4_POWER_POLE") {
      // Thin vertical steel electrical utility pole with grounded floor boot + ceiling mounting flange (fixes floating top tip in IMG_2186)
      batch.add(getSharedPipeGeometry(0.032, h, 8), s.l4DoorFrameMat, { x: prop.x, y: h * 0.5, z: prop.z });
      batch.add(SHARED_GEOS.box, s.l4BaseboardMat, { x: prop.x, y: 0.05, z: prop.z, sx: 0.14, sy: 0.10, sz: 0.14 });
      batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: prop.x, y: h - 0.03, z: prop.z, sx: 0.18, sy: 0.06, sz: 0.18 });
      batch.add(SHARED_GEOS.box, s.l4DoorFrameMat, { x: prop.x, y: 0.42, z: prop.z, sx: 0.09, sy: 0.18, sz: 0.09 });
    } else if (prop.kind === "L4_CUBICLE") {
      batch.add(getSharedBoxGeo(1.65, 1.32, 0.1, 1.5), s.cubicleMat, { x: prop.x, y: 0.66, z: prop.z - 0.78, receiveShadow: true });
      batch.add(getSharedBoxGeo(0.1, 1.32, 1.55, 1.5), s.cubicleMat, { x: prop.x - 0.78, y: 0.66, z: prop.z + 0.05, receiveShadow: true });
      // Aluminum top rail & dark kick baseboard trim
      batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: prop.x, y: 1.33, z: prop.z - 0.78, sx: 1.67, sy: 0.04, sz: 0.12 });
      batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: prop.x - 0.78, y: 1.33, z: prop.z + 0.05, sx: 0.12, sy: 0.04, sz: 1.57 });
      batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: prop.x, y: 0.05, z: prop.z - 0.78, sx: 1.67, sy: 0.1, sz: 0.11 });
      batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: prop.x - 0.78, y: 0.05, z: prop.z + 0.05, sx: 0.11, sy: 0.1, sz: 1.57 });
      // Desk (top y=0.74) + grounded monitor (stand base + neck + bezel + screen) + keyboard
      batch.add(getSharedBoxGeo(1.35, 0.74, 0.64, 1.2), s.deskWoodMat, { x: prop.x + 0.05, y: 0.37, z: prop.z - 0.4, castShadow: true });
      batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: prop.x + 0.05, y: 0.752, z: prop.z - 0.52, sx: 0.2, sy: 0.02, sz: 0.16 });
      batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: prop.x + 0.05, y: 0.82, z: prop.z - 0.54, sx: 0.05, sy: 0.13, sz: 0.04 });
      batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: prop.x + 0.05, y: 0.99, z: prop.z - 0.52, sx: 0.48, sy: 0.32, sz: 0.04 });
      batch.add(SHARED_GEOS.box, s.monitorScreenMat, { x: prop.x + 0.05, y: 0.99, z: prop.z - 0.495, sx: 0.43, sy: 0.27, sz: 0.01 });
      batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: prop.x + 0.05, y: 0.755, z: prop.z - 0.26, sx: 0.42, sy: 0.02, sz: 0.15 });
    } else if (prop.kind === "L4_CUBICLE_ROW") {
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      for (const off of [-1.45, 0, 1.45]) {
        const px = prop.x + off * cosR;
        const pz = prop.z - off * sinR;
        batch.add(getSharedBoxGeo(1.34, 0.74, 0.64, 1.2), s.deskWoodMat, { x: px, y: 0.37, z: pz, ry: rot, castShadow: true });
        batch.add(getSharedBoxGeo(1.36, 1.32, 0.08, 1.2), s.cubicleMat, { x: px - 0.35 * sinR, y: 0.66, z: pz - 0.35 * cosR, ry: rot });
        batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: px - 0.35 * sinR, y: 1.33, z: pz - 0.35 * cosR, ry: rot, sx: 1.38, sy: 0.04, sz: 0.1 });
        batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: px - 0.35 * sinR, y: 0.05, z: pz - 0.35 * cosR, ry: rot, sx: 1.38, sy: 0.1, sz: 0.09 });
        // Grounded monitor with stand + bezel + screen + keyboard
        batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: px - 0.14 * sinR, y: 0.752, z: pz - 0.14 * cosR, ry: rot, sx: 0.2, sy: 0.02, sz: 0.16 });
        batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: px - 0.16 * sinR, y: 0.82, z: pz - 0.16 * cosR, ry: rot, sx: 0.05, sy: 0.13, sz: 0.04 });
        batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: px - 0.14 * sinR, y: 0.99, z: pz - 0.14 * cosR, ry: rot, sx: 0.48, sy: 0.32, sz: 0.04 });
        batch.add(SHARED_GEOS.box, s.monitorScreenMat, { x: px - 0.115 * sinR, y: 0.99, z: pz - 0.115 * cosR, ry: rot, sx: 0.43, sy: 0.27, sz: 0.01 });
        batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: px + 0.12 * sinR, y: 0.755, z: pz + 0.12 * cosR, ry: rot, sx: 0.42, sy: 0.02, sz: 0.15 });
        // Multi-piece rolling ergonomic chair (cross base + pedestal + seat + backrest + armrests)
        const cxChair = px + 0.6 * sinR;
        const czChair = pz + 0.6 * cosR;
        batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: cxChair, y: 0.04, z: czChair, ry: rot, sx: 0.48, sy: 0.04, sz: 0.06 });
        batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: cxChair, y: 0.04, z: czChair, ry: rot + Math.PI / 2, sx: 0.48, sy: 0.04, sz: 0.06 });
        batch.add(getSharedPipeGeometry(0.035, 0.4, 8), s.l4GlassFrameMat, { x: cxChair, y: 0.24, z: czChair });
        batch.add(getSharedBoxGeo(0.48, 0.07, 0.46, 1.0), s.l4OfficeChairMat, { x: cxChair, y: 0.46, z: czChair, ry: rot });
        batch.add(getSharedBoxGeo(0.46, 0.46, 0.06, 1.0), s.l4OfficeChairMat, { x: cxChair + 0.2 * sinR, y: 0.72, z: czChair + 0.2 * cosR, ry: rot });
        for (const ax of [-0.24, 0.24]) {
          batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: cxChair + ax * cosR, y: 0.59, z: czChair - ax * sinR, ry: rot, sx: 0.04, sy: 0.04, sz: 0.3 });
        }
      }
    } else if (prop.kind === "L4_GLASS_PARTITION") {
      // Full enclosed 3-sided aluminum-framed glass conference room (7.2m x 4.2m) + table & 6 multi-piece chairs
      batch.add(SHARED_GEOS.box, s.l4GlassPaneMat, { x: prop.x, y: h * 0.5, z: prop.z - 2.05, sx: 7.1, sy: h - 0.16, sz: 0.04 });
      batch.add(SHARED_GEOS.box, s.l4GlassPaneMat, { x: prop.x - 3.55, y: h * 0.5, z: prop.z, sx: 0.04, sy: h - 0.16, sz: 4.1 });
      batch.add(SHARED_GEOS.box, s.l4GlassPaneMat, { x: prop.x + 3.55, y: h * 0.5, z: prop.z, sx: 0.04, sy: h - 0.16, sz: 4.1 });
      // North frame mullions + header + floor track
      for (const mx of [-3.55, -1.2, 1.2, 3.55]) {
        batch.add(getSharedBoxGeo(0.08, h, 0.08, 1.0), s.l4GlassFrameMat, { x: prop.x + mx, y: h * 0.5, z: prop.z - 2.05 });
      }
      batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: prop.x, y: h - 0.06, z: prop.z - 2.05, sx: 7.2, sy: 0.12, sz: 0.09 });
      batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: prop.x, y: 0.04, z: prop.z - 2.05, sx: 7.2, sy: 0.08, sz: 0.09 });
      // West & East frame mullions + headers + floor tracks
      for (const sx of [-3.55, 3.55]) {
        for (const mz of [0.0, 2.05]) {
          batch.add(getSharedBoxGeo(0.08, h, 0.08, 1.0), s.l4GlassFrameMat, { x: prop.x + sx, y: h * 0.5, z: prop.z + mz });
        }
        batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: prop.x + sx, y: h - 0.06, z: prop.z, sx: 0.09, sy: 0.12, sz: 4.18 });
        batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: prop.x + sx, y: 0.04, z: prop.z, sx: 0.09, sy: 0.08, sz: 4.18 });
      }
      batch.add(getSharedBoxGeo(3.0, 0.76, 1.1, 1.5), s.deskWoodMat, { x: prop.x, y: 0.38, z: prop.z, castShadow: true });
      for (const cxOff of [-0.95, 0, 0.95]) {
        for (const czOff of [-0.78, 0.78]) {
          const chX = prop.x + cxOff;
          const chZ = prop.z + czOff;
          const backSign = czOff > 0 ? 1 : -1;
          batch.add(getSharedPipeGeometry(0.03, 0.42, 8), s.l4GlassFrameMat, { x: chX, y: 0.21, z: chZ });
          batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: chX, y: 0.03, z: chZ, sx: 0.44, sy: 0.04, sz: 0.06 });
          batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: chX, y: 0.03, z: chZ, sx: 0.06, sy: 0.04, sz: 0.44 });
          batch.add(getSharedBoxGeo(0.46, 0.07, 0.44, 1.0), s.l4OfficeChairMat, { x: chX, y: 0.45, z: chZ });
          batch.add(getSharedBoxGeo(0.44, 0.44, 0.06, 1.0), s.l4OfficeChairMat, { x: chX, y: 0.7, z: chZ + backSign * 0.19 });
        }
      }
    } else if (prop.kind === "L4_OFFICE_DESK") {
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      batch.add(getSharedBoxGeo(1.42, 0.76, 0.72, 1.5), s.deskWoodMat, { x: prop.x, y: 0.38, z: prop.z, ry: rot, castShadow: true });
      // Grounded monitor stand + bezel + screen + keyboard
      batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: prop.x - 0.14 * sinR, y: 0.772, z: prop.z - 0.14 * cosR, ry: rot, sx: 0.2, sy: 0.02, sz: 0.16 });
      batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: prop.x - 0.16 * sinR, y: 0.84, z: prop.z - 0.16 * cosR, ry: rot, sx: 0.05, sy: 0.13, sz: 0.04 });
      batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: prop.x - 0.14 * sinR, y: 1.01, z: prop.z - 0.14 * cosR, ry: rot, sx: 0.5, sy: 0.34, sz: 0.04 });
      batch.add(SHARED_GEOS.box, s.monitorScreenMat, { x: prop.x - 0.115 * sinR, y: 1.01, z: prop.z - 0.115 * cosR, ry: rot, sx: 0.45, sy: 0.29, sz: 0.01 });
      batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: prop.x + 0.14 * sinR, y: 0.775, z: prop.z + 0.14 * cosR, ry: rot, sx: 0.44, sy: 0.02, sz: 0.15 });
      // Multi-piece office chair
      const cxChair = prop.x + 0.62 * sinR;
      const czChair = prop.z + 0.62 * cosR;
      batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: cxChair, y: 0.04, z: czChair, ry: rot, sx: 0.46, sy: 0.04, sz: 0.06 });
      batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: cxChair, y: 0.04, z: czChair, ry: rot + Math.PI / 2, sx: 0.46, sy: 0.04, sz: 0.06 });
      batch.add(getSharedPipeGeometry(0.035, 0.4, 8), s.l4GlassFrameMat, { x: cxChair, y: 0.24, z: czChair });
      batch.add(getSharedBoxGeo(0.48, 0.07, 0.46, 1.0), s.l4OfficeChairMat, { x: cxChair, y: 0.46, z: czChair, ry: rot });
      batch.add(getSharedBoxGeo(0.46, 0.46, 0.06, 1.0), s.l4OfficeChairMat, { x: cxChair + 0.2 * sinR, y: 0.72, z: czChair + 0.2 * cosR, ry: rot });
    } else if (prop.kind === "L4_VENDING_MACHINE") {
      const rot = prop.rotY || 0;
      const sinR = Math.sin(rot);
      const cosR = Math.cos(rot);
      batch.add(getSharedBoxGeo(0.98, 2.02, 0.78, 1.5), s.vendingChassisMat, {
        x: prop.x,
        y: 1.01,
        z: prop.z,
        ry: rot,
        castShadow: true,
      });
      // Properly rotated front illuminated display panel + bezel + dark dispensing slot
      batch.add(SHARED_GEOS.box, s.vendingFrontMat, {
        x: prop.x + 0.40 * sinR,
        y: 1.24,
        z: prop.z + 0.40 * cosR,
        ry: rot,
        sx: 0.74,
        sy: 1.08,
        sz: 0.04,
      });
      batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, {
        x: prop.x + 0.40 * sinR,
        y: 0.42,
        z: prop.z + 0.40 * cosR,
        ry: rot,
        sx: 0.72,
        sy: 0.34,
        sz: 0.05,
      });
    } else if (prop.kind === "L11_SIDEWALK") {
      batch.add(getSharedBoxGeo(prop.w, 0.18, prop.d, 2.4), s.sidewalkMat, {
        x: prop.x,
        y: 0.09,
        z: prop.z,
        receiveShadow: true,
      });
    } else if (prop.kind === "L11_ROAD_MARKING") {
      const isZ = prop.axis === "z";
      for (const gap of [-0.14, 0.14]) {
        batch.add(SHARED_GEOS.plane, s.l11YellowLineMat, {
          x: prop.x + (isZ ? gap : 0),
          y: 0.02,
          z: prop.z + (isZ ? 0 : gap),
          rx: -Math.PI / 2,
          sx: isZ ? 0.11 : prop.length,
          sy: isZ ? prop.length : 0.11,
        });
      }
    } else if (prop.kind === "L11_TRAFFIC_LIGHT") {
      const tGrp = new THREE.Group();
      tGrp.position.set(prop.x, 0, prop.z);
      tGrp.rotation.y = prop.rotY || 0;
      tGrp.userData = { isTrafficLight: true };
      const pole = new THREE.Mesh(getSharedPipeGeometry(0.11, 5.2, 8), s.gantryMat);
      pole.position.y = 2.6;
      const arm = new THREE.Mesh(getSharedPipeGeometry(0.075, 3.2, 8), s.gantryMat);
      arm.rotation.z = Math.PI / 2;
      arm.position.set(-1.6, 5.05, 0);
      const head = new THREE.Mesh(getSharedBoxGeo(0.36, 1.05, 0.36, 1.0), s.gantryMat);
      head.position.set(-2.9, 4.75, 0);
      const redOrb = new THREE.Mesh(SHARED_GEOS.box, s.trafficRedMat);
      redOrb.scale.set(0.18, 0.18, 0.4);
      redOrb.position.set(-2.9, 5.05, 0);
      const yelOrb = new THREE.Mesh(SHARED_GEOS.box, s.trafficYellowMat);
      yelOrb.scale.set(0.18, 0.18, 0.4);
      yelOrb.position.set(-2.9, 4.75, 0);
      const grnOrb = new THREE.Mesh(SHARED_GEOS.box, s.trafficGreenMat);
      grnOrb.scale.set(0.18, 0.18, 0.4);
      grnOrb.position.set(-2.9, 4.45, 0);
      tGrp.add(pole, arm, head, redOrb, yelOrb, grnOrb);
      group.add(tGrp);
      l11TrafficLights.push({ group: tGrp, redOrb, yelOrb, grnOrb, phase: prop.phase || 0 });
    } else if (prop.kind === "L11_STREET_SIGN") {
      batch.add(getSharedPipeGeometry(0.05, 3.0, 8), s.gantryMat, { x: prop.x, y: 1.5, z: prop.z });
      batch.add(SHARED_GEOS.box, s.l11SignMat, { x: prop.x, y: 2.85, z: prop.z, sx: 0.96, sy: 0.3, sz: 0.05 });
    } else if (prop.kind === "L11_STREET_LAMP") {
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      batch.add(getSharedPipeGeometry(0.09, 6.8, 8), s.gantryMat, { x: prop.x, y: 3.4, z: prop.z });
      batch.add(getSharedPipeGeometry(0.055, 1.5, 8), s.gantryMat, {
        x: prop.x - 0.72 * cosR,
        y: 6.72,
        z: prop.z + 0.72 * sinR,
        ry: rot,
        rz: Math.PI / 2,
      });
      batch.add(SHARED_GEOS.box, s.maintLightMat, {
        x: prop.x - 1.35 * cosR,
        y: 6.66,
        z: prop.z + 1.35 * sinR,
        ry: rot,
        sx: 0.62,
        sy: 0.14,
        sz: 0.32,
      });
    } else if (prop.kind === "L11_CROSSWALK") {
      const isZ = prop.axis === "z";
      for (let sIdx = -3; sIdx <= 3; sIdx += 1) {
        const stripeOff = sIdx * 0.85;
        batch.add(SHARED_GEOS.plane, s.l11CrosswalkMat, {
          x: prop.x + (isZ ? 0 : stripeOff),
          y: 0.025,
          z: prop.z + (isZ ? stripeOff : 0),
          rx: -Math.PI / 2,
          sx: isZ ? 2.6 : 0.42,
          sy: isZ ? 0.42 : 2.6,
        });
      }
    } else if (prop.kind === "L11_DEAD_PLANTER") {
      batch.add(getSharedBoxGeo(1.8, 0.46, 1.8, 1.5), s.sidewalkMat, {
        x: prop.x,
        y: 0.23,
        z: prop.z,
        receiveShadow: true,
      });
      batch.add(getSharedBoxGeo(1.45, 0.12, 1.45, 1.2), s.l11PlanterSoilMat, {
        x: prop.x,
        y: 0.44,
        z: prop.z,
      });
      batch.add(getSharedPipeGeometry(0.11, 2.5, 8), s.l11DeadTreeMat, {
        x: prop.x,
        y: 1.65,
        z: prop.z,
        castShadow: true,
      });
      batch.add(getSharedPipeGeometry(0.05, 1.2, 6), s.l11DeadTreeMat, {
        x: prop.x + 0.35,
        y: 2.35,
        z: prop.z,
        rz: -0.65,
      });
      batch.add(getSharedPipeGeometry(0.05, 1.1, 6), s.l11DeadTreeMat, {
        x: prop.x - 0.32,
        y: 2.15,
        z: prop.z + 0.18,
        rz: 0.58,
      });
    } else if (prop.kind === "L11_HOLLOW_LOBBY") {
      batch.add(getSharedBoxGeo(5.8, 0.21, 2.2, 2.0), s.l11LobbyFloorMat, {
        x: prop.x,
        y: 0.105,
        z: prop.z - 0.3,
        receiveShadow: true,
      });
      for (const mx of [-2.7, -0.9, 0.9, 2.7]) {
        batch.add(getSharedBoxGeo(0.12, 3.6, 0.14, 1.0), s.l4GlassFrameMat, {
          x: prop.x + mx,
          y: 1.9,
          z: prop.z - 0.04,
        });
      }
      batch.add(SHARED_GEOS.box, s.l11StorefrontGlassMat, {
        x: prop.x,
        y: 1.9,
        z: prop.z - 0.02,
        sx: 5.5,
        sy: 3.4,
        sz: 0.06,
      });
    } else if (prop.kind === "L11_JAPANESE_HOUSE") {
      // Full-scale two-story Kyoto machiya inn plot facing west sidewalk
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      batch.add(getSharedBoxGeo(4.2, 4.4, 5.2, 2.0), s.l11JpPlasterMat, {
        x: prop.x,
        y: 2.2,
        z: prop.z,
        ry: rot,
        castShadow: true,
      });
      for (const cxOff of [-2.05, 2.05]) {
        for (const czOff of [-2.55, 2.55]) {
          batch.add(getSharedBoxGeo(0.22, 4.5, 0.22, 1.0), s.woodMat, {
            x: prop.x + cxOff * cosR + czOff * sinR,
            y: 2.25,
            z: prop.z - cxOff * sinR + czOff * cosR,
          });
        }
      }
      // Mid-story wooden eave visor & main dark kawara pitched roof eaves
      batch.add(getSharedBoxGeo(4.9, 0.22, 5.9, 1.5), s.l11JpRoofMat, {
        x: prop.x,
        y: 2.65,
        z: prop.z,
        ry: rot,
      });
      batch.add(getSharedBoxGeo(5.1, 0.55, 6.1, 1.5), s.l11JpRoofMat, {
        x: prop.x,
        y: 4.55,
        z: prop.z,
        ry: rot,
        castShadow: true,
      });
      // Upper-story wooden lattice windows
      batch.add(SHARED_GEOS.box, s.l178eAndonPaperMat, {
        x: prop.x + 2.12 * sinR,
        y: 3.55,
        z: prop.z + 2.12 * cosR,
        ry: rot,
        sx: 3.2,
        sy: 0.85,
        sz: 0.05,
      });
    } else if (prop.kind === "L11_HOLLOW_DECK") {
      const rot = prop.rotY || 0;
      const dw = prop.w || 6.0;
      const dd = prop.d || 5.0;
      const dy = prop.y || 3.7;
      batch.add(getSharedBoxGeo(dw, 0.28, dd, 2.5), s.l11HollowConcreteMat, {
        x: prop.x,
        y: dy,
        z: prop.z,
        ry: rot,
        receiveShadow: true,
        castShadow: true,
      });
    } else if (prop.kind === "L37_POOL_DECK") {
      // Dry perimeter gallery deck (0..4.0 & 20.6..24.0) slightly elevated with clean tile rim around the pool basin
      for (const [dx, dz, dw, dd] of [
        [0, -10.15, 24.0, 3.7],
        [0, 10.15, 24.0, 3.7],
        [-10.15, 0, 3.7, 16.6],
        [10.15, 0, 3.7, 16.6],
      ]) {
        batch.add(getSharedBoxGeo(dw, 0.06, dd, L37_TILE_SIZE), s.tileL37Mat, {
          x: prop.x + dx,
          y: 0.03,
          z: prop.z + dz,
          receiveShadow: true,
        });
      }
    } else if (prop.kind === "L37_WATER_PLANE") {
      // Real GLSL Beer-Lambert optical water depth absorption (encodes true sunken basins, octagons & circular abyss pit!)
      const l37Env = LEVELS.level_37.environment;
      const depthTex = createL37DepthTexture(chunkData, prop.y || 0.28);
      const waterShaderMat = createL37WaterShaderMaterial(
        depthTex,
        s.poolWaterNormalTex,
        originX,
        originZ,
        l37Env.fogColor,
        l37Env.fogDensity
      );
      const wMesh = new THREE.Mesh(SHARED_GEOS.plane, waterShaderMat);
      wMesh.position.set(prop.x, prop.y || 0.28, prop.z);
      wMesh.rotation.x = -Math.PI / 2;
      wMesh.scale.set(prop.w || 24.0, prop.d || 24.0, 1);
      wMesh.userData = { ownMaterial: true, ownDepthTex: depthTex, isL37WaterShader: true };
      group.add(wMesh);
    } else if (prop.kind === "L37_CURVED_WALL") {
      const span = Math.abs((prop.endAng ?? Math.PI * 0.5) - (prop.startAng ?? 0));
      const segs = span > 2.0 ? 48 : 32;
      const geo = getSharedCurvedWallGeo(prop.radius || 5.0, prop.thickness || 0.52, h, prop.startAng ?? 0, prop.endAng ?? Math.PI * 0.5, segs);
      batch.add(geo, s.tileL37Mat, { x: prop.x, y: 0, z: prop.z, castShadow: true, receiveShadow: true });
    } else if (prop.kind === "L37_CURVED_CORNER") {
      const geo = getSharedCurvedWallGeo(prop.radius || 2.1, 0.42, h, prop.startAng ?? 0, prop.endAng ?? Math.PI * 0.5, 24);
      batch.add(geo, s.tileL37Mat, { x: prop.x, y: 0, z: prop.z, castShadow: true, receiveShadow: true });
    } else if (prop.kind === "L37_CURVED_SLIT_WALL") {
      // Sweeping curved tiled gallery pierced with glowing vertical slit windows (PNG 12 twilight / PNG 19 daylight)
      const rad = prop.radius || 8.6;
      const thk = prop.thickness || 0.58;
      const sAng = prop.startAng ?? 0;
      const eAng = prop.endAng ?? Math.PI * 0.5;
      const slits = prop.slitCount || 5;
      const span = eAng - sAng;
      const slitMat = prop.twilight ? s.l37CoolSlitMat : s.l37DaySlitMat;
      // Lower & upper continuous curved bands framing the slits (high tessellation matches analytical arc collider)
      batch.add(getSharedCurvedWallGeo(rad, thk, 1.35, sAng, eAng, 32), s.tileL37Mat, { x: prop.x, y: 0, z: prop.z, castShadow: true, receiveShadow: true });
      batch.add(getSharedCurvedWallGeo(rad, thk, Math.max(0.5, h - 4.45), sAng, eAng, 32), s.tileL37Mat, { x: prop.x, y: 4.45, z: prop.z, castShadow: true, receiveShadow: true });
      const segStep = span / (slits * 2 + 1);
      for (let si = 0; si <= slits; si += 1) {
        const a0 = sAng + si * 2 * segStep;
        const a1 = a0 + segStep;
        batch.add(getSharedCurvedWallGeo(rad, thk, 3.10, a0, a1, 8), s.tileL37Mat, { x: prop.x, y: 1.35, z: prop.z, castShadow: true, receiveShadow: true });
        if (si < slits) {
          const midA = a1 + segStep * 0.5;
          const sr = rad + thk * 0.72;
          batch.add(SHARED_GEOS.box, slitMat, {
            x: prop.x + Math.cos(midA) * sr,
            y: 2.90,
            z: prop.z + Math.sin(midA) * sr,
            ry: -midA,
            sx: 0.08,
            sy: 2.96,
            sz: Math.max(0.32, sr * segStep * 0.92),
          });
        }
      }
    } else if (prop.kind === "L37_PORTHOLE_WALL") {
      const pw = prop.w || 4.2;
      const pGeo = createPortholeWallGeometry(pw, Math.min(h, 4.8), 0.44, 2, 0.72);
      const pMesh = new THREE.Mesh(pGeo, s.tileL37Mat);
      pMesh.position.set(prop.x, 0, prop.z);
      pMesh.rotation.y = prop.rotY || 0;
      pMesh.castShadow = true;
      pMesh.receiveShadow = true;
      group.add(pMesh);
    } else if (prop.kind === "L37_BRIDGE_SLAB") {
      // Elevated glazed white-tiled walkway/overpass slab (0.16m thick, walkable above & below)
      const bw = prop.w || 2.2;
      const bd = prop.d || 9.0;
      const by = prop.y ?? 3.0;
      batch.add(getSharedBoxGeo(bw, 0.16, bd, L37_TILE_SIZE), s.tileL37Mat, {
        x: prop.x,
        y: by - 0.08,
        z: prop.z,
        castShadow: true,
        receiveShadow: true,
      });
      if (Array.isArray(prop.railSegments)) {
        // Exact segmented handrails matching 3D colliders — leaves ramp/bridge junctions 100% open & overlap-free
        for (const seg of prop.railSegments) {
          const dx = seg.x1 - seg.x0;
          const dz = seg.z1 - seg.z0;
          const len = Math.hypot(dx, dz);
          if (len < 0.05) continue;
          const cxR = (seg.x0 + seg.x1) * 0.5;
          const czR = (seg.z0 + seg.z1) * 0.5;
          const ryR = Math.atan2(-dz, dx);
          batch.add(SHARED_GEOS.box, s.l37SteelMat, { x: cxR, y: by + 0.92, z: czR, ry: ryR, sx: len + 0.04, sy: 0.04, sz: 0.04 });
          const posts = Math.max(2, Math.round(len / 2.2));
          for (let pi = 0; pi <= posts; pi += 1) {
            const t = pi / posts;
            batch.add(getSharedPipeGeometry(0.022, 0.92, 6), s.l37SteelMat, {
              x: seg.x0 + dx * t,
              y: by + 0.46,
              z: seg.z0 + dz * t,
            });
          }
        }
      } else if (prop.hasRail) {
        const rs = prop.railSide || "both";
        const addRail = (rx, rz, rw, rd) => {
          batch.add(SHARED_GEOS.box, s.l37SteelMat, { x: prop.x + rx, y: by + 0.92, z: prop.z + rz, sx: rw, sy: 0.04, sz: rd });
          const posts = Math.max(2, Math.round(Math.max(rw, rd) / 2.2));
          for (let pi = 0; pi <= posts; pi += 1) {
            const t = posts === 0 ? 0.5 : pi / posts;
            const pxPost = prop.x + rx + (rw > rd ? (t - 0.5) * rw : 0);
            const pzPost = prop.z + rz + (rd >= rw ? (t - 0.5) * rd : 0);
            batch.add(getSharedPipeGeometry(0.022, 0.92, 6), s.l37SteelMat, { x: pxPost, y: by + 0.46, z: pzPost });
          }
        };
        if (rs === "south" || rs === "both") addRail(0, bd * 0.5 - 0.08, bw, 0.04);
        if (rs === "north" || rs === "both") addRail(0, -bd * 0.5 + 0.08, bw, 0.04);
        if (rs === "west" || rs === "ew") addRail(-bw * 0.5 + 0.08, 0, 0.04, bd);
        if (rs === "east" || rs === "ew") addRail(bw * 0.5 - 0.08, 0, 0.04, bd);
      }
    } else if (prop.kind === "L37_SLOPE_RAMP") {
      // Smooth walkable sloped white-tiled ramp connecting lower & upper elevations
      const rw = prop.w || 2.2;
      const rd = prop.d || 5.0;
      const y0 = prop.startY ?? 0;
      const y1 = prop.endY ?? 3.0;
      const rise = y1 - y0;
      const slopeLen = Math.hypot(rd, rise);
      const tilt = Math.atan2(rise, rd) * (prop.dir === -1 ? 1 : -1);
      batch.add(getSharedBoxGeo(rw, 0.16, slopeLen, L37_TILE_SIZE), s.tileL37Mat, {
        x: prop.x,
        y: (y0 + y1) * 0.5 - 0.08,
        z: prop.z,
        rx: tilt,
        castShadow: true,
        receiveShadow: true,
      });
      if (prop.hasRail) {
        const steps = 4;
        for (const sgn of [-1, 1]) {
          const rxRail = prop.x + sgn * (rw * 0.5 - 0.06);
          // Exact +0.92m rail height aligned millimeter-for-millimeter with L37_BRIDGE_SLAB rails at both ends
          batch.add(SHARED_GEOS.box, s.l37SteelMat, {
            x: rxRail,
            y: (y0 + y1) * 0.5 + 0.92,
            z: prop.z,
            rx: tilt,
            sx: 0.04,
            sy: 0.04,
            sz: slopeLen,
          });
          // Grounded vertical stanchion posts anchored cleanly down to the sloped ramp surface
          for (let pi = 0; pi <= steps; pi += 1) {
            const t = pi / steps;
            const zOff = (t - 0.5) * rd;
            const localY = prop.dir === -1 ? y1 + (y0 - y1) * t : y0 + (y1 - y0) * t;
            batch.add(getSharedPipeGeometry(0.022, 0.92, 6), s.l37SteelMat, {
              x: rxRail,
              y: localY + 0.46,
              z: prop.z + zOff,
            });
          }
        }
      }
    } else if (prop.kind === "L37_DIAGONAL_BEAM") {
      // Flush ceiling beam anchored cleanly into walls (top touches ceiling underside)
      batch.add(getSharedBoxGeo(prop.len || 18.0, 0.56, 0.68, L37_TILE_SIZE), s.tileL37Mat, {
        x: prop.x,
        y: prop.y ?? h - 0.28,
        z: prop.z,
        ry: prop.rotY || 0,
        castShadow: true,
        receiveShadow: true,
      });
    } else if (prop.kind === "L37_SUNKEN_BASIN") {
      // Real recessed 3D tiled pool walls & floor plunging below y=0 (NO fake dark-green surface sheet!)
      const bw = prop.w || 3.4;
      const bd = prop.d || 3.4;
      const depth = prop.depth ?? 0.55;
      if (prop.octagonal) {
        const rad = bw * 0.5;
        // Fill square cutout corners flush at y=0 outside outer octagon
        const sqOut = new THREE.Shape();
        sqOut.moveTo(-rad, -rad);
        sqOut.lineTo(rad, -rad);
        sqOut.lineTo(rad, rad);
        sqOut.lineTo(-rad, rad);
        sqOut.closePath();
        const octHole = new THREE.Path();
        for (let oi = 0; oi < 8; oi += 1) {
          const oa = (oi / 8) * Math.PI * 2 + Math.PI / 8;
          const oxP = Math.cos(oa) * rad;
          const ozP = Math.sin(oa) * rad;
          if (oi === 0) octHole.moveTo(oxP, ozP);
          else octHole.lineTo(oxP, ozP);
        }
        octHole.closePath();
        sqOut.holes.push(octHole);
        const octCapGeo = new THREE.ShapeGeometry(sqOut);
        const octUv = octCapGeo.attributes.uv;
        for (let ui = 0; ui < octUv.count; ui += 1) {
          octUv.setXY(ui, octUv.getX(ui) / L37_TILE_SIZE, octUv.getY(ui) / L37_TILE_SIZE);
        }
        octUv.needsUpdate = true;
        const octCap = new THREE.Mesh(octCapGeo, s.tileL37Mat);
        octCap.rotation.x = -Math.PI / 2;
        octCap.position.set(prop.x, 0.002, prop.z);
        octCap.receiveShadow = true;
        group.add(octCap);
        // True hollow descending octagonal steps down to -depth
        const stepH = depth / 3;
        for (let tier = 0; tier < 3; tier += 1) {
          const rOuter = rad * (1 - tier * 0.22);
          const rInner = rad * (1 - (tier + 1) * 0.22);
          const yTop = -tier * stepH;
          if (tier < 2) {
            const ringShape = new THREE.Shape();
            for (let oi = 0; oi < 8; oi += 1) {
              const oa = (oi / 8) * Math.PI * 2 + Math.PI / 8;
              if (oi === 0) ringShape.moveTo(Math.cos(oa) * rOuter, Math.sin(oa) * rOuter);
              else ringShape.lineTo(Math.cos(oa) * rOuter, Math.sin(oa) * rOuter);
            }
            ringShape.closePath();
            const innerH = new THREE.Path();
            for (let oi = 0; oi < 8; oi += 1) {
              const oa = (oi / 8) * Math.PI * 2 + Math.PI / 8;
              if (oi === 0) innerH.moveTo(Math.cos(oa) * rInner, Math.sin(oa) * rInner);
              else innerH.lineTo(Math.cos(oa) * rInner, Math.sin(oa) * rInner);
            }
            innerH.closePath();
            ringShape.holes.push(innerH);
            const rGeo = new THREE.ExtrudeGeometry(ringShape, { depth: stepH, bevelEnabled: false });
            rGeo.rotateX(Math.PI / 2);
            applyWorldPlanarUV(rGeo, L37_TILE_SIZE);
            const rMesh = new THREE.Mesh(rGeo, s.tileL37Mat);
            rMesh.position.set(prop.x, yTop, prop.z);
            rMesh.receiveShadow = true;
            group.add(rMesh);
          } else {
            batch.add(getSharedPipeGeometry(rOuter, 0.10, 8), s.tileL37Mat, {
              x: prop.x,
              y: -depth - 0.05,
              z: prop.z,
              ry: Math.PI / 8,
              receiveShadow: true,
            });
          }
        }
      } else {
        // Real recessed white-tiled floor slab at y=-depth + 4 vertical basin walls (-depth..0.0)
        batch.add(getSharedBoxGeo(bw, 0.08, bd, L37_TILE_SIZE), s.tileL37Mat, {
          x: prop.x,
          y: -depth - 0.04,
          z: prop.z,
          receiveShadow: true,
        });
        if (s.l37CausticsMat) {
          batch.add(SHARED_GEOS.plane, s.l37CausticsMat, { x: prop.x, y: -depth + 0.014, z: prop.z, rx: -Math.PI / 2, sx: bw - 0.08, sy: bd - 0.08 });
        }
        for (const [rx, rz, rw, rd] of [
          [0, -bd * 0.5, bw + 0.08, 0.12],
          [0, bd * 0.5, bw + 0.08, 0.12],
          [-bw * 0.5, 0, 0.12, bd],
          [bw * 0.5, 0, 0.12, bd],
        ]) {
          batch.add(getSharedBoxGeo(rw, depth + 0.04, rd, L37_TILE_SIZE), s.tileL37Mat, {
            x: prop.x + rx,
            y: -depth * 0.5,
            z: prop.z + rz,
            receiveShadow: true,
          });
        }
      }
    } else if (prop.kind === "L37_POOL_LADDER") {
      // Minimal stainless curved pool ladder on sunken basin rim (PNG 4 / 13)
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      for (const sgn of [-0.24, 0.24]) {
        batch.add(getSharedPipeGeometry(0.022, 1.32, 8), s.l37SteelMat, {
          x: prop.x + cosR * sgn,
          y: 0.34,
          z: prop.z - sinR * sgn,
        });
      }
      for (const ryRung of [-0.12, 0.16, 0.44]) {
        batch.add(SHARED_GEOS.box, s.l37SteelMat, {
          x: prop.x,
          y: ryRung,
          z: prop.z,
          ry: rot,
          sx: 0.48,
          sy: 0.03,
          sz: 0.04,
        });
      }
    } else if (prop.kind === "L37_OCTAGONAL_COFFER") {
      // Stepped octagonal dome tightly seated flush against the white-tiled ceiling slab
      const baseR = prop.radius || 5.8;
      const cy = prop.y ?? h;
      for (let tier = 0; tier < 4; tier += 1) {
        batch.add(getL37CylinderGeo(baseR - tier * 1.12, 0.16, 8, false), s.tileL37Mat, {
          x: prop.x,
          y: cy - 0.08 - tier * 0.15,
          z: prop.z,
          ry: Math.PI / 8,
        });
      }
    } else if (prop.kind === "L37_ARCH_SERIES") {
      // Concentric layered arches framing warm backlit depth (PNG 7)
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const cnt = prop.count || 3;
      const baseW = prop.w || 4.3;
      for (let ai = 0; ai < cnt; ai += 1) {
        const off = (ai - (cnt - 1) * 0.5) * 1.2;
        batch.add(getSharedArchedDividerGeo(baseW, h, 0.42, L37_TILE_SIZE), s.tileL37Mat, {
          x: prop.x + sinR * off,
          y: 0,
          z: prop.z + cosR * off,
          ry: rot,
          receiveShadow: true,
          castShadow: true,
        });
      }
      if (prop.warmBacklight) {
        batch.add(SHARED_GEOS.box, s.l37WarmGlowMat, {
          x: prop.x + sinR * (cnt * 0.65),
          y: 1.9,
          z: prop.z + cosR * (cnt * 0.65),
          ry: rot,
          sx: 2.2,
          sy: 3.4,
          sz: 0.08,
        });
      }
    } else if (prop.kind === "L37_CONTRAST_PORTAL") {
      // Recessed tiled doorway alcove anchored flush to perimeter wall (fixes floating glowing plate in IMG_2179)
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      // Side jambs + header lintel framing the recessed doorway
      for (const sgn of [-1.18, 1.18]) {
        batch.add(getSharedBoxGeo(0.42, 2.9, 0.56, L37_TILE_SIZE), s.tileL37Mat, {
          x: prop.x + cosR * sgn,
          y: 1.45,
          z: prop.z - sinR * sgn,
          ry: rot,
          receiveShadow: true,
        });
      }
      batch.add(getSharedBoxGeo(2.78, 0.36, 0.56, 2.0), s.tileL37Mat, {
        x: prop.x,
        y: 2.72,
        z: prop.z,
        ry: rot,
        receiveShadow: true,
      });
      batch.add(SHARED_GEOS.box, prop.warm ? s.l37WarmGlowMat : s.l37PitVoidMat, {
        x: prop.x - sinR * 0.14,
        y: 1.27,
        z: prop.z - cosR * 0.14,
        ry: rot,
        sx: 1.94,
        sy: 2.54,
        sz: 0.10,
      });
    } else if (prop.kind === "L37_ROUND_PILLAR") {
      // Seamless glazed white tiled cylinder plunging directly into water + subtle wet waterline meniscus band (exact 18cm square tiles!)
      const pr = prop.r || 0.60;
      batch.add(getL37CylinderGeo(pr, h, 28, false), s.tileL37Mat, {
        x: prop.x,
        y: h * 0.5,
        z: prop.z,
        castShadow: true,
        receiveShadow: true,
      });
      batch.add(getSharedPipeGeometry(pr + 0.004, 0.34, 28), s.l37WaterlineBandMat, {
        x: prop.x,
        y: 0.17,
        z: prop.z,
      });
    } else if (prop.kind === "L37_SPIRAL_STAIR") {
      // Pure white-tiled floating spiral treads rising 0.0 -> +3.0m (matched to spiral_ramp, zero handrails — Level-37-1.gif)
      batch.add(getL37CylinderGeo(0.46, h, 28, false), s.tileL37Mat, {
        x: prop.x,
        y: h * 0.5,
        z: prop.z,
        castShadow: true,
        receiveShadow: true,
      });
      batch.add(getSharedPipeGeometry(0.464, 0.34, 28), s.l37WaterlineBandMat, {
        x: prop.x,
        y: 0.17,
        z: prop.z,
      });
      for (let stepIdx = 0; stepIdx < 24; stepIdx += 1) {
        const ang = (stepIdx / 24) * Math.PI * 2.0;
        const rMid = 0.98;
        const stepTopY = 0.14 + (stepIdx / 24) * 3.0;
        batch.add(getSharedBoxGeo(1.12, 0.18, 0.46, L37_TILE_SIZE), s.tileL37Mat, {
          x: prop.x + Math.cos(ang) * rMid,
          y: stepTopY - 0.09,
          z: prop.z + Math.sin(ang) * rMid,
          ry: -ang,
          castShadow: true,
          receiveShadow: true,
        });
      }
      // Spiral stair column rises cleanly through the real open circular hole in the ceiling (no cap blocking hole!)
      batch.add(getL37CylinderGeo(1.66, 0.24, 32, false), s.tileL37Mat, {
        x: prop.x,
        y: h + 2.2,
        z: prop.z,
      });
    } else if (prop.kind === "L37_DEEP_PIT") {
      // Real open circular 3D shaft plunging deep with continuous inner-wall tiled spiral steps (Level-37-6.gif "Descent")
      const pitR = prop.r || 1.88;
      const shaftR = Math.max(0.5, pitR - 0.06);
      const pitDepth = prop.depth || 4.2;
      const stepCount = prop.steps || 24;
      const shaftGeo = getL37CylinderGeo(shaftR, pitDepth, 36, true);
      const shaftMat = s.tileL37Mat.clone();
      shaftMat.side = THREE.BackSide;
      const shaftMesh = new THREE.Mesh(shaftGeo, shaftMat);
      shaftMesh.position.set(prop.x, -pitDepth * 0.5, prop.z);
      shaftMesh.userData = { ownMaterial: true };
      group.add(shaftMesh);
      // Wet waterline meniscus band inside the upper lip of the abyssal shaft (Level-37-6.gif contrast edge)
      const lipGeo = new THREE.CylinderGeometry(shaftR - 0.004, shaftR - 0.004, 0.34, 36, 1, true);
      const lipMat = s.l37WaterlineBandMat.clone();
      lipMat.side = THREE.BackSide;
      const lipMesh = new THREE.Mesh(lipGeo, lipMat);
      lipMesh.position.set(prop.x, 0.14, prop.z);
      lipMesh.userData = { ownMaterial: true };
      group.add(lipMesh);
      batch.add(getSharedPipeGeometry(shaftR + 0.04, 0.16, 32), s.l37PitVoidMat, {
        x: prop.x,
        y: -pitDepth,
        z: prop.z,
      });
      // Tight contiguous descending submerged tiled spiral steps curving along inner cylinder wall
      const stepRad = shaftR - 0.38;
      const turnSpan = stepCount > 24 ? Math.PI * 3.4 : Math.PI * 2.2;
      const risePerStep = (pitDepth - 0.35) / Math.max(1, stepCount);
      const stepThick = Math.max(0.20, risePerStep + 0.09);
      const arcStepLen = Math.max(0.42, (stepRad * turnSpan) / Math.max(1, stepCount) * 1.18);
      for (let si = 0; si < stepCount; si += 1) {
        const ang = (si / stepCount) * turnSpan;
        const topY = -0.04 - si * risePerStep;
        batch.add(getSharedBoxGeo(0.76, stepThick, arcStepLen, L37_TILE_SIZE), s.tileL37Mat, {
          x: prop.x + Math.cos(ang) * stepRad,
          y: topY - stepThick * 0.5,
          z: prop.z + Math.sin(ang) * stepRad,
          ry: -ang,
        });
      }
    } else if (prop.kind === "L37_LOW_DARK_ARCH") {
      // Exact Level-37-1.gif low semicircular dark tunnel opening right at waterline
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const aw = prop.w || 3.4;
      const ah = prop.archH || 2.1;
      const archShape = new THREE.Shape();
      archShape.moveTo(-aw * 0.5, 0);
      archShape.lineTo(aw * 0.5, 0);
      archShape.lineTo(aw * 0.5, ah + 0.9);
      archShape.lineTo(-aw * 0.5, ah + 0.9);
      archShape.closePath();
      const hole = new THREE.Path();
      const hr = Math.min(aw * 0.42, ah * 0.72);
      hole.moveTo(-hr, 0);
      hole.lineTo(-hr, ah - hr);
      hole.absarc(0, ah - hr, hr, Math.PI, 0, true);
      hole.lineTo(hr, 0);
      hole.closePath();
      archShape.holes.push(hole);
      const aGeo = new THREE.ExtrudeGeometry(archShape, { depth: 0.72, bevelEnabled: false, curveSegments: 20 });
      applyWorldPlanarUV(aGeo, L37_TILE_SIZE);
      const aMesh = new THREE.Mesh(aGeo, s.tileL37Mat);
      aMesh.position.set(prop.x - sinR * 0.36, 0, prop.z - cosR * 0.36);
      aMesh.rotation.y = rot;
      aMesh.castShadow = true;
      aMesh.receiveShadow = true;
      group.add(aMesh);
      // Pitch-black recessed back closure creating depth inside the low arch tunnel
      batch.add(SHARED_GEOS.box, s.l37PitVoidMat, {
        x: prop.x - sinR * 0.58,
        y: ah * 0.5,
        z: prop.z - cosR * 0.58,
        ry: rot,
        sx: hr * 2.1,
        sy: ah,
        sz: 0.14,
      });
    } else if (prop.kind === "L37_FLOOR_SLOT") {
      // Exact PoolroomsThemeBg.jpg / Poolrooms-4.gif iconic low dark rectangular opening right above waterline
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const sw = prop.w || 1.75;
      const sh = prop.h || 0.66;
      for (const sgn of [-1, 1]) {
        batch.add(getSharedBoxGeo(0.22, sh + 0.16, 0.32, L37_TILE_SIZE), s.tileL37Mat, {
          x: prop.x + cosR * (sw * 0.5 + 0.11) * sgn,
          y: 0.28 + sh * 0.5,
          z: prop.z - sinR * (sw * 0.5 + 0.11) * sgn,
          ry: rot,
        });
      }
      batch.add(getSharedBoxGeo(sw + 0.44, 0.22, 0.32, L37_TILE_SIZE), s.tileL37Mat, {
        x: prop.x,
        y: 0.28 + sh + 0.11,
        z: prop.z,
        ry: rot,
      });
      batch.add(SHARED_GEOS.box, s.l37PitVoidMat, {
        x: prop.x - sinR * 0.08,
        y: 0.28 + sh * 0.5,
        z: prop.z - cosR * 0.08,
        ry: rot,
        sx: sw,
        sy: sh,
        sz: 0.12,
      });
    } else if (prop.kind === "L37_ARCH_TUNNEL") {
      batch.add(getSharedArchedDividerGeo(prop.w || 3.8, h, prop.d || 0.62, L37_TILE_SIZE), mats.wall, {
        x: prop.x,
        y: 0,
        z: prop.z,
        ry: prop.rotY || 0,
        receiveShadow: true,
        castShadow: true,
      });
    } else if (prop.kind === "L37_SQUARE_PILLAR") {
      // Seamless white-tiled monolith plunging directly underwater + subtle wet waterline meniscus band
      const pw = prop.w || 1.10;
      batch.add(getSharedBoxGeo(pw, h, pw, L37_TILE_SIZE), s.tileL37Mat, {
        x: prop.x,
        y: h * 0.5,
        z: prop.z,
        castShadow: true,
        receiveShadow: true,
      });
      batch.add(getSharedBoxGeo(pw + 0.008, 0.34, pw + 0.008, 1.0), s.l37WaterlineBandMat, {
        x: prop.x,
        y: 0.17,
        z: prop.z,
      });
    } else if (prop.kind === "L37_TILE_LEDGE") {
      const lw = prop.w || 3.2;
      const ld = prop.d || 1.1;
      const lh = prop.h || 0.54;
      batch.add(getSharedBoxGeo(lw, lh, ld, L37_TILE_SIZE), s.tileL37Mat, {
        x: prop.x,
        y: lh * 0.5,
        z: prop.z,
        ry: prop.rotY || 0,
        castShadow: true,
        receiveShadow: true,
      });
    } else if (prop.kind === "L37_POOL_STAIRS") {
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const sw = prop.w || 2.1;
      const stepD = 0.42;
      const steps = 5;
      for (let si = 0; si < steps; si += 1) {
        const sh = 0.88 - si * 0.16;
        const lz = (si - 2) * stepD;
        batch.add(getSharedBoxGeo(sw, sh, stepD, L37_TILE_SIZE), s.tileL37Mat, {
          x: prop.x + sinR * lz,
          y: sh * 0.5,
          z: prop.z + cosR * lz,
          ry: rot,
          castShadow: true,
          receiveShadow: true,
        });
      }
      const sideOff = sw * 0.5 + 0.12;
      for (const sgn of [-1, 1]) {
        batch.add(getSharedBoxGeo(0.24, 0.94, steps * stepD, L37_TILE_SIZE), s.tileL37Mat, {
          x: prop.x + cosR * sideOff * sgn,
          y: 0.47,
          z: prop.z - sinR * sideOff * sgn,
          ry: rot,
          castShadow: true,
          receiveShadow: true,
        });
      }
    } else if (prop.kind === "L37_SUN_PATCH") {
      batch.add(SHARED_GEOS.plane, s.l37SunPatchMat, {
        x: prop.x,
        y: 0.31,
        z: prop.z,
        rx: -Math.PI / 2,
        sx: 4.8,
        sy: 4.8,
      });
    } else if (prop.kind === "L37_SUN_BEAM") {
      // Soft crossed gradient sunbeam planes scaled cleanly to ceiling height
      for (const ryBeam of [0, Math.PI / 2]) {
        batch.add(SHARED_GEOS.plane, s.l37SunBeamMat, {
          x: prop.x,
          y: h * 0.46,
          z: prop.z,
          ry: ryBeam,
          rz: -0.26,
          sx: 2.4,
          sy: h * 0.88,
        });
      }
    } else if (prop.kind === "L178E_COURTYARD_GROUND") {
      // Wikidot Photo 2 lush morning courtyard (-0.46m): deep emerald moss garden carpet + Shirakawa gravel path & granite stepping stones
      const by = prop.baseY || 0;
      const cw = prop.w || 9.2;
      const cd = prop.d || 9.2;
      batch.add(getSharedWorldPlaneGeo(cw, cd, 2.4), s.l178eMossMat, {
        x: prop.x,
        y: by + 0.014,
        z: prop.z,
        rx: -Math.PI / 2,
        receiveShadow: true,
      });
      batch.add(getSharedWorldPlaneGeo(cw * 0.44, cd * 0.86, 2.4), s.l178eGravelMat, {
        x: prop.x - cw * 0.16,
        y: by + 0.026,
        z: prop.z,
        rx: -Math.PI / 2,
        receiveShadow: true,
      });
      for (const [sxOff, szOff] of [
        [-3.2, -3.2],
        [-2.2, -2.2],
        [-1.1, -1.1],
        [-0.2, 0.0],
        [0.0, 2.2],
        [0.0, 3.4],
      ]) {
        batch.add(getSharedPipeGeometry(0.36, 0.07, 10), s.l178eStoneToroMat, {
          x: prop.x + sxOff,
          y: by + 0.045,
          z: prop.z + szOff,
        });
      }
    } else if (prop.kind === "L178E_WOOD_FLOOR") {
      batch.add(getSharedWorldPlaneGeo(prop.w || 3.0, prop.d || 12.0, 2.4), s.engawaWoodMat, {
        x: prop.x,
        y: 0.013,
        z: prop.z,
        rx: -Math.PI / 2,
        receiveShadow: true,
      });
    } else if (prop.kind === "L178E_RANMA") {
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const rw = prop.w || 6.0;
      const upperH = Math.max(0.3, h - 2.1);
      // Cedar kamoi lintel (2.05m) + overhead shoji transom + fine vertical cedar kumiko ribs
      batch.add(getSharedBoxGeo(rw, 0.11, 0.16, 1.5), s.woodMat, {
        x: prop.x,
        y: 2.05,
        z: prop.z,
        ry: rot,
      });
      batch.add(SHARED_GEOS.box, s.l178eLightPaperMat, {
        x: prop.x,
        y: 2.1 + upperH * 0.5,
        z: prop.z,
        ry: rot,
        sx: rw,
        sy: upperH - 0.08,
        sz: 0.04,
      });
      batch.add(getSharedBoxGeo(rw, 0.08, 0.14, 1.5), s.woodMat, {
        x: prop.x,
        y: h - 0.04,
        z: prop.z,
        ry: rot,
      });
      const ribCount = Math.max(4, Math.floor(rw / 0.26));
      for (let ri = 0; ri <= ribCount; ri += 1) {
        const off = -rw * 0.5 + (rw * ri) / ribCount;
        batch.add(SHARED_GEOS.box, s.woodMat, {
          x: prop.x + off * cosR,
          y: 2.1 + upperH * 0.5,
          z: prop.z - off * sinR,
          ry: rot,
          sx: 0.035,
          sy: upperH - 0.06,
          sz: 0.07,
        });
      }
    } else if (prop.kind === "L178E_TANSU") {
      // Wikidot Photo 1 black-and-vermilion traditional Japanese tansu chest
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      batch.add(getSharedBoxGeo(1.5, 0.12, 0.54, 1.0), s.gantryMat, {
        x: prop.x,
        y: 0.06,
        z: prop.z,
        ry: rot,
      });
      batch.add(getSharedBoxGeo(1.5, 1.56, 0.54, 1.5), s.gantryMat, {
        x: prop.x,
        y: 0.9,
        z: prop.z,
        ry: rot,
        castShadow: true,
      });
      for (const ty of [0.36, 0.88, 1.38]) {
        for (const txOff of [-0.36, 0.36]) {
          batch.add(SHARED_GEOS.box, s.l178eVermilionMat, {
            x: prop.x + txOff * cosR + 0.275 * sinR,
            y: ty,
            z: prop.z - txOff * sinR + 0.275 * cosR,
            ry: rot,
            sx: 0.62,
            sy: 0.42,
            sz: 0.03,
          });
          batch.add(SHARED_GEOS.box, s.fanBodyMat, {
            x: prop.x + (txOff + 0.18) * cosR + 0.295 * sinR,
            y: ty,
            z: prop.z - (txOff + 0.18) * sinR + 0.295 * cosR,
            ry: rot,
            sx: 0.06,
            sy: 0.09,
            sz: 0.02,
          });
        }
      }
    } else if (prop.kind === "L178E_SHRUB") {
      const by = prop.baseY || 0;
      const sc = prop.scale || 1.0;
      batch.add(SHARED_GEOS.foliage, s.l178eShrubMat, {
        x: prop.x,
        y: by + 0.32 * sc,
        z: prop.z,
        sx: 1.05 * sc,
        sy: 0.68 * sc,
        sz: 0.98 * sc,
        castShadow: true,
      });
      batch.add(SHARED_GEOS.foliage, s.l178ePineLeafMat, {
        x: prop.x + 0.36 * sc,
        y: by + 0.24 * sc,
        z: prop.z + 0.22 * sc,
        sx: 0.72 * sc,
        sy: 0.52 * sc,
        sz: 0.72 * sc,
      });
    } else if (prop.kind === "L178E_WATERFALL") {
      const by = prop.baseY || 0;
      const rot = prop.rotY || 0;
      const sinR = Math.sin(rot);
      const cosR = Math.cos(rot);
      for (const [rx, ry, rz, rs] of [
        [-0.3, 0.35, -0.1, 0.65],
        [0.32, 0.32, -0.12, 0.6],
        [0.0, 0.68, -0.22, 0.58],
      ]) {
        batch.add(SHARED_GEOS.foliage, s.l178eRockMat, {
          x: prop.x + rx * cosR + rz * sinR,
          y: by + ry,
          z: prop.z - rx * sinR + rz * cosR,
          sx: rs,
          sy: rs * 0.72,
          sz: rs,
          castShadow: true,
        });
      }
      batch.add(getSharedPipeGeometry(0.055, 0.75, 8), s.l178eBambooMat, {
        x: prop.x,
        y: by + 0.78,
        z: prop.z + 0.08 * cosR,
        rx: 1.25,
        ry: rot,
      });
      batch.add(SHARED_GEOS.box, s.l178eOnsenWaterMat, {
        x: prop.x + 0.26 * sinR,
        y: by + 0.42,
        z: prop.z + 0.26 * cosR,
        rx: 0.14,
        ry: rot,
        sx: 0.34,
        sy: 0.74,
        sz: 0.08,
      });
    } else if (prop.kind === "L178E_KITCHEN") {
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      // Sector of Amaterasu kitchen: retro cream fridge + timber counter + stainless sink & Almond Water bottles
      batch.add(getSharedBoxGeo(0.76, 1.78, 0.72, 1.5), s.l178eFridgeMat, {
        x: prop.x - 1.35 * cosR,
        y: 0.89,
        z: prop.z + 1.35 * sinR,
        ry: rot,
        castShadow: true,
      });
      batch.add(getSharedBoxGeo(2.4, 0.86, 0.7, 1.5), s.woodMat, {
        x: prop.x + 0.35 * cosR,
        y: 0.43,
        z: prop.z - 0.35 * sinR,
        ry: rot,
        castShadow: true,
      });
      batch.add(SHARED_GEOS.box, s.rimMat, {
        x: prop.x + 0.05 * cosR,
        y: 0.88,
        z: prop.z - 0.05 * sinR,
        ry: rot,
        sx: 0.78,
        sy: 0.06,
        sz: 0.52,
      });
      batch.add(getSharedPipeGeometry(0.025, 0.24, 8), s.rimMat, {
        x: prop.x + 0.05 * cosR,
        y: 1.0,
        z: prop.z - 0.05 * sinR,
      });
      batch.add(getSharedBoxGeo(2.3, 0.65, 0.38, 1.5), s.woodMat, {
        x: prop.x + 0.4 * cosR - 0.16 * sinR,
        y: 2.02,
        z: prop.z - 0.4 * sinR - 0.16 * cosR,
        ry: rot,
      });
      for (const bxOff of [0.8, 1.02]) {
        batch.add(getSharedPipeGeometry(0.04, 0.22, 8), s.l37WaterMat, {
          x: prop.x + bxOff * cosR,
          y: 0.97,
          z: prop.z - bxOff * sinR,
        });
      }
    } else if (prop.kind === "L178E_FUTON") {
      const rot = prop.rotY || 0;
      const sinR = Math.sin(rot);
      const cosR = Math.cos(rot);
      batch.add(getSharedBoxGeo(1.05, 0.08, 1.95, 1.2), s.l178eFutonSheetMat, {
        x: prop.x,
        y: 0.04,
        z: prop.z,
        ry: rot,
      });
      batch.add(getSharedBoxGeo(1.08, 0.10, 1.4, 1.2), s.l178eFutonQuiltMat, {
        x: prop.x + 0.22 * sinR,
        y: 0.10,
        z: prop.z + 0.22 * cosR,
        ry: rot,
        castShadow: true,
      });
      batch.add(getSharedBoxGeo(0.46, 0.11, 0.3, 1.0), s.l178eFutonSheetMat, {
        x: prop.x - 0.72 * sinR,
        y: 0.12,
        z: prop.z - 0.72 * cosR,
        ry: rot,
      });
    } else if (prop.kind === "L178E_TOKONOMA") {
      const rot = prop.rotY || 0;
      batch.add(getSharedBoxGeo(2.0, 0.14, 0.75, 1.5), s.gantryMat, {
        x: prop.x,
        y: 0.07,
        z: prop.z,
        ry: rot,
      });
      batch.add(SHARED_GEOS.box, s.l178eScrollMat, {
        x: prop.x - 0.18,
        y: 1.45,
        z: prop.z - 0.32,
        ry: rot,
        sx: 0.68,
        sy: 1.25,
        sz: 0.03,
      });
      batch.add(getSharedPipeGeometry(0.14, 0.36, 10), s.l178ePotteryMat, {
        x: prop.x + 0.56,
        y: 0.32,
        z: prop.z,
      });
      batch.add(SHARED_GEOS.foliage, s.l178ePineLeafMat, {
        x: prop.x + 0.56,
        y: 0.64,
        z: prop.z,
        sx: 0.38,
        sy: 0.42,
        sz: 0.38,
      });
    } else if (prop.kind === "L178E_KIMONO_RACK") {
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      for (const kxOff of [-0.52, 0.52]) {
        batch.add(getSharedBoxGeo(0.06, 1.42, 0.06, 1.0), s.woodMat, {
          x: prop.x + kxOff * cosR,
          y: 0.71,
          z: prop.z - kxOff * sinR,
          ry: rot,
        });
      }
      batch.add(getSharedBoxGeo(1.36, 0.06, 0.06, 1.0), s.woodMat, {
        x: prop.x,
        y: 1.42,
        z: prop.z,
        ry: rot,
      });
      batch.add(getSharedBoxGeo(0.86, 1.05, 0.08, 1.0), s.l178eFutonQuiltMat, {
        x: prop.x,
        y: 0.88,
        z: prop.z,
        ry: rot,
        castShadow: true,
      });
    } else if (prop.kind === "L178E_EAVES") {
      // Upper kawara roof ridge beams (mune coping) framing courtyard roof cleanly above buildChunkGroup's roof & rafters
      const ridgeY = h + 0.78;
      for (const [ex, ez, ew, ed] of [
        [0, -5.6, 11.6, 0.34],
        [0, 5.6, 11.6, 0.34],
        [-5.6, 0, 0.34, 10.86],
        [5.6, 0, 0.34, 10.86],
      ]) {
        batch.add(getSharedBoxGeo(ew, 0.16, ed, 1.5), s.l11JpRoofMat, {
          x: prop.x + ex,
          y: ridgeY,
          z: prop.z + ez,
          castShadow: true,
        });
      }
    } else if (prop.kind === "L178E_ENGAWA") {
      // Raised veranda deck (bottom y = 0.00m, top y = +0.06m) + dark recessed undercroft (en-no-shita) + yukazuka posts + granite tsukaishi footings
      const isHoriz = prop.w >= prop.d;
      const span = isHoriz ? prop.w : prop.d;
      batch.add(getSharedBoxGeo(prop.w, 0.06, prop.d, 2.0), s.engawaWoodMat, {
        x: prop.x,
        y: 0.03,
        z: prop.z,
        receiveShadow: true,
      });
      const side = prop.edgeSide || (isHoriz ? "south" : "east");
      const faceDx = side === "east" ? prop.w * 0.5 - 0.12 : side === "west" ? -prop.w * 0.5 + 0.12 : 0;
      const faceDz = side === "south" ? prop.d * 0.5 - 0.12 : side === "north" ? -prop.d * 0.5 + 0.12 : 0;
      const underDx = side === "east" ? prop.w * 0.5 - 0.26 : side === "west" ? -prop.w * 0.5 + 0.26 : 0;
      const underDz = side === "south" ? prop.d * 0.5 - 0.26 : side === "north" ? -prop.d * 0.5 + 0.26 : 0;
      batch.add(SHARED_GEOS.box, s.l178eUndercroftMat, {
        x: prop.x + underDx,
        y: -0.26,
        z: prop.z + underDz,
        sx: isHoriz ? prop.w - 0.2 : 0.12,
        sy: 0.40,
        sz: isHoriz ? 0.12 : prop.d - 0.2,
      });
      const pCount = Math.max(3, Math.round(span / 3.0) + 1);
      for (let pi = 0; pi < pCount; pi += 1) {
        const pOff = -span * 0.42 + (span * 0.84 * pi) / (pCount - 1);
        const px = prop.x + (isHoriz ? pOff : faceDx);
        const pz = prop.z + (isHoriz ? faceDz : pOff);
        batch.add(getSharedBoxGeo(0.14, h, 0.14, 1.0), s.woodMat, {
          x: px,
          y: h * 0.5,
          z: pz,
          castShadow: true,
        });
        batch.add(getSharedBoxGeo(0.11, 0.36, 0.11, 1.0), s.woodMat, {
          x: px,
          y: -0.24,
          z: pz,
        });
        batch.add(getSharedPipeGeometry(0.14, 0.09, 8), s.l178eStoneToroMat, {
          x: px,
          y: -0.425,
          z: pz,
        });
      }
    } else if (prop.kind === "L178E_KUTSUNUGI") {
      // Natural flat granite stepping-down stone (kutsunugi-ishi) sitting flush at y=-0.23m on the -0.46m garden bed
      const by = prop.baseY || 0;
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      batch.add(getSharedBoxGeo(1.18, 0.23, 0.58, 1.0), s.l178eStoneToroMat, {
        x: prop.x,
        y: by + 0.115,
        z: prop.z,
        ry: rot,
        castShadow: true,
        receiveShadow: true,
      });
      for (const sxOff of [-0.66, 0.66]) {
        batch.add(getSharedPipeGeometry(0.18, 0.11, 8), s.l178eRockMat, {
          x: prop.x + sxOff * cosR,
          y: by + 0.055,
          z: prop.z - sxOff * sinR,
        });
      }
    } else if (prop.kind === "L178E_AGARIKAMACHI") {
      // Keyaki threshold beam (agari-kamachi) + dark cedar riser + intermediate shikidai step in sunken doma
      const by = prop.baseY || 0;
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const aw = prop.w || 3.0;
      batch.add(getSharedBoxGeo(aw, 0.14, 0.22, 1.5), s.engawaWoodMat, {
        x: prop.x,
        y: -0.064,
        z: prop.z,
        ry: rot,
        receiveShadow: true,
      });
      batch.add(getSharedBoxGeo(aw, 0.38, 0.08, 1.2), s.woodMat, {
        x: prop.x - 0.04 * sinR,
        y: by + 0.19,
        z: prop.z - 0.04 * cosR,
        ry: rot,
      });
      // Shikidai wooden intermediate step projecting 0.32m into the sunken doma (top y=-0.23m)
      batch.add(getSharedBoxGeo(1.38, 0.23, 0.54, 1.2), s.engawaWoodMat, {
        x: prop.x - 0.32 * sinR,
        y: by + 0.115,
        z: prop.z - 0.32 * cosR,
        ry: rot,
        castShadow: true,
        receiveShadow: true,
      });
    } else if (prop.kind === "L178E_KUSARIDOI") {
      // Traditional Japanese bronze-copper rain chain hanging from eaves down into stone catch basin
      const by = prop.baseY || 0;
      const spanH = Math.max(1.8, h - 0.34 - by);
      batch.add(getSharedPipeGeometry(0.012, spanH, 6), s.l178eCopperMat, {
        x: prop.x,
        y: by + 0.18 + spanH * 0.5,
        z: prop.z,
      });
      const cupCount = 10;
      for (let ci = 0; ci < cupCount; ci += 1) {
        const cy = by + 0.34 + ((spanH - 0.24) * ci) / (cupCount - 1);
        batch.add(getSharedPipeGeometry(0.052, 0.10, 8), s.l178eCopperMat, {
          x: prop.x,
          y: cy,
          z: prop.z,
          ry: ci * 0.4,
        });
      }
      batch.add(getSharedPipeGeometry(0.32, 0.14, 12), s.l178eStoneToroMat, {
        x: prop.x,
        y: by + 0.07,
        z: prop.z,
        receiveShadow: true,
      });
      batch.add(getSharedPipeGeometry(0.22, 0.02, 12), s.l178eOnsenWaterMat, {
        x: prop.x,
        y: by + 0.145,
        z: prop.z,
      });
    } else if (prop.kind === "L178E_YAKISUGI_FENCE") {
      // Kyoto charred cedar board fence (yakisugi) with stone plinth, vertical batten ribs & kawara cap
      const by = prop.baseY || 0;
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const fw = prop.w || 2.8;
      batch.add(getSharedBoxGeo(fw, 0.22, 0.20, 1.5), s.l178eStoneToroMat, {
        x: prop.x,
        y: by + 0.11,
        z: prop.z,
        ry: rot,
        receiveShadow: true,
      });
      batch.add(getSharedBoxGeo(fw, 1.64, 0.10, 1.8), s.l178eYakisugiMat, {
        x: prop.x,
        y: by + 1.04,
        z: prop.z,
        ry: rot,
        castShadow: true,
        receiveShadow: true,
      });
      const bCount = Math.max(3, Math.floor(fw / 0.45));
      for (let bi = 0; bi <= bCount; bi += 1) {
        const bx = -fw * 0.46 + (fw * 0.92 * bi) / bCount;
        batch.add(SHARED_GEOS.box, s.l178eYakisugiMat, {
          x: prop.x + bx * cosR,
          y: by + 1.04,
          z: prop.z - bx * sinR,
          ry: rot,
          sx: 0.045,
          sy: 1.62,
          sz: 0.14,
        });
      }
      batch.add(getSharedBoxGeo(fw + 0.14, 0.14, 0.28, 1.5), s.l11JpRoofMat, {
        x: prop.x,
        y: by + 1.93,
        z: prop.z,
        ry: rot,
        castShadow: true,
      });
    } else if (prop.kind === "L178E_BAMBOO_FENCE") {
      // Woven Kenninji-gaki split bamboo screen with horizontal cross-rails & dark twine knots
      const by = prop.baseY || 0;
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const bw = prop.w || 3.4;
      batch.add(getSharedBoxGeo(bw, 1.66, 0.07, 1.8), s.l178eBambooMat, {
        x: prop.x,
        y: by + 0.83,
        z: prop.z,
        ry: rot,
        castShadow: true,
        receiveShadow: true,
      });
      for (const railY of [0.35, 0.92, 1.52]) {
        batch.add(getSharedBoxGeo(bw + 0.04, 0.055, 0.11, 1.2), s.l178eBambooMat, {
          x: prop.x,
          y: by + railY,
          z: prop.z,
          ry: rot,
        });
      }
      batch.add(getSharedPipeGeometry(0.05, bw + 0.12, 8), s.l178eBambooMat, {
        x: prop.x,
        y: by + 1.70,
        z: prop.z,
        ry: rot,
        rz: Math.PI / 2,
      });
      const knotCount = Math.max(3, Math.floor(bw / 0.8));
      for (let ki = 0; ki <= knotCount; ki += 1) {
        const kx = -bw * 0.45 + (bw * 0.9 * ki) / knotCount;
        batch.add(getSharedPipeGeometry(0.032, 1.68, 6), s.woodMat, {
          x: prop.x + kx * cosR,
          y: by + 0.84,
          z: prop.z - kx * sinR,
        });
        for (const ky of [0.35, 0.92, 1.52]) {
          batch.add(SHARED_GEOS.box, s.gantryMat, {
            x: prop.x + kx * cosR,
            y: by + ky,
            z: prop.z - kx * sinR,
            ry: rot,
            sx: 0.05,
            sy: 0.065,
            sz: 0.125,
          });
        }
      }
    } else if (prop.kind === "L178E_ONSEN") {
      const by = prop.baseY || 0;
      batch.add(SHARED_GEOS.plane, s.l178eOnsenWaterMat, {
        x: prop.x,
        y: by + 0.34,
        z: prop.z,
        rx: -Math.PI / 2,
        sx: 3.3,
        sy: 3.3,
      });
      for (let bi = 0; bi < 16; bi += 1) {
        const ang = (bi / 16) * Math.PI * 2;
        const rad = 1.72 + (bi % 3) * 0.1;
        batch.add(SHARED_GEOS.foliage, s.l178eRockMat, {
          x: prop.x + Math.cos(ang) * rad,
          y: by + 0.24,
          z: prop.z + Math.sin(ang) * rad,
          ry: ang,
          sx: 0.72,
          sy: 0.45 + (bi % 3) * 0.12,
          sz: 0.65,
          castShadow: true,
        });
      }
      // Bamboo hot-water spout + wooden bath bucket
      batch.add(getSharedPipeGeometry(0.055, 0.65, 8), s.l178ePineLeafMat, {
        x: prop.x + 1.55,
        y: by + 0.68,
        z: prop.z,
        rz: 1.15,
      });
      batch.add(getSharedPipeGeometry(0.16, 0.14, 12), s.engawaWoodMat, {
        x: prop.x - 1.95,
        y: by + 0.18,
        z: prop.z + 1.45,
      });
      for (const [spIdx, dx, dz] of [
        [0, -0.5, -0.35],
        [1, 0.55, 0.25],
        [2, 0.0, 0.6],
        [3, -0.25, 0.15],
      ]) {
        const steam = new THREE.Sprite(s.steamSpriteMat);
        steam.position.set(prop.x + dx, by + 0.55, prop.z + dz);
        steam.scale.set(1.25, 1.25, 1);
        steam.userData = { isSteamPlume: true };
        group.add(steam);
        steamPlumes.push({
          sprite: steam,
          baseY: by + 0.48,
          phase: (Math.abs(prop.x + prop.z) + spIdx * 1.1) % 3.14,
          riseDir: 1,
        });
      }
    } else if (prop.kind === "L178E_STREAM") {
      const by = prop.baseY || 0;
      batch.add(SHARED_GEOS.plane, s.l178eOnsenWaterMat, {
        x: prop.x,
        y: by + 0.042,
        z: prop.z,
        rx: -Math.PI / 2,
        sx: 1.15,
        sy: 6.2,
      });
      for (const dz of [-2.4, -1.2, 0.0, 1.2, 2.4]) {
        batch.add(SHARED_GEOS.foliage, s.l178eRockMat, {
          x: prop.x + (dz % 2.4 === 0 ? 0.58 : -0.58),
          y: by + 0.12,
          z: prop.z + dz,
          sx: 0.36,
          sy: 0.22,
          sz: 0.36,
        });
      }
    } else if (prop.kind === "L178E_TORO_LANTERN") {
      const by = prop.baseY || 0;
      batch.add(getSharedBoxGeo(0.48, 0.16, 0.48, 1.0), s.l178eStoneToroMat, { x: prop.x, y: by + 0.08, z: prop.z });
      batch.add(getSharedPipeGeometry(0.14, 0.68, 8), s.l178eStoneToroMat, { x: prop.x, y: by + 0.5, z: prop.z });
      batch.add(getSharedBoxGeo(0.46, 0.1, 0.46, 1.0), s.l178eStoneToroMat, { x: prop.x, y: by + 0.89, z: prop.z });
      batch.add(SHARED_GEOS.box, s.l178eAndonPaperMat, { x: prop.x, y: by + 1.09, z: prop.z, sx: 0.32, sy: 0.3, sz: 0.32 });
      batch.add(SHARED_GEOS.arrowHead, s.l178eStoneToroMat, {
        x: prop.x,
        y: by + 1.38,
        z: prop.z,
        ry: Math.PI / 4,
        sx: 1.1,
        sy: 0.55,
        sz: 1.1,
      });
    } else if (prop.kind === "L178E_GARDEN_TREE") {
      const by = prop.baseY || 0;
      const leafMat = prop.variant === "pine" ? s.l178ePineLeafMat : s.l178eMapleLeafMat;
      batch.add(getSharedPipeGeometry(0.14, 1.85, 10), s.woodMat, {
        x: prop.x,
        y: by + 0.92,
        z: prop.z,
        rz: 0.08,
        castShadow: true,
      });
      batch.add(getSharedPipeGeometry(0.08, 1.1, 8), s.woodMat, {
        x: prop.x + 0.35,
        y: by + 1.95,
        z: prop.z,
        rz: -0.58,
      });
      for (const [fx, fy, fz, fs] of [
        [0, 2.25, 0, 1.55],
        [0.62, 2.15, 0.25, 1.18],
        [-0.55, 2.05, -0.3, 1.15],
        [0.15, 2.55, -0.35, 1.05],
      ]) {
        batch.add(SHARED_GEOS.foliage, leafMat, {
          x: prop.x + fx,
          y: by + fy,
          z: prop.z + fz,
          sx: fs,
          sy: fs * 0.68,
          sz: fs,
          castShadow: true,
        });
      }
    } else if (prop.kind === "L178E_ANDON") {
      batch.add(getSharedBoxGeo(0.38, 0.72, 0.38, 1.0), s.woodMat, { x: prop.x, y: 0.36, z: prop.z });
      batch.add(SHARED_GEOS.box, s.l178eAndonPaperMat, { x: prop.x, y: 0.42, z: prop.z, sx: 0.32, sy: 0.5, sz: 0.32 });
    } else if (prop.kind === "L178E_TEA_SET") {
      batch.add(getSharedBoxGeo(1.15, 0.28, 0.85, 1.2), s.woodMat, { x: prop.x, y: 0.14, z: prop.z, castShadow: true });
      for (const zOff of [-0.62, 0.62]) {
        batch.add(getSharedBoxGeo(0.48, 0.06, 0.48, 1.0), s.l178eFutonQuiltMat, { x: prop.x, y: 0.03, z: prop.z + zOff });
      }
      batch.add(getSharedPipeGeometry(0.11, 0.18, 10), s.l178ePotteryMat, { x: prop.x - 0.14, y: 0.37, z: prop.z });
      batch.add(getSharedPipeGeometry(0.05, 0.1, 8), s.l178ePotteryMat, { x: prop.x + 0.18, y: 0.33, z: prop.z + 0.12 });
    } else if (prop.kind === "L178E_KAMADO") {
      const by = prop.baseY || 0;
      batch.add(getSharedBoxGeo(1.35, 0.62, 1.05, 1.2), s.l178eRockMat, { x: prop.x, y: by + 0.31, z: prop.z, castShadow: true });
      batch.add(SHARED_GEOS.box, s.l178eHearthEmberMat, { x: prop.x, y: by + 0.22, z: prop.z + 0.54, sx: 0.42, sy: 0.26, sz: 0.04 });
      batch.add(getSharedPipeGeometry(0.28, 0.24, 14), s.transformerMat, { x: prop.x, y: by + 0.68, z: prop.z });
    } else if (prop.kind === "L3999_SUNSET_WINDOW") {
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const ww = prop.w || 15.6;
      const winH = h - 0.32;
      // Real commercial storefront sash: skip mullions & low transoms strictly inside revolving door throat (x=15.2 ±1.44)
      const numBays = Math.max(2, Math.round(ww / 1.6));
      for (let i = 0; i <= numBays; i++) {
        const mx = -ww * 0.5 + (ww * i) / numBays;
        const worldMx = prop.x + mx * cosR;
        if (prop.hasEntranceDoors && Math.abs(worldMx - 15.2) < 1.56) continue;
        batch.add(getSharedBoxGeo(0.11, winH, 0.28, 1.0), s.l3999MullionMat, {
          x: worldMx,
          y: h * 0.5,
          z: prop.z - mx * sinR,
          ry: rot,
          castShadow: true,
        });
      }
      for (const ty of [0.10, 1.05, 2.35, 4.15, h - 0.16]) {
        const isHeavy = ty === 0.10 || ty > h - 0.3;
        // Split rail cleanly on left & right of revolving door opening (x=15.2 ±1.40) + vertical infill jambs tying tightly to canopy!
        if (prop.hasEntranceDoors && ty < 2.95) {
          const minWx = prop.x - ww * 0.5;
          const maxWx = prop.x + ww * 0.5;
          for (const [s0, s1] of [[minWx, 13.80], [16.60, maxWx]]) {
            const segW = s1 - s0;
            if (segW < 0.2) continue;
            batch.add(getSharedBoxGeo(segW, isHeavy ? 0.24 : ty === 2.35 ? 0.13 : 0.09, isHeavy ? 0.28 : 0.14, 1.5), s.l3999MullionMat, {
              x: (s0 + s1) * 0.5, y: ty, z: prop.z, ry: rot, castShadow: true,
            });
          }
          continue;
        }
        batch.add(getSharedBoxGeo(ww + 0.1, isHeavy ? 0.24 : ty === 2.35 ? 0.13 : 0.09, isHeavy ? 0.28 : 0.14, 1.5), s.l3999MullionMat, {
          x: prop.x,
          y: ty,
          z: prop.z,
          ry: rot,
          castShadow: true,
        });
      }
      if (prop.hasEntranceDoors) {
        // Flanking bronze storefront jamb pilasters & solid spandrel header sealing revolving door 100% into curtain wall (ZERO glass/rail bleed-through!)
        for (const jx of [13.80, 16.60]) {
          batch.add(getSharedBoxGeo(0.16, h, 0.32, 1.0), s.l3999MullionMat, { x: jx, y: h * 0.5, z: prop.z, castShadow: true });
        }
        batch.add(getSharedBoxGeo(2.96, 0.24, 0.32, 1.0), s.l3999MullionMat, { x: 15.20, y: 2.86, z: prop.z, castShadow: true });
        // Split curtain-wall glass strictly AROUND the revolving door portal opening!
        const minWx = prop.x - ww * 0.5;
        const maxWx = prop.x + ww * 0.5;
        for (const [gx0, gx1] of [[minWx, 13.72], [16.68, maxWx]]) {
          const gw = gx1 - gx0;
          if (gw > 0.1) {
            batch.add(SHARED_GEOS.box, s.l3999SunsetGlassMat, {
              x: (gx0 + gx1) * 0.5, y: h * 0.5, z: prop.z, ry: rot, sx: gw, sy: winH - 0.16, sz: 0.05,
            });
          }
        }
        const topGlassH = Math.max(0.2, h - 2.98);
        batch.add(SHARED_GEOS.box, s.l3999SunsetGlassMat, {
          x: 15.20, y: 2.98 + topGlassH * 0.5, z: prop.z, ry: rot, sx: 2.80, sy: topGlassH - 0.12, sz: 0.05,
        });
      } else {
        batch.add(SHARED_GEOS.box, s.l3999SunsetGlassMat, {
          x: prop.x,
          y: h * 0.5,
          z: prop.z,
          ry: rot,
          sx: ww,
          sy: winH - 0.16,
          sz: 0.05,
        });
      }
      if (prop.hasExteriorTerrace) {
        // Exterior 399th-floor cantilevered balcony deck, glass balustrade & upper sunshade overhang overlooking "The Plane of Clouds"
        batch.add(getSharedBoxGeo(ww, 0.36, 2.4, 2.5), s.l11HollowConcreteMat, {
          x: prop.x - 1.55 * sinR,
          y: -0.18,
          z: prop.z - 1.55 * cosR,
          ry: rot,
          receiveShadow: true,
        });
        batch.add(SHARED_GEOS.box, s.l3999GlassDoorMat, {
          x: prop.x - 2.65 * sinR,
          y: 0.58,
          z: prop.z - 2.65 * cosR,
          ry: rot,
          sx: ww,
          sy: 1.15,
          sz: 0.06,
        });
        batch.add(SHARED_GEOS.box, s.rimMat, {
          x: prop.x - 2.65 * sinR,
          y: 1.17,
          z: prop.z - 2.65 * cosR,
          ry: rot,
          sx: ww + 0.06,
          sy: 0.06,
          sz: 0.1,
        });
        batch.add(getSharedBoxGeo(ww, 0.42, 2.0, 2.5), mats.ceiling, {
          x: prop.x - 1.35 * sinR,
          y: h + 0.21,
          z: prop.z - 1.35 * cosR,
          ry: rot,
        });
      }
    } else if (prop.kind === "L3999_LOBBY_TILE") {
      batch.add(getSharedWorldPlaneGeo(prop.w || 14.0, prop.d || 12.0, 2.4), s.l3999LobbyTileMat, {
        x: prop.x,
        y: 0.014,
        z: prop.z,
        rx: -Math.PI / 2,
        receiveShadow: true,
      });
    } else if (prop.kind === "L3999_SUNBEAM") {
      // Soft gradient-faded golden backlight pool on the floor + two thin slanted god-ray sheets (no hard box edges)
      const rot = prop.rotY || 0;
      batch.add(SHARED_GEOS.plane, s.l3999SunbeamMat, {
        x: prop.x,
        y: 0.024,
        z: prop.z + 1.6,
        rx: -Math.PI / 2,
        ry: rot,
        sx: prop.w || 4.2,
        sy: prop.d || 7.5,
      });
      for (const [ox, sw] of [[-1.3, 1.5], [1.1, 2.1]]) {
        batch.add(SHARED_GEOS.plane, s.l3999SunbeamMat, {
          x: prop.x + ox,
          y: 2.55,
          z: prop.z + 1.35,
          rx: -0.82,
          ry: rot,
          sx: sw,
          sy: 5.6,
        });
      }
    } else if (prop.kind === "L3999_STANCHION_ROW") {
      // Low-profile commercial Tensabarrier stanchions: flat beveled weighted disc base, tight contact AO, slimmer black cassette head, 4-way clips & matte woven nylon belt
      const rot = prop.rotY || 0;
      const len = prop.w || prop.len || 6.0;
      const count = Math.max(2, Math.floor(len / 1.2) + 1);
      const stGrp = new THREE.Group();
      stGrp.position.set(prop.x, 0, prop.z);
      stGrp.rotation.y = rot;
      const rubberMat = new THREE.MeshStandardMaterial({ color: 0x42454e, roughness: 0.88, metalness: 0.04 });
      const cassetteMat = new THREE.MeshStandardMaterial({ color: 0x3b414e, roughness: 0.34, metalness: 0.44, envMapIntensity: 1.55 });
      const cassetteTopMat = new THREE.MeshStandardMaterial({ color: 0xb6beca, roughness: 0.24, metalness: 0.86, envMapIntensity: 1.85 });
      const beltTexC = document.createElement("canvas");
      beltTexC.width = 64; beltTexC.height = 32;
      const bctx = beltTexC.getContext("2d");
      bctx.fillStyle = "#343b49";
      bctx.fillRect(0, 0, 64, 32);
      for (let x = 0; x < 64; x += 2) {
        bctx.fillStyle = x % 4 === 0 ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.09)";
        bctx.fillRect(x, 0, 1, 32);
      }
      for (let y = 0; y < 32; y += 2) {
        bctx.fillStyle = y % 4 === 0 ? "rgba(255,235,215,0.07)" : "rgba(0,0,0,0.04)";
        bctx.fillRect(0, y, 64, 1);
      }
      // Subtle woven selvedge edge hem top & bottom so belts separate crisply from dark mullions
      bctx.fillStyle = "rgba(220, 224, 234, 0.24)";
      bctx.fillRect(0, 0, 64, 2);
      bctx.fillRect(0, 30, 64, 2);
      const beltTex = new THREE.CanvasTexture(beltTexC);
      beltTex.colorSpace = THREE.SRGBColorSpace;
      beltTex.wrapS = THREE.RepeatWrapping; beltTex.wrapT = THREE.RepeatWrapping;
      beltTex.repeat.set(Math.max(4, len * 3), 1);
      // Rich matte charcoal woven nylon webbing with subtle sunset fabric sheen (never merges with dark mullions!)
      const beltMat = new THREE.MeshPhysicalMaterial({
        map: beltTex, color: 0x9099aa, roughness: 0.70, metalness: 0.05,
        sheen: 0.78, sheenColor: new THREE.Color(0xfae0c6), sheenRoughness: 0.40,
      });
      // Solid commercial Tensabarrier weighted cylinder base with vertical rubber bumper lip & beveled brushed-steel crown
      const baseProfile = [
        new THREE.Vector2(0.0, 0.016),
        new THREE.Vector2(0.156, 0.016),
        new THREE.Vector2(0.156, 0.028),
        new THREE.Vector2(0.146, 0.036),
        new THREE.Vector2(0.046, 0.044),
        new THREE.Vector2(0.035, 0.054),
        new THREE.Vector2(0.028, 0.058),
      ];
      const baseGeo = new THREE.LatheGeometry(baseProfile, 36);
      for (let i = 0; i < count; i++) {
        const lx = -len * 0.5 + (len * i) / (count - 1);
        const ao = new THREE.Mesh(SHARED_GEOS.plane, s.l3999ContactAoMat);
        ao.rotation.x = -Math.PI / 2;
        ao.position.set(lx, 0.0155, 0);
        ao.scale.set(0.32, 0.32, 1);
        const bumpRing = new THREE.Mesh(new THREE.CylinderGeometry(0.158, 0.159, 0.013, 36), new THREE.MeshStandardMaterial({ color: 0x262932, roughness: 0.86, metalness: 0.06 }));
        bumpRing.position.set(lx, 0.0225, 0);
        const base = new THREE.Mesh(baseGeo, s.rimMat);
        base.position.set(lx, 0.0, 0);
        base.castShadow = true;
        base.receiveShadow = true;
        const neckCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.031, 0.036, 0.016, 18), cassetteMat);
        neckCollar.position.set(lx, 0.072, 0);
        stGrp.add(neckCollar);
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.82, 14), s.rimMat);
        post.position.set(lx, 0.44, 0);
        post.castShadow = true;
        // Commercial cassette head (~11.5cm tall) with brushed top bezel, stepped anodized cap & 4-way dovetail receiver ribs
        const cassette = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.115, 18), cassetteMat);
        cassette.position.set(lx, 0.895, 0);
        cassette.castShadow = true;
        const headBotRim = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.033, 0.012, 18), s.rimMat);
        headBotRim.position.set(lx, 0.836, 0);
        const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.030, 0.036, 0.018, 18), cassetteTopMat);
        cap.position.set(lx, 0.960, 0);
        stGrp.add(headBotRim);
        for (const ribAng of [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5]) {
          const rib = new THREE.Mesh(new THREE.BoxGeometry(0.010, 0.072, 0.014), rubberMat);
          rib.position.set(lx + Math.cos(ribAng) * 0.032, 0.895, Math.sin(ribAng) * 0.032);
          rib.rotation.y = -ribAng;
          stGrp.add(rib);
        }
        // Rectangular plastic slide-lock buckle clips where belts dock into posts (respect skipSpan!)
        if (i < count - 1 && i !== prop.skipSpan) {
          const clipOut = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.062, 0.018), cassetteMat);
          clipOut.position.set(lx + 0.044, 0.895, 0);
          stGrp.add(clipOut);
        }
        if (i > 0 && i - 1 !== prop.skipSpan) {
          const clipIn = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.062, 0.018), cassetteMat);
          clipIn.position.set(lx - 0.044, 0.895, 0);
          stGrp.add(clipIn);
        }
        stGrp.add(ao, bumpRing, base, post, cassette, cap);
      }
      // Ultra-taut commercial retractable webbing (skip prop.skipSpan for walkable serpentine U-turns!)
      for (let i = 0; i < count - 1; i++) {
        if (i === prop.skipSpan) continue;
        const x0 = -len * 0.5 + (len * i) / (count - 1);
        const x1 = -len * 0.5 + (len * (i + 1)) / (count - 1);
        const spanW = Math.max(0.1, x1 - x0 - 0.09);
        const bGeo = new THREE.BoxGeometry(spanW, 0.048, 0.004, 12, 1, 1);
        const bPos = bGeo.attributes.position;
        for (let vi = 0; vi < bPos.count; vi++) {
          const u = (bPos.getX(vi) / spanW) * 2;
          bPos.setY(vi, bPos.getY(vi) - (1 - u * u) * 0.0095);
        }
        bGeo.computeVertexNormals();
        const belt = new THREE.Mesh(bGeo, beltMat);
        belt.position.set((x0 + x1) * 0.5, 0.895, 0);
        belt.castShadow = true;
        stGrp.add(belt);
      }
      // Optional serpentine U-turn connecting belt linking end post to the adjacent row (+Z or -Z)
      if (prop.endLinkZ && prop.endLinkSide) {
        const ex = prop.endLinkSide > 0 ? len * 0.5 : -len * 0.5;
        const sgnZ = prop.endLinkZ >= 0 ? 1 : -1;
        const linkSpan = Math.max(0.1, Math.abs(prop.endLinkZ) - 0.09);
        const lClipA = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.062, 0.026), cassetteMat);
        lClipA.position.set(ex, 0.895, sgnZ * 0.044);
        const lClipB = lClipA.clone();
        lClipB.position.z = prop.endLinkZ - sgnZ * 0.044;
        const lBelt = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.048, linkSpan), beltMat);
        lBelt.position.set(ex, 0.895, prop.endLinkZ * 0.5);
        lBelt.castShadow = true;
        stGrp.add(lClipA, lClipB, lBelt);
      }
      group.add(stGrp);
    } else if (prop.kind === "L3999_CURVED_NEON") {
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const span = prop.w || 8.2;

      // (a) Stepped multi-tier 72m white drywall bulkhead soffit anchored flush into east/west pilasters (z=6.0)
      const sofX = 12.0;
      const sofZ = 6.0;
      batch.add(getSharedBoxGeo(72.0, 0.82, 1.50, 2.0), s.l3999SoffitWallMat, {
        x: sofX, y: h - 0.41, z: sofZ, receiveShadow: true,
      });
      // Upper stepped reveal fascia & bright brushed L-angle trim (ZERO hard black stripe above magenta cove!)
      batch.add(getSharedBoxGeo(72.0, 0.30, 1.76, 2.0), s.l3999SoffitWallMat, {
        x: sofX, y: h - 0.15, z: sofZ, receiveShadow: true,
      });
      batch.add(getSharedBoxGeo(72.0, 0.036, 1.79, 2.0), s.rimMat, {
        x: sofX, y: h - 0.305, z: sofZ,
      });
      // Exact flush white & dark-anodized column capital collars seated STRICTLY on lobby pillars (5.6, 5.6) and (21.6, 5.6)!
      for (const colX of [5.6, 21.6]) {
        batch.add(getSharedBoxGeo(0.76, 0.045, 0.76, 1.0), s.l3999MullionMat, { x: colX, y: h - 0.90, z: 5.6 });
        batch.add(getSharedBoxGeo(0.84, 0.065, 0.84, 1.0), s.l3999SoffitWallMat, { x: colX, y: h - 0.955, z: 5.6 });
      }
      // Structural east & west wall return pilasters anchoring soffit beam ends cleanly into perimeter walls
      for (const endX of [-23.85, 47.85]) {
        batch.add(getSharedBoxGeo(0.42, h, 1.58, 1.5), s.l3999SoffitWallMat, { x: endX, y: h * 0.5, z: sofZ, receiveShadow: true });
        batch.add(getSharedBoxGeo(0.46, 0.18, 1.66, 1.0), s.l3999MullionMat, { x: endX, y: 0.09, z: sofZ });
      }
      // Clean matte satin bottom soffit cap + slim edge rails + recessed purple cove light
      batch.add(getSharedBoxGeo(72.0, 0.06, 1.50, 2.0), s.l3999SoffitWallMat, { x: sofX, y: h - 0.86, z: sofZ, receiveShadow: true });
      batch.add(getSharedBoxGeo(72.0, 0.055, 0.08, 2.0), s.l3999MullionMat, { x: sofX, y: h - 0.86, z: sofZ + 0.74 });
      batch.add(getSharedBoxGeo(72.0, 0.055, 0.08, 2.0), s.l3999MullionMat, { x: sofX, y: h - 0.86, z: sofZ - 0.74 });
      // Crisp magenta cove strip + feathered soft purple bounce wash wrapping soffit face & adjacent ceiling edge
      batch.add(getSharedPipeGeometry(0.055, 71.2, 10), s.l3999NeonCoreMagenta, {
        x: sofX, y: h - 0.90, z: sofZ + 0.72, rz: Math.PI / 2,
      });
      batch.add(getSharedPipeGeometry(0.11, 71.2, 10), s.l3999GlowPurple, {
        x: sofX, y: h - 0.90, z: sofZ + 0.72, rz: Math.PI / 2,
      });
      const coveWashC = document.createElement("canvas");
      coveWashC.width = 16; coveWashC.height = 128;
      const cwCtx = coveWashC.getContext("2d");
      const cwGrad = cwCtx.createLinearGradient(0, 128, 0, 0);
      cwGrad.addColorStop(0.0, "rgba(222, 92, 255, 0.52)");
      cwGrad.addColorStop(0.35, "rgba(182, 72, 238, 0.25)");
      cwGrad.addColorStop(0.75, "rgba(154, 62, 220, 0.09)");
      cwGrad.addColorStop(1.0, "rgba(154, 62, 220, 0.0)");
      cwCtx.fillStyle = cwGrad;
      cwCtx.fillRect(0, 0, 16, 128);
      const coveWashMat = new THREE.MeshBasicMaterial({
        map: new THREE.CanvasTexture(coveWashC),
        transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
      });
      const washFront = new THREE.Mesh(new THREE.PlaneGeometry(71.2, 0.86), coveWashMat);
      washFront.position.set(sofX, h - 0.46, sofZ + 0.77);
      const washCeilEdge = new THREE.Mesh(new THREE.PlaneGeometry(71.2, 2.3), coveWashMat);
      washCeilEdge.rotation.x = Math.PI / 2;
      washCeilEdge.position.set(sofX, h - 0.015, sofZ + 1.88);
      const washUnder = new THREE.Mesh(new THREE.PlaneGeometry(71.2, 1.38), coveWashMat);
      washUnder.rotation.x = Math.PI / 2;
      washUnder.position.set(sofX, h - 0.896, sofZ + 0.08);
      group.add(washFront, washCeilEdge, washUnder);

      // Bright bounce-lit white drywall bulkhead pocket framing the curved neon bay (bright architectural white sides, ZERO hard black gap!)
      const cofferWhiteMat = new THREE.MeshStandardMaterial({ color: 0xf4f2f8, emissive: 0xa49cb0, emissiveIntensity: 0.56, roughness: 0.80, metalness: 0.02 });
      const cofGridC = document.createElement("canvas");
      cofGridC.width = 256; cofGridC.height = 256;
      const cgCtx = cofGridC.getContext("2d");
      cgCtx.fillStyle = "#e8e4ec"; cgCtx.fillRect(0, 0, 256, 256);
      cgCtx.strokeStyle = "#b8b4be"; cgCtx.lineWidth = 4;
      for (let g = 0; g <= 256; g += 64) {
        cgCtx.beginPath(); cgCtx.moveTo(g, 0); cgCtx.lineTo(g, 256); cgCtx.stroke();
        cgCtx.beginPath(); cgCtx.moveTo(0, g); cgCtx.lineTo(256, g); cgCtx.stroke();
      }
      const cofGridTex = new THREE.CanvasTexture(cofGridC);
      cofGridTex.colorSpace = THREE.SRGBColorSpace;
      cofGridTex.wrapS = THREE.RepeatWrapping; cofGridTex.wrapT = THREE.RepeatWrapping;
      // BoxGeo(12.16, 0.05, 3.06, 1.0) already tiles UV per meter -> repeat(0.45, 0.45) yields clean ~55cm acoustic T-bar tiles!
      cofGridTex.repeat.set(0.45, 0.45);
      const cofferInsetMat = new THREE.MeshStandardMaterial({ map: cofGridTex, color: 0xffffff, emissive: 0x7b7388, emissiveIntensity: 0.34, roughness: 0.88, metalness: 0.04 });
      const cofferTrimMat = new THREE.MeshStandardMaterial({ color: 0xd0d4de, emissive: 0x4b505a, emissiveIntensity: 0.28, roughness: 0.34, metalness: 0.70 });
      const cofferStandoffMat = new THREE.MeshStandardMaterial({ color: 0xd8dce4, emissive: 0x4a4c54, emissiveIntensity: 0.28, roughness: 0.38, metalness: 0.42 });
      // Clean stepped white cap hiding dark top seam over purple linear beam
      batch.add(getSharedBoxGeo(72.0, 0.08, 0.24, 1.0), cofferWhiteMat, { x: sofX, y: h - 0.04, z: sofZ + 0.76 });
      batch.add(getSharedBoxGeo(11.8, 0.56, 0.34, 1.0), cofferWhiteMat, { x: prop.x, y: h - 0.28, z: 5.12 });
      batch.add(getSharedBoxGeo(11.8, 0.036, 0.38, 1.0), cofferTrimMat, { x: prop.x, y: h - 0.565, z: 5.12 });
      batch.add(getSharedBoxGeo(12.2, 0.56, 0.34, 1.0), cofferWhiteMat, { x: prop.x, y: h - 0.28, z: 1.78 });
      batch.add(getSharedBoxGeo(12.2, 0.036, 0.38, 1.0), cofferTrimMat, { x: prop.x, y: h - 0.565, z: 1.78 });
      for (const sideX of [-5.88, 5.88]) {
        batch.add(getSharedBoxGeo(0.36, 0.56, 3.6, 1.0), cofferWhiteMat, { x: prop.x + sideX, y: h - 0.28, z: 3.45 });
        batch.add(getSharedBoxGeo(0.40, 0.036, 3.6, 1.0), cofferTrimMat, { x: prop.x + sideX, y: h - 0.565, z: 3.45 });
      }
      // Curved neon coffer bay: EXACT corner-flush 4-sided pocket (identical height 0.56, bottom h-0.56, ZERO miter overhang!)
      batch.add(getSharedBoxGeo(12.24, 0.05, 2.96, 1.0), cofferInsetMat, { x: prop.x, y: h - 0.025, z: 8.26 });
      batch.add(getSharedBoxGeo(12.62, 0.56, 0.38, 1.0), cofferWhiteMat, { x: prop.x, y: h - 0.28, z: 9.74 });
      batch.add(getSharedBoxGeo(12.66, 0.038, 0.42, 1.0), cofferTrimMat, { x: prop.x, y: h - 0.565, z: 9.74 });
      batch.add(getSharedBoxGeo(12.62, 0.56, 0.38, 1.0), cofferWhiteMat, { x: prop.x, y: h - 0.28, z: 6.78 });
      batch.add(getSharedBoxGeo(12.66, 0.038, 0.42, 1.0), cofferTrimMat, { x: prop.x, y: h - 0.565, z: 6.78 });
      batch.add(getSharedBoxGeo(11.86, 0.04, 0.14, 1.0), cofferTrimMat, { x: prop.x, y: h - 0.055, z: 9.52 });
      for (const sideX of [-6.12, 6.12]) {
        batch.add(getSharedBoxGeo(0.38, 0.56, 2.58, 1.0), cofferWhiteMat, { x: prop.x + sideX, y: h - 0.28, z: 8.26 });
        batch.add(getSharedBoxGeo(0.42, 0.038, 2.58, 1.0), cofferTrimMat, { x: prop.x + sideX, y: h - 0.565, z: 8.26 });
      }
      const arcY = h - 0.36;
      const arcR_out = 13.8;
      const arcR_in = 13.34;
      const halfAng = 0.42;
      const circleCz = sofZ - 10.65;
      const makeRibbonWashMat = (rgbaPeak, rgbaMid) => {
        const wc = document.createElement("canvas");
        wc.width = 128; wc.height = 64;
        const wx = wc.getContext("2d");
        const wg = wx.createLinearGradient(0, 0, 0, 64);
        wg.addColorStop(0.0, "rgba(0,0,0,0)");
        wg.addColorStop(0.28, rgbaMid);
        wg.addColorStop(0.5, rgbaPeak);
        wg.addColorStop(0.72, rgbaMid);
        wg.addColorStop(1.0, "rgba(0,0,0,0)");
        wx.fillStyle = wg;
        wx.fillRect(0, 0, 128, 64);
        wx.globalCompositeOperation = "destination-in";
        const hg = wx.createLinearGradient(0, 0, 128, 0);
        hg.addColorStop(0.0, "rgba(0,0,0,0)");
        hg.addColorStop(0.10, "rgba(0,0,0,1)");
        hg.addColorStop(0.90, "rgba(0,0,0,1)");
        hg.addColorStop(1.0, "rgba(0,0,0,0)");
        wx.fillStyle = hg;
        wx.fillRect(0, 0, 128, 64);
        return new THREE.MeshBasicMaterial({
          map: new THREE.CanvasTexture(wc),
          transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
        });
      };
      const warmCeilWash = makeRibbonWashMat("rgba(255, 198, 48, 0.36)", "rgba(255, 174, 24, 0.16)");
      const cyanCeilWash = makeRibbonWashMat("rgba(10, 220, 255, 0.34)", "rgba(0, 188, 240, 0.15)");
      for (const [rad, coreMat, glowMat, washMat, washHalfW] of [
        [arcR_out, new THREE.MeshBasicMaterial({ color: 0xffbc18 }), s.l3999GlowWarm, warmCeilWash, 1.12],
        [arcR_in, new THREE.MeshBasicMaterial({ color: 0x10d8ff }), s.l3999GlowCyan, cyanCeilWash, 1.02],
      ]) {
        const curvePts = [];
        const curveSamples = 32;
        for (let i = 0; i <= curveSamples; i++) {
          const t = i / curveSamples;
          const ang = -halfAng + halfAng * 2 * t;
          // Pure constant-elevation smooth circular arc anchored cleanly by end ceiling risers (zero kinked S-bends!)
          curvePts.push(new THREE.Vector3(
            prop.x + Math.sin(ang) * rad,
            arcY,
            circleCz + Math.cos(ang) * rad
          ));
        }
        const curve = new THREE.CatmullRomCurve3(curvePts);
        const coreMesh = new THREE.Mesh(new THREE.TubeGeometry(curve, 72, 0.020, 10, false), coreMat);
        const haloMesh = new THREE.Mesh(new THREE.TubeGeometry(curve, 72, 0.064, 10, false), glowMat);
        group.add(coreMesh, haloMesh);
        // Continuous curved ribbon wash directly along the neon arc on smooth recessed coffer liner (ZERO discrete circular spots!)
        const ribSegs = 48;
        const rPositions = [];
        const rUvs = [];
        const rIndices = [];
        for (let i = 0; i <= ribSegs; i++) {
          const t = i / ribSegs;
          const ang = -halfAng + halfAng * 2 * t;
          const sa = Math.sin(ang), ca = Math.cos(ang);
          const xIn = prop.x + sa * (rad - washHalfW);
          const zIn = circleCz + ca * (rad - washHalfW);
          const xOut = prop.x + sa * (rad + washHalfW);
          const zOut = circleCz + ca * (rad + washHalfW);
          rPositions.push(xIn, h - 0.056, zIn, xOut, h - 0.056, zOut);
          rUvs.push(t, 0, t, 1);
          if (i < ribSegs) {
            const b = i * 2;
            rIndices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
          }
        }
        const ribGeo = new THREE.BufferGeometry();
        ribGeo.setAttribute("position", new THREE.Float32BufferAttribute(rPositions, 3));
        ribGeo.setAttribute("uv", new THREE.Float32BufferAttribute(rUvs, 2));
        ribGeo.setIndex(rIndices);
        ribGeo.computeVertexNormals();
        group.add(new THREE.Mesh(ribGeo, washMat));
        // 5 bright satin-silver vertical ceiling standoffs + saddle clips + clean silicone end boots!
        for (const frac of [0.0, 0.16, 0.33, 0.5, 0.67, 0.84, 1.0]) {
          const pt = curve.getPoint(frac);
          const rodH = Math.max(0.03, (h - 0.05) - pt.y);
          batch.add(getSharedPipeGeometry(frac === 0.0 || frac === 1.0 ? 0.015 : 0.011, rodH, 10), cofferStandoffMat, {
            x: pt.x, y: pt.y + rodH * 0.5, z: pt.z,
          });
          batch.add(getSharedPipeGeometry(0.028, 0.026, 12), cofferStandoffMat, {
            x: pt.x, y: pt.y, z: pt.z, rz: Math.PI / 2,
          });
          if (frac === 0.0 || frac === 1.0) {
            // Vertical riser grommet collar cleanly anchoring tube end UP into ceiling (ZERO isolated corner block!)
            batch.add(getSharedPipeGeometry(0.036, 0.07, 12), s.l3999MullionMat, {
              x: pt.x, y: pt.y + 0.02, z: pt.z,
            });
            batch.add(getSharedPipeGeometry(0.046, 0.024, 12), cofferStandoffMat, {
              x: pt.x, y: pt.y, z: pt.z, rz: Math.PI / 2,
            });
          }
          batch.add(getSharedPipeGeometry(frac === 0.0 || frac === 1.0 ? 0.068 : 0.042, 0.022, 14), cofferStandoffMat, {
            x: pt.x, y: h - 0.056, z: pt.z,
          });
        }
      }
    } else if (prop.kind === "L3999_TICKET_BOOTH") {
      // Photo-right curved elliptical cinema ticket booth strictly inside 3.6 x 2.4 collider (±1.80, ±1.20)
      const rot = prop.rotY || 0;
      const ex = 1.56;
      const ez = 0.98;
      // Enclosed architectural tempered glass with crisp Fresnel reflection & dark glazing gaskets!
      const boothGlassMat = new THREE.MeshPhysicalMaterial({
        color: 0xc2d8dc, roughness: 0.016, metalness: 0.34, reflectivity: 1.0, clearcoat: 1.0, clearcoatRoughness: 0.014,
        transparent: true, opacity: 0.31, envMapIntensity: 6.8, depthWrite: false, side: THREE.DoubleSide,
      });
      // Crisp dark floor contact AO + tight skirt shadow ring (strictly ABOVE y=0.014 marble floor!)
      batch.add(SHARED_GEOS.plane, s.l3999ContactAoMat, { x: prop.x, y: 0.017, z: prop.z, rx: -Math.PI / 2, ry: rot, sx: ex * 2.58, sy: ez * 2.68 });
      batch.add(getSharedPipeGeometry(1.0, 0.016, 40), new THREE.MeshBasicMaterial({ color: 0x0c0910, transparent: true, opacity: 0.58, depthWrite: false }), {
        x: prop.x, y: 0.018, z: prop.z, ry: rot, sx: ex + 0.05, sz: ez + 0.05,
      });
      batch.add(getSharedPipeGeometry(1.0, 0.11, 40), s.rimMat, {
        x: prop.x, y: 0.055, z: prop.z, ry: rot, sx: ex - 0.04, sz: ez - 0.04, castShadow: true, receiveShadow: true,
      });
      batch.add(getSharedPipeGeometry(1.0, 0.95, 40), s.l3999BoothBodyMat, {
        x: prop.x, y: 0.585, z: prop.z, ry: rot, sx: ex, sz: ez, castShadow: true, receiveShadow: true,
      });
      // Brushed metal counter sill + top/bottom window sash frames (cut cleanly around rear staff door at +Z!)
      const doorHalfAng = 0.255;
      batch.add(new THREE.CylinderGeometry(1.0, 1.0, 0.055, 40, 1, false, doorHalfAng, Math.PI * 2 - doorHalfAng * 2), s.rimMat, {
        x: prop.x, y: 1.08, z: prop.z, ry: rot, sx: ex + 0.06, sz: ez + 0.06,
      });
      batch.add(new THREE.CylinderGeometry(1.0, 1.0, 0.05, 40, 1, false, doorHalfAng, Math.PI * 2 - doorHalfAng * 2), s.l3999MullionMat, {
        x: prop.x, y: 1.13, z: prop.z, ry: rot, sx: ex - 0.01, sz: ez - 0.01,
      });
      batch.add(new THREE.CylinderGeometry(1.0, 1.0, 0.05, 40, 1, false, doorHalfAng, Math.PI * 2 - doorHalfAng * 2), s.l3999MullionMat, {
        x: prop.x, y: 2.44, z: prop.z, ry: rot, sx: ex - 0.01, sz: ez - 0.01,
      });
      // Dark EPDM rubber glazing gaskets framing glass top/bottom sills tightly (skip rear door cutout!)
      batch.add(new THREE.CylinderGeometry(1.0, 1.0, 0.018, 40, 1, false, doorHalfAng, Math.PI * 2 - doorHalfAng * 2), s.l3999BaffleDarkMat, {
        x: prop.x, y: 1.158, z: prop.z, ry: rot, sx: ex - 0.015, sz: ez - 0.015,
      });
      batch.add(new THREE.CylinderGeometry(1.0, 1.0, 0.018, 40, 1, false, doorHalfAng, Math.PI * 2 - doorHalfAng * 2), s.l3999BaffleDarkMat, {
        x: prop.x, y: 2.412, z: prop.z, ry: rot, sx: ex - 0.015, sz: ez - 0.015,
      });
      batch.add(getSharedPipeGeometry(1.0, 1.36, 40), boothGlassMat, {
        x: prop.x, y: 1.79, z: prop.z, ry: rot, sx: ex - 0.03, sz: ez - 0.03,
      });
      // Clean warm-lit architectural interior: dual glowing POS screens, keyboard, ticket printer, card reader, stool, security dome & staff door w/ hinges!
      const tbGrp = new THREE.Group();
      tbGrp.position.set(prop.x, 0, prop.z);
      tbGrp.rotation.y = rot;
      // Warm backlit interior soffit with 6 real recessed brushed-aluminum downlight bezels (no bare specular dot!)
      const litSoffit = new THREE.Mesh(
        new THREE.CylinderGeometry(1.0, 1.0, 0.022, 36),
        new THREE.MeshBasicMaterial({ color: 0xefe3d0 })
      );
      litSoffit.scale.set(ex - 0.12, 1.0, ez - 0.12);
      litSoffit.position.y = 2.442;
      const boothLight = new THREE.PointLight(0xffebd0, 3.8, 6.2, 2);
      boothLight.position.set(0, 1.88, -0.10);
      tbGrp.add(litSoffit, boothLight);
      for (const [dx0, dz0] of [[-0.82, -0.22], [0.0, -0.34], [0.82, -0.22], [-0.55, 0.24], [0.0, 0.30], [0.55, 0.24]]) {
        const ring = new THREE.Mesh(new THREE.RingGeometry(0.042, 0.068, 20), s.rimMat);
        ring.rotation.x = Math.PI / 2;
        ring.position.set(dx0, 2.428, dz0);
        const lens = new THREE.Mesh(new THREE.CircleGeometry(0.042, 20), s.l3999DownlightLensMat);
        lens.rotation.x = Math.PI / 2;
        lens.position.set(dx0, 2.427, dz0);
        tbGrp.add(ring, lens);
      }
      // Curved architectural interior privacy cabinet with brushed-aluminum drawer dividers & pulls!
      const tbPartGeo = new THREE.CylinderGeometry(1.0, 1.0, 0.64, 32, 1, true, -0.78, 1.56);
      const tbPart = new THREE.Mesh(tbPartGeo, s.l3999BoothBodyMat);
      tbPart.scale.set(ex - 0.16, 1.0, ez - 0.16);
      tbPart.position.set(0, 1.44, 0.0);
      // Crisp solid brushed-aluminum coping cap + drawer reveal strips along privacy cabinet!
      const tbPartCap = new THREE.Mesh(
        new THREE.CylinderGeometry(1.0, 1.0, 0.042, 32, 1, false, -0.80, 1.60),
        s.rimMat
      );
      tbPartCap.scale.set(ex - 0.135, 1.0, ez - 0.135);
      tbPartCap.position.set(0, 1.775, 0.0);
      tbGrp.add(tbPartCap);
      for (const ribY of [1.26, 1.48, 1.68]) {
        const rib = new THREE.Mesh(new THREE.CylinderGeometry(1.0, 1.0, 0.012, 32, 1, true, -0.76, 1.52), s.rimMat);
        rib.scale.set(ex - 0.148, 1.0, ez - 0.148);
        rib.position.set(0, ribY, 0.0);
        tbGrp.add(rib);
      }
      for (const pullAng of [-0.36, 0.36]) {
        const pull = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.014, 0.022), s.rimMat);
        pull.position.set(Math.sin(pullAng) * (ex - 0.14), 1.38, Math.cos(pullAng) * (ez - 0.14));
        pull.rotation.y = pullAng;
        tbGrp.add(pull);
      }
      // Clean white framed acrylic facility info placard mounted inside front-right glass bay (matching Regal Elmwood Center!)
      const infoC = document.createElement("canvas");
      infoC.width = 256; infoC.height = 320;
      const inCtx = infoC.getContext("2d");
      inCtx.fillStyle = "#dbd8df"; inCtx.fillRect(0, 0, 256, 320);
      inCtx.fillStyle = "#3a2730"; inCtx.fillRect(0, 0, 256, 56);
      inCtx.fillStyle = "#fff4ee"; inCtx.font = "700 26px sans-serif"; inCtx.textAlign = "center";
      inCtx.fillText("ARCADE INFO", 128, 37);
      inCtx.fillStyle = "#2b2a32"; inCtx.font = "600 18px sans-serif";
      inCtx.fillText("OPEN 24 HOURS", 128, 108);
      inCtx.fillStyle = "#5a5662"; inCtx.font = "500 16px sans-serif";
      inCtx.fillText("· PRIZE EXCHANGE", 128, 152);
      inCtx.fillText("· FOOD COURT WEST", 128, 184);
      inCtx.fillText("· HOTEL TOWER SOUTH", 128, 216);
      inCtx.fillText("· TEMP: 24.0 °C", 128, 248);
      inCtx.strokeStyle = "#cbc8d0"; inCtx.lineWidth = 2; inCtx.strokeRect(18, 82, 220, 200);
      const infoTex = new THREE.CanvasTexture(infoC);
      infoTex.colorSpace = THREE.SRGBColorSpace;
      // Mount ARCADE INFO acrylic card strictly INSIDE curved glass ellipse with tangent orientation (ZERO exterior float!)
      const infoAng = -0.34;
      const infoX = Math.sin(infoAng) * (ex - 0.08);
      const infoZ = -Math.cos(infoAng) * (ez - 0.08);
      const infoFrame = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.34, 0.016), s.rimMat);
      infoFrame.position.set(infoX, 1.56, infoZ);
      infoFrame.rotation.y = Math.PI - infoAng;
      const infoFace = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.30), new THREE.MeshBasicMaterial({ map: infoTex }));
      infoFace.position.set(0, 0, 0.009);
      infoFrame.add(infoFace);
      tbGrp.add(infoFrame);
      const tbDesk = new THREE.Mesh(new THREE.BoxGeometry(1.76, 0.055, 0.52), s.l4WhitePillarMat);
      tbDesk.position.set(0, 1.12, -0.16);
      // Dual glowing POS terminals (front customer-facing info display + cashier screen!)
      const posScreenC = document.createElement("canvas");
      posScreenC.width = 128; posScreenC.height = 96;
      const pctx = posScreenC.getContext("2d");
      pctx.fillStyle = "#16243a"; pctx.fillRect(0, 0, 128, 96);
      pctx.fillStyle = "#2b5c82"; pctx.fillRect(8, 8, 112, 16);
      pctx.fillStyle = "#8ce0ff"; pctx.fillRect(14, 13, 52, 6);
      for (let r = 0; r < 2; r++) for (let c = 0; c < 3; c++) {
        pctx.fillStyle = (r + c) % 2 === 0 ? "#284060" : "#3a4f74";
        pctx.fillRect(10 + c * 37, 32 + r * 28, 32, 22);
      }
      const posScreenMat = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(posScreenC) });
      for (const mx of [0.34, -0.18]) {
        const tbMon = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.25, 0.032), s.fanBodyMat);
        tbMon.position.set(mx, 1.34, -0.22);
        // Cashier-side UI faces INSIDE (+Z) ONLY — customers see realistic matte monitor rear housing + VESA mount!
        const tbScrIn = new THREE.Mesh(new THREE.PlaneGeometry(0.33, 0.21), posScreenMat);
        tbScrIn.position.set(mx, 1.34, -0.203);
        const tbVesa = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.11, 0.018), s.l3999BaffleDarkMat);
        tbVesa.position.set(mx, 1.34, -0.242);
        const tbStand = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.048, 0.12, 10), s.l3999BaffleDarkMat);
        tbStand.position.set(mx, 1.18, -0.22);
        tbGrp.add(tbMon, tbScrIn, tbVesa, tbStand);
      }
      const tbKb = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.018, 0.12), s.fanBodyMat);
      tbKb.position.set(0.34, 1.155, -0.04);
      const tbPrinter = new THREE.Mesh(new THREE.BoxGeometry(0.20, 0.14, 0.20), s.l3999BaffleDarkMat);
      tbPrinter.position.set(-0.56, 1.21, -0.20);
      const tbPrintSlot = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.012, 0.02), s.rimMat);
      tbPrintSlot.position.set(-0.56, 1.26, -0.10);
      const tbLed = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.010, 0.010), new THREE.MeshBasicMaterial({ color: 0x4ae3c8 }));
      tbLed.position.set(-0.49, 1.26, -0.10);
      tbGrp.add(tbLed);
      const tbCard = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.04, 0.12), s.l3999BaffleDarkMat);
      tbCard.position.set(0.06, 1.17, -0.10);
      tbCard.rotation.x = -0.35;
      // Complete counter swivel stool (5-prong base, pneumatic stem, footrest ring, cushion, spine & curved backrest!)
      const stoolGrp = new THREE.Group();
      stoolGrp.position.set(0.0, 0, 0.22);
      const stoolLeatherMat = new THREE.MeshStandardMaterial({ color: 0x262830, roughness: 0.56, metalness: 0.06 });
      const stoolBaseHub = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.056, 0.06, 12), s.rimMat);
      stoolBaseHub.position.y = 0.04;
      for (let sp = 0; sp < 5; sp++) {
        const sa = (sp / 5) * Math.PI * 2;
        const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.024, 0.028), s.rimMat);
        spoke.position.set(Math.cos(sa) * 0.12, 0.032, Math.sin(sa) * 0.12);
        spoke.rotation.y = -sa;
        const caster = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.022, 10), s.l3999BaffleDarkMat);
        caster.rotation.x = Math.PI / 2;
        caster.position.set(Math.cos(sa) * 0.23, 0.022, Math.sin(sa) * 0.23);
        stoolGrp.add(spoke, caster);
      }
      const stoolStem = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.030, 0.62, 12), s.rimMat);
      stoolStem.position.y = 0.36;
      const footRing = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.011, 8, 28), s.rimMat);
      footRing.rotation.x = Math.PI / 2;
      footRing.position.y = 0.28;
      const stoolSeat = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.20, 0.075, 22), stoolLeatherMat);
      stoolSeat.position.y = 0.70;
      const stoolSpine = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.38, 0.022), s.rimMat);
      stoolSpine.position.set(0, 0.89, 0.19);
      const stoolBack = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.24, 0.048), stoolLeatherMat);
      stoolBack.position.set(0.0, 1.07, 0.19);
      stoolGrp.add(stoolBaseHub, stoolStem, footRing, stoolSeat, stoolSpine, stoolBack);
      tbGrp.add(stoolGrp);
      // Minimal backlit opaque framed TICKETS lightbox centered cleanly inside glass bay on stainless rods!
      const tkC = document.createElement("canvas");
      tkC.width = 512; tkC.height = 128;
      const tkx = tkC.getContext("2d");
      tkx.fillStyle = "#16111b"; tkx.fillRect(0, 0, 512, 128);
      tkx.strokeStyle = "rgba(255,216,182,0.88)"; tkx.lineWidth = 4; tkx.strokeRect(8, 8, 496, 112);
      tkx.fillStyle = "#fff5ec"; tkx.font = "700 54px sans-serif"; tkx.textAlign = "center";
      tkx.fillText("TICKETS", 256, 70);
      tkx.fillStyle = "rgba(232,208,196,0.82)"; tkx.font = "600 22px sans-serif";
      tkx.fillText("INFO  ·  PRIZES  ·  LOUNGE", 256, 102);
      const tkTex = new THREE.CanvasTexture(tkC);
      tkTex.colorSpace = THREE.SRGBColorSpace;
      const tkMat = new THREE.MeshBasicMaterial({ map: tkTex });
      const tkCase = new THREE.Mesh(new THREE.BoxGeometry(1.06, 0.28, 0.09), s.rimMat);
      tkCase.position.set(0, 2.31, -ez + 0.07);
      const tkFront = new THREE.Mesh(new THREE.PlaneGeometry(0.98, 0.24), tkMat);
      tkFront.position.set(0, 2.31, -ez + 0.024);
      tkFront.rotation.y = Math.PI;
      for (const rdx of [-0.30, 0.30]) {
        const rd = new THREE.Mesh(new THREE.CylinderGeometry(0.010, 0.010, 0.16, 8), s.rimMat);
        rd.position.set(rdx, 2.43, -ez + 0.08);
        tbGrp.add(rd);
      }
      // Visible white ceiling-mounted security dome camera on front-right soffit overhang matching File:Level_3999.jpg
      const camBase = new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.072, 0.032, 18), s.l4WhitePillarMat);
      camBase.position.set(ex - 0.22, 2.46, -0.72);
      const camTrim = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.068, 0.018, 18), s.rimMat);
      camTrim.position.set(ex - 0.22, 2.442, -0.72);
      const camDome = new THREE.Mesh(new THREE.SphereGeometry(0.056, 16, 12), s.l3999BaffleDarkMat);
      camDome.position.set(ex - 0.22, 2.426, -0.72);
      tbGrp.add(camTrim);
      // Full-height 2.14m commercial staff entry door w/ extruded frame jambs, hinges & door closer arm!
      const sdOuter = new THREE.Mesh(new THREE.BoxGeometry(0.79, 2.24, 0.048), s.l3999MullionMat);
      sdOuter.position.set(0.0, 1.15, ez - 0.020);
      const sdGap = new THREE.Mesh(new THREE.BoxGeometry(0.72, 2.16, 0.036), s.l3999BaffleDarkMat);
      sdGap.position.set(0.0, 1.13, ez - 0.015);
      const sdLeaf = new THREE.Mesh(new THREE.BoxGeometry(0.69, 2.13, 0.038), s.l3999BoothBodyMat);
      sdLeaf.position.set(0.0, 1.12, ez - 0.010);
      const sdCloser = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.050, 0.048), s.rimMat);
      sdCloser.position.set(-0.18, 2.10, ez + 0.020);
      const sdCloserArm = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.014, 0.020), s.l3999MullionMat);
      sdCloserArm.position.set(-0.08, 2.14, ez + 0.034);
      sdCloserArm.rotation.z = -0.18;
      tbGrp.add(sdCloser, sdCloserArm);
      const sdLiteFrame = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.88, 0.042), s.rimMat);
      sdLiteFrame.position.set(0.0, 1.56, ez - 0.009);
      const sdLiteGlass = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.82, 0.044), boothGlassMat);
      sdLiteGlass.position.set(0.0, 1.56, ez - 0.009);
      const sdPushPlate = new THREE.Mesh(new THREE.BoxGeometry(0.64, 0.14, 0.012), s.rimMat);
      sdPushPlate.position.set(0.0, 0.14, ez + 0.011);
      const sdThreshold = new THREE.Mesh(new THREE.BoxGeometry(0.78, 0.024, 0.06), s.rimMat);
      sdThreshold.position.set(0.0, 0.032, ez - 0.004);
      const sdRosette = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.016, 14), s.rimMat);
      sdRosette.rotation.x = Math.PI / 2;
      sdRosette.position.set(0.25, 0.96, ez + 0.009);
      const sdHandle = new THREE.Mesh(new THREE.BoxGeometry(0.115, 0.020, 0.048), s.rimMat);
      sdHandle.position.set(0.21, 0.96, ez + 0.029);
      const sdLock = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.018, 12), s.rimMat);
      sdLock.rotation.x = Math.PI / 2;
      sdLock.position.set(0.25, 0.86, ez + 0.009);
      tbGrp.add(sdGap, sdLiteFrame, sdLiteGlass, sdPushPlate, sdThreshold, sdRosette, sdLock);
      for (const hy of [0.32, 1.12, 1.92]) {
        const hinge = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.072, 8), s.rimMat);
        hinge.position.set(-0.345, hy, ez + 0.011);
        tbGrp.add(hinge);
      }
      // Solid perforated stainless intercom speaker disc (compact r=0.068 dead-CENTER over deal tray!)
      const icC = document.createElement("canvas");
      icC.width = 96; icC.height = 96;
      const icCtx = icC.getContext("2d");
      icCtx.fillStyle = "#a2a8b4"; icCtx.fillRect(0, 0, 96, 96);
      icCtx.fillStyle = "#181a20";
      for (let gy = 16; gy < 82; gy += 9) for (let gx = 16; gx < 82; gx += 9) {
        if (Math.hypot(gx - 48, gy - 48) < 35) { icCtx.beginPath(); icCtx.arc(gx, gy, 2.7, 0, Math.PI * 2); icCtx.fill(); }
      }
      const speakRing = new THREE.Mesh(new THREE.TorusGeometry(0.070, 0.012, 12, 28), s.rimMat);
      speakRing.position.set(0.0, 1.54, -ez + 0.030);
      const speakFlange = new THREE.Mesh(new THREE.CylinderGeometry(0.084, 0.084, 0.014, 24), s.l3999MullionMat);
      speakFlange.rotation.x = Math.PI / 2;
      speakFlange.position.set(0.0, 1.54, -ez + 0.026);
      const speakDisc = new THREE.Mesh(
        new THREE.CircleGeometry(0.058, 24),
        new THREE.MeshStandardMaterial({ map: new THREE.CanvasTexture(icC), roughness: 0.34, metalness: 0.72 })
      );
      speakDisc.position.set(0.0, 1.54, -ez + 0.018);
      speakDisc.rotation.y = Math.PI;
      tbGrp.add(speakFlange);
      for (const ba of [0.785, 2.356, 3.927, 5.498]) {
        const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.0055, 0.0055, 0.016, 6), s.rimMat);
        bolt.rotation.x = Math.PI / 2;
        bolt.position.set(Math.cos(ba) * 0.070, 1.54 + Math.sin(ba) * 0.070, -ez + 0.024);
        tbGrp.add(bolt);
      }
      // Recessed brushed stainless deal tray with dark coin-well depression right under centered intercom!
      const dealTray = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.034, 0.24), s.rimMat);
      dealTray.position.set(0.0, 1.112, -ez + 0.015);
      const dealWell = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.012, 0.14), s.l3999BaffleDarkMat);
      dealWell.position.set(0.0, 1.126, -ez + 0.015);
      tbGrp.add(tbPart, tbDesk, tbKb, tbPrinter, tbPrintSlot, tbCard, tkCase, tkFront, camBase, camDome, sdOuter, sdLeaf, sdHandle, speakRing, speakDisc, dealTray, dealWell);
      // Canon vivid blue-violet upper + coral-red lower glass neon tubes (zero blown-out white ribbon!)
      const coreViolet = new THREE.MeshBasicMaterial({ color: 0xb68aff });
      const glowViolet = new THREE.MeshBasicMaterial({ color: 0x6234ff, transparent: true, opacity: 0.42, blending: THREE.AdditiveBlending, depthWrite: false });
      const coreCoral = new THREE.MeshBasicMaterial({ color: 0xff6b82 });
      const makeSpillMat = (rgbaPeak) => {
        const sc = document.createElement("canvas");
        sc.width = 16; sc.height = 64;
        const sx = sc.getContext("2d");
        const sg = sx.createLinearGradient(0, 0, 0, 64);
        sg.addColorStop(0.0, "rgba(0,0,0,0)");
        sg.addColorStop(0.5, rgbaPeak);
        sg.addColorStop(1.0, "rgba(0,0,0,0)");
        sx.fillStyle = sg;
        sx.fillRect(0, 0, 16, 64);
        return new THREE.MeshBasicMaterial({
          map: new THREE.CanvasTexture(sc), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
        });
      };
      const violetSpill = makeSpillMat("rgba(136, 92, 255, 0.50)");
      const redSpill = makeSpillMat("rgba(255, 62, 102, 0.54)");
      // Continuous curved horizontal transom bar tying TICKETS lightbox seamlessly into side mullions (skip rear staff door!)
      batch.add(new THREE.CylinderGeometry(1.0, 1.0, 0.044, 40, 1, false, doorHalfAng, Math.PI * 2 - doorHalfAng * 2), s.rimMat, {
        x: prop.x, y: 2.16, z: prop.z, ry: rot, sx: ex - 0.01, sz: ez - 0.01,
      });
      // Slim cool-grey raceway backing behind neon tubes (canon two-tier mounting depth + soft bounce fascia spill!)
      const backRacewayMat = new THREE.MeshStandardMaterial({ color: 0xb0b6c4, roughness: 0.36, metalness: 0.58 });
      for (const [ry0, coreMat, glowMat, spillMat] of [
        [2.89, coreViolet, glowViolet, violetSpill],
        [2.59, coreCoral, s.l3999GlowRed, redSpill],
      ]) {
        const backChannel = new THREE.Mesh(new THREE.CylinderGeometry(1.0, 1.0, 0.046, 56, 1, true), backRacewayMat);
        backChannel.scale.set(ex + 0.102, 1.0, ez + 0.102);
        backChannel.position.y = ry0;
        const fasciaSpill = new THREE.Mesh(new THREE.CylinderGeometry(1.0, 1.0, 0.25, 56, 1, true), spillMat);
        fasciaSpill.scale.set(ex + 0.108, 1.0, ez + 0.108);
        fasciaSpill.position.y = ry0;
        const coreRing = new THREE.Mesh(new THREE.TorusGeometry(1.0, 0.012, 12, 64), coreMat);
        coreRing.rotation.x = Math.PI / 2;
        coreRing.scale.set(ex + 0.132, ez + 0.132, 1.0);
        coreRing.position.y = ry0;
        const haloRing = new THREE.Mesh(new THREE.TorusGeometry(1.0, 0.032, 12, 64), glowMat);
        haloRing.rotation.x = Math.PI / 2;
        haloRing.scale.set(ex + 0.132, ez + 0.132, 1.0);
        haloRing.position.y = ry0;
        tbGrp.add(backChannel, fasciaSpill, coreRing, haloRing);
        for (let si = 0; si < 16; si++) {
          const sa = (si / 16) * Math.PI * 2;
          const isBoot = si % 4 === 0;
          const standOff = new THREE.Mesh(new THREE.CylinderGeometry(isBoot ? 0.017 : 0.008, isBoot ? 0.017 : 0.008, 0.044, 8), s.l3999BaffleDarkMat);
          standOff.rotation.z = Math.PI / 2;
          standOff.rotation.y = -sa;
          standOff.position.set(Math.cos(sa) * (ex + 0.114), ry0, Math.sin(sa) * (ez + 0.114));
          tbGrp.add(standOff);
        }
      }
      group.add(tbGrp);
      // Dark interior recessed soffit ceiling disc seated cleanly BELOW fascia bottom (2.48) — ZERO Z-fighting!
      batch.add(getSharedPipeGeometry(1.0, 0.02, 36), s.l3999MullionMat, {
        x: prop.x, y: 2.46, z: prop.z, ry: rot, sx: ex - 0.06, sz: ez - 0.06,
      });
      // Vertical mullions offset half-a-bay so the front cashier bay, intercom & TICKETS sign are completely unobstructed!
      const cosTB = Math.cos(rot);
      const sinTB = Math.sin(rot);
      for (let mi = 0; mi < 8; mi++) {
        const a = ((mi + 0.5) / 8) * Math.PI * 2;
        const lx = Math.cos(a) * (ex - 0.03);
        const lz = Math.sin(a) * (ez - 0.03);
        batch.add(getSharedBoxGeo(0.056, 1.36, 0.056, 1.0), s.rimMat, {
          x: prop.x + lx * cosTB + lz * sinTB,
          y: 1.79,
          z: prop.z - lx * sinTB + lz * cosTB,
          ry: rot,
        });
      }
      // Smooth cool deep burgundy-charcoal upper curved fascia (rich dead-matte architectural finish, ZERO PVC glare band!)
      const boothUpperFasciaMat = new THREE.MeshStandardMaterial({ color: 0x42313b, roughness: 0.88, metalness: 0.02, envMapIntensity: 0.24 });
      batch.add(getSharedPipeGeometry(1.0, 0.56, 64), boothUpperFasciaMat, {
        x: prop.x, y: 2.76, z: prop.z, ry: rot, sx: ex + 0.10, sz: ez + 0.10, castShadow: true,
      });
      for (const ty of [2.48, 3.04]) {
        batch.add(getSharedPipeGeometry(1.0, 0.038, 40), s.rimMat, {
          x: prop.x, y: ty, z: prop.z, ry: rot, sx: ex + 0.125, sz: ez + 0.125,
        });
      }
    } else if (prop.kind === "L3999_NEON_ARCH") {
      // Ceiling-suspended lobby->arcade divider with twin physical hanger rods anchored into ceiling slab (no floating bar!)
      const ay = prop.y || h - 0.52;
      const rodH = Math.max(0.15, h - ay);
      for (const rxOff of [-4.4, 4.4]) {
        batch.add(getSharedPipeGeometry(0.032, rodH, 8), s.rimMat, {
          x: prop.x + rxOff,
          y: ay + rodH * 0.5,
          z: prop.z,
        });
      }
      batch.add(SHARED_GEOS.box, s.arcadeCabinetMat, {
        x: prop.x,
        y: ay + 0.06,
        z: prop.z,
        sx: 10.6,
        sy: 0.14,
        sz: 0.24,
      });
      batch.add(SHARED_GEOS.box, s.neonColors[0], {
        x: prop.x,
        y: ay - 0.03,
        z: prop.z,
        sx: 10.4,
        sy: 0.06,
        sz: 0.10,
      });
      batch.add(SHARED_GEOS.box, s.neonColors[1], {
        x: prop.x,
        y: ay - 0.16,
        z: prop.z,
        sx: 9.6,
        sy: 0.05,
        sz: 0.08,
      });
    } else if (prop.kind === "L3999_ARCADE_CARPET") {
      const cw = prop.w || 7.4;
      const cd = prop.d || 5.0;
      batch.add(getSharedBoxGeo(cw, 0.024, cd, 2.0), s.l3999CarpetMat, {
        x: prop.x,
        y: 0.012,
        z: prop.z,
        receiveShadow: true,
      });
      for (const ez of [-cd * 0.49, cd * 0.49]) {
        batch.add(SHARED_GEOS.box, s.neonColors[1], {
          x: prop.x,
          y: 0.028,
          z: prop.z + ez,
          sx: cw,
          sy: 0.014,
          sz: 0.06,
        });
      }
    } else if (prop.kind === "L3999_ROSATIN_BOARD") {
      // Reception counter + grounded twin posts + rear-mounted glowing Rosatin Hotel key board with lit room key fobs
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      batch.add(getSharedBoxGeo(3.6, 1.08, 0.72, 1.5), s.l3999MallMarbleMat, {
        x: prop.x,
        y: 0.54,
        z: prop.z,
        ry: rot,
        castShadow: true,
      });
      // Canonical brass service bell resting on the Rosatin reception counter
      batch.add(getSharedPipeGeometry(0.085, 0.05, 14), s.brassMat, {
        x: prop.x + cosR * 1.15 - sinR * 0.14,
        y: 1.105,
        z: prop.z - sinR * 1.15 - cosR * 0.14,
      });
      batch.add(getSharedPipeGeometry(0.018, 0.04, 8), s.brassMat, {
        x: prop.x + cosR * 1.15 - sinR * 0.14,
        y: 1.14,
        z: prop.z - sinR * 1.15 - cosR * 0.14,
      });
      batch.add(SHARED_GEOS.box, s.neonColors[0], {
        x: prop.x - sinR * 0.37,
        y: 1.09,
        z: prop.z - cosR * 0.37,
        ry: rot,
        sx: 3.62,
        sy: 0.05,
        sz: 0.04,
      });
      const backX = prop.x + sinR * 0.32;
      const backZ = prop.z + cosR * 0.32;
      for (const pxOff of [-1.05, 1.05]) {
        batch.add(getSharedPipeGeometry(0.032, 1.72, 8), s.rimMat, {
          x: backX + cosR * pxOff,
          y: 1.94,
          z: backZ - sinR * pxOff,
        });
      }
      batch.add(SHARED_GEOS.box, s.l3999RosatinMat, { x: backX, y: 2.38, z: backZ, ry: rot, sx: 2.3, sy: 0.88, sz: 0.08 });
      // White hotel key board framed in dark aluminum with brass hook pegs & actual key+fob silhouettes
      batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: backX, y: 1.62, z: backZ, ry: rot, sx: 2.32, sy: 0.64, sz: 0.05 });
      batch.add(SHARED_GEOS.box, s.l4WhitePillarMat, { x: backX - sinR * 0.015, y: 1.62, z: backZ - cosR * 0.015, ry: rot, sx: 2.2, sy: 0.54, sz: 0.05 });
      if (prop.dynamicKeys) {
        const slots = ["01", "02", "03", "04", "05", "06"];
        slots.forEach((slot, col) => {
          const kx = (col - 2.5) * 0.34;
          const fobMat = s.neonColors[col % 2];
          // Brass hook pegs mounted permanently on the board (2 rows per key slot)
          for (let row = 0; row < 2; row += 1) {
            const ky = 1.48 + row * 0.24;
            batch.add(getSharedPipeGeometry(0.012, 0.06, 6), s.brassMat, {
              x: backX + cosR * kx - sinR * 0.05,
              y: ky + 0.06,
              z: backZ - sinR * kx - cosR * 0.05,
              rx: Math.PI / 2,
              ry: rot,
            });
            // Actual hanging key silhouette: glowing fob tag + brass ring + metal key blade
            const keyGrp = new THREE.Group();
            keyGrp.position.set(backX + cosR * kx - sinR * 0.065, ky, backZ - sinR * kx - cosR * 0.065);
            keyGrp.rotation.y = rot;
            const ring = new THREE.Mesh(new THREE.TorusGeometry(0.02, 0.004, 6, 12), s.brassMat);
            ring.position.set(0, 0.04, 0);
            const tag = new THREE.Mesh(SHARED_GEOS.box, fobMat);
            tag.scale.set(0.068, 0.095, 0.018);
            tag.position.set(-0.016, -0.025, 0);
            const blade = new THREE.Mesh(SHARED_GEOS.box, s.brassMat);
            blade.scale.set(0.014, 0.075, 0.008);
            blade.position.set(0.024, -0.015, 0);
            keyGrp.add(ring, tag, blade);
            keyGrp.userData = { keySlot: slot };
            group.add(keyGrp);
            l3999KeyFobMeshes.push(keyGrp);
          }
        });
      } else {
        for (let row = 0; row < 2; row += 1) {
          for (let col = 0; col < 6; col += 1) {
            const kx = (col - 2.5) * 0.32;
            const ky = 1.48 + row * 0.26;
            batch.add(SHARED_GEOS.box, s.neonColors[(row + col) % 2], {
              x: backX + cosR * kx - sinR * 0.04,
              y: ky,
              z: backZ - sinR * kx - cosR * 0.04,
              ry: rot,
              sx: 0.06,
              sy: 0.11,
              sz: 0.03,
            });
          }
        }
      }
    } else if (prop.kind === "L3999_NEON_STRIP") {
      const isX = prop.axis === "x";
      const neonMat = prop.colorHex === 0x64e8f7 ? s.neonColors[0] : s.neonColors[1];
      batch.add(SHARED_GEOS.box, neonMat, {
        x: prop.x,
        y: prop.y,
        z: prop.z,
        sx: isX ? prop.length : 0.18,
        sy: 0.08,
        sz: isX ? 0.18 : prop.length,
      });
    } else if (prop.kind === "L3999_NEON_PILLAR") {
      batch.add(getSharedBoxGeo(0.76, h, 0.76, 1.5), s.l3999MallMarbleMat, { x: prop.x, y: h * 0.5, z: prop.z });
      batch.add(SHARED_GEOS.box, s.neonColors[1], { x: prop.x, y: 2.4, z: prop.z, sx: 0.82, sy: 0.1, sz: 0.82 });
    } else if (prop.kind === "L3999_ARCADE_CAB") {
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const cMat = s.neonColors[(prop.colorIdx || 0) % s.neonColors.length];
      batch.add(getSharedBoxGeo(0.72, 1.88, 0.7, 1.5), s.arcadeCabinetMat, {
        x: prop.x,
        y: 0.94,
        z: prop.z,
        ry: rot,
        castShadow: true,
      });
      // Control deck ledge + coin door + joysticks/buttons + illuminated CRT screen + top marquee box
      batch.add(getSharedBoxGeo(0.72, 0.14, 0.26, 1.0), s.arcadeCabinetMat, {
        x: prop.x + 0.42 * sinR,
        y: 0.96,
        z: prop.z + 0.42 * cosR,
        ry: rot,
      });
      for (const jOff of [-0.18, 0.18]) {
        batch.add(getSharedPipeGeometry(0.012, 0.08, 6), s.rimMat, {
          x: prop.x + jOff * cosR + 0.44 * sinR,
          y: 1.07,
          z: prop.z - jOff * sinR + 0.44 * cosR,
        });
        batch.add(getSharedPipeGeometry(0.025, 0.03, 8), cMat, {
          x: prop.x + jOff * cosR + 0.44 * sinR,
          y: 1.11,
          z: prop.z - jOff * sinR + 0.44 * cosR,
        });
      }
      batch.add(SHARED_GEOS.box, s.rimMat, {
        x: prop.x + 0.36 * sinR,
        y: 0.48,
        z: prop.z + 0.36 * cosR,
        ry: rot,
        sx: 0.34,
        sy: 0.44,
        sz: 0.03,
      });
      batch.add(SHARED_GEOS.box, s.arcadeScreenMats[(prop.screenIdx || 0) % s.arcadeScreenMats.length], {
        x: prop.x + 0.36 * sinR,
        y: 1.32,
        z: prop.z + 0.36 * cosR,
        ry: rot,
        sx: 0.56,
        sy: 0.48,
        sz: 0.05,
      });
      batch.add(SHARED_GEOS.box, cMat, {
        x: prop.x + 0.36 * sinR,
        y: 1.78,
        z: prop.z + 0.36 * cosR,
        ry: rot,
        sx: 0.64,
        sy: 0.18,
        sz: 0.06,
      });
    } else if (prop.kind === "L3999_LOUNGE_SET") {
      // Built inside a clean local THREE.Group so Euler rotation NEVER twists armrests/legs!
      const rot = prop.rotY || 0;
      const lgGrp = new THREE.Group();
      lgGrp.position.set(prop.x, 0, prop.z);
      lgGrp.rotation.y = rot;
      // Spotless woven warm-greige low-pile architectural area rug (clean tonal separation from mauve sofa, ZERO gloss!)
      const rugC = document.createElement("canvas");
      rugC.width = 256; rugC.height = 256;
      const rgCtx = rugC.getContext("2d");
      rgCtx.fillStyle = "#c8c4be"; rgCtx.fillRect(0, 0, 256, 256);
      for (let ry0 = 0; ry0 < 256; ry0 += 2) {
        rgCtx.fillStyle = ry0 % 4 === 0 ? "rgba(255,255,255,0.09)" : "rgba(62,56,50,0.07)";
        rgCtx.fillRect(0, ry0, 256, 1);
      }
      for (let rx0 = 0; rx0 < 256; rx0 += 4) {
        rgCtx.fillStyle = "rgba(70,64,58,0.04)";
        rgCtx.fillRect(rx0, 0, 1, 256);
      }
      rgCtx.strokeStyle = "rgba(96,88,80,0.34)"; rgCtx.lineWidth = 10; rgCtx.strokeRect(5, 5, 246, 246);
      const rugTex = new THREE.CanvasTexture(rugC);
      rugTex.colorSpace = THREE.SRGBColorSpace;
      // Woven low-pile matte rug normal/bump map (eliminates plastic sheen band!)
      const rugBumpC = document.createElement("canvas");
      rugBumpC.width = 128; rugBumpC.height = 128;
      const rbCtx = rugBumpC.getContext("2d");
      rbCtx.fillStyle = "#808080"; rbCtx.fillRect(0, 0, 128, 128);
      for (let by = 0; by < 128; by += 2) for (let bx = 0; bx < 128; bx += 2) {
        const v = ((bx + by) % 4 === 0) ? 168 : 96;
        rbCtx.fillStyle = `rgb(${v},${v},${v})`; rbCtx.fillRect(bx, by, 2, 2);
      }
      const rugBumpTex = new THREE.CanvasTexture(rugBumpC);
      rugBumpTex.wrapS = THREE.RepeatWrapping; rugBumpTex.wrapT = THREE.RepeatWrapping;
      rugBumpTex.repeat.set(16, 10);
      const rugMat = new THREE.MeshStandardMaterial({ map: rugTex, bumpMap: rugBumpTex, bumpScale: 0.012, roughness: 1.0, metalness: 0.0, envMapIntensity: 0.0 });
      const rugMesh = new THREE.Mesh(new THREE.BoxGeometry(4.55, 0.014, 2.55), rugMat);
      rugMesh.position.set(0.45, 0.021, 0.36);
      rugMesh.receiveShadow = true;
      rugMesh.castShadow = true;
      const rugEdgeMat = new THREE.MeshStandardMaterial({ color: 0xaba59d, roughness: 1.0, metalness: 0.0, envMapIntensity: 0.0 });
      const rugHemF = new THREE.Mesh(new THREE.BoxGeometry(4.56, 0.014, 0.026), rugEdgeMat);
      rugHemF.position.set(0.45, 0.021, 0.36 + 1.275);
      const rugHemB = rugHemF.clone(); rugHemB.position.z = 0.36 - 1.275;
      const rugHemL = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.014, 2.56), rugEdgeMat);
      rugHemL.position.set(0.45 - 2.275, 0.021, 0.36);
      const rugHemR = rugHemL.clone(); rugHemR.position.x = 0.45 + 2.275;
      lgGrp.add(rugHemF, rugHemB, rugHemL, rugHemR);
      const rugBorderAo = new THREE.Mesh(SHARED_GEOS.plane, s.l3999ContactAoMat);
      rugBorderAo.rotation.x = -Math.PI / 2;
      rugBorderAo.position.set(0.45, 0.016, 0.36);
      rugBorderAo.scale.set(4.78, 2.78, 1);
      // Tight grounded double-layered contact AO hugging furniture footprints (strictly above rug top y=0.028!)
      const sofaAo = new THREE.Mesh(SHARED_GEOS.plane, s.l3999ContactAoMat);
      sofaAo.rotation.x = -Math.PI / 2;
      sofaAo.position.set(0, 0.029, 0.04);
      sofaAo.scale.set(2.34, 1.12, 1);
      const sofaAoCore = new THREE.Mesh(SHARED_GEOS.plane, new THREE.MeshBasicMaterial({ color: 0x161218, transparent: true, opacity: 0.36, depthWrite: false }));
      sofaAoCore.rotation.x = -Math.PI / 2;
      sofaAoCore.position.set(0, 0.0295, 0.04);
      sofaAoCore.scale.set(2.04, 0.80, 1);
      const plAo = new THREE.Mesh(SHARED_GEOS.plane, s.l3999ContactAoMat);
      plAo.rotation.x = -Math.PI / 2;
      plAo.position.set(1.88, 0.029, -0.35);
      plAo.scale.set(0.84, 0.84, 1);
      const plAoCore = new THREE.Mesh(new THREE.CircleGeometry(0.28, 24), new THREE.MeshBasicMaterial({ color: 0x161218, transparent: true, opacity: 0.38, depthWrite: false }));
      plAoCore.rotation.x = -Math.PI / 2;
      plAoCore.position.set(1.88, 0.0295, -0.35);
      lgGrp.add(rugBorderAo, rugMesh, sofaAo, sofaAoCore, plAo, plAoCore);
      for (const [tlx, tlz] of [[-0.53, 0.72], [0.53, 0.72], [-0.53, 1.28], [0.53, 1.28]]) {
        const fAo = new THREE.Mesh(SHARED_GEOS.plane, s.l3999ContactAoMat);
        fAo.rotation.x = -Math.PI / 2;
        fAo.position.set(tlx, 0.029, tlz);
        fAo.scale.set(0.22, 0.22, 1);
        lgGrp.add(fAo);
      }
      // Tapered gunmetal sofa legs
      for (const [lx, lz] of [[-0.90, -0.28], [0.90, -0.28], [-0.90, 0.36], [0.90, 0.36]]) {
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.015, 0.12, 10), s.l3999MullionMat);
        leg.position.set(lx, 0.06, lz);
        lgGrp.add(leg);
      }
      // Tailored upholstered base deck + plush 3-seat cushions + rounded front waterfall roll
      const sBase = new THREE.Mesh(getSharedBoxGeo(1.94, 0.22, 0.78, 1.5), s.loungeMat);
      sBase.position.set(0, 0.22, 0.04);
      sBase.castShadow = true;
      sBase.receiveShadow = true;
      lgGrp.add(sBase);
      const makePlushCushionGeo = (w, hh, d) => {
        const g = new THREE.BoxGeometry(w, hh, d, 12, 8, 8);
        const pos = g.attributes.position;
        for (let vi = 0; vi < pos.count; vi++) {
          const nx = Math.abs(pos.getX(vi)) / (w * 0.5);
          const nz = Math.abs(pos.getZ(vi)) / (d * 0.5);
          const edge = Math.max(0.86, 1.0 - 0.08 * (nx * nx * nx + nz * nz * nz));
          pos.setY(vi, pos.getY(vi) * edge);
        }
        g.computeVertexNormals();
        return g;
      };
      // Subtle dark interior seat-back crease shadow strip + vertical cushion dividers + tailored seat/back cushions
      const creaseShadow = new THREE.Mesh(new THREE.BoxGeometry(1.86, 0.055, 0.09), new THREE.MeshBasicMaterial({ color: 0x261d2e, transparent: true, opacity: 0.55, depthWrite: false }));
      creaseShadow.position.set(0, 0.44, -0.15);
      lgGrp.add(creaseShadow);
      for (const cxGap of [-0.31, 0.31]) {
        const cGap = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.13, 0.65), new THREE.MeshBasicMaterial({ color: 0x281f32, transparent: true, opacity: 0.45, depthWrite: false }));
        cGap.position.set(cxGap, 0.39, 0.08);
        lgGrp.add(cGap);
      }
      const seatCushGeo = makePlushCushionGeo(0.59, 0.125, 0.66);
      const backCushGeo = makePlushCushionGeo(0.58, 0.42, 0.17);
      for (const cx of [-0.62, 0, 0.62]) {
        const cTop = new THREE.Mesh(seatCushGeo, s.loungeMat);
        cTop.position.set(cx, 0.39, 0.08);
        cTop.receiveShadow = true;
        const cFront = new THREE.Mesh(new THREE.CylinderGeometry(0.056, 0.056, 0.57, 10), s.loungeMat);
        cFront.rotation.z = Math.PI / 2;
        cFront.position.set(cx, 0.39, 0.40);
        const bCush = new THREE.Mesh(backCushGeo, s.loungeMat);
        bCush.position.set(cx, 0.60, -0.22);
        bCush.rotation.x = -0.14;
        lgGrp.add(cTop, cFront, bCush);
      }
      // Structured back frame + rounded top rail bolster
      const sBack = new THREE.Mesh(getSharedBoxGeo(2.04, 0.52, 0.16, 1.5), s.loungeMat);
      sBack.position.set(0, 0.56, -0.32);
      sBack.castShadow = true;
      const bRoll = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 2.04, 14), s.loungeMat);
      bRoll.rotation.z = Math.PI / 2;
      bRoll.position.set(0, 0.82, -0.32);
      lgGrp.add(sBack, bRoll);
      // Clean FLUSH track armrests with cylinder top caps oriented strictly FRONT-TO-BACK along local Z!
      for (const ax of [-0.99, 0.99]) {
        const arm = new THREE.Mesh(getSharedBoxGeo(0.16, 0.44, 0.82, 1.0), s.loungeMat);
        arm.position.set(ax, 0.35, 0.02);
        arm.castShadow = true;
        const armCap = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.82, 14), s.loungeMat);
        armCap.rotation.x = Math.PI / 2;
        armCap.position.set(ax, 0.57, 0.02);
        lgGrp.add(arm, armCap);
      }
      // Two plump contrasting champagne-ivory linen throw pillows tucked casually into armrests (zero same-color flat purple board!)
      const mutedPillowMat = new THREE.MeshPhysicalMaterial({ color: 0xc9c2be, roughness: 0.88, metalness: 0.0, sheen: 0.48, sheenColor: new THREE.Color(0xeae4df), sheenRoughness: 0.56 });
      const pillowGeo = new THREE.BoxGeometry(0.40, 0.36, 0.168, 14, 14, 6);
      const pvPos = pillowGeo.attributes.position;
      for (let vi = 0; vi < pvPos.count; vi++) {
        const px = pvPos.getX(vi) / 0.20;
        const py = pvPos.getY(vi) / 0.18;
        const puff = 0.44 + 0.56 * Math.max(0.0, Math.cos(px * 1.18) * Math.cos(py * 1.18));
        pvPos.setZ(vi, pvPos.getZ(vi) * puff);
        pvPos.setX(vi, pvPos.getX(vi) * (1.0 - 0.08 * py * py));
        pvPos.setY(vi, pvPos.getY(vi) * (1.0 - 0.08 * px * px));
      }
      pillowGeo.computeVertexNormals();
      for (const [px0, pz0, pRotX, pYaw, pTilt] of [[-0.68, -0.02, -0.36, 0.44, 0.25], [0.64, -0.05, -0.24, -0.34, -0.14]]) {
        const pil = new THREE.Mesh(pillowGeo, mutedPillowMat);
        pil.rotation.set(pRotX, pYaw, pTilt);
        pil.position.set(px0, 0.585, pz0);
        pil.castShadow = true;
        lgGrp.add(pil);
      }
      // Sleek architectural coffee table: faint green-tinted tempered glass top + lower smoked-glass shelf + corner standoffs + cross-stretchers!
      const smokedGlassMat = new THREE.MeshPhysicalMaterial({
        color: 0x264448, roughness: 0.014, metalness: 0.42, reflectivity: 1.0, clearcoat: 1.0, clearcoatRoughness: 0.012,
        transparent: true, opacity: 0.48, envMapIntensity: 7.5,
      });
      const tTop = new THREE.Mesh(getSharedBoxGeo(1.12, 0.028, 0.62, 1.0), smokedGlassMat);
      tTop.position.set(0, 0.365, 1.0);
      const tLowerShelf = new THREE.Mesh(new THREE.BoxGeometry(1.04, 0.016, 0.54), smokedGlassMat);
      tLowerShelf.position.set(0, 0.145, 1.0);
      for (const rzS of [-0.27, 0.27]) {
        const sRail = new THREE.Mesh(new THREE.BoxGeometry(1.06, 0.018, 0.018), s.l3999MullionMat);
        sRail.position.set(0, 0.135, 1.0 + rzS);
        lgGrp.add(sRail);
      }
      lgGrp.add(tTop, tLowerShelf);
      for (const [tlx, tlz] of [[-0.51, 0.74], [0.51, 0.74], [-0.51, 1.26], [0.51, 1.26]]) {
        const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.014, 14), s.rimMat);
        disc.position.set(tlx, 0.379, tlz);
        lgGrp.add(disc);
      }
      for (const rzOff of [-0.30, 0.30]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.026, 0.026), s.l3999MullionMat);
        rail.position.set(0, 0.35, 1.0 + rzOff);
        lgGrp.add(rail);
      }
      for (const rxOff of [-0.55, 0.55]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.026, 0.62), s.l3999MullionMat);
        rail.position.set(rxOff, 0.35, 1.0);
        lgGrp.add(rail);
      }
      for (const [tlx, tlz] of [[-0.53, 0.72], [0.53, 0.72], [-0.53, 1.28], [0.53, 1.28]]) {
        const tLeg = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.020, 0.35, 12), s.l3999MullionMat);
        tLeg.position.set(tlx, 0.175, tlz);
        const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.012, 12), s.rimMat);
        foot.position.set(tlx, 0.006, tlz);
        lgGrp.add(tLeg, foot);
      }
      // Subtle pale blue-green architectural glass edge strips around tempered coffee table top
      const glassEdgeMat = new THREE.MeshStandardMaterial({ color: 0x9ec4c0, roughness: 0.18, metalness: 0.25, transparent: true, opacity: 0.85 });
      for (const ezOff of [-0.312, 0.312]) {
        const ge = new THREE.Mesh(new THREE.BoxGeometry(1.124, 0.028, 0.008), glassEdgeMat);
        ge.position.set(0, 0.365, 1.0 + ezOff);
        lgGrp.add(ge);
      }
      for (const exOff of [-0.562, 0.562]) {
        const ge = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.028, 0.624), glassEdgeMat);
        ge.position.set(exOff, 0.365, 1.0);
        lgGrp.add(ge);
      }
      // Lush indoor mall Areca/Kentia palm pulled cleanly away from sofa armrest & walkway (x=1.88, z=-0.35!)
      const pGrp = new THREE.Group();
      pGrp.position.set(1.88, 0, -0.35);
      const potProfile = [
        new THREE.Vector2(0.0, 0.0),
        new THREE.Vector2(0.24, 0.0),
        new THREE.Vector2(0.24, 0.055),
        new THREE.Vector2(0.28, 0.075),
        new THREE.Vector2(0.325, 0.44),
        new THREE.Vector2(0.34, 0.49),
        new THREE.Vector2(0.30, 0.51),
        new THREE.Vector2(0.28, 0.45),
      ];
      const ceramicPotMat = new THREE.MeshPhysicalMaterial({ color: 0xebe9ec, roughness: 0.22, metalness: 0.04, clearcoat: 0.72, clearcoatRoughness: 0.16, envMapIntensity: 1.45 });
      const pot = new THREE.Mesh(new THREE.LatheGeometry(potProfile, 28), ceramicPotMat);
      pot.castShadow = true;
      pot.receiveShadow = true;
      const potLip = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.018, 12, 32), ceramicPotMat);
      potLip.rotation.x = Math.PI / 2;
      potLip.position.y = 0.50;
      pGrp.add(potLip);
      // Clean darker green-brown banded palm bark texture + polished dark river pebbles inside planter
      const caneC = document.createElement("canvas");
      caneC.width = 64; caneC.height = 128;
      const cnCtx = caneC.getContext("2d");
      const cnG = cnCtx.createLinearGradient(0, 128, 0, 0);
      cnG.addColorStop(0.0, "#4b4135");
      cnG.addColorStop(0.65, "#4d593e");
      cnG.addColorStop(1.0, "#385b35");
      cnCtx.fillStyle = cnG; cnCtx.fillRect(0, 0, 64, 128);
      for (let y = 0; y < 128; y += 12) {
        cnCtx.fillStyle = "rgba(22, 18, 12, 0.42)";
        cnCtx.fillRect(0, y, 64, 2);
        cnCtx.fillStyle = "rgba(210, 215, 190, 0.16)";
        cnCtx.fillRect(0, y + 2, 64, 1);
      }
      const caneTex = new THREE.CanvasTexture(caneC);
      caneTex.colorSpace = THREE.SRGBColorSpace;
      const caneMat = new THREE.MeshStandardMaterial({ map: caneTex, roughness: 0.72, metalness: 0.02 });
      const pebbleC = document.createElement("canvas");
      pebbleC.width = 128; pebbleC.height = 128;
      const pbCtx = pebbleC.getContext("2d");
      // Clean smooth light-charcoal architectural river pebbles (zero black crush!)
      pbCtx.fillStyle = "#52555c"; pbCtx.fillRect(0, 0, 128, 128);
      for (let i = 0; i < 190; i++) {
        const px = (i * 37) % 128;
        const py = (i * 61) % 128;
        const r = 5 + (i % 6);
        const shade = 92 + (i % 34);
        pbCtx.fillStyle = `rgb(${shade}, ${shade + 1}, ${shade + 3})`;
        pbCtx.beginPath(); pbCtx.ellipse(px, py, r, r * 0.72, i * 0.8, 0, Math.PI * 2); pbCtx.fill();
      }
      const pebbleTex = new THREE.CanvasTexture(pebbleC);
      pebbleTex.colorSpace = THREE.SRGBColorSpace;
      const soil = new THREE.Mesh(
        new THREE.CylinderGeometry(0.285, 0.285, 0.03, 24),
        new THREE.MeshStandardMaterial({ map: pebbleTex, color: 0xffffff, roughness: 0.94, metalness: 0.0 })
      );
      soil.position.y = 0.45;
      pGrp.add(pot, soil);
      // 3 organically curved multi-stem ringed palm trunks
      const stemDefs = [
        [[0.0, 0.44, 0.0], [0.03, 0.92, -0.02], [0.08, 1.48, -0.04], 0.036, 0.022],
        [[0.06, 0.44, 0.05], [0.14, 0.85, 0.09], [0.22, 1.24, 0.13], 0.031, 0.019],
        [[-0.06, 0.44, -0.03], [-0.14, 0.78, -0.09], [-0.20, 1.06, -0.14], 0.028, 0.017],
      ];
      const crowns = [];
      for (const [p0, p1, p2, rBase, rTop] of stemDefs) {
        const sCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(...p0),
          new THREE.Vector3(...p1),
          new THREE.Vector3(...p2),
        ]);
        const sGeo = new THREE.TubeGeometry(sCurve, 14, rBase, 8, false);
        const pos = sGeo.attributes.position;
        for (let vi = 0; vi < pos.count; vi++) {
          const t = Math.min(1, Math.max(0, (pos.getY(vi) - p0[1]) / Math.max(0.1, p2[1] - p0[1])));
          const cPt = sCurve.getPoint(t);
          const sc = 1 - t * (1 - rTop / rBase);
          pos.setXYZ(vi, cPt.x + (pos.getX(vi) - cPt.x) * sc, pos.getY(vi), cPt.z + (pos.getZ(vi) - cPt.z) * sc);
        }
        sGeo.computeVertexNormals();
        const stem = new THREE.Mesh(sGeo, caneMat);
        stem.castShadow = true;
        pGrp.add(stem);
        crowns.push(new THREE.Vector3(...p2));
      }
      const glossyLeafMat = new THREE.MeshPhysicalMaterial({
        color: 0x3b6c3c, emissive: 0x0c1b0c, emissiveIntensity: 0.12, roughness: 0.30, metalness: 0.04, clearcoat: 0.45, clearcoatRoughness: 0.28, side: THREE.DoubleSide,
      });
      // Scatter dense dark 3D polished decorative river stones blanketing entire planter top
      const stoneMat = new THREE.MeshStandardMaterial({ color: 0x202126, roughness: 0.48, metalness: 0.06 });
      const stoneGeo = new THREE.SphereGeometry(0.034, 8, 6);
      for (let si = 0; si < 56; si++) {
        const sa = si * 2.3999;
        const sr = 0.04 + Math.sqrt((si + 1) / 56) * 0.22;
        const st = new THREE.Mesh(stoneGeo, stoneMat);
        st.scale.set(1.25, 0.48, 0.92 + (si % 3) * 0.16);
        st.position.set(Math.cos(sa) * sr, 0.47, Math.sin(sa) * sr);
        st.rotation.y = sa;
        pGrp.add(st);
      }
      // 18 graceful arching pinnate fronds with drooping curved leaflet blades
      const frondLeafGeo = new THREE.PlaneGeometry(0.052, 0.24, 1, 2);
      frondLeafGeo.translate(0, 0.12, 0);
      const lPos = frondLeafGeo.attributes.position;
      for (let vi = 0; vi < lPos.count; vi++) {
        const ty = lPos.getY(vi) / 0.24;
        const wFac = Math.sin(ty * Math.PI * 0.88 + 0.12) * (1 - ty * 0.35);
        lPos.setX(vi, lPos.getX(vi) * wFac);
        lPos.setZ(vi, -ty * ty * 0.055);
      }
      frondLeafGeo.computeVertexNormals();
      for (let fi = 0; fi < 18; fi++) {
        const origin = crowns[fi % crowns.length];
        const tier = Math.floor(fi / 6);
        const yaw = (fi / 6) * Math.PI * 2 + tier * 0.52 + ((fi % 2) * 0.18);
        const fLen = 0.74 + (fi % 3) * 0.14;
        const fH = 0.56 - tier * 0.08;
        const fDroop = 0.06 - tier * 0.16;
        const fCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(0, 0, 0),
          new THREE.Vector3(0, fH * 0.72, fLen * 0.32),
          new THREE.Vector3(0, fH * 0.56 + fDroop * 0.35, fLen * 0.68),
          new THREE.Vector3(0, fDroop, fLen),
        ]);
        const fGrp = new THREE.Group();
        fGrp.position.copy(origin);
        fGrp.rotation.y = yaw;
        const rachis = new THREE.Mesh(new THREE.TubeGeometry(fCurve, 10, 0.008, 6, false), glossyLeafMat);
        fGrp.add(rachis);
        for (let pair = 0; pair < 9; pair++) {
          const t = 0.14 + (pair / 8) * 0.82;
          const pt = fCurve.getPoint(t);
          const tan = fCurve.getTangent(t);
          const lScale = 0.55 + Math.sin(t * Math.PI) * 0.75;
          for (const side of [-1, 1]) {
            const blade = new THREE.Mesh(frondLeafGeo, glossyLeafMat);
            blade.position.copy(pt);
            blade.scale.set(1.0, lScale, 1.0);
            blade.rotation.set(Math.atan2(tan.y, tan.z) * 0.35 + 0.55, side * 0.45, -side * 1.12);
            fGrp.add(blade);
          }
        }
        pGrp.add(fGrp);
      }
      lgGrp.add(pGrp);
      group.add(lgGrp);
    } else if (prop.kind === "L3999_NEON_POOL") {
      // Official Level_6999.jpeg: true 3D recessed iridescent blue mosaic pool (-0.65m deep) with flush deck rim & waterline neon LEDs
      const pw = prop.w || 11.0;
      const pd = prop.d || 8.2;
      const depth = prop.depth ?? 0.65;
      // Recessed blue mosaic floor slab
      batch.add(getSharedBoxGeo(pw, 0.08, pd, 1.6), s.l3999PoolTileMat, {
        x: prop.x,
        y: -depth - 0.04,
        z: prop.z,
        receiveShadow: true,
      });
      // Four recessed mosaic inner walls
      for (const [rx, rz, rw, rd] of [
        [0, -pd * 0.5 - 0.05, pw + 0.2, 0.1],
        [0, pd * 0.5 + 0.05, pw + 0.2, 0.1],
        [-pw * 0.5 - 0.05, 0, 0.1, pd],
        [pw * 0.5 + 0.05, 0, 0.1, pd],
      ]) {
        batch.add(getSharedBoxGeo(rw, depth + 0.04, rd, 1.6), s.l3999PoolTileMat, {
          x: prop.x + rx,
          y: -depth * 0.5,
          z: prop.z + rz,
          receiveShadow: true,
        });
      }
      // Subtle flush coping trim (zero chunky Level 37 white curb!)
      for (const [rx, rz, rw, rd] of [
        [0, -pd * 0.5 - 0.10, pw + 0.40, 0.20],
        [0, pd * 0.5 + 0.10, pw + 0.40, 0.20],
        [-pw * 0.5 - 0.10, 0, 0.20, pd],
        [pw * 0.5 + 0.10, 0, 0.20, pd],
      ]) {
        batch.add(getSharedBoxGeo(rw, 0.04, rd, 2.0), s.l3999LobbyTileMat, {
          x: prop.x + rx,
          y: 0.02,
          z: prop.z + rz,
          receiveShadow: true,
        });
      }
      // Underwater neon LED strips hugging all four interior waterline walls
      for (const [ox, oz, sxN, szN, matN] of [
        [0, -pd * 0.5 + 0.02, pw - 0.1, 0.06, s.neonColors[0]],
        [0, pd * 0.5 - 0.02, pw - 0.1, 0.06, s.neonColors[1]],
        [-pw * 0.5 + 0.02, 0, 0.06, pd - 0.1, s.neonColors[0]],
        [pw * 0.5 - 0.02, 0, 0.06, pd - 0.1, s.neonColors[1]],
      ]) {
        batch.add(SHARED_GEOS.box, matN, {
          x: prop.x + ox,
          y: -0.14,
          z: prop.z + oz,
          sx: sxN,
          sy: 0.05,
          sz: szN,
        });
      }
      // Translucent iridescent Paradis Water surface shimmering just below deck level
      batch.add(SHARED_GEOS.plane, s.paradisPoolMat, {
        x: prop.x,
        y: -0.06,
        z: prop.z,
        rx: -Math.PI / 2,
        sx: pw,
        sy: pd,
      });
    } else if (prop.kind === "L3999_MAGENTA_COVE") {
      // Real open-center 4-sided recessed ceiling cove (does NOT block ceiling lights inside!) — Level_6999.jpeg
      const cw = prop.w || 12.0;
      const cd = prop.d || 9.0;
      const fasciaW = 0.72;
      const dropH = 0.34;
      const coveY = h - dropH * 0.5;
      for (const [ox, oz, sw, sd] of [
        [0, -cd * 0.5 - fasciaW * 0.5, cw + fasciaW * 2, fasciaW],
        [0, cd * 0.5 + fasciaW * 0.5, cw + fasciaW * 2, fasciaW],
        [-cw * 0.5 - fasciaW * 0.5, 0, fasciaW, cd],
        [cw * 0.5 + fasciaW * 0.5, 0, fasciaW, cd],
      ]) {
        batch.add(getSharedBoxGeo(sw, dropH, sd, 2.0), s.l3999SoffitWallMat, {
          x: prop.x + ox,
          y: coveY,
          z: prop.z + oz,
          receiveShadow: true,
        });
      }
      // Glowing vivid magenta LED cove strips tucked cleanly along all 4 inner edges
      for (const [ox, oz, sw, sd] of [
        [0, -cd * 0.5 + 0.02, cw, 0.08],
        [0, cd * 0.5 - 0.02, cw, 0.08],
        [-cw * 0.5 + 0.02, 0, 0.08, cd],
        [cw * 0.5 - 0.02, 0, 0.08, cd],
      ]) {
        batch.add(SHARED_GEOS.box, s.l3999MagentaCoveMat, {
          x: prop.x + ox,
          y: h - dropH + 0.06,
          z: prop.z + oz,
          sx: sw,
          sy: 0.08,
          sz: sd,
        });
      }
      // Soft magenta additive ceiling wash floating inside the open recessed cove
      batch.add(SHARED_GEOS.plane, s.l3999GlowPurple, {
        x: prop.x,
        y: h - 0.03,
        z: prop.z,
        rx: Math.PI / 2,
        sx: cw,
        sy: cd,
      });
    } else if (prop.kind === "L3999_DECK_CHAIR") {
      // Grounded poolside lounge chair with 4 metal legs & backrest angled facing the pool (+Z)
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const toW = (lx, lz) => [prop.x + lx * cosR + lz * sinR, prop.z - lx * sinR + lz * cosR];
      for (const [lx, lz] of [[-0.28, -0.68], [0.28, -0.68], [-0.28, 0.68], [0.28, 0.68]]) {
        const [wx, wz] = toW(lx, lz);
        batch.add(getSharedPipeGeometry(0.022, 0.22, 6), s.rimMat, { x: wx, y: 0.11, z: wz });
      }
      batch.add(SHARED_GEOS.box, s.rimMat, {
        x: prop.x,
        y: 0.24,
        z: prop.z,
        ry: rot,
        sx: 0.68,
        sy: 0.05,
        sz: 1.66,
      });
      const [sx0, sz0] = toW(0, 0.24);
      batch.add(SHARED_GEOS.box, s.l3999RedSeatMat, {
        x: sx0,
        y: 0.29,
        z: sz0,
        ry: rot,
        sx: 0.62,
        sy: 0.07,
        sz: 1.12,
      });
      const [bx0, bz0] = toW(0, -0.56);
      batch.add(SHARED_GEOS.box, s.l3999RedSeatMat, {
        x: bx0,
        y: 0.50,
        z: bz0,
        rx: 0.55,
        ry: rot,
        sx: 0.62,
        sy: 0.07,
        sz: 0.72,
      });
    } else if (prop.kind === "L3999_RIDE_ARCADE") {
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      batch.add(SHARED_GEOS.box, s.arcadeCabinetMat, {
        x: prop.x,
        y: 0.1,
        z: prop.z,
        ry: rot,
        sx: 1.7,
        sy: 0.2,
        sz: 2.3,
      });
      for (const sxOff of [-0.42, 0.42]) {
        batch.add(SHARED_GEOS.box, s.l3999CubicleFabricMat, {
          x: prop.x + sxOff * cosR + 0.55 * sinR,
          y: 0.45,
          z: prop.z - sxOff * sinR + 0.55 * cosR,
          ry: rot,
          sx: 0.6,
          sy: 0.22,
          sz: 0.62,
        });
        batch.add(SHARED_GEOS.box, s.l3999CubicleFabricMat, {
          x: prop.x + sxOff * cosR + 0.85 * sinR,
          y: 0.82,
          z: prop.z - sxOff * sinR + 0.85 * cosR,
          rx: 0.15,
          ry: rot,
          sx: 0.56,
          sy: 0.68,
          sz: 0.14,
        });
        // Steering/blaster turret mount in front of each seat
        batch.add(getSharedPipeGeometry(0.03, 0.36, 6), s.rimMat, {
          x: prop.x + sxOff * cosR - 0.12 * sinR,
          y: 0.68,
          z: prop.z - sxOff * sinR - 0.12 * cosR,
        });
        batch.add(SHARED_GEOS.box, s.fanBodyMat, {
          x: prop.x + sxOff * cosR - 0.12 * sinR,
          y: 0.88,
          z: prop.z - sxOff * sinR - 0.12 * cosR,
          ry: rot,
          sx: 0.22,
          sy: 0.12,
          sz: 0.26,
        });
      }
      batch.add(SHARED_GEOS.box, s.arcadeCabinetMat, {
        x: prop.x - 0.68 * sinR,
        y: 1.15,
        z: prop.z - 0.68 * cosR,
        ry: rot,
        sx: 1.6,
        sy: 1.9,
        sz: 0.66,
      });
      // Screen cleanly offset in front of cabinet hood (zero Z-fighting/clip)
      batch.add(SHARED_GEOS.box, s.arcadeScreenMats[1], {
        x: prop.x - 0.32 * sinR,
        y: 1.32,
        z: prop.z - 0.32 * cosR,
        ry: rot,
        sx: 1.32,
        sy: 0.88,
        sz: 0.05,
      });
      batch.add(SHARED_GEOS.box, s.neonColors[0], {
        x: prop.x - 0.34 * sinR,
        y: 1.98,
        z: prop.z - 0.34 * cosR,
        ry: rot,
        sx: 1.48,
        sy: 0.14,
        sz: 0.08,
      });
    } else if (prop.kind === "L3999_CLAW_MACHINE") {
      // Framed claw machine: base deck, 4 aluminum corner posts, grounded prizes, overhead gantry & claw arm, coin panel
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      batch.add(getSharedBoxGeo(1.05, 0.9, 1.05, 1.0), s.l3999ClawYellowMat, {
        x: prop.x,
        y: 0.45,
        z: prop.z,
        ry: rot,
      });
      for (const [cx, cz] of [[-0.49, -0.49], [0.49, -0.49], [-0.49, 0.49], [0.49, 0.49]]) {
        batch.add(SHARED_GEOS.box, s.rimMat, {
          x: prop.x + cx * cosR + cz * sinR,
          y: 1.42,
          z: prop.z - cx * sinR + cz * cosR,
          ry: rot,
          sx: 0.06,
          sy: 1.08,
          sz: 0.06,
        });
      }
      batch.add(SHARED_GEOS.box, s.l3999GlassDoorMat, {
        x: prop.x,
        y: 1.42,
        z: prop.z,
        ry: rot,
        sx: 0.96,
        sy: 1.02,
        sz: 0.96,
      });
      batch.add(SHARED_GEOS.box, s.l3999ClawYellowMat, {
        x: prop.x,
        y: 2.08,
        z: prop.z,
        ry: rot,
        sx: 1.08,
        sy: 0.28,
        sz: 1.08,
      });
      // Control ledge & glowing joystick on front (+Z local)
      batch.add(SHARED_GEOS.box, s.rimMat, {
        x: prop.x + 0.56 * sinR,
        y: 0.86,
        z: prop.z + 0.56 * cosR,
        ry: rot,
        sx: 0.86,
        sy: 0.10,
        sz: 0.16,
      });
      // Overhead crane gantry rail, dropped cable & 3-prong claw gripper
      batch.add(SHARED_GEOS.box, s.rimMat, { x: prop.x, y: 1.88, z: prop.z, ry: rot, sx: 0.88, sy: 0.04, sz: 0.06 });
      batch.add(getSharedPipeGeometry(0.012, 0.36, 6), s.rimMat, { x: prop.x + 0.12 * cosR, y: 1.70, z: prop.z - 0.12 * sinR });
      batch.add(getSharedPipeGeometry(0.045, 0.05, 8), s.rimMat, { x: prop.x + 0.12 * cosR, y: 1.52, z: prop.z - 0.12 * sinR });
      for (let gi = 0; gi < 3; gi++) {
        const ga = (gi / 3) * Math.PI * 2;
        batch.add(SHARED_GEOS.box, s.rimMat, {
          x: prop.x + 0.12 * cosR + Math.cos(ga) * 0.065,
          y: 1.44,
          z: prop.z - 0.12 * sinR + Math.sin(ga) * 0.065,
          ry: -ga,
          rz: 0.42,
          sx: 0.018,
          sy: 0.16,
          sz: 0.018,
        });
      }
      // Prizes resting strictly flush on base top (y=0.90)
      for (let pi = 0; pi < 3; pi++) {
        const pxOff = (pi - 1) * 0.24;
        batch.add(SHARED_GEOS.box, s.neonColors[pi % s.neonColors.length], {
          x: prop.x + pxOff * cosR,
          y: 1.01,
          z: prop.z - pxOff * sinR,
          ry: rot + pi * 0.5,
          sx: 0.22,
          sy: 0.22,
          sz: 0.22,
        });
      }
    } else if (prop.kind === "L3999_KITCHEN_COUNTER") {
      // Grounded Arcade2-scaled.jpg KITCHEN counter with twin steel columns connecting counter -> soffit bulkhead (zero floating parts!)
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const kw = prop.w || 4.0;
      batch.add(getSharedBoxGeo(kw, 1.02, 1.2, 1.5), s.l3999BoothBodyMat, {
        x: prop.x,
        y: 0.51,
        z: prop.z,
        ry: rot,
      });
      batch.add(SHARED_GEOS.box, s.l4WhitePillarMat, {
        x: prop.x,
        y: 1.05,
        z: prop.z,
        ry: rot,
        sx: kw + 0.12,
        sy: 0.08,
        sz: 1.32,
      });
      batch.add(getSharedBoxGeo(kw + 0.02, 0.12, 1.22, 1.0), s.tireMat, { x: prop.x, y: 0.06, z: prop.z, ry: rot });
      // Twin sturdy corner steel columns anchoring the sleek fascia canopy cleanly (replaces oversized floating white box!)
      for (const sxOff of [-kw * 0.44, kw * 0.44]) {
        batch.add(getSharedPipeGeometry(0.085, 2.75, 10), s.rimMat, {
          x: prop.x + sxOff * cosR - 0.48 * sinR,
          y: 2.42,
          z: prop.z - sxOff * sinR - 0.48 * cosR,
        });
        batch.add(getSharedPipeGeometry(0.055, Math.max(0.4, h - 4.4), 8), s.rimMat, {
          x: prop.x + sxOff * cosR - 0.48 * sinR,
          y: 4.4 + Math.max(0.4, h - 4.4) * 0.5,
          z: prop.z - sxOff * sinR - 0.48 * cosR,
        });
      }
      // Recessed rear menu partition linking columns & counter visually
      batch.add(getSharedBoxGeo(kw - 0.2, 2.2, 0.16, 1.5), s.l3999BoothBodyMat, {
        x: prop.x - 0.52 * sinR,
        y: 2.15,
        z: prop.z - 0.52 * cosR,
        ry: rot,
      });
      batch.add(getSharedBoxGeo(kw + 0.4, 1.15, 1.5, 2.0), s.l3999SoffitWallMat, {
        x: prop.x,
        y: 3.92,
        z: prop.z,
        ry: rot,
        receiveShadow: true,
      });
      batch.add(SHARED_GEOS.box, s.l3999MagentaCoveMat, {
        x: prop.x + 0.76 * sinR,
        y: 3.38,
        z: prop.z + 0.76 * cosR,
        ry: rot,
        sx: kw + 0.42,
        sy: 0.06,
        sz: 0.08,
      });
      batch.add(SHARED_GEOS.plane, s.l3999GlowWarm, {
        x: prop.x,
        y: 3.33,
        z: prop.z,
        rx: Math.PI / 2,
        ry: rot,
        sx: kw,
        sy: 1.1,
      });
      // Fascia-mounted KITCHEN sign offset cleanly proud of bulkhead face (zero near-coplanar Z-fighting)
      batch.add(SHARED_GEOS.box, s.l3999KitchenSignMat, {
        x: prop.x + 0.8 * sinR,
        y: 3.95,
        z: prop.z + 0.8 * cosR,
        ry: rot,
        sx: Math.min(3.6, kw * 0.72),
        sy: 0.72,
        sz: 0.1,
      });
      // Back-wall warm backlit menu board mounted between the structural posts
      batch.add(SHARED_GEOS.box, s.l3999NeonCoreWarm, {
        x: prop.x - 0.41 * sinR,
        y: 2.38,
        z: prop.z - 0.41 * cosR,
        ry: rot,
        sx: kw * 0.72,
        sy: 0.56,
        sz: 0.06,
      });
    } else if (prop.kind === "L3999_PINK_PAPER") {
      // Iconic Level 399 crumpled pastel-pink task list sheet (real vertex creases + curled corners + fine task lines!)
      const ppC = document.createElement("canvas");
      ppC.width = 256; ppC.height = 320;
      const ppCtx = ppC.getContext("2d");
      ppCtx.fillStyle = "#df8db5";
      ppCtx.fillRect(0, 0, 256, 320);
      // Distinct folded paper crease shadows
      const fg = ppCtx.createLinearGradient(0, 0, 256, 320);
      fg.addColorStop(0.0, "rgba(255,245,250,0.22)");
      fg.addColorStop(0.38, "rgba(130,65,95,0.18)");
      fg.addColorStop(0.46, "rgba(255,245,250,0.20)");
      fg.addColorStop(1.0, "rgba(110,55,80,0.22)");
      ppCtx.fillStyle = fg;
      ppCtx.fillRect(0, 0, 256, 320);
      ppCtx.fillStyle = "#3f2632";
      ppCtx.font = "600 18px sans-serif";
      ppCtx.fillText("TO-DO LIST:", 24, 42);
      ppCtx.strokeStyle = "rgba(62, 38, 48, 0.65)";
      ppCtx.lineWidth = 2;
      for (let i = 0; i < 8; i++) {
        const y = 74 + i * 28;
        ppCtx.strokeRect(24, y - 10, 12, 12);
        ppCtx.beginPath();
        ppCtx.moveTo(46, y - 4);
        ppCtx.lineTo(155 + (i % 3) * 28, y - 4);
        ppCtx.stroke();
      }
      const ppGeo = new THREE.PlaneGeometry(0.22, 0.29, 8, 10);
      ppGeo.rotateX(-Math.PI / 2);
      const pPos = ppGeo.attributes.position;
      for (let vi = 0; vi < pPos.count; vi++) {
        const x = pPos.getX(vi);
        const z = pPos.getZ(vi);
        const fold = Math.abs(Math.sin(x * 26 + z * 18)) * 0.012 + Math.cos(z * 32 - x * 14) * 0.008;
        const curl = (Math.abs(x) * 8.5) * (Math.abs(z) * 6.5) * 0.018;
        pPos.setY(vi, Math.max(0, fold + curl));
      }
      ppGeo.computeVertexNormals();
      const ppMesh = new THREE.Mesh(
        ppGeo,
        new THREE.MeshStandardMaterial({ map: new THREE.CanvasTexture(ppC), roughness: 0.90, metalness: 0.0, side: THREE.DoubleSide })
      );
      ppMesh.position.set(prop.x, (prop.y || 0.382) + 0.002, prop.z);
      ppMesh.rotation.y = 0.28;
      group.add(ppMesh);
    } else if (prop.kind === "L3999_FOOD_TABLE") {
      // Wooden food court cafe table with 2 opposite chairs (Fandom lore + File:Level 3999.png)
      const rot = prop.rotY || 0;
      batch.add(getSharedPipeGeometry(0.28, 0.04, 14), s.fanBodyMat, { x: prop.x, y: 0.02, z: prop.z });
      batch.add(getSharedPipeGeometry(0.05, 0.7, 10), s.fanBodyMat, { x: prop.x, y: 0.37, z: prop.z });
      batch.add(getSharedBoxGeo(1.06, 0.06, 0.96, 1.2), s.l3999BenchWoodMat, { x: prop.x, y: 0.74, z: prop.z, ry: rot, castShadow: true });
      for (const czOff of [-0.62, 0.62]) {
        const sgn = czOff < 0 ? -1 : 1;
        const cosR = Math.cos(rot);
        const sinR = Math.sin(rot);
        const chx = prop.x + czOff * sinR;
        const chz = prop.z + czOff * cosR;
        batch.add(getSharedPipeGeometry(0.03, 0.42, 8), s.fanBodyMat, { x: chx, y: 0.21, z: chz });
        batch.add(SHARED_GEOS.box, s.l3999BenchWoodMat, { x: chx, y: 0.44, z: chz, ry: rot, sx: 0.44, sy: 0.04, sz: 0.42 });
        batch.add(SHARED_GEOS.box, s.l3999BenchWoodMat, {
          x: chx + sgn * 0.19 * sinR,
          y: 0.68,
          z: chz + sgn * 0.19 * cosR,
          ry: rot,
          sx: 0.44,
          sy: 0.44,
          sz: 0.04,
        });
      }
    } else if (prop.kind === "L3999_RECYCLE_BIN") {
      // Unbranded blue cinema recycling bin matching File:Level 3999.png foreground silhouette
      const rot = prop.rotY || 0;
      batch.add(getSharedBoxGeo(0.62, 0.96, 0.56, 1.0), s.l3999AttendantUniformMat, { x: prop.x, y: 0.48, z: prop.z, ry: rot, castShadow: true });
      batch.add(SHARED_GEOS.box, s.neonColors[0], { x: prop.x, y: 0.98, z: prop.z, ry: rot, sx: 0.64, sy: 0.06, sz: 0.58 });
    } else if (prop.kind === "L3999_RUSTED_CAB") {
      // Lone un-regenerating rusted arcade cabinet hinting at Level 399.1 exit rumor (detailed bezel, coin door, buttons!)
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      batch.add(getSharedBoxGeo(0.76, 1.88, 0.72, 1.5), s.rustMat, { x: prop.x, y: 0.94, z: prop.z, ry: rot, castShadow: true });
      batch.add(SHARED_GEOS.box, s.fanBodyMat, {
        x: prop.x + 0.37 * sinR,
        y: 1.32,
        z: prop.z + 0.37 * cosR,
        ry: rot,
        sx: 0.6,
        sy: 0.52,
        sz: 0.05,
      });
      batch.add(SHARED_GEOS.box, s.tireMat, {
        x: prop.x + 0.39 * sinR,
        y: 1.32,
        z: prop.z + 0.39 * cosR,
        ry: rot,
        sx: 0.5,
        sy: 0.4,
        sz: 0.04,
      });
      batch.add(SHARED_GEOS.box, s.valveRedMat, {
        x: prop.x + 0.37 * sinR,
        y: 1.76,
        z: prop.z + 0.37 * cosR,
        ry: rot,
        sx: 0.64,
        sy: 0.16,
        sz: 0.06,
      });
      batch.add(SHARED_GEOS.box, s.fanBodyMat, {
        x: prop.x + 0.37 * sinR,
        y: 0.48,
        z: prop.z + 0.37 * cosR,
        ry: rot,
        sx: 0.34,
        sy: 0.42,
        sz: 0.04,
      });
      batch.add(getSharedBoxGeo(0.74, 0.14, 0.28, 1.0), s.rustMat, {
        x: prop.x + 0.42 * sinR,
        y: 0.94,
        z: prop.z + 0.42 * cosR,
        ry: rot,
      });
    } else if (prop.kind === "L3999_MALL_SKIRT") {
      // Detailed 49F architectural curtain-wall tower skirt anchoring all 4 sides cleanly down to 49F parking elevation
      batch.add(getSharedBoxGeo(prop.w || 24.0, 62.0, 0.42, 12.0), s.l3999MallFacadeMat, {
        x: prop.x,
        y: -31.1,
        z: prop.z,
        ry: prop.rotY || 0,
      });
    } else if (prop.kind === "L3999_JUMBO_CAB") {
      // Tall centerpiece cabinet matching File:Arcade2-scaled.jpg Space Invaders jumbo unit
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      batch.add(getSharedBoxGeo(1.75, 3.05, 0.72, 1.5), s.arcadeCabinetMat, { x: prop.x, y: 1.525, z: prop.z, ry: rot, castShadow: true });
      batch.add(SHARED_GEOS.box, s.arcadeScreenMats[0], {
        x: prop.x + 0.37 * sinR,
        y: 1.85,
        z: prop.z + 0.37 * cosR,
        ry: rot,
        sx: 1.5,
        sy: 2.05,
        sz: 0.05,
      });
      batch.add(SHARED_GEOS.box, s.neonColors[0], {
        x: prop.x + 0.38 * sinR,
        y: 2.98,
        z: prop.z + 0.38 * cosR,
        ry: rot,
        sx: 1.62,
        sy: 0.16,
        sz: 0.07,
      });
    } else if (prop.kind === "L3999_RED_EXIT_SIGN") {
      const rot = prop.rotY || 0;
      batch.add(SHARED_GEOS.box, s.fanBodyMat, { x: prop.x, y: 3.45, z: prop.z, ry: rot, sx: 0.98, sy: 0.38, sz: 0.09 });
      batch.add(SHARED_GEOS.box, s.l3999ExitSignMat, { x: prop.x, y: 3.45, z: prop.z, ry: rot, sx: 0.88, sy: 0.3, sz: 0.12 });
      batch.add(SHARED_GEOS.box, s.l3999GlowRed, { x: prop.x, y: 3.45, z: prop.z + 0.08, ry: rot, sx: 1.25, sy: 0.56, sz: 0.03 });
    } else if (prop.kind === "L3999_MEZZANINE") {
      // Upper-floor mezzanine balcony slab + glass balustrade + neon edge strip giving real 49F atrium scale
      const mw = prop.w || 22.0;
      const md = prop.d || 2.2;
      const my = prop.y || 4.4;
      batch.add(getSharedBoxGeo(mw, 0.24, md, 2.0), s.l3999SoffitWallMat, { x: prop.x, y: my, z: prop.z });
      batch.add(SHARED_GEOS.box, s.l3999MagentaCoveMat, { x: prop.x, y: my - 0.13, z: prop.z - md * 0.5 + 0.04, sx: mw, sy: 0.06, sz: 0.08 });
      batch.add(SHARED_GEOS.box, s.l3999GlassDoorMat, { x: prop.x, y: my + 0.62, z: prop.z - md * 0.5 + 0.06, sx: mw, sy: 1.0, sz: 0.05 });
      batch.add(SHARED_GEOS.box, s.rimMat, { x: prop.x, y: my + 1.14, z: prop.z - md * 0.5 + 0.06, sx: mw, sy: 0.06, sz: 0.08 });
    } else if (prop.kind === "L3999_MEGACOLONY_BANNER") {
      // Properly proportioned pillar directory sign strictly INSIDE column width (0.72 x 0.90m) elevated CLEAR of y=3.15 horizontal joint band!
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const py0 = 4.02;
      batch.add(getSharedBoxGeo(0.76, 0.94, 0.04, 1.0), s.l3999MullionMat, { x: prop.x - sinR * 0.03, y: py0, z: prop.z - cosR * 0.03, ry: rot, castShadow: true });
      batch.add(SHARED_GEOS.box, s.l3999MegacolonyMat, { x: prop.x + sinR * 0.005, y: py0, z: prop.z + cosR * 0.005, ry: rot, sx: 0.70, sy: 0.88, sz: 0.025 });
      for (const bx of [-0.30, 0.30]) {
        for (const by of [-0.38, 0.38]) {
          batch.add(getSharedPipeGeometry(0.015, 0.075, 10), s.rimMat, {
            x: prop.x + bx * cosR + sinR * 0.004,
            y: py0 + by,
            z: prop.z - bx * sinR + cosR * 0.004,
            rx: Math.PI / 2,
            ry: rot,
          });
        }
      }
    } else if (prop.kind === "L3999_HOTEL_KIOSK") {
      // Grab-and-go self-kiosk café (touchscreen panel + recessed drop-down counter chute)
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      batch.add(getSharedBoxGeo(1.8, 2.25, 1.1, 1.2), s.l4WhitePillarMat, { x: prop.x, y: 1.125, z: prop.z, ry: rot });
      batch.add(SHARED_GEOS.box, s.l3999MagentaCoveMat, { x: prop.x + 0.56 * sinR, y: 2.02, z: prop.z + 0.56 * cosR, ry: rot, sx: 1.5, sy: 0.14, sz: 0.06 });
      batch.add(SHARED_GEOS.box, s.arcadeScreenMats[2], { x: prop.x - 0.35 * cosR + 0.57 * sinR, y: 1.38, z: prop.z + 0.35 * sinR + 0.57 * cosR, ry: rot, sx: 0.42, sy: 0.56, sz: 0.04 });
      batch.add(SHARED_GEOS.box, s.tireMat, { x: prop.x + 0.32 * cosR + 0.56 * sinR, y: 1.1, z: prop.z - 0.32 * sinR + 0.56 * cosR, ry: rot, sx: 0.6, sy: 0.52, sz: 0.1 });
    } else if (prop.kind === "L3999_CHESS_TABLE") {
      batch.add(getSharedPipeGeometry(0.24, 0.04, 14), s.fanBodyMat, { x: prop.x, y: 0.02, z: prop.z });
      batch.add(getSharedPipeGeometry(0.045, 0.7, 10), s.fanBodyMat, { x: prop.x, y: 0.37, z: prop.z });
      batch.add(getSharedBoxGeo(0.76, 0.05, 0.76, 1.0), s.l3999BenchWoodMat, { x: prop.x, y: 0.73, z: prop.z });
      batch.add(SHARED_GEOS.box, s.l3999ChessBoardMat, { x: prop.x, y: 0.762, z: prop.z, sx: 0.56, sy: 0.015, sz: 0.56 });
      // White King piece (Level 397 rumor!)
      batch.add(getSharedPipeGeometry(0.022, 0.11, 8), s.l4WhitePillarMat, { x: prop.x - 0.08, y: 0.825, z: prop.z + 0.06 });
      batch.add(getSharedPipeGeometry(0.028, 0.03, 8), s.tireMat, { x: prop.x + 0.1, y: 0.79, z: prop.z - 0.08 });
    } else if (prop.kind === "L3999_ROOM_MINIMAL") {
      // Canonical minimalist Rosatin guest room accents (white stand, blank dark TV, subtle geometric wall frame)
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      batch.add(getSharedBoxGeo(1.0, 0.48, 0.42, 1.0), s.l4WhitePillarMat, { x: prop.x, y: 0.24, z: prop.z, ry: rot });
      // Pedestal neck + framed dark-glass screen grounding TV cleanly on wood-trimmed stand top (y=0.48) + framed pastel art!
      batch.add(getSharedBoxGeo(0.96, 0.06, 0.38, 1.0), s.l3999BenchWoodMat, { x: prop.x, y: 0.49, z: prop.z, ry: rot });
      batch.add(getSharedBoxGeo(0.32, 0.04, 0.22, 1.0), s.fanBodyMat, { x: prop.x, y: 0.54, z: prop.z, ry: rot });
      batch.add(getSharedBoxGeo(0.12, 0.1, 0.08, 1.0), s.fanBodyMat, { x: prop.x, y: 0.61, z: prop.z, ry: rot });
      batch.add(SHARED_GEOS.box, s.fanBodyMat, { x: prop.x, y: 0.88, z: prop.z, ry: rot, sx: 0.84, sy: 0.52, sz: 0.05 });
      batch.add(SHARED_GEOS.box, s.windshieldMat, { x: prop.x, y: 0.88, z: prop.z, ry: rot, sx: 0.76, sy: 0.44, sz: 0.062 });
      batch.add(SHARED_GEOS.box, s.l3999RosatinRoomLightMat, { x: prop.x - 0.18 * sinR, y: 1.65, z: prop.z - 0.18 * cosR, ry: rot, sx: 0.72, sy: 0.56, sz: 0.04 });
      batch.add(SHARED_GEOS.box, s.l3999PastelArtMat, { x: prop.x - 0.15 * sinR, y: 1.65, z: prop.z - 0.15 * cosR, ry: rot, sx: 0.6, sy: 0.44, sz: 0.045 });
    } else if (prop.kind === "L3999_FLOOR_TRIM") {
      // Brushed stainless steel expansion/transition strip separating adjacent floor materials cleanly
      batch.add(SHARED_GEOS.box, s.rimMat, {
        x: prop.x,
        y: 0.017,
        z: prop.z,
        sx: 0.14,
        sy: 0.012,
        sz: prop.d || 24.0,
      });
    } else if (prop.kind === "L3999_FOODCOURT_TILE") {
      batch.add(getSharedWorldPlaneGeo(prop.w || 24.0, prop.d || 24.0, 2.8), s.l3999FoodcourtTileMat, {
        x: prop.x,
        y: 0.015,
        z: prop.z,
        rx: -Math.PI / 2,
        receiveShadow: true,
      });
    } else if (prop.kind === "L3999_FOODCOURT_CEILING") {
      // Closed architectural cove bulkhead matching north soffit height (h - 0.86) with ZERO floating ends or purple ceiling wash!
      const cw = prop.w || 18.0;
      const cd = prop.d || 12.6;
      const fcNorthZ = prop.z - cd * 0.5;
      const fcConnectOff = Math.max(0, fcNorthZ - 6.0);
      const fcDepth = cd + fcConnectOff;
      const fcMidZ = prop.z - fcConnectOff * 0.5;
      for (const [ox, oz, sw, sd, nm] of [
        [0, fcNorthZ - fcConnectOff - prop.z, cw, 0.24, s.l3999MagentaCoveMat],
        [0, cd * 0.5, cw, 0.24, s.l3999MagentaCoveMat],
        [-cw * 0.5, fcMidZ - prop.z, 0.24, fcDepth, s.l3999NeonCoreCyan],
        [cw * 0.5, fcMidZ - prop.z, 0.24, fcDepth, s.l3999NeonCoreCyan],
      ]) {
        batch.add(SHARED_GEOS.box, s.l3999SoffitWallMat, { x: prop.x + ox, y: h - 0.43, z: prop.z + oz, sx: sw + 0.6, sy: 0.86, sz: sd + 0.6 });
        batch.add(SHARED_GEOS.box, s.l3999MullionMat, { x: prop.x + ox, y: h - 0.86, z: prop.z + oz, sx: sw + 0.62, sy: 0.04, sz: sd + 0.62 });
        batch.add(SHARED_GEOS.box, nm, { x: prop.x + ox, y: h - 0.89, z: prop.z + oz, sx: sw, sy: 0.045, sz: sd });
      }
      // Subtle floor perimeter aluminum transition strips beneath food court zone edges
      for (const zEdge of [prop.z - cd * 0.5, prop.z + cd * 0.5]) {
        batch.add(SHARED_GEOS.box, s.rimMat, { x: prop.x, y: 0.014, z: zEdge, sx: cw, sy: 0.012, sz: 0.065 });
      }
    } else if (prop.kind === "L3999_FOOD_STALLS") {
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const sw = prop.w || 13.0;
      batch.add(getSharedBoxGeo(sw, 1.05, 1.8, 1.8), s.l3999BoothBodyMat, { x: prop.x, y: 0.525, z: prop.z, ry: rot, castShadow: true });
      batch.add(SHARED_GEOS.box, s.l4WhitePillarMat, { x: prop.x, y: 1.09, z: prop.z, ry: rot, sx: sw + 0.1, sy: 0.08, sz: 1.92 });
      // Ceiling-anchored soffit bulkhead (zero floating gap below 6.2m ceiling!)
      const soffitH = Math.max(1.4, h - 2.85);
      batch.add(getSharedBoxGeo(sw + 0.2, soffitH, 2.0, 2.0), s.l3999SoffitWallMat, { x: prop.x, y: 2.85 + soffitH * 0.5, z: prop.z, ry: rot });
      for (const sxOff of [-sw * 0.44, 0, sw * 0.44]) {
        batch.add(getSharedPipeGeometry(0.06, 1.8, 8), s.rimMat, {
          x: prop.x + sxOff * cosR - 0.6 * sinR,
          y: 1.98,
          z: prop.z - sxOff * sinR - 0.6 * cosR,
        });
      }
      batch.add(SHARED_GEOS.box, s.l3999CandySignMat, {
        x: prop.x - 3.2 * cosR + 1.12 * sinR,
        y: 3.65,
        z: prop.z + 3.2 * sinR + 1.12 * cosR,
        ry: rot,
        sx: 3.0,
        sy: 0.85,
        sz: 0.14,
      });
      batch.add(SHARED_GEOS.box, s.l3999NachosSignMat, {
        x: prop.x + 3.2 * cosR + 1.12 * sinR,
        y: 3.65,
        z: prop.z - 3.2 * sinR + 1.12 * cosR,
        ry: rot,
        sx: 3.0,
        sy: 0.85,
        sz: 0.14,
      });
      batch.add(SHARED_GEOS.box, s.l3999NeonCoreWarm, {
        x: prop.x - 0.42 * sinR,
        y: 2.22,
        z: prop.z - 0.42 * cosR,
        ry: rot,
        sx: sw * 0.78,
        sy: 0.58,
        sz: 0.06,
      });
      // Subtle menu board bars & serving bay divider mullions so food stalls look like a real concession stand
      for (const mxOff of [-sw * 0.25, 0, sw * 0.25]) {
        batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, {
          x: prop.x + mxOff * cosR - 0.42 * sinR,
          y: 2.22,
          z: prop.z - mxOff * sinR - 0.42 * cosR,
          ry: rot,
          sx: 0.12,
          sy: 0.64,
          sz: 0.1,
        });
      }
      batch.add(SHARED_GEOS.box, s.l3999MagentaCoveMat, {
        x: prop.x + 1.02 * sinR,
        y: 2.86,
        z: prop.z + 1.02 * cosR,
        ry: rot,
        sx: sw + 0.14,
        sy: 0.08,
        sz: 0.08,
      });
    } else if (prop.kind === "L3999_THEATRE_SIGN") {
      const rot = prop.rotY || 0;
      batch.add(SHARED_GEOS.box, s.arcadeCabinetMat, { x: prop.x, y: 3.7, z: prop.z, ry: rot, sx: 6.4, sy: 1.0, sz: 0.24 });
      batch.add(SHARED_GEOS.box, s.l3999TheatreSignMat, { x: prop.x, y: 3.7, z: prop.z, ry: rot, sx: 5.8, sy: 0.78, sz: 0.28 });
      batch.add(SHARED_GEOS.box, s.neonColors[0], { x: prop.x, y: 4.24, z: prop.z, ry: rot, sx: 6.5, sy: 0.06, sz: 0.28 });
      batch.add(SHARED_GEOS.box, s.l3999NeonCoreRed, { x: prop.x, y: 3.16, z: prop.z, ry: rot, sx: 6.5, sy: 0.06, sz: 0.28 });
    } else if (prop.kind === "L3999_POSTER_WALL") {
      // Mount 2 movie posters on west pier (x<8.8) & 2 on east pier (x>15.2) — ZERO floating inside open doorway!
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      [-7.2, -5.0, 5.0, 7.2].forEach((off, i) => {
        const px = prop.x + off * cosR;
        const pz = prop.z - off * sinR;
        batch.add(SHARED_GEOS.box, s.fanBodyMat, { x: px, y: 1.85, z: pz, ry: rot, sx: 1.32, sy: 1.86, sz: 0.14 });
        batch.add(SHARED_GEOS.box, s.l3999MoviePosterMats[i % s.l3999MoviePosterMats.length], { x: px, y: 1.85, z: pz, ry: rot, sx: 1.12, sy: 1.62, sz: 0.17 });
      });
    } else if (prop.kind === "L3999_WOOD_BENCH") {
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      batch.add(getSharedBoxGeo(2.2, 0.09, 0.56, 1.4), s.l3999BenchWoodMat, { x: prop.x, y: 0.45, z: prop.z, ry: rot, castShadow: true });
      for (const lx of [-0.78, 0.78]) {
        batch.add(SHARED_GEOS.box, s.fanBodyMat, {
          x: prop.x + lx * cosR,
          y: 0.21,
          z: prop.z - lx * sinR,
          ry: rot,
          sx: 0.08,
          sy: 0.42,
          sz: 0.48,
        });
      }
    } else if (prop.kind === "L3999_VENDING_AW") {
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      batch.add(getSharedBoxGeo(1.06, 2.04, 0.84, 1.5), s.l3999AttendantUniformMat, { x: prop.x, y: 1.02, z: prop.z, ry: rot, castShadow: true });
      batch.add(SHARED_GEOS.box, s.l3999VendingMat, {
        x: prop.x + 0.43 * sinR,
        y: 1.12,
        z: prop.z + 0.43 * cosR,
        ry: rot,
        sx: 0.94,
        sy: 1.48,
        sz: 0.05,
      });
      batch.add(SHARED_GEOS.box, s.neonColors[0], {
        x: prop.x + 0.43 * sinR,
        y: 0.24,
        z: prop.z + 0.43 * cosR,
        ry: rot,
        sx: 0.86,
        sy: 0.12,
        sz: 0.06,
      });
    } else if (prop.kind === "L3999_MOVING_WALKWAY") {
      // Sculpted commercial travellator: seamless beveled stainless stadium end-newel fairings, transparent silicone glass joints, hairline LED skirt accent & comb deck!
      const ww = prop.w || 2.2;
      const wd = prop.d || 10.0;
      const isAlongX = Math.abs(prop.dirX || 0) > Math.abs(prop.dirZ || 0);
      const length = isAlongX ? ww : wd;
      const width = isAlongX ? wd : ww;
      const wkGrp = new THREE.Group();
      wkGrp.position.set(prop.x, 0, prop.z);
      if (isAlongX) wkGrp.rotation.y = prop.dirX > 0 ? -Math.PI / 2 : Math.PI / 2;
      else if (prop.dirZ > 0) wkGrp.rotation.y = Math.PI;
      const ao = new THREE.Mesh(SHARED_GEOS.plane, s.l3999ContactAoMat);
      ao.rotation.x = -Math.PI / 2;
      ao.position.set(0, 0.017, 0);
      ao.scale.set(width + 0.65, length + 2.4, 1);
      const belt = new THREE.Mesh(SHARED_GEOS.box, s.l3999WalkwayBeltMat);
      belt.scale.set(width - 0.24, 0.036, length);
      belt.position.set(0, 0.032, 0);
      belt.receiveShadow = false;
      wkGrp.add(ao, belt);
      const steelCladMat = new THREE.MeshStandardMaterial({ color: 0xcad0d8, roughness: 0.24, metalness: 0.86, envMapIntensity: 1.9 });
      const darkSteelNewelMat = new THREE.MeshStandardMaterial({ color: 0xbac2cc, roughness: 0.26, metalness: 0.86, envMapIntensity: 2.0 });
      const ledStripMat = new THREE.MeshBasicMaterial({ color: 0xaef0ff });
      const ledFloorBounceMat = new THREE.MeshBasicMaterial({ color: 0x3ed2f6, transparent: true, opacity: 0.06, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
      const combC = document.createElement("canvas");
      combC.width = 256; combC.height = 128;
      const cCtx = combC.getContext("2d");
      cCtx.fillStyle = "#c0c7d1"; cCtx.fillRect(0, 0, 256, 128);
      for (let x = 0; x < 256; x += 6) {
        cCtx.fillStyle = x % 12 === 0 ? "#dde3ec" : "#5a6270";
        cCtx.fillRect(x, 0, 3, 128);
      }
      cCtx.fillStyle = "#262c36"; cCtx.fillRect(0, 56, 256, 6);
      cCtx.fillStyle = "#ecc63c"; cCtx.fillRect(0, 108, 256, 16);
      cCtx.fillStyle = "#2a303a";
      for (const sxB of [24, 96, 160, 232]) { cCtx.beginPath(); cCtx.arc(sxB, 30, 4, 0, Math.PI * 2); cCtx.fill(); }
      const combTex = new THREE.CanvasTexture(combC);
      combTex.colorSpace = THREE.SRGBColorSpace;
      const combMat = new THREE.MeshStandardMaterial({ map: combTex, color: 0xffffff, emissive: 0x909aa8, emissiveIntensity: 0.56, roughness: 0.42, metalness: 0.24, envMapIntensity: 1.0 });
      const rubberRailMat = new THREE.MeshStandardMaterial({ color: 0x262a34, roughness: 0.28, metalness: 0.16, envMapIntensity: 1.55 });
      const clearBalustradeMat = new THREE.MeshPhysicalMaterial({
        color: 0xdbe6ec, roughness: 0.04, metalness: 0.18, reflectivity: 1.0, clearcoat: 1.0, clearcoatRoughness: 0.04,
        transparent: true, opacity: 0.24, envMapIntensity: 2.8, depthWrite: false, side: THREE.DoubleSide,
      });
      const seamSiliconeMat = new THREE.MeshBasicMaterial({ color: 0xc8d8e2, transparent: true, opacity: 0.20, depthWrite: false });
      const eStopMat = new THREE.MeshBasicMaterial({ color: 0xd94343 });
      const goLedMat = new THREE.MeshBasicMaterial({ color: 0x52d68a });
      // Sculpted rounded stadium end-newel ExtrudeGeometry (arc r=0.46 @ y=0.48 -> exact concentric tangent match with y=0.975 rubber handrail!)
      const nShape = new THREE.Shape();
      nShape.moveTo(-0.42, 0.0);
      nShape.lineTo(0.28, 0.0);
      nShape.absarc(0.28, 0.48, 0.46, -Math.PI / 2, Math.PI / 2, false);
      nShape.lineTo(-0.42, 0.94);
      nShape.closePath();
      const newelGeo = new THREE.ExtrudeGeometry(nShape, { depth: 0.14, bevelEnabled: true, bevelThickness: 0.014, bevelSize: 0.014, bevelSegments: 4 });
      newelGeo.translate(0, 0, -0.07);
      for (const side of [-1, 1]) {
        const sx = side * (width * 0.5);
        const skirt = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.18, length + 1.8), darkSteelNewelMat);
        skirt.position.set(sx + side * 0.04, 0.09, 0);
        const baseTrim = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.022, length + 1.86), s.rimMat);
        baseTrim.position.set(sx + side * 0.04, 0.011, 0);
        const outerLed = new THREE.Mesh(new THREE.BoxGeometry(0.010, 0.014, length + 1.1), ledStripMat);
        outerLed.position.set(sx + side * 0.162, 0.172, 0);
        const brushGuard = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.028, length), rubberRailMat);
        brushGuard.position.set(sx - side * 0.08, 0.10, 0);
        const ledSafety = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.014, length), ledStripMat);
        ledSafety.position.set(sx - side * 0.085, 0.155, 0);
        const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.068, length + 0.40), darkSteelNewelMat);
        shoe.position.set(sx, 0.205, 0);
        const glass = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.72, length), clearBalustradeMat);
        glass.position.set(sx, 0.59, 0);
        const guideRail = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.022, length + 1.36), steelCladMat);
        guideRail.position.set(sx, 0.946, 0);
        const handrail = new THREE.Mesh(new THREE.BoxGeometry(0.092, 0.076, length + 1.36), rubberRailMat);
        handrail.position.set(sx, 0.975, 0);
        // Tight contact shadow skirt directly beneath stainless steel outer fascia + subtle cyan LED floor bounce!
        const skirtAo = new THREE.Mesh(SHARED_GEOS.plane, new THREE.MeshBasicMaterial({ color: 0x12141a, transparent: true, opacity: 0.34, depthWrite: false }));
        skirtAo.rotation.x = -Math.PI / 2;
        skirtAo.position.set(sx + side * 0.06, 0.016, 0);
        skirtAo.scale.set(0.32, length + 2.05, 1);
        const ledBounce = new THREE.Mesh(SHARED_GEOS.plane, ledFloorBounceMat);
        ledBounce.rotation.x = -Math.PI / 2;
        ledBounce.position.set(sx + side * 0.24, 0.017, 0);
        ledBounce.scale.set(0.32, length + 1.25, 1);
        wkGrp.add(skirt, baseTrim, outerLed, brushGuard, ledSafety, shoe, glass, guideRail, handrail, skirtAo, ledBounce);
        // Ultra-thin frosted silicone module joints + exterior brushed stainless panel seams on fascia!
        const panelCount = Math.max(2, Math.floor(length / 2.0));
        for (let pi = 1; pi < panelCount; pi++) {
          const pz = -length * 0.5 + (length * pi) / panelCount;
          const seam = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.72, 0.005), seamSiliconeMat);
          seam.position.set(sx, 0.59, pz);
          const fSeam = new THREE.Mesh(new THREE.BoxGeometry(0.252, 0.175, 0.012), s.l3999BaffleDarkMat);
          fSeam.position.set(sx + side * 0.04, 0.092, pz);
          wkGrp.add(seam, fSeam);
        }
        // Solid cool-slate stainless end-newel fairings with concentric tangent-matched 180-deg rubber handrail return!
        for (const end of [-1, 1]) {
          const nGrp = new THREE.Group();
          nGrp.position.set(sx, 0.0, end * (length * 0.5 + 0.40));
          nGrp.rotation.y = end > 0 ? -Math.PI / 2 : Math.PI / 2;
          const nBody = new THREE.Mesh(newelGeo, darkSteelNewelMat);
          // Wider rounded matte-satin rubber 180-deg return wrapping boldly past steel newel bevel (clearly visible from EVERY angle!)
          const nRubber = new THREE.Mesh(new THREE.TorusGeometry(0.495, 0.052, 16, 40, Math.PI), rubberRailMat);
          nRubber.rotation.z = -Math.PI / 2;
          nRubber.scale.set(1.0, 1.0, 0.92);
          nRubber.position.set(0.28, 0.48, 0);
          const inlet = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, 0.22), s.rimMat);
          inlet.position.set(0.28, 0.06, 0);
          const inletBoot = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.10, 0.16), rubberRailMat);
          inletBoot.position.set(0.28, 0.055, 0);
          nGrp.add(inletBoot);
          const eStopBezel = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.034, 0.016, 16), s.rimMat);
          eStopBezel.rotation.z = Math.PI / 2;
          eStopBezel.position.set(0.744, 0.48, 0);
          const eStop = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.030, 14), eStopMat);
          eStop.rotation.z = Math.PI / 2;
          eStop.position.set(0.754, 0.48, 0);
          const goBezel = new THREE.Mesh(new THREE.CylinderGeometry(0.030, 0.030, 0.012, 16), s.rimMat);
          goBezel.rotation.z = Math.PI / 2;
          goBezel.position.set(0.746, 0.34, 0);
          const goLed = new THREE.Mesh(new THREE.CircleGeometry(0.021, 14), goLedMat);
          goLed.rotation.y = Math.PI / 2;
          goLed.position.set(0.754, 0.34, 0);
          nGrp.add(nBody, nRubber, inlet, eStopBezel, eStop, goBezel, goLed);
          wkGrp.add(nGrp);
        }
      }
      // Extended 1.15m bright hairline machined stainless comb landing deck plates + tapered threshold ramps at BOTH ends!
      for (const end of [-1, 1]) {
        const plate = new THREE.Mesh(new THREE.BoxGeometry(width + 0.18, 0.040, 1.14), combMat);
        plate.position.set(0, 0.038, end * (length * 0.5 + 0.57));
        plate.receiveShadow = false;
        if (end < 0) plate.rotation.y = Math.PI;
        const ramp = new THREE.Mesh(new THREE.BoxGeometry(width + 0.24, 0.022, 0.22), steelCladMat);
        ramp.position.set(0, 0.024, end * (length * 0.5 + 1.22));
        ramp.rotation.x = end > 0 ? 0.14 : -0.14;
        wkGrp.add(plate, ramp);
      }
      // Soft far-landing fill light eliminating mezzanine shadow trough across end comb plate & belt
      const wkLandLight = new THREE.PointLight(0xfff2e0, 2.2, 6.2, 2);
      wkLandLight.position.set(0, 1.85, -length * 0.5 + 0.4);
      wkGrp.add(wkLandLight);
      group.add(wkGrp);
    } else if (prop.kind === "L3999_ARCADE_ATTENDANT") {
      // Canonical Level 399 Arcade Attendant (~1.524m / 5ft): Blender 4.0 Subsurf humanoid GLB + tight dual-shoe AO!
      const rot = prop.rotY || 0;
      const attGrp = new THREE.Group();
      attGrp.position.set(prop.x, 0, prop.z);
      attGrp.rotation.y = rot;
      // Tight subtle contact AO oval directly beneath each leather dress shoe (strictly ABOVE y=0.014 floor!)
      for (const sx of [-0.076, 0.076]) {
        const sAo = new THREE.Mesh(SHARED_GEOS.plane, s.l3999ContactAoMat);
        sAo.rotation.x = -Math.PI / 2;
        sAo.position.set(sx, 0.017, 0.04);
        sAo.scale.set(0.22, 0.34, 1);
        attGrp.add(sAo);
      }
      if (l3999GlbCache?.attendant) {
        const model = l3999GlbCache.attendant.clone(true);
        // Bake crisp procedural wool-serge twill & micro-perforated speaker grille maps (glTF drops Blender procedural Bump nodes!)
        const twillC = document.createElement("canvas");
        twillC.width = 64; twillC.height = 64;
        const twCtx = twillC.getContext("2d");
        twCtx.fillStyle = "#26355c"; twCtx.fillRect(0, 0, 64, 64);
        for (let ty = -64; ty < 128; ty += 4) {
          twCtx.strokeStyle = ty % 8 === 0 ? "rgba(255,255,255,0.09)" : "rgba(0,0,0,0.09)";
          twCtx.lineWidth = 1.5;
          twCtx.beginPath(); twCtx.moveTo(0, ty); twCtx.lineTo(64, ty + 64); twCtx.stroke();
        }
        const twillTex = new THREE.CanvasTexture(twillC);
        twillTex.colorSpace = THREE.SRGBColorSpace;
        twillTex.wrapS = THREE.RepeatWrapping; twillTex.wrapT = THREE.RepeatWrapping;
        twillTex.repeat.set(8, 8);
        const spkC = document.createElement("canvas");
        spkC.width = 64; spkC.height = 64;
        const spCtx = spkC.getContext("2d");
        // Precision anodized titanium concentric-ring acoustic grille (unmistakable speaker even at medium distance!)
        spCtx.fillStyle = "#8892a2"; spCtx.fillRect(0, 0, 64, 64);
        spCtx.strokeStyle = "#1c202a"; spCtx.lineWidth = 3.2;
        for (const rSp of [10, 18, 26]) {
          spCtx.beginPath(); spCtx.arc(32, 32, rSp, 0, Math.PI * 2); spCtx.stroke();
        }
        spCtx.fillStyle = "#1c202a";
        spCtx.beginPath(); spCtx.arc(32, 32, 4.2, 0, Math.PI * 2); spCtx.fill();
        const spkTex = new THREE.CanvasTexture(spkC);
        spkTex.colorSpace = THREE.SRGBColorSpace;
        const suitPhysMat = new THREE.MeshPhysicalMaterial({
          map: twillTex, color: 0xffffff, roughness: 0.84, metalness: 0.02,
          sheen: 0.52, sheenColor: new THREE.Color(0x4f6392), sheenRoughness: 0.62,
        });
        const shellPhysMat = new THREE.MeshPhysicalMaterial({
          color: 0xf7f6fa, roughness: 0.13, metalness: 0.04, clearcoat: 1.0, clearcoatRoughness: 0.08, envMapIntensity: 1.85,
        });
        const spkMeshPhysMat = new THREE.MeshStandardMaterial({
          map: spkTex, color: 0xffffff, roughness: 0.42, metalness: 0.48, envMapIntensity: 1.2,
        });
        model.traverse((obj) => {
          if (obj.isMesh) {
            obj.castShadow = true;
            obj.receiveShadow = true;
            const mn = obj.material?.name || "";
            if (mn === "AttendantUniform") obj.material = suitPhysMat;
            else if (mn === "AttendantShell") obj.material = shellPhysMat;
            else if (mn === "AttendantSpeakerMesh") obj.material = spkMeshPhysMat;
          }
        });
        attGrp.add(model);
        group.add(attGrp);
        continue;
      }
      const shoeMat = new THREE.MeshStandardMaterial({ color: 0x17181d, roughness: 0.20, metalness: 0.24, envMapIntensity: 1.5 });
      const tieMat = new THREE.MeshStandardMaterial({ color: 0x7d3247, roughness: 0.58, metalness: 0.04 });
      const satinPlasticMat = new THREE.MeshPhysicalMaterial({ color: 0xf4f2f7, roughness: 0.22, metalness: 0.06, clearcoat: 0.65, clearcoatRoughness: 0.2, envMapIntensity: 1.4 });
      const blazerMat = new THREE.MeshStandardMaterial({ color: 0x26355c, roughness: 0.68, metalness: 0.05 });
      // Grounded sculpted dress shoes (heel step + rounded vamp toe) & tapered tailored trousers
      for (const lx of [-0.088, 0.088]) {
        const heel = new THREE.Mesh(new THREE.BoxGeometry(0.082, 0.055, 0.095), shoeMat);
        heel.position.set(lx, 0.028, -0.02);
        const vamp = new THREE.Mesh(new THREE.SphereGeometry(0.044, 14, 10), shoeMat);
        vamp.scale.set(0.95, 0.65, 1.45);
        vamp.position.set(lx, 0.028, 0.085);
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.066, 0.046, 0.70, 16), blazerMat);
        leg.position.set(lx, 0.40, 0);
        leg.castShadow = true;
        attGrp.add(heel, vamp, leg);
      }
      // Continuous sculpted tailored blazer (smooth flared skirt hem -> slim waist -> chest -> sloped shoulders!)
      const torsoProfile = [
        new THREE.Vector2(0.0, 0.0),
        new THREE.Vector2(0.168, 0.0),
        new THREE.Vector2(0.162, 0.09),
        new THREE.Vector2(0.132, 0.22),
        new THREE.Vector2(0.172, 0.42),
        new THREE.Vector2(0.195, 0.49),
        new THREE.Vector2(0.155, 0.545),
        new THREE.Vector2(0.062, 0.565),
        new THREE.Vector2(0.0, 0.565),
      ];
      const torsoGeo = new THREE.LatheGeometry(torsoProfile, 28);
      torsoGeo.scale(1.16, 1.0, 0.70);
      const torso = new THREE.Mesh(torsoGeo, blazerMat);
      torso.position.set(0, 0.68, 0);
      torso.castShadow = true;
      attGrp.add(torso);
      // Clean V-neck dress shirt seated clearly proud of torso chest curve (z=0.129 max!), angled lapels, silk tie & brass badge
      const vShape = new THREE.Shape();
      vShape.moveTo(-0.056, 0.085);
      vShape.lineTo(0.056, 0.085);
      vShape.lineTo(0.0, -0.095);
      vShape.closePath();
      const shirt = new THREE.Mesh(new THREE.ShapeGeometry(vShape), satinPlasticMat);
      shirt.position.set(0, 1.125, 0.138);
      for (const sideL of [-1, 1]) {
        const lapel = new THREE.Mesh(new THREE.BoxGeometry(0.030, 0.20, 0.016), blazerMat);
        lapel.position.set(sideL * 0.044, 1.10, 0.138);
        lapel.rotation.z = sideL * -0.30;
        attGrp.add(lapel);
      }
      const tie = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.15, 0.014), tieMat);
      tie.position.set(0, 1.11, 0.144);
      const badge = new THREE.Mesh(new THREE.BoxGeometry(0.064, 0.020, 0.012), s.brassMat);
      badge.position.set(0.092, 1.08, 0.135);
      attGrp.add(shirt, tie, badge);
      for (const by of [0.95, 0.87]) {
        const btn = new THREE.Mesh(new THREE.CylinderGeometry(0.010, 0.010, 0.012, 12), s.brassMat);
        btn.rotation.x = Math.PI / 2;
        btn.position.set(0, by, 0.122);
        attGrp.add(btn);
      }
      // Seamless rounded blazer sleeves tucked smoothly inside sloped shoulder silhouette
      for (const side of [-1, 1]) {
        const uArm = new THREE.Mesh(new THREE.CylinderGeometry(0.050, 0.042, 0.28, 16), blazerMat);
        uArm.position.set(side * 0.188, 1.02, 0.01);
        uArm.rotation.z = side * 0.12;
        uArm.castShadow = true;
        const shldCap = new THREE.Mesh(new THREE.SphereGeometry(0.050, 14, 12), blazerMat);
        shldCap.scale.set(1.0, 0.72, 0.96);
        shldCap.position.set(side * 0.172, 1.155, 0.01);
        const fArm = new THREE.Mesh(new THREE.CylinderGeometry(0.041, 0.033, 0.25, 14), blazerMat);
        fArm.position.set(side * 0.208, 0.80, 0.048);
        fArm.rotation.x = -0.24;
        const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.032, 0.026, 14), satinPlasticMat);
        cuff.position.set(side * 0.208, 0.68, 0.075);
        cuff.rotation.x = -0.24;
        const hand = new THREE.Mesh(new THREE.SphereGeometry(0.033, 14, 12), satinPlasticMat);
        hand.scale.set(0.72, 1.45, 0.56);
        hand.position.set(side * 0.208, 0.63, 0.088);
        attGrp.add(shldCap, uArm, fArm, cuff, hand);
      }
      // Slender satin neck + smooth sculpted faceless oval plastic head + micro-perforated embedded speaker disc
      const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.052, 0.10, 16), satinPlasticMat);
      neck.position.set(0, 1.26, 0);
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.108, 28, 22), satinPlasticMat);
      head.scale.set(0.86, 1.18, 0.94);
      head.position.set(0, 1.40, 0.006);
      head.castShadow = true;
      const spkC = document.createElement("canvas");
      spkC.width = 64; spkC.height = 64;
      const sCtx = spkC.getContext("2d");
      sCtx.fillStyle = "#dcdae2"; sCtx.fillRect(0, 0, 64, 64);
      sCtx.fillStyle = "#6c6c78";
      for (let gy = 14; gy < 52; gy += 8) {
        for (let gx = 14; gx < 52; gx += 8) {
          if (Math.hypot(gx - 32, gy - 32) < 22) {
            sCtx.beginPath(); sCtx.arc(gx, gy, 2.2, 0, Math.PI * 2); sCtx.fill();
          }
        }
      }
      const spk = new THREE.Mesh(
        new THREE.CircleGeometry(0.026, 20),
        new THREE.MeshStandardMaterial({ map: new THREE.CanvasTexture(spkC), roughness: 0.45, metalness: 0.28 })
      );
      spk.position.set(0, 1.385, 0.111);
      // Formal navy pillbox steward cap with crisp brass crest rim band
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.092, 0.100, 0.046, 24), blazerMat);
      cap.position.set(0, 1.505, -0.012);
      cap.rotation.x = -0.14;
      const capBand = new THREE.Mesh(new THREE.CylinderGeometry(0.101, 0.102, 0.010, 24), s.brassMat);
      capBand.position.set(0, 1.488, -0.012);
      capBand.rotation.x = -0.14;
      attGrp.add(neck, head, spk, cap, capBand);
      group.add(attGrp);
    } else if (prop.kind === "L3999_MALL_MAP_SIGN") {
      // Sleek cool-anodized commercial mall wayfinding monolith with reflective tempered glass overlay, recessed plinth & lower service panel seam
      const rot = prop.rotY || 0;
      const mkGrp = new THREE.Group();
      mkGrp.position.set(prop.x, 0, prop.z);
      mkGrp.rotation.y = rot;
      const mAo = new THREE.Mesh(SHARED_GEOS.plane, s.l3999ContactAoMat);
      mAo.rotation.x = -Math.PI / 2;
      mAo.position.set(0, 0.017, 0);
      mAo.scale.set(1.78, 0.86, 1);
      const bodyMat = new THREE.MeshStandardMaterial({ color: 0x484f5e, roughness: 0.34, metalness: 0.50, envMapIntensity: 1.85 });
      const darkAnodizedMat = new THREE.MeshStandardMaterial({ color: 0x2e333e, roughness: 0.40, metalness: 0.45, envMapIntensity: 1.5 });
      // Crisp glossy protective glass pane (real Fresnel reflection of lobby sunset window & ceiling neon over deep OLED!)
      const glassCoverMat = new THREE.MeshPhysicalMaterial({
        color: 0xeaf4fc, roughness: 0.012, metalness: 0.22, reflectivity: 1.0, clearcoat: 1.0, clearcoatRoughness: 0.008,
        transparent: true, opacity: 0.16, envMapIntensity: 6.5, depthWrite: false,
      });
      const kioskSheenC = document.createElement("canvas");
      kioskSheenC.width = 256; kioskSheenC.height = 384;
      const ksCtx = kioskSheenC.getContext("2d");
      // Crisp hard-edged diagonal specular sky/curtain-wall pane reflection across deep OLED glass (zero milky haze!)
      ksCtx.clearRect(0, 0, 256, 384);
      ksCtx.save();
      ksCtx.translate(128, 192);
      ksCtx.rotate(-0.42);
      const rg1 = ksCtx.createLinearGradient(0, -240, 0, 240);
      rg1.addColorStop(0.0, "rgba(255, 246, 236, 0.34)");
      rg1.addColorStop(0.28, "rgba(240, 244, 255, 0.22)");
      rg1.addColorStop(0.32, "rgba(255, 255, 255, 0.0)");
      rg1.addColorStop(0.36, "rgba(235, 242, 255, 0.10)");
      rg1.addColorStop(0.46, "rgba(255, 255, 255, 0.0)");
      rg1.addColorStop(1.0, "rgba(255, 255, 255, 0.0)");
      ksCtx.fillStyle = rg1;
      ksCtx.fillRect(-260, -260, 520, 520);
      ksCtx.restore();
      const kioskSheenMat = new THREE.MeshBasicMaterial({
        map: new THREE.CanvasTexture(kioskSheenC), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
      });
      const mCoreAo = new THREE.Mesh(SHARED_GEOS.plane, s.l3999ContactAoMat);
      mCoreAo.rotation.x = -Math.PI / 2;
      mCoreAo.position.set(0, 0.018, 0);
      mCoreAo.scale.set(1.44, 0.50, 1);
      mkGrp.add(mCoreAo);
      const coolAluMat = new THREE.MeshStandardMaterial({ color: 0xb8c0cc, roughness: 0.24, metalness: 0.88, envMapIntensity: 1.9 });
      // Slim brushed-flange anchored architectural baseplate + clean shadow-gap reveal + 4 corner anchor bolts
      const basePlate = new THREE.Mesh(new THREE.BoxGeometry(1.22, 0.030, 0.28), darkAnodizedMat);
      basePlate.position.set(0, 0.015, 0);
      basePlate.castShadow = true;
      const baseFlangeRim = new THREE.Mesh(new THREE.BoxGeometry(1.24, 0.010, 0.30), coolAluMat);
      baseFlangeRim.position.set(0, 0.005, 0);
      mkGrp.add(baseFlangeRim);
      for (const [bx, bz] of [[-0.56, -0.10], [0.56, -0.10], [-0.56, 0.10], [0.56, 0.10]]) {
        const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.010, 0.010, 0.008, 8), coolAluMat);
        bolt.position.set(bx, 0.032, bz);
        mkGrp.add(bolt);
      }
      const baseTrim = new THREE.Mesh(new THREE.BoxGeometry(1.14, 0.014, 0.20), s.l3999BaffleDarkMat);
      baseTrim.position.set(0, 0.039, 0);
      const toeKick = new THREE.Mesh(new THREE.BoxGeometry(1.04, 0.068, 0.11), s.l3999BaffleDarkMat);
      toeKick.position.set(0, 0.080, 0);
      mkGrp.add(baseTrim);
      // Slim beveled ExtrudeGeometry cool-silver monolith frame (zero razor 90-deg box corners!)
      const kShape = new THREE.Shape();
      const kw2 = 0.59, kh2 = 0.97;
      kShape.moveTo(-kw2, -kh2); kShape.lineTo(kw2, -kh2); kShape.lineTo(kw2, kh2); kShape.lineTo(-kw2, kh2); kShape.closePath();
      const bodyGeo = new THREE.ExtrudeGeometry(kShape, { depth: 0.086, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.012, bevelSegments: 3 });
      bodyGeo.translate(0, 0, -0.043);
      const body = new THREE.Mesh(bodyGeo, bodyMat);
      body.position.set(0, 1.09, 0);
      body.castShadow = true;
      const cap = new THREE.Mesh(new THREE.BoxGeometry(1.24, 0.038, 0.128), coolAluMat);
      cap.position.set(0, 2.08, 0);
      cap.castShadow = true;
      for (const sxE of [-0.608, 0.608]) {
        const edge = new THREE.Mesh(new THREE.BoxGeometry(0.032, 1.96, 0.124), coolAluMat);
        edge.position.set(sxE, 1.10, 0);
        edge.castShadow = true;
        // Crisp side maintenance access panel seam & keyhole bezel
        const hatchSeam = new THREE.Mesh(new THREE.BoxGeometry(0.005, 0.42, 0.092), darkAnodizedMat);
        hatchSeam.position.set(sxE + Math.sign(sxE) * 0.016, 0.42, 0);
        const keyRing = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.008, 12), darkAnodizedMat);
        keyRing.rotation.z = Math.PI / 2;
        keyRing.position.set(sxE + Math.sign(sxE) * 0.017, 0.56, 0);
        mkGrp.add(edge, hatchSeam, keyRing);
      }
      // Double-sided recessed tall backlit OLED displays + deep aluminum bezel + reflective protective glass layer + crisp intake louver!
      for (const szF of [-1, 1]) {
        const bezel = new THREE.Mesh(new THREE.BoxGeometry(1.08, 1.38, 0.026), darkAnodizedMat);
        bezel.position.set(0, 1.32, szF * 0.056);
        bezel.castShadow = true;
        const scr = new THREE.Mesh(new THREE.PlaneGeometry(1.00, 1.24), s.l3999MallMapMat);
        scr.position.set(0, 1.33, szF * 0.073);
        const cover = new THREE.Mesh(new THREE.PlaneGeometry(1.04, 1.30), glassCoverMat);
        cover.position.set(0, 1.33, szF * 0.084);
        const sheen = new THREE.Mesh(new THREE.PlaneGeometry(1.02, 1.28), kioskSheenMat);
        sheen.position.set(0, 1.33, szF * 0.086);
        if (szF < 0) sheen.rotation.y = Math.PI;
        mkGrp.add(sheen);
        const seam = new THREE.Mesh(new THREE.BoxGeometry(1.04, 0.006, 0.006), s.l3999BaffleDarkMat);
        seam.position.set(0, 0.55, szF * 0.054);
        const louverBack = new THREE.Mesh(new THREE.BoxGeometry(0.60, 0.128, 0.008), new THREE.MeshBasicMaterial({ color: 0x0b0e14 }));
        louverBack.position.set(0, 0.275, szF * 0.050);
        mkGrp.add(louverBack);
        const slatMat = new THREE.MeshStandardMaterial({ color: 0x8a92a2, roughness: 0.28, metalness: 0.68, envMapIntensity: 1.8 });
        for (let lv = 0; lv < 7; lv++) {
          const slat = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.011, 0.028), slatMat);
          slat.position.set(0, 0.222 + lv * 0.017, szF * 0.060);
          slat.rotation.x = szF * 0.42;
          mkGrp.add(slat);
        }
        if (szF < 0) { scr.rotation.y = Math.PI; cover.rotation.y = Math.PI; }
        mkGrp.add(bezel, scr, cover, seam);
      }
      mkGrp.add(mAo, basePlate, toeKick, body, cap);
      group.add(mkGrp);
    } else if (prop.kind === "L3999_ELEVATOR") {
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const accent = prop.scope === "hotel" ? s.l3999MagentaCoveMat : s.neonColors[0];
      batch.add(getSharedBoxGeo(2.3, 3.1, 1.2, 1.5), s.l4GlassFrameMat, { x: prop.x, y: 1.55, z: prop.z, ry: rot, castShadow: true });
      // Twin metallic doors (animated open/close on floor change!)
      for (const [idxD, ox] of [[-0.46], [0.46]].map((v, i) => [i, v[0]])) {
        const eDoor = new THREE.Mesh(SHARED_GEOS.box, s.rimMat);
        eDoor.scale.set(0.88, 2.34, 0.05);
        const bx = prop.x + ox * cosR + 0.61 * sinR;
        const bz = prop.z - ox * sinR + 0.61 * cosR;
        eDoor.position.set(bx, 1.2, bz);
        eDoor.rotation.y = rot;
        eDoor.userData = { baseX: bx, baseZ: bz, cosR, sinR, sign: idxD === 0 ? -1 : 1 };
        group.add(eDoor);
        l3999ElevatorDoorMeshes.push(eDoor);
      }
      // Illuminated floor indicator header
      batch.add(SHARED_GEOS.box, accent, {
        x: prop.x + 0.62 * sinR,
        y: 2.66,
        z: prop.z + 0.62 * cosR,
        ry: rot,
        sx: 1.4,
        sy: 0.26,
        sz: 0.08,
      });
    } else if (prop.kind === "L3999_ROSATIN_TOWER_SHELL") {
      const tw = prop.w || 14.0;
      const td = prop.d || 14.0;
      // Bright pale rose-grey hotel carpet distinguishing central Rosatin pillar lobby (File:The_promised_Land.png)
      batch.add(getSharedWorldPlaneGeo(tw - 0.1, td - 0.1, 2.4), s.l3999RosatinCarpetMat, {
        x: prop.x,
        y: 0.02,
        z: prop.z,
        rx: -Math.PI / 2,
        receiveShadow: true,
      });
      // Exterior pillar corner glowing vertical neon pilasters + sleek horizontal fascia band (grand tower silhouette)
      for (const [cxOff, czOff] of [[-tw * 0.5, -td * 0.5], [tw * 0.5, -td * 0.5], [-tw * 0.5, td * 0.5], [tw * 0.5, td * 0.5]]) {
        batch.add(getSharedBoxGeo(0.46, h, 0.46, 1.0), s.l3999MallMarbleMat, {
          x: prop.x + cxOff,
          y: h * 0.5,
          z: prop.z + czOff,
        });
        batch.add(SHARED_GEOS.box, s.l3999MagentaCoveMat, {
          x: prop.x + cxOff * 1.03,
          y: h * 0.5,
          z: prop.z + czOff * 1.03,
          sx: 0.14,
          sy: h,
          sz: 0.14,
        });
      }
      for (const bandY of [3.55, h - 0.28]) {
        batch.add(SHARED_GEOS.box, s.l3999MagentaCoveMat, {
          x: prop.x,
          y: bandY,
          z: prop.z - td * 0.5 - 0.2,
          sx: tw + 0.4,
          sy: 0.08,
          sz: 0.08,
        });
        batch.add(SHARED_GEOS.box, s.neonColors[0], {
          x: prop.x,
          y: bandY,
          z: prop.z + td * 0.5 + 0.2,
          sx: tw + 0.4,
          sy: 0.08,
          sz: 0.08,
        });
      }
      // Prominent north entrance fascia sign directly above open portal
      batch.add(SHARED_GEOS.box, s.l3999RosatinMat, {
        x: prop.x,
        y: 4.15,
        z: prop.z - td * 0.5 - 0.14,
        sx: 4.6,
        sy: 0.92,
        sz: 0.18,
      });
      // Soft pink interior ceiling cove wash
      batch.add(SHARED_GEOS.plane, s.l3999GlowPurple, {
        x: prop.x,
        y: h - 0.04,
        z: prop.z,
        rx: Math.PI / 2,
        sx: tw - 0.4,
        sy: td - 0.4,
      });
    } else if (prop.kind === "L3999_ROSATIN_NORTH_PORTAL") {
      // Single continuous space: 1F north portal ALWAYS stays open; 2F+ lives physically above at y=L3999_ROSATIN_SKY_Y!
      l3999RosatinNorthPortalMesh = null;
      l3999CloudDioramaGroup = null;
    } else if (prop.kind === "L3999_NAT_PORTAL_DOOR") {
      // Portal threshold seam wall on South Plaza south edge (x=9.8..14.2, z=71.82) — opens silently behind you!
      const doorGrp = new THREE.Group();
      const panel = new THREE.Mesh(
        new THREE.BoxGeometry(prop.w || 4.4, prop.h || 3.4, 0.32),
        s.l3999BoothBodyMat
      );
      panel.position.set(prop.x, (prop.h || 3.4) * 0.5, prop.z);
      const seam = new THREE.Mesh(
        new THREE.BoxGeometry(prop.w || 4.4, 0.06, 0.38),
        s.l3999MagentaCoveMat
      );
      seam.position.set(prop.x, 0.04, prop.z);
      doorGrp.add(panel, seam);
      doorGrp.visible = !state.l3999NatPortalOpen;
      group.add(doorGrp);
      l3999NatPortalDoorMesh = doorGrp;
    } else if (prop.kind === "L3999_ROSATIN_WINDOW") {
      // Dynamic window: 1F shows transparent glass into The Final Arcade; 2F+ swaps to solid Pink Plane of Clouds!
      const rot = prop.rotY || 0;
      const ww = prop.w || 6.0;
      const winMesh = new THREE.Mesh(
        new THREE.BoxGeometry(ww, 3.22, 0.08),
        s.l3999RosatinClearGlassMat
      );
      winMesh.position.set(prop.x, 2.58, prop.z);
      winMesh.rotation.y = rot;
      winMesh.userData = { isRosatinWindow: true };
      group.add(winMesh);
      l3999RosatinWindowMeshes.push(winMesh);
      // Full 4-sided aluminum mullions framing the window cleanly (top header, bottom sill, vertical jambs!)
      for (const frac of [-0.5, -0.17, 0.17, 0.5]) {
        const off = frac * ww;
        batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, {
          x: prop.x + off * Math.cos(rot),
          y: 2.58,
          z: prop.z - off * Math.sin(rot),
          ry: rot,
          sx: 0.1,
          sy: 3.3,
          sz: 0.42,
        });
      }
      for (const hy of [0.96, 4.19]) {
        batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, {
          x: prop.x,
          y: hy,
          z: prop.z,
          ry: rot,
          sx: ww + 0.14,
          sy: 0.09,
          sz: 0.44,
        });
      }
    } else if (prop.kind === "L3999_PC_BOOTH") {
      // Realistic 2000s internet-cafe PC cubicle: fabric grey dividers + aluminum trim, tapered CRT, PC tower, mouse, 5-caster chair
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const toW = (lx, lz) => [prop.x + lx * cosR + lz * sinR, prop.z - lx * sinR + lz * cosR];
      for (const lx of [-0.72, 0.72]) {
        const [wx, wz] = toW(lx, 0);
        batch.add(getSharedBoxGeo(0.07, 1.84, 1.32, 1.0), s.l3999CubicleFabricMat, { x: wx, y: 0.92, z: wz, ry: rot });
        batch.add(SHARED_GEOS.box, s.rimMat, { x: wx, y: 1.86, z: wz, ry: rot, sx: 0.09, sy: 0.04, sz: 1.34 });
      }
      const [bx, bz] = toW(0, -0.62);
      batch.add(getSharedBoxGeo(1.52, 1.84, 0.07, 1.0), s.l3999CubicleFabricMat, { x: bx, y: 0.92, z: bz, ry: rot });
      batch.add(SHARED_GEOS.box, s.rimMat, { x: bx, y: 1.86, z: bz, ry: rot, sx: 1.54, sy: 0.04, sz: 0.09 });
      const [dx, dz] = toW(0, -0.2);
      batch.add(getSharedBoxGeo(1.38, 0.05, 0.68, 1.0), s.l4WhitePillarMat, { x: dx, y: 0.74, z: dz, ry: rot });
      // Beige mini-tower PC case resting on right desk corner + tapered CRT monitor + keyboard + mousepad/mouse
      const [pcx, pcz] = toW(0.46, -0.28);
      batch.add(getSharedBoxGeo(0.2, 0.42, 0.44, 1.0), s.l3999CrtBeigeMat, { x: pcx, y: 0.975, z: pcz, ry: rot });
      batch.add(SHARED_GEOS.box, s.neonColors[0], { x: pcx + 0.22 * sinR, y: 1.12, z: pcz + 0.22 * cosR, ry: rot, sx: 0.025, sy: 0.02, sz: 0.02 });
      const [mx, mz] = toW(-0.04, -0.28);
      batch.add(getSharedBoxGeo(0.26, 0.04, 0.22, 1.0), s.l3999CrtBeigeMat, { x: mx, y: 0.785, z: mz, ry: rot }); // monitor base
      batch.add(getSharedBoxGeo(0.42, 0.36, 0.2, 1.0), s.l3999CrtBeigeMat, { x: mx + 0.08 * sinR, y: 0.985, z: mz + 0.08 * cosR, ry: rot }); // front bezel
      batch.add(getSharedBoxGeo(0.32, 0.28, 0.22, 1.0), s.l3999CrtBeigeMat, { x: mx - 0.1 * sinR, y: 0.97, z: mz - 0.1 * cosR, ry: rot }); // tapered rear housing
      batch.add(SHARED_GEOS.box, s.l3999PcScreenMat, { x: mx + 0.185 * sinR, y: 0.985, z: mz + 0.185 * cosR, ry: rot, sx: 0.34, sy: 0.28, sz: 0.02 });
      const [kx, kz] = toW(-0.06, 0.02);
      batch.add(SHARED_GEOS.box, s.l3999CrtBeigeMat, { x: kx, y: 0.775, z: kz, ry: rot, sx: 0.44, sy: 0.024, sz: 0.15 });
      const [msx, msz] = toW(0.28, 0.02);
      batch.add(SHARED_GEOS.box, s.l3999CubicleFabricMat, { x: msx, y: 0.768, z: msz, ry: rot, sx: 0.2, sy: 0.008, sz: 0.22 }); // mousepad
      batch.add(SHARED_GEOS.box, s.l3999CrtBeigeMat, { x: msx, y: 0.785, z: msz, ry: rot, sx: 0.06, sy: 0.03, sz: 0.09 }); // mouse
      // Ergonomic 5-spoke swivel office chair with grounded wheels, spine & tucked armrests
      const [cx0, cz0] = toW(-0.04, 0.44);
      for (let sp = 0; sp < 5; sp += 1) {
        const sa = (sp / 5) * Math.PI * 2;
        batch.add(SHARED_GEOS.box, s.rimMat, {
          x: cx0 + Math.cos(sa) * 0.14, y: 0.045, z: cz0 + Math.sin(sa) * 0.14,
          ry: -sa, sx: 0.26, sy: 0.03, sz: 0.03,
        });
        batch.add(getSharedPipeGeometry(0.02, 0.035, 6), s.fanBodyMat, {
          x: cx0 + Math.cos(sa) * 0.25, y: 0.0175, z: cz0 + Math.sin(sa) * 0.25,
        });
      }
      batch.add(getSharedPipeGeometry(0.028, 0.39, 8), s.rimMat, { x: cx0, y: 0.225, z: cz0 });
      batch.add(SHARED_GEOS.box, s.l3999CubicleFabricMat, { x: cx0, y: 0.44, z: cz0, ry: rot, sx: 0.46, sy: 0.06, sz: 0.44 });
      batch.add(SHARED_GEOS.box, s.fanBodyMat, { x: cx0 + 0.19 * sinR, y: 0.52, z: cz0 + 0.19 * cosR, ry: rot, sx: 0.08, sy: 0.16, sz: 0.04 });
      batch.add(SHARED_GEOS.box, s.l3999CubicleFabricMat, { x: cx0 + 0.19 * sinR, y: 0.68, z: cz0 + 0.19 * cosR, ry: rot, sx: 0.42, sy: 0.44, sz: 0.06 });
      for (const armX of [-0.21, 0.21]) {
        const [axW, azW] = toW(-0.04 + armX, 0.44);
        batch.add(SHARED_GEOS.box, s.fanBodyMat, { x: axW, y: 0.54, z: azW, ry: rot, sx: 0.04, sy: 0.16, sz: 0.04 });
        batch.add(SHARED_GEOS.box, s.fanBodyMat, { x: axW, y: 0.62, z: azW, ry: rot, sx: 0.06, sy: 0.03, sz: 0.26 });
      }
    } else if (prop.kind === "L3999_HOTEL_ROOM_DOOR") {
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      // Hollow 3-piece doorway frame PROUD of 0.24m wall (0.31m deep = ZERO coplanar Z-fighting!)
      for (const jx of [-0.64, 0.64]) {
        batch.add(getSharedBoxGeo(0.11, 2.42, 0.31, 1.0), s.l4GlassFrameMat, {
          x: prop.x + jx * cosR,
          y: 1.21,
          z: prop.z - jx * sinR,
          ry: rot,
        });
      }
      batch.add(getSharedBoxGeo(1.42, 0.14, 0.32, 1.0), s.l4GlassFrameMat, { x: prop.x, y: 2.38, z: prop.z, ry: rot });
      // Contrasting pearl-silver hotel door leaf with brass handle lever + recessed panel
      const doorLeaf = new THREE.Mesh(
        new THREE.BoxGeometry(1.16, 2.28, 0.08),
        s.l3999RoomDoorMat
      );
      const handleLever = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.03, 0.06), s.brassMat);
      handleLever.position.set(0.42, -0.12, -0.07);
      const handleBack = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.03, 0.06), s.brassMat);
      handleBack.position.set(0.42, -0.12, 0.07);
      const keyPlate = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.18, 0.1), s.brassMat);
      keyPlate.position.set(0.46, -0.12, 0);
      doorLeaf.add(handleLever, handleBack, keyPlate);
      doorLeaf.position.set(prop.x, 1.14, prop.z);
      doorLeaf.rotation.y = rot;
      doorLeaf.userData = { roomSlot: prop.roomSlot, baseX: prop.x, baseZ: prop.z, baseRot: rot };
      group.add(doorLeaf);
      l3999RoomDoorMeshes.push(doorLeaf);
      // Readable glowing ROOM 01 / ROOM 02 signage proudly offset outside the wall
      batch.add(SHARED_GEOS.box, prop.roomSlot === "01" ? s.l3999RoomSign01Mat : s.l3999RoomSign02Mat, {
        x: prop.x,
        y: 2.66,
        z: prop.z,
        ry: rot,
        sx: 0.92,
        sy: 0.3,
        sz: 0.32,
      });
    } else if (prop.kind === "L188_COURTYARD_LAYOUT") {
      // Photo-faithful diagonal (~32deg) olive turf quadrants, central circular wood deck medallion, sweeping East patio & glass rail
      const centerT = { x: 10.6, z: 11.2 };
      const rotT = 0.56;
      const cosT = Math.cos(rotT);
      const sinT = Math.sin(rotT);
      for (const [sxOff, szOff] of [[-4.25, -3.75], [4.25, -3.75], [-4.25, 3.75], [4.25, 3.75]]) {
        const qx = centerT.x + sxOff * cosT + szOff * sinT;
        const qz = centerT.z - sxOff * sinT + szOff * cosT;
        batch.add(getSharedWorldPlaneGeo(6.4, 5.4, 2.4), s.l188TurfMat, {
          x: qx,
          y: 0.016,
          z: qz,
          rx: -Math.PI / 2,
          rz: rotT,
          receiveShadow: true,
        });
      }
      // Subtle corner accent turf pocket in NE beside utility terrace
      batch.add(getSharedWorldPlaneGeo(2.4, 1.9, 2.0), s.l188TurfMat, {
        x: 19.6,
        y: 0.016,
        z: 2.1,
        rx: -Math.PI / 2,
        receiveShadow: true,
      });
      batch.add(getSharedPipeGeometry(3.2, 0.04, 32), s.l188WoodDeckMat, {
        x: centerT.x,
        y: 0.024,
        z: centerT.z,
        receiveShadow: true,
      });
      batch.add(getSharedWorldPlaneGeo(3.0, 19.6, 2.4), s.l188WoodDeckMat, {
        x: 22.3,
        y: 0.02,
        z: 11.2,
        rx: -Math.PI / 2,
        receiveShadow: true,
      });
      // Foreground glass balustrade framing South observation promenade inside courtyard
      for (const [rx0, rx1] of [[2.4, 10.2], [13.8, 21.6]]) {
        const rw = rx1 - rx0;
        const rcx = (rx0 + rx1) * 0.5;
        batch.add(SHARED_GEOS.box, s.l188GlassRailMat, { x: rcx, y: 0.52, z: 21.8, sx: rw, sy: 0.96, sz: 0.04 });
        batch.add(SHARED_GEOS.box, s.rimMat, { x: rcx, y: 1.03, z: 21.8, sx: rw, sy: 0.06, sz: 0.08 });
        for (let px = rx0; px <= rx1 + 0.05; px += 2.6) {
          batch.add(SHARED_GEOS.box, s.rimMat, { x: px, y: 0.52, z: 21.8, sx: 0.05, sy: 1.02, sz: 0.06 });
        }
      }
    } else if (prop.kind === "L188_ATRIUM_ROOF") {
      // Recessed dark slate perimeter ceiling coves ringing the clean flat white atrium canopy
      const ry = (prop.y || h) - 0.11;
      for (const [tx, tz, tw, td] of [
        [12.0, 0.30, 23.6, 0.28],
        [12.0, 23.70, 23.6, 0.28],
        [0.30, 12.0, 0.28, 23.1],
        [23.70, 12.0, 0.28, 23.1],
      ]) {
        batch.add(SHARED_GEOS.box, s.l188BaseboardMat, { x: tx, y: ry, z: tz, sx: tw, sy: 0.22, sz: td });
      }
    } else if (prop.kind === "L188_UTILITY_UNIT") {
      batch.add(getSharedBoxGeo(1.6, 1.15, 0.95, 1.5), s.outletMat, {
        x: prop.x,
        y: 0.575,
        z: prop.z,
        castShadow: true,
        receiveShadow: true,
      });
      batch.add(SHARED_GEOS.box, s.l188WindowFrameMat, { x: prop.x - 0.38, y: 0.62, z: prop.z + 0.49, sx: 0.56, sy: 0.64, sz: 0.03 });
      batch.add(SHARED_GEOS.box, s.l188WindowFrameMat, { x: prop.x + 0.38, y: 0.62, z: prop.z + 0.49, sx: 0.56, sy: 0.64, sz: 0.03 });
      for (const pxOff of [-0.48, 0.48]) {
        batch.add(getSharedPipeGeometry(0.06, 0.52, 10), s.rimMat, { x: prop.x + pxOff, y: 1.40, z: prop.z - 0.15 });
      }
    } else if (prop.kind === "L188_FACADE_WINDOWS") {
      // Deeply framed 5-story courtyard windows using photorealistic AI textures (zero Z-fighting, photo-faithful lighting)
      const face = prop.wallFace;
      const isNSWall = face === "north" || face === "south";
      const bayCoords =
        face === "north"
          ? [3.0, 9.0, 15.0, 21.0]
          : face === "south"
          ? [4.5, 9.5, 14.5, 19.5]
          : face === "west"
          ? [2.1, 6.0, 9.8, 14.6, 19.9]
          : [2.5, 7.7, 12.0, 16.3, 21.4];
      const floorYs = [1.65, 4.85, 8.05, 11.25, 14.45];
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const inSign = face === "north" || face === "west" ? 1 : -1;
      for (let fi = 0; fi < floorYs.length; fi += 1) {
        for (let bi = 0; bi < bayCoords.length; bi += 1) {
          if (face === "west" && fi === 0 && bi === 1) continue;
          if (face === "east" && fi === 0 && bi === 2) continue;
          if (face === "south" && fi === 1) continue;
          const posAlong = bayCoords[bi];
          const wx = isNSWall ? posAlong : prop.x;
          const wz = isNSWall ? prop.z : posAlong;
          const wy = floorYs[fi];

          let paneMat = s.l188ClosedGlassMat;
          if (face === "north") {
            if ((fi === 0 && bi === 2) || (fi === 1 && bi === 2) || (fi === 4 && bi === 0) || (fi === 2 && bi === 3)) {
              paneMat = s.l188LitWarmMat;
            } else if ((fi === 3 && bi === 2) || (fi === 4 && bi === 2)) {
              paneMat = s.l188LitCoolMat;
            } else if (fi === 2 && bi === 2) {
              paneMat = s.l188LitSilhouetteMat;
            }
          } else if (face === "west") {
            if ((fi === 0 && bi === 2) || (fi === 3 && bi === 3)) paneMat = s.l188LitWarmMat;
            else if (fi === 2 && bi === 1) paneMat = s.l188LitCoolMat;
          } else if (face === "east") {
            if ((fi === 0 && bi === 3) || (fi === 2 && bi === 1)) paneMat = s.l188LitWarmMat;
            else if (fi === 4 && bi === 2) paneMat = s.l188LitCoolMat;
          } else if (face === "south") {
            if (fi === 3 && bi === 2) paneMat = s.l188LitWarmMat;
          }

          // Recessed window pane cleanly proud of facade wall (+0.015m)
          batch.add(SHARED_GEOS.box, paneMat, {
            x: isNSWall ? wx : wx + inSign * 0.015,
            y: wy,
            z: isNSWall ? wz + inSign * 0.015 : wz,
            ry: rot,
            sx: 1.94,
            sy: 1.42,
            sz: 0.014,
          });
          // 4-sided 3D dark aluminum window reveal frame proud of pane (+0.036m depth)
          const fx = isNSWall ? wx : wx + inSign * 0.034;
          const fz = isNSWall ? wz + inSign * 0.034 : wz;
          for (const yOff of [-0.745, 0.745]) {
            batch.add(SHARED_GEOS.box, s.l188WindowFrameMat, {
              x: fx,
              y: wy + yOff,
              z: fz,
              ry: rot,
              sx: 2.12,
              sy: 0.07,
              sz: 0.055,
            });
          }
          for (const xOff of [-1.015, 1.015]) {
            batch.add(SHARED_GEOS.box, s.l188WindowFrameMat, {
              x: fx + cosR * xOff,
              y: wy,
              z: fz - sinR * xOff,
              ry: rot,
              sx: 0.09,
              sy: 1.42,
              sz: 0.055,
            });
          }
        }
      }
    } else if (prop.kind === "L188_COURTYARD_PORTAL") {
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      // Brushed aluminum automatic door transom & jambs (upper concrete facade wall is now a collider-backed wall)
      batch.add(SHARED_GEOS.box, s.l188WindowFrameMat, { x: prop.x, y: 2.75, z: prop.z, ry: rot, sx: 2.4, sy: 0.14, sz: 0.44 });
      for (const sgn of [-1, 1]) {
        batch.add(SHARED_GEOS.box, s.l188WindowFrameMat, {
          x: prop.x + cosR * 1.14 * sgn,
          y: 1.4,
          z: prop.z - sinR * 1.14 * sgn,
          ry: rot,
          sx: 0.12,
          sy: 2.7,
          sz: 0.44,
        });
      }
    } else if (prop.kind === "L188_SOUTH_UPPER_FACADE") {
      // Aluminum horizontal lintel beam above South 2F panoramic glass gallery (upper wall is collider-backed in prebuiltWalls)
      batch.add(SHARED_GEOS.box, s.l188WindowFrameMat, { x: prop.x, y: 6.22, z: prop.z, sx: 19.2, sy: 0.14, sz: 0.44 });
    } else if (prop.kind === "L188_GALLERY_DECK") {
      const gw = prop.w || 22.2;
      const gd = prop.d || 4.6;
      const fy = prop.floorY || 3.2;
      // Solid architectural under-structure (y=0..fy) supporting 2nd-floor observation promenade
      batch.add(getSharedBoxGeo(gw, fy - 0.04, gd, 3.0), mats.wall, {
        x: prop.x,
        y: (fy - 0.04) * 0.5,
        z: prop.z,
        receiveShadow: true,
      });
      // Carpeted 2nd-floor deck top (y=fy)
      batch.add(getSharedBoxGeo(gw, 0.04, gd, 2.0), s.l188CarpetMat, {
        x: prop.x,
        y: fy - 0.02,
        z: prop.z,
        receiveShadow: true,
      });
      // Clear panoramic glass balustrade along North edge (Z=24.22..24.48, y=3.2..4.35)
      batch.add(SHARED_GEOS.box, s.l188GlassRailMat, { x: 12.0, y: fy + 0.54, z: 24.44, sx: 19.2, sy: 1.06, sz: 0.04 });
      batch.add(SHARED_GEOS.box, s.rimMat, { x: 12.0, y: fy + 1.10, z: 24.44, sx: 19.2, sy: 0.07, sz: 0.09 });
      for (let gx = 2.6; gx <= 21.45; gx += 3.1) {
        batch.add(SHARED_GEOS.box, s.rimMat, { x: gx, y: fy + 0.55, z: 24.44, sx: 0.06, sy: 1.10, sz: 0.07 });
      }
      // Gallery ceiling slab (top flush with 3F floor at y=6.40)
      batch.add(getSharedBoxGeo(gw, 0.16, gd, 3.0), s.outletMat, {
        x: prop.x,
        y: 6.32,
        z: prop.z,
        receiveShadow: true,
      });
    } else if (prop.kind === "L188_STAIRWELL") {
      // 5-story switchback hotel stairwell connecting 1F <-> 2F <-> 3F <-> 4F <-> 5F
      const stepsPerFlight = 8;
      const runLen = 3.0; // X=[25.6..28.6]
      const stepW = runLen / stepsPerFlight;
      const stepH = 1.6 / stepsPerFlight; // 0.20m rise per step
      const slopeAng = Math.atan2(1.6, runLen);
      const railLen = Math.hypot(runLen, 1.6);

      for (let fi = 0; fi < 4; fi += 1) {
        const baseY = fi * 3.2;
        const midY = baseY + 1.6;
        const topY = baseY + 3.2;

        // Flight A (South lane Z=[26.78..29.0], ascending West X: 28.6 -> 25.6)
        for (let si = 0; si < stepsPerFlight; si += 1) {
          const topStepY = baseY + (si + 1) * stepH;
          const sxPos = 28.6 - (si + 0.5) * stepW;
          batch.add(getSharedBoxGeo(stepW, 0.22, 2.22, 2.0), s.l188CarpetMat, {
            x: sxPos,
            y: topStepY - 0.11,
            z: 27.89,
            receiveShadow: true,
            castShadow: true,
          });
          batch.add(SHARED_GEOS.box, s.gantryMat, {
            x: sxPos + stepW * 0.45,
            y: topStepY + 0.012,
            z: 27.89,
            sx: 0.03,
            sy: 0.02,
            sz: 2.2,
          });
        }
        // Flight A sloped handrails (south wall + center divider)
        for (const rz of [26.86, 28.92]) {
          batch.add(SHARED_GEOS.box, s.rimMat, {
            x: 27.1,
            y: baseY + 1.75,
            z: rz,
            rz: -slopeAng,
            sx: railLen,
            sy: 0.045,
            sz: 0.055,
          });
        }

        // West mid-landing slab [24.4..25.6, 24.4..29.0] at midY
        batch.add(getSharedBoxGeo(1.2, 0.16, 4.6, 2.0), s.l188CarpetMat, {
          x: 25.0,
          y: midY - 0.08,
          z: 26.7,
          receiveShadow: true,
        });

        // Flight B (North lane Z=[24.4..26.62], ascending East X: 25.6 -> 28.6)
        for (let si = 0; si < stepsPerFlight; si += 1) {
          const topStepY = midY + (si + 1) * stepH;
          const sxPos = 25.6 + (si + 0.5) * stepW;
          batch.add(getSharedBoxGeo(stepW, 0.22, 2.22, 2.0), s.l188CarpetMat, {
            x: sxPos,
            y: topStepY - 0.11,
            z: 25.51,
            receiveShadow: true,
            castShadow: true,
          });
          batch.add(SHARED_GEOS.box, s.gantryMat, {
            x: sxPos - stepW * 0.45,
            y: topStepY + 0.012,
            z: 25.51,
            sx: 0.03,
            sy: 0.02,
            sz: 2.2,
          });
        }
        // Flight B sloped handrails (north wall + center divider)
        for (const rz of [24.48, 26.54]) {
          batch.add(SHARED_GEOS.box, s.rimMat, {
            x: 27.1,
            y: midY + 1.75,
            z: rz,
            rz: slopeAng,
            sx: railLen,
            sy: 0.045,
            sz: 0.055,
          });
        }

        // East landing slab [28.6..29.4, 24.4..29.4] at topY (connects Flight B to corridor & next Flight A)
        batch.add(getSharedBoxGeo(0.8, 0.16, 5.0, 2.0), s.l188CarpetMat, {
          x: 29.0,
          y: topY - 0.08,
          z: 26.9,
          receiveShadow: true,
        });
      }

      // 5F safety glass railing across unused Flight A opening at X=28.55, Z=[26.78..29.0], y=12.8
      batch.add(SHARED_GEOS.box, s.l188GlassRailMat, { x: 28.55, y: 13.34, z: 27.89, sx: 0.04, sy: 1.06, sz: 2.2 });
      batch.add(SHARED_GEOS.box, s.rimMat, { x: 28.55, y: 13.9, z: 27.89, sx: 0.08, sy: 0.06, sz: 2.22 });

      // Floor level signage on 1F..5F (stairwell north wall + east corridor entrance)
      for (let fi = 0; fi < 5; fi += 1) {
        const fy = fi * 3.2;
        const signMat = s.l188FloorSigns[fi] || s.l188StairSignMat;
        batch.add(SHARED_GEOS.box, signMat, {
          x: 29.1,
          y: fy + 2.25,
          z: 24.44,
          sx: 1.2,
          sy: 0.34,
          sz: 0.04,
        });
        batch.add(SHARED_GEOS.box, signMat, {
          x: 29.44,
          y: fy + 2.2,
          z: 29.18,
          ry: Math.PI / 2,
          sx: 1.1,
          sy: 0.32,
          sz: 0.04,
        });
      }

      // Stairwell roof slab closing top of 5F shaft at y=15.92 (flush with 5F ceiling top 16.0)
      batch.add(getSharedBoxGeo(5.0, 0.16, 4.6, 3.0), s.outletMat, {
        x: 26.9,
        y: 15.92,
        z: 26.7,
        receiveShadow: true,
      });
    } else if (prop.kind === "L188_CARPET_FLOOR") {
      const by = prop.baseY || 0;
      batch.add(getSharedWorldPlaneGeo(prop.w || 3.0, prop.d || 12.0, 2.4), s.l188CarpetMat, {
        x: prop.x,
        y: by + 0.014,
        z: prop.z,
        rx: -Math.PI / 2,
        receiveShadow: true,
      });
    } else if (prop.kind === "L188_HOTEL_BED") {
      const by = prop.baseY || 0;
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      batch.add(getSharedBoxGeo(1.36, 0.34, 2.05, 1.5), s.woodMat, { x: prop.x, y: by + 0.17, z: prop.z, ry: rot, castShadow: true });
      batch.add(getSharedBoxGeo(1.32, 0.20, 1.98, 1.2), s.l188BedSheetMat, { x: prop.x, y: by + 0.44, z: prop.z, ry: rot, receiveShadow: true });
      batch.add(getSharedBoxGeo(1.42, 0.95, 0.08, 1.2), s.woodMat, {
        x: prop.x + 0.98 * sinR,
        y: by + 0.56,
        z: prop.z + 0.98 * cosR,
        ry: rot,
      });
      batch.add(SHARED_GEOS.box, s.l188CarpetMat, { x: prop.x - 0.55 * sinR, y: by + 0.55, z: prop.z - 0.55 * cosR, ry: rot, sx: 1.34, sy: 0.03, sz: 0.55 });
    } else if (prop.kind === "L188_HOTEL_DESK") {
      const by = prop.baseY || 0;
      const rot = prop.rotY || 0;
      batch.add(getSharedBoxGeo(0.75, 0.74, 1.2, 1.2), s.woodMat, { x: prop.x, y: by + 0.37, z: prop.z, ry: rot, castShadow: true });
      batch.add(getSharedPipeGeometry(0.12, 0.34, 10), s.l178eAndonPaperMat, { x: prop.x, y: by + 0.96, z: prop.z });
    } else if (prop.kind === "L188_CLOSED_CURTAIN") {
      const by = prop.baseY || 0;
      const rot = prop.rotY || 0;
      batch.add(getSharedBoxGeo(2.2, 2.4, 0.14, 1.5), s.l188ClosedGlassMat, { x: prop.x, y: by + 1.45, z: prop.z, ry: rot });
      batch.add(SHARED_GEOS.box, s.rimMat, { x: prop.x, y: by + 2.68, z: prop.z, ry: rot, sx: 2.32, sy: 0.06, sz: 0.18 });
    } else if (prop.kind === "L188_AJAR_DOOR") {
      // Unmarked white hotel door slightly swung open into room (~55 deg) without obstructing doorway
      const by = prop.baseY || 0;
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      batch.add(SHARED_GEOS.box, s.l188WindowFrameMat, { x: prop.x, y: by + 2.34, z: prop.z, ry: rot, sx: 1.24, sy: 0.08, sz: 0.22 });
      for (const sgn of [-1, 1]) {
        batch.add(SHARED_GEOS.box, s.l188WindowFrameMat, {
          x: prop.x + cosR * 0.58 * sgn,
          y: by + 1.15,
          z: prop.z - sinR * 0.58 * sgn,
          ry: rot,
          sx: 0.08,
          sy: 2.30,
          sz: 0.22,
        });
      }
      const openAng = rot + 0.96;
      const hx = prop.x - cosR * 0.52;
      const hz = prop.z + sinR * 0.52;
      const leafX = hx + Math.cos(openAng) * 0.52;
      const leafZ = hz - Math.sin(openAng) * 0.52;
      batch.add(SHARED_GEOS.box, s.l188DoorWhiteMat, { x: leafX, y: by + 1.14, z: leafZ, ry: openAng, sx: 1.02, sy: 2.24, sz: 0.05 });
    } else if (prop.kind === "L188_LOCKED_DOOR") {
      const by = prop.baseY || 0;
      const rot = prop.rotY || 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      batch.add(SHARED_GEOS.box, s.l188WindowFrameMat, { x: prop.x, y: by + 1.18, z: prop.z, ry: rot, sx: 1.18, sy: 2.34, sz: 0.06 });
      batch.add(SHARED_GEOS.box, s.l188DoorWhiteMat, { x: prop.x, y: by + 1.17, z: prop.z, ry: rot, sx: 1.04, sy: 2.26, sz: 0.09 });
      batch.add(SHARED_GEOS.box, s.rimMat, {
        x: prop.x + 0.38 * cosR + 0.06 * sinR,
        y: by + 1.04,
        z: prop.z - 0.38 * sinR + 0.06 * cosR,
        ry: rot,
        sx: 0.14,
        sy: 0.04,
        sz: 0.06,
      });
      batch.add(SHARED_GEOS.box, s.l188LitWhiteMat, { x: prop.x, y: by + 0.015, z: prop.z, ry: rot, sx: 1.02, sy: 0.02, sz: 0.12 });
    } else if (prop.kind === "L188_ELEVATOR_BANK") {
      const by = prop.baseY || 0;
      const rot = prop.rotY || 0;
      batch.add(SHARED_GEOS.box, s.gantryMat, { x: prop.x, y: by + 1.24, z: prop.z, ry: rot, sx: 2.6, sy: 2.48, sz: 0.14 });
      batch.add(SHARED_GEOS.box, s.rimMat, { x: prop.x - 0.56 * Math.cos(rot), y: by + 1.18, z: prop.z + 0.56 * Math.sin(rot), ry: rot, sx: 0.96, sy: 2.34, sz: 0.18 });
      batch.add(SHARED_GEOS.box, s.rimMat, { x: prop.x + 0.56 * Math.cos(rot), y: by + 1.18, z: prop.z - 0.56 * Math.sin(rot), ry: rot, sx: 0.96, sy: 2.34, sz: 0.18 });
    } else if (prop.kind === "L188_ICE_MACHINE") {
      const by = prop.baseY || 0;
      const rot = prop.rotY || 0;
      batch.add(getSharedBoxGeo(0.95, 1.62, 0.72, 1.5), s.rimMat, { x: prop.x, y: by + 0.81, z: prop.z, ry: rot, castShadow: true });
      batch.add(SHARED_GEOS.box, s.l188WindowFrameMat, { x: prop.x, y: by + 0.86, z: prop.z + 0.37, ry: rot, sx: 0.56, sy: 0.34, sz: 0.02 });
    }
  }

  // Interactables (Doors, Crawlspaces, Manila Resting Zone, Stairs, Grounded Object 2 Keys)
  for (const item of chunkData.interactables) {
    if (item.type === "STAIRS") {
      const stairGrp = new THREE.Group();
      stairGrp.position.set(item.x, 0, item.z);
      stairGrp.rotation.y = item.context?.rotY ?? (item.id === "l1_floor_stairs_up" ? Math.PI : 0);
      for (let step = 0; step < 5; step += 1) {
        const sMesh = new THREE.Mesh(getSharedBoxGeo(1.8, 0.28, 0.45, 2.0), mats.stairsMat);
        sMesh.position.set(0, 0.14 + step * 0.28, -0.8 + step * 0.4);
        sMesh.castShadow = true;
        sMesh.receiveShadow = true;
        stairGrp.add(sMesh);
      }
      // Concrete side stringer curbs + dark steel handrails + landing platform + stairwell sign
      for (const sx of [-0.96, 0.96]) {
        const stringer = new THREE.Mesh(getSharedBoxGeo(0.14, 1.25, 2.2, 2.0), mats.stairsMat);
        stringer.position.set(sx, 0.62, 0);
        stringer.castShadow = true;
        const rail = new THREE.Mesh(getSharedBoxGeo(0.05, 0.05, 2.35, 1.0), s.gantryMat);
        rail.position.set(sx, 1.56, 0);
        rail.rotation.x = -0.56;
        stairGrp.add(stringer, rail);
        for (const pz of [-0.85, 0.1, 0.95]) {
          const post = new THREE.Mesh(SHARED_GEOS.box, s.gantryMat);
          post.scale.set(0.045, 0.72, 0.045);
          post.position.set(sx, 0.92 + (pz + 0.85) * 0.56, pz);
          stairGrp.add(post);
        }
      }
      const landing = new THREE.Mesh(getSharedBoxGeo(2.05, 0.28, 0.65, 2.0), mats.stairsMat);
      landing.position.set(0, 1.38, 1.05);
      const signFace = new THREE.Mesh(
        new THREE.PlaneGeometry(0.92, 0.34),
        item.triggerType === "FLOOR_STAIRS" ? s.upFloorSignMat : s.stairsSignMat
      );
      signFace.position.set(0, 2.35, 0.8);
      signFace.rotation.y = Math.PI;
      stairGrp.add(landing, signFace);
      group.add(stairGrp);
    } else if (item.type === "CRAWLSPACE_EXIT") {
      const cwGrp = new THREE.Group();
      cwGrp.position.set(item.x, 0, item.z);
      const surround = new THREE.Mesh(new THREE.BoxGeometry(1.36, 1.12, 0.28), s.gantryMat);
      surround.position.set(0, 0.56, 0);
      const voidHole = new THREE.Mesh(new THREE.BoxGeometry(0.98, 0.86, 0.34), s.alcoveVoidMat);
      voidHole.position.set(0, 0.45, 0);
      cwGrp.add(surround, voidHole);
      for (const [wx, rotZ] of [[-0.28, 0.14], [-0.08, -0.18], [0.14, 0.22], [0.3, -0.1]]) {
        const wire = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.56, 5), s.crawlWireMat);
        wire.position.set(wx, 0.62, 0.18);
        wire.rotation.z = rotZ;
        cwGrp.add(wire);
      }
      const spark = new THREE.Mesh(new THREE.SphereGeometry(0.04, 8, 8), s.crawlSparkMat);
      spark.position.set(0.14, 0.38, 0.19);
      spark.userData = { isSparkMesh: true };
      cwGrp.add(spark);
      sparkMeshes.push(spark);
      const plaque = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.24, 0.22), s.fireExitSignMat);
      plaque.position.set(0, 1.28, 0);
      cwGrp.add(plaque);
      group.add(cwGrp);
    } else if (item.type === "MANILA_REST_ZONE") {
      const wornPad = new THREE.Mesh(new THREE.CircleGeometry(1.15, 24), s.carpetIndentMat);
      wornPad.rotation.x = -Math.PI / 2;
      wornPad.position.set(item.x, 0.012, item.z);
      const warmPool = new THREE.Mesh(new THREE.CircleGeometry(1.5, 24), s.manilaLightPoolMat);
      warmPool.rotation.x = -Math.PI / 2;
      warmPool.position.set(item.x, 0.016, item.z);
      group.add(wornPad, warmPool);
    } else if (item.type === "LORE_DOOR") {
      const doorGroup = new THREE.Group();
      doorGroup.position.set(item.x, 0, item.z);
      const ds = item.context?.doorStyle;
      const frameOuter = new THREE.Mesh(new THREE.BoxGeometry(1.48, 2.48, 0.28), s.gantryMat);
      frameOuter.position.set(0, 1.24, 0);
      const leafMat =
        ds === "gold_phi" ? s.goldPhiMat : ds === "l37_tile" ? s.tileL37Mat : s.neonL154Mat;
      const dMesh = new THREE.Mesh(new THREE.BoxGeometry(1.28, 2.34, 0.22), leafMat);
      dMesh.position.set(0, 1.18, 0);
      dMesh.castShadow = true;
      const handle = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.05, 0.34), s.brassMat);
      handle.position.set(0.42, 1.05, 0);
      const signMat =
        ds === "gold_phi" ? s.lorePhiSignMat : ds === "l37_tile" ? s.lore37SignMat : s.lore154SignMat;
      const badge = new THREE.Mesh(new THREE.BoxGeometry(0.98, 0.32, 0.26), signMat);
      badge.position.set(0, 2.58, 0);
      doorGroup.add(frameOuter, dMesh, handle, badge);
      group.add(doorGroup);
    } else if (
      item.type === "HUB_LEVEL_DOOR" ||
      item.type === "HUB_DOOR_A" ||
      item.type === "HUB_DOOR_B" ||
      item.type === "EXIT_DOOR" ||
      item.type === "MANILA_PORTAL"
    ) {
      const portalStyle = item.context?.portalStyle;
      const portalRotY = item.context?.rotY || 0;
      const doorGroup = new THREE.Group();
      doorGroup.position.set(item.x, item.context?.baseY || 0, item.z);
      doorGroup.rotation.y = portalRotY;

      if (portalStyle === "manhole") {
        const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.68, 0.72, 0.08, 18), s.hazardYellowMat);
        ring.position.set(0, 0.04, 0);
        const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.56, 0.56, 0.1, 18), s.fanBodyMat);
        lid.position.set(0, 0.05, 0);
        doorGroup.add(ring, lid);
      } else if (portalStyle === "pool_dive") {
        for (const lx of [-0.34, 0.34]) {
          const rail = new THREE.Mesh(getSharedPipeGeometry(0.032, 1.35, 8), s.rimMat);
          rail.position.set(lx, 0.68, 0);
          doorGroup.add(rail);
        }
        for (const ry of [0.35, 0.7, 1.05]) {
          const rung = new THREE.Mesh(getSharedPipeGeometry(0.024, 0.68, 8), s.rimMat);
          rung.rotation.z = Math.PI / 2;
          rung.position.set(0, ry, 0);
          doorGroup.add(rung);
        }
        const glowRing = new THREE.Mesh(new THREE.RingGeometry(0.62, 0.78, 20), s.neonColors[0]);
        glowRing.rotation.x = -Math.PI / 2;
        glowRing.position.set(0, 0.31, 0);
        doorGroup.add(glowRing);
      } else if (portalStyle === "elevator") {
        const frameOuter = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.55, 0.3), s.gantryMat);
        frameOuter.position.set(0, 1.28, 0);
        const leafLeft = new THREE.Mesh(new THREE.BoxGeometry(0.92, 2.34, 0.22), s.warehouseSteelMat);
        leafLeft.position.set(-0.48, 1.18, 0);
        const leafRight = new THREE.Mesh(new THREE.BoxGeometry(0.92, 2.34, 0.22), s.warehouseSteelMat);
        leafRight.position.set(0.48, 1.18, 0);
        const callBtn = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.28, 0.08), s.warningLedMat);
        callBtn.position.set(1.22, 1.15, 0.14);
        const tgtId = item.context?.targetLevelId;
        const badge = new THREE.Mesh(
          new THREE.BoxGeometry(1.15, 0.3, 0.26),
          tgtId && s.doorLabelMats[tgtId] ? s.doorLabelMats[tgtId] : s.stairsSignMat
        );
        badge.position.set(0, 2.66, 0);
        doorGroup.add(frameOuter, leafLeft, leafRight, callBtn, badge);
      } else if (portalStyle === "noren") {
        for (const px of [-0.82, 0.82]) {
          const post = new THREE.Mesh(new THREE.BoxGeometry(0.16, 2.45, 0.24), s.woodMat);
          post.position.set(px, 1.22, 0);
          doorGroup.add(post);
        }
        const beam = new THREE.Mesh(new THREE.BoxGeometry(1.86, 0.2, 0.26), s.woodMat);
        beam.position.set(0, 2.38, 0);
        const noren = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.92, 0.05), s.l178eNorenMat);
        noren.position.set(0, 1.82, 0.04);
        doorGroup.add(beam, noren);
      } else if (portalStyle === "shoji_entrance") {
        const frameOuter = new THREE.Mesh(new THREE.BoxGeometry(1.72, 2.4, 0.24), s.woodMat);
        frameOuter.position.set(0, 1.2, 0);
        const shojiLeaf = new THREE.Mesh(new THREE.BoxGeometry(1.48, 2.22, 0.12), s.l178eAndonPaperMat);
        shojiLeaf.position.set(0, 1.12, 0);
        const tgtId = item.context?.targetLevelId;
        const badge = new THREE.Mesh(
          new THREE.BoxGeometry(0.98, 0.3, 0.24),
          tgtId && s.doorLabelMats[tgtId] ? s.doorLabelMats[tgtId] : s.woodMat
        );
        badge.position.set(0, 2.54, 0);
        doorGroup.add(frameOuter, shojiLeaf, badge);
      } else if (portalStyle === "l188_open_window") {
        // Photorealistic glowing Level-0 hotel window portal integrated seamlessly without an arcade sign badge
        const pane = new THREE.Mesh(new THREE.BoxGeometry(1.76, 1.44, 0.12), s.l188LitWarmMat);
        pane.position.set(0, 1.45, 0);
        doorGroup.add(pane);
        for (const yOff of [-0.75, 0.75]) {
          const bar = new THREE.Mesh(new THREE.BoxGeometry(1.94, 0.08, 0.22), s.l188WindowFrameMat);
          bar.position.set(0, 1.45 + yOff, 0);
          doorGroup.add(bar);
        }
        for (const xOff of [-0.92, 0.92]) {
          const bar = new THREE.Mesh(new THREE.BoxGeometry(0.10, 1.44, 0.22), s.l188WindowFrameMat);
          bar.position.set(xOff, 1.45, 0);
          doorGroup.add(bar);
        }
      } else if (portalStyle === "revolving_door") {
        // Commercial architectural 4-wing revolving door: twin curved drum enclosure walls with OPEN walkable front/back throats, framed glass wings, push-bars, flush threshold ring, canopy downlights & motion sensors
        const clearGlassMat = new THREE.MeshPhysicalMaterial({
          color: 0xccdbde,
          roughness: 0.02,
          metalness: 0.28,
          reflectivity: 1.0,
          clearcoat: 1.0,
          clearcoatRoughness: 0.02,
          transparent: true,
          opacity: 0.24,
          envMapIntensity: 4.2,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        const frostBandMat = new THREE.MeshStandardMaterial({ color: 0xe6e8ec, transparent: true, opacity: 0.28, roughness: 0.65, depthWrite: false, side: THREE.DoubleSide });
        const brushMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1f, roughness: 0.96, metalness: 0.02 });
        const rDrum = 1.28;
        const doorH = 2.44;
        // Tight soft contact AO + flush circular threshold ring & walk-off mat (ALL strictly ABOVE y=0.014 marble floor!)
        const rdAo = new THREE.Mesh(SHARED_GEOS.plane, s.l3999ContactAoMat);
        rdAo.rotation.x = -Math.PI / 2;
        rdAo.position.set(0, 0.016, 0);
        rdAo.scale.set(2.86, 2.86, 1);
        // Flush low-profile stainless circular threshold ring, radial grating disc & ribbed architectural entrance walk-off mat!
        const grateC = document.createElement("canvas");
        grateC.width = 256; grateC.height = 256;
        const grCtx = grateC.getContext("2d");
        grCtx.fillStyle = "#2b2e36"; grCtx.fillRect(0, 0, 256, 256);
        grCtx.strokeStyle = "#8b93a0"; grCtx.lineWidth = 3;
        for (let a = 0; a < 36; a++) {
          const ang = (a / 36) * Math.PI * 2;
          grCtx.beginPath();
          grCtx.moveTo(128 + Math.cos(ang) * 28, 128 + Math.sin(ang) * 28);
          grCtx.lineTo(128 + Math.cos(ang) * 124, 128 + Math.sin(ang) * 124);
          grCtx.stroke();
        }
        const grateTex = new THREE.CanvasTexture(grateC);
        grateTex.colorSpace = THREE.SRGBColorSpace;
        const floorOuterRing = new THREE.Mesh(new THREE.CylinderGeometry(rDrum + 0.08, rDrum + 0.08, 0.012, 64), s.rimMat);
        floorOuterRing.position.set(0, 0.020, 0);
        const floorInnerRing = new THREE.Mesh(new THREE.CylinderGeometry(rDrum - 0.04, rDrum - 0.04, 0.014, 64), new THREE.MeshStandardMaterial({ map: grateTex, roughness: 0.56, metalness: 0.42 }));
        floorInnerRing.position.set(0, 0.021, 0);
        // Curved arc-cut wide-ribbed commercial entrance mat (broad soft-bevel bars — ZERO moire aliasing!)
        const matC = document.createElement("canvas");
        matC.width = 512; matC.height = 256;
        const mCtx = matC.getContext("2d");
        mCtx.fillStyle = "#2c2f38"; mCtx.fillRect(0, 0, 512, 256);
        for (let y = 0; y < 256; y += 24) {
          const mg = mCtx.createLinearGradient(0, y, 0, y + 24);
          mg.addColorStop(0.0, "#24272f");
          mg.addColorStop(0.2, "#464c5a");
          mg.addColorStop(0.65, "#3a3f4a");
          mg.addColorStop(1.0, "#20232a");
          mCtx.fillStyle = mg;
          mCtx.fillRect(0, y, 512, 24);
        }
        const matTex = new THREE.CanvasTexture(matC);
        matTex.colorSpace = THREE.SRGBColorSpace;
        matTex.wrapS = THREE.RepeatWrapping; matTex.wrapT = THREE.RepeatWrapping;
        matTex.repeat.set(1.0, 1.2);
        matTex.anisotropy = 8;
        const apronShape = new THREE.Shape();
        const mHalfW = rDrum * 0.96;
        const mOuterZ = rDrum + 1.14;
        const rCut = rDrum + 0.07;
        const zCutEdge = Math.sqrt(Math.max(0.01, rCut * rCut - mHalfW * mHalfW));
        apronShape.moveTo(-mHalfW, mOuterZ);
        apronShape.lineTo(mHalfW, mOuterZ);
        apronShape.lineTo(mHalfW, zCutEdge);
        apronShape.absarc(0, 0, rCut, Math.atan2(zCutEdge, mHalfW), Math.atan2(zCutEdge, -mHalfW), false);
        apronShape.closePath();
        const apronGeo = new THREE.ExtrudeGeometry(apronShape, { depth: 0.010, bevelEnabled: true, bevelThickness: 0.002, bevelSize: 0.012, bevelSegments: 2 });
        apronGeo.rotateX(Math.PI / 2);
        const walkOffMat = new THREE.Mesh(apronGeo, new THREE.MeshStandardMaterial({ map: matTex, roughness: 0.90, metalness: 0.08 }));
        walkOffMat.position.set(0, 0.025, 0);
        const matTrimGeo = new THREE.ExtrudeGeometry(apronShape, { depth: 0.007, bevelEnabled: true, bevelThickness: 0.002, bevelSize: 0.024, bevelSegments: 3 });
        matTrimGeo.rotateX(Math.PI / 2);
        const matFrameMat = new THREE.MeshStandardMaterial({ color: 0x8d939e, roughness: 0.34, metalness: 0.78 });
        const matFrame = new THREE.Mesh(matTrimGeo, matFrameMat);
        matFrame.position.set(0, 0.021, 0);
        const matAo = new THREE.Mesh(SHARED_GEOS.plane, s.l3999ContactAoMat);
        matAo.rotation.x = -Math.PI / 2;
        matAo.position.set(0, 0.016, rDrum + 0.58);
        matAo.scale.set(rDrum * 2.28, 1.56, 1);
        doorGroup.add(rdAo, matAo, floorOuterRing, floorInnerRing, matFrame, walkOffMat);
        // Real raised brushed aluminum radial ribs gleaming across the revolving turntable floor grating
        for (let ri = 0; ri < 12; ri++) {
          const rAng = (ri / 12) * Math.PI * 2;
          const rib = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.005, (rDrum - 0.18) * 2), s.rimMat);
          rib.position.set(0, 0.029, 0);
          rib.rotation.y = rAng;
          doorGroup.add(rib);
        }
        // Curved fixed side drum enclosure walls (East & West arcs ONLY — front & back entry throats stay OPEN!)
        const arcLen = Math.PI * 0.56;
        for (const arcCenter of [0, Math.PI]) {
          const thetaStart = arcCenter - arcLen * 0.5 + Math.PI * 0.5;
          const wallArc = new THREE.Mesh(new THREE.CylinderGeometry(rDrum, rDrum, doorH - 0.24, 24, 1, true, thetaStart, arcLen), clearGlassMat);
          wallArc.position.set(0, 0.18 + (doorH - 0.24) * 0.5, 0);
          const kickArc = new THREE.Mesh(new THREE.CylinderGeometry(rDrum + 0.010, rDrum + 0.010, 0.20, 28, 1, true, thetaStart, arcLen), s.l3999MullionMat);
          kickArc.position.set(0, 0.10, 0);
          const topArc = new THREE.Mesh(new THREE.CylinderGeometry(rDrum + 0.008, rDrum + 0.008, 0.10, 24, 1, true, thetaStart, arcLen), s.l3999MullionMat);
          topArc.position.set(0, doorH - 0.05, 0);
          const frostArc = new THREE.Mesh(new THREE.CylinderGeometry(rDrum + 0.005, rDrum + 0.005, 0.075, 24, 1, true, thetaStart, arcLen), frostBandMat);
          frostArc.position.set(0, 1.24, 0);
          doorGroup.add(wallArc, kickArc, topArc, frostArc);
          // Vertical bronze end stiles framing open entry throats
          for (const sideS of [-1, 1]) {
            const ang = arcCenter + sideS * (arcLen * 0.5);
            const stile = new THREE.Mesh(new THREE.BoxGeometry(0.065, doorH, 0.065), s.l3999MullionMat);
            stile.position.set(Math.cos(ang) * rDrum, doorH * 0.5, Math.sin(ang) * rDrum);
            stile.rotation.y = -ang;
            doorGroup.add(stile);
          }
        }
        // Central machined rotating hub column with upper/lower bearing flanges
        const hubCol = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, doorH, 20), s.l3999MullionMat);
        hubCol.position.set(0, doorH * 0.5, 0);
        for (const fy of [0.05, 0.24, doorH - 0.06]) {
          const flange = new THREE.Mesh(new THREE.CylinderGeometry(0.145, 0.145, 0.05, 20), s.rimMat);
          flange.position.set(0, fy, 0);
          doorGroup.add(flange);
        }
        doorGroup.add(hubCol);
        // 4 fully-framed rotating glass door wings with tall kickrails, stiles, horizontal push-bars, frost line & weather brush seals
        const wingLen = rDrum - 0.15;
        for (let wIdx = 0; wIdx < 4; wIdx += 1) {
          const ang = (wIdx * Math.PI) / 2 + Math.PI * 0.25;
          const wGrp = new THREE.Group();
          wGrp.rotation.y = ang;
          const pane = new THREE.Mesh(new THREE.BoxGeometry(wingLen - 0.09, doorH - 0.34, 0.022), clearGlassMat);
          pane.position.set(0.11 + wingLen * 0.5, 0.22 + (doorH - 0.34) * 0.5, 0);
          const kickRail = new THREE.Mesh(new THREE.BoxGeometry(wingLen, 0.22, 0.044), s.l3999MullionMat);
          kickRail.position.set(0.11 + wingLen * 0.5, 0.12, 0);
          const sweepBrush = new THREE.Mesh(new THREE.BoxGeometry(wingLen + 0.04, 0.022, 0.024), brushMat);
          sweepBrush.position.set(0.11 + wingLen * 0.5, 0.016, 0);
          const topRail = new THREE.Mesh(new THREE.BoxGeometry(wingLen, 0.10, 0.044), s.l3999MullionMat);
          topRail.position.set(0.11 + wingLen * 0.5, doorH - 0.07, 0);
          const outerStile = new THREE.Mesh(new THREE.BoxGeometry(0.055, doorH - 0.02, 0.044), s.l3999MullionMat);
          outerStile.position.set(rDrum - 0.06, doorH * 0.5 + 0.01, 0);
          const innerStile = new THREE.Mesh(new THREE.BoxGeometry(0.050, doorH - 0.02, 0.044), s.l3999MullionMat);
          innerStile.position.set(0.135, doorH * 0.5 + 0.01, 0);
          const pushBar = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, wingLen - 0.18, 10), s.rimMat);
          pushBar.rotation.z = Math.PI / 2;
          pushBar.position.set(0.11 + wingLen * 0.5, 0.98, 0.048);
          const pushBarB = pushBar.clone();
          pushBarB.position.z = -0.048;
          for (const fx of [0.16, rDrum - 0.08]) {
            for (const fz of [-0.036, 0.036]) {
              const brk = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.032, 8), s.rimMat);
              brk.rotation.x = Math.PI / 2;
              brk.position.set(fx, 0.98, fz);
              wGrp.add(brk);
            }
          }
          const frost = new THREE.Mesh(new THREE.BoxGeometry(wingLen - 0.12, 0.022, 0.028), frostBandMat);
          frost.position.set(0.11 + wingLen * 0.5, 1.06, 0);
          const frost2 = new THREE.Mesh(new THREE.BoxGeometry(wingLen - 0.12, 0.022, 0.028), frostBandMat);
          frost2.position.set(0.11 + wingLen * 0.5, 1.44, 0);
          const brush = new THREE.Mesh(new THREE.BoxGeometry(0.022, doorH - 0.04, 0.016), brushMat);
          brush.position.set(rDrum - 0.022, doorH * 0.5 + 0.01, 0);
          wGrp.add(pane, kickRail, sweepBrush, topRail, outerStile, innerStile, pushBar, pushBarB, frost, frost2, brush);
          doorGroup.add(wGrp);
        }
        // Refined 64-seg satin bronze canopy with panel seam reveals tying flush to y=2.86 curtain wall transom header!
        const cap = new THREE.Mesh(new THREE.CylinderGeometry(rDrum + 0.09, rDrum + 0.09, 0.38, 64), s.l3999MullionMat);
        cap.position.set(0, doorH + 0.19, 0);
        cap.castShadow = true;
        const capBotTrim = new THREE.Mesh(new THREE.CylinderGeometry(rDrum + 0.11, rDrum + 0.11, 0.036, 64), s.rimMat);
        capBotTrim.position.set(0, doorH + 0.018, 0);
        const capMidSeam = new THREE.Mesh(new THREE.CylinderGeometry(rDrum + 0.095, rDrum + 0.095, 0.004, 64), brushMat);
        capMidSeam.position.set(0, doorH + 0.19, 0);
        const capTopTrim = new THREE.Mesh(new THREE.CylinderGeometry(rDrum + 0.11, rDrum + 0.11, 0.036, 64), s.rimMat);
        capTopTrim.position.set(0, doorH + 0.365, 0);
        const soffitDisc = new THREE.Mesh(
          new THREE.CircleGeometry(rDrum - 0.02, 64),
          new THREE.MeshStandardMaterial({ color: 0xd8d5dc, roughness: 0.65, metalness: 0.08, emissive: 0x26242a, emissiveIntensity: 0.35 })
        );
        soffitDisc.rotation.x = Math.PI / 2;
        soffitDisc.position.set(0, doorH - 0.005, 0);
        doorGroup.add(cap, capBotTrim, capMidSeam, capTopTrim, soffitDisc);
        // Hairline vertical architectural panel seams on outer drum fascia (60° spacing)
        for (let si = 0; si < 6; si++) {
          const sa = (si / 6) * Math.PI * 2;
          const vSeam = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.34, 0.012), brushMat);
          vSeam.position.set(Math.sin(sa) * (rDrum + 0.092), doorH + 0.19, Math.cos(sa) * (rDrum + 0.092));
          vSeam.rotation.y = sa;
          doorGroup.add(vSeam);
        }
        // 4 subtle recessed warm interior canopy downlight discs with aluminum baffle rings + balanced interior PointLight!
        const rdLight = new THREE.PointLight(0xffeed4, 1.55, 4.0, 2);
        rdLight.position.set(0, doorH - 0.16, 0);
        doorGroup.add(rdLight);
        const dlLensMat = new THREE.MeshBasicMaterial({ color: 0xeadbc4 });
        for (let dl = 0; dl < 4; dl++) {
          const da = (dl * Math.PI) / 2 + Math.PI * 0.25;
          const dlBaffle = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.062, 0.022, 20), s.l3999BaffleDarkMat);
          dlBaffle.position.set(Math.cos(da) * 0.72, doorH - 0.008, Math.sin(da) * 0.72);
          const dlRing = new THREE.Mesh(new THREE.RingGeometry(0.062, 0.088, 22), s.rimMat);
          dlRing.rotation.x = Math.PI / 2;
          dlRing.position.set(Math.cos(da) * 0.72, doorH - 0.014, Math.sin(da) * 0.72);
          const dlMesh = new THREE.Mesh(new THREE.CircleGeometry(0.056, 20), dlLensMat);
          dlMesh.rotation.x = Math.PI / 2;
          dlMesh.position.set(Math.cos(da) * 0.72, doorH - 0.011, Math.sin(da) * 0.72);
          doorGroup.add(dlBaffle, dlRing, dlMesh);
        }
        // Clean vestibule side jambs seated dead-flush into curtain wall tying directly into canopy perimeter
        for (const sxJ of [-(rDrum + 0.08), rDrum + 0.08]) {
          const jamb = new THREE.Mesh(new THREE.BoxGeometry(0.14, doorH + 0.42, 0.28), s.l3999MullionMat);
          jamb.position.set(sxJ, (doorH + 0.42) * 0.5, -0.02);
          doorGroup.add(jamb);
        }
        const transomBar = new THREE.Mesh(new THREE.BoxGeometry((rDrum + 0.16) * 2, 0.18, 0.30), s.l3999MullionMat);
        transomBar.position.set(0, doorH + 0.42, -0.02);
        doorGroup.add(transomBar);
        // Ultra-crisp 512x128 commercial backlit EXIT plaque enlarged cleanly for distance readability
        const rdExitC = document.createElement("canvas");
        rdExitC.width = 512; rdExitC.height = 128;
        const rex = rdExitC.getContext("2d");
        rex.fillStyle = "#161920"; rex.fillRect(0, 0, 512, 128);
        rex.strokeStyle = "rgba(218,242,252,0.58)"; rex.lineWidth = 6; rex.strokeRect(8, 8, 496, 112);
        rex.fillStyle = "#f4fcff"; rex.font = "700 84px sans-serif"; rex.textAlign = "center";
        rex.fillText("EXIT", 256, 94);
        const rdExitTex = new THREE.CanvasTexture(rdExitC);
        rdExitTex.colorSpace = THREE.SRGBColorSpace;
        rdExitTex.anisotropy = 8;
        const rdExitMesh = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.118, 0.044), s.l3999MullionMat);
        rdExitMesh.position.set(0, doorH + 0.258, rDrum + 0.114);
        const rdExitRim = new THREE.Mesh(new THREE.BoxGeometry(0.41, 0.098, 0.014), s.rimMat);
        rdExitRim.position.set(0, doorH + 0.258, rDrum + 0.132);
        const rdExitFace = new THREE.Mesh(new THREE.PlaneGeometry(0.39, 0.088), new THREE.MeshBasicMaterial({ map: rdExitTex }));
        rdExitFace.position.set(0, doorH + 0.258, rDrum + 0.140);
        doorGroup.add(rdExitMesh, rdExitRim, rdExitFace);
        // Solid offset brushed-bezel motion sensor pods on front & back canopies (ZERO cylinder overlap / ZERO z-fighting!)
        const sensorLensMat = new THREE.MeshPhysicalMaterial({ color: 0x11131a, roughness: 0.06, metalness: 0.25, clearcoat: 1.0, clearcoatRoughness: 0.04 });
        for (const szS of [-1, 1]) {
          const sHousing = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.068, 0.056), s.rimMat);
          sHousing.position.set(0, doorH + 0.115, szS * (rDrum + 0.112));
          const sLens = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.044, 0.016), sensorLensMat);
          sLens.position.set(0, doorH + 0.115, szS * (rDrum + 0.138));
          doorGroup.add(sHousing, sLens);
        }
      } else if (portalStyle === "corridor_arch") {
        const isMagenta = item.context?.targetLevelId === "level_3999";
        const archMat = isMagenta ? s.l37MagentaArchMat : s.tileL37Mat;
        for (const px of [-0.95, 0.95]) {
          const pier = new THREE.Mesh(new THREE.BoxGeometry(0.32, 2.45, 0.32), archMat);
          pier.position.set(px, 1.22, 0);
          doorGroup.add(pier);
        }
        const lintel = new THREE.Mesh(new THREE.BoxGeometry(2.22, 0.36, 0.34), archMat);
        lintel.position.set(0, 2.63, 0);
        const tgtId = item.context?.targetLevelId;
        const badge = new THREE.Mesh(
          new THREE.BoxGeometry(1.04, 0.3, 0.36),
          tgtId && s.doorLabelMats[tgtId] ? s.doorLabelMats[tgtId] : s.lore37SignMat
        );
        badge.position.set(0, 2.9, 0);
        doorGroup.add(lintel, badge);
      } else {
        const frameOuter = new THREE.Mesh(new THREE.BoxGeometry(1.48, 2.48, 0.28), s.gantryMat);
        frameOuter.position.set(0, 1.24, 0);
        doorGroup.add(frameOuter);

        const tgtId = item.context?.targetLevelId;
        const leafMat =
          portalStyle === "tile_door"
            ? s.tileL37Mat
            : portalStyle === "wood_door"
            ? s.woodMat
            : item.type === "HUB_LEVEL_DOOR" && tgtId && s.hubDoorLeafMats[tgtId]
            ? s.hubDoorLeafMats[tgtId]
            : mats.door;
        const dMesh = new THREE.Mesh(new THREE.BoxGeometry(1.28, 2.34, 0.22), leafMat);
        dMesh.position.set(0, 1.18, 0);
        dMesh.castShadow = true;
        doorGroup.add(dMesh);

        const handle = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.05, 0.34), s.brassMat);
        handle.position.set(0.42, 1.05, 0);
        doorGroup.add(handle);

        const plaqueMat =
          tgtId && s.doorLabelMats[tgtId]
            ? s.doorLabelMats[tgtId]
            : item.type === "EXIT_DOOR"
            ? s.fireExitSignMat
            : getSharedTintMat(
                s,
                item.context?.doorTint ||
                  (item.type === "HUB_DOOR_B" ? 0x4ea8de : item.type === "HUB_DOOR_A" ? 0xf4a261 : 0xd4a259)
              );
        const badge = new THREE.Mesh(new THREE.BoxGeometry(0.98, 0.32, 0.26), plaqueMat);
        badge.position.set(0, 2.58, 0);
        doorGroup.add(badge);
      }

      group.add(doorGroup);
    } else if (item.type === "KEY_PICKUP") {
      if (!state.hasLevelKey) {
        const crate = new THREE.Mesh(getSharedBoxGeo(0.74, 0.72, 0.68, 1.5), s.warehouseSteelMat);
        crate.position.set(item.x, 0.36, item.z);
        crate.castShadow = true;
        crate.receiveShadow = true;
        group.add(crate);

        // Grounded Object 2 Level Key resting flat on top of industrial crate (flashlight-glinting tag)
        const keyGrp = new THREE.Group();
        keyGrp.position.set(item.x, 0.745, item.z);
        keyGrp.rotation.set(Math.PI / 2, 0, 0.48);
        keyGrp.userData = { isKeyPickup: true };
        const bow = new THREE.Mesh(new THREE.TorusGeometry(0.10, 0.022, 8, 16), s.brassMat);
        bow.position.set(-0.14, 0, 0);
        const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.32, 8), s.brassMat);
        shaft.rotation.z = Math.PI / 2;
        shaft.position.set(0.11, 0, 0);
        const tag = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.065, 0.022), s.rimMat);
        tag.position.set(-0.14, -0.09, 0);
        keyGrp.add(bow, shaft, tag);
        for (const tx of [0.15, 0.20, 0.25]) {
          const tooth = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.06, 0.022), s.brassMat);
          tooth.position.set(tx, -0.035, 0);
          keyGrp.add(tooth);
        }
        group.add(keyGrp);
        keyPickupMeshes.push(keyGrp);

        const glint = new THREE.Sprite(s.keyGlintMat);
        glint.position.set(item.x, 0.80, item.z);
        glint.scale.set(0.45, 0.45, 1);
        glint.userData = { isKeyGlint: true };
        group.add(glint);
        keyGlintSprites.push(glint);
      }
    }
  }

  // Per-Level Ceiling Light Fixtures & Halos (Batched meshes + shared halo SpriteMaterial + pooled PointLights)
  const haloMat = getSharedHaloMat(s, chunkData.levelId);

  for (const lt of chunkData.lights) {
    const ry = lt.rotY || 0;
    const bulbMat =
      lt.subZone === "warehouse"
        ? s.warehouseLightMat
        : lt.subZone === "maintenance"
          ? s.maintLightMat
          : mats.ceilingEmissiveMat;
    if (chunkData.levelId === "manila_room") {
      const ltGrp = new THREE.Group();
      ltGrp.position.set(lt.x, lt.y, lt.z);
      const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 0.06, 16), s.brassMat);
      collar.position.set(0, 0.06, 0);
      const dome = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.34, 0.14, 16), bulbMat);
      ltGrp.add(collar, dome);
      group.add(ltGrp);
    } else if (chunkData.levelId === "level_1") {
      batch.add(SHARED_GEOS.box, s.gantryMat, { x: lt.x, y: lt.y + 0.04, z: lt.z, ry, sx: 2.2, sy: 0.07, sz: 0.16 });
      batch.add(getSharedPipeGeometry(0.032, 2.1, 8), bulbMat, { x: lt.x, y: lt.y, z: lt.z, ry, rz: Math.PI / 2 });
    } else if (chunkData.levelId === "the_hub") {
      batch.add(SHARED_GEOS.box, s.gantryMat, { x: lt.x, y: lt.y + 0.04, z: lt.z, ry, sx: 0.46, sy: 0.1, sz: 0.46 });
      batch.add(SHARED_GEOS.box, bulbMat, { x: lt.x, y: lt.y, z: lt.z, ry, sx: 0.36, sy: 0.12, sz: 0.36 });
    } else if (chunkData.levelId === "level_2") {
      // Caged industrial bulkhead ceiling lamp
      batch.add(SHARED_GEOS.box, s.gantryMat, { x: lt.x, y: lt.y + 0.04, z: lt.z, ry, sx: 0.48, sy: 0.08, sz: 0.28 });
      batch.add(SHARED_GEOS.box, bulbMat, { x: lt.x, y: lt.y - 0.01, z: lt.z, ry, sx: 0.34, sy: 0.10, sz: 0.18 });
      for (const gx of [-0.14, 0, 0.14]) {
        batch.add(SHARED_GEOS.box, s.warehouseSteelMat, {
          x: lt.x + gx,
          y: lt.y - 0.04,
          z: lt.z,
          ry,
          sx: 0.025,
          sy: 0.11,
          sz: 0.22,
        });
      }
    } else if (chunkData.levelId === "level_3") {
      batch.add(SHARED_GEOS.box, s.gantryMat, { x: lt.x, y: lt.y + 0.03, z: lt.z, ry, sx: 1.4, sy: 0.08, sz: 0.22 });
      batch.add(SHARED_GEOS.box, bulbMat, { x: lt.x, y: lt.y - 0.02, z: lt.z, ry, sx: 1.25, sy: 0.08, sz: 0.14 });
    } else if (chunkData.levelId === "level_4") {
      // Flush suspended T-bar fluorescent troffer (thin pale silver trim matching drop ceiling)
      batch.add(SHARED_GEOS.box, s.l4DoorFrameMat, { x: lt.x, y: lt.y + 0.02, z: lt.z, ry, sx: 1.24, sy: 0.03, sz: 0.64 });
      batch.add(SHARED_GEOS.box, s.l4WhitePillarMat, { x: lt.x, y: lt.y + 0.012, z: lt.z, ry, sx: 1.19, sy: 0.025, sz: 0.59 });
      batch.add(SHARED_GEOS.box, s.maintLightMat, { x: lt.x, y: lt.y + 0.004, z: lt.z, ry, sx: 1.14, sy: 0.022, sz: 0.52 });
    } else if (chunkData.levelId === "level_37") {
      // Flush recessed skylight coffer anchored cleanly into the white-tiled ceiling slab
      for (const [fx, fz, fw, fd] of [
        [0, -1.14, 2.48, 0.2],
        [0, 1.14, 2.48, 0.2],
        [-1.14, 0, 0.2, 2.08],
        [1.14, 0, 0.2, 2.08],
      ]) {
        batch.add(getSharedBoxGeo(fw, 0.24, fd, 1.5), s.tileL37Mat, {
          x: lt.x + fx,
          y: lt.y - 0.04,
          z: lt.z + fz,
        });
      }
      batch.add(SHARED_GEOS.box, s.l37SkylightMat, { x: lt.x, y: lt.y + 0.02, z: lt.z, ry, sx: 2.1, sy: 0.06, sz: 2.1 });
    } else if (chunkData.levelId === "level_178_eta") {
      // Wikidot Photos 1 & 2 hanging paper lanterns suspended on cords from cedar ceiling
      batch.add(getSharedPipeGeometry(0.015, 0.46, 6), s.gantryMat, { x: lt.x, y: lt.y - 0.23, z: lt.z });
      if (lt.lanternStyle === "round") {
        batch.add(getSharedPipeGeometry(0.28, 0.2, 14), s.l178eLanternWarmMat, { x: lt.x, y: lt.y - 0.48, z: lt.z });
        batch.add(getSharedPipeGeometry(0.14, 0.24, 14), s.gantryMat, { x: lt.x, y: lt.y - 0.48, z: lt.z });
      } else {
        batch.add(getSharedPipeGeometry(0.22, 0.3, 6), s.l178eAndonPaperMat, { x: lt.x, y: lt.y - 0.5, z: lt.z });
        batch.add(getSharedPipeGeometry(0.24, 0.04, 6), s.woodMat, { x: lt.x, y: lt.y - 0.34, z: lt.z });
        batch.add(getSharedPipeGeometry(0.24, 0.04, 6), s.woodMat, { x: lt.x, y: lt.y - 0.66, z: lt.z });
      }
    } else if (chunkData.levelId === "level_188") {
      batch.add(SHARED_GEOS.box, s.l188WindowFrameMat, { x: lt.x, y: lt.y + 0.02, z: lt.z, ry, sx: 0.48, sy: 0.06, sz: 0.48 });
      batch.add(SHARED_GEOS.box, s.l188LitWhiteMat, { x: lt.x, y: lt.y - 0.01, z: lt.z, ry, sx: 0.36, sy: 0.05, sz: 0.36 });
    } else if (chunkData.levelId === "level_3999") {
      if (lt.panelColor === "pink" || lt.panelColor === "cyan") {
        const panelMat = lt.panelColor === "pink" ? s.l3999PinkLightMat : s.l3999CyanLightMat;
        batch.add(SHARED_GEOS.box, s.l4WhitePillarMat, { x: lt.x, y: lt.y + 0.02, z: lt.z, sx: 1.52, sy: 0.06, sz: 1.52 });
        batch.add(SHARED_GEOS.box, panelMat, { x: lt.x, y: lt.y - 0.01, z: lt.z, sx: 1.38, sy: 0.05, sz: 1.38 });
      } else if (!(lt.z >= 5.0 && lt.z <= 7.0)) {
        // Real 3D recessed architectural downlight + periodic ceiling HVAC diffuser grille (eliminates plain flat grid!)
        batch.add(getSharedPipeGeometry(0.26, 0.05, 18), s.l3999SoffitWallMat, { x: lt.x, y: lt.y + 0.015, z: lt.z });
        batch.add(getSharedPipeGeometry(0.20, 0.06, 18), s.l3999BaffleDarkMat, { x: lt.x, y: lt.y + 0.005, z: lt.z });
        batch.add(getSharedPipeGeometry(0.155, 0.03, 18), s.l3999DownlightLensMat, { x: lt.x, y: lt.y - 0.008, z: lt.z });
        if (Math.round(lt.x) % 2 === 0 && lt.z < 16.0) {
          // Satin white bezel + recessed plenum + 3 crisp aluminum louver slats (no flat black square!)
          batch.add(getSharedBoxGeo(0.76, 0.032, 0.76, 1.0), s.l3999SoffitWallMat, { x: lt.x + 1.8, y: lt.y + 0.015, z: lt.z });
          batch.add(getSharedBoxGeo(0.62, 0.026, 0.62, 1.0), s.l3999BaffleDarkMat, { x: lt.x + 1.8, y: lt.y + 0.01, z: lt.z });
          for (const slZ of [-0.18, 0.0, 0.18]) {
            batch.add(getSharedBoxGeo(0.58, 0.022, 0.04, 1.0), s.rimMat, { x: lt.x + 1.8, y: lt.y - 0.002, z: lt.z + slZ });
          }
        }
      } else {
        continue;
      }
    } else {
      // level_0 flush acoustic troffer
      batch.add(SHARED_GEOS.box, s.outletMat, { x: lt.x, y: lt.y + 0.02, z: lt.z, ry, sx: 1.22, sy: 0.04, sz: 0.6 });
      batch.add(SHARED_GEOS.box, bulbMat, { x: lt.x, y: lt.y, z: lt.z, ry, sx: 1.14, sy: 0.05, sz: 0.52 });
    }

    const halo = new THREE.Sprite(haloMat);
    halo.position.set(lt.x, lt.y - 0.16, lt.z);
    const haloScale =
      chunkData.levelId === "the_hub"
        ? 3.4
        : chunkData.levelId === "level_3999"
        ? 1.55
        : chunkData.levelId === "manila_room" || chunkData.levelId === "level_37"
        ? 2.8
        : chunkData.levelId === "level_2"
        ? 1.6
        : 2.1;
    halo.scale.set(haloScale, haloScale, 1);
    group.add(halo);
  }

  batch.flushTo(group);
  scene.add(group);
  chunkMeshes.set(chunkData.key, group);
  if (chunkData.levelId === "level_3999" || chunkData.levelId === "level_37") {
    renderer.shadowMap.needsUpdate = true;
  }
}

const chunkManager = new ChunkManager({
  levelId: state.currentLevelId,
  worldSeed: state.worldSeed,
  loadRadius: 1,
  unloadRadius: 2,
  enableNonEuclidean: ENABLE_L0_NON_EUCLIDEAN_SHIFT,
  onChunkLoad: (chunkData) => buildChunkGroup(chunkData),
  onChunkUnload: (chunkData) => {
    const group = chunkMeshes.get(chunkData.key);
    if (group) {
      disposeChunkGroup(group);
      chunkMeshes.delete(chunkData.key);
    }
  },
  onChunkReload: (chunkData) => {
    const oldGroup = chunkMeshes.get(chunkData.key);
    if (oldGroup) {
      disposeChunkGroup(oldGroup);
      chunkMeshes.delete(chunkData.key);
    }
    buildChunkGroup(chunkData);
    updateChunkVisibility();
  },
});

function configureChunkStreamRadius(levelId) {
  const tight =
    levelId === "level_0" ||
    levelId === "level_2" ||
    levelId === "level_3" ||
    levelId === "manila_room";
  chunkManager.loadRadius = tight ? 1 : 2;
  chunkManager.unloadRadius = tight ? 2 : 3;
}

// ---------------------------------------------------------------------------
// Level Switching & HUD Updates
// ---------------------------------------------------------------------------
function updateTextureStatusHud() {
  const mats = materialCache.getMaterials(state.currentLevelId);
  const st = mats.status;
  ui.hudTexStatus.textContent =
    st.wikiLoaded > 0
      ? `AI再生成PBR (${st.wikiLoaded}/${st.total})`
      : `Canvasプロシージャル (${st.total}/${st.total})`;
}

let l3999CubeEnvTex = null;
let l3999CubeRT = null;
function updateL3999CubeEnv() {
  try {
    if (!l3999CubeRT) {
      l3999CubeRT = new THREE.WebGLCubeRenderTarget(256, {
        type: THREE.HalfFloatType,
        generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter,
      });
    }
    const cubeCam = new THREE.CubeCamera(0.5, 220, l3999CubeRT);
    // Capture REAL twilight sky, distant plaza & soft horizon gradient (elevated away from facade neon line to prevent glass/floor laser streaks!)
    cubeCam.position.set(12.0, 8.2, -26.0);
    const prevEnv = scene.environment;
    scene.environment = null;
    cubeCam.update(renderer, scene);
    const pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileCubemapShader();
    const newEnv = pmrem.fromCubemap(l3999CubeRT.texture).texture;
    pmrem.dispose();
    if (l3999CubeEnvTex && l3999CubeEnvTex !== prevEnv) l3999CubeEnvTex.dispose();
    l3999CubeEnvTex = newEnv;
    scene.environment = l3999CubeEnvTex;
    scene.environmentIntensity = 1.1;
  } catch (err) {
    console.warn("[L3999] CubeCamera env capture skipped:", err?.message || err);
  }
}

function applyLevelEnvironment(levelId) {
  const levelData = getLevelData(levelId);
  const env = levelData.environment;

  scene.background = new THREE.Color(env.fogColor);
  scene.fog = new THREE.FogExp2(env.fogColor, env.fogDensity);
  scene.environment = getLevelEnvironmentTexture(levelId);
  renderer.toneMappingExposure = env.exposure ?? 1.05;
  camera.far =
    levelId === "level_3999"
      ? 420
      : levelId === "level_11" || levelId === "level_178_eta"
      ? 155
      : levelId === "level_37" || levelId === "the_hub" || levelId === "level_1"
      ? 85
      : levelId === "level_4"
      ? 60
      : levelId === "level_3"
      ? 55
      : levelId === "level_2"
      ? 42
      : levelId === "level_0"
      ? 36
      : 32;
  camera.updateProjectionMatrix();

  if (levelId === "level_3999") {
    loadL3999Glbs();
  }
  const hasSkyDome = levelId === "level_11" || levelId === "level_178_eta" || levelId === "level_3999";
  skyDomeMesh.visible = hasSkyDome;
  if (hasSkyDome) {
    skyDomeMat.map = getSkyDomeTexture(levelId);
    skyDomeMat.needsUpdate = true;
    skyDomeMesh.rotation.y = levelId === "level_3999" ? Math.PI : 0;
    skyDomeMesh.position.set(state.player.x, state.player.feetY, state.player.z);
  }

  ambientLight.color.setHex(env.ambientColor);
  ambientLight.intensity = env.ambientIntensity;
  hemiLight.color.setHex(env.hemiSkyColor ?? env.ambientColor);
  hemiLight.groundColor.setHex(env.hemiGroundColor ?? env.fogColor);
  hemiLight.intensity = env.hemiIntensity ?? 0.28;
  if (levelId === "level_3999") {
    sunsetDirLight.color.setHex(0xffc694);
    sunsetDirLight.position.set(6, 5.4, -24);
    sunsetDirLight.target.position.set(12, 0, 12);
    sunsetDirLight.intensity = 3.25;
    sunsetDirLight.castShadow = true;
    renderer.shadowMap.needsUpdate = true;
  } else if (levelId === "level_4") {
    // Gentle cool overcast light entering from the south rain windows across repeating rooms
    sunsetDirLight.color.setHex(0xcbdad9);
    sunsetDirLight.position.set(12, 4.5, 22);
    sunsetDirLight.target.position.set(12, 0, 8);
    sunsetDirLight.intensity = 0.72;
    sunsetDirLight.castShadow = false;
  } else if (levelId === "level_37") {
    // Crisp slanted warm-cream sunlight casting stark oasis-vs-jade-shadow across white ceramic columns & spiral stairs
    sunsetDirLight.color.setHex(0xfff3d4);
    sunsetDirLight.position.set(18, 13.5, -14);
    sunsetDirLight.target.position.set(10, 0, 12);
    sunsetDirLight.intensity = 2.65;
    sunsetDirLight.castShadow = true;
    renderer.shadowMap.needsUpdate = true;
  } else {
    sunsetDirLight.intensity = 0;
    sunsetDirLight.castShadow = false;
  }

  ui.hudBadge.textContent = levelData.survivalClass.code;
  ui.hudBadge.style.borderColor = levelData.survivalClass.colorHex;
  ui.hudBadge.style.backgroundColor = `${levelData.survivalClass.colorHex}55`;
  ui.hudLevelName.textContent = levelData.name;
  ui.hudLevelSub.textContent = levelData.subtitle;
  ui.hudClassLabel.textContent = levelData.survivalClass.label;
  ui.hudMmoMode.textContent =
    levelId === "level_2"
      ? "Solo Isolated (Radio Blackout)"
      : levelData.mmoInstanceMode === "solo_isolated"
      ? "Solo Isolated (Phenomenon 15)"
      : "Shared MMO Shard Ready";
  ui.hudAttribution.innerHTML =
    `出典: <a href="${levelData.wikiUrl}" target="_blank" rel="noopener">${escapeHtml(
      levelData.wikiTitle
    )}</a> (${LICENSE_INFO.wikiName}) | License: <a href="${
      LICENSE_INFO.url
    }" target="_blank" rel="noopener">${LICENSE_INFO.name}</a>`;

  updateTextureStatusHud();
  ui.blackoutBanner.classList.add("hidden");
  smilerGroup.visible = false;
  l2SmilerGroup.visible = false;
  state.blackoutActive = false;
  state.blackoutTimer = 0;
  state.smilerCooldown = 0;
  state.rebarCooldown = 0;
  state.thermalLogCooldown = 0;
  state.dripTimer = 0;
  state.l2ClankTimer = 0;
  state.currentSubZone = null;
  state.currentAreaId = null;
  state.manilaDwellSec = 0;
  state.manilaWarnStep = 0;
  state.l2TremorTimer = 0;
  state.l2TremorActiveTimer = 0;
  state.l0ShiftTimer = 0;
  state.l0ShiftDistAccum = 0;
  state.l0ShiftLogCooldown = 0;
  state.l0LastChunkKey = "";

  for (const line of levelData.ambientLogs) {
    addLog(line);
  }
}

function triggerGlitchFlash() {
  ui.glitchFlash.classList.remove("hidden");
  ui.glitchFlash.classList.add("active");
  setTimeout(() => {
    ui.glitchFlash.classList.remove("active");
    ui.glitchFlash.classList.add("hidden");
  }, 420);
}

function switchLevel(targetLevelId, spawnPos = { x: 1.5, z: 1.5 }, reason = "", resetOpts = {}) {
  keyPickupMeshes = [];
  keyGlintSprites = [];
  ventFanRotors = [];
  steamPlumes = [];
  sparkMeshes = [];
  l11TrafficLights = [];
  l3999RosatinWindowMeshes = [];
  l3999RosatinNorthPortalMesh = null;
  l3999CloudDioramaGroup = null;
  l3999KeyFobMeshes = [];
  l3999RoomDoorMeshes = [];
  l3999ElevatorDoorMeshes = [];
  l3999ElevatorDoorAnim = 0;
  l3999NatatoriumShowerStream = null;
  l3999NatatoriumWaterMat = null;
  if (l3999NatatoriumGroup) {
    scene.remove(l3999NatatoriumGroup);
    disposeChunkGroup(l3999NatatoriumGroup);
    l3999NatatoriumGroup = null;
  }
  if (l3999RosatinUpperGroup) {
    scene.remove(l3999RosatinUpperGroup);
    disposeChunkGroup(l3999RosatinUpperGroup);
    l3999RosatinUpperGroup = null;
  }
  if (l3999MallUpperGroup) {
    scene.remove(l3999MallUpperGroup);
    disposeChunkGroup(l3999MallUpperGroup);
    l3999MallUpperGroup = null;
  }
  l3999NatPortalDoorMesh = null;
  l3999NatatoriumData = null;
  l3999NatatoriumSteamSprites = [];
  state.l3999NatatoriumActive = false;
  state.l3999NatPortalOpen = false;
  state.l3999ElevRide = null;
  state.l3999ActiveUpperZone = null;
  state.l3999CrouchCharge = 0;
  state.l3999NatatoriumArmed = false;
  state.l3999SavedMallState = null;
  state.l3999FogBlend = 0;
  state.l3999HotelBlend = 0;
  state.l3999MallFloor = 1;
  state.l3999HotelFloor = 1;
  state.l3999VendingCooldownUntil = 0;
  if (state.l3999NatatoriumRooms) state.l3999NatatoriumRooms.clear();
  if (ui.natatoriumCharge) ui.natatoriumCharge.classList.add("hidden");
  if (ui.l3999Modal) ui.l3999Modal.classList.add("hidden");
  chunkManager.reset(targetLevelId, state.worldSeed, resetOpts);
  configureChunkStreamRadius(targetLevelId);
  state.currentLevelId = targetLevelId;
  state.player.x = spawnPos.x;
  state.player.z = spawnPos.z;
  state.player.feetY = 0;
  state.player.vy = 0;
  state.player.grounded = true;
  state.player.swimming = false;
  state.player.crouching = false;
  state.player.eyeHeight = STAND_EYE_HEIGHT;
  state.player.landDip = 0;
  state.player.hazardDip = 0;
  state.player.knockbackVx = 0;
  state.player.knockbackVz = 0;
  state.player.falsePuddleCooldown = 0;
  state.player.y = STAND_EYE_HEIGHT;
  if (ui.underwaterVignette) ui.underwaterVignette.style.opacity = "0";
  audio.setUnderwater(false, 0);

  applyLevelEnvironment(targetLevelId);
  chunkManager.update(state.player.x, state.player.z);
  updateChunkVisibility();
  audio.setLevelAmbience(targetLevelId);

  if (state.currentLevelId === "level_3999") {
    state.player.yaw = 0; // face north directly across empty sunset lobby, curved neon & parking lot
    buildL3999NatatoriumSpace();
    buildL3999RosatinUpperSpace();
    refreshL3999KeyBoard();
    refreshL3999RosatinWindows();
    refreshL3999RoomDoors();
    updateL3999CubeEnv();
  }
  if (reason) {
    addLog(`>>> ${reason}`);
  }
  updateHudTelemetry();
}

const L37_WATER_SURFACE_Y = 0.28;

function getL37DeepPitAt(x, z) {
  const { cx, cz } = chunkManager.worldToChunk(x, z);
  const chunk = chunkManager.chunks.get(`level_37:${cx}:${cz}`);
  if (!chunk || !Array.isArray(chunk.props)) return null;
  for (const prop of chunk.props) {
    if (prop.kind !== "L37_DEEP_PIT") continue;
    const pitR = prop.r || 1.88;
    const shaftR = Math.max(0.5, pitR - 0.06);
    const pitDepth = prop.depth || 4.2;
    const dist = Math.hypot(x - prop.x, z - prop.z);
    if (dist < shaftR) {
      return {
        pit: prop,
        dist,
        shaftR,
        pitDepth,
        bottomY: -pitDepth + 0.14,
      };
    }
  }
  return null;
}

function getLevelGroundY(levelId, x, z, refFeetY = 0) {
  if (levelId === "the_hub") {
    const cz = Math.floor(z / CHUNK_WORLD_SIZE);
    if (cz % 2 === 0) {
      const localZ = ((z % CHUNK_WORLD_SIZE) + CHUNK_WORLD_SIZE) % CHUNK_WORLD_SIZE;
      if (localZ < 2.25 || (localZ > 9.75 && localZ < 12.0)) {
        return 0.22;
      }
    }
    return 0;
  }
  if (levelId === "level_178_eta") {
    const { cx, cz } = chunkManager.worldToChunk(x, z);
    const chunk = chunkManager.chunks.get(`level_178_eta:${cx}:${cz}`);
    if (!chunk || !Array.isArray(chunk.subZones)) return 0;
    for (const sz of chunk.subZones) {
      if (sz.kind === "step" && x >= sz.minX && x <= sz.maxX && z >= sz.minZ && z <= sz.maxZ) {
        return sz.floorY ?? -0.23;
      }
    }
    for (const sz of chunk.subZones) {
      if (
        (sz.kind === "courtyard" || sz.kind === "doma") &&
        x >= sz.minX &&
        x <= sz.maxX &&
        z >= sz.minZ &&
        z <= sz.maxZ
      ) {
        return sz.floorY ?? -0.46;
      }
    }
    return 0;
  }
  if (levelId === "level_188") {
    const { cx, cz } = chunkManager.worldToChunk(x, z);
    const chunk = chunkManager.chunks.get(`level_188:${cx}:${cz}`);
    if (!chunk || !Array.isArray(chunk.subZones)) return 0;
    const candidates = [0];
    for (const sz of chunk.subZones) {
      if (x < sz.minX || x > sz.maxX || z < sz.minZ || z > sz.maxZ) continue;
      if (sz.kind === "floor_slab" || sz.kind === "gallery_2f") {
        candidates.push(sz.floorY ?? 0);
      } else if (sz.kind === "stair_ramp") {
        const span = sz.axis === "z" ? sz.endZ - sz.startZ : sz.endX - sz.startX;
        const pos = sz.axis === "z" ? z : x;
        const start = sz.axis === "z" ? sz.startZ : sz.startX;
        const t = Math.max(0, Math.min(1, span !== 0 ? (pos - start) / span : 0));
        candidates.push((sz.startY ?? 0) + t * ((sz.endY ?? 3.2) - (sz.startY ?? 0)));
      }
    }
    const reachable = candidates.filter((y) => y <= refFeetY + 0.55);
    if (reachable.length > 0) {
      return Math.max(...reachable);
    }
    return Math.min(...candidates);
  }
  if (levelId === "level_37") {
    const deepPit = getL37DeepPitAt(x, z);
    if (deepPit) {
      return deepPit.bottomY;
    }
    const { cx, cz } = chunkManager.worldToChunk(x, z);
    const chunk = chunkManager.chunks.get(`level_37:${cx}:${cz}`);
    if (!chunk || !Array.isArray(chunk.subZones)) return 0;
    const candidates = [0];
    let inSunken = false;
    let sunkenY = 0;
    for (const sz of chunk.subZones) {
      if (sz.kind === "spiral_ramp") {
        const dx = x - sz.cx;
        const dz = z - sz.cz;
        const dist = Math.hypot(dx, dz);
        if (dist >= sz.rMin && dist <= sz.rMax) {
          let ang = Math.atan2(dz, dx);
          if (ang < 0) ang += Math.PI * 2;
          const span = sz.endAng - sz.startAng;
          const t = Math.max(0, Math.min(1, span !== 0 ? (ang - sz.startAng) / span : 0));
          candidates.push(sz.startY + t * (sz.endY - sz.startY));
        }
        continue;
      }
      if (x < sz.minX || x > sz.maxX || z < sz.minZ || z > sz.maxZ) continue;
      if (sz.kind === "floor_slab" || sz.kind === "bridge_deck") {
        candidates.push(sz.floorY ?? 0);
      } else if (sz.kind === "sunken_basin") {
        inSunken = true;
        sunkenY = Math.min(sunkenY, sz.floorY ?? -0.55);
      } else if (sz.kind === "stair_ramp") {
        const span = sz.axis === "z" ? sz.endZ - sz.startZ : sz.endX - sz.startX;
        const pos = sz.axis === "z" ? z : x;
        const start = sz.axis === "z" ? sz.startZ : sz.startX;
        const t = Math.max(0, Math.min(1, span !== 0 ? (pos - start) / span : 0));
        candidates.push((sz.startY ?? 0) + t * ((sz.endY ?? 3.0) - (sz.startY ?? 0)));
      }
    }
    if (inSunken) {
      const idx0 = candidates.indexOf(0);
      if (idx0 !== -1) candidates.splice(idx0, 1);
      candidates.push(sunkenY);
    }
    const reachable = candidates.filter((y) => y <= refFeetY + 0.55);
    if (reachable.length > 0) return Math.max(...reachable);
    return Math.min(...candidates);
  }
  if (levelId === "level_3999") {
    // Upper physical floors inside the SAME single continuous world (strictly disjoint footprints!):
    if (
      state.l3999ActiveUpperZone === "hotel" &&
      isInRosatinFootprint(x, z) &&
      refFeetY >= L3999_ROSATIN_SKY_Y - 2.0 &&
      refFeetY <= L3999_ROSATIN_SKY_Y + 8.0
    ) {
      return L3999_ROSATIN_SKY_Y;
    }
    const mallUpY = getL3999MallUpperY(state.l3999MallFloor);
    if (state.l3999ActiveUpperZone === "mall" && state.l3999MallFloor >= 2 && refFeetY >= mallUpY - 2.0) {
      return mallUpY;
    }
    // Physically connected Neon Natatorium directly south of South Plaza (world z >= 72.0 -> local lz <= 0)
    if (z >= L3999_NAT_ANCHOR_Z && l3999NatatoriumData) {
      const [lx, lz] = toNatLocal(x, z);
      // Check hollowed Hot Tub interior in room 0 (basin top y=0.10) + exact 2-step entry (pad 0.36m -> rim top 0.68m)
      const tubD = Math.hypot(lx - (-7.2), lz - (-5.5));
      if (tubD < 1.72) {
        return 0.1;
      }
      if (tubD >= 1.72 && tubD <= 2.18 && lx > -5.6 && Math.abs(lz - (-5.5)) < 0.72) {
        return 0.68;
      }
      if (tubD > 2.18 && tubD <= 2.38 && lx > -5.08 && Math.abs(lz - (-5.5)) < 0.62) {
        return 0.36;
      }
      // Match pool basin across SEAMLESS INFINITE repeating Natatorium rooms (Room 0 ends at lz=-26.0, then 28.0m pitch!)
      const rIdx = lz >= -26.0 ? 0 : Math.floor((-26.0 - lz) / 28) + 1;
      const pCenterZ = rIdx === 0 ? -14.5 : -40.0 - (rIdx - 1) * 28.0;
      if (lx >= -5.5 && lx <= 5.5 && lz >= pCenterZ - 5.0 && lz <= pCenterZ + 5.0) {
        if (Math.abs(lx) <= 2.1) {
          const rel = (pCenterZ + 5.0) - lz;
          if (rel >= 0 && rel < 0.7) return -0.22;
          if (rel >= 0.7 && rel < 1.4) return -0.44;
        }
        return -0.65;
      }
      return 0;
    }
    return 0;
  }
  return 0;
}

function toggleSpectatorMode(forceVal = null) {
  const next = typeof forceVal === "boolean" ? forceVal : !state.spectatorMode;
  state.spectatorMode = next;
  if (ui.spectatorBanner) {
    ui.spectatorBanner.classList.toggle("hidden", !next);
  }
  if (ui.hudMode) {
    ui.hudMode.textContent = next ? "SPECTATOR (自由飛行)" : "通常探索";
    ui.hudMode.className = next ? "badge-ok" : "";
  }
  if (next) {
    state.player.vy = 0;
    state.player.grounded = false;
    state.player.swimming = false;
    state.player.crouching = false;
    state.player.knockbackVx = 0;
    state.player.knockbackVz = 0;
    smilerGroup.visible = false;
    l2SmilerGroup.visible = false;
    addLog("[TEST] スペクテイターモード ON（WASD: 3D飛行 / Space: 上昇 / C・Ctrl: 下降 / Shift: 高速 / T: 解除）");
  } else {
    const groundY = getLevelGroundY(state.currentLevelId, state.player.x, state.player.z, state.player.feetY);
    const resolved = chunkManager.resolveCollision(state.player.x, state.player.z, PLAYER_RADIUS, groundY);
    state.player.x = resolved.x;
    state.player.z = resolved.z;
    state.player.feetY = groundY;
    state.player.vy = 0;
    state.player.swimming = state.currentLevelId === "level_37" && groundY < -0.15;
    state.player.grounded = !state.player.swimming;
    if (!state.player.swimming && ui.underwaterVignette) {
      ui.underwaterVignette.style.opacity = "0";
      audio.setUnderwater(false, 0);
    }
    addLog("[TEST] スペクテイターモード OFF（通常歩行へ復帰）");
  }
  updateHudTelemetry();
}

function updateHudTelemetry() {
  const { cx, cz } = chunkManager.worldToChunk(state.player.x, state.player.z);
  const distOrigin = Math.hypot(state.player.x, state.player.z);
  const l188FloorTag =
    !state.spectatorMode && state.currentLevelId === "level_188"
      ? `${Math.max(1, Math.min(5, Math.floor((state.player.feetY + 0.6) / 3.2) + 1))}F | `
      : "";
  ui.hudCoords.textContent = state.spectatorMode
    ? `X:${state.player.x.toFixed(1)}m Y:${(state.player.feetY + state.player.eyeHeight).toFixed(1)}m Z:${state.player.z.toFixed(1)}m`
    : `${l188FloorTag}X:${state.player.x.toFixed(1)}m Z:${state.player.z.toFixed(1)}m (原点距離 ${distOrigin.toFixed(0)}m)`;
  ui.hudChunk.textContent = `(${cx}, ${cz})`;
  ui.hudActiveChunks.textContent = `${chunkManager.chunks.size}`;
  ui.hudSeed.textContent = `${state.worldSeedStr} (#${state.worldSeed})`;
  ui.hudKeyStatus.textContent = state.hasLevelKey ? "Object 2 所持中" : "未所持";
  ui.hudKeyStatus.className = state.hasLevelKey ? "badge-ok" : "badge-muted";
  ui.hudFlashlight.textContent = state.flashlightOn ? "ON" : "OFF";
  if (ui.hudL3999Label && ui.hudL3999Status) {
    const is3999 = state.currentLevelId === "level_3999";
    ui.hudL3999Label.classList.toggle("hidden", !is3999);
    ui.hudL3999Status.classList.toggle("hidden", !is3999);
    if (is3999) {
      const keyTag = state.l3999HeldKey ? ` / 鍵:${state.l3999HotelFloor}${state.l3999HeldKey}` : "";
      const inNat = state.player.z >= L3999_NAT_ANCHOR_Z;
      ui.hudL3999Status.textContent = inNat
        ? `Natatorium / 約34.0℃`
        : state.player.feetY >= L3999_ROSATIN_SKY_Y - 2.0
          ? `Rosatin ${state.l3999HotelFloor}F (Cloud Sea)${keyTag}`
          : `Mall ${state.l3999MallFloor}F · Hotel ${state.l3999HotelFloor}F / 24.0℃${keyTag}`;
    }
  }

  const deg = ((-state.player.yaw * 180) / Math.PI) % 360;
  ui.compassNeedle.style.transform = `rotate(${deg}deg)`;
}

// ---------------------------------------------------------------------------
// Interaction & Noclip Handlers
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Level 3999 Unified Mall Helpers (Rosatin Sync Keys, Floors, Cloud Sea, Neon Natatorium)
// ---------------------------------------------------------------------------
function refreshL3999MallElevation() {
  // Single continuous world: parking lot NEVER drops below y=0!
  for (const [k, grp] of chunkMeshes.entries()) {
    if (k.startsWith("level_3999:")) {
      grp.position.y = 0;
    }
  }
  const fl = state.l3999MallFloor;
  if (l3999MallUpperGroup) {
    scene.remove(l3999MallUpperGroup);
    disposeChunkGroup(l3999MallUpperGroup);
    l3999MallUpperGroup = null;
  }
  if (fl >= 2 && state.currentLevelId === "level_3999") {
    const mats = materialCache.getMaterials("level_3999");
    const s = mats.shared;
    const uY = getL3999MallUpperY(fl);
    const grp = new THREE.Group();
    const b = new ChunkInstanceBatcher();
    const skyH = 5.4;
    // U-shaped panoramic sky-lobby terrace wrapping strictly OUTSIDE Rosatin central tower (x=4.8..19.2, z=28.8..43.2)!
    const slabs = [
      [12.0, 26.3, 72.0, 5.0],    // North Sky-Bridge overlooking y=0 sunset parking lot (z=23.8..28.8)
      [-9.65, 35.4, 28.7, 13.2],  // West Wing connecting West Elevator (x=-24.0..4.7, z=28.8..42.0)
      [33.65, 35.4, 28.7, 13.2],  // East Wing connecting East Elevator (x=19.3..48.0, z=28.8..42.0)
    ];
    for (const [sx0, sz0, sw, sd] of slabs) {
      b.add(getSharedBoxGeo(sw, 0.36, sd, 4.0), s.l3999LobbyTileMat, { x: sx0, y: uY - 0.18, z: sz0 });
      b.add(getSharedBoxGeo(sw, 0.3, sd, 4.0), s.l3999RoofMat, { x: sx0, y: uY + skyH + 0.15, z: sz0 });
    }
    // Continuous structural elevator shafts anchored strictly down to y=0 mall floor!
    for (const ex of [-22.4, 46.4]) {
      b.add(getSharedBoxGeo(2.8, Math.max(1.0, uY - 7.6), 3.6, 6.0), s.l3999MallFacadeMat, { x: ex, y: 7.6 + Math.max(1.0, uY - 7.6) * 0.5, z: 36.0 });
    }
    // Panoramic floor-to-ceiling safety glass walls enclosing the U-shaped sky terrace
    for (const [gx, gz, gw, gd] of [
      [12.0, 23.86, 72.0, 0.12],  // North panorama glass
      [-9.65, 41.94, 28.7, 0.12], // West wing south glass
      [33.65, 41.94, 28.7, 0.12], // East wing south glass
      [-23.94, 32.9, 0.12, 18.2], // West outer glass
      [47.94, 32.9, 0.12, 18.2],  // East outer glass
    ]) {
      b.add(SHARED_GEOS.box, s.l3999RosatinClearGlassMat, { x: gx, y: uY + skyH * 0.5, z: gz, sx: gw, sy: skyH, sz: gd });
      b.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: gx, y: uY + 0.95, z: gz, sx: gw + 0.06, sy: 0.08, sz: gd + 0.06 });
      b.add(SHARED_GEOS.box, s.l3999MagentaCoveMat, { x: gx, y: uY + skyH - 0.12, z: gz, sx: gw, sy: 0.08, sz: gd + 0.06 });
    }
    // Elevator cab return doors at both west/east ends
    for (const [ex, rot] of [[-21.8, Math.PI / 2], [45.8, -Math.PI / 2]]) {
      b.add(getSharedBoxGeo(2.3, 3.1, 1.2, 1.5), s.l4GlassFrameMat, { x: ex, y: uY + 1.55, z: 36.0, ry: rot });
      b.add(SHARED_GEOS.box, s.neonColors[0], { x: ex + (rot > 0 ? 0.64 : -0.64), y: uY + 2.66, z: 36.0, ry: rot, sx: 1.4, sy: 0.26, sz: 0.08 });
    }
    b.flushTo(grp);
    scene.add(grp);
    l3999MallUpperGroup = grp;
  }
}

function refreshL3999RosatinWindows() {
  // Single continuous world: NEVER hide surrounding mall chunks!
  // 1F sits at y=0 overlooking the mall; 2F+ sits physically above at y=L3999_ROSATIN_SKY_Y overlooking the pink Cloud Sea!
  // Hide only the exterior sky-level cloud sea when inside the 1F mall so cloud undersides don't appear above the sunset parking lot.
  if (l3999CloudSeaSubGroup) {
    l3999CloudSeaSubGroup.visible = state.l3999ActiveUpperZone === "hotel" || state.player.feetY >= 14.0;
  }
  if (l3999NatPortalDoorMesh) {
    l3999NatPortalDoorMesh.visible = !state.l3999NatPortalOpen;
  }
  const southChunk = chunkManager.chunks.get("level_3999:0:2");
  if (southChunk?.propColliders) {
    const portalCol = southChunk.propColliders.find((c) => c.kind === "L3999_NAT_PORTAL_BLOCK");
    if (portalCol) {
      portalCol.minY = state.l3999NatPortalOpen ? 100 : 0;
    }
  }
}

function buildL3999RosatinUpperSpace() {
  if (l3999RosatinUpperGroup) {
    scene.remove(l3999RosatinUpperGroup);
    disposeChunkGroup(l3999RosatinUpperGroup);
    l3999RosatinUpperGroup = null;
    l3999CloudSeaSubGroup = null;
  }
  const mats = materialCache.getMaterials("level_3999");
  const s = mats.shared;
  const grp = new THREE.Group();
  const b = new ChunkInstanceBatcher();
  const h = 7.6;
  const cx = 12.0;
  const cz = 36.0;
  const skyY = L3999_ROSATIN_SKY_Y;
  const cloudY = L3999_CLOUD_SEA_Y;

  // Architectural white/anodized Rosatin Hotel rooftop podium base + crisp raised maintenance walkways linking HVAC clusters
  b.add(getSharedBoxGeo(18.0, 2.2, 18.0, 4.0), s.l3999SoffitWallMat, { x: cx, y: h + 1.24, z: cz, receiveShadow: true });
  b.add(getSharedBoxGeo(18.5, 0.24, 18.5, 2.0), s.l3999MullionMat, { x: cx, y: h + 2.40, z: cz });
  // Subtle roof edge contact AO frame beneath parapet + clean contrasting rooftop maintenance walkways linking HVAC & tower
  b.add(getSharedBoxGeo(54.0, 0.08, 1.8, 8.0), s.l3999MullionMat, { x: cx, y: h + 0.46, z: cz, receiveShadow: true });
  b.add(getSharedBoxGeo(1.8, 0.08, 54.0, 8.0), s.l3999MullionMat, { x: cx, y: h + 0.46, z: cz, receiveShadow: true });
  b.add(getSharedBoxGeo(22.0, 0.09, 22.0, 4.0), s.l3999MullionMat, { x: cx, y: h + 0.46, z: cz, receiveShadow: true });
  // Roof hatch penthouse box beside podium
  b.add(getSharedBoxGeo(2.6, 0.9, 2.2, 2.0), s.l3999SoffitWallMat, { x: cx + 11.2, y: h + 0.92, z: cz + 9.2, castShadow: true });
  b.add(getSharedBoxGeo(2.8, 0.12, 2.4, 2.0), s.l3999MullionMat, { x: cx + 11.2, y: h + 1.40, z: cz + 9.2 });
  b.add(SHARED_GEOS.plane, s.l3999ContactAoMat, { x: cx, y: h + 0.515, z: cz, rx: -Math.PI / 2, sx: 21.5, sy: 21.5 });
  // Futuristic sleek high-rise Rosatin Hotel central tower (flush stepped corner ribs — ZERO goalpost ears!)
  const shaftH = skyY + 0.42;
  b.add(new THREE.BoxGeometry(14.0, skyY - h, 14.0), s.l3999HorizonBldgAltMat, { x: cx, y: h + (skyY - h) * 0.5, z: cz, receiveShadow: false });
  b.add(new THREE.BoxGeometry(11.6, 11.5, 11.6), s.l3999HorizonBldgAltMat, { x: cx, y: skyY + h + 5.75, z: cz, receiveShadow: false });
  // Lower wide corner piers terminating cleanly at middle transition cornice
  for (const [ox, oz, nMat] of [
    [-7.12, -7.12, s.l3999NeonCoreMagenta],
    [ 7.12, -7.12, s.l3999NeonCoreCyan],
    [-7.12,  7.12, s.l3999NeonCoreCyan],
    [ 7.12,  7.12, s.l3999NeonCoreMagenta],
  ]) {
    b.add(getSharedBoxGeo(0.56, shaftH, 0.56, 2.0), s.l3999SoffitWallMat, { x: cx + ox * 0.99, y: h + shaftH * 0.5, z: cz + oz * 0.99 });
    b.add(SHARED_GEOS.box, nMat, { x: cx + ox * 1.03, y: h + shaftH * 0.5, z: cz + oz * 1.03, sx: 0.14, sy: shaftH - 0.8, sz: 0.14 });
  }
  // Upper setback corner piers terminating flush with upper crown!
  for (const [ux, uz, nMat] of [
    [-5.86, -5.86, s.l3999NeonCoreCyan],
    [ 5.86, -5.86, s.l3999NeonCoreMagenta],
    [-5.86,  5.86, s.l3999NeonCoreMagenta],
    [ 5.86,  5.86, s.l3999NeonCoreCyan],
  ]) {
    b.add(getSharedBoxGeo(0.42, 11.6, 0.42, 2.0), s.l3999SoffitWallMat, { x: cx + ux, y: skyY + h + 5.8, z: cz + uz });
    b.add(SHARED_GEOS.box, nMat, { x: cx + ux * 1.02, y: skyY + h + 5.8, z: cz + uz * 1.02, sx: 0.10, sy: 11.0, sz: 0.10 });
  }
  // Articulated vertical fins + horizontal anodized louvers + glowing cyan/magenta slits proud of Rosatin outer wall (cz - 7.18)!
  for (const fxOff of [-5.2, -2.6, 0.0, 2.6, 5.2]) {
    b.add(SHARED_GEOS.box, s.l3999MullionMat, { x: cx + fxOff, y: skyY + 5.9, z: cz - 7.26, sx: 0.22, sy: 3.4, sz: 0.20 });
  }
  for (const lyOff of [4.60, 5.15, 5.70, 6.25, 6.80, 7.35]) {
    b.add(SHARED_GEOS.box, s.l3999MullionMat, { x: cx, y: skyY + lyOff, z: cz - 7.24, sx: 14.0, sy: 0.13, sz: 0.16 });
  }
  b.add(SHARED_GEOS.box, s.l3999NeonCoreCyan, { x: cx, y: skyY + 4.32, z: cz - 7.32, sx: 14.3, sy: 0.12, sz: 0.12 });
  b.add(SHARED_GEOS.box, s.l3999NeonCoreMagenta, { x: cx, y: skyY + 7.62, z: cz - 7.32, sx: 14.3, sy: 0.11, sz: 0.12 });
  // Irregular softly illuminated architectural window slits (Rosatin Hotel Wiki description!)
  for (const [ix, iy, iw, nm] of [
    [-3.2, h + 6.5, 2.4, s.l3999MagentaCoveMat],
    [ 2.6, h + 9.2, 3.1, s.l3999NeonCoreCyan],
    [-1.4, skyY + h + 3.8, 3.6, s.l3999MagentaCoveMat],
    [ 3.1, skyY + h + 7.2, 2.2, s.l3999NeonCoreCyan],
    [-2.8, skyY + h + 9.4, 2.8, s.l3999NeonCoreWarm],
  ]) {
    b.add(SHARED_GEOS.box, nm, { x: cx + ix, y: iy, z: iy > skyY + h ? cz - 5.88 : cz - 7.22, sx: iw, sy: 0.30, sz: 0.10 });
  }
  // Slim refined transition cornice separating lower & upper tower setback
  b.add(getSharedBoxGeo(14.15, 0.26, 14.15, 2.0), s.l3999SoffitWallMat, { x: cx, y: skyY + h + 0.42, z: cz });
  b.add(getSharedBoxGeo(12.2, 0.38, 12.2, 2.0), s.l3999MullionMat, { x: cx, y: skyY + h + 11.65, z: cz });
  b.add(SHARED_GEOS.box, s.l3999NeonCoreMagenta, { x: cx, y: skyY + h + 11.88, z: cz - 6.14, sx: 12.0, sy: 0.18, sz: 0.14 });
  // Articulated Rosatin Hotel rooftop mechanical penthouse, chiller banks & telecom mast (kills bare 2-box rooftop!)
  b.add(getSharedBoxGeo(6.4, 2.1, 5.2, 2.0), s.l3999SoffitWallMat, { x: cx - 1.4, y: skyY + h + 12.88, z: cz + 1.0, castShadow: true });
  b.add(getSharedBoxGeo(6.6, 0.18, 5.4, 2.0), s.l3999MullionMat, { x: cx - 1.4, y: skyY + h + 14.0, z: cz + 1.0 });
  b.add(getSharedBoxGeo(3.2, 1.35, 3.0, 2.0), s.l3999MullionMat, { x: cx + 3.0, y: skyY + h + 12.50, z: cz - 1.8 });
  b.add(getSharedPipeGeometry(0.11, 5.6, 8), s.rimMat, { x: cx - 3.6, y: skyY + h + 16.8, z: cz + 2.6 });
  // Articulated architectural concrete pilasters & horizontal louvers matching full 72m mall side walls (cz=0..2)!
  for (const sWallX of [-24.18, 48.18]) {
    for (let pz = 6.0; pz <= 66.0; pz += 12.0) {
      b.add(getSharedBoxGeo(0.28, h + 0.35, 0.55, 1.5), s.l3999MullionMat, { x: sWallX, y: (h + 0.35) * 0.5, z: pz });
    }
    b.add(SHARED_GEOS.box, s.l3999MullionMat, { x: sWallX, y: 3.85, z: 36.0, sx: 0.22, sy: 0.16, sz: 71.4 });
    b.add(SHARED_GEOS.box, s.l3999NeonCoreCyan, { x: sWallX + (sWallX < 0 ? -0.14 : 0.14), y: h + 0.56, z: 36.0, sx: 0.08, sy: 0.10, sz: 71.4 });
  }
  // Low manicured perimeter concrete curbs + slender hedge strips & north parking apron border
  for (const curbX of [-24.3, 48.3]) {
    b.add(getSharedBoxGeo(0.55, 0.24, 48.0, 2.0), s.sidewalkMat, { x: curbX, y: 0.04, z: -24.0 });
    b.add(getSharedBoxGeo(0.85, 0.56, 46.0, 3.0), s.l178eShrubMat || s.l3999TreePitDarkMat, { x: curbX + (curbX < 0 ? -0.85 : 0.85), y: 0.16, z: -24.0 });
  }
  b.add(getSharedBoxGeo(73.6, 0.24, 0.65, 4.0), s.sidewalkMat, { x: 12.0, y: 0.04, z: -48.3 });
  // Distant horizon flanking commercial treeline silhouettes east & west (closes bare ground-sky cutoff in 01 & 02!)
  if (l3999GlbCache?.trees?.length) {
    for (const [fx, fz, sc] of [
      [-48.0, -8.0, 1.85], [-56.0, 14.0, 2.1], [-62.0, 38.0, 2.0], [-52.0, 62.0, 1.9],
      [72.0, -8.0, 1.85], [80.0, 14.0, 2.1], [86.0, 38.0, 2.0], [76.0, 62.0, 1.9],
      [-12.0, 96.0, 2.2], [12.0, 102.0, 2.3], [36.0, 96.0, 2.2],
    ]) {
      const ht = cloneL3999Tree(Math.abs(Math.round(fx + fz)) % 3, s);
      ht.position.set(fx, -0.35, fz);
      ht.rotation.y = (Math.abs(fx * 0.17 + fz * 0.11)) % (Math.PI * 2);
      ht.scale.set(sc * 1.25, sc, sc * 1.20);
      grp.add(ht);
    }
  }
  // Crisp exterior flanking campus perimeter tree lines east & west behind mall (closes blank side voids in 01 & 02!)
  if (l3999GlbCache?.trees?.length) {
    for (const sideX of [-34.0, 58.0]) {
      for (const sideZ of [8.0, 26.0, 44.0, 62.0]) {
        const st = cloneL3999Tree(Math.abs(Math.round(sideX + sideZ)) % 3, s);
        st.position.set(sideX, -0.35, sideZ);
        st.rotation.y = (sideZ * 0.71) % (Math.PI * 2);
        st.scale.set(1.28, 1.18 + (sideZ % 16) * 0.015, 1.24);
        grp.add(st);
      }
    }
  }
  // Clean concrete apron perimeter sidewalk belt + crisp bounded east/west/south service road curb ring
  b.add(getSharedBoxGeo(78.0, 0.16, 3.0, 8.0), s.sidewalkMat, { x: cx, y: -0.30, z: 73.5, receiveShadow: true });
  b.add(getSharedBoxGeo(3.0, 0.16, 75.0, 8.0), s.sidewalkMat, { x: -25.5, y: -0.30, z: 36.0, receiveShadow: true });
  b.add(getSharedBoxGeo(3.0, 0.16, 75.0, 8.0), s.sidewalkMat, { x: 49.5, y: -0.30, z: 36.0, receiveShadow: true });
  b.add(getSharedBoxGeo(92.0, 0.22, 0.85, 6.0), s.sidewalkMat, { x: cx, y: -0.27, z: 82.2, receiveShadow: true });
  b.add(getSharedBoxGeo(0.85, 0.22, 83.0, 6.0), s.sidewalkMat, { x: -33.2, y: -0.27, z: 41.2, receiveShadow: true });
  b.add(getSharedBoxGeo(0.85, 0.22, 83.0, 6.0), s.sidewalkMat, { x: 57.2, y: -0.27, z: 41.2, receiveShadow: true });
  b.add(SHARED_GEOS.box, s.l4WhitePillarMat, { x: cx, y: -0.33, z: 80.5, sx: 88.0, sy: 0.02, sz: 0.16 });
  b.add(SHARED_GEOS.box, s.l4WhitePillarMat, { x: -31.5, y: -0.33, z: 40.5, sx: 0.16, sy: 0.02, sz: 81.0 });
  b.add(SHARED_GEOS.box, s.l4WhitePillarMat, { x: 55.5, y: -0.33, z: 40.5, sx: 0.16, sy: 0.02, sz: 81.0 });
  // Seamless circular outer campus ground disk — unlit flat base color + linear fog kills ALL diagonal shading triangles!
  const campusDiskGeo = new THREE.CircleGeometry(560.0, 96);
  campusDiskGeo.rotateX(-Math.PI / 2);
  const campusDiskMat = new THREE.MeshBasicMaterial({ color: 0x35333b, fog: true });
  const campusDisk = new THREE.Mesh(campusDiskGeo, campusDiskMat);
  campusDisk.userData = { ownMaterial: true };
  campusDisk.position.set(cx, -0.35, 32.0);
  grp.add(campusDisk);
  // Crisp clean Neon Paradise mall roof fascia LED accent strips (Level 399 signature!)
  b.add(SHARED_GEOS.box, s.l3999NeonCoreCyan, { x: 12.0, y: h + 0.56, z: -0.08, sx: 71.8, sy: 0.11, sz: 0.12 });
  b.add(SHARED_GEOS.box, s.l3999NeonCoreMagenta, { x: 12.0, y: h + 0.76, z: -0.08, sx: 71.8, sy: 0.09, sz: 0.10 });
  // Monumental double-tier entrance canopy (11.8m x 4.6m) w/ recessed downlights & framed vestibule!
  b.add(getSharedBoxGeo(11.8, 0.80, 4.6, 2.0), s.l3999SoffitWallMat, { x: 15.2, y: 3.60, z: -2.20, castShadow: true });
  b.add(getSharedBoxGeo(9.6, 0.36, 3.8, 2.0), s.l3999MullionMat, { x: 15.2, y: 4.14, z: -1.90 });
  b.add(SHARED_GEOS.box, s.l3999NeonCoreCyan, { x: 15.2, y: 3.22, z: -4.44, sx: 11.6, sy: 0.10, sz: 0.10 });
  b.add(SHARED_GEOS.box, s.l3999NeonCoreMagenta, { x: 15.2, y: 4.02, z: -4.44, sx: 11.6, sy: 0.08, sz: 0.10 });
  b.add(SHARED_GEOS.box, s.l3999NeonCoreWarm, { x: 15.2, y: 3.19, z: -2.15, sx: 8.8, sy: 0.032, sz: 0.14 });
  for (const dlX of [11.6, 13.8, 15.2, 16.6, 18.8]) {
    b.add(getSharedPipeGeometry(0.16, 0.03, 14), s.l3999DownlightLensMat, { x: dlX, y: 3.21, z: -2.8 });
  }
  for (const cxCol of [10.0, 20.4]) {
    b.add(SHARED_GEOS.plane, s.l3999ContactAoMat, { x: cxCol, y: 0.088, z: -3.75, rx: -Math.PI / 2, sx: 1.05, sy: 1.05 });
    b.add(getSharedPipeGeometry(0.19, 0.14, 14), s.l3999MullionMat, { x: cxCol, y: 0.15, z: -3.75 });
    b.add(getSharedPipeGeometry(0.135, 3.18, 14), s.rimMat, { x: cxCol, y: 1.74, z: -3.75, castShadow: true });
  }
  // Ceiling-anchored Level 3999.jpg cyan, yellow & magenta neon accents clearly glowing through front glass curtain wall!
  for (const [nx0, nCol, nGlow] of [
    [-4.0, s.l3999NeonCoreCyan, s.l3999GlowCyan],
    [12.0, s.l3999NeonCoreWarm, s.l3999GlowWarm],
    [28.0, s.l3999NeonCoreMagenta, s.l3999GlowPurple],
  ]) {
    b.add(getSharedPipeGeometry(0.085, 10.8, 10), nCol, { x: nx0, y: 6.95, z: 3.4, rz: Math.PI / 2 });
    b.add(getSharedPipeGeometry(0.18, 10.8, 10), nGlow, { x: nx0, y: 6.95, z: 3.4, rz: Math.PI / 2 });
    for (const rOff of [-4.6, 0.0, 4.6]) {
      b.add(getSharedPipeGeometry(0.020, 0.65, 6), s.rimMat, { x: nx0 + rOff, y: 7.28, z: 3.4 });
    }
  }
  // Rosatin central tower SOLID interior core shaft + ceiling/floor slabs + 4-SIDED mullions (ZERO empty sky bleeding through!)
  b.add(getSharedBoxGeo(11.4, 3.5, 11.4, 2.0), s.l3999MullionMat, { x: cx, y: skyY + 2.58, z: cz });
  b.add(getSharedBoxGeo(14.0, 0.24, 14.0, 2.0), new THREE.MeshStandardMaterial({ color: 0xede6f0, emissive: 0x422b47, emissiveIntensity: 0.48, roughness: 0.82 }), { x: cx, y: skyY + 4.18, z: cz });
  for (const [mxOff] of [[-5.6], [-3.6], [-1.8], [0.0], [1.8], [3.6], [5.6]]) {
    b.add(getSharedBoxGeo(0.16, 3.4, 0.26, 1.0), s.l3999MullionMat, { x: cx + mxOff, y: skyY + 2.58, z: 29.0 });
    b.add(getSharedBoxGeo(0.16, 3.4, 0.26, 1.0), s.l3999MullionMat, { x: cx + mxOff, y: skyY + 2.58, z: 43.0 });
    // East & West wrap-around sky-lobby mullions so angle.png right corner matches front!
    b.add(getSharedBoxGeo(0.26, 3.4, 0.16, 1.0), s.l3999MullionMat, { x: 5.0, y: skyY + 2.58, z: cz + mxOff });
    b.add(getSharedBoxGeo(0.26, 3.4, 0.16, 1.0), s.l3999MullionMat, { x: 19.0, y: skyY + 2.58, z: cz + mxOff });
  }
  // High-contrast backlit dark-slate "ROSATIN HOTEL • 399 FLOORS" architectural fascia sign w/ metallic bezel frame!
  const rosatinSignTex = new THREE.TextureLoader().load(`./assets/textures/tex_l3999_rosatin_sign.png?v=${APP_VERSION.version}`);
  rosatinSignTex.colorSpace = THREE.SRGBColorSpace;
  b.add(SHARED_GEOS.box, s.l3999MullionMat, { x: cx, y: skyY + h + 8.6, z: cz - 5.82, sx: 9.64, sy: 2.74, sz: 0.22 });
  b.add(SHARED_GEOS.box, s.rimMat, { x: cx, y: skyY + h + 8.6, z: cz - 5.88, sx: 9.40, sy: 2.50, sz: 0.18 });
  b.add(SHARED_GEOS.box, new THREE.MeshBasicMaterial({ map: rosatinSignTex }), { x: cx, y: skyY + h + 8.6, z: cz - 5.93, sx: 9.16, sy: 2.26, sz: 0.12 });
  // Curtain wall anodized aluminum interior floor sill curb along z=0 & lobby transition strips (x=0, x=24)
  b.add(SHARED_GEOS.box, s.l3999MullionMat, { x: 12.0, y: 0.06, z: 0.18, sx: 72.0, sy: 0.12, sz: 0.16 });
  b.add(SHARED_GEOS.box, s.rimMat, { x: 0.0, y: 0.015, z: 12.0, sx: 0.075, sy: 0.014, sz: 24.0 });
  b.add(SHARED_GEOS.box, s.rimMat, { x: 24.0, y: 0.015, z: 12.0, sx: 0.075, sy: 0.014, sz: 24.0 });
  // Outer mall east/west architectural corner pilasters, coping trim & extended side curb apron
  for (const exMall of [-24.0, 48.0]) {
    b.add(getSharedBoxGeo(0.76, h + 0.55, 0.84, 1.5), s.l3999SoffitWallMat, { x: exMall, y: (h + 0.55) * 0.5, z: 0.0 });
    b.add(getSharedBoxGeo(0.86, 0.28, 0.92, 1.5), s.l3999MullionMat, { x: exMall, y: h + 0.62, z: 0.0 });
    b.add(getSharedBoxGeo(14.0, 0.22, 2.4, 2.0), s.sidewalkMat, { x: exMall + (exMall < 0 ? -7.0 : 7.0), y: -0.02, z: -1.2 });
  }

  // Vast pink Cloud Sea layer in its own subgroup (hidden from 1F lobby view so zero pink discs float over the sunset parking lot!)
  const cloudGrp = new THREE.Group();
  cloudGrp.visible = state.l3999ActiveUpperZone === "hotel" || state.player.feetY >= 14.0;
  const cfShape = new THREE.Shape();
  cfShape.absarc(0, 0, 140.0, 0, Math.PI * 2, false);
  const cfHole = new THREE.Path();
  cfHole.moveTo(-7.25, -7.25);
  cfHole.lineTo(7.25, -7.25);
  cfHole.lineTo(7.25, 7.25);
  cfHole.lineTo(-7.25, 7.25);
  cfHole.closePath();
  cfShape.holes.push(cfHole);
  const cloudFloorGeo = new THREE.ShapeGeometry(cfShape, 48);
  cloudFloorGeo.rotateX(-Math.PI / 2);
  const cloudFloor = new THREE.Mesh(cloudFloorGeo, s.l3999CloudGroundMat);
  cloudFloor.position.set(cx, cloudY, cz);
  cloudGrp.add(cloudFloor);

  // Soft enveloping blue-to-pink sky horizon ring high above the cloud sea
  const skyRing = new THREE.Mesh(new THREE.CylinderGeometry(138.0, 138.0, 68.0, 48, 1, true), s.l3999PinkCloudMat);
  skyRing.position.set(cx, cloudY + 22.0, cz);
  cloudGrp.add(skyRing);

  // Wide low rolling cloud mist banks in the mid-distance (no chunky stacked spheres right outside the glass!)
  for (let bi = 0; bi < 16; bi += 1) {
    const ang = (bi / 16) * Math.PI * 2;
    const rad = 34.0 + (bi % 3) * 18.0;
    const mound = new THREE.Mesh(SHARED_GEOS.foliage, bi % 2 === 0 ? s.l3999CloudSoftMat : s.l3999CloudGroundMat);
    mound.scale.set(22.0 + (bi % 4) * 5.0, 1.8 + (bi % 3) * 0.6, 16.0 + (bi % 3) * 4.0);
    mound.position.set(cx + Math.cos(ang) * rad, cloudY + 0.1 + (bi % 2) * 0.35, cz + Math.sin(ang) * rad);
    cloudGrp.add(mound);
  }
  grp.add(cloudGrp);
  l3999CloudSeaSubGroup = cloudGrp;

  // Real physical 2F+ Rosatin Hotel Sky Lobby (y = 22.0m..29.6m) with 4-sided panoramic Cloud Sea windows!
  b.add(getSharedBoxGeo(14.0, 0.36, 14.0, 2.4), s.l3999RosatinCarpetMat, { x: cx, y: skyY - 0.18, z: cz });
  b.add(getSharedBoxGeo(14.0, 0.36, 14.0, 2.4), s.l3999SoffitWallMat, { x: cx, y: skyY + h + 0.18, z: cz });
  for (const [wx, wz, ww, wd, isEW] of [
    [cx, 29.0, 14.0, 0.36, true],
    [cx, 43.0, 14.0, 0.36, true],
    [5.0, cz, 0.36, 13.64, false],
    [19.0, cz, 0.36, 13.64, false],
  ]) {
    b.add(getSharedBoxGeo(ww, 0.95, wd, 2.0), s.l3999RosatinWallMat, { x: wx, y: skyY + 0.475, z: wz });
    b.add(getSharedBoxGeo(ww, h - 4.2, wd, 2.0), s.l3999RosatinWallMat, { x: wx, y: skyY + 4.2 + (h - 4.2) * 0.5, z: wz });
    b.add(SHARED_GEOS.box, s.l3999RosatinClearGlassMat, { x: wx, y: skyY + 2.58, z: wz, sx: isEW ? ww - 0.4 : 0.08, sy: 3.25, sz: isEW ? 0.08 : wd - 0.4 });
    b.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: wx, y: skyY + 0.98, z: wz, sx: isEW ? ww : 0.44, sy: 0.08, sz: isEW ? 0.44 : wd });
    b.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: wx, y: skyY + 4.18, z: wz, sx: isEW ? ww : 0.44, sy: 0.08, sz: isEW ? 0.44 : wd });
    b.add(SHARED_GEOS.box, s.l3999MagentaCoveMat, { x: wx, y: skyY + h - 0.14, z: wz, sx: isEW ? ww : 0.42, sy: 0.08, sz: isEW ? 0.42 : wd });
  }
  // Upper lobby alternating glowing pink & cyan ceiling panels
  for (const [lx, lz, isPink] of [
    [8.2, 32.2, true], [12.0, 32.2, false], [15.8, 32.2, true],
    [8.2, 36.0, false], [12.0, 36.0, true], [15.8, 36.0, false],
    [8.2, 39.8, true], [15.8, 39.8, true],
  ]) {
    b.add(SHARED_GEOS.plane, isPink ? s.l3999PinkLightMat : s.l3999CyanLightMat, { x: lx, y: skyY + h - 0.05, z: lz, rx: Math.PI / 2, sx: 1.8, sy: 1.8 });
  }
  // Matching elevator cab & sign at (16.8, skyY, 30.0) facing south (+Z)
  b.add(getSharedBoxGeo(2.3, 3.1, 1.2, 1.5), s.l4GlassFrameMat, { x: 16.8, y: skyY + 1.55, z: 30.0 });
  b.add(SHARED_GEOS.box, s.l3999MagentaCoveMat, { x: 16.8, y: skyY + 2.66, z: 30.64, sx: 1.4, sy: 0.26, sz: 0.08 });
  // Global exterior ground horizon apron (360x360m at y=-0.44) eliminating ALL floating diorama edges!
  b.add(getSharedBoxGeo(360.0, 0.2, 360.0, 48.0), s.l3999AsphaltMat, { x: 12.0, y: -0.44, z: 12.0 });
  // Crisp high-res backlit "399 / THE FINAL ARCADE" canopy fascia sign proud on double-tier canopy + bollards
  b.add(SHARED_GEOS.box, s.l3999CarTrimMat, { x: 15.2, y: 4.55, z: -3.68, sx: 5.4, sy: 1.32, sz: 0.20 });
  b.add(SHARED_GEOS.box, s.l3999CanopySignMat, { x: 15.2, y: 4.55, z: -3.79, sx: 5.18, sy: 1.20, sz: 0.04 });
  for (const bx of [12.8, 14.0, 16.4, 17.6]) {
    b.add(SHARED_GEOS.plane, s.l3999ContactAoMat, { x: bx, y: 0.088, z: -1.78, rx: -Math.PI / 2, sx: 0.65, sy: 0.65 });
    b.add(getSharedPipeGeometry(0.145, 0.055, 14), s.l3999CarTrimMat, { x: bx, y: 0.11, z: -1.78 });
    b.add(getSharedPipeGeometry(0.105, 0.92, 14), s.rimMat, { x: bx, y: 0.56, z: -1.78, castShadow: true });
    b.add(getSharedPipeGeometry(0.108, 0.06, 14), s.l3999NeonCoreWarm, { x: bx, y: 0.94, z: -1.78 });
    b.add(getSharedPipeGeometry(0.095, 0.04, 14), s.l3999CarTrimMat, { x: bx, y: 1.03, z: -1.78 });
  }
  // Grounded architectural reception desk + short brushed-aluminum countertop risers framing sign (no rods piercing ceiling!)
  b.add(getSharedBoxGeo(3.6, 0.12, 0.7, 1.5), s.fanBodyMat, { x: cx, y: skyY + 0.06, z: 39.2 });
  b.add(getSharedBoxGeo(3.6, 0.92, 0.72, 1.5), s.l3999MallMarbleMat, { x: cx, y: skyY + 0.58, z: 39.2 });
  b.add(getSharedBoxGeo(3.74, 0.08, 0.86, 1.5), s.l3999SoffitWallMat, { x: cx, y: skyY + 1.06, z: 39.2 });
  b.add(SHARED_GEOS.box, s.l3999GlowPurple, { x: cx, y: skyY + 0.14, z: 38.82, sx: 3.4, sy: 0.08, sz: 0.04 });
  for (const postOff of [-1.22, 1.22]) {
    b.add(getSharedPipeGeometry(0.036, 1.84, 10), s.rimMat, { x: cx + postOff, y: skyY + 1.98, z: 39.56 });
  }
  b.add(SHARED_GEOS.box, s.fanBodyMat, { x: cx, y: skyY + 2.38, z: 39.56, sx: 2.48, sy: 0.96, sz: 0.1 });
  b.add(SHARED_GEOS.box, s.l3999RosatinMat, { x: cx, y: skyY + 2.38, z: 39.50, sx: 2.3, sy: 0.86, sz: 0.04 });
  b.add(SHARED_GEOS.box, s.l4WhitePillarMat, { x: cx, y: skyY + 1.58, z: 39.54, sx: 2.36, sy: 0.52, sz: 0.06 });
  // Subtle room perimeter baseboard trim & soft ceiling light wash for tonal depth
  for (const [bx, bz, bw, bd] of [
    [cx, 29.2, 13.6, 0.06], [cx, 42.8, 13.6, 0.06],
    [5.2, cz, 0.06, 13.6], [18.8, cz, 0.06, 13.6],
  ]) {
    b.add(SHARED_GEOS.box, s.fanBodyMat, { x: bx, y: skyY + 0.07, z: bz, sx: bw, sy: 0.14, sz: bd });
  }
  b.add(SHARED_GEOS.plane, s.l3999GlowPurple, { x: cx, y: skyY + h - 0.08, z: cz, rx: Math.PI / 2, sx: 13.2, sy: 13.2 });

  b.flushTo(grp);
  const upLight = new THREE.PointLight(0xff8be0, 3.6, 28, 1.2);
  upLight.position.set(cx, skyY + 5.2, cz);
  grp.add(upLight);
  scene.add(grp);
  l3999RosatinUpperGroup = grp;
}

function refreshL3999KeyBoard() {
  for (const fob of l3999KeyFobMeshes) {
    const slot = fob.userData?.keySlot;
    // All copies vanish if held by another wanderer OR currently carried by the player
    fob.visible = !state.l3999OtherKeys.has(slot) && state.l3999HeldKey !== slot;
  }
}

function refreshL3999RoomDoors() {
  const hotelChunk = chunkManager.chunks.get("level_3999:0:1");
  for (const dm of l3999RoomDoorMeshes) {
    const slot = dm.userData?.roomSlot;
    const isOpen = state.l3999UnlockedRooms.has(slot);
    // Pivot strictly inward (+Z) into the room around the exact west hinge jamb (baseX - 0.58, baseZ)
    const ang = isOpen ? -Math.PI * 0.48 : 0;
    const br = dm.userData.baseRot || 0;
    dm.rotation.y = br + ang;
    dm.position.x = dm.userData.baseX - (isOpen ? 0.58 - 0.58 * Math.cos(ang) : 0);
    dm.position.z = dm.userData.baseZ + (isOpen ? 0.58 * Math.sin(-ang) : 0);
    // Sync actual doorway collider so unlocked empty rooms are truly walkable!
    if (hotelChunk?.propColliders) {
      const col = hotelChunk.propColliders.find((c) => c.kind === `L3999_ROOM_BLOCK_${slot}`);
      if (col) {
        col.minY = isOpen ? 100 : 0;
      }
    }
  }
}

function closeL3999Modal() {
  if (ui.l3999Modal) ui.l3999Modal.classList.add("hidden");
  if (state.started && renderer.domElement.requestPointerLock) {
    renderer.domElement.requestPointerLock();
  }
}

if (ui.btnCloseL3999Modal) {
  ui.btnCloseL3999Modal.addEventListener("click", closeL3999Modal);
}

function openL3999Modal(mode, titleText) {
  if (!ui.l3999Modal || !ui.l3999ModalBody || !ui.l3999ModalTitle) return;
  if (document.pointerLockElement === renderer.domElement && document.exitPointerLock) {
    document.exitPointerLock();
  }
  ui.l3999ModalTitle.textContent = titleText;
  ui.l3999ModalBody.innerHTML = "";

  if (mode === "MALL_ELEVATOR") {
    const note = document.createElement("p");
    note.className = "l3999-note";
    note.textContent = `The Final Arcade（全49階・室温24℃）。現在 ${state.l3999MallFloor}F。破損や汚れは自動修復され、どの階も同じ清潔な構造が維持されています。`;
    const grid = document.createElement("div");
    grid.className = "l3999-floor-grid";
    for (const fl of [1, 10, 20, 30, 40, 49]) {
      const btn = document.createElement("button");
      btn.className = `l3999-btn${state.l3999MallFloor === fl ? " active" : ""}`;
      btn.textContent = `${fl}F`;
      btn.addEventListener("click", () => {
        const prevY = state.player.feetY;
        state.l3999MallFloor = fl;
        const targetY = getL3999MallUpperY(fl);
        l3999ElevatorDoorAnim = 2.6;
        // Build destination deck immediately when ascending; keep old floor under feet until ride finishes when descending!
        if (targetY > prevY) {
          state.l3999ActiveUpperZone = "mall";
          refreshL3999MallElevation();
        }
        state.l3999ElevRide = { startY: prevY, targetY, t: 0, dur: Math.abs(targetY - prevY) < 0.5 ? 0.1 : 1.9, scope: "mall", floor: fl };
        audio.playElevatorChime();
        addLog(`[THE FINAL ARCADE] エレベーターで ${fl}F / 49F へ垂直移動中（駐車場は地上 y=0 固定）。`);
        updateHudTelemetry();
        closeL3999Modal();
      });
      grid.appendChild(btn);
    }
    ui.l3999ModalBody.append(note, grid);
  } else if (mode === "HOTEL_ELEVATOR") {
    const note = document.createElement("p");
    note.className = "l3999-note";
    note.textContent = `Rosatin Hotel（全399階・3,999室）。現在 ${state.l3999HotelFloor}F。1Fの窓からはモール空間が見え、2F以上に上がると窓の外が一面「固体のピンク色の雲海（The Plane of Clouds）」へ切り替わります。`;
    const grid = document.createElement("div");
    grid.className = "l3999-floor-grid";
    for (const fl of [1, 2, 50, 150, 299, 399]) {
      const btn = document.createElement("button");
      btn.className = `l3999-btn${state.l3999HotelFloor === fl ? " active" : ""}`;
      btn.textContent = fl === 1 ? "1F (Mall view)" : `${fl}F (Cloud sea)`;
      btn.addEventListener("click", () => {
        const prev = state.l3999HotelFloor;
        const prevY = state.player.feetY;
        state.l3999HotelFloor = fl;
        const targetY = fl >= 2 ? L3999_ROSATIN_SKY_Y : 0;
        if (fl >= 2) state.l3999ActiveUpperZone = "hotel";
        l3999ElevatorDoorAnim = 2.6;
        state.l3999ElevRide = { startY: prevY, targetY, t: 0, dur: Math.abs(targetY - prevY) < 0.5 ? 0.1 : 2.2, scope: "hotel", floor: fl };
        refreshL3999RosatinWindows();
        audio.playElevatorChime();
        addLog(
          fl >= 2 && prev === 1
            ? `[ROSATIN HOTEL] ${fl}F へ垂直上昇開始。ピンクの雲海層を突き抜け上空ロビーへ向かいます…`
            : fl === 1
              ? "[ROSATIN HOTEL] 1F へ垂直下降開始。雲海の下のモール空間へ戻ります…"
              : `[ROSATIN HOTEL] ${fl}F / 399F へ移動しました。`
        );
        updateHudTelemetry();
        closeL3999Modal();
      });
      grid.appendChild(btn);
    }
    ui.l3999ModalBody.append(note, grid);
  } else if (mode === "ROSATIN_KEY_BOARD") {
    const note = document.createElement("p");
    note.className = "l3999-note";
    note.textContent =
      "他の放浪者が保持している鍵はボード上のコピーがすべて消えます。別の鍵を手に取ると、直前に持っていた鍵は消滅します。";
    const grid = document.createElement("div");
    grid.className = "l3999-floor-grid";
    for (const slot of ["01", "02", "03", "04", "05", "06"]) {
      const roomNum = `${state.l3999HotelFloor}${slot}`;
      const isOther = state.l3999OtherKeys.has(slot);
      const isMine = state.l3999HeldKey === slot;
      const btn = document.createElement("button");
      btn.className = `l3999-btn${isMine ? " active" : ""}${isOther ? " occupied" : ""}`;
      btn.textContent = isOther ? `${roomNum} (使用中)` : isMine ? `${roomNum} (保持中)` : `Room ${roomNum}`;
      btn.disabled = isOther;
      btn.addEventListener("click", () => {
        if (isOther) return;
        const prev = state.l3999HeldKey;
        if (isMine) {
          state.l3999HeldKey = null;
          state.l3999UnlockedRooms.delete(slot);
          addLog(`[ROSATIN KEY] 鍵 ${roomNum} を白いボードへ返却しました。再び他の放浪者も利用可能です。`);
        } else {
          state.l3999HeldKey = slot;
          state.l3999Tasks.key = true;
          if (prev) {
            state.l3999UnlockedRooms.delete(prev);
            addLog(`[ROSATIN KEY] 新しい鍵 ${roomNum} を取得したため、直前に持っていた鍵 ${state.l3999HotelFloor}${prev} は消滅しました。`);
          } else {
            addLog(`[ROSATIN KEY] 光るキーホルダー付きの鍵 ${roomNum} を手に取りました。ボード上のコピーはすべて消えました。`);
          }
        }
        audio.playKeyPickup();
        refreshL3999KeyBoard();
        refreshL3999RoomDoors();
        updateHudTelemetry();
        closeL3999Modal();
      });
      grid.appendChild(btn);
    }
    ui.l3999ModalBody.append(note, grid);
  }
  ui.l3999Modal.classList.remove("hidden");
}

function buildL3999NatatoriumSpace() {
  if (l3999NatatoriumGroup) {
    scene.remove(l3999NatatoriumGroup);
    disposeChunkGroup(l3999NatatoriumGroup);
  }
  l3999NatatoriumSteamSprites = [];
  const mats = materialCache.getMaterials("level_3999");
  const s = mats.shared;
  const grp = new THREE.Group();
  grp.name = "level_3999_neon_natatorium_dynamic";
  const batch = new ChunkInstanceBatcher();
  const ox = 0;
  const oz = 0;
  const h = getLevelData("level_3999").environment.ceilingHeight;

  // Permanently attached in world space at South Plaza south edge (12, 0, 72) rotated PI so local -Z extends straight south (+Z)!
  grp.position.set(L3999_NAT_ANCHOR_X, 0, L3999_NAT_ANCHOR_Z);
  grp.rotation.y = Math.PI;

  const poolMinX = -5.5;
  const poolMaxX = 5.5;
  const poolMinZ = -19.5;
  const poolMaxZ = -9.5;
  for (const [x0, x1, z0, z1] of [
    [-10, 10, -26, poolMinZ],
    [-10, 10, poolMaxZ, 0],
    [-10, poolMinX, poolMinZ, poolMaxZ],
    [poolMaxX, 10, poolMinZ, poolMaxZ],
  ]) {
    const sw = x1 - x0;
    const sd = z1 - z0;
    batch.add(getSharedBoxGeo(sw, 0.1, sd, 2.0), s.l3999NatDeckMat, {
      x: (x0 + x1) * 0.5,
      y: -0.05,
      z: (z0 + z1) * 0.5,
      receiveShadow: true,
    });
  }
  // Pool recessed floor + 4 mosaic inner walls + 3 walkable steps along south (+Z) edge
  batch.add(getSharedBoxGeo(11.0, 0.1, 10.0, 1.6), s.l3999PoolTileMat, { x: 0, y: -0.7, z: -14.5, receiveShadow: true });
  for (const [rx, rz, rw, rd] of [
    [0, poolMinZ - 0.05, 11.2, 0.1],
    [0, poolMaxZ + 0.05, 11.2, 0.1],
    [poolMinX - 0.05, -14.5, 0.1, 10.0],
    [poolMaxX + 0.05, -14.5, 0.1, 10.0],
  ]) {
    batch.add(getSharedBoxGeo(rw, 0.72, rd, 1.6), s.l3999PoolTileMat, { x: rx, y: -0.34, z: rz });
  }
  // Two crisp walkable entry steps on the near edge (poolMaxZ -> inward)
  batch.add(getSharedBoxGeo(4.0, 0.22, 0.7, 1.4), s.l3999PoolTileMat, { x: 0, y: -0.33, z: poolMaxZ - 0.35 });
  batch.add(getSharedBoxGeo(4.0, 0.22, 0.7, 1.4), s.l3999PoolTileMat, { x: 0, y: -0.54, z: poolMaxZ - 1.05 });

  // Waterline neon LEDs + Custom GLSL Schlick Fresnel Dark Mirror Water Shader (zero static tape bands!)
  for (const [px, pz, sxN, szN, matN] of [
    [0, poolMinZ + 0.04, 10.8, 0.06, s.neonColors[0]],
    [0, poolMaxZ - 0.04, 10.8, 0.06, s.l3999MagentaCoveMat],
    [poolMinX + 0.04, -14.5, 0.06, 9.8, s.neonColors[0]],
    [poolMaxX - 0.04, -14.5, 0.06, 9.8, s.l3999MagentaCoveMat],
  ]) {
    batch.add(SHARED_GEOS.box, matN, { x: px, y: -0.14, z: pz, sx: sxN, sy: 0.06, sz: szN });
  }
  const natWaterMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
    },
    vertexShader: `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      varying vec3 vWorldPos;
      void main() {
        vec2 p = vWorldPos.xz;
        float w1 = sin(p.x * 1.15 + uTime * 0.48) * cos(p.y * 1.05 - uTime * 0.4);
        float w2 = sin(p.x * 1.85 - uTime * 0.62 + p.y * 1.55);
        vec3 N = normalize(vec3((w1 * 0.008 + w2 * 0.005), 1.0, (w1 * 0.007 - w2 * 0.006)));
        vec3 V = normalize(cameraPosition - vWorldPos);
        float ndv = clamp(dot(N, V), 0.0, 1.0);
        // Calm glassy mirror Fresnel matching File:Level_6999: clear azure body + sharp magenta cove & white mullion reflections
        float fresnel = 0.22 + 0.78 * pow(1.0 - ndv, 2.6);
        vec3 R = reflect(-V, N);
        vec2 lp = vec2(12.0 - vWorldPos.x, 72.0 - vWorldPos.z);
        vec2 lR = vec2(-R.x, -R.z);
        float tHit = max(0.0, (7.6 - vWorldPos.y) / max(0.08, R.y));
        vec2 hit = lp + lR * tHit;
        float inRoom0 = step(-26.0, hit.y) * step(hit.y, 0.0);
        float bandMag0 = smoothstep(0.95, 0.08, abs(abs(hit.x) - 6.5)) * step(-21.0, hit.y) * step(hit.y, -8.2);
        float bandMag0B = smoothstep(0.95, 0.08, abs(abs(hit.y + 14.5) - 5.5)) * step(abs(hit.x), 7.8);
        float bandSoft0 = smoothstep(4.2, 0.6, abs(hit.x)) * step(-21.0, hit.y) * step(hit.y, -8.0);
        float tSide = max(0.0, (9.8 - abs(lp.x)) / max(0.08, abs(lR.x)));
        vec2 sideHit = lp + lR * tSide;
        float mullionRef = smoothstep(0.18, 0.04, abs(mod(sideHit.y + 1.5, 3.0) - 1.5)) * step(-26.0, sideHit.y) * step(sideHit.y, 0.0);
        float inExtra = step(hit.y, -26.0);
        float rIdx = floor((-26.0 - hit.y) / 28.0) + 1.0;
        float rCenter = -40.0 - (rIdx - 1.0) * 28.0;
        float extraBand = smoothstep(1.1, 0.1, abs(hit.y - rCenter)) * step(abs(hit.x), 8.2) * inExtra;
        float extraSide = smoothstep(1.0, 0.12, abs(abs(hit.x) - 5.8)) * step(abs(hit.y - rCenter), 5.6) * inExtra;
        vec3 deepCol = vec3(0.07, 0.34, 0.72);
        vec3 reflCol = vec3(0.14, 0.24, 0.56);
        reflCol += vec3(0.92, 0.28, 0.98) * (max(bandMag0, bandMag0B) * inRoom0 * 1.15 + extraBand * 0.95);
        reflCol += vec3(0.58, 0.24, 0.88) * (bandSoft0 * inRoom0 * 0.42 + extraSide * 0.45);
        reflCol += vec3(0.68, 0.76, 0.96) * mullionRef * 0.35;
        vec3 col = mix(deepCol, reflCol, fresnel);
        float alpha = clamp(0.42 + fresnel * 0.36, 0.42, 0.78);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
  l3999NatatoriumWaterMat = natWaterMat;
  const waterMesh = new THREE.Mesh(new THREE.PlaneGeometry(11.0, 10.0), natWaterMat);
  waterMesh.rotation.x = -Math.PI / 2;
  waterMesh.position.set(0, -0.06, -14.5);
  grp.add(waterMesh);

  // Enclosing walls + ceiling flush with South Plaza doorway at lz=0 (world z=72.0)!
  batch.add(getSharedBoxGeo(20.0, 0.36, 26.0, 3.0), s.l3999SoffitWallMat, { x: 0, y: h + 0.18, z: -13.0 });
  for (const sxW of [-9.8, 9.8]) {
    batch.add(getSharedBoxGeo(0.4, 0.95, 26.0, 2.0), s.l3999NatWallMat, { x: sxW, y: 0.475, z: -13.0 });
    batch.add(getSharedBoxGeo(0.4, Math.max(0.4, h - 4.8), 26.0, 2.0), s.l3999NatWallMat, { x: sxW, y: 4.8 + Math.max(0.4, h - 4.8) * 0.5, z: -13.0 });
    for (let mz = -25.0; mz <= -1.0; mz += 3.0) {
      batch.add(SHARED_GEOS.box, s.l3999MullionMat, { x: sxW, y: 2.88, z: mz, sx: 0.16, sy: 3.9, sz: 0.12 });
    }
    batch.add(SHARED_GEOS.box, s.l3999MullionMat, { x: sxW, y: 2.88, z: -13.0, sx: 0.16, sy: 0.1, sz: 26.0 });
    // Dark night-mirror glass panes turning open holes into nocturnal reflective spa windows!
    batch.add(SHARED_GEOS.plane, s.l3999NightMirrorGlassMat, { x: sxW + (sxW < 0 ? 0.06 : -0.06), y: 2.88, z: -13.0, ry: sxW < 0 ? Math.PI / 2 : -Math.PI / 2, sx: 26.0, sy: 3.86 });
  }
  // Open entry portal doorway connecting seamlessly to South Plaza (lx=-2.2..2.2, y=0..3.4)!
  batch.add(getSharedBoxGeo(7.8, h, 0.4, 2.0), s.l3999NatWallMat, { x: -6.1, y: h * 0.5, z: -0.2 });
  batch.add(getSharedBoxGeo(7.8, h, 0.4, 2.0), s.l3999NatWallMat, { x: 6.1, y: h * 0.5, z: -0.2 });
  batch.add(getSharedBoxGeo(4.4, h - 3.4, 0.4, 2.0), s.l3999NatWallMat, { x: 0, y: 3.4 + (h - 3.4) * 0.5, z: -0.2 });
  batch.add(SHARED_GEOS.box, s.l3999MagentaCoveMat, { x: 0, y: 3.42, z: -0.42, sx: 4.6, sy: 0.1, sz: 0.12 });
  // Open north portal straight into INFINITE repeating purple pool halls along -Z!
  for (const pxArch of [-9.4, 9.4]) {
    batch.add(getSharedBoxGeo(0.6, h, 0.8, 1.4), s.l3999NatWallMat, { x: pxArch, y: h * 0.5, z: -25.6 });
  }
  batch.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: 0, y: h - 0.08, z: -25.6, sx: 19.0, sy: 0.1, sz: 0.34 });
  batch.add(SHARED_GEOS.box, s.l3999MagentaCoveMat, { x: 0, y: h - 0.16, z: -25.6, sx: 18.8, sy: 0.12, sz: 0.22 });
  // Extremely faint distant star specks behind dark mirror glass (no uniform game skybox!)
  const starDotTex = createGlowSpriteTexture("#ffffff");
  for (const [layerX, count, sz, col] of [[-12.6, 55, 0.055, 0xd8c8f0], [12.6, 55, 0.055, 0xc2d8ee]]) {
    const starPos = new Float32Array(count * 3);
    for (let si = 0; si < count; si += 1) {
      starPos[si * 3] = layerX + (layerX < 0 ? -((si * 13) % 24) / 10 : ((si * 13) % 24) / 10);
      starPos[si * 3 + 1] = -0.3 + (((si * 47) % 85) / 10);
      starPos[si * 3 + 2] = -0.5 - (((si * 89) % 250) / 10);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
    grp.add(new THREE.Points(starGeo, new THREE.PointsMaterial({ map: starDotTex, color: col, size: sz, transparent: true, opacity: 0.28, depthWrite: false, blending: THREE.AdditiveBlending })));
  }
  // Seamless single-plane ceiling indirect cove wash + flush glowing perimeter strip (zero overlapping corner rectangles!)
  for (const [cx0, cz0, sw, sd] of [
    [0, -9.0, 13.0, 0.16],
    [0, -20.0, 13.0, 0.16],
    [-6.5, -14.5, 0.16, 11.0],
    [6.5, -14.5, 0.16, 11.0],
  ]) {
    batch.add(SHARED_GEOS.box, s.l3999NeonCoreMagenta, { x: cx0, y: h - 0.06, z: cz0, sx: sw, sy: 0.05, sz: sd });
  }
  batch.add(SHARED_GEOS.plane, s.l3999NatCoveWashMat, { x: 0, y: h - 0.03, z: -14.5, rx: Math.PI / 2, sx: 18.6, sy: 17.6 });

  // Real 3D hollowed circular Hot Tub (Jacuzzi): donut rim (y=0..0.68) + basin floor (y=0.06) + lower water (y=0.52) = ZERO Z-fighting!
  const tubShape = new THREE.Shape();
  tubShape.absarc(0, 0, 2.15, 0, Math.PI * 2, false);
  const tubHole = new THREE.Path();
  tubHole.absarc(0, 0, 1.72, 0, Math.PI * 2, true);
  tubShape.holes.push(tubHole);
  const tubGeo = new THREE.ExtrudeGeometry(tubShape, { depth: 0.68, bevelEnabled: false, curveSegments: 28 });
  tubGeo.rotateX(-Math.PI / 2);
  const tubMesh = new THREE.Mesh(tubGeo, s.l3999NatDeckMat);
  tubMesh.position.set(-7.2, 0.0, -5.5);
  grp.add(tubMesh);
  batch.add(getSharedPipeGeometry(1.72, 0.08, 24), s.l3999PoolTileMat, { x: -7.2, y: 0.06, z: -5.5 });
  const tubWater = new THREE.Mesh(new THREE.CircleGeometry(1.7, 28), natWaterMat);
  tubWater.rotation.x = -Math.PI / 2;
  tubWater.position.set(-7.2, 0.52, -5.5);
  grp.add(tubWater);
  const tubLed = new THREE.Mesh(new THREE.TorusGeometry(1.7, 0.035, 8, 28), s.l3999MagentaCoveMat);
  tubLed.rotation.x = Math.PI / 2;
  tubLed.position.set(-7.2, 0.44, -5.5);
  grp.add(tubLed);

  // Auto-tracking 3-walled sterile tiled shower booth with ceiling-anchored shower pipe, drain & reactive stream
  batch.add(getSharedBoxGeo(0.14, 2.55, 2.2, 1.0), s.l3999NatDeckMat, { x: 6.4, y: 1.275, z: -5.5 });
  batch.add(getSharedBoxGeo(0.14, 2.55, 2.2, 1.0), s.l3999NatDeckMat, { x: 9.4, y: 1.275, z: -5.5 });
  batch.add(getSharedBoxGeo(3.0, 2.55, 0.14, 1.0), s.l3999NatDeckMat, { x: 7.9, y: 1.275, z: -6.55 });
  batch.add(getSharedPipeGeometry(0.28, 0.08, 12), s.rimMat, { x: 7.9, y: 2.65, z: -5.5 });
  batch.add(getSharedPipeGeometry(0.03, h - 2.65, 8), s.rimMat, { x: 7.9, y: 2.65 + (h - 2.65) * 0.5, z: -5.5 });
  batch.add(SHARED_GEOS.box, s.fanBodyMat, { x: 7.2, y: 0.015, z: -6.15, sx: 0.28, sy: 0.02, sz: 0.28 }); // drain grate
  batch.add(SHARED_GEOS.box, s.neonColors[0], { x: 6.52, y: 1.4, z: -5.5, sx: 0.05, sy: 0.36, sz: 0.24 });
  const showerStream = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.28, 2.6, 12, 1, true), s.l3999ShowerWaterMat);
  showerStream.position.set(7.9, 1.32, -5.5);
  showerStream.visible = false;
  grp.add(showerStream);
  l3999NatatoriumShowerStream = showerStream;

  // Chrome pool ladder along east pool edge with curved top handrails onto deck
  for (const lzOff of [-0.26, 0.26]) {
    batch.add(getSharedPipeGeometry(0.025, 1.45, 8), s.rimMat, { x: poolMaxX - 0.12, y: 0.05, z: -14.5 + lzOff });
    batch.add(getSharedPipeGeometry(0.025, 0.55, 8), s.rimMat, { x: poolMaxX + 0.14, y: 0.77, z: -14.5 + lzOff, rz: Math.PI / 2 });
    batch.add(getSharedPipeGeometry(0.025, 0.77, 8), s.rimMat, { x: poolMaxX + 0.4, y: 0.385, z: -14.5 + lzOff });
  }
  for (const ryR of [-0.45, -0.2, 0.05]) {
    batch.add(getSharedPipeGeometry(0.018, 0.52, 8), s.rimMat, { x: poolMaxX - 0.12, y: ryR, z: -14.5, rx: Math.PI / 2 });
  }
  // Neon-trimmed Pool Slide tower & sculpted wet trough chute with architectural base/top trim!
  batch.add(getSharedBoxGeo(2.04, 0.12, 2.04, 1.4), s.fanBodyMat, { x: -7.2, y: 0.06, z: -19.2 });
  batch.add(getSharedBoxGeo(2.0, 2.68, 2.0, 1.4), s.l3999NatDeckMat, { x: -7.2, y: 1.46, z: -19.2 });
  batch.add(getSharedBoxGeo(2.24, 0.16, 2.24, 1.4), s.l3999NatDeckMat, { x: -7.2, y: 2.84, z: -19.2 });
  batch.add(SHARED_GEOS.box, s.l3999MagentaCoveMat, { x: -7.2, y: 2.94, z: -19.2, sx: 2.26, sy: 0.06, sz: 2.26 });
  // Visible safety rails on tower deck
  for (const [rxR, rzR, sxR, szR] of [[-8.2, -19.2, 0.06, 2.0], [-7.2, -20.2, 2.0, 0.06]]) {
    batch.add(SHARED_GEOS.box, s.rimMat, { x: rxR, y: 3.45, z: rzR, sx: sxR, sy: 0.06, sz: szR });
  }
  for (const [pxR, pzR] of [[-8.18, -20.18], [-8.18, -18.22], [-6.22, -20.18]]) {
    batch.add(getSharedPipeGeometry(0.03, 0.62, 8), s.rimMat, { x: pxR, y: 3.18, z: pzR });
  }
  // Bright chrome access ladder standing clearly proud of south tower face (z=-18.02!)
  for (const lxOff of [-0.32, 0.32]) {
    batch.add(getSharedPipeGeometry(0.032, 3.35, 8), s.rimMat, { x: -7.2 + lxOff, y: 1.675, z: -18.02 });
    batch.add(getSharedPipeGeometry(0.025, 0.22, 6), s.rimMat, { x: -7.2 + lxOff, y: 2.8, z: -18.14, rx: Math.PI / 2 });
  }
  for (let ry = 0.38; ry <= 2.7; ry += 0.38) {
    batch.add(getSharedPipeGeometry(0.022, 0.64, 8), s.rimMat, { x: -7.2, y: ry, z: -18.02, rz: Math.PI / 2 });
  }
  // Launch collar bridging tower east face cleanly into chute head
  batch.add(getSharedBoxGeo(0.55, 0.2, 1.24, 1.0), s.l3999SoffitWallMat, { x: -6.15, y: 2.7, z: -18.8 });
  const slideStart = new THREE.Vector3(-6.05, 2.7, -18.8);
  const slideEnd = new THREE.Vector3(-2.45, -0.14, -16.25);
  const slideVec = slideEnd.clone().sub(slideStart);
  const slideLen = slideVec.length();
  const slideGroup = new THREE.Group();
  slideGroup.position.copy(slideStart).addScaledVector(slideVec, 0.5);
  slideGroup.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), slideVec.clone().normalize());
  const chuteDeck = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.16, slideLen), s.l3999SlideWhiteMat);
  const chuteWaterBed = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.04, slideLen - 0.06), s.l3999SlideWhiteMat);
  chuteWaterBed.position.set(0, 0.09, 0);
  const chuteRailL = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.42, slideLen), s.l3999SlideWhiteMat);
  chuteRailL.position.set(-0.56, 0.22, 0);
  const chuteRailR = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.42, slideLen), s.l3999SlideWhiteMat);
  chuteRailR.position.set(0.56, 0.22, 0);
  slideGroup.add(chuteDeck, chuteWaterBed, chuteRailL, chuteRailR);
  grp.add(slideGroup);
  // Twin vertical stainless steel A-frame support legs grounded strictly onto the pool basin floor (y=-0.65)
  const midX = (slideStart.x + slideEnd.x) * 0.5;
  const midZ = (slideStart.z + slideEnd.z) * 0.5;
  const midY = (slideStart.y + slideEnd.y) * 0.5 - 0.06;
  const legH = midY - (-0.65);
  for (const lOff of [-0.36, 0.36]) {
    batch.add(getSharedPipeGeometry(0.055, legH, 10), s.rimMat, { x: midX - lOff * 0.58, y: -0.65 + legH * 0.5, z: midZ + lOff * 0.82 });
  }
  batch.add(getSharedPipeGeometry(0.04, 0.84, 8), s.rimMat, { x: midX, y: 0.45, z: midZ, rx: Math.PI / 2, ry: -0.6 });

  // Poolside deck chairs with slim side rails, coral cushions & draped white pool towels facing pool
  for (const dcX of [-3.4, 0, 3.4]) {
    for (const [lx, lz] of [[-0.28, -0.68], [0.28, -0.68], [-0.28, 0.68], [0.28, 0.68]]) {
      batch.add(getSharedPipeGeometry(0.022, 0.22, 6), s.rimMat, { x: dcX + lx, y: 0.11, z: -7.2 + lz });
    }
    batch.add(SHARED_GEOS.box, s.rimMat, { x: dcX, y: 0.22, z: -7.2, sx: 0.7, sy: 0.06, sz: 1.65 });
    for (const arX of [-0.33, 0.33]) {
      batch.add(SHARED_GEOS.box, s.rimMat, { x: dcX + arX, y: 0.275, z: -7.2, sx: 0.04, sy: 0.05, sz: 1.56 });
    }
    batch.add(SHARED_GEOS.box, s.l3999RedSeatMat, { x: dcX, y: 0.29, z: -7.4, sx: 0.6, sy: 0.08, sz: 1.08 });
    batch.add(SHARED_GEOS.box, s.l3999RedSeatMat, { x: dcX, y: 0.52, z: -6.7, rx: -0.55, sx: 0.6, sy: 0.08, sz: 0.7 });
    // Draped crisp white pool towel across seat
    batch.add(SHARED_GEOS.box, s.l4WhitePillarMat, { x: dcX, y: 0.34, z: -7.32, sx: 0.52, sy: 0.02, sz: 0.44 });
  }

  // Poolside vending machine (Mixologist's Delight / Moth Jelly per Wiki!) & feathered organic sand patch (Level 290)
  batch.add(getSharedBoxGeo(1.06, 2.04, 0.84, 1.5), s.l3999AttendantUniformMat, { x: 8.6, y: 1.02, z: -13.5, ry: -Math.PI / 2 });
  batch.add(SHARED_GEOS.box, s.l3999VendingMat, { x: 8.17, y: 1.12, z: -13.5, ry: -Math.PI / 2, sx: 0.94, sy: 1.48, sz: 0.05 });
  batch.add(SHARED_GEOS.plane, s.l3999SandAlphaMat, { x: -7.8, y: 0.012, z: -12.6, rx: -Math.PI / 2, sx: 2.3, sy: 2.0 });

  // Open side lattice windows looking out to endless Void starfields + seamless repeating -Z corridor portal!
  for (const [rxSide, zSpan] of [[-9.8, -11.0], [9.8, -11.0]]) {
    batch.add(SHARED_GEOS.plane, s.l3999VoidStarMat, {
      x: rxSide + (rxSide < 0 ? -4.5 : 4.5),
      y: h * 0.48,
      z: zSpan,
      ry: rxSide < 0 ? Math.PI / 2 : -Math.PI / 2,
      sx: 30.0,
      sy: 10.0,
    });
  }

  // Rising warm vapor steam sprites (34°C humid atmosphere)
  const steamMat = new THREE.SpriteMaterial({
    map: createGlowSpriteTexture("#f2a6ff"),
    transparent: true,
    opacity: 0.2,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  for (const [sx0, sz0, isShower] of [[-7.5, -5.5, false], [-7.0, -5.0, false], [-2.0, -13.0, false], [2.4, -15.5, false], [7.9, -5.5, true]]) {
    const sp = new THREE.Sprite(steamMat);
    sp.position.set(sx0, isShower ? 1.8 : 0.9, sz0);
    sp.scale.set(isShower ? 1.8 : 3.4, isShower ? 2.6 : 2.2, 1);
    sp.userData = { baseY: isShower ? 1.5 : 0.7, phase: Math.random() * Math.PI * 2, isShower };
    grp.add(sp);
    l3999NatatoriumSteamSprites.push(sp);
  }

  // Step pad on east side of hot tub rim for natural walk-in immersion
  batch.add(getSharedBoxGeo(0.55, 0.36, 1.1, 1.2), s.l3999NatDeckMat, { x: -5.2, y: 0.18, z: -5.5 });

  batch.flushTo(grp);
  // Infinite corridor: pool hallway lights scale smoothly with room index!
  const pl1 = new THREE.PointLight(0xe842ff, 4.2, 24, 1.3);
  pl1.position.set(0, 5.2, -14.5);
  const pl2 = new THREE.PointLight(0x4ee8ff, 3.2, 20, 1.4);
  pl2.position.set(0, 4.2, -4.5);
  grp.add(pl1, pl2);

  scene.add(grp);
  l3999NatatoriumGroup = grp;

  // Seamless ZERO-GAP repeating north pool halls appended dynamically as player explores deeper along -Z!
  // Room 0 ends cleanly at z = -26.0; Hall idx (1,2,3...) spans [pzC - 14.0 .. pzC + 14.0] with pzC = -40.0 - (idx-1)*28.0!
  const makeExtraPoolHall = (idx) => {
    const pzC = -40.0 - (idx - 1) * 28.0;
    const hGrp = new THREE.Group();
    const hb = new ChunkInstanceBatcher();
    // Floor slabs exactly 28.0m deep (pzC-14.0 .. pzC+14.0) — 0.00m seam gap!
    for (const [x0, x1, z0, z1] of [
      [-10, 10, pzC - 14.0, pzC - 5.0],
      [-10, 10, pzC + 5.0, pzC + 14.0],
      [-10, -5.5, pzC - 5.0, pzC + 5.0],
      [5.5, 10, pzC - 5.0, pzC + 5.0],
    ]) {
      hb.add(getSharedBoxGeo(x1 - x0, 0.1, z1 - z0, 2.0), s.l3999NatDeckMat, {
        x: (x0 + x1) * 0.5,
        y: -0.05,
        z: (z0 + z1) * 0.5,
      });
    }
    hb.add(getSharedBoxGeo(11.0, 0.1, 10.0, 1.6), s.l3999PoolTileMat, { x: 0, y: -0.7, z: pzC });
    for (const [rx, rz, rw, rd] of [
      [0, pzC - 5.05, 11.2, 0.1],
      [0, pzC + 5.05, 11.2, 0.1],
      [-5.55, pzC, 0.1, 10.0],
      [5.55, pzC, 0.1, 10.0],
    ]) {
      hb.add(getSharedBoxGeo(rw, 0.72, rd, 1.6), s.l3999PoolTileMat, { x: rx, y: -0.34, z: rz });
    }
    hb.add(getSharedBoxGeo(4.0, 0.22, 0.7, 1.4), s.l3999PoolTileMat, { x: 0, y: -0.33, z: pzC + 4.65 });
    hb.add(getSharedBoxGeo(4.0, 0.22, 0.7, 1.4), s.l3999PoolTileMat, { x: 0, y: -0.54, z: pzC + 3.95 });
    // Waterline neon LED strips matching Room 0
    for (const [wxL, matL] of [[-5.46, idx % 2 === 0 ? s.neonColors[0] : s.l3999MagentaCoveMat], [5.46, idx % 2 === 0 ? s.l3999MagentaCoveMat : s.neonColors[0]]]) {
      hb.add(SHARED_GEOS.box, matL, { x: wxL, y: -0.14, z: pzC, sx: 0.06, sy: 0.06, sz: 9.8 });
    }
    // Pool chrome ladder (with 3 horizontal rungs matching Room 0) + 2 deck chairs + neon ceiling cove band per hall
    for (const lzOff of [-0.26, 0.26]) {
      hb.add(getSharedPipeGeometry(0.025, 1.45, 8), s.rimMat, { x: 5.38, y: 0.05, z: pzC + lzOff });
      hb.add(getSharedPipeGeometry(0.025, 0.55, 8), s.rimMat, { x: 5.64, y: 0.77, z: pzC + lzOff, rz: Math.PI / 2 });
      hb.add(getSharedPipeGeometry(0.025, 0.77, 8), s.rimMat, { x: 5.9, y: 0.385, z: pzC + lzOff });
    }
    for (const ryR of [-0.45, -0.2, 0.05]) {
      hb.add(getSharedPipeGeometry(0.018, 0.52, 8), s.rimMat, { x: 5.38, y: ryR, z: pzC, rx: Math.PI / 2 });
    }
    const extraColliders = [];
    for (const dcX of [-3.4, 3.4]) {
      for (const [lx, lz] of [[-0.28, -0.68], [0.28, -0.68], [-0.28, 0.68], [0.28, 0.68]]) {
        hb.add(getSharedPipeGeometry(0.022, 0.22, 6), s.rimMat, { x: dcX + lx, y: 0.11, z: pzC + 7.2 + lz });
      }
      hb.add(SHARED_GEOS.box, s.rimMat, { x: dcX, y: 0.22, z: pzC + 7.2, sx: 0.7, sy: 0.06, sz: 1.65 });
      hb.add(SHARED_GEOS.box, s.l3999RedSeatMat, { x: dcX, y: 0.29, z: pzC + 7.0, sx: 0.62, sy: 0.08, sz: 1.1 });
      hb.add(SHARED_GEOS.box, s.l3999RedSeatMat, { x: dcX, y: 0.52, z: pzC + 7.7, rx: -0.55, sx: 0.62, sy: 0.08, sz: 0.7 });
      extraColliders.push({ minX: dcX - 0.35, maxX: dcX + 0.35, minZ: pzC + 6.38, maxZ: pzC + 8.02 });
    }
    hGrp.userData.colliders = extraColliders;
    const wm = new THREE.Mesh(new THREE.PlaneGeometry(11.0, 10.0), natWaterMat);
    wm.rotation.x = -Math.PI / 2;
    wm.position.set(0, -0.06, pzC);
    hGrp.add(wm);
    hb.add(getSharedBoxGeo(20.0, 0.36, 28.0, 3.0), s.l3999NatWallMat, { x: 0, y: h + 0.18, z: pzC });
    for (const sxW of [-9.8, 9.8]) {
      hb.add(getSharedBoxGeo(0.4, 0.95, 28.0, 2.0), s.l3999NatWallMat, { x: sxW, y: 0.475, z: pzC });
      hb.add(getSharedBoxGeo(0.4, Math.max(0.4, h - 4.8), 28.0, 2.0), s.l3999NatWallMat, { x: sxW, y: 4.8 + Math.max(0.4, h - 4.8) * 0.5, z: pzC });
      for (let mz = pzC - 13.0; mz <= pzC + 13.0; mz += 3.25) {
        hb.add(SHARED_GEOS.box, s.l3999MullionMat, { x: sxW, y: 2.88, z: mz, sx: 0.16, sy: 3.9, sz: 0.12 });
      }
      hb.add(SHARED_GEOS.plane, s.l3999NightMirrorGlassMat, { x: sxW + (sxW < 0 ? 0.06 : -0.06), y: 2.88, z: pzC, ry: sxW < 0 ? Math.PI / 2 : -Math.PI / 2, sx: 28.0, sy: 3.86 });
      hb.add(SHARED_GEOS.plane, s.l3999VoidStarMat, {
        x: sxW + (sxW < 0 ? -4.5 : 4.5),
        y: h * 0.48,
        z: pzC,
        ry: sxW < 0 ? Math.PI / 2 : -Math.PI / 2,
        sx: 28.0,
        sy: 10.0,
      });
    }
    hb.add(SHARED_GEOS.box, s.l4GlassFrameMat, { x: 0, y: h - 0.04, z: pzC, sx: 13.2, sy: 0.08, sz: 0.28 });
    hb.add(SHARED_GEOS.box, idx % 2 === 0 ? s.l3999MagentaCoveMat : s.neonColors[0], { x: 0, y: h - 0.11, z: pzC, sx: 13.0, sy: 0.08, sz: 0.18 });
    if (idx === 2) {
      // Soft nocturnal end-haze backdrop preventing distant sunset sky leak at the horizon of the corridor
      hb.add(getSharedBoxGeo(20.0, h, 0.4, 2.0), s.l3999NatWallMat, { x: 0, y: h * 0.5, z: pzC - 13.9 });
    }
    const hLight = new THREE.PointLight(idx % 2 === 0 ? 0xe842ff : 0x4ee8ff, 4.0, 28, 1.3);
    hLight.position.set(0, h - 1.2, pzC);
    hGrp.add(hLight);
    hb.flushTo(hGrp);
    return hGrp;
  };
  l3999NatatoriumData = {
    pool: { minX: poolMinX, maxX: poolMaxX, minZ: poolMinZ, maxZ: poolMaxZ, floorY: -0.65 },
    showerPos: { x: 7.9, z: -5.5 },
    slidePos: { x: -7.2, z: -18.0 },
    vendingPos: { x: 8.1, z: -13.5 },
    sandPos: { x: -7.8, z: -12.6 },
    makeExtraPoolHall,
    colliders: [
      // Slide tower base only (hot tub is now hollowed & enterable!)
      { minX: -8.2, maxX: -6.2, minZ: -20.2, maxZ: -18.2 },
      // Shower walls
      { minX: 6.33, maxX: 6.47, minZ: -6.6, maxZ: -4.4 },
      { minX: 9.33, maxX: 9.47, minZ: -6.6, maxZ: -4.4 },
      { minX: 6.4, maxX: 9.4, minZ: -6.62, maxZ: -6.48 },
      // Deck chairs
      { minX: -3.75, maxX: -3.05, minZ: -8.02, maxZ: -6.38 },
      { minX: -0.35, maxX: 0.35, minZ: -8.02, maxZ: -6.38 },
      { minX: 3.05, maxX: 3.75, minZ: -8.02, maxZ: -6.38 },
      // Poolside vending machine (rotated -PI/2 at x=8.6, z=-13.5)
      { minX: 8.15, maxX: 9.05, minZ: -14.05, maxZ: -12.95 },
    ],
  };
  state.l3999NatatoriumRooms = new Map();
  // Pre-seed rooms 1 & 2 seamlessly ahead along -Z
  for (const rIdx of [1, 2]) {
    const rm = makeExtraPoolHall(rIdx);
    grp.add(rm);
    state.l3999NatatoriumRooms.set(rIdx, rm);
  }
  void ox;
  void oz;
}

function toggleL3999NatatoriumTransition() {
  audio.playNatatoriumTransition();
  state.l3999NatPortalOpen = !state.l3999NatPortalOpen;
  if (state.l3999NatPortalOpen) {
    state.l3999Tasks.natatorium = true;
    addLog("[NEON NATATORIUM] 視界外の空間が静かに開通しました。サウスプラザ南のアーチから、転移なしでそのまま紫ネオンプール（約34℃）へ歩いて入れます。");
  } else {
    addLog("[THE FINAL ARCADE] サウスプラザ南の境界扉が再び静かに閉じました。");
  }
  refreshL3999RosatinWindows();
  state.player.crouching = false;
  state.l3999NatatoriumArmed = false;
  state.l3999CrouchCharge = 0;
  if (ui.natatoriumCharge) ui.natatoriumCharge.classList.add("hidden");
  updateHudTelemetry();
}

function executeInteraction() {
  if (state.currentLevelId === "level_3999" && state.player.feetY >= L3999_ROSATIN_SKY_Y - 2.0) {
    if (Math.hypot(state.player.x - 16.8, state.player.z - 31.45) < 3.2) {
      openL3999Modal("HOTEL_ELEVATOR", `Rosatin Hotel エレベーター (${state.l3999HotelFloor}F)`);
      return;
    }
    if (Math.hypot(state.player.x - 12.0, state.player.z - 38.2) < 3.2) {
      openL3999Modal("ROSATIN_KEY_BOARD", `Rosatin Hotel 白い鍵ボード (${state.l3999HotelFloor}F)`);
      return;
    }
    addLog(`[ROSATIN HOTEL ${state.l3999HotelFloor}F] 窓の外一面にピンクの雲海（The Plane of Clouds）が広がっています。エレベーターで 1F のモールへ戻れます。`);
    return;
  }
  if (state.currentLevelId === "level_3999" && state.l3999MallFloor >= 2 && state.player.feetY >= getL3999MallUpperY(state.l3999MallFloor) - 2.0) {
    openL3999Modal("MALL_ELEVATOR", `The Final Arcade エレベーター (${state.l3999MallFloor}F)`);
    return;
  }
  if (state.currentLevelId === "level_3999" && state.player.z >= L3999_NAT_ANCHOR_Z && l3999NatatoriumData) {
    const [lx, lz] = toNatLocal(state.player.x, state.player.z);
    if (l3999NatatoriumData.slidePos && Math.hypot(lx - l3999NatatoriumData.slidePos.x, lz - l3999NatatoriumData.slidePos.z) < 2.6) {
      state.l3999SlideAnim = { t: 0, dur: 1.35 };
      audio.playPuddleSplash();
      addLog("[SLIDE] ネオンスライダーを一気に滑り降り、温かい Paradis Water へ飛び込みました！");
      return;
    }
    if (l3999NatatoriumData.vendingPos && Math.hypot(lx - l3999NatatoriumData.vendingPos.x, lz - l3999NatatoriumData.vendingPos.z) < 2.6) {
      const nowMs = performance.now();
      if (nowMs < state.l3999VendingCooldownUntil) {
        addLog("[POOL VENDING] 自動補充中です…少々お待ちください。");
        return;
      }
      state.l3999VendingCooldownUntil = nowMs + 1500;
      state.l3999Snacks += 1;
      audio.playKeyPickup();
      addLog(`[POOL VENDING] Mixologist's Delight / Moth Jelly を入手（累計 ${state.l3999Snacks} 個）。期限切れになることはありません。`);
      return;
    }
    if (l3999NatatoriumData.sandPos && Math.hypot(lx - l3999NatatoriumData.sandPos.x, lz - l3999NatatoriumData.sandPos.z) < 2.2) {
      audio.playSpatialShiftHum();
      addLog("[SAND PATCH] 稀な砂だまりに触れました。さらに深く潜り込めば Level 290 へ至るという噂があります…");
      return;
    }
    if (Math.hypot(lx - l3999NatatoriumData.showerPos.x, lz - l3999NatatoriumData.showerPos.z) < 2.8) {
      audio.playSteamBurst();
      addLog("[SHOWER] 自動追従シャワーが温水を調整しました。自己洗浄タイルが瞬時に清潔さを保ちます。");
    } else {
      addLog("[NEON NATATORIUM] 無限に続く温水 Paradis Water プール群（約34℃）。奥(+Z)へ進み続けるか、北のアーチからそのままモールへ戻れます。");
    }
    return;
  }
  const item = chunkManager.findNearestInteractable(state.player.x, state.player.z, 3.0, state.player.feetY);
  if (!item) {
    addLog("周囲にインタラクト可能な対象がありません。");
    return;
  }

  if (item.triggerType === "LORE_HINT") {
    const kind = item.context?.kind;
    if (kind === "PINK_PAPER") {
      const t = state.l3999Tasks;
      const mark = (v) => (v ? "✓" : " ");
      const doneAll = t.arcade && t.food && t.key && t.natatorium;
      audio.playDoorTransition();
      addLog(
        `[ピンクのくしゃくしゃな紙] [${mark(t.arcade)}]アーケードで遊ぶ [${mark(t.food)}]フードコート自販機 [${mark(t.key)}]Rosatinの鍵 [${mark(t.natatorium)}]Neon Natatorium到達${doneAll ? " → すべて達成！回転扉から現実へ帰還できます！" : ""}`
      );
      return;
    }
    if (kind === "VENDING_SNACK") {
      const nowMs = performance.now();
      if (nowMs < state.l3999VendingCooldownUntil) {
        addLog("[VENDING] 棚を自動補充中です…少々お待ちください。");
        return;
      }
      state.l3999VendingCooldownUntil = nowMs + 1500;
      state.l3999Snacks += 1;
      state.l3999Tasks.food = true;
      audio.playKeyPickup();
      addLog(`[VENDING] Almond Water を投入しスナックを入手しました（累計 ${state.l3999Snacks} 個 / 棚は自動補充済み）。`);
      return;
    }
    if (kind === "ARCADE_PLAY") {
      state.l3999Prizes += 1;
      state.l3999Tasks.arcade = true;
      const score = 12000 + Math.floor(Math.random() * 88000);
      audio.playElevatorChime();
      addLog(`[ARCADE] ハイスコア ${score} 達成！ 景品（Object 13 相当・累計 ${state.l3999Prizes} 個）を獲得しました。`);
      return;
    }
    if (kind === "ROSATIN_CUSTOMIZE") {
      const themes = [
        ["ネオンピンク", 0xff70d9],
        ["クールシアン", 0x62eeff],
        ["夕暮れアンバー", 0xffa852],
        ["静寂ホワイト", 0xf4f0ff],
      ];
      state.l3999RoomThemeIdx = (state.l3999RoomThemeIdx + 1) % themes.length;
      const [label, colHex] = themes[state.l3999RoomThemeIdx];
      const m3999 = materialCache.getMaterials("level_3999")?.shared;
      if (m3999?.l3999RosatinRoomLightMat) m3999.l3999RosatinRoomLightMat.color.setHex(colHex);
      audio.playFlashlightClick(true);
      addLog(`[ROSATIN ROOM] Phenomenon 9×14：客室 ${item.context.roomSlot} の照明テーマを「${label}」にカスタマイズしました。`);
      return;
    }
    if (kind === "NATATORIUM_PORTAL") {
      toggleL3999NatatoriumTransition();
      return;
    }
    if (kind === "UNBREAKABLE_GLASS") {
      audio.playGlassKnock();
      addLog(item.context.msg);
      return;
    }
    if (kind === "MALL_ELEVATOR") {
      openL3999Modal("MALL_ELEVATOR", "The Final Arcade エレベーター (1F〜49F)");
      return;
    }
    if (kind === "HOTEL_ELEVATOR") {
      openL3999Modal("HOTEL_ELEVATOR", "Rosatin Hotel エレベーター (1F〜399F)");
      return;
    }
    if (kind === "ROSATIN_KEY_BOARD") {
      openL3999Modal("ROSATIN_KEY_BOARD", `Rosatin Hotel 白い鍵ボード (${state.l3999HotelFloor}F)`);
      return;
    }
    if (kind === "ROSATIN_ROOM_DOOR") {
      const slot = item.context.roomSlot;
      const roomNum = `${state.l3999HotelFloor}${slot}`;
      if (state.l3999HeldKey === slot) {
        if (state.l3999UnlockedRooms.has(slot)) {
          state.l3999UnlockedRooms.delete(slot);
          addLog(`[ROSATIN ROOM] 客室 ${roomNum} を施錠しました。`);
        } else {
          state.l3999UnlockedRooms.add(slot);
          addLog(`[ROSATIN ROOM] 鍵 ${roomNum} で客室ドアを解錠しました！室内はあなたの好みに自在にカスタマイズ可能です。`);
        }
        audio.playKeyPickup();
        refreshL3999RoomDoors();
      } else if (state.l3999OtherKeys.has(slot)) {
        addLog(`[ROSATIN ROOM] 客室 ${roomNum} の鍵は現在ほかの放浪者が保持しています。`);
      } else {
        addLog(`[ROSATIN ROOM] 客室 ${roomNum} は施錠されています。中央ロビーの白いボードで鍵 ${roomNum} を取ってください。`);
      }
      return;
    }
    audio.playDoorTransition();
    addLog(item.context?.msg || item.label);
    return;
  }

  if (item.triggerType === "PICKUP_KEY") {
    if (!state.hasLevelKey) {
      state.hasLevelKey = true;
      audio.playKeyPickup();
      for (const km of keyPickupMeshes) {
        km.visible = false;
      }
      for (const gs of keyGlintSprites) {
        gs.visible = false;
      }
      addLog("Object 2 (Level Key) を取得しました！ The Hub の全金属扉を解錠できます。");
      updateHudTelemetry();
    }
    return;
  }

  if (item.triggerType === "HUB_SEQ_STEP_B") {
    state.hubSequenceStep = "door_a_after_b";
    audio.playDoorTransition();
    addLog("Door [B] を通過しました。次は隣接する Door [A] を起動してください。");
    return;
  }

  if (item.type === "OUTLET_WALL" && state.currentLevelId === "level_1") {
    if (state.blackoutActive) {
      addLog("[BLACKOUT] 停電中のため壁コンセントから給電できません（Nキーで壁面ノークリップのみ可能）。");
    } else {
      audio.playDoorTransition();
      addLog("[OUTLET] 壁コンセントは通電中です（デバイス充電可 / Nキーで壁面ノークリップ）。");
    }
    return;
  }

  const result = evaluateTransition({
    currentLevelId: state.currentLevelId,
    triggerType: item.triggerType,
    worldSeed: state.worldSeed,
    playerPos: { x: state.player.x, z: state.player.z },
    context: {
      ...item.context,
      hasLevelKey: state.hasLevelKey,
      sequenceStep: state.hubSequenceStep,
      currentFloor: state.l1FloorNumber,
    },
  });

  if (!result.allowed) {
    addLog(`[DENIED] ${result.reason}`);
    return;
  }

  audio.playDoorTransition();
  triggerGlitchFlash();
  if (result.ruleId === "L1_FLOOR_CHANGE") {
    state.l1FloorNumber = result.targetFloor;
    switchLevel("level_1", result.spawnPos, result.reason, { l1FloorNumber: state.l1FloorNumber });
    return;
  }
  state.hubSequenceStep = "none";
  switchLevel(result.targetLevelId, result.spawnPos, result.reason);
}

function executeNoclip() {
  const col = chunkManager.resolveCollision(state.player.x, state.player.z, PLAYER_RADIUS, state.player.feetY);
  const nearest = chunkManager.findNearestInteractable(state.player.x, state.player.z, 3.2, state.player.feetY);
  const triggerType =
    state.currentLevelId === "level_1" &&
    (col.nearbyGlitchWall?.cellType === CELL_TYPES.OUTLET_WALL ||
      nearest?.triggerType === TRIGGER_TYPES.OUTLET_NOCLIP)
      ? TRIGGER_TYPES.OUTLET_NOCLIP
      : TRIGGER_TYPES.NOCLIP_WALL;

  const result = evaluateTransition({
    currentLevelId: state.currentLevelId,
    triggerType,
    worldSeed: state.worldSeed,
    playerPos: { x: state.player.x, z: state.player.z },
    context: {},
  });

  if (!result.allowed) {
    addLog(`[NOCLIP FAILED] ${result.reason}`);
    return;
  }

  audio.playNoclipGlitch();
  triggerGlitchFlash();
  switchLevel(result.targetLevelId, result.spawnPos, result.reason);
}

// ---------------------------------------------------------------------------
// Input & Pointer Lock Events
// ---------------------------------------------------------------------------
document.addEventListener("pointerlockchange", () => {
  state.pointerLocked = document.pointerLockElement === renderer.domElement;
  if (!state.pointerLocked && state.started) {
    ui.hudPrompt.textContent = "クリックで視点復帰 / WASD移動 / Spaceジャンプ / C(Ctrl)しゃがみ / F懐中電灯 / E調べる";
  }
});

document.addEventListener("mousemove", (ev) => {
  if (!state.pointerLocked) return;
  state.player.yaw -= ev.movementX * 0.0022;
  state.player.pitch = Math.max(
    -1.48,
    Math.min(1.48, state.player.pitch - ev.movementY * 0.0022)
  );
});

window.addEventListener("keydown", (ev) => {
  if (!state.started) return;
  const code = ev.code;
  if (code === "Space") {
    ev.preventDefault();
  }
  state.keysPressed.add(code);

  if (code === "Space" && !state.spectatorMode && state.player.grounded) {
    state.player.vy = JUMP_VELOCITY;
    state.player.grounded = false;
    audio.playJump();
  } else if (code === "KeyC" && !state.spectatorMode && !state.player.swimming && !(state.currentLevelId === "level_37" && getL37DeepPitAt(state.player.x, state.player.z))) {
    state.player.crouching = !state.player.crouching;
  } else if (code === "KeyT") {
    toggleSpectatorMode();
  } else if (code === "KeyF") {
    state.flashlightOn = !state.flashlightOn;
    flashlight.visible = state.flashlightOn;
    flashlight.castShadow = state.flashlightOn;
    renderer.shadowMap.autoUpdate = state.flashlightOn;
    if (state.flashlightOn) renderer.shadowMap.needsUpdate = true;
    audio.playFlashlightClick(state.flashlightOn);
    updateHudTelemetry();
  } else if (code === "KeyE") {
    executeInteraction();
  } else if (code === "KeyN") {
    executeNoclip();
  } else if (code === "KeyM") {
    const muted = audio.toggleMute();
    addLog(muted ? "オーディオをミュートしました (M)。" : "オーディオを再開しました (M)。");
  } else if (code === "KeyH") {
    state.hudVisible = !state.hudVisible;
    ui.hud.classList.toggle("hidden", !state.hudVisible);
  } else if (code === "KeyV") {
    state.camcorderVisible = !state.camcorderVisible;
    if (ui.camcorderVignette) {
      ui.camcorderVignette.classList.toggle("hidden", !state.camcorderVisible);
    }
  } else if (code === "KeyG") {
    state.entitiesEnabled = !state.entitiesEnabled;
    if (!state.entitiesEnabled) {
      smilerGroup.visible = false;
      l2SmilerGroup.visible = false;
    }
    addLog(`[ENTITY] エンティティ出現: ${state.entitiesEnabled ? "ON" : "OFF"} (Gキーで切替)`);
  }
});

window.addEventListener("keyup", (ev) => {
  state.keysPressed.delete(ev.code);
});

renderer.domElement.addEventListener("click", () => {
  if (state.started && !state.pointerLocked && renderer.domElement.requestPointerLock) {
    renderer.domElement.requestPointerLock();
  }
  audio.init();
});

window.addEventListener("resize", () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

ui.btnEnter.addEventListener("click", () => {
  const seedVal = ui.seedInput.value.trim() || "1999";
  const startLevel = ui.levelSelect.value || "level_0";
  state.worldSeedStr = seedVal;
  state.worldSeed = hashStringToSeed(seedVal);
  state.started = true;
  state.entitiesEnabled = Boolean(ui.entitiesToggle?.checked);
  state.l1FloorNumber = 2;
  state.hasLevelKey = false;
  state.hubSequenceStep = "none";

  ui.overlay.classList.add("hidden");
  audio.init();
  switchLevel(startLevel, { x: 1.5, z: 1.5 }, `シード "${seedVal}" で ${getLevelData(startLevel).name} へ進入`, { l1FloorNumber: 2 });
  addLog(`[BUILD] ${APP_VERSION.version} (${APP_VERSION.updatedAt}) — ${APP_VERSION.summary}`);
  if (ui.spectatorToggle?.checked) {
    toggleSpectatorMode(true);
  } else if (state.spectatorMode) {
    toggleSpectatorMode(false);
  }
  if (renderer.domElement.requestPointerLock) {
    renderer.domElement.requestPointerLock();
  }
});

function populateWikiModal() {
  const cards = Object.values(LEVELS)
    .map(
      (lvl) => `
      <div class="wiki-card">
        <h3>${escapeHtml(lvl.name)}</h3>
        <p class="wiki-meta">クラス: <strong>${escapeHtml(lvl.survivalClass.label)}</strong> | MMO: <code>${escapeHtml(lvl.mmoInstanceMode)}</code></p>
        <p>${escapeHtml(lvl.environment.description)}</p>
        <p class="wiki-links">
          一次Markdown: <code>${escapeHtml(lvl.sourcePagePath)}</code><br/>
          画像: <code>${escapeHtml(lvl.textures.wall.wikiFile)}</code><br/>
          出典: <a href="${lvl.wikiUrl}" target="_blank" rel="noopener">${lvl.wikiUrl}</a> (${LICENSE_INFO.name})
        </p>
      </div>`
    )
    .join("");
  ui.wikiModalBody.innerHTML = cards;
}

ui.btnWikiModal.addEventListener("click", () => {
  populateWikiModal();
  ui.wikiModal.classList.remove("hidden");
});

ui.btnCloseModal.addEventListener("click", () => {
  ui.wikiModal.classList.add("hidden");
});

// ---------------------------------------------------------------------------
// Main Simulation & Render Loop
// ---------------------------------------------------------------------------
let lastTime = performance.now();
let driftCheckAccum = 0;
const shiftFrustum = new THREE.Frustum();
const shiftProjMatrix = new THREE.Matrix4();
const shiftProbeVec = new THREE.Vector3();

function updatePointLightPool(elapsedSec, currentLightHex, levelData) {
  const env = levelData.environment;
  const isolatedOnly = state.blackoutActive || (state.currentLevelId === "level_3999" && state.player.z >= L3999_NAT_ANCHOR_Z);
  if (isolatedOnly && state.currentLevelId !== "level_1") {
    for (const pt of pointLightPool) pt.intensity = 0;
    return;
  }

  const { cx: pcx, cz: pcz } = chunkManager.worldToChunk(state.player.x, state.player.z);
  const candidates = [];
  for (let dz = -1; dz <= 1; dz += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      const chunk = chunkManager.chunks.get(`${state.currentLevelId}:${pcx + dx}:${pcz + dz}`);
      if (!chunk) continue;
      for (const lt of chunk.lights) {
        if (isolatedOnly && !lt.subZone) continue;
        const ddx = lt.x - state.player.x;
        const ddz = lt.z - state.player.z;
        const ddy = lt.y - 1.5 - state.player.feetY;
        candidates.push({ lt, distSq: ddx * ddx + ddz * ddz + ddy * ddy * 4.0 });
      }
    }
  }
  candidates.sort((a, b) => a.distSq - b.distSq);

  const range =
    state.currentLevelId === "the_hub"
      ? 24
      : state.currentLevelId === "level_1"
      ? 20
      : state.currentLevelId === "level_2"
      ? 14
      : state.currentLevelId === "level_0"
      ? 12.5
      : 16;
  const decay =
    state.currentLevelId === "the_hub"
      ? 1.35
      : state.currentLevelId === "level_2"
      ? 1.7
      : state.currentLevelId === "level_0"
      ? 1.85
      : 1.45;
  const baseIntensity = env.lightIntensity || 1.3;

  for (let i = 0; i < POINT_LIGHT_POOL_SIZE; i += 1) {
    const pt = pointLightPool[i];
    if (i >= candidates.length) {
      pt.intensity = 0;
      continue;
    }
    const { lt } = candidates[i];
    pt.position.set(lt.x, lt.y - 0.32, lt.z);
    pt.distance = range;
    pt.decay = decay;
    pt.color.setHex(lt.lightTint || currentLightHex);
    let flicker = env.lightFlicker
      ? 0.92 + 0.08 * Math.sin(elapsedSec * 19 + (lt.flickerPhase || 0))
      : 1.0;
    if (state.currentLevelId === "level_2" && (lt.stutter || state.l2TremorActiveTimer > 0)) {
      const stutterWave = Math.sin(elapsedSec * 29 + (lt.flickerPhase || 0) * 3.1);
      const gate = Math.sin(elapsedSec * 3.7 + (lt.flickerPhase || 0));
      if (state.l2TremorActiveTimer > 0) {
        flicker *= stutterWave > 0.25 ? 0.28 : 1.05;
      } else if (gate > 0.52 && stutterWave > 0.35) {
        flicker *= 0.22;
      }
    }
    pt.intensity = baseIntensity * flicker;
  }
}

function updateAtmosphere(dt, elapsedSec) {
  const levelData = getLevelData(state.currentLevelId);
  const env = levelData.environment;
  const mats = materialCache.getMaterials(state.currentLevelId);
  const s = mats.shared;

  state.smilerCooldown = Math.max(0, state.smilerCooldown - dt);
  state.thermalLogCooldown = Math.max(0, state.thermalLogCooldown - dt);

  const subZone = state.currentLevelId === "level_1" ? getPlayerSubZone(state.player.x, state.player.z) : null;
  const nextSubKind = subZone ? subZone.kind : null;
  if (nextSubKind !== state.currentSubZone) {
    state.currentSubZone = nextSubKind;
    if (nextSubKind === "warehouse") {
      addLog("[WAREHOUSE] 倍高倉庫エリアへ進入（気温34℃・独立電源のため停電時も安全）");
    } else if (nextSubKind === "maintenance") {
      addLog("[MAINTENANCE HALL] 白壁の保守通路へ進入（水たまりなし・独立電源）");
    }
  }

  if (env.blackoutIntervalSec > 0) {
    state.blackoutTimer += dt;
    if (!state.blackoutActive && state.blackoutTimer >= env.blackoutIntervalSec) {
      state.blackoutActive = true;
      state.blackoutTimer = 0;
      audio.playBlackout(true);
      ui.blackoutBanner.classList.remove("hidden");
      addLog(
        state.currentLevelId === "level_1"
          ? "[BLACKOUT] 照明と壁コンセントの電源が遮断されました！懐中電灯 (F) を確保、倉庫・保守通路へ退避できます。"
          : "[BLACKOUT] 照明電源が遮断されました！懐中電灯 (F) を確保してください！"
      );
    } else if (state.blackoutActive && state.blackoutTimer >= env.blackoutDurationSec) {
      state.blackoutActive = false;
      state.blackoutTimer = 0;
      audio.playBlackout(false);
      ui.blackoutBanner.classList.add("hidden");
      smilerGroup.visible = false;
      addLog("[POWER RESTORED] 蛍光灯が再点灯しました。");
    }
  }

  // Entity behaviors (active ONLY when state.entitiesEnabled === true)
  if (
    !state.spectatorMode &&
    state.entitiesEnabled &&
    state.currentLevelId === "level_1" &&
    state.blackoutActive &&
    !state.flashlightOn &&
    state.currentSubZone === null
  ) {
    if (!smilerGroup.visible) {
      const dist = 10.5;
      smilerGroup.position.set(
        state.player.x - Math.sin(state.player.yaw) * dist,
        1.5,
        state.player.z - Math.cos(state.player.yaw) * dist
      );
      smilerGroup.lookAt(state.player.x, 1.5, state.player.z);
      smilerGroup.visible = true;
    } else {
      const dx = state.player.x - smilerGroup.position.x;
      const dz = state.player.z - smilerGroup.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.3) {
        const step = Math.min(dist, 1.4 * dt);
        smilerGroup.position.x += (dx / dist) * step;
        smilerGroup.position.z += (dz / dist) * step;
      }
      smilerGroup.lookAt(state.player.x, 1.5, state.player.z);
      if (dist < 2.1 && state.smilerCooldown <= 0) {
        state.smilerCooldown = 5.0;
        state.player.hazardDip = -0.18;
        const inv = dist > 0.05 ? 1 / dist : 1;
        state.player.knockbackVx = dx * inv * 4.5;
        state.player.knockbackVz = dz * inv * 4.5;
        triggerGlitchFlash();
        audio.playBlackout(true);
        addLog("[ENTITY 3] 暗闇で Smiler が接近！懐中電灯 (F) を点灯して撃退してください！");
      }
    }
  } else {
    smilerGroup.visible = false;
  }

  if (
    !state.spectatorMode &&
    state.entitiesEnabled &&
    state.currentLevelId === "level_2" &&
    !state.flashlightOn &&
    state.smilerCooldown <= 0
  ) {
    if (!l2SmilerGroup.visible) {
      const dist = 12.0;
      l2SmilerGroup.position.set(
        state.player.x - Math.sin(state.player.yaw) * dist,
        1.45,
        state.player.z - Math.cos(state.player.yaw) * dist
      );
      l2SmilerGroup.lookAt(state.player.x, 1.45, state.player.z);
      l2SmilerGroup.visible = true;
    } else {
      l2SmilerGroup.lookAt(state.player.x, 1.45, state.player.z);
      const dist = Math.hypot(state.player.x - l2SmilerGroup.position.x, state.player.z - l2SmilerGroup.position.z);
      if (dist < 4.0) {
        l2SmilerGroup.visible = false;
        state.smilerCooldown = 14.0;
      }
    }
  } else {
    if (l2SmilerGroup.visible && state.flashlightOn) {
      state.smilerCooldown = 12.0;
    }
    l2SmilerGroup.visible = false;
  }

  let currentLightHex = env.lightColor;
  if (env.hueShiftColors && env.hueShiftColors.length > 0) {
    const idx = Math.floor(elapsedSec / 12) % env.hueShiftColors.length;
    currentLightHex = env.hueShiftColors[idx];
    mats.ceilingEmissiveMat.color.setHex(currentLightHex);
  } else {
    mats.ceilingEmissiveMat.color.setHex(state.blackoutActive ? 0x0b0b0c : env.lightColor);
  }

  ambientLight.intensity =
    state.blackoutActive
      ? state.currentLevelId === "level_1" && state.currentSubZone !== null
        ? 0.34
        : 0.03
      : env.ambientIntensity;
  updatePointLightPool(elapsedSec, currentLightHex, levelData);

  // The Hub multi-language wall-mounted TV broadcast cycle (every 8s)
  if (state.currentLevelId === "the_hub" && mats.shared?.newsTvCanvas && mats.shared?.newsTvTex) {
    state.tvTimer += dt;
    if (state.tvTimer >= 8.0) {
      state.tvTimer = 0;
      state.tvChannelIdx = (state.tvChannelIdx + 1) % NEWS_BROADCASTS.length;
      paintNewsBroadcastCanvas(mats.shared.newsTvCanvas, state.tvChannelIdx);
      mats.shared.newsTvTex.needsUpdate = true;
    }
  }

  // Manila Room passive dwell-time exit (Wiki: remaining for extended period leads to Level 1 or Level 2)
  if (state.currentLevelId === "manila_room") {
    state.manilaDwellSec += dt;
    if (state.manilaDwellSec >= 10 && state.manilaWarnStep < 1) {
      state.manilaWarnStep = 1;
      addLog("[MANILA ROOM] 壁紙の安らぎにより五感が鈍くなっていく…（このまま滞在すると別階層へ移行します）");
    } else if (state.manilaDwellSec >= 20 && state.manilaWarnStep < 2) {
      state.manilaWarnStep = 2;
      addLog("[MANILA ROOM] 壁の奥からの囁きが強まる……（まもなく Level 1 / Level 2 へ空間転移）");
    } else if (state.manilaDwellSec >= 30) {
      const res = evaluateTransition({
        currentLevelId: "manila_room",
        triggerType: TRIGGER_TYPES.MANILA_REST,
        worldSeed: state.worldSeed,
        playerPos: { x: state.player.x, z: state.player.z },
        context: {},
      });
      if (res.allowed) {
        audio.playDoorTransition();
        triggerGlitchFlash();
        switchLevel(res.targetLevelId, res.spawnPos, res.reason);
        return;
      }
    }
  }

  // Level 1 sparse ambient concrete water drips
  if (state.currentLevelId === "level_1") {
    state.dripTimer -= dt;
    if (state.dripTimer <= 0) {
      state.dripTimer = 7.0 + Math.random() * 7.0;
      if (state.currentSubZone !== "maintenance") {
        audio.playWaterDrip();
      }
    }
  }

  // Level 2 seismic tremors, pipe clanks, steam wisps, sparks & thermal extremity detection
  if (state.currentLevelId === "level_2") {
    state.l2TremorTimer += dt;
    if (state.l2TremorTimer >= 42.0) {
      state.l2TremorTimer = 0;
      state.l2TremorActiveTimer = 2.4;
      audio.playTremor();
      addLog("[SEISMIC] 環太平洋帯並みの地震を検知 — 保守坑道が振動しています");
    }
    if (state.l2TremorActiveTimer > 0) {
      state.l2TremorActiveTimer = Math.max(0, state.l2TremorActiveTimer - dt);
    }

    state.l2ClankTimer -= dt;
    if (state.l2ClankTimer <= 0) {
      state.l2ClankTimer = 12.0 + Math.random() * 9.0;
      audio.playPipeClank();
    }

    if (state.thermalLogCooldown <= 0) {
      const { cx: pcx, cz: pcz } = chunkManager.worldToChunk(state.player.x, state.player.z);
      const curChunk = chunkManager.chunks.get(`level_2:${pcx}:${pcz}`);
      if (curChunk) {
        for (const p of curChunk.props) {
          if (p.kind !== "STEAM_VENT" && p.kind !== "COLD_VENT") continue;
          if (Math.hypot(state.player.x - p.x, state.player.z - p.z) <= 2.8) {
            state.thermalLogCooldown = 25.0;
            if (p.kind === "STEAM_VENT") {
              audio.playSteamBurst();
              addLog("[THERMAL] 蒸気管周辺が高温（60〜100℃）に達しています — 高圧蒸気に注意");
            } else {
              addLog("[THERMAL] 通気口からの極寒気流と霜を観測 — 周囲の蒸気エリアと極端な温度差");
            }
            break;
          }
        }
      }
    }
  }

  // Grounded Object 2 Level Key glint (brighter flare when flashlight shines near it)
  if (!state.hasLevelKey && keyGlintSprites.length > 0 && s?.keyGlintMat) {
    let peakFlare = 0.14;
    const fwdX = -Math.sin(state.player.yaw);
    const fwdZ = -Math.cos(state.player.yaw);
    for (const gs of keyGlintSprites) {
      if (!gs.visible) continue;
      const dx = gs.position.x - state.player.x;
      const dz = gs.position.z - state.player.z;
      const dist = Math.hypot(dx, dz) || 1;
      const dot = (dx / dist) * fwdX + (dz / dist) * fwdZ;
      const litByFlashlight = state.flashlightOn && dist < 15.0 && dot > 0.78;
      const pulse = 0.85 + 0.15 * Math.sin(elapsedSec * 4.2);
      const sc = litByFlashlight ? 0.92 * pulse : dist < 7.0 ? 0.48 * pulse : 0.28;
      gs.scale.set(sc, sc, 1);
      if (litByFlashlight) peakFlare = Math.max(peakFlare, 0.72);
      else if (dist < 7.0) peakFlare = Math.max(peakFlare, 0.28);
    }
    s.keyGlintMat.opacity = peakFlare;
  }

  for (const sp of steamPlumes) {
    const cycle = (elapsedSec * 0.45 + sp.phase) % 1.0;
    const dir = sp.riseDir || -1;
    sp.sprite.position.y = sp.baseY + dir * cycle * 0.9;
    const sc = 0.85 + cycle * 0.95;
    sp.sprite.scale.set(sc, sc, 1);
  }
  for (const spark of sparkMeshes) {
    const burst = Math.sin(elapsedSec * 43 + spark.position.x) * Math.sin(elapsedSec * 17 + spark.position.z);
    spark.visible = burst > 0.55;
  }
  for (const rotor of ventFanRotors) {
    rotor.rotation.x += dt * 7.5;
  }

  // Level 11 erratic strobe traffic lights
  if (state.currentLevelId === "level_11" && l11TrafficLights.length > 0) {
    for (const tl of l11TrafficLights) {
      const strobe = Math.floor(elapsedSec * 4.5 + tl.phase) % 3;
      tl.redOrb.visible = strobe === 0;
      tl.yelOrb.visible = strobe === 1;
      tl.grnOrb.visible = strobe === 2;
    }
  }

  // SkyDome tracking + live water ripple normal offset + area HUD tracking
  if (skyDomeMesh.visible) {
    skyDomeMesh.position.set(state.player.x, state.player.feetY, state.player.z);
  }
  if (s?.poolWaterNormalTex && (state.currentLevelId === "level_37" || state.currentLevelId === "level_178_eta" || state.currentLevelId === "level_3999")) {
    s.poolWaterNormalTex.offset.x = (elapsedSec * 0.045) % 1;
    s.poolWaterNormalTex.offset.y = (elapsedSec * 0.032) % 1;
  }
  if (state.currentLevelId === "level_3999" && s?.l3999WalkwayBeltMat?.map) {
    s.l3999WalkwayBeltMat.map.offset.y = -(elapsedSec * 0.85) % 1;
  }
  if (state.currentLevelId === "level_3999") {
    const insideRosatinNow =
      state.player.z < L3999_NAT_ANCHOR_Z &&
      state.player.x >= 5.0 &&
      state.player.x <= 19.0 &&
      state.player.z >= 29.0 &&
      state.player.z <= 43.0;
    const inCloudAltitude = Math.max(0, Math.min(1, (state.player.feetY - 11.0) / 8.0));
    const targetHotelBlend = insideRosatinNow ? 1 : 0;
    state.l3999HotelBlend += (targetHotelBlend - state.l3999HotelBlend) * Math.min(1, dt * 3.5);
    // Portal-style continuous crossfade across South Plaza doorway (z=68..76 -> 0.0..1.0)!
    const portalRatio = state.l3999NatPortalOpen
      ? Math.max(0, Math.min(1, (state.player.z - 68.0) / 8.0))
      : state.player.z >= L3999_NAT_ANCHOR_Z ? 1 : 0;
    state.l3999FogBlend += (portalRatio - state.l3999FogBlend) * Math.min(1, dt * 6.0);
    const b = state.l3999FogBlend;
    const hb = state.l3999HotelBlend;
    if (!window.__brAerialClear && (Math.abs(b) > 0.001 || Math.abs(hb) > 0.001 || inCloudAltitude > 0.001)) {
      const rMix = (0x1e * (1 - hb) + 0x52 * hb) * (1 - b) + 0x28 * b;
      const gMix = (0x14 * (1 - hb) + 0x22 * hb) * (1 - b) + 0x0d * b;
      const bMix = (0x32 * (1 - hb) + 0x48 * hb) * (1 - b) + 0x42 * b;
      const cr = rMix * (1 - inCloudAltitude) + 0xf2 * inCloudAltitude;
      const cg = gMix * (1 - inCloudAltitude) + 0xa6 * inCloudAltitude;
      const cb = bMix * (1 - inCloudAltitude) + 0xd8 * inCloudAltitude;
      if (scene.fog) {
        scene.fog.color.setRGB(cr / 255, cg / 255, cb / 255);
        scene.fog.density = 0.011 + b * 0.022 + hb * 0.003 + inCloudAltitude * 0.002;
      }
      if (scene.background) scene.background.setRGB(cr / 255, cg / 255, cb / 255);
      const ar = (0x3b * (1 - hb) + 0xff * hb) * (1 - b) + 0x9a * b;
      const ag = (0x2a * (1 - hb) + 0x92 * hb) * (1 - b) + 0x36 * b;
      const ab = (0x58 * (1 - hb) + 0xd8 * hb) * (1 - b) + 0xff * b;
      ambientLight.color.setRGB(ar / 255, ag / 255, ab / 255);
      ambientLight.intensity = 0.24 + hb * 0.26 + b * 0.14 + inCloudAltitude * 0.22;
      sunsetDirLight.intensity = 3.1 * (1 - b * 0.92) * (1 - hb * 0.7);
    }
    if (l3999NatatoriumWaterMat?.uniforms?.uTime) {
      l3999NatatoriumWaterMat.uniforms.uTime.value = elapsedSec;
    }
    if (l3999ElevatorDoorAnim > 0) {
      l3999ElevatorDoorAnim = Math.max(0, l3999ElevatorDoorAnim - dt);
      const slide = Math.sin(Math.min(1, l3999ElevatorDoorAnim / 1.3) * Math.PI) * 0.58;
      for (const ed of l3999ElevatorDoorMeshes) {
        const { baseX, baseZ, cosR, sinR, sign } = ed.userData;
        ed.position.x = baseX + sign * slide * cosR;
        ed.position.z = baseZ - sign * slide * sinR;
      }
    }
    if (l3999NatatoriumShowerStream && l3999NatatoriumData) {
      const [slx, slz] = toNatLocal(state.player.x, state.player.z);
      const nearShower =
        Math.hypot(slx - l3999NatatoriumData.showerPos.x, slz - l3999NatatoriumData.showerPos.z) < 2.2;
      l3999NatatoriumShowerStream.visible = nearShower;
    }
    if (l3999NatatoriumSteamSprites.length > 0) {
      const [stlx, stlz] = toNatLocal(state.player.x, state.player.z);
      for (const sp of l3999NatatoriumSteamSprites) {
        const { baseY, phase, isShower } = sp.userData;
        const nearShower =
          isShower &&
          l3999NatatoriumData &&
          Math.hypot(stlx - l3999NatatoriumData.showerPos.x, stlz - l3999NatatoriumData.showerPos.z) < 2.8;
        sp.position.y = baseY + ((elapsedSec * 0.35 + phase) % 1.4);
        sp.material.opacity = isShower ? (nearShower ? 0.38 : 0.05) : 0.2 + Math.sin(elapsedSec * 1.4 + phase) * 0.04;
      }
    }
  }
  if (s?.l37CausticsTex && state.currentLevelId === "level_37") {
    s.l37CausticsTex.offset.x = (elapsedSec * 0.028) % 1;
    s.l37CausticsTex.offset.y = (-elapsedSec * 0.021) % 1;
  }
  if (s?.l37CausticsTexB && state.currentLevelId === "level_37") {
    s.l37CausticsTexB.offset.x = (-elapsedSec * 0.019) % 1;
    s.l37CausticsTexB.offset.y = (elapsedSec * 0.024) % 1;
  }
  if (state.currentLevelId === "level_37") {
    for (const grp of chunkMeshes.values()) {
      grp.traverse((obj) => {
        if (obj.userData?.isL37WaterShader && obj.material?.uniforms?.uTime) {
          obj.material.uniforms.uTime.value = elapsedSec;
        }
      });
    }
    // Underwater jade fog, abyss darkening, vignette & dampened acoustics when eyes drop below waterline inside deep pit/basin
    const eyeY = state.player.feetY + state.player.eyeHeight;
    const inPitSub = getL37DeepPitAt(state.player.x, state.player.z) !== null;
    const submergedDepth = inPitSub ? Math.max(0, L37_WATER_SURFACE_Y - eyeY) : 0;
    const env = LEVELS.level_37.environment;
    if (submergedDepth > 0.01 && scene.fog) {
      const tDepth = Math.min(1, submergedDepth / 4.2);
      const rCol = (0x08 / 255) * (1 - tDepth) + (0x01 / 255) * tDepth;
      const gCol = (0x54 / 255) * (1 - tDepth) + (0x1a / 255) * tDepth;
      const bCol = (0x47 / 255) * (1 - tDepth) + (0x16 / 255) * tDepth;
      scene.fog.color.setRGB(rCol, gCol, bCol);
      scene.fog.density = 0.22 + tDepth * 0.20;
      if (scene.background?.isColor) scene.background.copy(scene.fog.color);
      if (ui.underwaterVignette) {
        ui.underwaterVignette.style.opacity = `${(0.45 + tDepth * 0.38).toFixed(2)}`;
      }
      audio.setUnderwater(true, submergedDepth);
    } else if (scene.fog) {
      scene.fog.color.setHex(env.fogColor);
      scene.fog.density = window.__brAerialClear ? 0.0011 : env.fogDensity;
      if (scene.background?.isColor) scene.background.setHex(env.fogColor);
      if (ui.underwaterVignette) ui.underwaterVignette.style.opacity = "0";
      if (audio.underwaterActive) audio.setUnderwater(false, 0);
    }
  }
  if (state.currentLevelId === "level_3999" && state.player.z >= L3999_NAT_ANCHOR_Z) {
    if (state.currentAreaId !== "neon_natatorium_active") {
      state.currentAreaId = "neon_natatorium_active";
      ui.hudLevelSub.textContent = "Neon Natatorium（約34.0℃ / 紫の虚空）";
    }
    return;
  }
  const { cx: areaCx, cz: areaCz } = chunkManager.worldToChunk(state.player.x, state.player.z);
  const curAreaChunk = chunkManager.chunks.get(`${state.currentLevelId}:${areaCx}:${areaCz}`);
  if (curAreaChunk?.areaId && curAreaChunk.areaId !== state.currentAreaId) {
    state.currentAreaId = curAreaChunk.areaId;
    ui.hudLevelSub.textContent = curAreaChunk.areaName || levelData.subtitle;
    addLog(`[AREA] ${curAreaChunk.areaName}`);
  }
}

function animate(now) {
  requestAnimationFrame(animate);
  const dt = Math.min(0.05, (now - lastTime) / 1000);
  lastTime = now;
  const elapsedSec = now / 1000;

  if (state.started) {
    const levelData = getLevelData(state.currentLevelId);

    if (state.keysPressed.has("ArrowLeft") || state.keysPressed.has("KeyQ")) {
      state.player.yaw += 1.9 * dt;
    }
    if (state.keysPressed.has("ArrowRight")) {
      state.player.yaw -= 1.9 * dt;
    }

    let forward = 0;
    let strafe = 0;
    if (state.keysPressed.has("KeyW") || state.keysPressed.has("ArrowUp")) forward += 1;
    if (state.keysPressed.has("KeyS") || state.keysPressed.has("ArrowDown")) forward -= 1;
    if (state.keysPressed.has("KeyD")) strafe += 1;
    if (state.keysPressed.has("KeyA")) strafe -= 1;

    if (state.spectatorMode) {
      const flyUp =
        (state.keysPressed.has("Space") ? 1 : 0) -
        (state.keysPressed.has("KeyC") ||
        state.keysPressed.has("ControlLeft") ||
        state.keysPressed.has("ControlRight")
          ? 1
          : 0);
      const isSprinting = state.keysPressed.has("ShiftLeft") || state.keysPressed.has("ShiftRight");
      const flySpeed = isSprinting ? 22.0 : 10.5;
      state.player.eyeHeight += (STAND_EYE_HEIGHT - state.player.eyeHeight) * Math.min(1, dt * 12);
      state.player.landDip = 0;
      state.player.hazardDip = 0;
      state.player.bobPhase = 0;

      let moveX = 0;
      let moveY = flyUp * flySpeed * dt;
      let moveZ = 0;
      if (forward !== 0 || strafe !== 0) {
        const len = Math.hypot(forward, strafe);
        const nf = forward / len;
        const ns = strafe / len;
        const cosP = Math.cos(state.player.pitch);
        const sinP = Math.sin(state.player.pitch);
        const sinY = Math.sin(state.player.yaw);
        const cosY = Math.cos(state.player.yaw);
        const fwdX = -sinY * cosP;
        const fwdY = sinP;
        const fwdZ = -cosY * cosP;
        const rightX = cosY;
        const rightZ = -sinY;
        moveX += (fwdX * nf + rightX * ns) * flySpeed * dt;
        moveY += fwdY * nf * flySpeed * dt;
        moveZ += (fwdZ * nf + rightZ * ns) * flySpeed * dt;
      }

      const movedSpec = moveX !== 0 || moveY !== 0 || moveZ !== 0;
      if (movedSpec) {
        state.player.x += moveX;
        state.player.feetY = Math.max(-20, Math.min(120, state.player.feetY + moveY));
        state.player.z += moveZ;
        const streamRes = chunkManager.update(state.player.x, state.player.z);
        if (streamRes.loadedKeys.length > 0 || streamRes.unloadedKeys.length > 0) {
          updateChunkVisibility();
        }
        updateHudTelemetry();
      }

      state.player.y = state.player.feetY + state.player.eyeHeight;
      camera.position.set(state.player.x, state.player.y, state.player.z);
      camera.rotation.order = "YXZ";
      camera.rotation.y = state.player.yaw;
      camera.rotation.x = state.player.pitch;

      if (state.pointerLocked) {
        ui.hudPrompt.textContent =
          "SPEC [T解除] | WASD 3D飛行 | Space 上昇 | C・Ctrl 下降 | Shift 高速 | E 調べる";
      }
      updateAtmosphere(dt, elapsedSec);
    } else {
      const isCrouching =
        !state.player.swimming &&
        (state.player.crouching ||
          state.keysPressed.has("ControlLeft") ||
          state.keysPressed.has("ControlRight"));
      const targetEyeH = isCrouching ? CROUCH_EYE_HEIGHT : STAND_EYE_HEIGHT;
      state.player.eyeHeight += (targetEyeH - state.player.eyeHeight) * Math.min(1, dt * 12);

      // Damped impulse knockback from hazards + false puddle cooldown
      if (state.player.falsePuddleCooldown > 0) {
        state.player.falsePuddleCooldown = Math.max(0, state.player.falsePuddleCooldown - dt);
      }
      const damp = Math.exp(-8 * dt);
      state.player.knockbackVx *= damp;
      state.player.knockbackVz *= damp;
      if (Math.abs(state.player.knockbackVx) < 0.02) state.player.knockbackVx = 0;
      if (Math.abs(state.player.knockbackVz) < 0.02) state.player.knockbackVz = 0;

      const moving = forward !== 0 || strafe !== 0;
      let vx = state.player.knockbackVx * dt;
      let vz = state.player.knockbackVz * dt;
      let speed = WALK_SPEED;

      if (moving) {
        const len = Math.hypot(forward, strafe);
        const nf = forward / len;
        const ns = strafe / len;
        speed = isCrouching
          ? CROUCH_SPEED
          : state.keysPressed.has("ShiftLeft") || state.keysPressed.has("ShiftRight")
          ? SPRINT_SPEED
          : WALK_SPEED;

        const sinY = Math.sin(state.player.yaw);
        const cosY = Math.cos(state.player.yaw);
        vx += (-sinY * nf + cosY * ns) * speed * dt;
        vz += (-cosY * nf - sinY * ns) * speed * dt;
      }

      const prevPlayerX = state.player.x;
      const prevPlayerZ = state.player.z;

      const prevActivePit = state.currentLevelId === "level_37" ? getL37DeepPitAt(prevPlayerX, prevPlayerZ) : null;
      const swimDrag = state.player.swimming ? 0.62 : 1.0;

      // Smooth physical vertical elevator ride (Mall 1F..49F & Rosatin 1F..399F through real pink Cloud Sea!)
      const elevActive = Boolean(state.currentLevelId === "level_3999" && state.l3999ElevRide);
      if (elevActive) {
        state.l3999ElevRide.t += dt;
        const eu = Math.min(1, state.l3999ElevRide.t / Math.max(0.05, state.l3999ElevRide.dur));
        const smooth = eu * eu * (3 - 2 * eu);
        state.player.feetY = state.l3999ElevRide.startY + (state.l3999ElevRide.targetY - state.l3999ElevRide.startY) * smooth;
        state.player.vy = 0;
        state.player.grounded = true;
        if (eu >= 1) {
          const doneRide = state.l3999ElevRide;
          state.l3999ElevRide = null;
          state.l3999ActiveUpperZone = doneRide.floor >= 2 ? doneRide.scope : null;
          if (doneRide.scope === "mall") {
            refreshL3999MallElevation();
          }
          addLog(
            doneRide.scope === "hotel"
              ? doneRide.floor >= 2
                ? `[ROSATIN HOTEL] ${doneRide.floor}F 到着。窓の外に固体のピンク雲海が広がっています。`
                : "[ROSATIN HOTEL] 1F 到着。雲海の下のモール空間へ戻りました。"
              : `[THE FINAL ARCADE] ${doneRide.floor}F / 49F 到着。下方に y=0 の夕暮れ駐車場が見えます。`
          );
        }
      }
      // Drive water slide animation cleanly in world coords (mapped from Natatorium local chute!)
      const slideActive = Boolean(state.currentLevelId === "level_3999" && state.player.z >= L3999_NAT_ANCHOR_Z && state.l3999SlideAnim);
      if (slideActive) {
        state.l3999SlideAnim.t += dt;
        const u = Math.min(1, state.l3999SlideAnim.t / state.l3999SlideAnim.dur);
        const [swx, swz] = toNatWorld(-6.05 + u * 3.45, -18.8 + u * 2.4);
        state.player.x = swx;
        state.player.z = swz;
        // Ride exactly flush along chute deck (-6.05,2.7 -> -2.6,0.06), then splash down to pool floor (-0.65)
        state.player.feetY =
          u < 0.88
            ? 2.7 * (1 - u / 0.88) + 0.06 * (u / 0.88)
            : 0.06 - 0.71 * ((u - 0.88) / 0.12);
        state.player.vy = 0;
        state.player.grounded = false;
        if (u >= 1) {
          state.l3999SlideAnim = null;
          state.player.feetY = -0.65;
          state.player.grounded = true;
        }
      }
      if (!slideActive && !elevActive && (moving || vx !== 0 || vz !== 0 || state.currentLevelId === "level_3999")) {
        // High-speed moving walkway assist in Level 3999 ("The Final Arcade")
        if (state.currentLevelId === "level_3999" && state.player.z < L3999_NAT_ANCHOR_Z && state.player.feetY < 5.0) {
          const { cx: wcx, cz: wcz } = chunkManager.worldToChunk(state.player.x, state.player.z);
          const wChunk = chunkManager.chunks.get(`level_3999:${wcx}:${wcz}`);
          if (wChunk?.subZones) {
            for (const sz of wChunk.subZones) {
              if (
                sz.kind === "walkway" &&
                state.player.x >= sz.minX &&
                state.player.x <= sz.maxX &&
                state.player.z >= sz.minZ &&
                state.player.z <= sz.maxZ
              ) {
                vx += (sz.dirX || 0) * (sz.speed || 3.2) * dt;
                vz += (sz.dirZ || 0) * (sz.speed || 3.2) * dt;
                break;
              }
            }
          }
        }
        let nextX = state.player.x + vx * swimDrag;
        let nextZ = state.player.z + vz * swimDrag;
        if (state.currentLevelId === "level_3999" && state.l3999ActiveUpperZone === "hotel" && state.player.feetY >= L3999_ROSATIN_SKY_Y - 2.0) {
          // Upper Rosatin sky floor perimeter + internal desk & elevator cab colliders
          nextX = Math.max(5.6, Math.min(18.4, nextX));
          nextZ = Math.max(29.6, Math.min(42.4, nextZ));
          for (const c of [
            { minX: 10.1, maxX: 13.9, minZ: 38.8, maxZ: 39.6 },
            { minX: 15.6, maxX: 18.0, minZ: 29.35, maxZ: 30.65 },
          ]) {
            const cxC = Math.max(c.minX, Math.min(nextX, c.maxX));
            const czC = Math.max(c.minZ, Math.min(nextZ, c.maxZ));
            const dx = nextX - cxC;
            const dz = nextZ - czC;
            const dSq = dx * dx + dz * dz;
            if (dSq < PLAYER_RADIUS * PLAYER_RADIUS) {
              const d = Math.sqrt(dSq) || 1e-5;
              nextX = cxC + (dx / d) * PLAYER_RADIUS;
              nextZ = czC + (dz / d) * PLAYER_RADIUS;
            }
          }
        } else if (state.currentLevelId === "level_3999" && state.l3999ActiveUpperZone === "mall" && state.l3999MallFloor >= 2 && state.player.feetY >= getL3999MallUpperY(state.l3999MallFloor) - 2.0) {
          // U-shaped Mall upper sky-lobby bounds (strictly excludes central Rosatin tower shaft!)
          nextX = Math.max(-23.2, Math.min(47.2, nextX));
          nextZ = Math.max(24.4, Math.min(41.4, nextZ));
          const sxMin = 4.3, sxMax = 19.7, szMin = 28.4;
          if (nextX > sxMin && nextX < sxMax && nextZ > szMin) {
            const dN = Math.abs(nextZ - szMin);
            const dW = Math.abs(nextX - sxMin);
            const dE = Math.abs(sxMax - nextX);
            if (dN <= dW && dN <= dE) nextZ = szMin;
            else if (dW <= dE) nextX = sxMin;
            else nextX = sxMax;
          }
        } else if (state.currentLevelId === "level_3999" && nextZ >= L3999_NAT_ANCHOR_Z - 0.1) {
          // Inside physically connected Neon Natatorium (world z >= 72.0): convert to local coords for exact colliders & infinite +Z rooms!
          let [lx, lz] = toNatLocal(nextX, nextZ);
          lx = Math.max(-9.1, Math.min(9.1, lx));
          // Only let player pass north back out into South Plaza when the portal door is actually OPEN!
          if (lz > -0.3 && (!state.l3999NatPortalOpen || Math.abs(lx) > 1.8)) {
            lz = -0.3;
          }
          const curIdx = lz >= -26.0 ? 0 : Math.floor((-26.0 - lz) / 28) + 1;
          if (l3999NatatoriumGroup && l3999NatatoriumData?.makeExtraPoolHall) {
            for (const want of [curIdx, curIdx + 1, curIdx + 2]) {
              if (want >= 1 && !state.l3999NatatoriumRooms.has(want)) {
                const rm = l3999NatatoriumData.makeExtraPoolHall(want);
                l3999NatatoriumGroup.add(rm);
                state.l3999NatatoriumRooms.set(want, rm);
              }
            }
            for (const [kIdx, rm] of state.l3999NatatoriumRooms.entries()) {
              if (Math.abs(kIdx - curIdx) > 3) {
                l3999NatatoriumGroup.remove(rm);
                disposeChunkGroup(rm);
                state.l3999NatatoriumRooms.delete(kIdx);
              }
            }
          }
          if (l3999NatatoriumData?.colliders) {
            const hdx = lx - (-7.2);
            const hdz = lz - (-5.5);
            const hd = Math.hypot(hdx, hdz);
            const inTubStep = lx > -5.7 && Math.abs(hdz) < 0.72;
            if (!inTubStep && hd > 1.72 - PLAYER_RADIUS && hd < 2.15 + PLAYER_RADIUS) {
              const targetR = hd < 1.93 ? Math.max(0.2, 1.72 - PLAYER_RADIUS) : 2.15 + PLAYER_RADIUS;
              const inv = hd > 1e-5 ? 1 / hd : 1;
              lx = -7.2 + hdx * inv * targetR;
              lz = -5.5 + hdz * inv * targetR;
            }
            const allNatColliders = [...l3999NatatoriumData.colliders];
            if (state.l3999NatatoriumRooms) {
              for (const rm of state.l3999NatatoriumRooms.values()) {
                if (Array.isArray(rm.userData?.colliders)) allNatColliders.push(...rm.userData.colliders);
              }
            }
            for (const c of allNatColliders) {
              const cxC = Math.max(c.minX, Math.min(lx, c.maxX));
              const czC = Math.max(c.minZ, Math.min(lz, c.maxZ));
              const dx = lx - cxC;
              const dz = lz - czC;
              const dSq = dx * dx + dz * dz;
              if (dSq < PLAYER_RADIUS * PLAYER_RADIUS) {
                const d = Math.sqrt(dSq) || 1e-5;
                lx = cxC + (dx / d) * PLAYER_RADIUS;
                lz = czC + (dz / d) * PLAYER_RADIUS;
              }
            }
          }
          [nextX, nextZ] = toNatWorld(lx, lz);
        } else {
          const resolved = chunkManager.resolveCollision(
            nextX,
            nextZ,
            PLAYER_RADIUS,
            state.player.feetY
          );
          nextX = resolved.x;
          nextZ = resolved.z;
        }
        // Keep player strictly inside the circular L37_DEEP_PIT shaft cylinder once submerged below y=-0.15m
        if (prevActivePit && state.player.feetY < -0.15) {
          const dPit = Math.hypot(nextX - prevActivePit.pit.x, nextZ - prevActivePit.pit.z);
          const maxR = Math.max(0.25, prevActivePit.shaftR - PLAYER_RADIUS);
          if (dPit > maxR) {
            const inv = 1 / Math.max(1e-6, dPit);
            nextX = prevActivePit.pit.x + (nextX - prevActivePit.pit.x) * inv * maxR;
            nextZ = prevActivePit.pit.z + (nextZ - prevActivePit.pit.z) * inv * maxR;
          }
        }
        if (
          state.currentLevelId === "level_178_eta" ||
          state.currentLevelId === "level_188" ||
          state.currentLevelId === "level_37" ||
          (state.currentLevelId === "level_3999" && state.player.z >= L3999_NAT_ANCHOR_Z)
        ) {
          const MAX_STEP_UP = state.currentLevelId === "level_178_eta" ? 0.28 : 0.42;
          const curGroundY = getLevelGroundY(state.currentLevelId, prevPlayerX, prevPlayerZ, state.player.feetY);
          const refFeetY = state.player.grounded
            ? Math.max(state.player.feetY, curGroundY)
            : state.player.feetY;
          if (getLevelGroundY(state.currentLevelId, nextX, prevPlayerZ, refFeetY) - refFeetY > MAX_STEP_UP) {
            nextX = prevPlayerX;
          }
          if (getLevelGroundY(state.currentLevelId, nextX, nextZ, refFeetY) - refFeetY > MAX_STEP_UP) {
            nextZ = prevPlayerZ;
          }
        }
        state.player.x = nextX;
        state.player.z = nextZ;

        if (!(state.currentLevelId === "level_3999" && state.player.z >= L3999_NAT_ANCHOR_Z)) {
          const streamRes = chunkManager.update(state.player.x, state.player.z);
          if (streamRes.loadedKeys.length > 0 || streamRes.unloadedKeys.length > 0) {
            updateChunkVisibility();
            updateHudTelemetry();
          }
        }
      }

      // Level 3999 intentional crouch-hold + turn-around continuous rewrite into / out of Neon Natatorium
      if (state.currentLevelId === "level_3999" && !state.spectatorMode) {
        const insideRosatin =
          state.player.z < L3999_NAT_ANCHOR_Z &&
          isInRosatinFootprint(state.player.x, state.player.z);
        const CHARGE_REQ = 1.8;
        if (!insideRosatin && isCrouching) {
          state.l3999CrouchCharge = Math.min(CHARGE_REQ, state.l3999CrouchCharge + dt);
          if (ui.natatoriumCharge && ui.natatoriumChargeFill && ui.natatoriumChargeLabel) {
            ui.natatoriumCharge.classList.remove("hidden");
            const pct = Math.min(100, (state.l3999CrouchCharge / CHARGE_REQ) * 100);
            ui.natatoriumChargeFill.style.width = `${pct.toFixed(1)}%`;
            ui.natatoriumChargeLabel.textContent = state.l3999NatatoriumArmed
              ? "そのまま後ろを振り返ってください"
              : state.l3999NatatoriumActive
                ? "元のモールへの気配… (しゃがみ継続)"
                : "背後の湿度が変わっていく… (しゃがみ継続)";
          }
          if (state.l3999CrouchCharge >= CHARGE_REQ && !state.l3999NatatoriumArmed) {
            state.l3999NatatoriumArmed = true;
            state.l3999ArmedYaw = state.player.yaw;
            audio.playSpatialShiftHum();
          }
        } else {
          if (state.l3999NatatoriumArmed) {
            state.l3999CrouchCharge = Math.max(0, state.l3999CrouchCharge - dt * 0.45);
            if (state.l3999CrouchCharge <= 0.1) {
              state.l3999NatatoriumArmed = false;
              if (ui.natatoriumCharge) ui.natatoriumCharge.classList.add("hidden");
            }
          } else {
            state.l3999CrouchCharge = 0;
            if (ui.natatoriumCharge) ui.natatoriumCharge.classList.add("hidden");
          }
        }
        if (state.l3999NatatoriumArmed && Math.cos(state.player.yaw - state.l3999ArmedYaw) < -0.5) {
          toggleL3999NatatoriumTransition();
        }
      } else if (ui.natatoriumCharge && !ui.natatoriumCharge.classList.contains("hidden")) {
        ui.natatoriumCharge.classList.add("hidden");
      }

      if (ENABLE_L0_NON_EUCLIDEAN_SHIFT && state.currentLevelId === "level_0") {
        state.l0ShiftTimer += dt;
        state.l0ShiftDistAccum += Math.hypot(state.player.x - prevPlayerX, state.player.z - prevPlayerZ);
        if (state.l0ShiftLogCooldown > 0) {
          state.l0ShiftLogCooldown = Math.max(0, state.l0ShiftLogCooldown - dt);
        }
        const curCoord = chunkManager.worldToChunk(state.player.x, state.player.z);
        const curKey = `${curCoord.cx}:${curCoord.cz}`;
        const crossedChunk = state.l0LastChunkKey !== "" && curKey !== state.l0LastChunkKey;
        state.l0LastChunkKey = curKey;

        if (state.l0ShiftTimer >= 3.5 && (state.l0ShiftDistAccum >= 4.5 || crossedChunk)) {
          camera.position.set(
            state.player.x,
            state.player.feetY + state.player.eyeHeight + state.player.landDip + state.player.hazardDip,
            state.player.z
          );
          camera.rotation.order = "YXZ";
          camera.rotation.y = state.player.yaw;
          camera.rotation.x = state.player.pitch;
          camera.updateMatrixWorld();
          shiftProjMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
          shiftFrustum.setFromProjectionMatrix(shiftProjMatrix);

          const forwardX = -Math.sin(state.player.yaw);
          const forwardZ = -Math.cos(state.player.yaw);
          const isPointVisible = (wx, wz) => {
            for (const py of [0.2, 1.6, 3.0]) {
              shiftProbeVec.set(wx, py, wz);
              if (shiftFrustum.containsPoint(shiftProbeVec)) return true;
            }
            return false;
          };

          const shiftRes = chunkManager.tryNonEuclideanShift(
            state.player.x,
            state.player.z,
            forwardX,
            forwardZ,
            { isPointVisible }
          );
          if (shiftRes.shifted) {
            state.l0ShiftTimer = 0;
            state.l0ShiftDistAccum = 0;
            audio.playSpatialShiftHum();
            if (state.l0ShiftLogCooldown <= 0) {
              state.l0ShiftLogCooldown = 22.0;
              addLog(
                shiftRes.mode === "rear_chunk"
                  ? "[NON-EUCLIDEAN] 背後で通過済みの空間区画が別構造へと組み替わった気配がする……"
                  : "[NON-EUCLIDEAN] 視界外の背後で壁と角の配置が静かに変化した気配がする……"
              );
            }
          }
        }
      }

      // Ground elevation & Level 37 deep pit buoyancy/swim physics
      const activePit = state.currentLevelId === "level_37" ? getL37DeepPitAt(state.player.x, state.player.z) : null;
      const groundY = getLevelGroundY(state.currentLevelId, state.player.x, state.player.z, state.player.feetY);

      if (activePit && state.player.feetY < -0.06) {
        state.player.swimming = true;
        state.player.grounded = false;
      } else if (!activePit || state.player.feetY >= 0.0) {
        state.player.swimming = false;
      }

      if (slideActive || elevActive) {
        // Keep vertical elevator ride / slide trajectory locked cleanly above gravity/ground-snap
      } else if (state.player.swimming && activePit) {
        const swimUp = state.keysPressed.has("Space");
        const swimDown =
          state.keysPressed.has("KeyC") ||
          state.keysPressed.has("ControlLeft") ||
          state.keysPressed.has("ControlRight");
        // Natural sink into the abyssal shaft (-1.35 m/s idle, -2.80 m/s dive, +2.90 m/s swim up)
        const targetVy = swimUp ? 2.90 : swimDown ? -2.80 : -1.35;
        state.player.vy += (targetVy - state.player.vy) * Math.min(1, dt * 8.5);
        state.player.feetY += state.player.vy * dt;
        if (state.player.feetY <= activePit.bottomY) {
          state.player.feetY = activePit.bottomY;
          if (state.player.vy < 0) state.player.vy = 0;
        }
        // Surface smoothly out of deep shaft rim when holding Space at the top
        if (swimUp && state.player.feetY >= -0.02) {
          state.player.feetY = 0.02;
          state.player.vy = 0;
          state.player.swimming = false;
          state.player.grounded = true;
        }
      } else {
        if (state.player.grounded && state.player.feetY > groundY + 0.14) {
          state.player.grounded = false;
        }
        // Vertical Jump / Gravity / Ceiling Clearance / Landing Dip
        if (!state.player.grounded) {
          state.player.vy -= (activePit ? 12.0 : GRAVITY) * dt;
          state.player.feetY += state.player.vy * dt;
          const inL188Courtyard =
            state.currentLevelId === "level_188" &&
            state.player.x >= 0 &&
            state.player.x <= 24 &&
            state.player.z >= 0 &&
            state.player.z <= 24;
          const localCeilY =
            state.currentLevelId === "level_188" && !inL188Courtyard
              ? groundY + 3.04
              : state.currentLevelId === "level_3999" && state.l3999ActiveUpperZone === "hotel"
                ? groundY + 7.6
                : state.currentLevelId === "level_3999" && state.l3999ActiveUpperZone === "mall"
                  ? groundY + 5.4
                  : levelData.environment.ceilingHeight;
          const maxFeetY = Math.max(groundY, localCeilY - state.player.eyeHeight - 0.14);
          if (state.player.feetY > maxFeetY) {
            state.player.feetY = maxFeetY;
            if (state.player.vy > 0) state.player.vy = 0;
          }
          if (state.player.feetY <= groundY) {
            const impact = Math.abs(state.player.vy);
            state.player.feetY = groundY;
            state.player.vy = 0;
            state.player.grounded = true;
            if (impact > 2.2) {
              state.player.landDip = -Math.min(0.14, impact * 0.02);
              audio.playLand(state.currentLevelId);
            }
          }
        } else {
          state.player.feetY += (groundY - state.player.feetY) * Math.min(1, dt * 14);
        }
      }

      const dipDamp = Math.exp(-10 * dt);
      state.player.landDip *= dipDamp;
      state.player.hazardDip *= dipDamp;

      // Level 1 smooth puddle splash & False Puddle damped escape (jumpable above feetY >= 0.12)
      let steppedFoot = false;
      if (moving && state.player.grounded) {
        state.player.bobPhase += dt * (speed > WALK_SPEED ? 13 : isCrouching ? 6.5 : 9);
        state.player.stepAccum += speed * dt;
        if (state.player.stepAccum >= (isCrouching ? 1.6 : 2.15)) {
          state.player.stepAccum = 0;
          steppedFoot = true;
          audio.playFootstep(state.currentLevelId);
        }
      } else if (!moving) {
        state.player.bobPhase = 0;
      }

      if (state.currentLevelId === "level_1") {
        state.rebarCooldown = Math.max(0, state.rebarCooldown - dt);
        const { cx: pcx, cz: pcz } = chunkManager.worldToChunk(state.player.x, state.player.z);
        const curChunk = chunkManager.chunks.get(`${state.currentLevelId}:${pcx}:${pcz}`);
        if (curChunk) {
          if (state.player.feetY < 0.12) {
            for (const p of curChunk.props) {
              if (p.kind !== "PUDDLE") continue;
              const dx = state.player.x - p.x;
              const dz = state.player.z - p.z;
              const dist = Math.hypot(dx, dz);
              if (p.isFalsePuddle && dist <= p.radius * 0.78) {
                if (state.entitiesEnabled && state.player.falsePuddleCooldown <= 0) {
                  state.player.falsePuddleCooldown = 2.5;
                  state.player.hazardDip = -0.28;
                  const inv = dist > 0.05 ? 1 / dist : 0;
                  const dirX = dist > 0.05 ? dx * inv : Math.sin(state.player.yaw);
                  const dirZ = dist > 0.05 ? dz * inv : Math.cos(state.player.yaw);
                  state.player.knockbackVx = dirX * 4.2;
                  state.player.knockbackVz = dirZ * 4.2;
                  audio.playPuddleSplash();
                  addLog("[HAZARD] False Puddle に足を踏み入れた！鋭い歯に引きずり込まれる前に這い上がった！");
                  break;
                }
                if (!state.entitiesEnabled && steppedFoot) {
                  audio.playPuddleSplash();
                  break;
                }
              }
              if (!p.isFalsePuddle && steppedFoot && dist <= p.radius) {
                audio.playPuddleSplash();
                break;
              }
            }
          }
          if (state.player.feetY < 0.45 && state.rebarCooldown <= 0) {
            for (const p of curChunk.props) {
              if (p.kind !== "REBAR_CLUSTER") continue;
              if (Math.hypot(state.player.x - p.x, state.player.z - p.z) < 0.52) {
                state.rebarCooldown = 3.0;
                state.player.hazardDip = -0.10;
                audio.playMetalScrape();
                addLog("[HAZARD] 突き出た錆鉄筋に接触しました（Spaceジャンプで回避可能）。");
                break;
              }
            }
          }
        }
      }

      state.player.y =
        state.player.feetY + state.player.eyeHeight + state.player.landDip + state.player.hazardDip;

      const tremorAmp = state.l2TremorActiveTimer > 0 ? 0.045 * (state.l2TremorActiveTimer / 2.4) : 0;
      const shakeX = tremorAmp > 0 ? Math.sin(elapsedSec * 52) * tremorAmp : 0;
      const shakeY = tremorAmp > 0 ? Math.cos(elapsedSec * 61) * tremorAmp : 0;
      const bobOffset =
        moving && state.player.grounded
          ? Math.sin(state.player.bobPhase) * (isCrouching ? 0.022 : 0.045)
          : 0;
      camera.position.set(state.player.x + shakeX, state.player.y + bobOffset + shakeY, state.player.z);
      camera.rotation.order = "YXZ";
      camera.rotation.y = state.player.yaw;
      camera.rotation.x = state.player.pitch;

      const nearest = chunkManager.findNearestInteractable(state.player.x, state.player.z, 3.0, state.player.feetY);
      const colProbe = chunkManager.resolveCollision(state.player.x, state.player.z, PLAYER_RADIUS, state.player.feetY);
      if (nearest) {
        ui.hudPrompt.textContent = nearest.label;
      } else if (state.player.swimming) {
        const subD = Math.max(0, L37_WATER_SURFACE_Y - state.player.feetY);
        ui.hudPrompt.textContent = `[深淵縦穴 / 水中] 深度 ${subD.toFixed(1)}m | Space 浮上 | C・Ctrl 潜降 | WASD 遊泳`;
      } else if (colProbe.nearbyGlitchWall) {
        ui.hudPrompt.textContent = "空間の不安定境界を検知 — [N] キーでノークリップ";
      } else if (state.pointerLocked) {
        ui.hudPrompt.textContent =
          "WASD移動 | Shiftダッシュ | Spaceジャンプ | C(Ctrl)しゃがみ | F懐中電灯 | E調べる | Nノークリップ | Tスペクテイター";
      } else {
        ui.hudPrompt.textContent = "クリックでマウス視点復帰 / WASD移動 / E調べる / Nノークリップ";
      }

      driftCheckAccum += dt;
      if (driftCheckAccum >= 0.5) {
        driftCheckAccum = 0;
        updateHudTelemetry();
        if (state.currentLevelId === "level_0") {
          const driftRes = evaluateTransition({
            currentLevelId: "level_0",
            triggerType: TRIGGER_TYPES.DISTANCE_DRIFT,
            worldSeed: state.worldSeed,
            playerPos: { x: state.player.x, z: state.player.z },
            context: {},
          });
          if (driftRes.allowed) {
            audio.playNoclipGlitch();
            triggerGlitchFlash();
            switchLevel(driftRes.targetLevelId, driftRes.spawnPos, driftRes.reason);
          }
        }
      }

      updateAtmosphere(dt, elapsedSec);
    }
  }

  renderer.render(scene, camera);
}

if (ui.startVersion) {
  ui.startVersion.textContent = `${APP_VERSION.version} (${APP_VERSION.updatedAt})`;
}
if (ui.hudVersion) {
  ui.hudVersion.textContent = `${APP_VERSION.version} (${APP_VERSION.updatedAt})`;
}
configureChunkStreamRadius("level_0");
applyLevelEnvironment("level_0");
chunkManager.update(state.player.x, state.player.z);
updateChunkVisibility();
updatePointLightPool(0, getLevelData("level_0").environment.lightColor, getLevelData("level_0"));
window.__brDebug = {
  enter(levelId = "level_3999") {
    state.started = true;
    const ov = document.getElementById("start-overlay");
    if (ov) {
      ov.classList.add("hidden");
      ov.style.display = "none";
    }
    switchLevel(levelId);
    renderer.shadowMap.needsUpdate = true;
  },
  setPose(x, feetY, z, yaw = 0, pitch = 0, doRender = false) {
    state.player.x = x;
    state.player.feetY = feetY;
    state.player.z = z;
    state.player.yaw = yaw;
    state.player.pitch = pitch;
    state.player.y = feetY + state.player.eyeHeight;
    state.player.vy = 0;
    state.player.grounded = true;
    chunkManager.update(x, z);
    updateChunkVisibility();
    camera.position.set(x, state.player.y, z);
    camera.rotation.order = "YXZ";
    camera.rotation.y = yaw;
    camera.rotation.x = pitch;
    if (doRender) {
      updateAtmosphere(0.5, 1.5);
      renderer.render(scene, camera);
    }
  },
  setPortalOpen(open) {
    state.l3999NatPortalOpen = Boolean(open);
    refreshL3999RosatinWindows();
  },
  setUpperZone(zone, floor = 1) {
    state.l3999ActiveUpperZone = zone;
    if (zone === "hotel") state.l3999HotelFloor = floor;
    if (zone === "mall") {
      state.l3999MallFloor = floor;
      refreshL3999MallElevation();
    }
    refreshL3999RosatinWindows();
  },
  setCloudVisible(vis) {
    if (l3999CloudSeaSubGroup) l3999CloudSeaSubGroup.visible = Boolean(vis);
  },
  setAerialClear(clear) {
    window.__brAerialClear = Boolean(clear);
    if (clear) {
      state.l3999HotelBlend = 0;
      chunkManager.loadRadius = 4;
      chunkManager.unloadRadius = 5;
    } else {
      configureChunkStreamRadius(state.currentLevelId);
    }
    if (l3999NatatoriumGroup) {
      l3999NatatoriumGroup.visible = clear ? false : Boolean(state.l3999NatPortalOpen);
    }
    if (clear) {
      // Smoother longer sunset aerial dissolve matched to sky horizon with zero sharp cream band jump!
      scene.fog = new THREE.Fog(0xe7ddd2, 110, 240);
      if (scene.background?.isColor) scene.background.setHex(0xe7ddd2);
    } else {
      const env = getLevelData("level_3999").environment;
      scene.fog = new THREE.FogExp2(env.fogColor, env.fogDensity);
      if (scene.background?.isColor) scene.background.setHex(env.fogColor);
    }
  },
  refreshCubeEnv() {
    updateL3999CubeEnv();
  },
  async waitForGlbs() {
    await loadL3999Glbs();
    return l3999GlbsReady;
  },
  hideHud(hide = true) {
    for (const id of ["start-overlay", "hud", "camcorder-vignette", "blackout-banner", "spectator-banner", "underwater-vignette", "natatorium-charge"]) {
      const el = document.getElementById(id);
      if (!el) continue;
      if (hide) {
        el.classList.add("hidden");
        el.style.display = "none";
      } else if (id === "hud" || id === "camcorder-vignette") {
        el.classList.remove("hidden");
        el.style.display = "";
      }
    }
  },
  renderFrames(n = 1) {
    for (let i = 0; i < n; i += 1) {
      updateAtmosphere(0.25, 1.5 + i * 0.25);
      renderer.render(scene, camera);
    }
  },
};
updateHudTelemetry();
requestAnimationFrame(animate);
