/**
 * Seed-deterministic infinite chunk maze generator, Wiki-faithful per-level
 * architecture/props, cross-chunk seam solver, AABB circle collision resolver,
 * and Canvas 2D procedural texture fallback.
 *
 * Pure ES module (safe to import directly in Node.js without DOM or Three.js).
 * Mirrors a future Godot 4.3 ChunkGenerator for zero-bandwidth terrain sync.
 *
 * Source: The Backrooms Wiki (Fandom) — https://backrooms.fandom.com/wiki/Backrooms_Wiki
 * License: CC-BY-SA-3.0 — https://creativecommons.org/licenses/by-sa/3.0/
 */

import { getLevelData } from "./lore_data.js";

export const CHUNK_CELLS = 8;
export const CELL_SIZE = 3.0;
export const CHUNK_WORLD_SIZE = CHUNK_CELLS * CELL_SIZE; // 24.0 meters
export const L0_SUB_CELLS = 8;
export const L0_SUB_SIZE = CHUNK_WORLD_SIZE / L0_SUB_CELLS; // 3.0 meters
export const L0_WALL_THICK = 0.24;
export const L0_SUB_FOR_MACRO = Object.freeze({ 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6 });

export const L37_PORTALS = Object.freeze([
  Object.freeze({
    id: "l37_p_atrium_south",
    pairId: "l37_p_colonnade_south",
    x: 16.0,
    y: 0.0,
    z: 19.69,
    rotY: Math.PI, // normal faces -Z (North, into atrium)
    w: 2.1,
    h: 2.1,
    label: "丸角大円柱の回廊へ",
  }),
  Object.freeze({
    id: "l37_p_colonnade_south",
    pairId: "l37_p_atrium_south",
    x: -6.0,
    y: 0.0,
    z: 23.14,
    rotY: Math.PI, // normal faces -Z (North, looking across bullnose colonnade)
    w: 2.1,
    h: 2.1,
    label: "螺旋アトリウムへ",
  }),
  Object.freeze({
    id: "l37_p_descent_east",
    pairId: "l37_p_tunnels_south",
    x: 47.14,
    y: 0.0,
    z: 7.2,
    rotY: -Math.PI / 2, // normal faces -X (West, into shaft hall)
    w: 2.1,
    h: 2.1,
    label: "曲線S字水路へ",
  }),
  Object.freeze({
    id: "l37_p_tunnels_south",
    pairId: "l37_p_descent_east",
    x: 6.4,
    y: 0.0,
    z: 47.14,
    rotY: Math.PI, // normal faces -Z (North, into curved S-bend tunnel)
    w: 2.1,
    h: 2.1,
    label: "深淵螺旋縦穴の間へ",
  }),
]);

export const CELL_TYPES = Object.freeze({
  EMPTY: "EMPTY",
  WALL: "WALL",
  PILLAR: "PILLAR",
  GLITCH_WALL: "GLITCH_WALL",
  OUTLET_WALL: "OUTLET_WALL",
  DOOR: "DOOR",
  STAIRS: "STAIRS",
  MANILA_WALL: "MANILA_WALL",
  PUDDLE: "PUDDLE",
  CAR: "CAR",
  PIPE: "PIPE",
  KEY_PEDESTAL: "KEY_PEDESTAL",
});

export const SOLID_CELL_TYPES = new Set([
  CELL_TYPES.WALL,
  CELL_TYPES.PILLAR,
  CELL_TYPES.GLITCH_WALL,
  CELL_TYPES.OUTLET_WALL,
  CELL_TYPES.MANILA_WALL,
  CELL_TYPES.CAR,
]);

/**
 * FNV-1a 32-bit unsigned hash from arbitrary seed string.
 */
export function hashStringToSeed(str) {
  let h = 0x811c9dc5;
  const text = String(str ?? "1999");
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0 || 1999;
}

/**
 * Deterministic 32-bit unsigned coordinate hash.
 */
export function hashCoords(worldSeed, levelId, cx, cz, salt = 0) {
  let h = (Number(worldSeed) || 1999) >>> 0;
  const key = `${levelId}:${cx}:${cz}:${salt}`;
  for (let i = 0; i < key.length; i += 1) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Mulberry32 fast deterministic PRNG returning [0, 1).
 */
export function createMulberry32(seed) {
  let state = seed >>> 0;
  return function nextRandom() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function chunkKey(levelId, cx, cz) {
  return `${levelId}:${cx}:${cz}`;
}

/**
 * Symmetric cross-chunk border opening query.
 * Guarantees neighboring chunks (ax, az) and (bx, bz) always agree on open
 * border slots, preventing sealed walls across chunk seams.
 */
export function isBorderOpening(worldSeed, levelId, ax, az, bx, bz, slot = 0) {
  const swap = ax > bx || (ax === bx && az > bz);
  const c1x = swap ? bx : ax;
  const c1z = swap ? bz : az;
  const c2x = swap ? ax : bx;
  const c2z = swap ? az : bz;

  if (levelId === "level_0") {
    const edgeHash = hashCoords(worldSeed, `level_0:edge:${c1x}:${c1z}:${c2x}:${c2z}`, 0, 0, 91);
    const interiorCount = CHUNK_CELLS - 2;
    const isOriginToManilaEdge = c1x === 0 && c1z === 0 && c2x === 1 && c2z === 0;
    if (isOriginToManilaEdge) {
      // Keep staggered openings well-separated around the guaranteed slot=4 Manila link
      const door1 = 1 + (edgeHash % 2);
      const hasSecond = ((edgeHash >>> 8) % 10) < 5;
      return slot === 4 || slot === door1 || (hasSecond && slot === 6);
    }
    const door1 = 1 + (edgeHash % interiorCount);
    const hasSecond = ((edgeHash >>> 8) % 10) < 5;
    const door2 = 1 + ((door1 - 1 + 2 + ((edgeHash >>> 12) % 3)) % interiorCount);
    return slot === door1 || (hasSecond && slot === door2);
  }

  if (
    ((ax === 0 && az === 0) || (bx === 0 && bz === 0)) &&
    slot >= 0 &&
    slot <= 2
  ) {
    return true;
  }

  if (slot === 2 || slot === 5) {
    return true;
  }
  const h = hashCoords(worldSeed, `${levelId}:seam:${c1x}:${c1z}:${c2x}:${c2z}`, slot, 0, 77);
  return h % 10 < 5;
}

function makeEmptyGrid() {
  return Array.from({ length: CHUNK_CELLS }, () =>
    Array.from({ length: CHUNK_CELLS }, () => CELL_TYPES.EMPTY)
  );
}

function makeWallStyleGrid() {
  return Array.from({ length: CHUNK_CELLS }, () =>
    Array.from({ length: CHUNK_CELLS }, () => "solid")
  );
}

function carveCorridor(grid, x0, z0, x1, z1) {
  let x = x0;
  let z = z0;
  grid[z][x] = CELL_TYPES.EMPTY;
  while (x !== x1) {
    x += x < x1 ? 1 : -1;
    grid[z][x] = CELL_TYPES.EMPTY;
  }
  while (z !== z1) {
    z += z < z1 ? 1 : -1;
    grid[z][x] = CELL_TYPES.EMPTY;
  }
}

function applyCrossChunkSeams(grid, worldSeed, levelId, cx, cz) {
  for (let lx = 0; lx < CHUNK_CELLS; lx += 1) {
    if (isBorderOpening(worldSeed, levelId, cx, cz, cx, cz - 1, lx)) {
      if (SOLID_CELL_TYPES.has(grid[0][lx])) grid[0][lx] = CELL_TYPES.EMPTY;
      if (SOLID_CELL_TYPES.has(grid[1][lx])) grid[1][lx] = CELL_TYPES.EMPTY;
    }
    if (isBorderOpening(worldSeed, levelId, cx, cz, cx, cz + 1, lx)) {
      if (SOLID_CELL_TYPES.has(grid[CHUNK_CELLS - 1][lx])) grid[CHUNK_CELLS - 1][lx] = CELL_TYPES.EMPTY;
      if (SOLID_CELL_TYPES.has(grid[CHUNK_CELLS - 2][lx])) grid[CHUNK_CELLS - 2][lx] = CELL_TYPES.EMPTY;
    }
  }
  for (let lz = 0; lz < CHUNK_CELLS; lz += 1) {
    if (isBorderOpening(worldSeed, levelId, cx, cz, cx - 1, cz, lz)) {
      if (SOLID_CELL_TYPES.has(grid[lz][0])) grid[lz][0] = CELL_TYPES.EMPTY;
      if (SOLID_CELL_TYPES.has(grid[lz][1])) grid[lz][1] = CELL_TYPES.EMPTY;
    }
    if (isBorderOpening(worldSeed, levelId, cx, cz, cx + 1, cz, lz)) {
      if (SOLID_CELL_TYPES.has(grid[lz][CHUNK_CELLS - 1])) grid[lz][CHUNK_CELLS - 1] = CELL_TYPES.EMPTY;
      if (SOLID_CELL_TYPES.has(grid[lz][CHUNK_CELLS - 2])) grid[lz][CHUNK_CELLS - 2] = CELL_TYPES.EMPTY;
    }
  }
}

const DIRS_4 = [
  [1, 0, "E", "W"],
  [-1, 0, "W", "E"],
  [0, 1, "S", "N"],
  [0, -1, "N", "S"],
];

function extractChunkWalls(grid, wallStyles, cx, cz, levelData, zoneTag) {
  const walls = [];
  for (let lz = 0; lz < CHUNK_CELLS; lz += 1) {
    for (let lx = 0; lx < CHUNK_CELLS; lx += 1) {
      const cellType = grid[lz][lx];
      if (!SOLID_CELL_TYPES.has(cellType)) continue;

      const style = wallStyles[lz][lx] || "solid";
      const isParkingPillar = style === "parking_pillar" || style === "parking_pillar_round";
      let rect;
      if (cellType === CELL_TYPES.PILLAR || isParkingPillar || style === "l0_pillar") {
        const inset = isParkingPillar ? 0.90 : 1.02;
        rect = cellWorldRect(cx, cz, lx, lz, inset, inset);
      } else if (cellType === CELL_TYPES.CAR) {
        rect = cellWorldRect(cx, cz, lx, lz, 0.38, 0.38);
      } else if (style === "thin_x" || style === "arched_divider") {
        rect = cellWorldRect(cx, cz, lx, lz, 0, 1.31);
      } else if (style === "thin_z") {
        rect = cellWorldRect(cx, cz, lx, lz, 1.31, 0);
      } else {
        rect = cellWorldRect(cx, cz, lx, lz, 0, 0);
      }

      walls.push({
        lx,
        lz,
        cellType,
        wallStyle: style,
        zoneLabel: isParkingPillar ? zoneTag : null,
        minX: rect.minX,
        maxX: rect.maxX,
        minZ: rect.minZ,
        maxZ: rect.maxZ,
        height:
          cellType === CELL_TYPES.CAR
            ? 1.45
            : style === "l11_building"
            ? 26 + ((lx * 7 + lz * 11 + Math.abs(cx * 3 + cz * 5)) % 25)
            : levelData.environment.ceilingHeight,
      });
    }
  }
  return walls;
}

/**
 * Generates a high-density 12x12 (2.0m pitch) thin-drywall labyrinth for Level 0
 * with turn-biased Growing-Tree corridors, abundant dead ends, asymmetric pocket,
 * seamless cross-chunk doorways matching `L0_SUB_FOR_MACRO`, and sparse troffers.
 */
function generateLevel0ThinWallMaze({ cx, cz, seedNum, chunkHash, epoch, levelData }) {
  const rng = createMulberry32((chunkHash ^ 0x517cc1b7) >>> 0);
  const grid = makeEmptyGrid();
  const wallStyles = makeWallStyleGrid();
  const originX = cx * CHUNK_WORLD_SIZE;
  const originZ = cz * CHUNK_WORLD_SIZE;
  const ceilH = levelData.environment.ceilingHeight;

  const N = L0_SUB_CELLS;
  const wallN = Array.from({ length: N }, () => Array(N).fill(true));
  const wallS = Array.from({ length: N }, () => Array(N).fill(true));
  const wallW = Array.from({ length: N }, () => Array(N).fill(true));
  const wallE = Array.from({ length: N }, () => Array(N).fill(true));
  const blocked = Array.from({ length: N }, () => Array(N).fill(false));

  const openSubEdge = (sx, sz, dir) => {
    if (sx < 0 || sx >= N || sz < 0 || sz >= N) return;
    if (dir === "N") {
      wallN[sz][sx] = false;
      if (sz > 0) wallS[sz - 1][sx] = false;
    } else if (dir === "S") {
      wallS[sz][sx] = false;
      if (sz < N - 1) wallN[sz + 1][sx] = false;
    } else if (dir === "W") {
      wallW[sz][sx] = false;
      if (sx > 0) wallE[sz][sx - 1] = false;
    } else if (dir === "E") {
      wallE[sz][sx] = false;
      if (sx < N - 1) wallW[sz][sx + 1] = false;
    }
  };

  // Symmetric cross-chunk border doorways aligned to L0_SUB_FOR_MACRO
  for (let slot = 1; slot <= 6; slot += 1) {
    const s = L0_SUB_FOR_MACRO[slot];
    if (isBorderOpening(seedNum, "level_0", cx, cz, cx, cz - 1, slot)) wallN[0][s] = false;
    if (isBorderOpening(seedNum, "level_0", cx, cz, cx, cz + 1, slot)) wallS[N - 1][s] = false;
    if (isBorderOpening(seedNum, "level_0", cx, cz, cx - 1, cz, slot)) wallW[s][0] = false;
    if (isBorderOpening(seedNum, "level_0", cx, cz, cx + 1, cz, slot)) wallE[s][N - 1] = false;
  }

  const walls = [];
  const props = [];
  const propColliders = [];
  const lights = [];
  const interactables = [];
  const landmarkBoxes = [];

  const isInsideLandmark = (wx, wz, pad = 0.05) =>
    landmarkBoxes.some(
      (b) => wx >= b.minX - pad && wx <= b.maxX + pad && wz >= b.minZ - pad && wz <= b.maxZ + pad
    );

  const pushMacroWall = (lx, lz, cellType, style = "solid") => {
    grid[lz][lx] = cellType;
    wallStyles[lz][lx] = style;
    const r = cellWorldRect(cx, cz, lx, lz, 0, 0);
    walls.push({
      lx,
      lz,
      cellType,
      wallStyle: style,
      zoneLabel: null,
      minX: r.minX,
      maxX: r.maxX,
      minZ: r.minZ,
      maxZ: r.maxZ,
      height: ceilH,
    });
  };

  const isOrigin = cx === 0 && cz === 0;
  const isInitialOrigin = isOrigin && epoch === 0;
  const isManilaChunk = !isOrigin && ((cx === 1 && cz === 0) || hashCoords(seedNum, "level_0", cx, cz, 0) % 13 === 0);

  if (isOrigin) {
    // Spawn (1.5, 1.5) sits dead-center inside 3.0m sub-cell (0,0)
    openSubEdge(0, 0, "E");
    openSubEdge(0, 0, "S");

    grid[5][2] = CELL_TYPES.STAIRS;
    openSubEdge(2, 5, "W");
    openSubEdge(2, 5, "S");
    landmarkBoxes.push({
      minX: originX + 6.2,
      maxX: originX + 8.8,
      minZ: originZ + 15.2,
      maxZ: originZ + 17.8,
    });
    const stairsRect = cellWorldRect(cx, cz, 2, 5);
    interactables.push({
      id: `l0_stairs_${cx}_${cz}`,
      type: "STAIRS",
      triggerType: "STAIRWELL",
      label: "上り階段 → Level 1 (Eキー)",
      x: stairsRect.centerX,
      z: stairsRect.centerZ,
      lx: 2,
      lz: 5,
      context: { targetLevelId: "level_1" },
    });

    if (isInitialOrigin) {
      // Collision test block (lx=3, lz=3 -> [9..12, 9..12]) + unobstructed West/North approach
      pushMacroWall(3, 3, CELL_TYPES.WALL, "solid");
      blocked[3][3] = true;
      openSubEdge(2, 3, "N");
      openSubEdge(2, 3, "W");
      openSubEdge(2, 2, "E");
      landmarkBoxes.push({
        minX: originX + 9.0,
        maxX: originX + 12.0,
        minZ: originZ + 9.0,
        maxZ: originZ + 12.0,
      });

      // Glitch Wall (5,1) & Outlet Wall (6,6)
      pushMacroWall(5, 1, CELL_TYPES.GLITCH_WALL, "solid");
      blocked[1][5] = true;
      landmarkBoxes.push({
        minX: originX + 15.0,
        maxX: originX + 18.0,
        minZ: originZ + 3.0,
        maxZ: originZ + 6.0,
      });
      const glitchRect = cellWorldRect(cx, cz, 5, 1);
      interactables.push({
        id: `l0_glitch_${cx}_${cz}`,
        type: "GLITCH_WALL",
        triggerType: "NOCLIP_WALL",
        label: "不安定な壁面 (Nキーでノークリップ)",
        x: glitchRect.centerX,
        z: glitchRect.centerZ,
        lx: 5,
        lz: 1,
        context: {},
      });

      pushMacroWall(6, 6, CELL_TYPES.OUTLET_WALL, "solid");
      blocked[6][6] = true;
      landmarkBoxes.push({
        minX: originX + 18.0,
        maxX: originX + 21.0,
        minZ: originZ + 18.0,
        maxZ: originZ + 21.0,
      });
    }
  } else if (isManilaChunk) {
    for (let mz = 3; mz <= 5; mz += 1) {
      for (let mx = 3; mx <= 5; mx += 1) {
        if (mx === 4 && mz === 4) {
          grid[mz][mx] = CELL_TYPES.EMPTY;
        } else if (mx === 3 && mz === 4) {
          grid[mz][mx] = CELL_TYPES.DOOR;
        } else {
          pushMacroWall(mx, mz, CELL_TYPES.MANILA_WALL, "manila_wall");
        }
      }
    }
    for (let sz = 3; sz <= 5; sz += 1) {
      for (let sx = 3; sx <= 5; sx += 1) {
        blocked[sz][sx] = true;
      }
    }
    blocked[4][3] = false;
    blocked[4][4] = false;
    openSubEdge(2, 4, "E");
    openSubEdge(3, 4, "E");
    landmarkBoxes.push({
      minX: originX + 9.0,
      maxX: originX + 18.0,
      minZ: originZ + 9.0,
      maxZ: originZ + 18.0,
    });
    const mr = cellWorldRect(cx, cz, 4, 4);
    interactables.push({
      id: `l0_manila_${cx}_${cz}`,
      type: "MANILA_PORTAL",
      triggerType: "MANILA_ENTER",
      label: "The Manila Room へ入る (Eキー)",
      x: mr.centerX,
      z: mr.centerZ,
      lx: 4,
      lz: 4,
      context: {},
    });
  } else if (chunkHash % 5 === 0) {
    pushMacroWall(4, 3, CELL_TYPES.GLITCH_WALL, "solid");
    blocked[3][4] = true;
    landmarkBoxes.push({
      minX: originX + 12.0,
      maxX: originX + 15.0,
      minZ: originZ + 9.0,
      maxZ: originZ + 12.0,
    });
    const gRect = cellWorldRect(cx, cz, 4, 3);
    interactables.push({
      id: `l0_glitch_${cx}_${cz}`,
      type: "GLITCH_WALL",
      triggerType: "NOCLIP_WALL",
      label: "歪んだ壁面境界 (Nキーでノークリップ)",
      x: gRect.centerX,
      z: gRect.centerZ,
      lx: 4,
      lz: 3,
      context: {},
    });
  }

  // Carve turn-biased Growing-Tree spanning labyrinth on unblocked 8x8 sub-cells (2.76m clear corridors)
  const visitedSub = Array.from({ length: N }, () => Array(N).fill(false));
  const runGrowingTreeFrom = (startX, startZ) => {
    if (blocked[startZ][startX] || visitedSub[startZ][startX]) return;
    visitedSub[startZ][startX] = true;
    const active = [{ sx: startX, sz: startZ, dx: 0, dz: 0, straightRun: 0 }];
    while (active.length > 0) {
      const aIdx = rng() < 0.82 ? active.length - 1 : Math.floor(rng() * active.length);
      const cur = active[aIdx];
      const cand = [];
      for (const [dx, dz, dir] of DIRS_4) {
        const nx = cur.sx + dx;
        const nz = cur.sz + dz;
        if (nx < 0 || nx >= N || nz < 0 || nz >= N) continue;
        if (blocked[nz][nx] || visitedSub[nz][nx]) continue;
        const hasPrev = cur.dx !== 0 || cur.dz !== 0;
        const sameDir = hasPrev && dx === cur.dx && dz === cur.dz;
        const weight = sameDir ? (cur.straightRun >= 2 ? 0.05 : 0.65) : 5.2;
        cand.push({ nx, nz, dx, dz, dir, sameDir, weight });
      }
      if (cand.length === 0) {
        active.splice(aIdx, 1);
        continue;
      }
      const totalW = cand.reduce((s, c) => s + c.weight, 0);
      let roll = rng() * totalW;
      let chosen = cand[cand.length - 1];
      for (const c of cand) {
        roll -= c.weight;
        if (roll <= 0) {
          chosen = c;
          break;
        }
      }
      openSubEdge(cur.sx, cur.sz, chosen.dir);
      visitedSub[chosen.nz][chosen.nx] = true;
      active.push({
        sx: chosen.nx,
        sz: chosen.nz,
        dx: chosen.dx,
        dz: chosen.dz,
        straightRun: chosen.sameDir ? cur.straightRun + 1 : 0,
      });
    }
  };

  let rootSx = isOrigin ? 0 : isManilaChunk ? 2 : 1 + (chunkHash % 6);
  let rootSz = isOrigin ? 0 : isManilaChunk ? 4 : 1 + ((chunkHash >>> 4) % 6);
  if (blocked[rootSz][rootSx]) {
    rootSx = 0;
    rootSz = 0;
  }
  runGrowingTreeFrom(rootSx, rootSz);

  // Sweep to guarantee 100% single-component connectivity of every unblocked sub-cell
  let sweepAdded = true;
  while (sweepAdded) {
    sweepAdded = false;
    for (let sz = 0; sz < N; sz += 1) {
      for (let sx = 0; sx < N; sx += 1) {
        if (blocked[sz][sx] || visitedSub[sz][sx]) continue;
        for (const [dx, dz, dir] of DIRS_4) {
          const nx = sx + dx;
          const nz = sz + dz;
          if (nx >= 0 && nx < N && nz >= 0 && nz < N && !blocked[nz][nx] && visitedSub[nz][nx]) {
            openSubEdge(sx, sz, dir);
            runGrowingTreeFrom(sx, sz);
            sweepAdded = true;
            break;
          }
        }
      }
    }
  }

  // Subtle micro-loops (1-2) between distant branches so dead ends stay authentic
  const subDist = Array.from({ length: N }, () => Array(N).fill(-1));
  const bfsQ = [[rootSx, rootSz]];
  subDist[rootSz][rootSx] = 0;
  for (let head = 0; head < bfsQ.length; head += 1) {
    const [sx, sz] = bfsQ[head];
    const dNext = subDist[sz][sx] + 1;
    for (const [dx, dz, dir] of DIRS_4) {
      const nx = sx + dx;
      const nz = sz + dz;
      if (nx < 0 || nx >= N || nz < 0 || nz >= N || blocked[nz][nx] || subDist[nz][nx] !== -1) continue;
      const isClosed =
        (dir === "N" && wallN[sz][sx]) ||
        (dir === "S" && wallS[sz][sx]) ||
        (dir === "W" && wallW[sz][sx]) ||
        (dir === "E" && wallE[sz][sx]);
      if (!isClosed) {
        subDist[nz][nx] = dNext;
        bfsQ.push([nx, nz]);
      }
    }
  }

  const loopCand = [];
  for (let sz = 1; sz < N - 1; sz += 1) {
    for (let sx = 1; sx < N - 1; sx += 1) {
      if (blocked[sz][sx]) continue;
      if (!blocked[sz][sx + 1] && wallE[sz][sx] && Math.abs(subDist[sz][sx] - subDist[sz][sx + 1]) >= 6) {
        const mx = originX + (sx + 1) * L0_SUB_SIZE;
        const mz = originZ + (sz + 0.5) * L0_SUB_SIZE;
        if (!isInsideLandmark(mx, mz)) loopCand.push({ sx, sz, dir: "E" });
      }
      if (!blocked[sz + 1][sx] && wallS[sz][sx] && Math.abs(subDist[sz][sx] - subDist[sz + 1][sx]) >= 6) {
        const mx = originX + (sx + 0.5) * L0_SUB_SIZE;
        const mz = originZ + (sz + 1) * L0_SUB_SIZE;
        if (!isInsideLandmark(mx, mz)) loopCand.push({ sx, sz, dir: "S" });
      }
    }
  }
  const targetLoops = Math.min(loopCand.length, 1 + (chunkHash % 2));
  for (let i = 0; i < targetLoops; i += 1) {
    const pick = loopCand[(i * 7 + (chunkHash >>> 3)) % loopCand.length];
    openSubEdge(pick.sx, pick.sz, pick.dir);
  }

  // Carve varied retail backroom chambers (2x3 / 3x2 w/ jutting divider wall or 2x2 w/ square pillar)
  let chamberRect = null;
  let chamberCenter = null;

  if (chunkHash % 2 === 1) {
    const rw = (chunkHash >>> 2) % 2 === 0 ? 3 : 2;
    const rd = rw === 3 ? 2 : 3;
    const maxCx = N - 1 - rw;
    const maxCz = N - 1 - rd;
    for (let tryIdx = 0; tryIdx < 64; tryIdx += 1) {
      const cx0 = 1 + ((tryIdx * 3 + (chunkHash % maxCx)) % maxCx);
      const cz0 = 1 + ((tryIdx * 5 + ((chunkHash >>> 5) % maxCz)) % maxCz);
      let anyBlocked = false;
      for (let dz = 0; dz < rd && !anyBlocked; dz += 1) {
        for (let dx = 0; dx < rw; dx += 1) {
          if (blocked[cz0 + dz][cx0 + dx]) {
            anyBlocked = true;
            break;
          }
        }
      }
      if (anyBlocked) continue;
      const minWX = originX + cx0 * L0_SUB_SIZE;
      const maxWX = minWX + rw * L0_SUB_SIZE;
      const minWZ = originZ + cz0 * L0_SUB_SIZE;
      const maxWZ = minWZ + rd * L0_SUB_SIZE;
      const hitsLandmark = landmarkBoxes.some(
        (b) => maxWX > b.minX - 0.3 && minWX < b.maxX + 0.3 && maxWZ > b.minZ - 0.3 && minWZ < b.maxZ + 0.3
      );
      if (hitsLandmark) continue;

      if (rw === 3) {
        // 3x2 room: leave 1 offset interior drywall partition closed so it juts into the open room
        const jutX = cx0 + ((chunkHash >>> 4) % 2 === 0 ? 0 : 2);
        for (let dz = 0; dz < 2; dz += 1) {
          openSubEdge(cx0, cz0 + dz, "E");
          openSubEdge(cx0 + 1, cz0 + dz, "E");
        }
        for (let dx = 0; dx < 3; dx += 1) {
          if (cx0 + dx === jutX) {
            wallS[cz0][cx0 + dx] = true;
            wallN[cz0 + 1][cx0 + dx] = true;
          } else {
            openSubEdge(cx0 + dx, cz0, "S");
          }
        }
      } else {
        // 2x3 room: leave 1 offset interior partition closed jutting from East/West side
        const jutZ = cz0 + ((chunkHash >>> 4) % 2 === 0 ? 0 : 2);
        for (let dx = 0; dx < 2; dx += 1) {
          openSubEdge(cx0 + dx, cz0, "S");
          openSubEdge(cx0 + dx, cz0 + 1, "S");
        }
        for (let dz = 0; dz < 3; dz += 1) {
          if (cz0 + dz === jutZ) {
            wallE[cz0 + dz][cx0] = true;
            wallW[cz0 + dz][cx0 + 1] = true;
          } else {
            openSubEdge(cx0, cz0 + dz, "E");
          }
        }
      }
      chamberRect = { sx: cx0, sz: cz0, w: rw, d: rd };
      break;
    }
  }

  if (!chamberRect) {
    for (let tryIdx = 0; tryIdx < 64; tryIdx += 1) {
      const cx0 = 1 + ((tryIdx * 3 + (chunkHash % 5)) % 5);
      const cz0 = 1 + ((tryIdx * 5 + ((chunkHash >>> 5) % 5)) % 5);
      const four = [
        [cx0, cz0],
        [cx0 + 1, cz0],
        [cx0, cz0 + 1],
        [cx0 + 1, cz0 + 1],
      ];
      if (four.some(([x, z]) => blocked[z][x])) continue;
      const minWX = originX + cx0 * L0_SUB_SIZE;
      const maxWX = minWX + 2 * L0_SUB_SIZE;
      const minWZ = originZ + cz0 * L0_SUB_SIZE;
      const maxWZ = minWZ + 2 * L0_SUB_SIZE;
      const hitsLandmark = landmarkBoxes.some(
        (b) => maxWX > b.minX - 0.3 && minWX < b.maxX + 0.3 && maxWZ > b.minZ - 0.3 && minWZ < b.maxZ + 0.3
      );
      if (hitsLandmark) continue;

      openSubEdge(cx0, cz0, "E");
      openSubEdge(cx0, cz0, "S");
      openSubEdge(cx0 + 1, cz0, "S");
      openSubEdge(cx0, cz0 + 1, "E");
      chamberRect = { sx: cx0, sz: cz0, w: 2, d: 2 };
      chamberCenter = {
        x: originX + (cx0 + 1) * L0_SUB_SIZE,
        z: originZ + (cz0 + 1) * L0_SUB_SIZE,
        sx: cx0,
        sz: cz0,
      };
      break;
    }
  }

  if (chamberCenter && (isInitialOrigin || chunkHash % 2 === 0)) {
    const halfP = 0.39;
    const pLx = Math.min(CHUNK_CELLS - 1, Math.max(0, Math.floor((chamberCenter.x - originX) / CELL_SIZE)));
    const pLz = Math.min(CHUNK_CELLS - 1, Math.max(0, Math.floor((chamberCenter.z - originZ) / CELL_SIZE)));
    walls.push({
      lx: pLx,
      lz: pLz,
      cellType: CELL_TYPES.PILLAR,
      wallStyle: "l0_pillar",
      zoneLabel: null,
      minX: chamberCenter.x - halfP,
      maxX: chamberCenter.x + halfP,
      minZ: chamberCenter.z - halfP,
      maxZ: chamberCenter.z + halfP,
      height: ceilH,
    });
  } else if (isInitialOrigin) {
    // Fallback pillar centered inside sub-cell (6,2) if no chamber fit
    walls.push({
      lx: 6,
      lz: 2,
      cellType: CELL_TYPES.PILLAR,
      wallStyle: "l0_pillar",
      zoneLabel: null,
      minX: originX + 18.61,
      maxX: originX + 19.39,
      minZ: originZ + 6.61,
      maxZ: originZ + 7.39,
      height: ceilH,
    });
  }

  // Emit seamless horizontal (EW) and vertical (NS) thin drywall wall segments (zero corner/seam overlap)
  const halfT = L0_WALL_THICK * 0.5;
  const nsHalfT = 0.118; // 0.236m thick (4mm thinner than EW walls)
  const ewWallSegments = [];
  const nsWallSegments = [];
  let archCount = 0;
  let wallSegmentCount = 0;
  let forceNextArchSz = -1;
  let forceNextArchSx = -1;

  const macroWallRects = walls.filter((w) => w.wallStyle === "solid" || w.wallStyle === "manila_wall");
  const hitsMacroRect = (x0, x1, z0, z1) =>
    macroWallRects.some(
      (m) => Math.min(x1, m.maxX) - Math.max(x0, m.minX) > 0.005 && Math.min(z1, m.maxZ) - Math.max(z0, m.minZ) > 0.005
    );
  const hasEwSeg = (szIdx, sxIdx) => {
    if (sxIdx < 0 || sxIdx >= N || szIdx < 0 || szIdx > N) return false;
    const closed = szIdx === 0 ? wallN[0][sxIdx] : szIdx === N ? wallS[N - 1][sxIdx] : wallN[szIdx][sxIdx];
    if (!closed) return false;
    const wx = originX + (sxIdx + 0.5) * L0_SUB_SIZE;
    const wz = originZ + (szIdx === 0 ? halfT : szIdx === N ? CHUNK_WORLD_SIZE - halfT : szIdx * L0_SUB_SIZE);
    return !isInsideLandmark(wx, wz);
  };
  const hasNsSeg = (sxIdx, szIdx) => {
    if (sxIdx < 0 || sxIdx > N || szIdx < 0 || szIdx >= N) return false;
    const closed = sxIdx === 0 ? wallW[szIdx][0] : sxIdx === N ? wallE[szIdx][N - 1] : wallW[szIdx][sxIdx];
    if (!closed) return false;
    const wx = originX + (sxIdx === 0 ? nsHalfT : sxIdx === N ? CHUNK_WORLD_SIZE - nsHalfT : sxIdx * L0_SUB_SIZE);
    const wz = originZ + (szIdx + 0.5) * L0_SUB_SIZE;
    return !isInsideLandmark(wx, wz);
  };

  for (let sz = 0; sz <= N; sz += 1) {
    for (let sx = 0; sx < N; sx += 1) {
      if (!hasEwSeg(sz, sx)) continue;
      const wx = originX + (sx + 0.5) * L0_SUB_SIZE;
      const wz = originZ + (sz === 0 ? halfT : sz === N ? CHUNK_WORLD_SIZE - halfT : sz * L0_SUB_SIZE);
      const minZ = wz - halfT;
      const maxZ = wz + halfT;
      const x0 = originX + sx * L0_SUB_SIZE;
      const x1 = originX + (sx + 1) * L0_SUB_SIZE;

      let minX =
        sx === 0 || hasEwSeg(sz, sx - 1) || hitsMacroRect(x0 - halfT, x0, minZ, maxZ)
          ? x0
          : x0 - halfT;
      let maxX =
        sx === N - 1 || hasEwSeg(sz, sx + 1) || hitsMacroRect(x1, x1 + halfT, minZ, maxZ)
          ? x1
          : x1 + halfT;

      // Trim interior EW ends flush against N/S border walls at sx===0 / sx===N
      if (sx === 0 && sz > 0 && sz < N && (hasNsSeg(0, sz - 1) || hasNsSeg(0, sz))) {
        minX = Math.max(minX, originX + 2 * nsHalfT);
      }
      if (sx === N - 1 && sz > 0 && sz < N && (hasNsSeg(N, sz - 1) || hasNsSeg(N, sz))) {
        maxX = Math.min(maxX, originX + CHUNK_WORLD_SIZE - 2 * nsHalfT);
      }
      if (maxX - minX < 0.1) continue;

      const canArch =
        sz >= 2 &&
        sz <= N - 2 &&
        sx >= 1 &&
        sx <= N - 2 &&
        !blocked[sz - 1]?.[sx] &&
        !blocked[sz]?.[sx];
      const maxArchQuota = isInitialOrigin ? 3 : 4;
      const isForcedPair = sz === forceNextArchSz && sx === forceNextArchSx && canArch && archCount < maxArchQuota;
      const useArch =
        isForcedPair ||
        (canArch && archCount < maxArchQuota && ((sx * 5 + sz * 7 + chunkHash) % 11 === 0));
      const style = useArch ? "arched_divider" : "maze_wall_ew";
      if (useArch) {
        archCount += 1;
        if (!isForcedPair && archCount < maxArchQuota) {
          forceNextArchSz = sz;
          forceNextArchSx = sx + 1;
        }
      }

      const seg = {
        lx: Math.min(CHUNK_CELLS - 1, Math.floor((wx - originX) / CELL_SIZE)),
        lz: Math.min(CHUNK_CELLS - 1, Math.floor((wz - originZ) / CELL_SIZE)),
        cellType: CELL_TYPES.WALL,
        wallStyle: style,
        zoneLabel: null,
        minX,
        maxX,
        minZ,
        maxZ,
        height: ceilH,
      };
      walls.push(seg);
      ewWallSegments.push({ seg, wx, wz, sz, sx, canArch });
      wallSegmentCount += 1;
    }
  }

  // Guarantee >= 1 arched_divider (preferably 2-arch colonnade pair) in initial (0,0) and colonnade chunks
  if (archCount === 0 && (isInitialOrigin || chunkHash % 3 === 2)) {
    const fallbackArch = ewWallSegments.find((e) => e.canArch);
    if (fallbackArch) {
      fallbackArch.seg.wallStyle = "arched_divider";
      archCount += 1;
      const pairArch = ewWallSegments.find(
        (e) => e.sz === fallbackArch.sz && e.sx === fallbackArch.sx + 1 && e.canArch
      );
      if (pairArch) {
        pairArch.seg.wallStyle = "arched_divider";
        archCount += 1;
      }
    }
  }

  for (let sx = 0; sx <= N; sx += 1) {
    for (let sz = 0; sz < N; sz += 1) {
      if (!hasNsSeg(sx, sz)) continue;
      const wx = originX + (sx === 0 ? nsHalfT : sx === N ? CHUNK_WORLD_SIZE - nsHalfT : sx * L0_SUB_SIZE);
      const wz = originZ + (sz + 0.5) * L0_SUB_SIZE;
      const z0 = originZ + sz * L0_SUB_SIZE;
      const z1 = originZ + (sz + 1) * L0_SUB_SIZE;

      const ewTop = hasEwSeg(sz, sx - 1) || hasEwSeg(sz, sx);
      const ewBot = hasEwSeg(sz + 1, sx - 1) || hasEwSeg(sz + 1, sx);
      const minZ = ewTop ? (sz === 0 ? originZ + 2 * halfT : z0 + halfT) : z0;
      const maxZ = ewBot ? (sz + 1 === N ? originZ + CHUNK_WORLD_SIZE - 2 * halfT : z1 - halfT) : z1;
      if (maxZ - minZ < 0.1) continue;

      const seg = {
        lx: Math.min(CHUNK_CELLS - 1, Math.floor((wx - originX) / CELL_SIZE)),
        lz: Math.min(CHUNK_CELLS - 1, Math.floor((wz - originZ) / CELL_SIZE)),
        cellType: CELL_TYPES.WALL,
        wallStyle: "maze_wall_ns",
        zoneLabel: null,
        minX: Math.max(originX, wx - nsHalfT),
        maxX: Math.min(originX + CHUNK_WORLD_SIZE, wx + nsHalfT),
        minZ,
        maxZ,
        height: ceilH,
      };
      walls.push(seg);
      nsWallSegments.push({ seg, wx, wz, sx, sz });
      wallSegmentCount += 1;
    }
  }

  // Electrical outlets flush on interior EW/NS drywall segments (~6-9 per chunk, >= 2 in 0,0)
  const targetOutlets = isInitialOrigin ? 7 : 6 + (chunkHash % 4);
  for (const ew of ewWallSegments) {
    if (props.length >= targetOutlets) break;
    if (ew.seg.wallStyle !== "maze_wall_ew" || ew.sz <= 0 || ew.sz >= N) continue;
    if (((ew.sx * 3 + ew.sz * 11 + chunkHash) % 13) > 1 && !(isInitialOrigin && props.length < 2)) continue;
    const faceSouth = (ew.sx + ew.sz) % 2 === 0 && !blocked[ew.sz]?.[ew.sx];
    props.push({
      kind: "WALL_OUTLET",
      x: ew.wx,
      z: ew.wz + (faceSouth ? halfT + 0.015 : -(halfT + 0.015)),
      rotY: faceSouth ? 0 : Math.PI,
    });
  }
  for (const ns of nsWallSegments) {
    if (props.length >= targetOutlets) break;
    if (ns.sx <= 0 || ns.sx >= N) continue;
    if (((ns.sx * 7 + ns.sz * 5 + chunkHash) % 11) !== 0 && !(isInitialOrigin && props.length < 2)) continue;
    const faceEast = (ns.sx + ns.sz) % 2 === 0 && !blocked[ns.sz]?.[ns.sx];
    props.push({
      kind: "WALL_OUTLET",
      x: ns.wx + (faceEast ? nsHalfT + 0.015 : -(nsHalfT + 0.015)),
      z: ns.wz,
      rotY: faceEast ? Math.PI * 0.5 : -Math.PI * 0.5,
    });
  }

  // Compute sub-grid maze metrics & dead ends, and emit carpet furniture indents
  let deadEndCount = 0;
  let cornerCount = 0;
  const deadEndCells = [];
  const walkableSubs = [];

  for (let sz = 0; sz < N; sz += 1) {
    for (let sx = 0; sx < N; sx += 1) {
      if (blocked[sz][sx]) continue;
      const openN = !wallN[sz][sx] && !(sz > 0 && blocked[sz - 1][sx]);
      const openS = !wallS[sz][sx] && !(sz < N - 1 && blocked[sz + 1][sx]);
      const openW = !wallW[sz][sx] && !(sx > 0 && blocked[sz][sx - 1]);
      const openE = !wallE[sz][sx] && !(sx < N - 1 && blocked[sz][sx + 1]);
      const deg = (openN ? 1 : 0) + (openS ? 1 : 0) + (openW ? 1 : 0) + (openE ? 1 : 0);
      if (deg === 1) {
        deadEndCount += 1;
        deadEndCells.push({ sx, sz });
      }
      if (deg >= 3 || (deg === 2 && (openN || openS) && (openW || openE))) {
        cornerCount += 1;
      }
      const wx = originX + (sx + 0.5) * L0_SUB_SIZE;
      const wz = originZ + (sz + 0.5) * L0_SUB_SIZE;
      if (!isInsideLandmark(wx, wz, 0.2)) {
        walkableSubs.push({ sx, sz, wx, wz, deg });
      }
    }
  }

  let maxStraightRun = 0;
  for (let sz = 0; sz < N; sz += 1) {
    let run = 0;
    for (let sx = 0; sx < N - 1; sx += 1) {
      if (!blocked[sz][sx] && !blocked[sz][sx + 1] && !wallE[sz][sx]) {
        run += 1;
        if (run > maxStraightRun) maxStraightRun = run;
      } else {
        run = 0;
      }
    }
  }
  for (let sx = 0; sx < N; sx += 1) {
    let run = 0;
    for (let sz = 0; sz < N - 1; sz += 1) {
      if (!blocked[sz][sx] && !blocked[sz + 1][sx] && !wallS[sz][sx]) {
        run += 1;
        if (run > maxStraightRun) maxStraightRun = run;
      } else {
        run = 0;
      }
    }
  }

  // Carpet indents in dead-end alcoves & chamber corners
  let indentCount = 0;
  for (const de of deadEndCells) {
    if (indentCount >= 10) break;
    const wx = originX + (de.sx + 0.5) * L0_SUB_SIZE;
    const wz = originZ + (de.sz + 0.5) * L0_SUB_SIZE;
    if (isInsideLandmark(wx, wz, 0.25)) continue;
    if (rng() < 0.42 || (isInitialOrigin && indentCount < 2)) {
      props.push({
        kind: "CARPET_INDENT",
        x: wx + (rng() - 0.5) * 0.35,
        z: wz + (rng() - 0.5) * 0.35,
        w: 0.65 + rng() * 0.45,
        d: 0.55 + rng() * 0.45,
        rotY: rng() * Math.PI,
      });
      indentCount += 1;
    }
  }
  if (indentCount < 2) {
    for (const sub of walkableSubs) {
      if (indentCount >= 2) break;
      props.push({ kind: "CARPET_INDENT", x: sub.wx, z: sub.wz, w: 0.78, d: 0.68, rotY: 0.4 });
      indentCount += 1;
    }
  }

  // Linear fluorescent troffer row inside primary chamber (File:Thebackrooms.jpg) + sparse corridor fixtures
  if (chamberRect) {
    const alongX = chamberRect.w >= chamberRect.d;
    const count = Math.max(chamberRect.w, chamberRect.d);
    const fixedCoord = alongX ? chamberRect.sz : chamberRect.sx;
    for (let k = 0; k < count; k += 1) {
      const lsx = alongX ? chamberRect.sx + k : fixedCoord;
      const lsz = alongX ? fixedCoord : chamberRect.sz + k;
      if (blocked[lsz]?.[lsx]) continue;
      const wx = originX + (lsx + 0.5) * L0_SUB_SIZE;
      const wz = originZ + (lsz + 0.5) * L0_SUB_SIZE;
      if (lights.some((lt) => Math.hypot(lt.x - wx, lt.z - wz) < 2.5)) continue;
      lights.push({
        x: wx,
        y: ceilH - 0.04,
        z: wz,
        rotY: alongX ? Math.PI * 0.5 : 0,
        flickerPhase: ((lsx * 7 + lsz * 13 + Math.abs(cx + cz)) % 17) * 0.37,
      });
    }
  }

  const targetLights = Math.min(walkableSubs.length, isInitialOrigin ? 6 : 5 + (chunkHash % 3));
  const preferredLights = walkableSubs.filter((s) => s.deg >= 2);
  const lightPool = preferredLights.length >= 4 ? preferredLights : walkableSubs;
  for (let i = 0; i < lightPool.length && lights.length < targetLights; i += 1) {
    const c = lightPool[(i * 7 + (chunkHash % Math.max(1, lightPool.length))) % lightPool.length];
    if (lights.some((lt) => Math.hypot(lt.x - c.wx, lt.z - c.wz) < 4.6)) continue;
    lights.push({
      x: c.wx + (rng() - 0.5) * 0.28,
      y: ceilH - 0.04,
      z: c.wz + (rng() - 0.5) * 0.28,
      rotY: rng() < 0.45 ? Math.PI * 0.5 : 0,
      flickerPhase: ((c.sx * 7 + c.sz * 13 + Math.abs(cx + cz)) % 17) * 0.37,
    });
  }
  const minLights = isOrigin ? 4 : 3;
  for (const c of walkableSubs) {
    if (lights.length >= minLights) break;
    if (lights.some((lt) => Math.hypot(lt.x - c.wx, lt.z - c.wz) < 2.2)) continue;
    lights.push({
      x: c.wx,
      y: ceilH - 0.04,
      z: c.wz,
      rotY: rng() < 0.35 ? Math.PI * 0.5 : 0,
      flickerPhase: ((c.sx + c.sz) % 11) * 0.4,
    });
  }

  return {
    grid,
    wallStyles,
    walls,
    props,
    propColliders,
    lights,
    interactables,
    mazeMeta: {
      subCells: N,
      subSize: L0_SUB_SIZE,
      wallSegmentCount,
      deadEndCount,
      cornerCount,
      maxStraightRun,
    },
  };
}

function cellWorldRect(cx, cz, lx, lz, insetX = 0, insetZ = insetX) {
  const minX = (cx * CHUNK_CELLS + lx) * CELL_SIZE + insetX;
  const maxX = (cx * CHUNK_CELLS + lx + 1) * CELL_SIZE - insetX;
  const minZ = (cz * CHUNK_CELLS + lz) * CELL_SIZE + insetZ;
  const maxZ = (cz * CHUNK_CELLS + lz + 1) * CELL_SIZE - insetZ;
  return {
    minX,
    maxX,
    minZ,
    maxZ,
    centerX: (minX + maxX) * 0.5,
    centerZ: (minZ + maxZ) * 0.5,
  };
}

/**
 * Pure deterministic chunk generator. Identical inputs always yield identical
 * deep JSON output across browser, Node tests, and Godot port reference.
 */
export function generateChunkData(levelId, cx, cz, worldSeed = 1999, shiftEpoch = 0, floorNumber = null) {
  const levelData = getLevelData(levelId);
  const seedNum = Number(worldSeed) || 1999;
  const epoch = levelId === "level_0" ? Math.max(0, Number(shiftEpoch) || 0) : 0;
  const l1Floor =
    levelId === "level_1"
      ? Math.max(1, Math.min(2000, Math.trunc(Number(floorNumber ?? 2) || 2)))
      : 2;
  const hashSalt =
    levelId === "level_0"
      ? epoch * 131
      : levelId === "level_1" && l1Floor !== 2
      ? l1Floor * 997
      : 0;
  const chunkHash = hashCoords(seedNum, levelId, cx, cz, hashSalt);
  const rng = createMulberry32(chunkHash);
  let grid = makeEmptyGrid();
  const wallStyles = makeWallStyleGrid();
  let lights = [];
  let interactables = [];
  let props = [];
  let propColliders = [];
  let subZones = [];
  let prebuiltWalls = null;
  let mazeMeta = null;
  let areaId = null;
  let areaName = null;
  let isSkyVoid = false;
  const addWallBox = (arr, minX, maxX, minZ, maxZ, height, wallStyle = "solid", cellType = CELL_TYPES.WALL, minY = 0) => {
    arr.push({
      lx: Math.max(0, Math.min(CHUNK_CELLS - 1, Math.floor((minX - cx * CHUNK_WORLD_SIZE) / CELL_SIZE))),
      lz: Math.max(0, Math.min(CHUNK_CELLS - 1, Math.floor((minZ - cz * CHUNK_WORLD_SIZE) / CELL_SIZE))),
      cellType,
      wallStyle,
      zoneLabel: null,
      minX,
      maxX,
      minZ,
      maxZ,
      minY,
      height,
    });
  };
  const sector = `${String.fromCharCode(65 + Math.abs(cx * 3 + cz) % 6)}${Math.abs(cx + cz * 2) % 9 + 1}`;
  const zoneTag = levelId === "level_1" ? `${l1Floor}F-${sector}` : sector;

  if (levelId === "level_0") {
    const l0 = generateLevel0ThinWallMaze({ cx, cz, seedNum, chunkHash, epoch, levelData });
    grid = l0.grid;
    prebuiltWalls = l0.walls;
    props = l0.props;
    propColliders = l0.propColliders;
    lights = l0.lights;
    interactables = l0.interactables;
    mazeMeta = l0.mazeMeta;
  } else if (levelId === "manila_room") {
    // Hermetically sealed 9m x 9m (x in [0,9], z in [0,9]) anomaly room inside Level 0.
    // East/South walls at lx=3, lz=3 leave lx=7 & lz=7 open for cross-chunk seam compatibility
    // while West/North/Corner enclosing walls in (-1,0), (0,-1), (-1,-1) seal x=0 & z=0.
    if (cx === 0 && cz === 0) {
      for (let lz = 0; lz <= 2; lz += 1) {
        for (let lx = 0; lx <= 2; lx += 1) {
          grid[lz][lx] = CELL_TYPES.EMPTY;
        }
      }
      for (let i = 0; i <= 3; i += 1) {
        grid[i][3] = CELL_TYPES.MANILA_WALL;
        wallStyles[i][3] = "manila_wall";
        grid[3][i] = CELL_TYPES.MANILA_WALL;
        wallStyles[3][i] = "manila_wall";
      }

      const restRect = cellWorldRect(cx, cz, 1, 1);
      interactables.push({
        id: "manila_rest_anchor",
        type: "MANILA_REST_ZONE",
        triggerType: "MANILA_REST",
        label: "マニラ室で静かに留まる／休息する → Level 1 / 2 (Eキー、または30秒滞在)",
        x: restRect.centerX,
        z: restRect.centerZ,
        lx: 1,
        lz: 1,
        context: {},
      });
      interactables.push({
        id: "manila_back_l0",
        type: "EXIT_DOOR",
        triggerType: "EXIT_DOOR",
        label: "黄色い廊下へ戻る → Level 0 (Eキー)",
        x: 4.5,
        z: 8.85,
        lx: 1,
        lz: 2,
        context: { targetLevelId: "level_0" },
      });

      // Outlet flush on interior East wall (x=9.0, facing -X)
      props.push({ kind: "WALL_OUTLET", x: 8.98, z: 4.5, rotY: -Math.PI / 2 });

      // Strictly ONE singular dull orange overhead fixture inside the Manila Room
      lights.push({
        x: 4.5,
        y: levelData.environment.ceilingHeight - 0.08,
        z: 4.5,
        rotY: 0,
        flickerPhase: 0.42,
      });
    } else if (cx === -1 && cz === 0) {
      for (let lz = 0; lz <= 3; lz += 1) {
        grid[lz][7] = CELL_TYPES.MANILA_WALL;
        wallStyles[lz][7] = "manila_wall";
      }
    } else if (cx === 0 && cz === -1) {
      for (let lx = 0; lx <= 3; lx += 1) {
        grid[7][lx] = CELL_TYPES.MANILA_WALL;
        wallStyles[7][lx] = "manila_wall";
      }
    } else if (cx === -1 && cz === -1) {
      grid[7][7] = CELL_TYPES.MANILA_WALL;
      wallStyles[7][7] = "manila_wall";
    }
  } else if (levelId === "level_1") {
    // Wide concrete parking deck & warehouse/maintenance fusion:
    // consistent floor-numbered pillars, sparse cars, enterable double-height Warehouses,
    // clean white-walled Maintenance Halls, floor stairwells & puddles.
    const l1RoundPillars = !(cx === 0 && cz === 0) && Math.abs(cx + cz * 2) % 3 === 1;
    const pillarStyle = l1RoundPillars ? "parking_pillar_round" : "parking_pillar";
    const isWarehouseChunk =
      !(cx === 0 && cz === 0) &&
      !(cx === 1 && cz === 0) &&
      ((cx === 0 && cz === 1) || Math.abs(cx * 5 + cz * 3) % 5 === 2);
    const isMaintChunk =
      !(cx === 0 && cz === 0) &&
      !(cx === 1 && cz === 0) &&
      !isWarehouseChunk &&
      ((cx === 0 && cz === -1) || Math.abs(cx * 7 + cz * 5) % 6 === 3);

    for (let lz = 0; lz < CHUNK_CELLS; lz += 1) {
      for (let lx = 0; lx < CHUNK_CELLS; lx += 1) {
        if ((lx === 1 || lx === 5) && (lz === 1 || lz === 5)) {
          grid[lz][lx] = CELL_TYPES.PILLAR;
          wallStyles[lz][lx] = pillarStyle;
        } else if (Math.abs(cx * 3 + cz) % 4 === 2 && lz === 4 && lx >= 2 && lx <= 5) {
          grid[lz][lx] = CELL_TYPES.WALL;
          wallStyles[lz][lx] = "solid";
        } else if (rng() < 0.018) {
          grid[lz][lx] = CELL_TYPES.CAR;
        } else if (rng() < 0.13) {
          grid[lz][lx] = CELL_TYPES.PUDDLE;
        }
      }
    }
    carveCorridor(grid, 2, 0, 2, 7);
    carveCorridor(grid, 0, 2, 7, 2);
    applyCrossChunkSeams(grid, seedNum, levelId, cx, cz);

    const baseChunkX = cx * CHUNK_WORLD_SIZE;
    const baseChunkZ = cz * CHUNK_WORLD_SIZE;
    const L1_DOOR_VARIANTS = ["brown", "pink", "white"];

    if (cx === 0 && cz === 0) {
      for (let lz = 0; lz <= 2; lz += 1) {
        for (let lx = 0; lx <= 2; lx += 1) {
          grid[lz][lx] = CELL_TYPES.EMPTY;
        }
      }
      grid[5][1] = CELL_TYPES.PILLAR;
      wallStyles[5][1] = "parking_pillar";
      grid[5][5] = CELL_TYPES.PILLAR;
      wallStyles[5][5] = "parking_pillar";
      grid[5][4] = CELL_TYPES.WALL;
      wallStyles[5][4] = "solid";
      grid[1][3] = CELL_TYPES.CAR;
      grid[5][2] = CELL_TYPES.STAIRS;
      grid[2][5] = CELL_TYPES.STAIRS;
      grid[1][6] = CELL_TYPES.STAIRS;
      grid[4][4] = CELL_TYPES.KEY_PEDESTAL;
      grid[4][6] = CELL_TYPES.OUTLET_WALL;
      wallStyles[4][6] = "solid";
      grid[2][3] = CELL_TYPES.PUDDLE;
      grid[3][3] = CELL_TYPES.PUDDLE;
      grid[4][2] = CELL_TYPES.PUDDLE;

      const s0 = cellWorldRect(cx, cz, 2, 5);
      interactables.push({
        id: "l1_stairs_l0",
        type: "STAIRS",
        triggerType: "STAIRWELL",
        label: "下り階段 → Level 0 (Eキー)",
        x: s0.centerX,
        z: s0.centerZ,
        lx: 2,
        lz: 5,
        context: { targetLevelId: "level_0" },
      });

      const s2 = cellWorldRect(cx, cz, 5, 2);
      interactables.push({
        id: "l1_stairs_l2",
        type: "STAIRS",
        triggerType: "STAIRWELL",
        label: "保守階段 → Level 2 (Eキー)",
        x: s2.centerX,
        z: s2.centerZ,
        lx: 5,
        lz: 2,
        context: { targetLevelId: "level_2" },
      });

      const sUp = cellWorldRect(cx, cz, 6, 1);
      interactables.push({
        id: "l1_floor_stairs_up",
        type: "STAIRS",
        triggerType: "FLOOR_STAIRS",
        label: `駐車場 上階階段 → ${((l1Floor % 2000) + 1)}F へ移動 (Eキー)`,
        x: sUp.centerX,
        z: sUp.centerZ,
        lx: 6,
        lz: 1,
        context: { delta: 1 },
      });

      const kp = cellWorldRect(cx, cz, 4, 4);
      interactables.push({
        id: "l1_key_pedestal",
        type: "KEY_PICKUP",
        triggerType: "PICKUP_KEY",
        label: "Object 2: Level Key を拾う (Eキー)",
        x: kp.centerX,
        z: kp.centerZ,
        lx: 4,
        lz: 4,
        context: {},
      });

      const outRect = cellWorldRect(cx, cz, 6, 4);
      interactables.push({
        id: "l1_outlet_noclip",
        type: "OUTLET_WALL",
        triggerType: "OUTLET_NOCLIP",
        label: "コンセント付き壁面 (Nキー: Wiki上Level 188候補／試作版は隣接階層へ)",
        x: outRect.centerX,
        z: outRect.centerZ,
        lx: 6,
        lz: 4,
        context: {},
      });

      // Fake Exit sign above blank wall & sloped parking ramp (File:Level 1.jpg & lore)
      props.push({ kind: "FAKE_EXIT_SIGN", x: outRect.centerX, z: outRect.minZ - 0.04, rotY: Math.PI, signLang: "EXIT" });
      props.push({ kind: "PARKING_RAMP", x: 4.5, z: 21.0 });

      // Decorative Warehouse brown wood door (North face), jet-black Maintenance Hall door (South face), corrugated wall & outlets
      const subWall = cellWorldRect(cx, cz, 4, 5);
      props.push({ kind: "WAREHOUSE_DOOR", x: subWall.centerX, z: subWall.minZ - 0.05, rotY: Math.PI, doorVariant: "brown" });
      props.push({ kind: "MAINT_DOOR", x: subWall.centerX, z: subWall.maxZ + 0.05, rotY: 0 });
      props.push({ kind: "CORRUGATED_WALL", x: outRect.centerX, z: outRect.maxZ + 0.04, w: 2.85, rotY: 0 });
      props.push({ kind: "WALL_OUTLET", x: outRect.centerX, z: outRect.minZ - 0.02, rotY: Math.PI });
      props.push({ kind: "WALL_OUTLET", x: subWall.minX + 0.45, z: subWall.minZ - 0.02, rotY: Math.PI });

      // Protruding rusty rebar near structural concrete bases
      props.push({ kind: "REBAR_CLUSTER", x: 6.1, z: 16.5, rotY: 0.4 });
      props.push({ kind: "REBAR_CLUSTER", x: 15.1, z: 16.4, rotY: 1.9 });
    } else if (cx === 1 && cz === 0) {
      for (let lz = 2; lz <= 4; lz += 1) {
        for (let lx = 1; lx <= 6; lx += 1) {
          grid[lz][lx] = CELL_TYPES.EMPTY;
        }
      }
      grid[3][3] = CELL_TYPES.WALL;
      wallStyles[3][3] = "solid";
      grid[3][4] = CELL_TYPES.WALL;
      wallStyles[3][4] = "solid";
      grid[3][2] = CELL_TYPES.DOOR;
      grid[3][5] = CELL_TYPES.DOOR;

      // Frame Door B & Door A inside concrete corridor walls (keeping border cells open)
      const doorBFlankX = baseChunkX + 5.2;
      const doorAFlankX = baseChunkX + 18.8;
      const midZ = baseChunkZ + 10.5;
      for (const [fx, fz, fw, fd] of [
        [doorBFlankX, midZ, 1.5, 0.34],
        [doorAFlankX, midZ, 1.5, 0.34],
      ]) {
        props.push({ kind: "SUBZONE_WALL", x: fx, z: fz, w: fw, d: fd, height: levelData.environment.ceilingHeight, style: "concrete" });
        propColliders.push({
          kind: "SUBZONE_WALL",
          minX: fx - fw * 0.5,
          maxX: fx + fw * 0.5,
          minZ: fz - fd * 0.5,
          maxZ: fz + fd * 0.5,
          height: levelData.environment.ceilingHeight,
        });
      }

      const arrLeft = cellWorldRect(cx, cz, 1, 2);
      const arrRight = cellWorldRect(cx, cz, 2, 4);
      props.push({ kind: "FLOOR_ARROW", x: arrLeft.centerX, z: arrLeft.centerZ, rotY: Math.PI * 0.5 });
      props.push({ kind: "FLOOR_ARROW", x: arrRight.centerX, z: arrRight.centerZ, rotY: 0 });

      const hintRect = cellWorldRect(cx, cz, 1, 4);
      interactables.push({
        id: "l1_hub_stairs_note",
        type: "STAIRS",
        triggerType: "LORE_HINT",
        label: "Hub手順: 階段2階分往復→左→右の分岐→Door[B]→Door[A] (Eキーで確認)",
        x: hintRect.centerX,
        z: hintRect.centerZ,
        lx: 1,
        lz: 4,
        context: {
          msg: "Wiki準拠ルート: 階段を2階分上ってすぐ下り、分岐を左→右へ進んだ先の Door [B] を通ってから Door [A] を起動します。",
        },
      });

      const bRect = cellWorldRect(cx, cz, 2, 3);
      const aRect = cellWorldRect(cx, cz, 5, 3);
      interactables.push({
        id: "l1_hub_door_b",
        type: "HUB_DOOR_B",
        triggerType: "HUB_SEQ_STEP_B",
        label: "Door [B] を通過する (Hub手順 1/2 - Eキー)",
        x: bRect.centerX,
        z: bRect.centerZ,
        lx: 2,
        lz: 3,
        context: { doorLabel: "B" },
      });
      interactables.push({
        id: "l1_hub_door_a",
        type: "HUB_DOOR_A",
        triggerType: "HUB_SEQUENCE",
        label: "Door [A] へ入る → The Hub (Hub手順 2/2 - Eキー)",
        x: aRect.centerX,
        z: aRect.centerZ,
        lx: 5,
        lz: 3,
        context: { doorLabel: "A" },
      });
    } else if (isWarehouseChunk) {
      // Enterable double-height Warehouse chamber (x in [9..20.4], z in [9..20.4])
      for (let lz = 3; lz <= 6; lz += 1) {
        for (let lx = 3; lx <= 6; lx += 1) {
          grid[lz][lx] = CELL_TYPES.EMPTY;
        }
      }
      const wMinX = baseChunkX + 9.0;
      const wMaxX = baseChunkX + 20.4;
      const wMinZ = baseChunkZ + 9.0;
      const wMaxZ = baseChunkZ + 20.4;
      const doorCx = baseChunkX + 12.0;
      const doorHalf = 1.25;
      const hGarage = levelData.environment.ceilingHeight;
      const variant = L1_DOOR_VARIANTS[Math.abs(cx + cz * 3) % 3];

      subZones.push({ kind: "warehouse", minX: wMinX, maxX: wMaxX, minZ: wMinZ, maxZ: wMaxZ });

      // Thin concrete perimeter walls with open 2.5m doorway at North (z=wMinZ, x=doorCx)
      const wallSegments = [
        [wMinX + (doorCx - doorHalf - wMinX) * 0.5, wMinZ, doorCx - doorHalf - wMinX, 0.30],
        [doorCx + doorHalf + (wMaxX - (doorCx + doorHalf)) * 0.5, wMinZ, wMaxX - (doorCx + doorHalf), 0.30],
        [(wMinX + wMaxX) * 0.5, wMaxZ, wMaxX - wMinX, 0.30],
        [wMinX, (wMinZ + wMaxZ) * 0.5, 0.30, wMaxZ - wMinZ],
        [wMaxX, (wMinZ + wMaxZ) * 0.5, 0.30, wMaxZ - wMinZ],
      ];
      for (const [wx, wz, ww, wd] of wallSegments) {
        if (ww <= 0.05 || wd <= 0.05) continue;
        props.push({ kind: "SUBZONE_WALL", x: wx, z: wz, w: ww, d: wd, height: hGarage, style: "concrete" });
        propColliders.push({
          kind: "SUBZONE_WALL",
          minX: wx - ww * 0.5,
          maxX: wx + ww * 0.5,
          minZ: wz - wd * 0.5,
          maxZ: wz + wd * 0.5,
          height: hGarage,
        });
      }

      // Ajar wooden warehouse entry door (brown / pink / white per Wiki) + double-height vault + shutter + racks + white truck
      props.push({ kind: "WAREHOUSE_ENTRY_DOOR", x: doorCx, z: wMinZ, doorVariant: variant });
      props.push({ kind: "WAREHOUSE_VAULT", minX: wMinX, maxX: wMaxX, minZ: wMinZ, maxZ: wMaxZ, baseHeight: hGarage, topHeight: hGarage + 3.8 });
      props.push({ kind: "WAREHOUSE_SHUTTER", x: baseChunkX + 16.8, z: wMaxZ - 0.20, w: 3.4, rotY: Math.PI });

      for (const rz of [baseChunkZ + 13.8, baseChunkZ + 17.6]) {
        const rx = baseChunkX + 10.6;
        props.push({ kind: "WAREHOUSE_RACK", x: rx, z: rz, w: 1.1, d: 2.5 });
        propColliders.push({
          kind: "WAREHOUSE_RACK",
          minX: rx - 0.55,
          maxX: rx + 0.55,
          minZ: rz - 1.25,
          maxZ: rz + 1.25,
          height: 3.2,
        });
      }

      const tx = baseChunkX + 17.2;
      const tz = baseChunkZ + 15.2;
      props.push({ kind: "WHITE_TRUCK", x: tx, z: tz, w: 2.35, d: 5.5 });
      propColliders.push({
        kind: "WHITE_TRUCK",
        minX: tx - 1.18,
        maxX: tx + 1.18,
        minZ: tz - 2.75,
        maxZ: tz + 2.75,
        height: 2.9,
      });

      lights.push({ x: baseChunkX + 13.2, y: hGarage + 3.45, z: baseChunkZ + 13.5, rotY: 0, flickerPhase: 0.2, subZone: "warehouse", lightTint: 0xffe4b8 });
      lights.push({ x: baseChunkX + 17.4, y: hGarage + 3.45, z: baseChunkZ + 16.5, rotY: 0, flickerPhase: 0.8, subZone: "warehouse", lightTint: 0xffe4b8 });
    } else if (isMaintChunk) {
      // Enterable white-walled Maintenance Hall (x in [9..20.4], z in [9..20.4], dry floor, isolated power)
      for (let lz = 3; lz <= 6; lz += 1) {
        for (let lx = 3; lx <= 6; lx += 1) {
          grid[lz][lx] = CELL_TYPES.EMPTY;
        }
      }
      const mMinX = baseChunkX + 9.0;
      const mMaxX = baseChunkX + 20.4;
      const mMinZ = baseChunkZ + 9.0;
      const mMaxZ = baseChunkZ + 20.4;
      const doorCx = baseChunkX + 12.0;
      const doorHalf = 1.2;
      const hGarage = levelData.environment.ceilingHeight;

      subZones.push({ kind: "maintenance", minX: mMinX, maxX: mMaxX, minZ: mMinZ, maxZ: mMaxZ });

      // White painted walls with open South jet-black metal door facing (0,0) + interior L-turn partition
      const maintWalls = [
        [(mMinX + mMaxX) * 0.5, mMinZ, mMaxX - mMinX, 0.30],
        [mMinX + (doorCx - doorHalf - mMinX) * 0.5, mMaxZ, doorCx - doorHalf - mMinX, 0.30],
        [doorCx + doorHalf + (mMaxX - (doorCx + doorHalf)) * 0.5, mMaxZ, mMaxX - (doorCx + doorHalf), 0.30],
        [mMinX, (mMinZ + mMaxZ) * 0.5, 0.30, mMaxZ - mMinZ],
        [mMaxX, (mMinZ + mMaxZ) * 0.5, 0.30, mMaxZ - mMinZ],
        [baseChunkX + 14.8, baseChunkZ + 16.6, 0.28, 7.2],
      ];
      for (const [wx, wz, ww, wd] of maintWalls) {
        if (ww <= 0.05 || wd <= 0.05) continue;
        props.push({ kind: "SUBZONE_WALL", x: wx, z: wz, w: ww, d: wd, height: hGarage, style: "maint_white" });
        propColliders.push({
          kind: "SUBZONE_WALL",
          minX: wx - ww * 0.5,
          maxX: wx + ww * 0.5,
          minZ: wz - wd * 0.5,
          maxZ: wz + wd * 0.5,
          height: hGarage,
        });
      }

      props.push({ kind: "MAINT_ENTRY_DOOR", x: doorCx, z: mMaxZ });
      props.push({ kind: "MAINT_BREAKER", x: baseChunkX + 9.24, z: baseChunkZ + 15.0, rotY: Math.PI / 2 });
      props.push({ kind: "MAINT_ALMOND_PIPE", x: baseChunkX + 14.58, z: baseChunkZ + 14.8, rotY: -Math.PI / 2 });

      const tableX = baseChunkX + 18.4;
      const tableZ = baseChunkZ + 12.2;
      props.push({ kind: "MAINT_CLUTTER", x: tableX, z: tableZ });
      propColliders.push({
        kind: "MAINT_CLUTTER",
        minX: tableX - 0.9,
        maxX: tableX + 0.9,
        minZ: tableZ - 0.55,
        maxZ: tableZ + 0.55,
        height: 1.0,
      });

      lights.push({ x: baseChunkX + 12.0, y: hGarage - 0.14, z: baseChunkZ + 13.0, rotY: 0, flickerPhase: 0.1, subZone: "maintenance", lightTint: 0xf6fbff });
      lights.push({ x: baseChunkX + 17.6, y: hGarage - 0.14, z: baseChunkZ + 16.4, rotY: 0, flickerPhase: 0.6, subZone: "maintenance", lightTint: 0xf6fbff });
    } else if (chunkHash % 9 === 0) {
      grid[4][4] = CELL_TYPES.KEY_PEDESTAL;
      const kp = cellWorldRect(cx, cz, 4, 4);
      interactables.push({
        id: `l1_key_${cx}_${cz}`,
        type: "KEY_PICKUP",
        triggerType: "PICKUP_KEY",
        label: "Object 2: Level Key を拾う (Eキー)",
        x: kp.centerX,
        z: kp.centerZ,
        lx: 4,
        lz: 4,
        context: {},
      });
    }

    const inSubZone = (wx, wz) =>
      subZones.some((sz) => wx >= sz.minX - 0.5 && wx <= sz.maxX + 0.5 && wz >= sz.minZ - 0.5 && wz <= sz.maxZ + 0.5);

    // Emit Hydrolitis & False Puddle meshes, rebar, warehouse/maintenance doors, corrugated walls, fake exit signs, wall outlets & pedestals
    const L1_EXIT_SIGNS = ["EXIT", "出口", "SORTIE", "SALIDA", "AUSGANG"];
    for (let lz = 0; lz < CHUNK_CELLS; lz += 1) {
      for (let lx = 0; lx < CHUNK_CELLS; lx += 1) {
        const cell = grid[lz][lx];
        if (cell === CELL_TYPES.KEY_PEDESTAL) {
          const kp = cellWorldRect(cx, cz, lx, lz);
          propColliders.push({
            kind: "KEY_PEDESTAL",
            minX: kp.centerX - 0.42,
            maxX: kp.centerX + 0.42,
            minZ: kp.centerZ - 0.42,
            maxZ: kp.centerZ + 0.42,
            height: 0.78,
          });
        } else if (cell === CELL_TYPES.PUDDLE) {
          const r = cellWorldRect(cx, cz, lx, lz);
          if (inSubZone(r.centerX, r.centerZ)) continue;
          const isOriginNormal = cx === 0 && cz === 0 && ((lx === 3 && lz === 2) || (lx === 2 && lz === 4));
          const isOriginFalse = cx === 0 && cz === 0 && lx === 3 && lz === 3;
          const isFalsePuddle = isOriginFalse ? true : isOriginNormal ? false : rng() < 0.24;
          props.push({
            kind: "PUDDLE",
            x: r.centerX,
            z: r.centerZ,
            radius: 0.95 + rng() * 0.35,
            yOffset: 0.012 + ((lx * 3 + lz * 5) % 5) * 0.002,
            isFalsePuddle,
          });
        } else if (
          cell === CELL_TYPES.WALL &&
          wallStyles[lz][lx] === "solid" &&
          !(cx === 0 && cz === 0 && ((lx === 4 && lz === 5) || (lx === 6 && lz === 4)))
        ) {
          const faceNorth = lz > 0 && !SOLID_CELL_TYPES.has(grid[lz - 1][lx]);
          const faceSouth = lz < CHUNK_CELLS - 1 && !SOLID_CELL_TYPES.has(grid[lz + 1][lx]);
          if (faceNorth || faceSouth) {
            const r = cellWorldRect(cx, cz, lx, lz);
            const faceZ = faceNorth ? r.minZ - 0.05 : r.maxZ + 0.05;
            const rotY = faceNorth ? Math.PI : 0;
            const roll = rng();
            if (roll < 0.22) {
              props.push({ kind: "MAINT_DOOR", x: r.centerX, z: faceZ, rotY });
            } else if (roll < 0.44) {
              props.push({
                kind: "WAREHOUSE_DOOR",
                x: r.centerX,
                z: faceZ,
                rotY,
                doorVariant: L1_DOOR_VARIANTS[(lx + lz + Math.abs(cx + cz)) % 3],
              });
            } else if (roll < 0.68) {
              props.push({
                kind: "FAKE_EXIT_SIGN",
                x: r.centerX,
                z: faceNorth ? r.minZ - 0.04 : r.maxZ + 0.04,
                rotY,
                signLang: L1_EXIT_SIGNS[Math.abs(cx * 3 + cz * 5 + lx + lz) % L1_EXIT_SIGNS.length],
              });
            } else {
              props.push({
                kind: "CORRUGATED_WALL",
                x: r.centerX,
                z: faceNorth ? r.minZ - 0.04 : r.maxZ + 0.04,
                w: 2.85,
                rotY,
              });
            }
            if (rng() < 0.35) {
              props.push({
                kind: "WALL_OUTLET",
                x: r.centerX + (roll < 0.44 ? 0.95 : 0),
                z: faceNorth ? r.minZ - 0.02 : r.maxZ + 0.02,
                rotY,
              });
            }
          }
        } else if (!SOLID_CELL_TYPES.has(cell) && cell !== CELL_TYPES.PUDDLE && cell !== CELL_TYPES.STAIRS && rng() < 0.05) {
          const r = cellWorldRect(cx, cz, lx, lz);
          if (!inSubZone(r.centerX, r.centerZ)) {
            props.push({ kind: "REBAR_CLUSTER", x: r.centerX + 0.7, z: r.centerZ - 0.7, rotY: rng() * Math.PI * 2 });
          }
        }
      }
    }

    // Parking bay yellow wheel stops, floor directional arrows, white concrete stall lines, orange barriers, ceiling beams & pipes
    for (const lx of [2, 6]) {
      const rStop = cellWorldRect(cx, cz, lx, 3);
      if (!inSubZone(rStop.centerX, rStop.centerZ)) {
        props.push({ kind: "WHEEL_STOP", x: rStop.centerX, z: rStop.centerZ, rotY: 0 });
        if (!SOLID_CELL_TYPES.has(grid[3][lx])) {
          for (const sxLine of [rStop.minX + 0.08, rStop.maxX - 0.08]) {
            props.push({ kind: "PARKING_LINE", x: sxLine, z: rStop.centerZ + 0.15, w: 0.11, d: 3.1 });
          }
        }
      }
      const rArr = cellWorldRect(cx, cz, lx, 2);
      props.push({ kind: "FLOOR_ARROW", x: rArr.centerX, z: rArr.centerZ, rotY: 0 });
    }
    for (const lx of [2, 3, 6]) {
      if (grid[1][lx] === CELL_TYPES.EMPTY || grid[1][lx] === CELL_TYPES.CAR) {
        const rBay = cellWorldRect(cx, cz, lx, 1);
        for (const sxLine of [rBay.minX + 0.08, rBay.maxX - 0.08]) {
          props.push({ kind: "PARKING_LINE", x: sxLine, z: rBay.centerZ, w: 0.11, d: 2.85 });
        }
      }
    }
    for (let lx = 0; lx < CHUNK_CELLS; lx += 1) {
      if (!SOLID_CELL_TYPES.has(grid[2][lx])) {
        const laneX = baseChunkX + (lx + 0.5) * CELL_SIZE;
        props.push({ kind: "PARKING_LINE", x: laneX, z: baseChunkZ + 6.08, w: CELL_SIZE - 0.12, d: 0.10 });
        props.push({ kind: "PARKING_LINE", x: laneX, z: baseChunkZ + 8.92, w: CELL_SIZE - 0.12, d: 0.10 });
      }
    }
    if ((cx + cz) % 2 === 0) {
      const b = cellWorldRect(cx, cz, 4, 1);
      props.push({ kind: "TRAFFIC_BARRIER", x: b.centerX, z: b.centerZ, rotY: 0 });
      propColliders.push({
        kind: "TRAFFIC_BARRIER",
        minX: b.centerX - 0.74,
        maxX: b.centerX + 0.74,
        minZ: b.centerZ - 0.28,
        maxZ: b.centerZ + 0.28,
        height: 0.84,
      });
    }

    const hasSubVault = isWarehouseChunk || isMaintChunk;
    props.push({ kind: "OVERHEAD_BEAM", x: baseChunkX + 12.0, z: baseChunkZ + 4.5, width: CHUNK_WORLD_SIZE });
    props.push({ kind: "SPRINKLER_PIPE", x: baseChunkX + 12.0, z: baseChunkZ + 6.8, length: CHUNK_WORLD_SIZE });
    if (hasSubVault) {
      props.push({ kind: "OVERHEAD_BEAM", x: baseChunkX + 4.5, z: baseChunkZ + 16.5, width: 9.0 });
      props.push({ kind: "CEILING_PIPE", x: baseChunkX + 4.5, z: baseChunkZ + 13.5, width: 9.0, color: 0x9aa2ab });
    } else {
      props.push({ kind: "OVERHEAD_BEAM", x: baseChunkX + 12.0, z: baseChunkZ + 16.5, width: CHUNK_WORLD_SIZE });
      props.push({ kind: "CEILING_PIPE", x: baseChunkX + 12.0, z: baseChunkZ + 7.5, width: CHUNK_WORLD_SIZE, color: 0xb84a27 });
      props.push({ kind: "CEILING_PIPE", x: baseChunkX + 12.0, z: baseChunkZ + 13.5, width: CHUNK_WORLD_SIZE, color: 0x9aa2ab });
      props.push({ kind: "SPRINKLER_PIPE", x: baseChunkX + 12.0, z: baseChunkZ + 17.2, length: CHUNK_WORLD_SIZE });
    }

    for (const [lx, lz] of [[2, 2], [6, 2], [2, 6], [6, 6]]) {
      if (!SOLID_CELL_TYPES.has(grid[lz][lx])) {
        const r = cellWorldRect(cx, cz, lx, lz);
        if (inSubZone(r.centerX, r.centerZ)) continue;
        lights.push({
          x: r.centerX,
          y: levelData.environment.ceilingHeight - 0.14,
          z: r.centerZ,
          rotY: 0,
          flickerPhase: ((lx * 5 + lz * 11) % 13) * 0.4,
        });
      }
    }
  } else if (levelId === "the_hub") {
    // Subterranean semi-circular arched concrete highway tunnel nexus (Tunnel.webp & Now THIS is the hub.png)
    const isMainEWTunnel = cz % 2 === 0;
    const isCrossNSTunnel = cx % 2 === 0;

    for (let lz = 0; lz < CHUNK_CELLS; lz += 1) {
      for (let lx = 0; lx < CHUNK_CELLS; lx += 1) {
        const inEW = isMainEWTunnel && lz <= 3;
        const inNS = isCrossNSTunnel && lx >= 2 && lx <= 5;
        if (!inEW && !inNS) {
          grid[lz][lx] = CELL_TYPES.WALL;
          wallStyles[lz][lx] = "hub_concrete";
        }
      }
    }

    if (isMainEWTunnel) {
      carveCorridor(grid, 0, 1, 7, 1);
      carveCorridor(grid, 0, 2, 7, 2);
    }
    if (isCrossNSTunnel) {
      carveCorridor(grid, 3, 0, 3, 7);
      carveCorridor(grid, 4, 0, 4, 7);
    }
    applyCrossChunkSeams(grid, seedNum, levelId, cx, cz);

    const chunkOriginX = cx * CHUNK_WORLD_SIZE;
    const chunkOriginZ = cz * CHUNK_WORLD_SIZE;

    if (isMainEWTunnel) {
      props.push({
        kind: "TUNNEL_ARCH",
        centerX: chunkOriginX + 12.0,
        centerZ: chunkOriginZ + 6.0,
        length: CHUNK_WORLD_SIZE,
        radius: 6.2,
        axis: "x",
      });
      props.push({
        kind: "HIGHWAY_ROAD",
        centerX: chunkOriginX + 12.0,
        centerZ: chunkOriginZ + 6.0,
        length: CHUNK_WORLD_SIZE,
        width: 7.4,
        axis: "x",
      });
      props.push({ kind: "SIDEWALK_CURB", x: chunkOriginX + 12.0, z: chunkOriginZ + 1.15, length: CHUNK_WORLD_SIZE, width: 2.3, axis: "x" });
      props.push({ kind: "SIDEWALK_CURB", x: chunkOriginX + 12.0, z: chunkOriginZ + 10.85, length: CHUNK_WORLD_SIZE, width: 2.3, axis: "x" });
      props.push({ kind: "OVERHEAD_PIPE", x: chunkOriginX + 12.0, z: chunkOriginZ + 4.8, y: 5.55, length: CHUNK_WORLD_SIZE, axis: "x" });
      props.push({ kind: "OVERHEAD_PIPE", x: chunkOriginX + 12.0, z: chunkOriginZ + 7.2, y: 5.55, length: CHUNK_WORLD_SIZE, axis: "x" });
      props.push({ kind: "LIGHT_TRACK", x: chunkOriginX + 12.0, z: chunkOriginZ + 4.1, y: 5.48, length: CHUNK_WORLD_SIZE, axis: "x" });
      props.push({ kind: "LIGHT_TRACK", x: chunkOriginX + 12.0, z: chunkOriginZ + 7.9, y: 5.48, length: CHUNK_WORLD_SIZE, axis: "x" });
      props.push({ kind: "TRAFFIC_GANTRY", x: chunkOriginX + 12.0, z: chunkOriginZ + 6.0, axis: "x" });
      props.push({ kind: "VENT_FAN", x: chunkOriginX + 18.0, z: chunkOriginZ + 4.7, y: 5.2, axis: "x" });
      props.push({ kind: "VENT_FAN", x: chunkOriginX + 18.0, z: chunkOriginZ + 7.3, y: 5.2, axis: "x" });
      props.push({ kind: "BLUE_TUNNEL_SIGN", x: chunkOriginX + 9.0, z: chunkOriginZ + 0.35, axis: "x" });

      for (const alx of [1, 5]) {
        const ax = chunkOriginX + (alx + 0.5) * CELL_SIZE;
        props.push({ kind: "WALL_ALCOVE", x: ax, z: chunkOriginZ + 0.14, rotY: 0 });
        props.push({ kind: "WALL_ALCOVE", x: ax, z: chunkOriginZ + 11.86, rotY: Math.PI });
      }
      // Helper ensuring every L3999_LOUNGE_SET has exact matching sofa, glass coffee table & palm pot colliders
      const addLoungeWithColliders = (lx, lz, rot = 0) => {
        const cxW = nx + lx;
        const czW = nz + lz;
        const cosR = Math.cos(rot);
        const sinR = Math.sin(rot);
        const toW = (ox, oz) => [cxW + ox * cosR + oz * sinR, czW - ox * sinR + oz * cosR];
        props.push({ kind: "L3999_LOUNGE_SET", x: cxW, z: czW, rotY: rot });
        const sx = Math.abs(cosR) > 0.5 ? 1.15 : 0.52;
        const sz = Math.abs(cosR) > 0.5 ? 0.52 : 1.15;
        propColliders.push({ kind: "L3999_LOUNGE_SET", minX: cxW - sx, maxX: cxW + sx, minZ: czW - sz, maxZ: czW + sz, height: 0.95 });
        const [tx, tz] = toW(0, 1.0);
        const tsx = Math.abs(cosR) > 0.5 ? 0.58 : 0.34;
        const tsz = Math.abs(cosR) > 0.5 ? 0.34 : 0.58;
        propColliders.push({ kind: "L3999_LOUNGE_TABLE", minX: tx - tsx, maxX: tx + tsx, minZ: tz - tsz, maxZ: tz + tsz, height: 0.44 });
        const [px, pz] = toW(1.98, 0);
        propColliders.push({ kind: "L3999_PALM_POT", minX: px - 0.34, maxX: px + 0.34, minZ: pz - 0.34, maxZ: pz + 0.34, height: 1.9 });
      };

      if (cx === 0 && cz === 0) {
        props.push({ kind: "WALL_TV", x: chunkOriginX + 15.0, z: chunkOriginZ + 0.55, rotY: 0 });
        props.push({ kind: "WALL_TV", x: chunkOriginX + 21.0, z: chunkOriginZ + 11.45, rotY: Math.PI });
      } else if (chunkHash % 2 === 0) {
        props.push({ kind: "WALL_TV", x: chunkOriginX + 12.0, z: chunkOriginZ + 0.55, rotY: 0 });
      }

      // Seal EW arch walls outside NS cross-tunnel openings so players cannot walk through curved concrete
      const ewWallRanges = isCrossNSTunnel
        ? [[chunkOriginX, chunkOriginX + 6.0], [chunkOriginX + 18.0, chunkOriginX + CHUNK_WORLD_SIZE]]
        : [[chunkOriginX, chunkOriginX + CHUNK_WORLD_SIZE]];
      for (const [minX, maxX] of ewWallRanges) {
        propColliders.push({
          kind: "HUB_TUNNEL_WALL",
          minX,
          maxX,
          minZ: chunkOriginZ - 0.35,
          maxZ: chunkOriginZ + 0.12,
          height: levelData.environment.ceilingHeight,
        });
        propColliders.push({
          kind: "HUB_TUNNEL_WALL",
          minX,
          maxX,
          minZ: chunkOriginZ + 11.88,
          maxZ: chunkOriginZ + 12.35,
          height: levelData.environment.ceilingHeight,
        });
      }

      // Twin orange-yellow overhead arch lighting rows
      for (const lx of [1, 4, 6]) {
        const px = chunkOriginX + (lx + 0.5) * CELL_SIZE;
        lights.push({ x: px, y: 5.4, z: chunkOriginZ + 4.1, rotY: 0, flickerPhase: lx * 0.3 });
        lights.push({ x: px, y: 5.4, z: chunkOriginZ + 7.9, rotY: 0, flickerPhase: lx * 0.5 });
      }
    } else if (isCrossNSTunnel) {
      props.push({
        kind: "TUNNEL_ARCH",
        centerX: chunkOriginX + 12.0,
        centerZ: chunkOriginZ + 12.0,
        length: CHUNK_WORLD_SIZE,
        radius: 6.2,
        axis: "z",
      });
      props.push({
        kind: "HIGHWAY_ROAD",
        centerX: chunkOriginX + 12.0,
        centerZ: chunkOriginZ + 12.0,
        length: CHUNK_WORLD_SIZE,
        width: 7.4,
        axis: "z",
      });
      props.push({ kind: "OVERHEAD_PIPE", x: chunkOriginX + 10.8, z: chunkOriginZ + 12.0, y: 5.55, length: CHUNK_WORLD_SIZE, axis: "z" });
      props.push({ kind: "OVERHEAD_PIPE", x: chunkOriginX + 13.2, z: chunkOriginZ + 12.0, y: 5.55, length: CHUNK_WORLD_SIZE, axis: "z" });
      props.push({ kind: "LIGHT_TRACK", x: chunkOriginX + 10.1, z: chunkOriginZ + 12.0, y: 5.48, length: CHUNK_WORLD_SIZE, axis: "z" });
      props.push({ kind: "LIGHT_TRACK", x: chunkOriginX + 13.9, z: chunkOriginZ + 12.0, y: 5.48, length: CHUNK_WORLD_SIZE, axis: "z" });
      props.push({ kind: "TRAFFIC_GANTRY", x: chunkOriginX + 12.0, z: chunkOriginZ + 12.0, axis: "z" });
      if (chunkHash % 3 === 0) {
        props.push({ kind: "WALL_TV", x: chunkOriginX + 6.55, z: chunkOriginZ + 15.0, rotY: Math.PI / 2 });
      }
      propColliders.push({
        kind: "HUB_TUNNEL_WALL",
        minX: chunkOriginX + 5.65,
        maxX: chunkOriginX + 6.12,
        minZ: chunkOriginZ,
        maxZ: chunkOriginZ + CHUNK_WORLD_SIZE,
        height: levelData.environment.ceilingHeight,
      });
      propColliders.push({
        kind: "HUB_TUNNEL_WALL",
        minX: chunkOriginX + 17.88,
        maxX: chunkOriginX + 18.35,
        minZ: chunkOriginZ,
        maxZ: chunkOriginZ + CHUNK_WORLD_SIZE,
        height: levelData.environment.ceilingHeight,
      });
      lights.push({ x: chunkOriginX + 10.1, y: 5.4, z: chunkOriginZ + 12.0, rotY: 0, flickerPhase: 0.4 });
      lights.push({ x: chunkOriginX + 13.9, y: 5.4, z: chunkOriginZ + 12.0, rotY: 0, flickerPhase: 0.7 });
    } else {
      lights.push({ x: chunkOriginX + 12.0, y: 5.0, z: chunkOriginZ + 12.0, rotY: 0, flickerPhase: 0.2 });
    }

    if (cx === 0 && cz === 0) {
      for (let lz = 0; lz <= 3; lz += 1) {
        for (let lx = 0; lx <= 2; lx += 1) {
          grid[lz][lx] = CELL_TYPES.EMPTY;
        }
      }
      grid[0][2] = CELL_TYPES.KEY_PEDESTAL;
      grid[0][5] = CELL_TYPES.DOOR;
      grid[3][6] = CELL_TYPES.DOOR;
      grid[3][3] = CELL_TYPES.DOOR;

      const kRect = cellWorldRect(cx, cz, 2, 0);
      interactables.push({
        id: "hub_key_pedestal",
        type: "KEY_PICKUP",
        triggerType: "PICKUP_KEY",
        label: "紛失された Object 2: Level Key を拾う (Eキー)",
        x: kRect.centerX,
        z: chunkOriginZ + 0.72,
        lx: 2,
        lz: 0,
        context: {},
      });
      propColliders.push({
        kind: "KEY_PEDESTAL",
        minX: kRect.centerX - 0.36,
        maxX: kRect.centerX + 0.36,
        minZ: chunkOriginZ + 0.72 - 0.36,
        maxZ: chunkOriginZ + 0.72 + 0.36,
        height: 0.92,
      });

      const d0 = cellWorldRect(cx, cz, 5, 0);
      interactables.push({
        id: "hub_door_level_0",
        type: "HUB_LEVEL_DOOR",
        triggerType: "HUB_DOOR",
        label: "金属扉 [Level 0: 淡黄色扉] (Level Key必要 - Eキー)",
        x: d0.centerX,
        z: d0.minZ + 0.55,
        lx: 5,
        lz: 0,
        context: { targetLevelId: "level_0", doorTint: 0xe6c85c },
      });

      const d1 = cellWorldRect(cx, cz, 6, 3);
      interactables.push({
        id: "hub_door_level_1",
        type: "HUB_LEVEL_DOOR",
        triggerType: "HUB_DOOR",
        label: "金属扉 [Level 1: 灰色鉄扉] (Level Key必要 - Eキー)",
        x: d1.centerX,
        z: d1.maxZ - 0.55,
        lx: 6,
        lz: 3,
        context: { targetLevelId: "level_1", doorTint: 0x8d959e },
      });

      const d2 = cellWorldRect(cx, cz, 3, 3);
      interactables.push({
        id: "hub_door_level_2",
        type: "HUB_LEVEL_DOOR",
        triggerType: "HUB_DOOR",
        label: "金属扉 [Level 2: 暗鉄鋼扉] (Level Key必要 - Eキー)",
        x: d2.centerX,
        z: d2.maxZ - 0.55,
        lx: 3,
        lz: 3,
        context: { targetLevelId: "level_2", doorTint: 0x7c746c },
      });
    } else if (cx === 0 && cz === 1) {
      grid[2][2] = CELL_TYPES.DOOR;
      grid[4][5] = CELL_TYPES.DOOR;
      const d37 = cellWorldRect(cx, cz, 2, 2);
      interactables.push({
        id: "hub_door_level_37_classic",
        type: "HUB_LEVEL_DOOR",
        triggerType: "HUB_DOOR",
        label: "特注白タイル扉 [Level 37: Sublimity] (Level Key必要 - Eキー)",
        x: d37.minX + 0.55,
        z: d37.centerZ,
        lx: 2,
        lz: 2,
        context: {
          targetLevelId: "level_37",
          doorStyle: "l37_tile",
          doorTint: 0x45c4c0,
        },
      });
      const d154 = cellWorldRect(cx, cz, 5, 4);
      interactables.push({
        id: "hub_lore_door_154",
        type: "LORE_DOOR",
        triggerType: "LORE_HINT",
        label: "特注扉 [Level 154: Neon Express] (試作版未実装 - Eキーで確認)",
        x: d154.maxX - 0.55,
        z: d154.centerZ,
        lx: 5,
        lz: 4,
        context: {
          loreLevel: "level_154",
          doorStyle: "l154_neon",
          msg: "The Hub の Level 154 扉：ネオン列車駅の意匠（Wiki上 Neon Express への連絡路）。",
        },
      });
    } else if (cx === 1 && cz === 0) {
      // Expanded wing of The Hub connecting Level 3, 4, 11, 37, 178 η, and 3999
      const hubWingDoors = [
        { lx: 1, lz: 0, north: true, id: "hub_door_level_3", target: "level_3", label: "金属扉 [Level 3: 錆銅電気扉] (Level Key必要 - Eキー)", tint: 0xa85d32 },
        { lx: 3, lz: 0, north: true, id: "hub_door_level_4", target: "level_4", label: "金属扉 [Level 4: 灰青オフィス扉] (Level Key必要 - Eキー)", tint: 0x6b9c87 },
        { lx: 5, lz: 0, north: true, id: "hub_door_level_11", target: "level_11", label: "金属扉 [Level 11: 鋼鉄都市扉] (Level Key必要 - Eキー)", tint: 0x8c969e },
        { lx: 6, lz: 0, north: true, id: "hub_door_level_188", target: "level_188", label: "ホテル扉 [Level 188: The Courtyard of Windows] (Level Key必要 - Eキー)", tint: 0x9aa4ad },
        { lx: 1, lz: 3, north: false, id: "hub_door_level_37", target: "level_37", label: "白タイル扉 [Level 37: Poolrooms] (Level Key必要 - Eキー)", tint: 0x45c4c0 },
        { lx: 3, lz: 3, north: false, id: "hub_door_level_178_eta", target: "level_178_eta", label: "杉戸 [Level 178 η: 京都の夢] (Level Key必要 - Eキー)", tint: 0x8c6d46 },
        { lx: 5, lz: 3, north: false, id: "hub_door_level_3999", target: "level_3999", label: "金属扉 [Level 3999: 虹色ネオン扉] (Level Key必要 - Eキー)", tint: 0xd13bf7 },
      ];
      for (const hd of hubWingDoors) {
        grid[hd.lz][hd.lx] = CELL_TYPES.DOOR;
        const rect = cellWorldRect(cx, cz, hd.lx, hd.lz);
        interactables.push({
          id: hd.id,
          type: "HUB_LEVEL_DOOR",
          triggerType: "HUB_DOOR",
          label: hd.label,
          x: rect.centerX,
          z: hd.north ? rect.minZ + 0.55 : rect.maxZ - 0.55,
          lx: hd.lx,
          lz: hd.lz,
          context: { targetLevelId: hd.target, doorTint: hd.tint },
        });
      }
    }
  } else if (levelId === "level_2") {
    // Claustrophobic low-ceiling industrial maintenance shafts: concrete walls + older wooden areas + rusted pipe tiers
    for (let lz = 0; lz < CHUNK_CELLS; lz += 1) {
      for (let lx = 0; lx < CHUNK_CELLS; lx += 1) {
        const r = rng();
        if (r < 0.54) {
          grid[lz][lx] = CELL_TYPES.WALL;
          wallStyles[lz][lx] = !(cx === 0 && cz === 0) && rng() < 0.16 ? "l2_wood" : "solid";
        }
      }
    }
    carveCorridor(grid, 1, 0, 1, 7);
    carveCorridor(grid, 5, 0, 5, 7);
    carveCorridor(grid, 0, 1, 7, 1);
    carveCorridor(grid, 0, 5, 7, 5);
    applyCrossChunkSeams(grid, seedNum, levelId, cx, cz);

    if (cx === 0 && cz === 0) {
      for (let lz = 0; lz <= 2; lz += 1) {
        for (let lx = 0; lx <= 2; lx += 1) {
          grid[lz][lx] = CELL_TYPES.EMPTY;
        }
      }
      grid[3][3] = CELL_TYPES.WALL;
      wallStyles[3][3] = "l2_wood";
      grid[2][5] = CELL_TYPES.DOOR;
      grid[5][2] = CELL_TYPES.DOOR;
      grid[5][6] = CELL_TYPES.DOOR;
      grid[1][4] = CELL_TYPES.GLITCH_WALL;
      wallStyles[1][4] = "solid";

      const f1 = cellWorldRect(cx, cz, 5, 2);
      interactables.push({
        id: "l2_fire_exit_l1",
        type: "EXIT_DOOR",
        triggerType: "EXIT_DOOR",
        label: "非常口 (Fire Exit) → Level 1 (Eキー)",
        x: f1.centerX,
        z: f1.centerZ,
        lx: 5,
        lz: 2,
        context: { targetLevelId: "level_1" },
      });

      const crawlRect = cellWorldRect(cx, cz, 2, 5);
      interactables.push({
        id: "l2_crawlspace_l1",
        type: "CRAWLSPACE_EXIT",
        triggerType: "EXIT_DOOR",
        label: "狭い這い穴（帯電配線に注意） → Level 1 (Eキー)",
        x: crawlRect.centerX,
        z: crawlRect.centerZ,
        lx: 2,
        lz: 5,
        context: { targetLevelId: "level_1" },
      });

      const phiRect = cellWorldRect(cx, cz, 6, 5);
      interactables.push({
        id: "l2_phi_door",
        type: "LORE_DOOR",
        triggerType: "LORE_HINT",
        label: "金色の「Φ」扉 → Level Phi (試作版未実装 - Eキーで確認)",
        x: phiRect.centerX,
        z: phiRect.centerZ,
        lx: 6,
        lz: 5,
        context: {
          doorStyle: "gold_phi",
          msg: "金色の「Φ」が刻まれた扉。Fandom Wiki 上は Level Phi へ通じる出口です。",
        },
      });

      const gl = cellWorldRect(cx, cz, 4, 1);
      interactables.push({
        id: "l2_glitch_wall",
        type: "GLITCH_WALL",
        triggerType: "NOCLIP_WALL",
        label: "不安定配管壁 (Nキーでノークリップ → Level 1)",
        x: gl.centerX,
        z: gl.centerZ,
        lx: 4,
        lz: 1,
        context: {},
      });

      grid[1][6] = CELL_TYPES.DOOR;
      const l3Conn = cellWorldRect(cx, cz, 6, 1);
      interactables.push({
        id: "l2_corridor_l3",
        type: "EXIT_DOOR",
        triggerType: "EXIT_DOOR",
        label: "電気保守通路 [Level 3: The Electrical Station] (Eキー)",
        x: l3Conn.centerX,
        z: l3Conn.centerZ,
        lx: 6,
        lz: 1,
        context: { targetLevelId: "level_3" },
      });
    }

    // 4 continuous overhead pipes + sagging conduit cables along the 4 carved corridors
    const l2OriginX = cx * CHUNK_WORLD_SIZE;
    const l2OriginZ = cz * CHUNK_WORLD_SIZE;
    const isColdZone = Math.abs(cx * 5 + cz * 3) % 3 === 1;
    for (const lane of [1, 5]) {
      const laneOffset = (lane + 0.5) * CELL_SIZE + 0.52;
      props.push({ kind: "OVERHEAD_PIPE", x: l2OriginX + laneOffset, z: l2OriginZ + 12.0, y: 2.46, length: CHUNK_WORLD_SIZE, axis: "z" });
      props.push({ kind: "OVERHEAD_PIPE", x: l2OriginX + 12.0, z: l2OriginZ + laneOffset, y: 2.46, length: CHUNK_WORLD_SIZE, axis: "x" });
      const cableOffset = (lane + 0.5) * CELL_SIZE - 0.62;
      props.push({ kind: "CONDUIT_CABLE", x: l2OriginX + cableOffset, z: l2OriginZ + 12.0, y: 2.52, length: CHUNK_WORLD_SIZE, axis: "z" });
      props.push({ kind: "CONDUIT_CABLE", x: l2OriginX + 12.0, z: l2OriginZ + cableOffset, y: 2.52, length: CHUNK_WORLD_SIZE, axis: "x" });
    }

    // Crumbling brick/mortar seams flanking older wooden sections (Level2main.png)
    for (let lz = 0; lz < CHUNK_CELLS; lz += 1) {
      for (let lx = 0; lx < CHUNK_CELLS; lx += 1) {
        if (grid[lz][lx] !== CELL_TYPES.WALL || wallStyles[lz][lx] !== "l2_wood") continue;
        const wr = cellWorldRect(cx, cz, lx, lz);
        if (lx > 0 && !SOLID_CELL_TYPES.has(grid[lz][lx - 1])) {
          props.push({ kind: "BRICK_FRAGMENT", x: wr.minX - 0.04, z: wr.centerZ, rotY: Math.PI / 2 });
        }
        if (lx < CHUNK_CELLS - 1 && !SOLID_CELL_TYPES.has(grid[lz][lx + 1])) {
          props.push({ kind: "BRICK_FRAGMENT", x: wr.maxX + 0.04, z: wr.centerZ, rotY: -Math.PI / 2 });
        }
        if (lz > 0 && !SOLID_CELL_TYPES.has(grid[lz - 1][lx])) {
          props.push({ kind: "BRICK_FRAGMENT", x: wr.centerX, z: wr.minZ - 0.04, rotY: 0 });
        }
        if (lz < CHUNK_CELLS - 1 && !SOLID_CELL_TYPES.has(grid[lz + 1][lx])) {
          props.push({ kind: "BRICK_FRAGMENT", x: wr.centerX, z: wr.maxZ + 0.04, rotY: Math.PI });
        }
      }
    }

    // Add wall-hugging chamfered concrete ribs (+ colliders), multi-tier side pipes, risers, floor grates & thermal vents
    for (let lz = 0; lz < CHUNK_CELLS; lz += 1) {
      for (let lx = 0; lx < CHUNK_CELLS; lx += 1) {
        const cell = grid[lz][lx];
        if (SOLID_CELL_TYPES.has(cell) || cell === CELL_TYPES.DOOR) continue;
        const onCorridor = lx === 1 || lx === 5 || lz === 1 || lz === 5;
        if (!onCorridor) continue;

        const r = cellWorldRect(cx, cz, lx, lz);
        const axis = lx === 1 || lx === 5 ? "z" : "x";
        const leftSolid = lx > 0 && SOLID_CELL_TYPES.has(grid[lz][lx - 1]);
        const rightSolid = lx < CHUNK_CELLS - 1 && SOLID_CELL_TYPES.has(grid[lz][lx + 1]);
        const northSolid = lz > 0 && SOLID_CELL_TYPES.has(grid[lz - 1][lx]);
        const southSolid = lz < CHUNK_CELLS - 1 && SOLID_CELL_TYPES.has(grid[lz + 1][lx]);

        if ((lx + lz) % 2 === 0) {
          const sides = [];
          if (axis === "z") {
            if (leftSolid) sides.push(-1);
            if (rightSolid) sides.push(1);
          } else {
            if (northSolid) sides.push(-1);
            if (southSolid) sides.push(1);
          }
          if (sides.length > 0) {
            props.push({ kind: "CHAMFER_RIB", x: r.centerX, z: r.centerZ, axis, sides });
            const isZ = axis === "z";
            for (const side of sides) {
              const px = r.centerX + (isZ ? side * 1.38 : 0);
              const pz = r.centerZ + (isZ ? 0 : side * 1.38);
              propColliders.push({
                kind: "CHAMFER_PILASTER",
                minX: px - (isZ ? 0.13 : 0.16),
                maxX: px + (isZ ? 0.13 : 0.16),
                minZ: pz - (isZ ? 0.16 : 0.13),
                maxZ: pz + (isZ ? 0.16 : 0.13),
                height: levelData.environment.ceilingHeight,
              });
            }
          }
        } else if (!(cx === 0 && cz === 0 && lx <= 1 && lz <= 1)) {
          props.push({ kind: "FLOOR_GRATE", x: r.centerX, z: r.centerZ });
        }

        if (leftSolid) props.push({ kind: "SIDE_PIPE_RUN", x: r.minX + 0.16, z: r.centerZ, axis: "z", hasValve: (lx + lz) % 3 === 0 });
        if (rightSolid) props.push({ kind: "SIDE_PIPE_RUN", x: r.maxX - 0.16, z: r.centerZ, axis: "z", hasValve: false });
        if (northSolid) props.push({ kind: "SIDE_PIPE_RUN", x: r.centerX, z: r.minZ + 0.16, axis: "x", hasValve: (lx + lz) % 4 === 0 });
        if (southSolid) props.push({ kind: "SIDE_PIPE_RUN", x: r.centerX, z: r.maxZ - 0.16, axis: "x", hasValve: false });

        if ((lx + lz) % 3 === 1) {
          if (leftSolid) props.push({ kind: "RISER_PIPE_BUNDLE", x: r.minX + 0.20, z: r.centerZ + 0.72, rotY: Math.PI / 2 });
          else if (northSolid) props.push({ kind: "RISER_PIPE_BUNDLE", x: r.centerX + 0.72, z: r.minZ + 0.20, rotY: 0 });
        }

        if (lx === 5 && lz === 1 && (!isColdZone || (cx === 0 && cz === 0))) {
          props.push({ kind: "STEAM_VENT", x: r.centerX, z: r.centerZ });
        } else if (lx === 1 && lz === 5 && (isColdZone || (cx === 0 && cz === 0))) {
          props.push({ kind: "COLD_VENT", x: r.centerX, z: r.centerZ });
        }
      }
    }

    // 2-3 sparse caged industrial bulkhead lamps per chunk (some with failing-bulb stutter)
    const l2LampCells = [[1, 1], [5, 3], [1, 5]];
    l2LampCells.forEach(([lx, lz], idx) => {
      if (SOLID_CELL_TYPES.has(grid[lz][lx])) return;
      if (idx === 2 && Math.abs(cx + cz) % 2 === 1) return;
      const pt = cellWorldRect(cx, cz, lx, lz);
      lights.push({
        x: pt.centerX,
        y: levelData.environment.ceilingHeight - 0.1,
        z: pt.centerZ,
        rotY: 0,
        flickerPhase: (Math.abs(cx * 3 + cz * 7 + idx * 5) % 11) * 0.5,
        stutter: Math.abs(cx + cz + idx) % 3 === 0,
      });
    });
  } else if (levelId === "level_3") {
    // Level 3: Underground electrical substation — 3 distinct zones + irregular conduit/prop placement
    applyCrossChunkSeams(grid, seedNum, levelId, cx, cz);
    const l3Ox = cx * CHUNK_WORLD_SIZE;
    const l3Oz = cz * CHUNK_WORLD_SIZE;
    const h3 = levelData.environment.ceilingHeight;
    prebuiltWalls = [];
    const zoneRoll = cx === 0 && cz === 0 ? 0 : chunkHash % 3;
    const jit = (span) => (rng() - 0.5) * span;

    if (zoneRoll === 0) {
      areaId = "substation_hall";
      areaName = "変電保守エリア (Substation Hall)";
      const gapOff = cx === 0 && cz === 0 ? 0 : jit(1.0);
      addWallBox(prebuiltWalls, l3Ox + 4.0, l3Ox + 6.6 + gapOff, l3Oz + 4.0, l3Oz + 4.36, h3);
      addWallBox(prebuiltWalls, l3Ox + 9.0 + gapOff, l3Ox + 11.6, l3Oz + 4.0, l3Oz + 4.36, h3);
      addWallBox(prebuiltWalls, l3Ox + 4.0, l3Ox + 4.36, l3Oz + 4.36, l3Oz + 11.24, h3);
      addWallBox(prebuiltWalls, l3Ox + 11.24, l3Ox + 11.6, l3Oz + 4.36, l3Oz + 6.6, h3);
      addWallBox(prebuiltWalls, l3Ox + 11.24, l3Ox + 11.6, l3Oz + 9.0, l3Oz + 11.24, h3);
      addWallBox(prebuiltWalls, l3Ox + 4.0, l3Ox + 6.2, l3Oz + 11.24, l3Oz + 11.6, h3);
      addWallBox(
        prebuiltWalls,
        l3Ox + 6.2,
        l3Ox + 9.2,
        l3Oz + 11.24,
        l3Oz + 11.6,
        h3,
        "solid",
        cx === 0 && cz === 0 ? CELL_TYPES.GLITCH_WALL : CELL_TYPES.WALL
      );
      addWallBox(prebuiltWalls, l3Ox + 9.2, l3Ox + 11.6, l3Oz + 11.24, l3Oz + 11.6, h3);

      addWallBox(prebuiltWalls, l3Ox + 16.0, l3Ox + 23.2, l3Oz + 4.0, l3Oz + 4.36, h3);
      addWallBox(prebuiltWalls, l3Ox + 16.0, l3Ox + 16.36, l3Oz + 4.36, l3Oz + 11.24, h3);
      addWallBox(prebuiltWalls, l3Ox + 22.84, l3Ox + 23.2, l3Oz + 4.36, l3Oz + 11.24, h3);
      addWallBox(prebuiltWalls, l3Ox + 16.0, l3Ox + 18.4, l3Oz + 11.24, l3Oz + 11.6, h3);
      addWallBox(prebuiltWalls, l3Ox + 20.8, l3Ox + 23.2, l3Oz + 11.24, l3Oz + 11.6, h3);

      addWallBox(prebuiltWalls, l3Ox + 4.0, l3Ox + 6.6, l3Oz + 16.0, l3Oz + 16.36, h3);
      addWallBox(prebuiltWalls, l3Ox + 9.0, l3Ox + 11.6, l3Oz + 16.0, l3Oz + 16.36, h3);
      addWallBox(prebuiltWalls, l3Ox + 4.0, l3Ox + 4.36, l3Oz + 16.36, l3Oz + 22.84, h3);
      addWallBox(prebuiltWalls, l3Ox + 11.24, l3Ox + 11.6, l3Oz + 16.36, l3Oz + 22.84, h3);
      addWallBox(prebuiltWalls, l3Ox + 4.0, l3Ox + 11.6, l3Oz + 22.84, l3Oz + 23.2, h3);

      addWallBox(prebuiltWalls, l3Ox + 16.0, l3Ox + 17.6, l3Oz + 16.0, l3Oz + 16.36, h3);
      addWallBox(prebuiltWalls, l3Ox + 21.6, l3Ox + 23.2, l3Oz + 16.0, l3Oz + 16.36, h3);
      addWallBox(prebuiltWalls, l3Ox + 16.0, l3Ox + 16.36, l3Oz + 16.36, l3Oz + 22.84, h3);
      addWallBox(prebuiltWalls, l3Ox + 22.84, l3Ox + 23.2, l3Oz + 16.36, l3Oz + 22.84, h3);
      addWallBox(prebuiltWalls, l3Ox + 16.0, l3Ox + 18.4, l3Oz + 22.84, l3Oz + 23.2, h3);
      addWallBox(prebuiltWalls, l3Ox + 20.8, l3Ox + 23.2, l3Oz + 22.84, l3Oz + 23.2, h3);

      props.push({ kind: "L3_IRON_GATE", x: l3Ox + 11.42, z: l3Oz + 7.8, rotY: Math.PI / 2 });
      props.push({ kind: "L3_ELEC_ROOM", x: l3Ox + 17.2 + gapOff * 0.4, z: l3Oz + 3.74, rotY: 0 });
      props.push({ kind: "L3_ROOM_SIGN", x: l3Ox + 10.2, z: l3Oz + 3.95, rotY: 0 });
      props.push({ kind: "L3_MANHOLE", x: l3Ox + 13.8, z: l3Oz + 19.6 });
      props.push({ kind: "L3_WATER_TUNNEL", x: l3Ox + 19.6, z: l3Oz + 19.6, rotY: 0 });
      for (const coneOff of [-0.55, 0.0, 0.55]) {
        props.push({ kind: "L3_TRAFFIC_CONE", x: l3Ox + 1.9 + coneOff, z: l3Oz + 13.2 });
      }
      for (const [tx, tz, trot] of [
        [5.1, 7.8, Math.PI / 2],
        [17.1, 7.8, Math.PI / 2],
        [7.8, 22.1, Math.PI],
      ]) {
        props.push({ kind: "L3_TRANSFORMER", x: l3Ox + tx, z: l3Oz + tz, rotY: trot });
        propColliders.push({ kind: "L3_TRANSFORMER", minX: l3Ox + tx - 0.52, maxX: l3Ox + tx + 0.52, minZ: l3Oz + tz - 0.52, maxZ: l3Oz + tz + 0.52, height: 2.2 });
      }
    } else if (zoneRoll === 1) {
      areaId = "generator_gallery";
      areaName = "大型発電機ギャラリー (Generator Gallery)";
      addWallBox(prebuiltWalls, l3Ox + 4.2, l3Ox + 4.56, l3Oz + 4.2, l3Oz + 10.6, h3);
      addWallBox(prebuiltWalls, l3Ox + 4.2, l3Ox + 4.56, l3Oz + 13.4, l3Oz + 20.2, h3);
      addWallBox(prebuiltWalls, l3Ox + 19.4, l3Ox + 19.76, l3Oz + 4.2, l3Oz + 11.4, h3);
      addWallBox(prebuiltWalls, l3Ox + 19.4, l3Ox + 19.76, l3Oz + 14.2, l3Oz + 20.2, h3);
      addWallBox(prebuiltWalls, l3Ox + 9.2, l3Ox + 15.0, l3Oz + 11.8, l3Oz + 12.16, h3);
      props.push({ kind: "L3_ELEC_ROOM", x: l3Ox + 11.2, z: l3Oz + 11.58, rotY: 0 });
      props.push({ kind: "L3_IRON_GATE", x: l3Ox + 4.38, z: l3Oz + 12.0, rotY: Math.PI / 2 });
      for (let gi = 0; gi < 4; gi += 1) {
        const tx = 6.8 + (gi % 2) * 10.2 + jit(0.9);
        const tz = 6.2 + Math.floor(gi / 2) * 10.6 + jit(0.8);
        props.push({ kind: "L3_TRANSFORMER", x: l3Ox + tx, z: l3Oz + tz, rotY: gi % 2 === 0 ? 0 : Math.PI });
        propColliders.push({ kind: "L3_TRANSFORMER", minX: l3Ox + tx - 0.52, maxX: l3Ox + tx + 0.52, minZ: l3Oz + tz - 0.52, maxZ: l3Oz + tz + 0.52, height: 2.2 });
      }
      props.push({ kind: "L3_TRAFFIC_CONE", x: l3Ox + 14.6, z: l3Oz + 4.8 });
      props.push({ kind: "L3_TRAFFIC_CONE", x: l3Ox + 15.3, z: l3Oz + 5.1 });
    } else {
      areaId = "drainage_tunnels";
      areaName = "下層排水暗渠 (Drainage Tunnels)";
      addWallBox(prebuiltWalls, l3Ox + 4.2, l3Ox + 10.8, l3Oz + 4.2, l3Oz + 4.56, h3);
      addWallBox(prebuiltWalls, l3Ox + 13.6, l3Ox + 20.8, l3Oz + 4.2, l3Oz + 4.56, h3);
      addWallBox(prebuiltWalls, l3Ox + 4.2, l3Ox + 10.4, l3Oz + 19.8, l3Oz + 20.16, h3);
      addWallBox(prebuiltWalls, l3Ox + 13.8, l3Ox + 20.8, l3Oz + 19.8, l3Oz + 20.16, h3);
      addWallBox(prebuiltWalls, l3Ox + 11.8, l3Ox + 12.16, l3Oz + 7.0, l3Oz + 17.2, h3);
      props.push({ kind: "L3_WATER_TUNNEL", x: l3Ox + 8.0, z: l3Oz + 12.0, rotY: 0 });
      props.push({ kind: "L3_WATER_TUNNEL", x: l3Ox + 16.4, z: l3Oz + 12.0 + jit(1.4), rotY: 0 });
      props.push({ kind: "L3_MANHOLE", x: l3Ox + 12.0, z: l3Oz + 5.6 });
      props.push({ kind: "VENT_FAN", x: l3Ox + 12.22, z: l3Oz + 9.2, y: 2.2, axis: "x" });
      props.push({ kind: "L3_TRANSFORMER", x: l3Ox + 6.4, z: l3Oz + 5.2, rotY: 0 });
      propColliders.push({ kind: "L3_TRANSFORMER", minX: l3Ox + 5.88, maxX: l3Ox + 6.92, minZ: l3Oz + 4.68, maxZ: l3Oz + 5.72, height: 2.2 });
    }

    if (cx === 0 && cz === 0) {
      interactables.push({
        id: "l3_elevator_l4",
        type: "EXIT_DOOR",
        triggerType: "EXIT_DOOR",
        label: "業務用エレベーター [Level 4 オフィスへ] (Eキー)",
        x: l3Ox + 19.6,
        z: l3Oz + 3.86,
        lx: 6,
        lz: 1,
        context: { targetLevelId: "level_4", portalStyle: "elevator", rotY: 0 },
      });
      interactables.push({
        id: "l3_office_door_l4",
        type: "EXIT_DOOR",
        triggerType: "EXIT_DOOR",
        label: "金属防火扉 [OFFICE SECTOR → Level 4] (Eキー)",
        x: l3Ox + 3.86,
        z: l3Oz + 19.6,
        lx: 1,
        lz: 6,
        context: { targetLevelId: "level_4", portalStyle: "fire_door", rotY: -Math.PI / 2 },
      });
      interactables.push({
        id: "l3_manhole_l11",
        type: "EXIT_DOOR",
        triggerType: "EXIT_DOOR",
        label: "マンホール縦坑 [Level 11 街路へ] (Eキー)",
        x: l3Ox + 13.8,
        z: l3Oz + 19.6,
        lx: 4,
        lz: 6,
        context: { targetLevelId: "level_11", portalStyle: "manhole", rotY: 0 },
      });
      interactables.push({
        id: "l3_back_l2",
        type: "EXIT_DOOR",
        triggerType: "EXIT_DOOR",
        label: "保守連絡扉 [Level 2 へ戻る] (Eキー)",
        x: l3Ox + 3.86,
        z: l3Oz + 7.8,
        lx: 1,
        lz: 2,
        context: { targetLevelId: "level_2", portalStyle: "fire_door", rotY: -Math.PI / 2 },
      });
      interactables.push({
        id: "l3_glitch_wall",
        type: "GLITCH_WALL",
        triggerType: "NOCLIP_WALL",
        label: "高圧配線境界壁 (Nキーでノークリップ)",
        x: l3Ox + 7.7,
        z: l3Oz + 11.42,
        lx: 2,
        lz: 3,
        context: {},
      });
    }

    for (const laneCoord of [1.9, 13.8]) {
      props.push({ kind: "L3_WIRE_BUNDLE", x: l3Ox + laneCoord - 0.45, z: l3Oz + 12.0, y: 2.82, length: CHUNK_WORLD_SIZE, axis: "z" });
      props.push({ kind: "OVERHEAD_PIPE", x: l3Ox + laneCoord + 0.45, z: l3Oz + 12.0, y: 2.92, length: CHUNK_WORLD_SIZE, axis: "z" });
      props.push({ kind: "L3_WIRE_BUNDLE", x: l3Ox + 12.0, z: l3Oz + laneCoord - 0.45, y: 2.82, length: CHUNK_WORLD_SIZE, axis: "x" });
    }
    props.push({ kind: "VENT_FAN", x: l3Ox + 3.96, z: l3Oz + 5.6, y: 2.35, axis: "x" });

    for (const [lxPos, lzPos] of [[1.9, 7.8], [1.9, 19.6], [13.8, 1.9], [13.8, 13.8], [19.6, 1.9]]) {
      lights.push({
        x: l3Ox + lxPos,
        y: h3 - 0.06,
        z: l3Oz + lzPos,
        rotY: 0,
        flickerPhase: ((Math.round(lxPos) * 3 + Math.round(lzPos) * 7 + Math.abs(cx + cz)) % 13) * 0.4,
      });
    }
  } else if (levelId === "level_4") {
    // Level 4: Cross-media aligned abandoned office — repeating suites, controlled sightlines (crank baffles & closed doors),
    // corridor-visible rainy fog windows (Fandom primary), missing dark ceiling panels, and iconic office fixtures.
    applyCrossChunkSeams(grid, seedNum, levelId, cx, cz);
    const l4Ox = cx * CHUNK_WORLD_SIZE;
    const l4Oz = cz * CHUNK_WORLD_SIZE;
    const h4 = levelData.environment.ceilingHeight;
    prebuiltWalls = [];
    const zoneRoll = cx === 0 && cz === 0 ? 0 : chunkHash % 3;
    const jit = (span) => (rng() - 0.5) * span;

    // 4-sided cross-chunk continuous boundary walls (strictly non-overlapping corners)
    // Open hallway ports: X=[1.0..4.0] & Z=[1.0..4.0]; secondary doorway ports: X=[11.0..12.8] & Z=[11.0..12.8]
    for (const [z0, z1] of [[0.0, 1.0], [4.0, 11.0], [12.8, 24.0]]) {
      addWallBox(prebuiltWalls, l4Ox + 0.0, l4Ox + 0.22, l4Oz + z0, l4Oz + z1, h4);
      addWallBox(prebuiltWalls, l4Ox + 23.78, l4Ox + 24.0, l4Oz + z0, l4Oz + z1, h4);
    }
    for (const [x0, x1] of [[0.22, 1.0], [4.0, 11.0], [12.8, 23.78]]) {
      addWallBox(prebuiltWalls, l4Ox + x0, l4Ox + x1, l4Oz + 0.0, l4Oz + 0.22, h4);
      addWallBox(prebuiltWalls, l4Ox + x0, l4Ox + x1, l4Oz + 23.78, l4Oz + 24.0, h4);
    }
    // Rain + thick-fog windows along the North & West perimeter corridors (clearly visible from main walkway)
    props.push({ kind: "L4_RAIN_WINDOW", x: l4Ox + 7.4, z: l4Oz + 0.31, rotY: 0 });
    props.push({ kind: "L4_RAIN_WINDOW", x: l4Ox + 0.31, z: l4Oz + 7.4, rotY: Math.PI / 2 });
    if (zoneRoll !== 1) {
      props.push({ kind: "L4_RAIN_WINDOW", x: l4Ox + 20.0, z: l4Oz + 0.31, rotY: 0 });
      props.push({ kind: "L4_RAIN_WINDOW", x: l4Ox + 0.31, z: l4Oz + 20.0, rotY: Math.PI / 2 });
    }

    // Interior corridor walls separating the NW L-shaped hallway (~3.78m wide) from continuous room suites
    // Reduced doorway density vs v0.5.2 to avoid Swiss-cheese perforations & excessive sightlines
    const ewCorridorSegs = zoneRoll === 0
      ? [[4.22, 6.8], [8.6, 11.0], [12.8, 23.78]]
      : [[4.22, 6.8], [8.6, 23.78]];
    const nsCorridorSegs = zoneRoll === 0
      ? [[4.22, 6.8], [8.6, 11.0], [12.8, 23.78]]
      : [[4.22, 6.8], [8.6, 23.78]];
    for (const [x0, x1] of ewCorridorSegs) {
      addWallBox(prebuiltWalls, l4Ox + x0, l4Ox + x1, l4Oz + 4.0, l4Oz + 4.22, h4);
    }
    for (const [z0, z1] of nsCorridorSegs) {
      addWallBox(prebuiltWalls, l4Ox + 4.0, l4Ox + 4.22, l4Oz + z0, l4Oz + z1, h4);
    }

    // Primary open/inward-swung doors + solid-mounted closed doors (Level4altbg.png style)
    props.push({ kind: "L4_OFFICE_DOOR", x: l4Ox + 7.7, z: l4Oz + 4.11, rotY: 0 });
    props.push({ kind: "L4_OFFICE_DOOR", x: l4Ox + 4.11, z: l4Oz + 7.7, rotY: Math.PI / 2 });
    if (zoneRoll === 0) {
      props.push({ kind: "L4_OFFICE_DOOR", x: l4Ox + 11.9, z: l4Oz + 4.11, rotY: 0 });
      props.push({ kind: "L4_OFFICE_DOOR", x: l4Ox + 4.11, z: l4Oz + 11.9, rotY: Math.PI / 2 });
    }
    // Solid-backed closed corporate suite doors (no sightline leak, breaks blank drywall stretches)
    props.push({ kind: "L4_CLOSED_DOOR", x: l4Ox + 18.6, z: l4Oz + 3.96, rotY: Math.PI });
    props.push({ kind: "L4_CLOSED_DOOR", x: l4Ox + 3.96, z: l4Oz + 18.6, rotY: -Math.PI / 2 });
    // Cross-chunk secondary doorway frames
    props.push({ kind: "L4_OFFICE_DOOR", x: l4Ox + 11.9, z: l4Oz + 23.89, rotY: 0, openWide: true });
    props.push({ kind: "L4_OFFICE_DOOR", x: l4Ox + 23.89, z: l4Oz + 11.9, rotY: Math.PI / 2, openWide: true });

    // Subtle corridor EXIT sign & iconic office water cooler
    props.push({ kind: "L4_EXIT_SIGN", x: l4Ox + 7.7, z: l4Oz + 3.94, rotY: Math.PI });
    props.push({ kind: "L4_WATER_COOLER", x: l4Ox + 15.2, z: l4Oz + 3.60, rotY: Math.PI });
    propColliders.push({ kind: "L4_WATER_COOLER", minX: l4Ox + 14.92, maxX: l4Ox + 15.48, minZ: l4Oz + 3.32, maxZ: l4Oz + 3.88, height: 1.4 });

    for (const [px, pz] of [[5.8, 5.8], [17.8, 5.8], [5.8, 17.8], [17.8, 17.8]]) {
      addWallBox(
        prebuiltWalls,
        l4Ox + px - 0.30,
        l4Ox + px + 0.30,
        l4Oz + pz - 0.30,
        l4Oz + pz + 0.30,
        h4,
        "office_pillar",
        CELL_TYPES.PILLAR
      );
    }

    if (zoneRoll === 0) {
      areaId = "workrooms_main";
      areaName = "商業オフィス・連続執務室＆会議室 (Workrooms)";
      props.push({ kind: "L4_RAIN_WINDOW", x: l4Ox + 7.8, z: l4Oz + 23.69, rotY: Math.PI });
      props.push({ kind: "L4_RAIN_WINDOW", x: l4Ox + 18.6, z: l4Oz + 23.69, rotY: Math.PI });
      // Utility power poles tucked beside cubicle wings (Level4altbg.png — avoids lone pole stranded in empty room)
      props.push({ kind: "L4_POWER_POLE", x: l4Ox + 8.6, z: l4Oz + 12.6 });
      props.push({ kind: "L4_POWER_POLE", x: l4Ox + 15.2, z: l4Oz + 12.6 });
      addWallBox(prebuiltWalls, l4Ox + 18.0, l4Ox + 23.0, l4Oz + 12.0, l4Oz + 12.22, h4);
      addWallBox(prebuiltWalls, l4Ox + 18.0, l4Ox + 18.22, l4Oz + 12.22, l4Oz + 14.8, h4);
      addWallBox(
        prebuiltWalls,
        l4Ox + 18.0,
        l4Ox + 18.22,
        l4Oz + 14.8,
        l4Oz + 17.50,
        h4,
        "solid",
        cx === 0 && cz === 0 ? CELL_TYPES.GLITCH_WALL : CELL_TYPES.WALL
      );
      addWallBox(prebuiltWalls, l4Ox + 22.78, l4Ox + 23.0, l4Oz + 12.22, l4Oz + 17.6, h4);

      // Level4Workrooms1.png style glass conference room + central open aisle flanked by symmetrical cubicle wings
      props.push({ kind: "L4_GLASS_PARTITION", x: l4Ox + 10.7, z: l4Oz + 8.7, rotY: 0 });
      propColliders.push({ kind: "L4_GLASS_WALL", minX: l4Ox + 7.1, maxX: l4Ox + 14.3, minZ: l4Oz + 6.55, maxZ: l4Oz + 6.75, height: h4 });
      propColliders.push({ kind: "L4_GLASS_WALL", minX: l4Ox + 7.1, maxX: l4Ox + 7.3, minZ: l4Oz + 6.75, maxZ: l4Oz + 10.75, height: h4 });
      propColliders.push({ kind: "L4_GLASS_WALL", minX: l4Ox + 14.1, maxX: l4Ox + 14.3, minZ: l4Oz + 6.75, maxZ: l4Oz + 10.75, height: h4 });
      propColliders.push({ kind: "L4_CONF_TABLE", minX: l4Ox + 9.2, maxX: l4Ox + 12.2, minZ: l4Oz + 8.15, maxZ: l4Oz + 9.25, height: 0.85 });

      props.push({ kind: "L4_CUBICLE_ROW", x: l4Ox + 7.8, z: l4Oz + 15.2, rotY: Math.PI / 2 });
      propColliders.push({ kind: "L4_CUBICLE_ROW", minX: l4Ox + 7.3, maxX: l4Ox + 8.3, minZ: l4Oz + 12.95, maxZ: l4Oz + 17.45, height: 1.35 });
      props.push({ kind: "L4_CUBICLE_ROW", x: l4Ox + 14.6, z: l4Oz + 15.2, rotY: -Math.PI / 2 });
      propColliders.push({ kind: "L4_CUBICLE_ROW", minX: l4Ox + 14.1, maxX: l4Ox + 15.1, minZ: l4Oz + 12.95, maxZ: l4Oz + 17.45, height: 1.35 });
      props.push({ kind: "L4_CUBICLE", x: l4Ox + 15.2, z: l4Oz + 20.2, rotY: 0 });
      propColliders.push({ kind: "L4_CUBICLE", minX: l4Ox + 14.35, maxX: l4Ox + 16.05, minZ: l4Oz + 19.35, maxZ: l4Oz + 21.05, height: 1.35 });
      props.push({ kind: "L4_OFFICE_DESK", x: l4Ox + 8.6, z: l4Oz + 20.2, rotY: 0 });
      propColliders.push({ kind: "L4_OFFICE_DESK", minX: l4Ox + 7.88, maxX: l4Ox + 9.32, minZ: l4Oz + 19.78, maxZ: l4Oz + 20.62, height: 0.8 });

      props.push({ kind: "L4_VENDING_MACHINE", x: l4Ox + 19.6, z: l4Oz + 12.66, rotY: 0 });
      propColliders.push({ kind: "L4_VENDING_MACHINE", minX: l4Ox + 19.08, maxX: l4Ox + 20.12, minZ: l4Oz + 12.24, maxZ: l4Oz + 13.08, height: 2.05 });

      // Sparse missing ceiling panels & dead troffers in bright spawn workroom
      props.push({ kind: "L4_DEAD_TROFFER", x: l4Ox + 14.5, z: l4Oz + 18.8 });
      props.push({ kind: "L4_CEILING_GAP", x: l4Ox + 21.2, z: l4Oz + 2.4 });
    } else if (zoneRoll === 1) {
      areaId = "executive_suites";
      areaName = "個別執務室・連続スイート群 (Executive Suites)";
      // Staggered corridor crank baffles break infinite straight sightline while staying 1.53m–1.75m passable
      addWallBox(prebuiltWalls, l4Ox + 15.2, l4Ox + 15.42, l4Oz + 0.22, l4Oz + 2.25, h4);
      addWallBox(prebuiltWalls, l4Ox + 1.75, l4Ox + 4.0, l4Oz + 15.2, l4Oz + 15.42, h4);

      for (const [z0, z1] of [[4.22, 10.6], [13.02, 19.4], [21.2, 23.78]]) {
        addWallBox(prebuiltWalls, l4Ox + 12.8, l4Ox + 13.02, l4Oz + z0, l4Oz + z1, h4);
      }
      for (const [x0, x1] of [[4.22, 6.8], [8.6, 12.8], [13.02, 19.0], [20.8, 23.78]]) {
        addWallBox(prebuiltWalls, l4Ox + x0, l4Ox + x1, l4Oz + 12.8, l4Oz + 13.02, h4);
      }
      props.push({ kind: "L4_OFFICE_DOOR", x: l4Ox + 7.7, z: l4Oz + 12.91, rotY: 0 });
      props.push({ kind: "L4_OFFICE_DOOR", x: l4Ox + 19.9, z: l4Oz + 12.91, rotY: 0 });
      props.push({ kind: "L4_OFFICE_DOOR", x: l4Ox + 12.91, z: l4Oz + 20.3, rotY: Math.PI / 2 });

      props.push({ kind: "L4_RAIN_WINDOW", x: l4Ox + 7.8, z: l4Oz + 23.69, rotY: Math.PI });
      props.push({ kind: "L4_RAIN_WINDOW", x: l4Ox + 18.2, z: l4Oz + 23.69, rotY: Math.PI });
      props.push({ kind: "L4_GLASS_PARTITION", x: l4Ox + 18.4, z: l4Oz + 9.0, rotY: 0 });
      propColliders.push({ kind: "L4_GLASS_WALL", minX: l4Ox + 14.8, maxX: l4Ox + 22.0, minZ: l4Oz + 6.85, maxZ: l4Oz + 7.05, height: h4 });
      propColliders.push({ kind: "L4_GLASS_WALL", minX: l4Ox + 14.8, maxX: l4Ox + 15.0, minZ: l4Oz + 7.05, maxZ: l4Oz + 11.05, height: h4 });
      propColliders.push({ kind: "L4_GLASS_WALL", minX: l4Ox + 21.8, maxX: l4Ox + 22.0, minZ: l4Oz + 7.05, maxZ: l4Oz + 11.05, height: h4 });
      propColliders.push({ kind: "L4_CONF_TABLE", minX: l4Ox + 16.9, maxX: l4Ox + 19.9, minZ: l4Oz + 8.45, maxZ: l4Oz + 9.55, height: 0.85 });
      for (const [dx, dz] of [[8.4, 8.2], [8.2, 17.6], [19.0, 17.8]]) {
        const jx = dx + jit(0.6);
        const jz = dz + jit(0.6);
        const rot = (rng() - 0.5) * 0.3;
        props.push({ kind: "L4_OFFICE_DESK", x: l4Ox + jx, z: l4Oz + jz, rotY: rot });
        propColliders.push({ kind: "L4_OFFICE_DESK", minX: l4Ox + jx - 0.72, maxX: l4Ox + jx + 0.72, minZ: l4Oz + jz - 0.42, maxZ: l4Oz + jz + 0.42, height: 0.8 });
      }
      props.push({ kind: "L4_CUBICLE", x: l4Ox + 10.6, z: l4Oz + 18.8, rotY: 0 });
      propColliders.push({ kind: "L4_CUBICLE", minX: l4Ox + 9.75, maxX: l4Ox + 11.45, minZ: l4Oz + 17.95, maxZ: l4Oz + 19.65, height: 1.35 });
      props.push({ kind: "L4_CEILING_GAP", x: l4Ox + 9.8, z: l4Oz + 2.2 });
      props.push({ kind: "L4_CEILING_GAP", x: l4Ox + 18.6, z: l4Oz + 15.8 });
      props.push({ kind: "L4_DEAD_TROFFER", x: l4Ox + 2.4, z: l4Oz + 11.6 });
    } else {
      areaId = "barren_hall";
      areaName = "空虚な連続空きオフィス (Barren Empty Rooms)";
      // Moody Fandom RewriteBG vibe: corridor columns + crank walls cut long sightline; lots of missing dark ceiling tiles
      addWallBox(prebuiltWalls, l4Ox + 10.2, l4Ox + 10.9, l4Oz + 1.15, l4Oz + 1.85, h4, "office_pillar", CELL_TYPES.PILLAR);
      addWallBox(prebuiltWalls, l4Ox + 1.15, l4Ox + 1.85, l4Oz + 10.2, l4Oz + 10.9, h4, "office_pillar", CELL_TYPES.PILLAR);
      addWallBox(prebuiltWalls, l4Ox + 18.2, l4Ox + 18.42, l4Oz + 1.75, l4Oz + 4.0, h4);
      addWallBox(prebuiltWalls, l4Ox + 0.22, l4Ox + 2.25, l4Oz + 18.2, l4Oz + 18.42, h4);

      for (const [z0, z1] of [[4.22, 6.8], [8.6, 19.0], [20.8, 23.78]]) {
        addWallBox(prebuiltWalls, l4Ox + 13.0, l4Ox + 13.22, l4Oz + z0, l4Oz + z1, h4);
      }
      for (const [x0, x1] of [[4.22, 6.8], [8.6, 13.0], [13.22, 19.0], [20.8, 23.78]]) {
        addWallBox(prebuiltWalls, l4Ox + x0, l4Ox + x1, l4Oz + 13.0, l4Oz + 13.22, h4);
      }
      props.push({ kind: "L4_OFFICE_DOOR", x: l4Ox + 13.11, z: l4Oz + 7.7, rotY: Math.PI / 2 });
      props.push({ kind: "L4_OFFICE_DOOR", x: l4Ox + 13.11, z: l4Oz + 19.9, rotY: Math.PI / 2 });
      props.push({ kind: "L4_OFFICE_DOOR", x: l4Ox + 7.7, z: l4Oz + 13.11, rotY: 0 });
      props.push({ kind: "L4_OFFICE_DOOR", x: l4Ox + 19.9, z: l4Oz + 13.11, rotY: 0 });
      props.push({ kind: "L4_RAIN_WINDOW", x: l4Ox + 16.5, z: l4Oz + 23.69, rotY: Math.PI });
      props.push({ kind: "L4_RAIN_WINDOW", x: l4Ox + 7.8, z: l4Oz + 23.69, rotY: Math.PI });
      const loneX = 9.0 + jit(1.4);
      const loneZ = 18.0 + jit(1.4);
      props.push({ kind: "L4_OFFICE_DESK", x: l4Ox + loneX, z: l4Oz + loneZ, rotY: jit(1.1) });
      propColliders.push({ kind: "L4_OFFICE_DESK", minX: l4Ox + loneX - 0.72, maxX: l4Ox + loneX + 0.72, minZ: l4Oz + loneZ - 0.42, maxZ: l4Oz + loneZ + 0.42, height: 0.8 });
      props.push({ kind: "CARPET_INDENT", x: l4Ox + 18.2, z: l4Oz + 9.2, w: 1.8, d: 1.4, rotY: 0 });
      // Prominent missing ceiling tile cavities & dead panels (Level4RewriteBackground.gif)
      for (const [gx, gz] of [[2.2, 2.2], [7.8, 2.4], [14.8, 2.2], [2.4, 15.2], [8.6, 8.6], [16.4, 8.4], [18.6, 17.8], [9.2, 20.6]]) {
        props.push({ kind: "L4_CEILING_GAP", x: l4Ox + gx, z: l4Oz + gz });
      }
      props.push({ kind: "L4_DEAD_TROFFER", x: l4Ox + 10.7, z: l4Oz + 3.0 });
      props.push({ kind: "L4_DEAD_TROFFER", x: l4Ox + 3.0, z: l4Oz + 14.8 });
      props.push({ kind: "L4_DEAD_TROFFER", x: l4Ox + 10.8, z: l4Oz + 16.4 });
    }

    if (cx === 0 && cz === 0) {
      interactables.push({
        id: "l4_door_l3",
        type: "EXIT_DOOR",
        triggerType: "EXIT_DOOR",
        label: "階段・保守扉 [Level 3 へ戻る] (Eキー)",
        x: l4Ox + 21.4,
        z: l4Oz + 12.34,
        lx: 7,
        lz: 4,
        context: { targetLevelId: "level_3", portalStyle: "fire_door", rotY: 0 },
      });
      interactables.push({
        id: "l4_exit_l37",
        type: "EXIT_DOOR",
        triggerType: "EXIT_DOOR",
        label: "白タイル連絡廊下 [Level 37 Poolrooms へ] (Eキー)",
        x: l4Ox + 17.88,
        z: l4Oz + 13.5,
        lx: 5,
        lz: 4,
        context: { targetLevelId: "level_37", portalStyle: "corridor_arch", rotY: -Math.PI / 2 },
      });
      interactables.push({
        id: "l4_exit_l11",
        type: "EXIT_DOOR",
        triggerType: "EXIT_DOOR",
        label: "非常口 [Level 11 屋外都市へ] (Eキー)",
        x: l4Ox + 20.5,
        z: l4Oz + 11.88,
        lx: 6,
        lz: 3,
        context: { targetLevelId: "level_11", portalStyle: "fire_door", rotY: Math.PI },
      });
      interactables.push({
        id: "l4_exit_hub",
        type: "EXIT_DOOR",
        triggerType: "EXIT_DOOR",
        label: "連絡エレベーター [The Hub へ] (Eキー)",
        x: l4Ox + 23.12,
        z: l4Oz + 14.8,
        lx: 7,
        lz: 4,
        context: { targetLevelId: "the_hub", portalStyle: "elevator", rotY: Math.PI / 2 },
      });
      interactables.push({
        id: "l4_vending_almond",
        type: "PROP_INTERACT",
        triggerType: "LORE_HINT",
        label: "自販機 [Object 1: Almond Water を受け取る] (Eキー)",
        x: l4Ox + 19.6,
        z: l4Oz + 13.35,
        lx: 6,
        lz: 4,
        context: {
          msg: "自動販売機から Object 1 (Almond Water) を取得しました。ほのかなアーモンドとバニラの香りがします。",
        },
      });
      interactables.push({
        id: "l4_glitch_wall",
        type: "GLITCH_WALL",
        triggerType: "NOCLIP_WALL",
        label: "歪んだオフィス壁 (Nキーでノークリップ)",
        x: l4Ox + 18.11,
        z: l4Oz + 16.2,
        lx: 6,
        lz: 5,
        context: {},
      });
    }

    props.push({ kind: "CARPET_INDENT", x: l4Ox + 10.6, z: l4Oz + 20.8, w: 1.5, d: 1.2, rotY: 0 });
    const l4Lights = [[3.0, 3.0], [10.7, 3.0], [19.5, 3.0], [3.0, 14.8], [10.8, 16.4], [20.5, 19.6]];
    l4Lights.forEach(([lxPos, lzPos], idx) => {
      if (zoneRoll === 2 && idx !== 0 && idx !== 4) return;
      const skipMod = zoneRoll === 1 ? 4 : 6;
      if (zoneRoll !== 2 && (idx + Math.abs(cx * 3 + cz)) % skipMod === skipMod - 1) return;
      lights.push({ x: l4Ox + lxPos, y: h4 - 0.04, z: l4Oz + lzPos, rotY: 0, flickerPhase: 0 });
    });
  } else if (levelId === "level_11") {
    // Level 11: 3 urban zones + The_City_5 concrete/brick/striped building variety + The_City_Inside hollow slab zone
    applyCrossChunkSeams(grid, seedNum, levelId, cx, cz);
    const ox = cx * CHUNK_WORLD_SIZE;
    const oz = cz * CHUNK_WORLD_SIZE;
    prebuiltWalls = [];
    const zoneRoll = cx === 0 && cz === 0 ? 0 : chunkHash % 3;
    const towerStyles = ["l11_building", "l11_building_brick", "l11_building_stripe"];
    const styleA = towerStyles[Math.abs(cx * 5 + cz) % towerStyles.length];
    const styleB = towerStyles[Math.abs(cx * 3 + cz * 7 + 1) % towerStyles.length];
    const styleC = towerStyles[Math.abs(cx + cz * 11 + 2) % towerStyles.length];

    const towerAH = 30 + (Math.abs(cx * 7 + cz * 13) % 22);
    const towerBH = 26 + (Math.abs(cx * 11 + cz * 5) % 20);

    if (zoneRoll === 0) {
      areaId = "downtown_avenue";
      areaName = "大通り交差点・町家街区 (Downtown Avenue)";
      addWallBox(prebuiltWalls, ox + 9.4, ox + 23.2, oz + 9.4, oz + 16.2, towerAH, styleA);
      // Helper ensuring every L3999_LOUNGE_SET has exact matching sofa, glass coffee table & palm pot colliders
      const addLoungeWithColliders = (lx, lz, rot = 0) => {
        const cxW = nx + lx;
        const czW = nz + lz;
        const cosR = Math.cos(rot);
        const sinR = Math.sin(rot);
        const toW = (ox, oz) => [cxW + ox * cosR + oz * sinR, czW - ox * sinR + oz * cosR];
        props.push({ kind: "L3999_LOUNGE_SET", x: cxW, z: czW, rotY: rot });
        const sx = Math.abs(cosR) > 0.5 ? 1.15 : 0.52;
        const sz = Math.abs(cosR) > 0.5 ? 0.52 : 1.15;
        propColliders.push({ kind: "L3999_LOUNGE_SET", minX: cxW - sx, maxX: cxW + sx, minZ: czW - sz, maxZ: czW + sz, height: 0.95 });
        const [tx, tz] = toW(0, 1.0);
        const tsx = Math.abs(cosR) > 0.5 ? 0.58 : 0.34;
        const tsz = Math.abs(cosR) > 0.5 ? 0.34 : 0.58;
        propColliders.push({ kind: "L3999_LOUNGE_TABLE", minX: tx - tsx, maxX: tx + tsx, minZ: tz - tsz, maxZ: tz + tsz, height: 0.44 });
        const [px, pz] = toW(1.98, 0);
        propColliders.push({ kind: "L3999_PALM_POT", minX: px - 0.34, maxX: px + 0.34, minZ: pz - 0.34, maxZ: pz + 0.34, height: 1.9 });
      };

      if (cx === 0 && cz === 0) {
        addWallBox(prebuiltWalls, ox + 12.0, ox + 15.0, oz + 16.22, oz + 16.38, 4.2, "solid", CELL_TYPES.GLITCH_WALL);
        addWallBox(prebuiltWalls, ox + 16.4, ox + 23.2, oz + 18.8, oz + 23.2, towerBH, styleB);
      } else {
        const alleyShift = (rng() - 0.5) * 1.2;
        addWallBox(prebuiltWalls, ox + 9.4, ox + 15.8 + alleyShift, oz + 18.6, oz + 23.2, towerBH, styleB);
        addWallBox(prebuiltWalls, ox + 17.6 + alleyShift, ox + 23.2, oz + 18.6, oz + 23.4, towerBH + 6, styleC);
      }
      props.push({ kind: "L11_HOLLOW_LOBBY", x: ox + 16.0, z: oz + 9.28, rotY: 0 });
      props.push({ kind: "L11_DEAD_PLANTER", x: ox + 11.4, z: oz + 8.5 });
      propColliders.push({ kind: "L11_DEAD_PLANTER", minX: ox + 10.5, maxX: ox + 12.3, minZ: oz + 7.6, maxZ: oz + 9.4, height: 1.8 });
    } else if (zoneRoll === 1) {
      areaId = "dense_tenements";
      areaName = "高密度団地・極狭路地 (Dense Tenements)";
      const gapX = 14.8 + (rng() - 0.5) * 1.4;
      addWallBox(prebuiltWalls, ox + 9.2, ox + gapX, oz + 9.2, oz + 16.6, towerAH + 4, styleB);
      addWallBox(prebuiltWalls, ox + gapX + 2.2, ox + 23.4, oz + 9.2, oz + 17.2, towerBH, styleC);
      addWallBox(prebuiltWalls, ox + 9.2, ox + 23.2, oz + 19.2, oz + 23.4, towerAH - 2, styleA);
      props.push({ kind: "L11_DEAD_PLANTER", x: ox + 15.2, z: oz + 8.4 });
      propColliders.push({ kind: "L11_DEAD_PLANTER", minX: ox + 14.3, maxX: ox + 16.1, minZ: oz + 7.5, maxZ: oz + 9.3, height: 1.8 });
    } else {
      areaId = "hollow_interior";
      areaName = "空洞コンクリート構造区画 (Hollow Slab Interior)";
      // Inspired by The_City_Inside.png: open-sided concrete slab canopy & square raw concrete piers
      addWallBox(prebuiltWalls, ox + 18.2, ox + 23.2, oz + 9.4, oz + 23.2, towerAH, styleA);
      for (const [hx, hz] of [[10.4, 10.4], [15.4, 10.4], [10.4, 16.2], [15.4, 16.2], [10.4, 21.8], [15.4, 21.8]]) {
        addWallBox(prebuiltWalls, ox + hx - 0.42, ox + hx + 0.42, oz + hz - 0.42, oz + hz + 0.42, 3.8, "l11_hollow_col", CELL_TYPES.PILLAR);
      }
      props.push({ kind: "L11_HOLLOW_DECK", x: ox + 13.6, z: oz + 16.2, w: 8.6, d: 13.6, y: 3.7 });
    }

    if (cx === 0 && cz === 0) {
      interactables.push({
        id: "l11_manhole_l2",
        type: "EXIT_DOOR",
        triggerType: "EXIT_DOOR",
        label: "路面マンホール [Level 2 保守管路へ降りる] (Eキー)",
        x: ox + 6.2,
        z: oz + 12.6,
        lx: 2,
        lz: 4,
        context: { targetLevelId: "level_2", portalStyle: "manhole", rotY: 0 },
      });
      props.push({ kind: "L11_MANHOLE", x: ox + 6.2, z: oz + 12.6 });

      interactables.push({
        id: "l11_canal_l37",
        type: "EXIT_DOOR",
        triggerType: "EXIT_DOOR",
        label: "地下連絡口・白タイル扉 [Level 37: Poolrooms へ] (Eキー)",
        x: ox + 20.8,
        z: oz + 9.28,
        lx: 6,
        lz: 3,
        context: { targetLevelId: "level_37", portalStyle: "corridor_arch", rotY: Math.PI },
      });

      interactables.push({
        id: "l11_house_178_eta",
        type: "EXIT_DOOR",
        triggerType: "EXIT_DOOR",
        label: "町家玄関・障子戸 [Level 178 η: 京都の夢 へ] (Eキー)",
        x: ox + 9.85,
        z: oz + 21.0,
        lx: 3,
        lz: 6,
        context: { targetLevelId: "level_178_eta", portalStyle: "shoji_entrance", rotY: -Math.PI / 2 },
      });
      props.push({ kind: "L11_JAPANESE_HOUSE", x: ox + 12.6, z: oz + 21.0, rotY: -Math.PI / 2 });
      propColliders.push({
        kind: "L11_JAPANESE_HOUSE",
        minX: ox + 10.1,
        maxX: ox + 15.2,
        minZ: oz + 18.8,
        maxZ: oz + 23.2,
        height: 5.2,
      });

      interactables.push({
        id: "l11_glitch_wall",
        type: "GLITCH_WALL",
        triggerType: "NOCLIP_WALL",
        label: "歪んだ路地裏ビル外壁 (Nキーでノークリップ)",
        x: ox + 13.5,
        z: oz + 16.45,
        lx: 4,
        lz: 5,
        context: {},
      });
    }

    props.push({ kind: "L11_SIDEWALK", x: ox + 15.6, z: oz + 8.5, w: 16.0, d: 1.8 });
    props.push({ kind: "L11_SIDEWALK", x: ox + 8.5, z: oz + 16.3, w: 1.8, d: 13.8 });
    props.push({ kind: "L11_ROAD_MARKING", x: ox + 3.8, z: oz + 16.6, length: 13.6, axis: "z" });
    props.push({ kind: "L11_ROAD_MARKING", x: ox + 16.6, z: oz + 3.8, length: 13.6, axis: "x" });
    props.push({ kind: "L11_CROSSWALK", x: ox + 3.8, z: oz + 8.2, axis: "x" });
    props.push({ kind: "L11_CROSSWALK", x: ox + 8.2, z: oz + 3.8, axis: "z" });
    props.push({ kind: "L11_TRAFFIC_LIGHT", x: ox + 8.1, z: oz + 8.1, rotY: 0, phase: Math.abs(cx * 3 + cz * 7) % 10 });
    props.push({ kind: "L11_TRAFFIC_LIGHT", x: ox + 8.1, z: oz + 22.4, rotY: -Math.PI / 2, phase: (Math.abs(cx * 5 + cz) + 3) % 10 });
    props.push({ kind: "L11_STREET_LAMP", x: ox + 8.2, z: oz + 13.6, rotY: 0 });
    props.push({ kind: "L11_STREET_LAMP", x: ox + 17.6, z: oz + 8.2, rotY: Math.PI / 2 });
    props.push({ kind: "L11_STREET_SIGN", x: ox + 8.3, z: oz + 10.6, rotY: 0 });
    // Outdoor daytime smoggy cityscape — strictly zero ceiling lights
  } else if (levelId === "level_37") {
    // Level 37: "Sublimity" (Poolrooms) — Canonical 5x5 (4.8m) wet corridor & chamber grid
    // Standardized 9.6..14.4 N/S/E/W corridor ports connect seamlessly across every chunk seed.
    applyCrossChunkSeams(grid, seedNum, levelId, cx, cz);
    const px = cx * CHUNK_WORLD_SIZE;
    const pz = cz * CHUNK_WORLD_SIZE;
    const h37 = levelData.environment.ceilingHeight;
    prebuiltWalls = [];
    const roll100 = chunkHash % 100;
    const jit = (span) => (rng() - 0.5) * span;

    const L37_CELL = 4.8;
    const L37_T = 0.50;
    const L37_HALF_T = L37_T * 0.5;
    const emitL37GridWalls = (hWall, vWall) => {
      const ewAtJoint = (r, c) => {
        if (c === 0) return Boolean(hWall[r][0]);
        if (c === 5) return Boolean(hWall[r][4]);
        return Boolean(hWall[r][c - 1] || hWall[r][c]);
      };
      // EW runs own horizontal spans including corner joints (strictly clamped to [px..px+24])
      for (let r = 0; r <= 5; r += 1) {
        const z0 = r === 0 ? pz : r === 5 ? pz + 24.0 - L37_T : pz + r * L37_CELL - L37_HALF_T;
        const z1 = r === 0 ? pz + L37_T : r === 5 ? pz + 24.0 : pz + r * L37_CELL + L37_HALF_T;
        let c = 0;
        while (c < 5) {
          if (!hWall[r][c]) {
            c += 1;
            continue;
          }
          const cStart = c;
          while (c < 5 && hWall[r][c]) c += 1;
          const cEnd = c - 1;
          const x0 = cStart === 0 ? px : px + cStart * L37_CELL - L37_HALF_T;
          const x1 = cEnd === 4 ? px + 24.0 : px + (cEnd + 1) * L37_CELL + L37_HALF_T;
          addWallBox(prebuiltWalls, x0, x1, z0, z1, h37);
        }
      }
      // NS segments trim cleanly against EW joints & coalesce contiguous open-joint runs
      for (let c = 0; c <= 5; c += 1) {
        const x0 = c === 0 ? px : c === 5 ? px + 24.0 - L37_T : px + c * L37_CELL - L37_HALF_T;
        const x1 = c === 0 ? px + L37_T : c === 5 ? px + 24.0 : px + c * L37_CELL + L37_HALF_T;
        const segs = [];
        for (let r = 0; r < 5; r += 1) {
          if (!vWall[r][c]) continue;
          const hasTopEW = ewAtJoint(r, c);
          const hasBotEW = ewAtJoint(r + 1, c);
          const z0 = hasTopEW
            ? (r === 0 ? pz + L37_T : pz + r * L37_CELL + L37_HALF_T)
            : (r === 0 ? pz : pz + r * L37_CELL - L37_HALF_T);
          const z1 = hasBotEW
            ? (r === 4 ? pz + 24.0 - L37_T : pz + (r + 1) * L37_CELL - L37_HALF_T)
            : (r === 4 ? pz + 24.0 : pz + (r + 1) * L37_CELL + L37_HALF_T);
          if (z1 - z0 <= 0.05) continue;
          if (segs.length > 0 && segs[segs.length - 1][1] >= z0 - 0.002) {
            segs[segs.length - 1][1] = Math.max(segs[segs.length - 1][1], z1);
          } else {
            segs.push([z0, z1]);
          }
        }
        for (const [z0, z1] of segs) {
          addWallBox(prebuiltWalls, x0, x1, z0, z1, h37);
        }
      }
    };

    const isBorderPortCell = (c, r) =>
      (c === 2 && r === 0) || (c === 2 && r === 4) || (c === 0 && r === 2) || (c === 4 && r === 2);

    // Exact analytical circular-arc collider matching rendered ExtrudeGeometry curves millimeter-for-millimeter
    const addArcCollider = (cxArc, czArc, innerR, thickness, startAng, endAng, height = h37) => {
      const a0 = Math.min(startAng, endAng);
      const a1 = Math.max(startAng, endAng);
      propColliders.push({
        kind: "L37_CURVED_WALL",
        shape: "arc",
        cx: cxArc,
        cz: czArc,
        innerR,
        outerR: innerR + thickness,
        startAng: a0,
        endAng: a1,
        minY: 0,
        height,
      });
    };
    const addRoundPillarCollider = (cxP, czP, r = 0.60, height = h37, kind = "L37_ROUND_PILLAR") => {
      propColliders.push({ kind, shape: "cylinder", cx: cxP, cz: czP, r, minY: 0, height });
    };
    const addOBBCollider = (cxO, czO, hw, hd, rotY = 0, height = h37, kind = "OBB_PROP", minY = 0) => {
      propColliders.push({ kind, shape: "obb", cx: cxO, cz: czO, hw, hd, rotY, minY, height });
    };
    const addArchTunnelColliders = (ax, az, w = 3.8, d = 0.62, rotY = 0, height = h37, kind = "L37_ARCH_TUNNEL") => {
      const cosR = Math.cos(rotY);
      const sinR = Math.sin(rotY);
      const hwTotal = w * 0.5;
      const archHalfSpan = Math.max(0.45, hwTotal - 0.34);
      const pillarW = hwTotal - archHalfSpan;
      const hd = d * 0.5 + 0.02;
      for (const sgn of [-1, 1]) {
        const lx = sgn * (archHalfSpan + pillarW * 0.5);
        addOBBCollider(ax + lx * cosR, az - lx * sinR, pillarW * 0.5 + 0.02, hd, rotY, height, kind);
      }
    };
    const addLowDarkArchColliders = (ax, az, w = 3.4, archH = 2.1, rotY = 0, isPortal = false) => {
      const cosR = Math.cos(rotY);
      const sinR = Math.sin(rotY);
      const hwTotal = w * 0.5;
      const hr = Math.min(w * 0.42, archH * 0.72);
      const jambW = Math.max(0.12, hwTotal - hr);
      const hTotal = archH + 0.9;
      for (const sgn of [-1, 1]) {
        const lx = sgn * (hr + jambW * 0.5);
        addOBBCollider(ax + lx * cosR, az - lx * sinR, jambW * 0.5, 0.36, rotY, hTotal, "L37_LOW_DARK_ARCH");
      }
      // Pitch-black recessed back closure (skipped when arch hosts a walkable seamless portal!)
      if (!isPortal) {
        addOBBCollider(ax - sinR * 0.58, az - cosR * 0.58, hr * 1.05, 0.07, rotY, archH, "L37_LOW_DARK_ARCH");
      }
    };
    const addFloorSlotColliders = (sx, sz, w = 1.75, sh = 0.66, rotY = 0) => {
      const cosR = Math.cos(rotY);
      const sinR = Math.sin(rotY);
      const hTotal = 0.28 + sh + 0.22;
      for (const sgn of [-1, 1]) {
        const lx = sgn * (w * 0.5 + 0.11);
        addOBBCollider(sx + lx * cosR, sz - lx * sinR, 0.11, 0.16, rotY, hTotal, "L37_FLOOR_SLOT");
      }
      addOBBCollider(sx - sinR * 0.08, sz - cosR * 0.08, w * 0.5, 0.06, rotY, hTotal, "L37_FLOOR_SLOT");
    };
    const addPoolStairsColliders = (sx, sz, w = 2.1, rotY = 0) => {
      const cosR = Math.cos(rotY);
      const sinR = Math.sin(rotY);
      const sideOff = w * 0.5 + 0.12;
      for (const sgn of [-1, 1]) {
        const lx = sgn * sideOff;
        addOBBCollider(sx + lx * cosR, sz - lx * sinR, 0.12, 1.05, rotY, 0.94, "L37_POOL_STAIRS");
      }
      addOBBCollider(sx, sz, w * 0.5, 1.05, rotY, 0.88, "L37_POOL_STAIRS");
    };
    const addRailSegmentColliders = (railSegments, baseY, height = 1.05) => {
      if (!Array.isArray(railSegments)) return;
      for (const seg of railSegments) {
        const dx = seg.x1 - seg.x0;
        const dz = seg.z1 - seg.z0;
        const len = Math.hypot(dx, dz);
        if (len < 0.05) continue;
        const cxR = (seg.x0 + seg.x1) * 0.5;
        const czR = (seg.z0 + seg.z1) * 0.5;
        if (Math.abs(dz) < 0.01) {
          addOBBCollider(cxR, czR, len * 0.5, 0.04, 0, height, "L37_RAIL", baseY);
        } else if (Math.abs(dx) < 0.01) {
          addOBBCollider(cxR, czR, 0.04, len * 0.5, 0, height, "L37_RAIL", baseY);
        } else {
          addOBBCollider(cxR, czR, len * 0.5, 0.04, Math.atan2(-dz, dx), height, "L37_RAIL", baseY);
        }
      }
    };

    // Canonical Backrooms Level 37 tour directly around spawn (0,0) — exact iconic layouts, zero repetition:
    //   (0,0):  Level-37-1 "The Stairs" (spiral stair + real circular ceiling hole + low dark arch + 3D upper gallery/bridge)
    //   (1,0):  Level-37-6 "Descent" (wide circular abyssal shaft with continuous inner-wall spiral steps)
    //   (0,1):  Level-37-7 "Tunnels" (intimate parallel curved S-bend water corridor)
    //   (-1,0): PoolroomsThemeBg / Poolrooms-4 "Halls" (bullnose rounded walls + round column + low waterline dark slot)
    const orthoParity = (Math.abs(cx) + Math.abs(cz)) % 2;
    const isOuterMaze = Math.abs(cx) + Math.abs(cz) >= 2;
    const archetype =
      cx === 0 && cz === 0
        ? 0
        : cx === 1 && cz === 0
          ? 5
          : cx === 0 && cz === 1
            ? 6
            : cx === -1 && cz === 0
              ? 7
              : isOuterMaze && roll100 >= 90
                ? 8
                : orthoParity === 1 && roll100 >= 78
                  ? 4
                  : orthoParity === 0 && roll100 >= 62 && roll100 < 88
                    ? 2
                    : roll100 < 36
                      ? 1
                      : 3;

    if (archetype === 0) {
      // Multi-story sunlit atrium with walkable spiral stair, 2F upper gallery, overpass bridge, sunken basin, curved corners & diagonal beams
      areaId = "sublimity_atrium";
      areaName = "立体吹抜け螺旋プールホール (Sublimity Atrium)";
      addWallBox(prebuiltWalls, px + 4.0, px + 10.4, pz + 4.0, pz + 4.55, h37);
      addWallBox(prebuiltWalls, px + 14.2, px + 20.6, pz + 4.0, pz + 4.55, h37);
      addWallBox(prebuiltWalls, px + 4.0, px + 10.4, pz + 20.05, pz + 20.6, h37);
      addWallBox(prebuiltWalls, px + 14.2, px + 14.8, pz + 20.05, pz + 20.6, h37);
      addWallBox(prebuiltWalls, px + 14.8, px + 17.2, pz + 20.05, pz + 20.6, h37 - 3.0, "solid", CELL_TYPES.WALL, 3.0);
      addWallBox(prebuiltWalls, px + 17.2, px + 20.6, pz + 20.05, pz + 20.6, h37);
      addWallBox(prebuiltWalls, px + 4.0, px + 4.55, pz + 4.55, pz + 10.4, h37);
      addWallBox(prebuiltWalls, px + 4.0, px + 4.55, pz + 14.2, pz + 17.4, h37, "solid", cx === 0 && cz === 0 ? CELL_TYPES.GLITCH_WALL : CELL_TYPES.WALL);
      addWallBox(prebuiltWalls, px + 4.0, px + 4.55, pz + 17.4, pz + 20.05, h37);
      addWallBox(prebuiltWalls, px + 20.05, px + 20.6, pz + 4.55, pz + 10.4, h37);
      addWallBox(prebuiltWalls, px + 20.05, px + 20.6, pz + 14.2, pz + 20.05, h37);

      // Fully submerged chamber edge-to-edge (0.28m calm emerald water)
      props.push({ kind: "L37_WATER_PLANE", x: px + 12.0, z: pz + 12.0, y: 0.28, w: 24.0, d: 24.0 });

      // Smooth rounded quarter-arc interior corner walls with exact analytical arc colliders
      props.push({ kind: "L37_CURVED_CORNER", x: px + 6.9, z: pz + 6.9, radius: 2.35, startAng: Math.PI, endAng: Math.PI * 1.5 });
      addArcCollider(px + 6.9, pz + 6.9, 2.35, 0.42, Math.PI, Math.PI * 1.5);
      props.push({ kind: "L37_CURVED_CORNER", x: px + 17.7, z: pz + 6.9, radius: 2.35, startAng: -Math.PI * 0.5, endAng: 0 });
      addArcCollider(px + 17.7, pz + 6.9, 2.35, 0.42, -Math.PI * 0.5, 0);
      props.push({ kind: "L37_CURVED_CORNER", x: px + 17.7, z: pz + 17.7, radius: 2.35, startAng: 0, endAng: Math.PI * 0.5 });
      addArcCollider(px + 17.7, pz + 17.7, 2.35, 0.42, 0, Math.PI * 0.5);
      props.push({ kind: "L37_CURVED_CORNER", x: px + 6.9, z: pz + 17.7, radius: 2.35, startAng: Math.PI * 0.5, endAng: Math.PI });
      addArcCollider(px + 6.9, pz + 17.7, 2.35, 0.42, Math.PI * 0.5, Math.PI);

      // Elevated 2F upper gallery (North & East) + overpass cross-bridge spanning OVER the flooded atrium (y = +3.0m)
      // Strictly non-overlapping slab bounds, clear of all 4 curved corner arcs, with segmented handrails leaving every junction open!
      const galY = 3.0;
      const northRails = [
        { x0: px + 4.55, z0: pz + 6.98, x1: px + 20.05, z1: pz + 6.98 },
        { x0: px + 6.89, z0: pz + 8.92, x1: px + 17.63, z1: pz + 8.92 },
      ];
      props.push({ kind: "L37_BRIDGE_SLAB", x: px + 12.30, z: pz + 7.95, w: 15.50, d: 2.10, y: galY, railSegments: northRails });
      subZones.push({ kind: "floor_slab", minX: px + 4.55, maxX: px + 20.05, minZ: pz + 6.90, maxZ: pz + 9.00, floorY: galY });
      addRailSegmentColliders(northRails, galY);

      const eastRails = [
        { x0: px + 17.63, z0: pz + 8.92, x1: px + 17.63, z1: pz + 14.88 },
        { x0: px + 17.63, z0: pz + 16.92, x1: px + 17.63, z1: pz + 17.62 },
        { x0: px + 17.63, z0: pz + 17.62, x1: px + 20.05, z1: pz + 17.62 },
      ];
      props.push({ kind: "L37_BRIDGE_SLAB", x: px + 18.80, z: pz + 13.35, w: 2.50, d: 8.70, y: galY, railSegments: eastRails });
      subZones.push({ kind: "floor_slab", minX: px + 17.55, maxX: px + 20.05, minZ: pz + 9.00, maxZ: pz + 17.70, floorY: galY });
      addRailSegmentColliders(eastRails, galY);

      // True 3D overpass bridge crossing west-to-east at y = +3.0m (0.00m flush seam with East gallery at x = px + 17.55)
      const overpassRails = [
        { x0: px + 4.55, z0: pz + 14.88, x1: px + 17.63, z1: pz + 14.88 },
        { x0: px + 4.55, z0: pz + 16.92, x1: px + 17.63, z1: pz + 16.92 },
      ];
      props.push({ kind: "L37_BRIDGE_SLAB", x: px + 11.05, z: pz + 15.90, w: 13.00, d: 2.20, y: galY, railSegments: overpassRails });
      subZones.push({ kind: "bridge_deck", minX: px + 4.55, maxX: px + 17.55, minZ: pz + 14.80, maxZ: pz + 17.00, floorY: galY });
      addRailSegmentColliders(overpassRails, galY);

      // Walkable straight sloped ramp along West side rising 0.0 -> +3.0m flush onto North gallery (z=9.00)
      props.push({ kind: "L37_SLOPE_RAMP", x: px + 5.90, z: pz + 11.90, w: 2.10, d: 5.80, startY: 0.0, endY: galY, axis: "z", dir: -1, hasRail: true });
      subZones.push({
        kind: "stair_ramp",
        axis: "z",
        minX: px + 4.85,
        maxX: px + 6.95,
        minZ: pz + 9.00,
        maxZ: pz + 14.80,
        startZ: pz + 14.80,
        endZ: pz + 9.00,
        startY: 0.0,
        endY: galY,
      });

      // Central pure-white handrail-free spiral staircase (walkable radial ramp: 0.0 -> +3.0m, rising to circular opening)
      props.push({ kind: "L37_SPIRAL_STAIR", x: px + 12.3, z: pz + 11.2 });
      addRoundPillarCollider(px + 12.3, pz + 11.2, 0.46, h37, "L37_SPIRAL_STAIR");
      subZones.push({
        kind: "spiral_ramp",
        cx: px + 12.3,
        cz: pz + 11.2,
        rMin: 0.50,
        rMax: 1.56,
        startAng: 0.0,
        endAng: Math.PI * 2.0,
        startY: 0.0,
        endY: galY,
      });

      // Recessed sunken basin (-0.55m floor) with deeper emerald tint & pool ladder (clear of North/East/Overpass slabs!)
      props.push({ kind: "L37_SUNKEN_BASIN", x: px + 15.2, z: pz + 11.0, w: 3.2, d: 3.0, depth: 0.55 });
      subZones.push({ kind: "sunken_basin", minX: px + 13.6, maxX: px + 16.8, minZ: pz + 9.5, maxZ: pz + 12.5, floorY: -0.55 });
      props.push({ kind: "L37_POOL_LADDER", x: px + 15.2, z: pz + 9.55, rotY: 0 });

      for (const [colX, colZ] of [[8.4, 11.8], [15.4, 13.4]]) {
        props.push({ kind: "L37_ROUND_PILLAR", x: px + colX, z: pz + colZ });
        addRoundPillarCollider(px + colX, pz + colZ, 0.60, h37);
      }
      for (const [ax, az, rot] of [
        [px + 12.3, pz + 4.28, 0],
        [px + 12.3, pz + 20.32, 0],
        [px + 4.28, pz + 12.3, Math.PI / 2],
        [px + 20.32, pz + 12.3, Math.PI / 2],
      ]) {
        props.push({ kind: "L37_ARCH_TUNNEL", x: ax, z: az, w: 3.8, d: 0.62, rotY: rot });
        addArchTunnelColliders(ax, az, 3.8, 0.62, rot, h37);
      }
      // Low semicircular portal arch on South straight wall (links seamlessly to (-1,0) bullnose colonnade!)
      props.push({ kind: "L37_LOW_DARK_ARCH", x: px + 16.0, z: pz + 19.69, w: 3.2, archH: 2.1, rotY: Math.PI, isPortal: true, portalId: "l37_p_atrium_south" });
      addLowDarkArchColliders(px + 16.0, pz + 19.69, 3.2, 2.1, Math.PI, true);
      props.push({ kind: "L37_DEEP_PIT", x: px + 8.9, z: pz + 18.45, r: 1.35, depth: 4.2, steps: 24 });
      subZones.push({
        kind: "spiral_ramp",
        cx: px + 8.9,
        cz: pz + 18.45,
        rMin: 0.72,
        rMax: 1.32,
        startAng: 0.0,
        endAng: Math.PI * 2.2,
        startY: -0.04,
        endY: -3.89,
      });

      // Structural ceiling beams flush to matte plaster ceiling underside (h37=5.6) anchored into East/West walls, avoiding spiral opening
      props.push({ kind: "L37_DIAGONAL_BEAM", x: px + 12.3, z: pz + 7.55, len: 16.0, rotY: 0, y: h37 - 0.28 });
      props.push({ kind: "L37_DIAGONAL_BEAM", x: px + 12.3, z: pz + 17.05, len: 16.0, rotY: 0, y: h37 - 0.28 });
      props.push({ kind: "L37_DIAGONAL_BEAM", x: px + 7.1, z: pz + 12.3, len: 16.0, rotY: Math.PI / 2, y: h37 - 0.28 });
      props.push({ kind: "L37_DIAGONAL_BEAM", x: px + 17.05, z: pz + 12.3, len: 16.0, rotY: Math.PI / 2, y: h37 - 0.28 });

      props.push({ kind: "L37_SUN_PATCH", x: px + 10.2, z: pz + 9.8 });
      props.push({ kind: "L37_SUN_PATCH", x: px + 14.8, z: pz + 13.8 });
      props.push({ kind: "L37_SUN_BEAM", x: px + 10.2, z: pz + 9.8, y: h37 * 0.5 });
      props.push({ kind: "L37_SUN_BEAM", x: px + 14.8, z: pz + 13.8, y: h37 * 0.5 });
      // Asymmetric sunlit oasis skylights positioned clearly outside circular skywell drum (12.3, 11.2, r=1.66)
      for (const [skX, skZ] of [[8.4, 9.2], [15.8, 13.8], [16.0, 9.2]]) {
        lights.push({ x: px + skX, y: h37 - 0.04, z: pz + skZ, rotY: 0, flickerPhase: 0 });
      }
    } else if (archetype === 1) {
      // Sweeping curved corridor with vertical slit windows (cool twilight or warm day) & porthole wall (PNG 2 / 12 / 14 / 19)
      areaId = "curved_window_gallery";
      areaName = "曲線スリット窓ギャラリー水路 (Curved Window Gallery)";
      const isTwilight = chunkHash % 2 === 1;
      props.push({ kind: "L37_WATER_PLANE", x: px + 12.0, z: pz + 12.0, y: 0.28, w: 24.0, d: 24.0 });

      // Outer perimeter walls strictly respecting N/S/E/W 9.6..14.4 border ports
      for (const [x0, x1] of [[0.0, 9.6], [14.4, 24.0]]) {
        addWallBox(prebuiltWalls, px + x0, px + x1, pz + 0.0, pz + 0.50, h37);
        addWallBox(prebuiltWalls, px + x0, px + x1, pz + 23.50, pz + 24.0, h37);
      }
      for (const [z0, z1] of [[0.50, 9.6], [14.4, 23.50]]) {
        addWallBox(prebuiltWalls, px + 0.0, px + 0.50, pz + z0, pz + z1, h37);
        addWallBox(prebuiltWalls, px + 23.50, px + 24.0, pz + z0, pz + z1, h37);
      }

      // Sweeping curved S-channel walls rotated & varied per chunk hash so no two galleries repeat
      const rotOff = ((chunkHash >>> 2) % 4) * (Math.PI * 0.5);
      const slitCnt = 3 + (chunkHash % 4);
      const outerR = 8.3 + ((chunkHash >>> 4) % 3) * 0.25;
      props.push({
        kind: "L37_CURVED_SLIT_WALL",
        x: px + 12.0,
        z: pz + 12.0,
        radius: outerR,
        thickness: 0.58,
        startAng: rotOff + 0.22,
        endAng: rotOff + Math.PI * 0.48,
        slitCount: slitCnt,
        twilight: isTwilight,
      });
      addArcCollider(px + 12.0, pz + 12.0, outerR, 0.58, rotOff + 0.22, rotOff + Math.PI * 0.48);

      props.push({
        kind: "L37_CURVED_SLIT_WALL",
        x: px + 12.0,
        z: pz + 12.0,
        radius: outerR,
        thickness: 0.58,
        startAng: rotOff + Math.PI + 0.22,
        endAng: rotOff + Math.PI * 1.48,
        slitCount: slitCnt,
        twilight: isTwilight,
      });
      addArcCollider(px + 12.0, pz + 12.0, outerR, 0.58, rotOff + Math.PI + 0.22, rotOff + Math.PI * 1.48);

      // Opposite sweeping curved solid walls shaping the organic S-curve bend
      props.push({
        kind: "L37_CURVED_WALL",
        x: px + 12.0,
        z: pz + 12.0,
        radius: 4.9,
        thickness: 0.52,
        startAng: rotOff + Math.PI * 0.58,
        endAng: rotOff + Math.PI * 0.94,
      });
      addArcCollider(px + 12.0, pz + 12.0, 4.9, 0.52, rotOff + Math.PI * 0.58, rotOff + Math.PI * 0.94);

      props.push({
        kind: "L37_CURVED_WALL",
        x: px + 12.0,
        z: pz + 12.0,
        radius: 4.9,
        thickness: 0.52,
        startAng: rotOff - Math.PI * 0.42,
        endAng: rotOff - Math.PI * 0.06,
      });
      addArcCollider(px + 12.0, pz + 12.0, 4.9, 0.52, rotOff - Math.PI * 0.42, rotOff - Math.PI * 0.06);

      // Inner circular porthole gallery wall (PNG 14) with exact rotated OBB collision
      props.push({ kind: "L37_PORTHOLE_WALL", x: px + 7.2, z: pz + 7.2, w: 4.2, rotY: Math.PI * 0.25 });
      propColliders.push({ kind: "L37_PORTHOLE_WALL", shape: "obb", cx: px + 7.2, cz: pz + 7.2, hw: 2.1, hd: 0.22, rotY: Math.PI * 0.25, minY: 0, height: Math.min(h37, 4.8) });
      props.push({ kind: "L37_ROUND_PILLAR", x: px + 12.0, z: pz + 12.0 });
      addRoundPillarCollider(px + 12.0, pz + 12.0, 0.60, h37);

      // Glowing light drawn around the curve (guiding player silently)
      lights.push({
        x: px + 12.0,
        y: h37 - 0.06,
        z: pz + 12.0,
        rotY: 0,
        flickerPhase: 0,
        lightTint: isTwilight ? 0x7da4e8 : 0xfff5d8,
      });
      props.push({ kind: "L37_SUN_PATCH", x: px + 16.5, z: pz + 16.5 });
      props.push({ kind: "L37_SUN_BEAM", x: px + 7.4, z: pz + 16.5, y: h37 * 0.48 });
    } else if (archetype === 2) {
      // Multi-elevation sunken rectangular pools (+0.55m dry walkways, -0.55m recessed basins) + overpass bridge (PNG 11 / 13 / 15 / 16)
      areaId = "sunken_bridges_hall";
      areaName = "高低差水槽＆立体交差ブリッジホール (Sunken Bridges Hall)";
      props.push({ kind: "L37_WATER_PLANE", x: px + 12.0, z: pz + 12.0, y: 0.28, w: 24.0, d: 24.0 });

      for (const [x0, x1] of [[0.0, 9.6], [14.4, 24.0]]) {
        addWallBox(prebuiltWalls, px + x0, px + x1, pz + 0.0, pz + 0.50, h37);
        addWallBox(prebuiltWalls, px + x0, px + x1, pz + 23.50, pz + 24.0, h37);
      }
      for (const [z0, z1] of [[0.50, 9.6], [14.4, 23.50]]) {
        addWallBox(prebuiltWalls, px + 0.0, px + 0.50, pz + z0, pz + z1, h37);
        addWallBox(prebuiltWalls, px + 23.50, px + 24.0, pz + z0, pz + z1, h37);
      }

      // Four recessed sunken basins lower than the +0.55m dry cross-walkway rims
      for (const [bx, bz] of [[5.6, 5.6], [18.4, 5.6], [5.6, 18.4], [18.4, 18.4]]) {
        props.push({ kind: "L37_SUNKEN_BASIN", x: px + bx, z: pz + bz, w: 6.4, d: 6.4, depth: 0.55 });
        subZones.push({ kind: "sunken_basin", minX: px + bx - 3.2, maxX: px + bx + 3.2, minZ: pz + bz - 3.2, maxZ: pz + bz + 3.2, floorY: -0.55 });
        props.push({ kind: "L37_POOL_LADDER", x: px + bx + (bx < 12 ? 3.1 : -3.1), z: pz + bz, rotY: bx < 12 ? -Math.PI / 2 : Math.PI / 2 });
      }
      // Elevated dry tile rim walkways (+0.52m, above 0.28m water surface!) along the mid cross & perimeter bands
      props.push({ kind: "L37_TILE_LEDGE", x: px + 12.0, z: pz + 9.2, w: 19.6, d: 0.72, h: 0.52 });
      subZones.push({ kind: "floor_slab", minX: px + 2.2, maxX: px + 21.8, minZ: pz + 8.84, maxZ: pz + 9.56, floorY: 0.52 });
      props.push({ kind: "L37_TILE_LEDGE", x: px + 12.0, z: pz + 14.8, w: 19.6, d: 0.72, h: 0.52 });
      subZones.push({ kind: "floor_slab", minX: px + 2.2, maxX: px + 21.8, minZ: pz + 14.44, maxZ: pz + 15.16, floorY: 0.52 });

      // Elevated 3D overpass cross-bridge (y = +2.3m) with north/south walkable sloped ramps & solid rail colliders!
      const brY = 2.3;
      const brRails = [
        { x0: px + 10.93, z0: pz + 7.4, x1: px + 10.93, z1: pz + 16.6 },
        { x0: px + 13.07, z0: pz + 7.4, x1: px + 13.07, z1: pz + 16.6 },
      ];
      props.push({ kind: "L37_BRIDGE_SLAB", x: px + 12.0, z: pz + 12.0, w: 2.3, d: 9.2, y: brY, railSegments: brRails });
      subZones.push({ kind: "bridge_deck", minX: px + 10.85, maxX: px + 13.15, minZ: pz + 7.4, maxZ: pz + 16.6, floorY: brY });
      addRailSegmentColliders(brRails, brY);
      props.push({ kind: "L37_SLOPE_RAMP", x: px + 12.0, z: pz + 4.9, w: 2.2, d: 5.0, startY: 0.0, endY: brY, axis: "z", dir: 1, hasRail: true });
      subZones.push({ kind: "stair_ramp", axis: "z", minX: px + 10.9, maxX: px + 13.1, minZ: pz + 2.4, maxZ: pz + 7.4, startZ: pz + 2.4, endZ: pz + 7.4, startY: 0.0, endY: brY });
      props.push({ kind: "L37_SLOPE_RAMP", x: px + 12.0, z: pz + 19.1, w: 2.2, d: 5.0, startY: 0.0, endY: brY, axis: "z", dir: -1, hasRail: true });
      subZones.push({ kind: "stair_ramp", axis: "z", minX: px + 10.9, maxX: px + 13.1, minZ: pz + 16.6, maxZ: pz + 21.6, startZ: pz + 21.6, endZ: pz + 16.6, startY: 0.0, endY: brY });

      // Structural ceiling beams flush to ceiling underside anchored cleanly into solid N/S perimeter walls (never jutting into open border ports!)
      props.push({ kind: "L37_DIAGONAL_BEAM", x: px + 6.8, z: pz + 12.0, len: 23.6, rotY: Math.PI / 2, y: h37 - 0.28 });
      props.push({ kind: "L37_DIAGONAL_BEAM", x: px + 17.2, z: pz + 12.0, len: 23.6, rotY: Math.PI / 2, y: h37 - 0.28 });
      for (const [cxP, czP] of [[9.1, 9.1], [14.9, 14.9]]) {
        props.push({ kind: "L37_ROUND_PILLAR", x: px + cxP, z: pz + czP });
        addRoundPillarCollider(px + cxP, pz + czP, 0.60, h37);
      }
      props.push({ kind: "L37_SUN_PATCH", x: px + 12.0, z: pz + 12.0 });
      props.push({ kind: "L37_SUN_BEAM", x: px + 12.0, z: pz + 12.0, y: h37 * 0.52 });
      lights.push({ x: px + 12.0, y: h37 - 0.04, z: pz + 12.0, rotY: 0, flickerPhase: 0 });
      lights.push({ x: px + 18.4, y: h37 - 0.04, z: pz + 5.6, rotY: 0, flickerPhase: 0 });
    } else if (archetype === 3) {
      // Enhanced winding serpentine pool maze with rounded corners, backlit concentric arch series & undulating slope ramp (PNG 2 / 7 / 8)
      areaId = "winding_corridors";
      areaName = "うねうね曲線水路＆連続アーチ迷宮 (Winding Pool Corridors)";
      props.push({ kind: "L37_WATER_PLANE", x: px + 12.0, z: pz + 12.0, y: 0.28, w: 24.0, d: 24.0 });

      const hWall = Array.from({ length: 6 }, () => Array(5).fill(true));
      const vWall = Array.from({ length: 5 }, () => Array(6).fill(true));
      hWall[0][2] = false;
      hWall[5][2] = false;
      vWall[2][0] = false;
      vWall[2][5] = false;

      const visited = Array.from({ length: 5 }, () => Array(5).fill(false));
      const cellOpenCount = Array.from({ length: 5 }, () => Array(5).fill(0));
      const stack = [[2, 2, -1, -1]];
      visited[2][2] = true;
      const openEdge = (c1, r1, c2, r2) => {
        if (c2 === c1 + 1) vWall[r1][c1 + 1] = false;
        else if (c2 === c1 - 1) vWall[r1][c1] = false;
        else if (r2 === r1 + 1) hWall[r1 + 1][c1] = false;
        else if (r2 === r1 - 1) hWall[r1][c1] = false;
        cellOpenCount[r1][c1] += 1;
        cellOpenCount[r2][c2] += 1;
      };
      const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      while (stack.length > 0) {
        const [cc, cr, pdx, pdy] = stack[stack.length - 1];
        const cands = [];
        for (const [dx, dy] of DIRS) {
          const nc = cc + dx;
          const nr = cr + dy;
          if (nc >= 0 && nc < 5 && nr >= 0 && nr < 5 && !visited[nr][nc]) {
            const turned = pdx !== 0 || pdy !== 0 ? dx !== pdx || dy !== pdy : true;
            cands.push({ nc, nr, dx, dy, w: turned ? 0.78 + rng() * 0.6 : 0.25 + rng() * 0.35 });
          }
        }
        if (cands.length === 0) {
          stack.pop();
          continue;
        }
        cands.sort((a, b) => b.w - a.w);
        const pick = cands[0];
        openEdge(cc, cr, pick.nc, pick.nr);
        visited[pick.nr][pick.nc] = true;
        stack.push([pick.nc, pick.nr, pick.dx, pick.dy]);
      }

      const pocketOffsets = [];
      for (let r = 0; r < 5; r += 1) {
        for (let c = 0; c < 4; c += 1) {
          if (vWall[r][c + 1]) pocketOffsets.push(["v", r, c + 1, c, r, c + 1, r]);
        }
      }
      for (let r = 0; r < 4; r += 1) {
        for (let c = 0; c < 5; c += 1) {
          if (hWall[r + 1][c]) pocketOffsets.push(["h", r + 1, c, c, r, c, r + 1]);
        }
      }
      const extraOpens = 2 + (chunkHash % 2);
      for (let ei = 0; ei < extraOpens && pocketOffsets.length > 0; ei += 1) {
        const idx = Math.floor(rng() * pocketOffsets.length);
        const [kind, a, b, c1, r1, c2, r2] = pocketOffsets.splice(idx, 1)[0];
        if (kind === "v") vWall[a][b] = false;
        else hWall[a][b] = false;
        cellOpenCount[r1][c1] += 1;
        cellOpenCount[r2][c2] += 1;
      }

      emitL37GridWalls(hWall, vWall);

      // Rhythmic arches + signature concentric backlit golden arch series (PNG 7)
      const archCandidates = [];
      for (let r = 0; r < 5; r += 1) {
        for (let c = 1; c <= 4; c += 1) {
          if (!vWall[r][c]) archCandidates.push({ x: px + c * L37_CELL, z: pz + (r + 0.5) * L37_CELL, rotY: Math.PI / 2, score: rng() });
        }
      }
      for (let r = 1; r <= 4; r += 1) {
        for (let c = 0; c < 5; c += 1) {
          if (!hWall[r][c]) archCandidates.push({ x: px + (c + 0.5) * L37_CELL, z: pz + r * L37_CELL, rotY: 0, score: rng() });
        }
      }
      archCandidates.sort((a, b) => a.score - b.score);
      let heroArchPos = null;
      if (archCandidates.length > 0) {
        const hero = archCandidates[0];
        heroArchPos = { x: hero.x, z: hero.z };
        props.push({ kind: "L37_ARCH_SERIES", x: hero.x, z: hero.z, w: 4.30, rotY: hero.rotY, count: 3, warmBacklight: false });
        const cosH = Math.cos(hero.rotY);
        const sinH = Math.sin(hero.rotY);
        for (let ai = 0; ai < 3; ai += 1) {
          const off = (ai - 1) * 1.2;
          addArchTunnelColliders(hero.x + sinH * off, hero.z + cosH * off, 4.30, 0.42, hero.rotY, h37, "L37_ARCH_SERIES");
        }
        // Flush overhead ceiling light (never floating mid-air at y=2.6m!)
        lights.push({ x: hero.x, y: h37 - 0.04, z: hero.z, rotY: 0, flickerPhase: 0, lightTint: 0xffe4b8 });
      }
      const maxArches = Math.min(4, archCandidates.length);
      for (let ai = 1; ai < maxArches; ai += 1) {
        const ac = archCandidates[ai];
        props.push({ kind: "L37_ARCH_TUNNEL", x: ac.x, z: ac.z, w: 4.30, d: 0.50, rotY: ac.rotY });
        addArchTunnelColliders(ac.x, ac.z, 4.30, 0.50, ac.rotY, h37);
      }

      // Soften interior corners with large rounded curved corner walls + exact arc colliders
      props.push({ kind: "L37_CURVED_CORNER", x: px + 2.4, z: pz + 2.4, radius: 1.9, startAng: Math.PI, endAng: Math.PI * 1.5 });
      addArcCollider(px + 2.4, pz + 2.4, 1.9, 0.42, Math.PI, Math.PI * 1.5);
      props.push({ kind: "L37_CURVED_CORNER", x: px + 21.6, z: pz + 21.6, radius: 1.9, startAng: 0, endAng: Math.PI * 0.5 });
      addArcCollider(px + 21.6, pz + 21.6, 1.9, 0.42, 0, Math.PI * 0.5);

      // Keep alcoves clearly spaced from center ramp/ledge and hero arch series (prevents IMG_2188-2190 clutter)
      const alcoveCells = [];
      for (let r = 0; r < 5; r += 1) {
        for (let c = 0; c < 5; c += 1) {
          if (isBorderPortCell(c, r) || (c === 2 && r === 2)) continue;
          const cellX = px + (c + 0.5) * L37_CELL;
          const cellZ = pz + (r + 0.5) * L37_CELL;
          if (Math.hypot(cellX - (px + 12.0), cellZ - (pz + 12.0)) < 5.0) continue;
          if (heroArchPos && Math.hypot(cellX - heroArchPos.x, cellZ - heroArchPos.z) < 4.4) continue;
          alcoveCells.push({ c, r, deg: cellOpenCount[r][c], score: rng() });
        }
      }
      alcoveCells.sort((a, b) => a.deg - b.deg || a.score - b.score);
      if (alcoveCells.length >= 1) {
        const p1 = alcoveCells[0];
        const cxP = px + (p1.c + 0.5) * L37_CELL + jit(0.3);
        const czP = pz + (p1.r + 0.5) * L37_CELL + jit(0.3);
        const psRot = ((chunkHash >>> 2) % 4) * (Math.PI / 2);
        props.push({ kind: "L37_POOL_STAIRS", x: cxP, z: czP, w: 2.0, rotY: psRot });
        addPoolStairsColliders(cxP, czP, 2.0, psRot);
      }
      if (alcoveCells.length >= 2) {
        const p2 = alcoveCells[1];
        const pxCol = px + (p2.c + 0.5) * L37_CELL + (p2.c < 2 ? -0.9 : 0.9);
        const pzCol = pz + (p2.r + 0.5) * L37_CELL + (p2.r < 2 ? -0.9 : 0.9);
        const isSq = ((chunkHash >>> 3) & 1) === 1;
        props.push({ kind: isSq ? "L37_SQUARE_PILLAR" : "L37_ROUND_PILLAR", x: pxCol, z: pzCol, w: 1.05 });
        if (isSq) {
          propColliders.push({ kind: "L37_SQUARE_PILLAR", minX: pxCol - 0.53, maxX: pxCol + 0.53, minZ: pzCol - 0.53, maxZ: pzCol + 0.53, height: h37 });
        } else {
          addRoundPillarCollider(pxCol, pzCol, 0.60, h37);
        }
      }
      if (alcoveCells.length >= 3 && chunkHash % 2 === 0) {
        const p3 = alcoveCells[2];
        const lx3 = px + (p3.c + 0.5) * L37_CELL;
        const lz3 = pz + (p3.r + 0.5) * L37_CELL;
        props.push({ kind: "L37_DEEP_PIT", x: lx3, z: lz3 });
      }

      // Gentle mid-chunk undulating slope ramp (0.0 -> 0.80 -> 0.0m) in center cell
      props.push({ kind: "L37_TILE_LEDGE", x: px + 12.0, z: pz + 12.0, w: 2.2, d: 1.2, h: 0.72 });
      subZones.push({ kind: "floor_slab", minX: px + 10.9, maxX: px + 13.1, minZ: pz + 11.4, maxZ: pz + 12.6, floorY: 0.72 });
      props.push({ kind: "L37_SLOPE_RAMP", x: px + 12.0, z: pz + 10.1, w: 2.2, d: 2.6, startY: 0.0, endY: 0.72, axis: "z", dir: 1 });
      subZones.push({ kind: "stair_ramp", axis: "z", minX: px + 10.9, maxX: px + 13.1, minZ: pz + 8.8, maxZ: pz + 11.4, startZ: pz + 8.8, endZ: pz + 11.4, startY: 0.0, endY: 0.72 });
      props.push({ kind: "L37_SLOPE_RAMP", x: px + 12.0, z: pz + 13.9, w: 2.2, d: 2.6, startY: 0.0, endY: 0.72, axis: "z", dir: -1 });
      subZones.push({ kind: "stair_ramp", axis: "z", minX: px + 10.9, maxX: px + 13.1, minZ: pz + 12.6, maxZ: pz + 15.2, startZ: pz + 15.2, endZ: pz + 12.6, startY: 0.0, endY: 0.72 });

      // Sparse ceiling lights in labyrinthine maze so dark corners & arch recesses invite flashlight use
      const isDarkMaze = (chunkHash % 3) === 0;
      const mazeLightCells = isDarkMaze ? [[2, 2]] : [[2, 2], [chunkHash % 2 === 0 ? 1 : 3, 1]];
      for (const [sc, sr] of mazeLightCells) {
        const sx = px + (sc + 0.5) * L37_CELL;
        const sz = pz + (sr + 0.5) * L37_CELL;
        lights.push({ x: sx, y: h37 - 0.04, z: sz, rotY: 0, flickerPhase: 0, lightTint: isDarkMaze ? 0xffe4bc : 0xfff3d4 });
        if (!isDarkMaze && (sc + sr + chunkHash) % 2 === 0) {
          props.push({ kind: "L37_SUN_PATCH", x: sx, z: sz });
          props.push({ kind: "L37_SUN_BEAM", x: sx, z: sz, y: h37 * 0.52 });
        }
      }
    } else if (archetype === 5) {
      // Exact Level-37-6.gif ("Descent"): quiet white-tiled chamber centered on wide circular abyss spiral shaft
      areaId = "descent_shaft_hall";
      areaName = "深淵螺旋縦穴の間 (Descent — Level-37-6)";
      props.push({ kind: "L37_WATER_PLANE", x: px + 12.0, z: pz + 12.0, y: 0.28, w: 24.0, d: 24.0 });
      for (const [x0, x1] of [[0.0, 9.6], [14.4, 24.0]]) {
        addWallBox(prebuiltWalls, px + x0, px + x1, pz + 0.0, pz + 0.50, h37);
        addWallBox(prebuiltWalls, px + x0, px + x1, pz + 23.50, pz + 24.0, h37);
      }
      for (const [z0, z1] of [[0.50, 9.6], [14.4, 23.50]]) {
        addWallBox(prebuiltWalls, px + 0.0, px + 0.50, pz + z0, pz + z1, h37);
      }
      // East wall leaves aperture at z=6.0..8.4 (y=0..3.0) for seamless portal arch (l37_p_descent_east) + solid lintel above
      for (const [z0, z1] of [[0.50, 6.0], [8.4, 9.6], [14.4, 23.50]]) {
        addWallBox(prebuiltWalls, px + 23.50, px + 24.0, pz + z0, pz + z1, h37);
      }
      addWallBox(prebuiltWalls, px + 23.50, px + 24.0, pz + 6.0, pz + 8.4, h37 - 3.0, "solid", CELL_TYPES.WALL, 3.0);
      // Tangent-aligned radius 2.50 corners (0.50 + 2.50 = 3.00) eliminate hairline wall seams!
      props.push({ kind: "L37_CURVED_CORNER", x: px + 3.0, z: pz + 3.0, radius: 2.50, startAng: Math.PI, endAng: Math.PI * 1.5 });
      addArcCollider(px + 3.0, pz + 3.0, 2.50, 0.42, Math.PI, Math.PI * 1.5);
      props.push({ kind: "L37_CURVED_CORNER", x: px + 21.0, z: pz + 3.0, radius: 2.50, startAng: -Math.PI * 0.5, endAng: 0 });
      addArcCollider(px + 21.0, pz + 3.0, 2.50, 0.42, -Math.PI * 0.5, 0);
      props.push({ kind: "L37_CURVED_CORNER", x: px + 21.0, z: pz + 21.0, radius: 2.50, startAng: 0, endAng: Math.PI * 0.5 });
      addArcCollider(px + 21.0, pz + 21.0, 2.50, 0.42, 0, Math.PI * 0.5);
      props.push({ kind: "L37_CURVED_CORNER", x: px + 3.0, z: pz + 21.0, radius: 2.50, startAng: Math.PI * 0.5, endAng: Math.PI });
      addArcCollider(px + 3.0, pz + 21.0, 2.50, 0.42, Math.PI * 0.5, Math.PI);
      // Wide r=2.55m circular shaft plunging -5.2m with 36 continuous inner-wall walkable tiled spiral steps
      props.push({ kind: "L37_DEEP_PIT", x: px + 12.0, z: pz + 12.0, r: 2.55, depth: 5.2, steps: 36 });
      subZones.push({
        kind: "spiral_ramp",
        cx: px + 12.0,
        cz: pz + 12.0,
        rMin: 1.65,
        rMax: 2.50,
        startAng: 0.0,
        endAng: Math.PI * 3.4,
        startY: -0.04,
        endY: -4.89,
      });
      // Low dark arch tunnel anchored flush on East wall facing West (-Math.PI/2), hosting seamless portal to (0,1) S-bend!
      props.push({ kind: "L37_LOW_DARK_ARCH", x: px + 23.14, z: pz + 7.2, w: 3.4, archH: 2.1, rotY: -Math.PI / 2, isPortal: true, portalId: "l37_p_descent_east" });
      addLowDarkArchColliders(px + 23.14, pz + 7.2, 3.4, 2.1, -Math.PI / 2, true);
      lights.push({ x: px + 10.6, y: h37 - 0.04, z: pz + 10.6, rotY: 0, flickerPhase: 0 });
      props.push({ kind: "L37_SUN_BEAM", x: px + 10.6, y: h37 * 0.52, z: pz + 10.6 });
    } else if (archetype === 6) {
      // Exact Level-37-7.gif ("Tunnels"): intimate curved parallel S-bend water corridor with sunlit bend
      areaId = "curved_tunnel_s_bend";
      areaName = "曲線S字水路トンネル (Tunnels — Level-37-7)";
      props.push({ kind: "L37_WATER_PLANE", x: px + 12.0, z: pz + 12.0, y: 0.28, w: 24.0, d: 24.0 });
      for (const [x0, x1] of [[0.0, 9.6], [14.4, 24.0]]) {
        addWallBox(prebuiltWalls, px + x0, px + x1, pz + 0.0, pz + 0.50, h37);
      }
      // South wall leaves aperture at x=5.2..7.6 (y=0..3.0) for seamless portal arch (l37_p_tunnels_south) + solid lintel above
      for (const [x0, x1] of [[0.0, 5.2], [7.6, 9.6], [14.4, 24.0]]) {
        addWallBox(prebuiltWalls, px + x0, px + x1, pz + 23.50, pz + 24.0, h37);
      }
      addWallBox(prebuiltWalls, px + 5.2, px + 7.6, pz + 23.50, pz + 24.0, h37 - 3.0, "solid", CELL_TYPES.WALL, 3.0);
      for (const [z0, z1] of [[0.50, 9.6], [14.4, 23.50]]) {
        addWallBox(prebuiltWalls, px + 0.0, px + 0.50, pz + z0, pz + z1, h37);
        addWallBox(prebuiltWalls, px + 23.50, px + 24.0, pz + z0, pz + z1, h37);
      }
      props.push({ kind: "L37_LOW_DARK_ARCH", x: px + 6.4, z: pz + 23.14, w: 3.2, archH: 2.1, rotY: Math.PI, isPortal: true, portalId: "l37_p_tunnels_south" });
      addLowDarkArchColliders(px + 6.4, pz + 23.14, 3.2, 2.1, Math.PI, true);
      // Parallel sweeping curved walls creating an intimate ~3.6m curved channel around the chunk
      props.push({ kind: "L37_CURVED_WALL", x: px + 5.6, z: pz + 12.0, radius: 4.0, thickness: 0.56, startAng: -Math.PI * 0.5, endAng: Math.PI * 0.5 });
      addArcCollider(px + 5.6, pz + 12.0, 4.0, 0.56, -Math.PI * 0.5, Math.PI * 0.5);
      props.push({ kind: "L37_CURVED_WALL", x: px + 5.6, z: pz + 12.0, radius: 8.2, thickness: 0.56, startAng: -Math.PI * 0.42, endAng: Math.PI * 0.42 });
      addArcCollider(px + 5.6, pz + 12.0, 8.2, 0.56, -Math.PI * 0.42, Math.PI * 0.42);
      // Opposite return arc framing the S-turn toward East/South exits
      props.push({ kind: "L37_CURVED_WALL", x: px + 18.8, z: pz + 18.8, radius: 4.2, thickness: 0.56, startAng: Math.PI, endAng: Math.PI * 1.5 });
      addArcCollider(px + 18.8, pz + 18.8, 4.2, 0.56, Math.PI, Math.PI * 1.5);
      lights.push({ x: px + 11.4, y: h37 - 0.04, z: pz + 10.0, rotY: 0, flickerPhase: 0 });
      props.push({ kind: "L37_SUN_PATCH", x: px + 11.4, z: pz + 10.0 });
      props.push({ kind: "L37_SUN_BEAM", x: px + 11.4, z: pz + 10.0, y: h37 * 0.5 });
    } else if (archetype === 7) {
      // Exact PoolroomsThemeBg.jpg / Poolrooms-4.gif ("Halls"): rounded bullnose wall piers, large columns & low waterline dark slot
      areaId = "halls_colonnade";
      areaName = "丸角壁・大円柱と水面際暗穴の間 (Halls — Poolrooms)";
      props.push({ kind: "L37_WATER_PLANE", x: px + 12.0, z: pz + 12.0, y: 0.28, w: 24.0, d: 24.0 });
      for (const [x0, x1] of [[0.0, 9.6], [14.4, 24.0]]) {
        addWallBox(prebuiltWalls, px + x0, px + x1, pz + 0.0, pz + 0.50, h37);
      }
      // South wall leaves aperture at x=16.8..19.2 (y=0..3.0) for seamless portal arch (l37_p_colonnade_south) + solid lintel above
      for (const [x0, x1] of [[0.0, 9.6], [14.4, 16.8], [19.2, 24.0]]) {
        addWallBox(prebuiltWalls, px + x0, px + x1, pz + 23.50, pz + 24.0, h37);
      }
      addWallBox(prebuiltWalls, px + 16.8, px + 19.2, pz + 23.50, pz + 24.0, h37 - 3.0, "solid", CELL_TYPES.WALL, 3.0);
      for (const [z0, z1] of [[0.50, 9.6], [14.4, 23.50]]) {
        addWallBox(prebuiltWalls, px + 0.0, px + 0.50, pz + z0, pz + z1, h37);
        addWallBox(prebuiltWalls, px + 23.50, px + 24.0, pz + z0, pz + z1, h37);
      }
      // Signature thick bullnose rounded wall piers flanking the corridor view into dark shadow
      addWallBox(prebuiltWalls, px + 4.8, px + 8.6, pz + 8.4, pz + 9.6, h37);
      props.push({ kind: "L37_ROUND_PILLAR", x: px + 8.6, z: pz + 9.0, r: 0.62 });
      addRoundPillarCollider(px + 8.6, pz + 9.0, 0.62, h37);

      addWallBox(prebuiltWalls, px + 15.6, px + 19.6, pz + 14.4, pz + 15.6, h37);
      props.push({ kind: "L37_ROUND_PILLAR", x: px + 15.6, z: pz + 15.0, r: 0.62 });
      addRoundPillarCollider(px + 15.6, pz + 15.0, 0.62, h37);

      // Foreground & midground giant smooth ceramic columns plunging directly into clear water
      for (const [cxP, czP] of [[15.8, 7.6], [7.8, 16.4], [19.4, 7.2]]) {
        props.push({ kind: "L37_ROUND_PILLAR", x: px + cxP, z: pz + czP });
        addRoundPillarCollider(px + cxP, pz + czP, 0.60, h37);
      }
      // Iconic low dark floor-level rectangular slots on far back walls (PoolroomsThemeBg.jpg exact detail!)
      props.push({ kind: "L37_FLOOR_SLOT", x: px + 6.4, z: pz + 0.62, w: 1.75, h: 0.66, rotY: 0 });
      addFloorSlotColliders(px + 6.4, pz + 0.62, 1.75, 0.66, 0);
      props.push({ kind: "L37_FLOOR_SLOT", x: px + 6.0, z: pz + 23.38, w: 1.75, h: 0.66, rotY: Math.PI });
      addFloorSlotColliders(px + 6.0, pz + 23.38, 1.75, 0.66, Math.PI);
      // Seamless portal arch linking South wall of (-1,0) back into (0,0) Atrium!
      props.push({ kind: "L37_LOW_DARK_ARCH", x: px + 18.0, z: pz + 23.14, w: 3.2, archH: 2.1, rotY: Math.PI, isPortal: true, portalId: "l37_p_colonnade_south" });
      addLowDarkArchColliders(px + 18.0, pz + 23.14, 3.2, 2.1, Math.PI, true);
      lights.push({ x: px + 10.2, y: h37 - 0.04, z: pz + 12.0, rotY: 0, flickerPhase: 0 });
      props.push({ kind: "L37_SUN_PATCH", x: px + 10.2, z: pz + 12.0 });
      props.push({ kind: "L37_SUN_BEAM", x: px + 10.2, z: pz + 12.0, y: h37 * 0.5 });
    } else if (archetype === 8) {
      // Rare canonical anomaly chamber (Level 37.6 "Red Poolrooms" / Level 399 magenta tile cross-ref)
      // Same pristine white ceramic tiles washed ONLY in subdued crimson-magenta indirect glow!
      areaId = "red_pool_anomaly";
      areaName = "深紅の異色プール室 (Sub-Level 37.6 / Magenta Anomaly)";
      props.push({ kind: "L37_WATER_PLANE", x: px + 12.0, z: pz + 12.0, y: 0.28, w: 24.0, d: 24.0 });
      for (const [x0, x1] of [[0.0, 9.6], [14.4, 24.0]]) {
        addWallBox(prebuiltWalls, px + x0, px + x1, pz + 0.0, pz + 0.50, h37);
        addWallBox(prebuiltWalls, px + x0, px + x1, pz + 23.50, pz + 24.0, h37);
      }
      for (const [z0, z1] of [[0.50, 9.6], [14.4, 23.50]]) {
        addWallBox(prebuiltWalls, px + 0.0, px + 0.50, pz + z0, pz + z1, h37);
        addWallBox(prebuiltWalls, px + 23.50, px + 24.0, pz + z0, pz + z1, h37);
      }
      props.push({ kind: "L37_CURVED_CORNER", x: px + 3.2, z: pz + 3.2, radius: 2.65, startAng: Math.PI, endAng: Math.PI * 1.5 });
      addArcCollider(px + 3.2, pz + 3.2, 2.65, 0.42, Math.PI, Math.PI * 1.5);
      props.push({ kind: "L37_CURVED_CORNER", x: px + 20.8, z: pz + 3.2, radius: 2.65, startAng: -Math.PI * 0.5, endAng: 0 });
      addArcCollider(px + 20.8, pz + 3.2, 2.65, 0.42, -Math.PI * 0.5, 0);
      props.push({ kind: "L37_CURVED_CORNER", x: px + 20.8, z: pz + 20.8, radius: 2.65, startAng: 0, endAng: Math.PI * 0.5 });
      addArcCollider(px + 20.8, pz + 20.8, 2.65, 0.42, 0, Math.PI * 0.5);
      props.push({ kind: "L37_CURVED_CORNER", x: px + 3.2, z: pz + 20.8, radius: 2.65, startAng: Math.PI * 0.5, endAng: Math.PI });
      addArcCollider(px + 3.2, pz + 20.8, 2.65, 0.42, Math.PI * 0.5, Math.PI);
      props.push({ kind: "L37_SUNKEN_BASIN", x: px + 12.0, z: pz + 12.0, w: 6.4, d: 6.4, depth: 0.68 });
      subZones.push({ kind: "sunken_basin", minX: px + 8.8, maxX: px + 15.2, minZ: pz + 8.8, maxZ: pz + 15.2, floorY: -0.68 });
      props.push({ kind: "L37_POOL_LADDER", x: px + 12.0, z: pz + 8.85, rotY: 0 });
      for (const [cxP, czP] of [[6.8, 6.8], [17.2, 6.8], [6.8, 17.2], [17.2, 17.2]]) {
        props.push({ kind: "L37_ROUND_PILLAR", x: px + cxP, z: pz + czP, r: 0.62 });
        addRoundPillarCollider(px + cxP, pz + czP, 0.62, h37);
      }
      props.push({ kind: "L37_ARCH_SERIES", x: px + 12.0, z: pz + 4.4, w: 4.30, rotY: 0, count: 2, warmBacklight: false });
      for (let ai = 0; ai < 2; ai += 1) {
        addArchTunnelColliders(px + 12.0, pz + 4.4 + (ai - 0.5) * 1.2, 4.30, 0.42, 0, h37, "L37_ARCH_SERIES");
      }
      lights.push({ x: px + 12.0, y: h37 - 0.04, z: pz + 12.0, rotY: 0, flickerPhase: 0, lightTint: 0xa63654 });
      lights.push({ x: px + 12.0, y: h37 - 0.04, z: pz + 5.6, rotY: 0, flickerPhase: 0, lightTint: 0x8f2d6e });
    } else if (archetype === 4) {
      // Octagonal stepped coffer chamber with warm-vs-dark dual portals & irregular colonnade (PNG 17 / 18 / 20)
      areaId = "octagonal_coffer_chamber";
      areaName = "八角形コファー＆対比二扉プール室 (Octagonal Coffer Chamber)";
      props.push({ kind: "L37_WATER_PLANE", x: px + 12.0, z: pz + 12.0, y: 0.28, w: 24.0, d: 24.0 });

      for (const [x0, x1] of [[0.0, 9.6], [14.4, 24.0]]) {
        addWallBox(prebuiltWalls, px + x0, px + x1, pz + 0.0, pz + 0.50, h37);
        addWallBox(prebuiltWalls, px + x0, px + x1, pz + 23.50, pz + 24.0, h37);
      }
      for (const [z0, z1] of [[0.50, 9.6], [14.4, 23.50]]) {
        addWallBox(prebuiltWalls, px + 0.0, px + 0.50, pz + z0, pz + z1, h37);
        addWallBox(prebuiltWalls, px + 23.50, px + 24.0, pz + z0, pz + z1, h37);
      }

      // Stepped octagonal sunken basin (-0.66m deep center) + concentric stepped coffer ceiling overhead
      props.push({ kind: "L37_OCTAGONAL_COFFER", x: px + 12.0, z: pz + 12.0, radius: 5.8, y: h37 });
      props.push({ kind: "L37_SUNKEN_BASIN", x: px + 12.0, z: pz + 12.0, w: 7.4, d: 7.4, depth: 0.66, octagonal: true });
      subZones.push({ kind: "sunken_basin", minX: px + 8.3, maxX: px + 15.7, minZ: pz + 8.3, maxZ: pz + 15.7, floorY: -0.66 });

      // Rounded corner arcs softening outer walls + exact analytical arc colliders
      props.push({ kind: "L37_CURVED_CORNER", x: px + 3.2, z: pz + 3.2, radius: 2.65, startAng: Math.PI, endAng: Math.PI * 1.5 });
      addArcCollider(px + 3.2, pz + 3.2, 2.65, 0.42, Math.PI, Math.PI * 1.5);
      props.push({ kind: "L37_CURVED_CORNER", x: px + 20.8, z: pz + 3.2, radius: 2.65, startAng: -Math.PI * 0.5, endAng: 0 });
      addArcCollider(px + 20.8, pz + 3.2, 2.65, 0.42, -Math.PI * 0.5, 0);
      props.push({ kind: "L37_CURVED_CORNER", x: px + 20.8, z: pz + 20.8, radius: 2.65, startAng: 0, endAng: Math.PI * 0.5 });
      addArcCollider(px + 20.8, pz + 20.8, 2.65, 0.42, 0, Math.PI * 0.5);
      props.push({ kind: "L37_CURVED_CORNER", x: px + 3.2, z: pz + 20.8, radius: 2.65, startAng: Math.PI * 0.5, endAng: Math.PI });
      addArcCollider(px + 3.2, pz + 20.8, 2.65, 0.42, Math.PI * 0.5, Math.PI);

      // Surrounding glazed white columns echoing PNG 18 / 20 with exact circular colliders
      for (const [cxP, czP] of [[5.6, 5.6], [18.4, 5.6], [5.6, 18.4], [18.4, 18.4], [6.4, 12.0], [17.6, 12.0]]) {
        props.push({ kind: "L37_ROUND_PILLAR", x: px + cxP, z: pz + czP });
        addRoundPillarCollider(px + cxP, pz + czP, 0.60, h37);
      }
      // Dual warm-vs-dark portal focal alcoves anchored flush on solid North outer wall (zero floating plates!)
      props.push({ kind: "L37_CONTRAST_PORTAL", x: px + 6.4, z: pz + 0.60, warm: true, rotY: 0 });
      props.push({ kind: "L37_CONTRAST_PORTAL", x: px + 17.6, z: pz + 0.60, warm: false, rotY: 0 });
      for (const ptx of [px + 6.4, px + 17.6]) {
        for (const sgn of [-1.18, 1.18]) {
          addOBBCollider(ptx + sgn, pz + 0.60, 0.21, 0.28, 0, 2.9, "L37_CONTRAST_PORTAL");
        }
        addOBBCollider(ptx, pz + 0.46, 0.97, 0.05, 0, 2.54, "L37_CONTRAST_PORTAL");
      }
      lights.push({ x: px + 6.4, y: h37 - 0.04, z: pz + 2.6, rotY: 0, flickerPhase: 0, lightTint: 0xffd2a0 });
      lights.push({ x: px + 12.0, y: h37 - 0.04, z: pz + 12.0, rotY: 0, flickerPhase: 0 });
    }

    if (cx === 0 && cz === 0) {
      interactables.push({
        id: "l37_corridor_l4",
        type: "EXIT_DOOR",
        triggerType: "EXIT_DOOR",
        label: "無水タイル連絡廊下 [Level 4 オフィスへ] (Eキー)",
        x: px + 17.4,
        z: pz + 3.88,
        lx: 5,
        lz: 1,
        context: { targetLevelId: "level_4", portalStyle: "corridor_arch", rotY: 0 },
      });
      interactables.push({
        id: "l37_dive_178_eta",
        type: "EXIT_DOOR",
        triggerType: "EXIT_DOOR",
        label: "深淵ピット・水中潜水 [Level 178 η 温泉へ] (Eキー)",
        x: px + 8.9,
        z: pz + 16.4,
        lx: 3,
        lz: 5,
        context: { targetLevelId: "level_178_eta", portalStyle: "pool_dive", rotY: 0 },
      });
      interactables.push({
        id: "l37_magenta_3999",
        type: "EXIT_DOOR",
        triggerType: "EXIT_DOOR",
        label: "マゼンタタイル・アーチ [Level 3999 へ] (Eキー)",
        x: px + 20.72,
        z: pz + 17.2,
        lx: 6,
        lz: 5,
        context: { targetLevelId: "level_3999", portalStyle: "corridor_arch", rotY: Math.PI / 2 },
      });
      interactables.push({
        id: "l37_door_hub",
        type: "EXIT_DOOR",
        triggerType: "EXIT_DOOR",
        label: "彫刻付き白タイル扉 [The Hub へ] (Eキー)",
        x: px + 7.4,
        z: pz + 20.72,
        lx: 2,
        lz: 6,
        context: { targetLevelId: "the_hub", portalStyle: "tile_door", rotY: 0 },
      });
      interactables.push({
        id: "l37_glitch_wall",
        type: "GLITCH_WALL",
        triggerType: "NOCLIP_WALL",
        label: "白タイル境界壁 (Nキーでノークリップ)",
        x: px + 4.28,
        z: pz + 15.8,
        lx: 1,
        lz: 5,
        context: {},
      });
    }
  } else if (levelId === "level_178_eta") {
    // Level 178 η / Wikidot Level 178 ("Kyoto Dreams"):
    // 80% Endless repeating tatami rooms & shoji/fusuma/plaster labyrinth, 10% Grand Hall & Kitchen, 10% (+spawn) Courtyard Onsen
    // Universal 3.0m dark wooden corridors on North (0..24 x 0..3) and West (0..3 x 3..24) connect cleanly across ALL chunks.
    applyCrossChunkSeams(grid, seedNum, levelId, cx, cz);
    const ix = cx * CHUNK_WORLD_SIZE;
    const iz = cz * CHUNK_WORLD_SIZE;
    const h178 = levelData.environment.ceilingHeight;
    prebuiltWalls = [];
    const roll10 = chunkHash % 10;
    const jit = (span) => (rng() - 0.5) * span;

    // Universal 3.0m N + W polished dark wood perimeter corridors across EVERY chunk
    props.push({ kind: "L178E_WOOD_FLOOR", x: ix + 12.0, z: iz + 1.5, w: 24.0, d: 3.0 });
    props.push({ kind: "L178E_WOOD_FLOOR", x: ix + 1.5, z: iz + 13.5, w: 3.0, d: 21.0 });

    let cyBox = null;
    let domaBox = null;
    const stepZones = [];

    if ((cx === 0 && cz === 0) || roll10 === 0) {
      areaId = "courtyard_onsen";
      areaName = "連なり座敷＆早朝中庭温泉 (Main Studio & Morning Courtyard)";
      const isSpawn = cx === 0 && cz === 0;
      const maxOuter = isSpawn ? 21.0 : 24.0;
      const outerWallMax = maxOuter - 0.18;

      cyBox = { kind: "courtyard", minX: ix + 7.5, maxX: ix + 16.5, minZ: iz + 7.5, maxZ: iz + 16.5, floorY: -0.46 };
      domaBox = { kind: "doma", minX: ix + 3.2, maxX: ix + 6.0, minZ: iz + 17.6, maxZ: iz + 20.6, floorY: -0.46 };
      stepZones.push(
        { kind: "step", minX: ix + 11.1, maxX: ix + 12.9, minZ: iz + 7.45, maxZ: iz + 8.45, floorY: -0.23 },
        { kind: "step", minX: ix + 11.1, maxX: ix + 12.9, minZ: iz + 15.55, maxZ: iz + 16.55, floorY: -0.23 },
        { kind: "step", minX: ix + 5.55, maxX: ix + 6.15, minZ: iz + 18.2, maxZ: iz + 20.0, floorY: -0.23 }
      );

      // Outer shoji, yukimi-shoji & solid juraku plaster walls (EW owns full spans, NS fits strictly inside [3.18..outerWallMax])
      addWallBox(prebuiltWalls, ix + 3.0, ix + 8.4, iz + 3.0, iz + 3.18, h178, "machiya_plaster_wall");
      addWallBox(prebuiltWalls, ix + 8.4, ix + 10.8, iz + 3.0, iz + 3.18, h178, "shoji_wall", isSpawn ? CELL_TYPES.GLITCH_WALL : CELL_TYPES.WALL);
      addWallBox(prebuiltWalls, ix + 13.2, ix + maxOuter, iz + 3.0, iz + 3.18, h178, "shoji_wall");
      addWallBox(prebuiltWalls, ix + 3.0, ix + 10.8, iz + outerWallMax, iz + maxOuter, h178, "yukimi_shoji_wall");
      addWallBox(prebuiltWalls, ix + 13.2, ix + maxOuter, iz + outerWallMax, iz + maxOuter, h178, "machiya_plaster_wall");
      addWallBox(prebuiltWalls, ix + 3.0, ix + 3.18, iz + 3.18, iz + 10.8, h178, "shoji_wall");
      addWallBox(prebuiltWalls, ix + 3.0, ix + 3.18, iz + 13.2, iz + outerWallMax, h178, "machiya_plaster_wall");
      addWallBox(prebuiltWalls, ix + outerWallMax, ix + maxOuter, iz + 3.18, iz + 10.8, h178, "shoji_wall");
      addWallBox(prebuiltWalls, ix + outerWallMax, ix + maxOuter, iz + 13.2, iz + outerWallMax, h178, "yukimi_shoji_wall");

      // Linked inner tatami room dividers framing north/south/west rooms cleanly
      addWallBox(prebuiltWalls, ix + 8.0, ix + 8.18, iz + 3.18, iz + 5.8, h178, "fusuma_wall");
      addWallBox(prebuiltWalls, ix + 15.8, ix + 15.98, iz + 3.18, iz + 5.8, h178, "machiya_plaster_wall");
      addWallBox(prebuiltWalls, ix + 3.18, ix + 5.8, iz + 16.4, iz + 16.58, h178, "fusuma_wall");
      addWallBox(prebuiltWalls, ix + 16.0, ix + 16.18, iz + 16.66, iz + outerWallMax, h178, "fusuma_wall");

      props.push({ kind: "L178E_RANMA", x: ix + 12.0, z: iz + 7.45, w: 9.0, rotY: 0 });
      props.push({ kind: "L178E_RANMA", x: ix + 12.0, z: iz + 16.55, w: 9.0, rotY: 0 });
      props.push({ kind: "L178E_RANMA", x: ix + 7.45, z: iz + 12.0, w: 8.8, rotY: Math.PI / 2 });
      props.push({ kind: "L178E_RANMA", x: ix + 16.55, z: iz + 12.0, w: 8.8, rotY: Math.PI / 2 });
      props.push({ kind: "L178E_RANMA", x: ix + 12.0, z: iz + 3.09, w: 2.34, rotY: 0 });

      props.push({ kind: "L178E_TANSU", x: ix + 4.6, z: iz + 2.55, rotY: Math.PI });
      propColliders.push({ kind: "L178E_TANSU", minX: ix + 3.8, maxX: ix + 5.4, minZ: iz + 2.25, maxZ: iz + 2.95, height: 1.75 });
      props.push({ kind: "L178E_TOKONOMA", x: ix + 18.8, z: iz + 3.65, rotY: 0 });

      props.push({ kind: "L178E_COURTYARD_GROUND", x: ix + 12.0, z: iz + 12.0, w: 9.2, d: 9.2, baseY: -0.46 });
      props.push({ kind: "L178E_EAVES", x: ix + 12.0, z: iz + 12.0, y: h178 - 0.14 });
      props.push({ kind: "L178E_ENGAWA", x: ix + 12.0, z: iz + 6.8, w: 11.8, d: 1.4, edgeSide: "south" });
      props.push({ kind: "L178E_ENGAWA", x: ix + 12.0, z: iz + 17.2, w: 11.8, d: 1.4, edgeSide: "north" });
      props.push({ kind: "L178E_ENGAWA", x: ix + 6.8, z: iz + 12.0, w: 1.4, d: 9.0, edgeSide: "east" });
      props.push({ kind: "L178E_ENGAWA", x: ix + 17.2, z: iz + 12.0, w: 1.4, d: 9.0, edgeSide: "west" });
      props.push({ kind: "L178E_KUTSUNUGI", x: ix + 12.0, z: iz + 7.9, rotY: 0, baseY: -0.46 });
      props.push({ kind: "L178E_KUTSUNUGI", x: ix + 12.0, z: iz + 16.1, rotY: 0, baseY: -0.46 });
      props.push({ kind: "L178E_AGARIKAMACHI", x: ix + 6.0, z: iz + 19.1, w: 3.0, rotY: Math.PI / 2, baseY: -0.46 });
      props.push({ kind: "L178E_KUSARIDOI", x: ix + 7.95, z: iz + 16.05, baseY: -0.46 });
      props.push({ kind: "L178E_BAMBOO_FENCE", x: ix + 15.85, z: iz + 12.2, w: 3.4, rotY: Math.PI / 2, baseY: -0.46 });
      props.push({ kind: "L178E_YAKISUGI_FENCE", x: ix + 9.0, z: iz + 7.85, w: 2.2, rotY: 0, baseY: -0.46 });
      props.push({ kind: "L178E_ONSEN", x: ix + 13.0, z: iz + 12.2, baseY: -0.46 });
      propColliders.push({ kind: "L178E_ONSEN_RIM", minX: ix + 11.1, maxX: ix + 14.9, minZ: iz + 10.3, maxZ: iz + 14.1, height: 0.02 });
      props.push({ kind: "L178E_STREAM", x: ix + 9.2, z: iz + 12.0, baseY: -0.46 });
      props.push({ kind: "L178E_WATERFALL", x: ix + 11.2, z: iz + 10.4, rotY: 0, baseY: -0.46 });
      props.push({ kind: "L178E_TORO_LANTERN", x: ix + 9.2, z: iz + 8.8, baseY: -0.46 });
      props.push({ kind: "L178E_TORO_LANTERN", x: ix + 15.0, z: iz + 15.2, baseY: -0.46 });
      props.push({ kind: "L178E_GARDEN_TREE", x: ix + 15.0, z: iz + 8.8, variant: "maple", baseY: -0.46 });
      props.push({ kind: "L178E_GARDEN_TREE", x: ix + 9.2, z: iz + 15.2, variant: "pine", baseY: -0.46 });
      for (const [sxOff, szOff, sc] of [
        [8.4, 8.2, 1.05],
        [15.6, 10.8, 1.15],
        [8.3, 13.6, 0.95],
        [15.7, 13.2, 1.0],
        [10.1, 15.6, 1.0],
        [14.2, 8.3, 0.9],
      ]) {
        props.push({ kind: "L178E_SHRUB", x: ix + sxOff, z: iz + szOff, scale: sc, baseY: -0.46 });
      }
      props.push({ kind: "L178E_ANDON", x: ix + 6.6, z: iz + 6.6 });
      props.push({ kind: "L178E_ANDON", x: ix + 17.4, z: iz + 17.4 });
      props.push({ kind: "L178E_TEA_SET", x: ix + 5.4, z: iz + 4.8 });
      propColliders.push({ kind: "L178E_TEA_SET", minX: ix + 4.8, maxX: ix + 6.0, minZ: iz + 4.3, maxZ: iz + 5.3, height: 0.4 });
      props.push({ kind: "L178E_KAMADO", x: ix + 4.6, z: iz + 19.1, baseY: -0.46 });
      propColliders.push({ kind: "L178E_KAMADO", minX: ix + 3.9, maxX: ix + 5.3, minZ: iz + 18.5, maxZ: iz + 19.7, height: 0.29 });

      for (const [lxPos, lzPos, lStyle] of [
        [1.8, 1.8, "hex"],
        [12.0, 1.8, "hex"],
        [22.2, 1.8, "hex"],
        [1.8, 12.0, "hex"],
        [22.2, 12.0, "hex"],
        [5.4, 5.4, "round"],
        [18.6, 5.4, "round"],
        [5.4, 18.6, "round"],
        [18.6, 18.6, "round"],
        [1.8, 22.2, "hex"],
        [22.2, 22.2, "hex"],
      ]) {
        const wx = ix + lxPos;
        const wz = iz + lzPos;
        if (wx >= cyBox.minX && wx <= cyBox.maxX && wz >= cyBox.minZ && wz <= cyBox.maxZ) continue;
        lights.push({ x: wx, y: h178 - 0.05, z: wz, rotY: 0, flickerPhase: 0, lanternStyle: lStyle });
      }
    } else if (roll10 === 1) {
      areaId = "grand_hall_kitchen";
      areaName = "大広間＆台所・食事処 (Grand Ōhiroma Hall & Kitchen)";
      // Expansive indoor 21x21m Japanese banquet hall & Sector of Amaterasu kitchen off the endless wood corridors
      domaBox = { kind: "doma", minX: ix + 3.4, maxX: ix + 6.4, minZ: iz + 17.4, maxZ: iz + 23.4, floorY: -0.46 };
      stepZones.push({ kind: "step", minX: ix + 5.95, maxX: ix + 6.55, minZ: iz + 19.4, maxZ: iz + 21.4, floorY: -0.23 });

      const emitWideSpan = (isEW, fixedCoord, a, b, doorCenter, doorW, styleL, styleR) => {
        const d0 = doorCenter - doorW * 0.5;
        const d1 = doorCenter + doorW * 0.5;
        if (isEW) {
          addWallBox(prebuiltWalls, ix + a, ix + d0, iz + fixedCoord, iz + fixedCoord + 0.18, h178, styleL);
          addWallBox(prebuiltWalls, ix + d1, ix + b, iz + fixedCoord, iz + fixedCoord + 0.18, h178, styleR);
          props.push({ kind: "L178E_RANMA", x: ix + doorCenter, z: iz + fixedCoord + 0.09, w: doorW - 0.06, rotY: 0 });
        } else {
          addWallBox(prebuiltWalls, ix + fixedCoord, ix + fixedCoord + 0.18, iz + a, iz + d0, h178, styleL);
          addWallBox(prebuiltWalls, ix + fixedCoord, ix + fixedCoord + 0.18, iz + d1, iz + b, h178, styleR);
          props.push({ kind: "L178E_RANMA", x: ix + fixedCoord + 0.09, z: iz + doorCenter, w: doorW - 0.06, rotY: Math.PI / 2 });
        }
      };
      emitWideSpan(true, 3.0, 3.0, 24.0, 13.5, 3.6, "yukimi_shoji_wall", "shoji_wall");
      emitWideSpan(true, 23.82, 3.0, 24.0, 13.5, 3.6, "machiya_plaster_wall", "yukimi_shoji_wall");
      emitWideSpan(false, 3.0, 3.18, 23.82, 12.6, 3.6, "shoji_wall", "machiya_plaster_wall");
      emitWideSpan(false, 23.82, 3.18, 23.82, 12.6, 3.6, "yukimi_shoji_wall", "shoji_wall");

      // NW corner Sector of Amaterasu kitchen & screen divider
      props.push({ kind: "L178E_WOOD_FLOOR", x: ix + 6.8, z: iz + 5.7, w: 7.2, d: 5.0 });
      addWallBox(prebuiltWalls, ix + 3.18, ix + 10.4, iz + 8.2, iz + 8.38, h178, "machiya_plaster_wall");
      addWallBox(prebuiltWalls, ix + 10.4, ix + 10.58, iz + 3.18, iz + 5.2, h178, "fusuma_wall");
      props.push({ kind: "L178E_KITCHEN", x: ix + 6.6, z: iz + 4.3, rotY: 0 });
      propColliders.push({ kind: "L178E_KITCHEN", minX: ix + 4.6, maxX: ix + 8.6, minZ: iz + 3.65, maxZ: iz + 4.95, height: 1.8 });
      props.push({ kind: "L178E_TANSU", x: ix + 5.2, z: iz + 7.55, rotY: Math.PI });
      propColliders.push({ kind: "L178E_TANSU", minX: ix + 4.4, maxX: ix + 6.0, minZ: iz + 7.2, maxZ: iz + 7.9, height: 1.75 });

      // Ceremonial tokonoma + rows of uncanny empty low tea tables + sunken doma kamado
      props.push({ kind: "L178E_TOKONOMA", x: ix + 18.6, z: iz + 3.62, rotY: 0 });
      props.push({ kind: "L178E_KAMADO", x: ix + 4.9, z: iz + 20.4, baseY: -0.46 });
      propColliders.push({ kind: "L178E_KAMADO", minX: ix + 4.2, maxX: ix + 5.6, minZ: iz + 19.8, maxZ: iz + 21.0, height: 0.29 });
      props.push({ kind: "L178E_AGARIKAMACHI", x: ix + 6.4, z: iz + 20.4, w: 3.4, rotY: Math.PI / 2, baseY: -0.46 });
      for (const [tx, tz] of [[13.8, 10.2], [18.8, 10.2], [13.8, 16.4], [18.8, 16.4], [10.6, 19.8]]) {
        const jx = tx + jit(0.35);
        const jz = tz + jit(0.35);
        props.push({ kind: "L178E_TEA_SET", x: ix + jx, z: iz + jz });
        propColliders.push({ kind: "L178E_TEA_SET", minX: ix + jx - 0.6, maxX: ix + jx + 0.6, minZ: iz + jz - 0.5, maxZ: iz + jz + 0.5, height: 0.4 });
      }
      props.push({ kind: "L178E_ANDON", x: ix + 11.4, z: iz + 8.9 });
      props.push({ kind: "L178E_ANDON", x: ix + 22.8, z: iz + 22.8 });

      for (const [lxPos, lzPos, lStyle] of [
        [1.5, 1.5, "hex"],
        [12.0, 1.5, "hex"],
        [22.5, 1.5, "hex"],
        [1.5, 12.0, "hex"],
        [1.5, 22.5, "hex"],
        [6.8, 5.7, "hex"],
        [14.2, 10.2, "round"],
        [19.2, 10.2, "round"],
        [14.2, 16.8, "round"],
        [19.2, 16.8, "round"],
      ]) {
        lights.push({ x: ix + lxPos, y: h178 - 0.05, z: iz + lzPos, rotY: 0, flickerPhase: 0, lanternStyle: lStyle });
      }
    } else {
      areaId = "washitsu_labyrinth";
      areaName = "反復和室・障子と土壁の迷宮 (Endless Washitsu Labyrinth)";
      // 3x3 repeating tatami room grid across [3.0..24.0] x [3.0..24.0] with dense shoji, fusuma & plaster walls
      const GX = [3.0, 10.0, 17.0, 23.82];
      const GZ = [3.0, 10.0, 17.0, 23.82];
      const T = 0.18;

      // Track room-edge modes: "closed", "door", or "merged" (fully open interior wall)
      const hEdge = Array.from({ length: 4 }, () => Array(3).fill("closed"));
      const vEdge = Array.from({ length: 3 }, () => Array(4).fill("closed"));

      // Guarantee 1-2 open sliding doorways on EACH outer face into the 3.0m wooden corridors
      const nDoors = 1 + (chunkHash % 2);
      const sDoors = 1 + ((chunkHash >>> 1) % 2);
      const wDoors = 1 + ((chunkHash >>> 2) % 2);
      const eDoors = 1 + ((chunkHash >>> 3) % 2);
      const pickSlots = (count) => {
        const order = [0, 1, 2].sort(() => rng() - 0.5);
        return order.slice(0, count);
      };
      for (const c of pickSlots(nDoors)) hEdge[0][c] = "door";
      for (const c of pickSlots(sDoors)) hEdge[3][c] = "door";
      for (const r of pickSlots(wDoors)) vEdge[r][0] = "door";
      for (const r of pickSlots(eDoors)) vEdge[r][3] = "door";

      // DFS spanning tree across all 9 washitsu rooms so every room is reachable
      const seen = Array.from({ length: 3 }, () => Array(3).fill(false));
      const dfs = [[chunkHash % 3, (chunkHash >>> 2) % 3]];
      seen[dfs[0][1]][dfs[0][0]] = true;
      while (dfs.length > 0) {
        const [rc, rr] = dfs[dfs.length - 1];
        const nexts = [];
        for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nc = rc + dc;
          const nr = rr + dr;
          if (nc >= 0 && nc < 3 && nr >= 0 && nr < 3 && !seen[nr][nc]) {
            nexts.push([nc, nr]);
          }
        }
        if (nexts.length === 0) {
          dfs.pop();
          continue;
        }
        const [nc, nr] = nexts[Math.floor(rng() * nexts.length)];
        if (nc === rc + 1) vEdge[rr][rc + 1] = "door";
        else if (nc === rc - 1) vEdge[rr][rc] = "door";
        else if (nr === rr + 1) hEdge[rr + 1][rc] = "door";
        else hEdge[rr][rc] = "door";
        seen[nr][nc] = true;
        dfs.push([nc, nr]);
      }

      // Open ~35% extra interior doorways + optionally merge 1 adjacent room pair (~30%)
      for (let r = 1; r <= 2; r += 1) {
        for (let c = 0; c < 3; c += 1) {
          if (hEdge[r][c] === "closed" && rng() < 0.35) hEdge[r][c] = "door";
        }
      }
      for (let r = 0; r < 3; r += 1) {
        for (let c = 1; c <= 2; c += 1) {
          if (vEdge[r][c] === "closed" && rng() < 0.35) vEdge[r][c] = "door";
        }
      }
      let mergedRoom = false;
      if (chunkHash % 3 === 0) {
        const mc = chunkHash % 2;
        const mr = (chunkHash >>> 2) % 3;
        vEdge[mr][mc + 1] = "merged";
        mergedRoom = true;
      }

      const pickOuterStyle = () => {
        const v = rng();
        if (v < 0.36) return "shoji_wall";
        if (v < 0.62) return "yukimi_shoji_wall";
        return "machiya_plaster_wall";
      };
      const pickInnerStyle = () => {
        const v = rng();
        if (v < 0.36) return "fusuma_wall";
        if (v < 0.72) return "shoji_wall";
        return "machiya_plaster_wall";
      };

      // Emit EW walls owning full horizontal spans (zero overlap with NS walls)
      for (let r = 0; r <= 3; r += 1) {
        const z0 = iz + GZ[r];
        const z1 = z0 + T;
        const isOuter = r === 0 || r === 3;
        for (let c = 0; c < 3; c += 1) {
          const mode = hEdge[r][c];
          if (mode === "merged") continue;
          const xStart = ix + GX[c];
          const xEnd = ix + (c === 2 ? GX[3] + T : GX[c + 1]);
          if (mode === "closed") {
            addWallBox(prebuiltWalls, xStart, xEnd, z0, z1, h178, isOuter ? pickOuterStyle() : pickInnerStyle());
          } else {
            const dMid = (xStart + xEnd) * 0.5;
            const dHalf = 1.2;
            addWallBox(prebuiltWalls, xStart, dMid - dHalf, z0, z1, h178, isOuter ? pickOuterStyle() : pickInnerStyle());
            addWallBox(prebuiltWalls, dMid + dHalf, xEnd, z0, z1, h178, isOuter ? pickOuterStyle() : pickInnerStyle());
            props.push({ kind: "L178E_RANMA", x: dMid, z: (z0 + z1) * 0.5, w: 2.34, rotY: 0 });
          }
        }
      }

      // Emit NS walls strictly between EW wall lines [GZ[r]+T .. GZ[r+1]]
      for (let c = 0; c <= 3; c += 1) {
        const x0 = ix + GX[c];
        const x1 = x0 + T;
        const isOuter = c === 0 || c === 3;
        for (let r = 0; r < 3; r += 1) {
          const mode = vEdge[r][c];
          if (mode === "merged") continue;
          const zStart = iz + GZ[r] + T;
          const zEnd = iz + GZ[r + 1];
          if (mode === "closed") {
            addWallBox(prebuiltWalls, x0, x1, zStart, zEnd, h178, isOuter ? pickOuterStyle() : pickInnerStyle());
          } else {
            const dMid = (zStart + zEnd) * 0.5;
            const dHalf = 1.2;
            addWallBox(prebuiltWalls, x0, x1, zStart, dMid - dHalf, h178, isOuter ? pickOuterStyle() : pickInnerStyle());
            addWallBox(prebuiltWalls, x0, x1, dMid + dHalf, zEnd, h178, isOuter ? pickOuterStyle() : pickInnerStyle());
            props.push({ kind: "L178E_RANMA", x: (x0 + x1) * 0.5, z: dMid, w: 2.34, rotY: Math.PI / 2 });
          }
        }
      }

      // Optional rare sunken SE doma + kamado (~25% of labyrinth chunks)
      const hasCornerDoma = chunkHash % 4 === 2;
      if (hasCornerDoma) {
        domaBox = { kind: "doma", minX: ix + 20.0, maxX: ix + 23.6, minZ: iz + 19.6, maxZ: iz + 23.5, floorY: -0.46 };
        stepZones.push({ kind: "step", minX: ix + 19.45, maxX: ix + 20.05, minZ: iz + 20.5, maxZ: iz + 22.5, floorY: -0.23 });
        props.push({ kind: "L178E_KAMADO", x: ix + 21.8, z: iz + 21.5, baseY: -0.46 });
        propColliders.push({ kind: "L178E_KAMADO", minX: ix + 21.1, maxX: ix + 22.5, minZ: iz + 20.9, maxZ: iz + 22.1, height: 0.29 });
        props.push({ kind: "L178E_AGARIKAMACHI", x: ix + 20.0, z: iz + 21.5, w: 3.6, rotY: -Math.PI / 2, baseY: -0.46 });
      }

      // Interior offset shoji/fusuma/plaster half-screens inside ~35% of rooms (strictly clear of doorways & doma)
      let subPartCount = 0;
      for (let rr = 0; rr < 3; rr += 1) {
        for (let cc = 0; cc < 3; cc += 1) {
          if (hasCornerDoma && cc === 2 && rr === 2) continue;
          if (subPartCount >= 3 || rng() >= 0.34) continue;
          subPartCount += 1;
          const rX0 = ix + GX[cc] + T;
          const rX1 = ix + GX[cc + 1];
          const rZ0 = iz + GZ[rr] + T;
          const rZ1 = iz + GZ[rr + 1];
          const rMidX = (rX0 + rX1) * 0.5;
          const rMidZ = (rZ0 + rZ1) * 0.5;
          const st = pickInnerStyle();
          if ((cc + rr + chunkHash) % 2 === 0) {
            const wallZ = rMidZ + (rng() < 0.5 ? -0.95 : 0.95);
            addWallBox(prebuiltWalls, rX0 + 0.02, rX0 + 3.1, wallZ, wallZ + T, h178, st);
          } else {
            const wallX = rMidX + (rng() < 0.5 ? -0.95 : 0.95);
            addWallBox(prebuiltWalls, wallX, wallX + T, rZ0 + 0.02, rZ0 + 3.1, h178, st);
          }
        }
      }

      // One corridor vermilion tansu on selected chunks, kept safely away from doorways
      if (hEdge[0][0] === "closed" && rng() < 0.65) {
        props.push({ kind: "L178E_TANSU", x: ix + 6.5, z: iz + 2.55, rotY: Math.PI });
        propColliders.push({ kind: "L178E_TANSU", minX: ix + 5.7, maxX: ix + 7.3, minZ: iz + 2.25, maxZ: iz + 2.95, height: 1.75 });
      }

      // Sparse authentic ryokan furnishings inside 2-4 rooms so most repeating tatami rooms feel eerily vacant
      let furnishedRooms = 0;
      for (let rr = 0; rr < 3; rr += 1) {
        for (let cc = 0; cc < 3; cc += 1) {
          if (hasCornerDoma && cc === 2 && rr === 2) continue;
          if (furnishedRooms >= 4 || rng() >= 0.38) continue;
          furnishedRooms += 1;
          const rX0 = ix + GX[cc] + T;
          const rX1 = ix + GX[cc + 1];
          const rZ0 = iz + GZ[rr] + T;
          const rZ1 = iz + GZ[rr + 1];
          const rCx = (rX0 + rX1) * 0.5;
          const rCz = (rZ0 + rZ1) * 0.5;
          const itemPick = (cc * 3 + rr + chunkHash) % 4;
          if (itemPick === 0) {
            props.push({ kind: "L178E_FUTON", x: rX0 + 1.5, z: rZ1 - 1.7, rotY: 0 });
            if (rng() < 0.55) props.push({ kind: "L178E_ANDON", x: rX1 - 1.3, z: rZ1 - 1.3 });
          } else if (itemPick === 1) {
            props.push({ kind: "L178E_TEA_SET", x: rCx, z: rCz });
            propColliders.push({ kind: "L178E_TEA_SET", minX: rCx - 0.6, maxX: rCx + 0.6, minZ: rCz - 0.5, maxZ: rCz + 0.5, height: 0.4 });
          } else if (itemPick === 2 && hEdge[rr][cc] === "closed") {
            props.push({ kind: "L178E_TOKONOMA", x: rCx + 1.4, z: rZ0 + 0.45, rotY: 0 });
          } else {
            props.push({ kind: "L178E_KIMONO_RACK", x: rX1 - 1.5, z: rZ0 + 1.4, rotY: 0 });
            propColliders.push({ kind: "L178E_KIMONO_RACK", minX: rX1 - 2.2, maxX: rX1 - 0.8, minZ: rZ0 + 1.1, maxZ: rZ0 + 1.7, height: 1.5 });
          }
        }
      }

      // Wood corridor hex lanterns + selective soft round lanterns across repeating rooms
      for (const [lxPos, lzPos] of [
        [1.5, 1.5],
        [12.0, 1.5],
        [22.5, 1.5],
        [1.5, 12.0],
        [1.5, 22.5],
      ]) {
        lights.push({ x: ix + lxPos, y: h178 - 0.05, z: iz + lzPos, rotY: 0, flickerPhase: 0, lanternStyle: "hex" });
      }
      for (let rr = 0; rr < 3; rr += 1) {
        for (let cc = 0; cc < 3; cc += 1) {
          if (!mergedRoom && (cc + rr + chunkHash) % 3 === 1) continue;
          const rCx = ix + (GX[cc] + T + GX[cc + 1]) * 0.5;
          const rCz = iz + (GZ[rr] + T + GZ[rr + 1]) * 0.5;
          lights.push({ x: rCx, y: h178 - 0.05, z: rCz, rotY: 0, flickerPhase: 0, lanternStyle: "round" });
        }
      }
    }

    if (cyBox) subZones.push(cyBox);
    if (domaBox) subZones.push(domaBox);
    for (const sz of stepZones) subZones.push(sz);

    if (cx === 0 && cz === 0) {
      interactables.push({
        id: "l178e_entrance_l11",
        type: "EXIT_DOOR",
        triggerType: "EXIT_DOOR",
        label: "木造町家玄関 [Level 11 日本家屋へ戻る] (Eキー)",
        x: ix + 20.70,
        z: iz + 5.4,
        lx: 6,
        lz: 1,
        context: { targetLevelId: "level_11", portalStyle: "shoji_entrance", rotY: -Math.PI / 2 },
      });
      interactables.push({
        id: "l178e_onsen_l37",
        type: "EXIT_DOOR",
        triggerType: "EXIT_DOOR",
        label: "露天温泉の湯気・潜水口 [Level 37 へ] (Eキー)",
        x: ix + 13.0,
        z: iz + 14.4,
        lx: 4,
        lz: 4,
        context: { targetLevelId: "level_37", portalStyle: "pool_dive", rotY: 0, baseY: -0.46 },
      });
      interactables.push({
        id: "l178e_noren_3999",
        type: "EXIT_DOOR",
        triggerType: "EXIT_DOOR",
        label: "【秘湯】暖簾をくぐる [Level 3999 へ] (Eキー)",
        x: ix + 12.0,
        z: iz + 21.12,
        lx: 4,
        lz: 7,
        context: { targetLevelId: "level_3999", portalStyle: "noren", rotY: 0 },
      });
      interactables.push({
        id: "l178e_hub",
        type: "EXIT_DOOR",
        triggerType: "EXIT_DOOR",
        label: "管理事務所・杉戸 [The Hub へ] (Eキー)",
        x: ix + 20.70,
        z: iz + 18.8,
        lx: 6,
        lz: 6,
        context: { targetLevelId: "the_hub", portalStyle: "wood_door", rotY: -Math.PI / 2 },
      });
      interactables.push({
        id: "l178e_tea_rest",
        type: "PROP_INTERACT",
        triggerType: "LORE_HINT",
        label: "畳の茶席・ちゃぶ台で一息つく (Eキー)",
        x: ix + 5.4,
        z: iz + 4.8,
        lx: 1,
        lz: 1,
        context: {
          msg: "畳の間でお茶とアーモンドウォーターをいただき、早朝の緑豊かな中庭と小滝の温泉を眺めながら休息しました。",
        },
      });
      interactables.push({
        id: "l178e_glitch_wall",
        type: "GLITCH_WALL",
        triggerType: "NOCLIP_WALL",
        label: "襖境界 (Nキーでノークリップ)",
        x: ix + 9.6,
        z: iz + 3.09,
        lx: 3,
        lz: 1,
        context: {},
      });
    }
  } else if (levelId === "level_188") {
    // Level 188: "The Courtyard of Windows" — Photo-faithful enclosed 3x3 hotel edifice:
    // (0,0) Open 5-story courtyard (24x24x18.6m) with olive turf quads, central wood medallion & flat canopy roof
    // (-1..1, -1..1) Full 5-story hotel corridor ring (1F-5F), window-matched guest rooms, 2F glass gallery & SE switchback stairwell
    applyCrossChunkSeams(grid, seedNum, levelId, cx, cz);
    const h188 = levelData.environment.ceilingHeight; // 18.6m
    const FLOOR_H = 3.2;
    const WALL_H = 3.04;
    prebuiltWalls = [];

    if (Math.abs(cx) > 1 || Math.abs(cz) > 1) {
      areaId = "outer_edifice_void";
      areaName = "閉鎖ホテル外郭 (Exterior Void)";
    } else if (cx === 0 && cz === 0) {
      areaId = "courtyard_of_windows";
      areaName = "窓の中庭・5階建屋内アトリウム (Courtyard of Windows)";

      props.push({ kind: "L188_COURTYARD_LAYOUT", x: 12.0, z: 12.0 });
      props.push({ kind: "L188_ATRIUM_ROOF", x: 12.0, z: 12.0, y: h188 });
      props.push({ kind: "L188_UTILITY_UNIT", x: 22.6, z: 1.5 });
      propColliders.push({ kind: "L188_UTILITY_UNIT", minX: 21.7, maxX: 23.5, minZ: 0.9, maxZ: 2.1, height: 1.35 });
      // Low foreground glass walkway rail inside courtyard near South terrace
      propColliders.push({ kind: "L188_GLASS_RAIL", minX: 2.4, maxX: 10.2, minZ: 21.7, maxZ: 21.92, height: 1.1 });
      propColliders.push({ kind: "L188_GLASS_RAIL", minX: 13.8, maxX: 21.6, minZ: 21.7, maxZ: 21.92, height: 1.1 });

      interactables.push({
        id: "l188_entry_window_l0",
        type: "EXIT_DOOR",
        triggerType: "EXIT_DOOR",
        label: "黄色い灯りが漏れる窓枠 [Level 0 へ戻る] (Eキー)",
        x: 0.10,
        y: 0,
        z: 12.0,
        lx: 0,
        lz: 4,
        context: { targetLevelId: "level_0", portalStyle: "l188_open_window", rotY: Math.PI / 2 },
      });
      interactables.push({
        id: "l188_courtyard_observe",
        type: "PROP_INTERACT",
        triggerType: "LORE_HINT",
        label: "中庭の中央ウッドデッキから見上げる (Eキー)",
        x: 12.0,
        y: 0,
        z: 12.0,
        lx: 4,
        lz: 4,
        context: {
          msg: "四方を5階建ての灰色のホテル壁と黒枠の窓が取り囲み、上空は平らなオフホワイトの天井で閉ざされている。大半の窓は暗いカーテンで閉ざされ、わずかな窓だけが静かに灯っている。",
        },
      });
      interactables.push({
        id: "l188_glitch_wall",
        type: "GLITCH_WALL",
        triggerType: "NOCLIP_WALL",
        label: "中庭外壁境界 (Nキーでノークリップ)",
        x: 0.35,
        y: 0,
        z: 18.0,
        lx: 0,
        lz: 6,
        context: {},
      });
    } else if (cx === 0 && cz === -1) {
      areaId = "hotel_wing_north";
      areaName = "北棟・5階建無記名客室＆廊下 (North Hotel Wing)";
      // Courtyard North facade (Z=[-0.40..0.0]) with 5-story windows facing +Z into courtyard
      addWallBox(prebuiltWalls, 0.0, 24.0, -0.40, 0.0, h188, "l188_courtyard_facade");
      props.push({
        kind: "L188_FACADE_WINDOWS",
        wallFace: "north",
        x: 12.0,
        z: 0.02,
        rotY: 0,
      });
      // Outer North Wall full height
      addWallBox(prebuiltWalls, 0.0, 24.0, -8.80, -8.40, h188, "l188_hotel_wall");

      const northLockedByFloor = [
        [2],       // 1F: bi=2 warm lit
        [2],       // 2F: bi=2 warm lit
        [2, 3],    // 3F: bi=2 silhouette (Entity 2!), bi=3 warm lit
        [2],       // 4F: bi=2 cool lit
        [0, 2],    // 5F: bi=0 warm lit, bi=2 cool lit
      ];
      const northBays = [
        [0.0, 6.0, 3.0],
        [6.0, 12.0, 9.0],
        [12.0, 18.0, 15.0],
        [18.0, 24.0, 21.0],
      ];

      for (let fi = 0; fi < 5; fi += 1) {
        const fy = fi * FLOOR_H;
        const fl = fi + 1;
        const lockedSet = new Set(northLockedByFloor[fi]);
        if (fi > 0) {
          subZones.push({ kind: "floor_slab", minX: 0.0, maxX: 24.0, minZ: -8.4, maxZ: -0.4, floorY: fy });
        }

        // Corridor-side walls & room partitions for floor fi
        for (let bi = 0; bi < northBays.length; bi += 1) {
          const [x0, x1, bx] = northBays[bi];
          const isLocked = lockedSet.has(bi);
          const tag = `n${fl}_${bi + 1}`;
          if (isLocked) {
            addWallBox(prebuiltWalls, x0, x1, -5.40, -5.22, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, fy);
            props.push({ kind: "L188_LOCKED_DOOR", x: bx, z: -5.42, rotY: Math.PI, baseY: fy });
            const isSilhouette = fi === 2 && bi === 2;
            interactables.push({
              id: `l188_locked_${tag}`,
              type: "PROP_INTERACT",
              triggerType: "LORE_HINT",
              label: isSilhouette
                ? "3階・無記名の客室扉 — 扉の向こうに静止した影の気配 (Eキー)"
                : `${fl}階・無記名の客室扉 — 扉の隙間から光が漏れている (Eキー)`,
              x: bx,
              y: fy,
              z: -5.85,
              lx: Math.floor(bx / 3),
              lz: 6,
              context: {
                msg: isSilhouette
                  ? "ノブは冷たく氷のように動かない。中庭から見上げたとき、この3階の明るい窓の奥で手招きするような人影（Entity 2: The Windows）が静止していた部屋だ。決して開けてはならない。"
                  : "ノブを回したがびくともしない。中庭側から内部が光って見えた「開いた窓」の部屋は、例外なく謎の力で固く施錠されている。",
              },
            });
          } else {
            addWallBox(prebuiltWalls, x0, bx - 0.6, -5.40, -5.22, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, fy);
            addWallBox(prebuiltWalls, bx + 0.6, x1, -5.40, -5.22, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, fy);
            props.push({ kind: "L188_AJAR_DOOR", x: bx, z: -5.31, rotY: Math.PI, baseY: fy });
            props.push({ kind: "L188_HOTEL_BED", x: bx - 1.35, z: -2.0, rotY: 0, baseY: fy });
            propColliders.push({ kind: "L188_HOTEL_BED", minX: bx - 2.05, maxX: bx - 0.65, minZ: -3.05, maxZ: -0.95, minY: fy, height: 0.65 });
            props.push({ kind: "L188_HOTEL_DESK", x: bx + 1.55, z: -2.4, rotY: -Math.PI / 2, baseY: fy });
            propColliders.push({ kind: "L188_HOTEL_DESK", minX: bx + 1.15, maxX: bx + 1.95, minZ: -3.0, maxZ: -1.8, minY: fy, height: 0.78 });
            props.push({ kind: "L188_CLOSED_CURTAIN", x: bx, z: -0.52, rotY: 0, baseY: fy });
            interactables.push({
              id: `l188_curtain_${tag}`,
              type: "PROP_INTERACT",
              triggerType: "LORE_HINT",
              label: `${fl}階・閉じた暗色のホテル窓カーテンを調べる (Eキー)`,
              x: bx,
              y: fy,
              z: -1.1,
              lx: Math.floor(bx / 3),
              lz: 7,
              context: {
                msg: "分厚い暗緑色のカーテンが閉ざされている。M.E.G. の記録によれば「閉じた窓のカーテンを開けた探索者は一人残らず姿を消した」と警告されているため、開けずにそっとしておいた。",
              },
            });
            lights.push({ x: bx, y: fy + 3.00, z: -2.8, rotY: 0, flickerPhase: 0 });
          }
        }
        // NS partitions strictly inside Z=[-5.22..-0.40]
        for (const [x0, x1] of [[0.0, 0.18], [5.91, 6.09], [11.91, 12.09], [17.91, 18.09], [23.82, 24.0]]) {
          addWallBox(prebuiltWalls, x0, x1, -5.22, -0.40, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, fy);
        }

        // Floor carpets, elevator bank, ice machine (even floors), corridor lights
        props.push({ kind: "L188_CARPET_FLOOR", x: 12.0, z: -6.9, w: 24.0, d: 3.0, baseY: fy });
        props.push({ kind: "L188_CARPET_FLOOR", x: 12.0, z: -2.81, w: 23.6, d: 4.8, baseY: fy });
        props.push({ kind: "L188_ELEVATOR_BANK", x: 12.0, z: -8.35, rotY: 0, baseY: fy });
        if (fi % 2 === 0) {
          props.push({ kind: "L188_ICE_MACHINE", x: 3.2, z: -8.02, rotY: 0, baseY: fy });
          propColliders.push({ kind: "L188_ICE_MACHINE", minX: 2.65, maxX: 3.75, minZ: -8.4, maxZ: -7.64, minY: fy, height: 1.65 });
        }
        for (const lx of [3.0, 9.0, 15.0, 21.0]) {
          lights.push({ x: lx, y: fy + 3.00, z: -6.9, rotY: 0, flickerPhase: 0 });
        }
        if (fi === 4) {
          interactables.push({
            id: "l188_north_5f_note",
            type: "PROP_INTERACT",
            triggerType: "LORE_HINT",
            label: "最上階エレベーターホールの案内板を調べる (Eキー)",
            x: 12.0,
            y: fy,
            z: -7.75,
            lx: 4,
            lz: 5,
            context: {
              msg: "「5F」の表示ランプだけが弱く灯り、ボタンは無反応。中庭の5階建て全ての廊下はここで終端となる。",
            },
          });
        }
      }
    } else if (cx === -1 && cz === 0) {
      areaId = "hotel_wing_west";
      areaName = "西棟・5階建中庭入口＆出口回廊 (West Hotel Wing)";
      // West facade wall (X=[-0.40..0.0]) split for ground courtyard entrance doorway Z=[4.8..7.2], sealed above y=2.8m
      addWallBox(prebuiltWalls, -0.40, 0.0, 0.0, 4.8, h188, "l188_courtyard_facade");
      addWallBox(prebuiltWalls, -0.40, 0.0, 4.8, 7.2, h188 - 2.8, "l188_courtyard_facade", CELL_TYPES.WALL, 2.8);
      addWallBox(prebuiltWalls, -0.40, 0.0, 7.2, 24.0, h188, "l188_courtyard_facade");
      props.push({ kind: "L188_COURTYARD_PORTAL", x: -0.20, z: 6.0, rotY: Math.PI / 2 });
      props.push({ kind: "L188_FACADE_WINDOWS", wallFace: "west", x: 0.02, z: 12.0, rotY: Math.PI / 2 });
      // Outer West Wall full height
      addWallBox(prebuiltWalls, -8.80, -8.40, 0.0, 24.0, h188, "l188_hotel_wall");

      const westLockedByFloor = [
        [2],    // 1F: bi=2 warm lit
        [],     // 2F
        [1],    // 3F: bi=1 cool lit
        [3],    // 4F: bi=3 warm lit
        [],     // 5F
      ];
      const westBays = [
        [0.0, 4.11, 2.1],
        [4.11, 7.89, 6.0],
        [7.89, 11.80, 9.8],
        [11.80, 15.80, 13.8],
        [15.80, 24.0, 19.9],
      ];

      for (let fi = 0; fi < 5; fi += 1) {
        const fy = fi * FLOOR_H;
        const fl = fi + 1;
        const lockedSet = new Set(westLockedByFloor[fi]);
        if (fi > 0) {
          subZones.push({ kind: "floor_slab", minX: -8.4, maxX: -0.4, minZ: 0.0, maxZ: 24.0, floorY: fy });
        }

        for (let bi = 0; bi < westBays.length; bi += 1) {
          const [z0, z1, bz] = westBays[bi];
          if (fi === 0 && bi === 1) {
            // Ground-floor courtyard vestibule Z=[4.8..7.2] open
            addWallBox(prebuiltWalls, -5.40, -5.22, z0, 4.8, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, fy);
            addWallBox(prebuiltWalls, -5.40, -5.22, 7.2, z1, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, fy);
            continue;
          }
          const isLocked = lockedSet.has(bi);
          const tag = `w${fl}_${bi + 1}`;
          if (isLocked) {
            addWallBox(prebuiltWalls, -5.40, -5.22, z0, z1, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, fy);
            props.push({ kind: "L188_LOCKED_DOOR", x: -5.42, z: bz, rotY: -Math.PI / 2, baseY: fy });
            interactables.push({
              id: `l188_locked_${tag}`,
              type: "PROP_INTERACT",
              triggerType: "LORE_HINT",
              label: `${fl}階・無記名の客室扉 — 鍵がかかっている (Eキー)`,
              x: -5.85,
              y: fy,
              z: bz,
              lx: 6,
              lz: Math.floor(bz / 3),
              context: {
                msg: "内側で明かりが点いているはずの部屋だが、ドアは溶接されたかのように微動だにしない。",
              },
            });
          } else {
            addWallBox(prebuiltWalls, -5.40, -5.22, z0, bz - 0.6, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, fy);
            addWallBox(prebuiltWalls, -5.40, -5.22, bz + 0.6, z1, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, fy);
            props.push({ kind: "L188_AJAR_DOOR", x: -5.31, z: bz, rotY: -Math.PI / 2, baseY: fy });
            props.push({ kind: "L188_HOTEL_BED", x: -2.0, z: bz - 0.9, rotY: Math.PI / 2, baseY: fy });
            propColliders.push({ kind: "L188_HOTEL_BED", minX: -3.05, maxX: -0.95, minZ: bz - 1.6, maxZ: bz - 0.2, minY: fy, height: 0.65 });
            props.push({ kind: "L188_CLOSED_CURTAIN", x: -0.52, z: bz, rotY: Math.PI / 2, baseY: fy });
            interactables.push({
              id: `l188_curtain_${tag}`,
              type: "PROP_INTERACT",
              triggerType: "LORE_HINT",
              label: `${fl}階・閉じた暗色のホテル窓カーテンを調べる (Eキー)`,
              x: -1.1,
              y: fy,
              z: bz,
              lx: 7,
              lz: Math.floor(bz / 3),
              context: {
                msg: "閉ざされたカーテン越しに中庭の微かな気配だけが感じられる。開けるべきではない。",
              },
            });
            lights.push({ x: -2.8, y: fy + 3.00, z: bz, rotY: 0, flickerPhase: 0 });
          }
        }

        // EW partitions strictly between X=[-5.22..-0.40]
        for (const [z0, z1] of [[0.0, 0.18], [4.02, 4.20], [7.80, 7.98], [11.71, 11.89], [15.71, 15.89], [23.82, 24.0]]) {
          addWallBox(prebuiltWalls, -5.22, -0.40, z0, z1, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, fy);
        }

        props.push({ kind: "L188_CARPET_FLOOR", x: -6.9, z: 12.0, w: 3.0, d: 24.0, baseY: fy });
        if (fi === 0) {
          props.push({ kind: "L188_CARPET_FLOOR", x: -2.8, z: 6.0, w: 4.8, d: 3.6, baseY: fy });
          interactables.push({
            id: "l188_stair_l11",
            type: "EXIT_DOOR",
            triggerType: "EXIT_DOOR",
            label: "非常階段扉 [Level 11 都市ホテル街へ] (Eキー)",
            x: -8.25,
            y: 0,
            z: 6.0,
            lx: 5,
            lz: 2,
            context: { targetLevelId: "level_11", portalStyle: "wood_door", rotY: Math.PI / 2 },
          });
          interactables.push({
            id: "l188_door_hub",
            type: "EXIT_DOOR",
            triggerType: "EXIT_DOOR",
            label: "従業員用バックドア [The Hub へ] (Eキー)",
            x: -8.25,
            y: 0,
            z: 18.0,
            lx: 5,
            lz: 6,
            context: { targetLevelId: "the_hub", portalStyle: "wood_door", rotY: Math.PI / 2 },
          });
        } else {
          props.push({ kind: "L188_CARPET_FLOOR", x: -2.81, z: 12.0, w: 4.8, d: 23.6, baseY: fy });
        }
        for (const lz of [3.0, 9.0, 15.0, 21.0]) {
          lights.push({ x: -6.9, y: fy + 3.00, z: lz, rotY: 0, flickerPhase: 0 });
        }
      }
    } else if (cx === 1 && cz === 0) {
      areaId = "hotel_wing_east";
      areaName = "東棟・5階建中庭入口＆無記名客室 (East Hotel Wing)";
      // East facade wall (X=[24.0..24.4]) split for ground courtyard entrance doorway Z=[10.8..13.2], sealed above y=2.8m
      addWallBox(prebuiltWalls, 24.0, 24.4, 0.0, 10.8, h188, "l188_courtyard_facade");
      addWallBox(prebuiltWalls, 24.0, 24.4, 10.8, 13.2, h188 - 2.8, "l188_courtyard_facade", CELL_TYPES.WALL, 2.8);
      addWallBox(prebuiltWalls, 24.0, 24.4, 13.2, 24.0, h188, "l188_courtyard_facade");
      props.push({ kind: "L188_COURTYARD_PORTAL", x: 24.20, z: 12.0, rotY: -Math.PI / 2 });
      props.push({ kind: "L188_FACADE_WINDOWS", wallFace: "east", x: 23.98, z: 12.0, rotY: -Math.PI / 2 });
      // Outer East Wall full height
      addWallBox(prebuiltWalls, 32.40, 32.80, 0.0, 24.0, h188, "l188_hotel_wall");

      const eastLockedByFloor = [
        [3],    // 1F: bi=3 warm lit
        [],     // 2F
        [1],    // 3F: bi=1 warm lit
        [],     // 4F
        [2],    // 5F: bi=2 cool lit
      ];
      const eastBays = [
        [0.0, 5.10, 2.5],
        [5.10, 10.20, 7.7],
        [10.20, 13.80, 12.0],
        [13.80, 18.90, 16.3],
        [18.90, 24.0, 21.4],
      ];

      for (let fi = 0; fi < 5; fi += 1) {
        const fy = fi * FLOOR_H;
        const fl = fi + 1;
        const lockedSet = new Set(eastLockedByFloor[fi]);
        if (fi > 0) {
          subZones.push({ kind: "floor_slab", minX: 24.4, maxX: 32.4, minZ: 0.0, maxZ: 24.0, floorY: fy });
        }

        for (let bi = 0; bi < eastBays.length; bi += 1) {
          const [z0, z1, bz] = eastBays[bi];
          if (fi === 0 && bi === 2) {
            // Ground-floor courtyard vestibule Z=[10.8..13.2] open
            addWallBox(prebuiltWalls, 29.22, 29.40, z0, 10.8, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, fy);
            addWallBox(prebuiltWalls, 29.22, 29.40, 13.2, z1, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, fy);
            continue;
          }
          const isLocked = lockedSet.has(bi);
          const tag = `e${fl}_${bi + 1}`;
          if (isLocked) {
            addWallBox(prebuiltWalls, 29.22, 29.40, z0, z1, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, fy);
            props.push({ kind: "L188_LOCKED_DOOR", x: 29.42, z: bz, rotY: Math.PI / 2, baseY: fy });
            interactables.push({
              id: `l188_locked_${tag}`,
              type: "PROP_INTERACT",
              triggerType: "LORE_HINT",
              label: `${fl}階・無記名の客室扉 — 扉が施錠されている (Eキー)`,
              x: 29.85,
              y: fy,
              z: bz,
              lx: 1,
              lz: Math.floor(bz / 3),
              context: {
                msg: "中庭側で明かりがついていたはずの部屋だ。ドアノブは冷たく、内側から完全に閉ざされている。",
              },
            });
          } else {
            addWallBox(prebuiltWalls, 29.22, 29.40, z0, bz - 0.6, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, fy);
            addWallBox(prebuiltWalls, 29.22, 29.40, bz + 0.6, z1, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, fy);
            props.push({ kind: "L188_AJAR_DOOR", x: 29.31, z: bz, rotY: Math.PI / 2, baseY: fy });
            props.push({ kind: "L188_HOTEL_BED", x: 26.0, z: bz - 0.85, rotY: -Math.PI / 2, baseY: fy });
            propColliders.push({ kind: "L188_HOTEL_BED", minX: 24.95, maxX: 27.05, minZ: bz - 1.55, maxZ: bz - 0.15, minY: fy, height: 0.65 });
            props.push({ kind: "L188_HOTEL_DESK", x: 26.4, z: bz + 1.05, rotY: 0, baseY: fy });
            propColliders.push({ kind: "L188_HOTEL_DESK", minX: 25.8, maxX: 27.0, minZ: bz + 0.65, maxZ: bz + 1.45, minY: fy, height: 0.78 });
            props.push({ kind: "L188_CLOSED_CURTAIN", x: 24.52, z: bz, rotY: -Math.PI / 2, baseY: fy });
            interactables.push({
              id: `l188_curtain_${tag}`,
              type: "PROP_INTERACT",
              triggerType: "LORE_HINT",
              label: `${fl}階・閉じた暗色のホテル窓カーテンを調べる (Eキー)`,
              x: 25.1,
              y: fy,
              z: bz,
              lx: 0,
              lz: Math.floor(bz / 3),
              context: {
                msg: "カーテンはきっちり閉じられ、カーペットもベッドシーツも不自然なほど乱れがない。",
              },
            });
            lights.push({ x: 26.8, y: fy + 3.00, z: bz, rotY: 0, flickerPhase: 0 });
          }
        }

        // EW partitions strictly between X=[24.40..29.22]
        for (const [z0, z1] of [[0.0, 0.18], [5.01, 5.19], [10.11, 10.29], [13.71, 13.89], [18.81, 18.99], [23.82, 24.0]]) {
          addWallBox(prebuiltWalls, 24.40, 29.22, z0, z1, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, fy);
        }

        props.push({ kind: "L188_CARPET_FLOOR", x: 30.9, z: 12.0, w: 3.0, d: 24.0, baseY: fy });
        props.push({ kind: "L188_CARPET_FLOOR", x: 26.81, z: 12.0, w: 4.8, d: 23.6, baseY: fy });
        props.push({ kind: "L188_ELEVATOR_BANK", x: 32.35, z: 12.0, rotY: -Math.PI / 2, baseY: fy });
        for (const lz of [3.0, 9.0, 15.0, 21.0]) {
          lights.push({ x: 30.9, y: fy + 3.00, z: lz, rotY: 0, flickerPhase: 0 });
        }
      }
    } else if (cx === 0 && cz === 1) {
      areaId = "observation_gallery_south";
      areaName = "南棟・2階ガラス展望回廊＆上階客室 (South Observation Gallery)";
      // Courtyard South facade (Z=[24.0..24.4]): end piers h=18.6, 1F base h=3.20, 2F glass rail, 3F-5F solid upper facade
      addWallBox(prebuiltWalls, 0.0, 2.4, 24.0, 24.4, h188, "l188_courtyard_facade");
      addWallBox(prebuiltWalls, 2.4, 21.6, 24.0, 24.4, 3.2, "l188_courtyard_facade");
      addWallBox(prebuiltWalls, 2.4, 21.6, 24.0, 24.4, h188 - 6.24, "l188_courtyard_facade", CELL_TYPES.WALL, 6.24);
      addWallBox(prebuiltWalls, 21.6, 24.0, 24.0, 24.4, h188, "l188_courtyard_facade");
      propColliders.push({ kind: "L188_GLASS_RAIL", minX: 2.4, maxX: 21.6, minZ: 24.0, maxZ: 24.45, minY: 3.2, height: 1.25 });

      props.push({ kind: "L188_SOUTH_UPPER_FACADE", x: 12.0, z: 24.2 });
      props.push({ kind: "L188_FACADE_WINDOWS", wallFace: "south", x: 12.0, z: 23.98, rotY: Math.PI });

      // Outer South wall full height
      addWallBox(prebuiltWalls, 0.0, 24.0, 32.4, 32.8, h188, "l188_hotel_wall");

      // 1F (fi=0): Solid dividing wall Z=[29.0..29.4] + South Corridor
      addWallBox(prebuiltWalls, 0.0, 24.0, 29.0, 29.4, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, 0.0);
      props.push({ kind: "L188_CARPET_FLOOR", x: 12.0, z: 30.9, w: 24.0, d: 3.0, baseY: 0.0 });
      for (const lx of [3.0, 9.0, 15.0, 21.0]) {
        lights.push({ x: lx, y: 3.00, z: 30.9, rotY: 0, flickerPhase: 0 });
      }

      // 2F (fi=1, floorY=3.2): Panoramic glass gallery connected to 2F South Corridor via two 3.6m openings
      subZones.push({ kind: "gallery_2f", minX: 1.8, maxX: 24.0, minZ: 24.4, maxZ: 29.0, floorY: 3.2 });
      subZones.push({ kind: "floor_slab", minX: 0.0, maxX: 24.0, minZ: 29.0, maxZ: 32.4, floorY: 3.2 });
      props.push({ kind: "L188_GALLERY_DECK", x: 12.9, z: 26.7, w: 22.2, d: 4.6, floorY: 3.2 });
      addWallBox(prebuiltWalls, 0.0, 1.8, 24.4, 29.0, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, 3.2);
      for (const [x0, x1] of [[0.0, 4.0], [7.6, 16.4], [20.0, 24.0]]) {
        addWallBox(prebuiltWalls, x0, x1, 29.0, 29.4, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, 3.2);
      }
      props.push({ kind: "L188_CARPET_FLOOR", x: 12.0, z: 30.9, w: 24.0, d: 3.0, baseY: 3.2 });
      for (const lx of [3.0, 9.0, 15.0, 21.0]) {
        lights.push({ x: lx, y: 6.20, z: 30.9, rotY: 0, flickerPhase: 0 });
        lights.push({ x: lx, y: 6.20, z: 26.7, rotY: 0, flickerPhase: 0 });
      }
      interactables.push({
        id: "l188_gallery_view",
        type: "PROP_INTERACT",
        triggerType: "LORE_HINT",
        label: "2階ガラス展望手すりから中庭を見渡す (Eキー)",
        x: 12.0,
        y: 3.2,
        z: 25.2,
        lx: 4,
        lz: 0,
        context: {
          msg: "公式写真と同じ構図が目の前に広がる。4層の芝パネルと中央の丸い木製デッキ、そして規則正しく並ぶ暗い四角い窓群の上を、白い天井板が静かに覆っている。",
        },
      });

      // 3F..5F (fi=2,3,4): 4 window-matched hotel rooms (south bayCoords [4.5, 9.5, 14.5, 19.5]) + South Corridor
      const southBays = [
        [2.0, 7.0, 4.5],
        [7.0, 12.0, 9.5],
        [12.0, 17.0, 14.5],
        [17.0, 22.0, 19.5],
      ];
      for (let fi = 2; fi < 5; fi += 1) {
        const fy = fi * FLOOR_H;
        const fl = fi + 1;
        subZones.push({ kind: "floor_slab", minX: 0.0, maxX: 24.0, minZ: 24.4, maxZ: 32.4, floorY: fy });

        // End wall blocks matching Z=[24.4..29.0] and corridor wall end caps [0..2], [22..24] at Z=[29.0..29.4]
        addWallBox(prebuiltWalls, 0.0, 2.0, 24.4, 29.0, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, fy);
        addWallBox(prebuiltWalls, 22.0, 24.0, 24.4, 29.0, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, fy);
        addWallBox(prebuiltWalls, 0.0, 2.0, 29.0, 29.4, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, fy);
        addWallBox(prebuiltWalls, 22.0, 24.0, 29.0, 29.4, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, fy);
        // NS room partitions strictly inside Z=[24.4..29.0]
        for (const [x0, x1] of [[6.91, 7.09], [11.91, 12.09], [16.91, 17.09]]) {
          addWallBox(prebuiltWalls, x0, x1, 24.4, 29.0, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, fy);
        }

        for (let bi = 0; bi < southBays.length; bi += 1) {
          const [x0, x1, bx] = southBays[bi];
          const isLocked = fi === 3 && bi === 2; // 4F X=14.5 warm lit window
          const tag = `s${fl}_${bi + 1}`;
          if (isLocked) {
            addWallBox(prebuiltWalls, x0, x1, 29.0, 29.4, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, fy);
            props.push({ kind: "L188_LOCKED_DOOR", x: bx, z: 29.42, rotY: 0, baseY: fy });
            interactables.push({
              id: `l188_locked_${tag}`,
              type: "PROP_INTERACT",
              triggerType: "LORE_HINT",
              label: `${fl}階・無記名の客室扉 — 暖かな光が隙間から漏れている (Eキー)`,
              x: bx,
              y: fy,
              z: 29.85,
              lx: Math.floor(bx / 3),
              lz: 1,
              context: {
                msg: "中庭の南側4階で唯一明かりが点っていた窓の部屋だ。ドアは堅く施錠されており、中からは何の物音もしない。",
              },
            });
          } else {
            addWallBox(prebuiltWalls, x0, bx - 0.6, 29.0, 29.4, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, fy);
            addWallBox(prebuiltWalls, bx + 0.6, x1, 29.0, 29.4, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, fy);
            props.push({ kind: "L188_AJAR_DOOR", x: bx, z: 29.2, rotY: 0, baseY: fy });
            props.push({ kind: "L188_HOTEL_BED", x: bx - 1.25, z: 26.2, rotY: Math.PI, baseY: fy });
            propColliders.push({ kind: "L188_HOTEL_BED", minX: bx - 1.95, maxX: bx - 0.55, minZ: 25.15, maxZ: 27.25, minY: fy, height: 0.65 });
            props.push({ kind: "L188_HOTEL_DESK", x: bx + 1.35, z: 26.5, rotY: Math.PI / 2, baseY: fy });
            propColliders.push({ kind: "L188_HOTEL_DESK", minX: bx + 0.95, maxX: bx + 1.75, minZ: 25.9, maxZ: 27.1, minY: fy, height: 0.78 });
            props.push({ kind: "L188_CLOSED_CURTAIN", x: bx, z: 24.52, rotY: Math.PI, baseY: fy });
            interactables.push({
              id: `l188_curtain_${tag}`,
              type: "PROP_INTERACT",
              triggerType: "LORE_HINT",
              label: `${fl}階・閉じた暗色のホテル窓カーテンを調べる (Eキー)`,
              x: bx,
              y: fy,
              z: 25.1,
              lx: Math.floor(bx / 3),
              lz: 0,
              context: {
                msg: "上階の客室はどれも同じ匂いと静寂に包まれている。カーテンを開けるのは危険だ。",
              },
            });
            lights.push({ x: bx, y: fy + 3.00, z: 26.7, rotY: 0, flickerPhase: 0 });
          }
        }

        props.push({ kind: "L188_CARPET_FLOOR", x: 12.0, z: 30.9, w: 24.0, d: 3.0, baseY: fy });
        props.push({ kind: "L188_CARPET_FLOOR", x: 12.0, z: 26.7, w: 20.0, d: 4.6, baseY: fy });
        for (const lx of [3.0, 9.0, 15.0, 21.0]) {
          lights.push({ x: lx, y: fy + 3.00, z: 30.9, rotY: 0, flickerPhase: 0 });
        }
        if (fi === 4) {
          interactables.push({
            id: "l188_roof_hatch",
            type: "PROP_INTERACT",
            triggerType: "LORE_HINT",
            label: "5階天井の屋上点検ハッチを見上げる (Eキー)",
            x: 12.0,
            y: fy,
            z: 31.8,
            lx: 4,
            lz: 2,
            context: {
              msg: "厳重にボルト留めされた点検ハッチ。記録写真の中には、このさらに上の屋根裏から中庭の歪な窓の数を見下ろしたもの（Level 188.png）も残されている。",
            },
          });
        }
      }
    } else {
      // Four Corner Links: (-1,-1), (1,-1), (-1,1), (1,1) sealing the outer perimeter across all 5 floors
      areaId = "hotel_corner_link";
      areaName = "ホテル隅角・5階建連続周回廊下 (Hotel Corner Corridor)";
      if (cx === -1 && cz === -1) {
        addWallBox(prebuiltWalls, -8.8, 0.0, -8.8, -8.4, h188, "l188_hotel_wall");
        addWallBox(prebuiltWalls, -8.8, -8.4, -8.4, 0.0, h188, "l188_hotel_wall");
        addWallBox(prebuiltWalls, -5.4, 0.0, -5.4, 0.0, h188, "l188_hotel_wall");
        for (let fi = 0; fi < 5; fi += 1) {
          const fy = fi * FLOOR_H;
          if (fi > 0) {
            subZones.push({ kind: "floor_slab", minX: -8.4, maxX: 0.0, minZ: -8.4, maxZ: -5.4, floorY: fy });
            subZones.push({ kind: "floor_slab", minX: -8.4, maxX: -5.4, minZ: -5.4, maxZ: 0.0, floorY: fy });
          }
          props.push({ kind: "L188_CARPET_FLOOR", x: -4.2, z: -6.9, w: 8.4, d: 3.0, baseY: fy });
          props.push({ kind: "L188_CARPET_FLOOR", x: -6.9, z: -2.7, w: 3.0, d: 5.4, baseY: fy });
          lights.push({ x: -6.9, y: fy + 3.00, z: -6.9, rotY: 0, flickerPhase: 0 });
        }
      } else if (cx === 1 && cz === -1) {
        addWallBox(prebuiltWalls, 24.0, 32.8, -8.8, -8.4, h188, "l188_hotel_wall");
        addWallBox(prebuiltWalls, 32.4, 32.8, -8.4, 0.0, h188, "l188_hotel_wall");
        addWallBox(prebuiltWalls, 24.0, 29.4, -5.4, 0.0, h188, "l188_hotel_wall");
        for (let fi = 0; fi < 5; fi += 1) {
          const fy = fi * FLOOR_H;
          if (fi > 0) {
            subZones.push({ kind: "floor_slab", minX: 24.0, maxX: 32.4, minZ: -8.4, maxZ: -5.4, floorY: fy });
            subZones.push({ kind: "floor_slab", minX: 29.4, maxX: 32.4, minZ: -5.4, maxZ: 0.0, floorY: fy });
          }
          props.push({ kind: "L188_CARPET_FLOOR", x: 28.2, z: -6.9, w: 8.4, d: 3.0, baseY: fy });
          props.push({ kind: "L188_CARPET_FLOOR", x: 30.9, z: -2.7, w: 3.0, d: 5.4, baseY: fy });
          lights.push({ x: 30.9, y: fy + 3.00, z: -6.9, rotY: 0, flickerPhase: 0 });
        }
      } else if (cx === -1 && cz === 1) {
        addWallBox(prebuiltWalls, -8.8, 0.0, 32.4, 32.8, h188, "l188_hotel_wall");
        addWallBox(prebuiltWalls, -8.8, -8.4, 24.0, 32.4, h188, "l188_hotel_wall");
        addWallBox(prebuiltWalls, -5.4, 0.0, 24.0, 29.4, h188, "l188_hotel_wall");
        for (let fi = 0; fi < 5; fi += 1) {
          const fy = fi * FLOOR_H;
          if (fi > 0) {
            subZones.push({ kind: "floor_slab", minX: -8.4, maxX: 0.0, minZ: 29.4, maxZ: 32.4, floorY: fy });
            subZones.push({ kind: "floor_slab", minX: -8.4, maxX: -5.4, minZ: 24.0, maxZ: 29.4, floorY: fy });
          }
          props.push({ kind: "L188_CARPET_FLOOR", x: -4.2, z: 30.9, w: 8.4, d: 3.0, baseY: fy });
          props.push({ kind: "L188_CARPET_FLOOR", x: -6.9, z: 26.7, w: 3.0, d: 5.4, baseY: fy });
          lights.push({ x: -6.9, y: fy + 3.00, z: 30.9, rotY: 0, flickerPhase: 0 });
        }
      } else {
        // SE Corner (1, 1): Outer East/South walls + 5-story switchback stairwell (1F <-> 2F <-> 3F <-> 4F <-> 5F)
        areaName = "南東階段室・1〜5階折り返し連絡 (SE 5-Story Stairwell)";
        addWallBox(prebuiltWalls, 24.0, 32.8, 32.4, 32.8, h188, "l188_hotel_wall");
        addWallBox(prebuiltWalls, 32.4, 32.8, 24.0, 32.4, h188, "l188_hotel_wall");
        addWallBox(prebuiltWalls, 24.0, 29.4, 24.0, 24.4, h188, "l188_hotel_wall");
        addWallBox(prebuiltWalls, 24.0, 29.4, 29.0, 29.4, 16.0, "l188_hotel_wall");
        addWallBox(prebuiltWalls, 24.0, 24.4, 24.4, 29.0, 16.0, "l188_hotel_wall");
        // Center stairwell divider wall + 1F under-stair blocker
        addWallBox(prebuiltWalls, 25.6, 28.6, 26.62, 26.78, 16.0, "l188_hotel_wall");
        addWallBox(prebuiltWalls, 28.45, 28.60, 24.4, 26.62, WALL_H, "l188_hotel_wall", CELL_TYPES.WALL, 0.0);
        // 5F fall-prevention railing collider at Flight A top opening
        propColliders.push({ kind: "L188_GLASS_RAIL", minX: 28.45, maxX: 28.65, minZ: 26.78, maxZ: 29.0, minY: 12.8, height: 1.25 });

        for (let fi = 0; fi < 5; fi += 1) {
          const fy = fi * FLOOR_H;
          if (fi > 0) {
            subZones.push({ kind: "floor_slab", minX: 24.0, maxX: 32.4, minZ: 29.4, maxZ: 32.4, floorY: fy });
            subZones.push({ kind: "floor_slab", minX: 28.6, maxX: 32.4, minZ: 24.4, maxZ: 29.4, floorY: fy });
          }
          props.push({ kind: "L188_CARPET_FLOOR", x: 28.2, z: 30.9, w: 8.4, d: 3.0, baseY: fy });
          props.push({ kind: "L188_CARPET_FLOOR", x: 30.9, z: 26.7, w: 3.0, d: 5.4, baseY: fy });
          lights.push({ x: 30.9, y: fy + 3.00, z: 30.9, rotY: 0, flickerPhase: 0 });
          lights.push({ x: 29.0, y: fy + 3.00, z: 26.7, rotY: 0, flickerPhase: 0 });
        }

        // 4 switchback flights connecting 1F->2F->3F->4F->5F
        for (let fi = 0; fi < 4; fi += 1) {
          const baseY = fi * FLOOR_H;
          const midY = baseY + 1.6;
          const topY = baseY + FLOOR_H;
          // Flight A (South lane ascending West: X 28.6 -> 25.6)
          subZones.push({
            kind: "stair_ramp",
            minX: 25.6,
            maxX: 28.6,
            minZ: 26.78,
            maxZ: 29.0,
            startX: 28.6,
            endX: 25.6,
            startY: baseY,
            endY: midY,
          });
          // West mid-landing
          subZones.push({
            kind: "floor_slab",
            minX: 24.4,
            maxX: 25.6,
            minZ: 24.4,
            maxZ: 29.0,
            floorY: midY,
          });
          // Flight B (North lane ascending East: X 25.6 -> 28.6)
          subZones.push({
            kind: "stair_ramp",
            minX: 25.6,
            maxX: 28.6,
            minZ: 24.4,
            maxZ: 26.62,
            startX: 25.6,
            endX: 28.6,
            startY: midY,
            endY: topY,
          });
          lights.push({ x: 25.0, y: midY + 2.85, z: 26.7, rotY: 0, flickerPhase: 0 });
        }
        props.push({ kind: "L188_STAIRWELL", x: 26.7, z: 26.7 });
      }
    }
  } else if (levelId === "level_3999") {
    // Level 3999 / 399: Unified 49F Single Mall "The Final Arcade" (cx=-1..1, cz=0..2),
    // Central Giant Pillar "Rosatin Hotel" (399F / 3,999 rooms) at (0,1),
    // North Exterior "Sunset Parking Lot" (cz < 0) beyond unbreakable curtain glass.
    // Neon Natatorium is deliberately NOT placed on the static map; it emerges via crouch-hold + turn-around!
    applyCrossChunkSeams(grid, seedNum, levelId, cx, cz);
    const nx = cx * CHUNK_WORLD_SIZE;
    const nz = cz * CHUNK_WORLD_SIZE;
    const h3999 = levelData.environment.ceilingHeight;
    prebuiltWalls = [];

    if (cz < 0) {
      isSkyVoid = true;
      areaId = "sunset_parking_lot";
      areaName = "夕暮れの駐車場 (Sunset Parking Lot)";
      if ((cz === -1 || cz === -2) && cx >= -1 && cx <= 1) {
        props.push({ kind: "L3999_PARKING_LOT", x: nx + 12.0, z: nz + 12.0, cx, cz });
      }
    } else if (cx < -1 || cx > 1 || cz > 2) {
      isSkyVoid = true;
      areaId = "plane_of_clouds";
      areaName = "モール外周・夕暮れの空 (Outer Skyline)";
    } else {
      // Single unified mall perimeter walls (strictly non-overlapping, keeping north curtain wall open!)
      if (cx === -1) {
        addWallBox(prebuiltWalls, nx + 0.0, nx + 0.36, nz + 0.0, nz + CHUNK_WORLD_SIZE, h3999, "solid");
        props.push({ kind: "L3999_MALL_SKIRT", x: nx + 0.12, z: nz + CHUNK_WORLD_SIZE * 0.5, w: CHUNK_WORLD_SIZE, rotY: Math.PI / 2 });
      }
      if (cx === 1) {
        addWallBox(prebuiltWalls, nx + CHUNK_WORLD_SIZE - 0.36, nx + CHUNK_WORLD_SIZE, nz + 0.0, nz + CHUNK_WORLD_SIZE, h3999, "solid");
        props.push({ kind: "L3999_MALL_SKIRT", x: nx + CHUNK_WORLD_SIZE - 0.12, z: nz + CHUNK_WORLD_SIZE * 0.5, w: CHUNK_WORLD_SIZE, rotY: -Math.PI / 2 });
      }
      if (cz === 2) {
        const sMinX = cx === -1 ? nx + 0.36 : nx + 0.0;
        const sMaxX = cx === 1 ? nx + CHUNK_WORLD_SIZE - 0.36 : nx + CHUNK_WORLD_SIZE;
        if (cx === 0) {
          // Wide continuous Portal archway connecting South Plaza (0,2) straight south into Neon Natatorium (z=72..+∞)!
          addWallBox(prebuiltWalls, sMinX, nx + 9.8, nz + CHUNK_WORLD_SIZE - 0.36, nz + CHUNK_WORLD_SIZE, h3999, "solid");
          addWallBox(prebuiltWalls, nx + 14.2, sMaxX, nz + CHUNK_WORLD_SIZE - 0.36, nz + CHUNK_WORLD_SIZE, h3999, "solid");
          addWallBox(prebuiltWalls, nx + 9.8, nx + 14.2, nz + CHUNK_WORLD_SIZE - 0.36, nz + CHUNK_WORLD_SIZE, h3999 - 3.4, "solid", CELL_TYPES.WALL, 3.4);
          props.push({ kind: "L3999_NAT_PORTAL_DOOR", x: nx + 12.0, z: nz + CHUNK_WORLD_SIZE - 0.18, w: 4.4, h: 3.4 });
          propColliders.push({ kind: "L3999_NAT_PORTAL_BLOCK", minX: nx + 9.8, maxX: nx + 14.2, minZ: nz + CHUNK_WORLD_SIZE - 0.36, maxZ: nz + CHUNK_WORLD_SIZE, height: 3.4, minY: 0 });
        } else {
          addWallBox(prebuiltWalls, sMinX, sMaxX, nz + CHUNK_WORLD_SIZE - 0.36, nz + CHUNK_WORLD_SIZE, h3999, "solid");
        }
        props.push({ kind: "L3999_MALL_SKIRT", x: nx + CHUNK_WORLD_SIZE * 0.5, z: nz + CHUNK_WORLD_SIZE - 0.12, w: CHUNK_WORLD_SIZE, rotY: Math.PI });
      }

      // North exterior unbreakable curtain wall overlooking Sunset Parking Lot (cx = -1, 0, 1)
      if (cz === 0) {
        propColliders.push({ kind: "L3999_SUNSET_GLASS_WALL", minX: nx + 0.0, maxX: nx + CHUNK_WORLD_SIZE, minZ: nz + 0.15, maxZ: nz + 0.55, height: h3999 });
        props.push({ kind: "L3999_SUNSET_WINDOW", x: nx + CHUNK_WORLD_SIZE * 0.5, z: nz + 0.35, rotY: 0, w: CHUNK_WORLD_SIZE, hasExteriorTerrace: false, hasEntranceDoors: cx === 0 });
        // Deep exterior mall tower skirt so ascending to 10F..49F keeps the mall anchored instead of floating
        props.push({ kind: "L3999_MALL_SKIRT", x: nx + CHUNK_WORLD_SIZE * 0.5, z: nz + 0.1, w: CHUNK_WORLD_SIZE });
        interactables.push({
          id: `l3999_glass_${cx}`,
          type: "PROP_INTERACT",
          triggerType: "LORE_HINT",
          label: "全面ガラス窓 [夕暮れの駐車場] (Eキーで叩く)",
          x: nx + 12.0,
          z: nz + 1.45,
          lx: 3,
          lz: 0,
          context: {
            kind: "UNBREAKABLE_GLASS",
            msg: "ガラスに衝撃を加えても傷一つつかず、即座に清潔な状態へ戻る。すぐ外に車や街灯の並ぶ夕暮れの駐車場が見えるのに、ここからは出られない。",
          },
        });
      }

      // Structural mall pillars (skip inside central Rosatin tower core at (0,1))
      if (!(cx === 0 && cz === 1)) {
        for (const [px, pz] of [[5.6, 5.6], [21.6, 5.6], [5.6, 21.6], [21.6, 21.6]]) {
          addWallBox(prebuiltWalls, nx + px - 0.36, nx + px + 0.36, nz + pz - 0.36, nz + pz + 0.36, h3999, "mall_pillar", CELL_TYPES.PILLAR);
        }
      }

      // Helper ensuring every L3999_LOUNGE_SET has exact matching sofa, glass coffee table & palm pot colliders
      const addLoungeWithColliders = (lx, lz, rot = 0) => {
        const cxW = nx + lx;
        const czW = nz + lz;
        const cosR = Math.cos(rot);
        const sinR = Math.sin(rot);
        const toW = (ox, oz) => [cxW + ox * cosR + oz * sinR, czW - ox * sinR + oz * cosR];
        props.push({ kind: "L3999_LOUNGE_SET", x: cxW, z: czW, rotY: rot });
        const sx = Math.abs(cosR) > 0.5 ? 1.15 : 0.52;
        const sz = Math.abs(cosR) > 0.5 ? 0.52 : 1.15;
        propColliders.push({ kind: "L3999_LOUNGE_SET", minX: cxW - sx, maxX: cxW + sx, minZ: czW - sz, maxZ: czW + sz, height: 0.95 });
        const [tx, tz] = toW(0, 1.0);
        const tsx = Math.abs(cosR) > 0.5 ? 0.58 : 0.34;
        const tsz = Math.abs(cosR) > 0.5 ? 0.34 : 0.58;
        propColliders.push({ kind: "L3999_LOUNGE_TABLE", minX: tx - tsx, maxX: tx + tsx, minZ: tz - tsz, maxZ: tz + tsz, height: 0.44 });
        const [px, pz] = toW(1.98, 0);
        propColliders.push({ kind: "L3999_PALM_POT", minX: px - 0.34, maxX: px + 0.34, minZ: pz - 0.34, maxZ: pz + 0.34, height: 1.9 });
      };

      if (cx === 0 && cz === 0) {
        // ===== (0,0) Grand Lobby — Arrival point A, Sunset Window, Curved Neon, Ticket Booth, Hub/L0 Doors =====
        areaId = "sunset_lobby_arcade";
        areaName = "The Final Arcade — グランドロビー (1F / 24℃)";

        props.push({ kind: "L3999_LOBBY_TILE", x: nx + 12.0, z: nz + 12.0, w: 24.0, d: 24.0 });
        props.push({ kind: "L3999_FLOOR_TRIM", x: nx + 0.0, z: nz + 12.0, d: 24.0 });
        props.push({ kind: "L3999_FLOOR_TRIM", x: nx + 24.0, z: nz + 12.0, d: 24.0 });
        props.push({ kind: "L3999_SUNBEAM", x: nx + 10.6, z: nz + 4.4, rotY: 0.14 });
        props.push({ kind: "L3999_SUNBEAM", x: nx + 15.2, z: nz + 4.8, rotY: 0.08 });
        // Grand upper-floor mezzanine balcony framing the 49F atrium (y=4.4m)
        props.push({ kind: "L3999_MEZZANINE", x: nx + 12.0, z: nz + 22.8, w: 23.2, d: 2.2, y: 4.4 });
        // Megacolony™ banner mounted high on the west lobby pier
        props.push({ kind: "L3999_MEGACOLONY_BANNER", x: nx + 5.6, z: nz + 5.98, rotY: 0 });
        props.push({ kind: "L3999_CURVED_NEON", x: nx + 12.2, z: nz + 6.4, y: h3999 - 0.72, w: 8.6 });

        // Clean wide U-turn 2-row guide queue with generous door clearance pointing toward revolving door & ticket booth
        props.push({ kind: "L3999_STANCHION_ROW", x: nx + 8.90, z: nz + 3.2, w: 4.2, endLinkZ: 1.8, endLinkSide: -1 });
        propColliders.push({ kind: "L3999_STANCHION", minX: nx + 6.80, maxX: nx + 11.00, minZ: nz + 3.06, maxZ: nz + 3.34, height: 1.0 });
        propColliders.push({ kind: "L3999_STANCHION", minX: nx + 6.66, maxX: nx + 6.94, minZ: nz + 3.20, maxZ: nz + 5.00, height: 1.0 });
        props.push({ kind: "L3999_STANCHION_ROW", x: nx + 8.90, z: nz + 5.0, w: 4.2 });
        propColliders.push({ kind: "L3999_STANCHION", minX: nx + 6.80, maxX: nx + 11.00, minZ: nz + 4.86, maxZ: nz + 5.14, height: 1.0 });

        props.push({ kind: "L3999_TICKET_BOOTH", x: nx + 18.2, z: nz + 6.4 });
        propColliders.push({ kind: "L3999_TICKET_BOOTH", minX: nx + 16.4, maxX: nx + 20.0, minZ: nz + 5.2, maxZ: nz + 7.6, height: 3.1 });

        // High-speed moving walkway heading south straight toward central Rosatin Hotel pillar
        props.push({ kind: "L3999_MOVING_WALKWAY", x: nx + 12.0, z: nz + 17.6, w: 2.2, d: 10.2, dirX: 0, dirZ: 1 });
        subZones.push({ kind: "walkway", minX: nx + 10.9, maxX: nx + 13.1, minZ: nz + 12.5, maxZ: nz + 22.7, dirX: 0, dirZ: 1, speed: 3.2 });

        // Lounge seating & indoor mall palm on west lobby flank (exact sofa + glass table + palm colliders)
        addLoungeWithColliders(4.2, 13.8, Math.PI / 2);

        // Lobby Arcade Attendant positioned subtly beside ticket booth facing arriving guests in lobby
        props.push({ kind: "L3999_ARCADE_ATTENDANT", x: nx + 19.6, z: nz + 8.6, rotY: -0.52, role: "lobby" });
        propColliders.push({ kind: "L3999_ATTENDANT", minX: nx + 19.25, maxX: nx + 19.95, minZ: nz + 8.25, maxZ: nz + 8.95, height: 1.55 });
        interactables.push({
          id: "l3999_attendant_lobby",
          type: "PROP_INTERACT",
          triggerType: "LORE_HINT",
          label: "Arcade Attendant [案内ロボット] (Eキー)",
          x: nx + 19.6,
          z: nz + 8.6,
          lx: 6,
          lz: 2,
          context: {
            kind: "ATTENDANT",
            msg: "「ようこそ The Final Arcade へ。ここは49階建て・室温24℃の安全圏です。西(-X)にフードコート、東(+X)にゲームエリアとPC個室、南(+Z)の中央巨柱が Rosatin Hotel（399階）でございます。」",
          },
        });

        // Iconic Level 399 / 3999 crumpled pink paper task list resting on the west lounge glass table
        props.push({ kind: "L3999_PINK_PAPER", x: nx + 5.2, z: nz + 13.8, y: 0.39 });
        interactables.push({
          id: "l3999_pink_paper",
          type: "PROP_INTERACT",
          triggerType: "LORE_HINT",
          label: "ピンクのくしゃくしゃな紙 [帰還タスクリスト] (Eキー)",
          x: nx + 5.2,
          z: nz + 13.8,
          lx: 1,
          lz: 4,
          context: {
            kind: "PINK_PAPER",
          },
        });

        // Directional mall signage + glitch boundary
        addWallBox(prebuiltWalls, nx + 2.2, nx + 2.56, nz + 16.6, nz + 19.6, h3999, "solid", CELL_TYPES.GLITCH_WALL);
        props.push({ kind: "L3999_MALL_MAP_SIGN", x: nx + 7.6, z: nz + 12.4, rotY: 0 });
        propColliders.push({ kind: "L3999_MAP_SIGN", minX: nx + 6.9, maxX: nx + 8.3, minZ: nz + 12.2, maxZ: nz + 12.6, height: 2.2 });

        interactables.push({
          id: "l3999_revolving_hub",
          type: "EXIT_DOOR",
          triggerType: "EXIT_DOOR",
          label: "ガラス回転扉 [The Hub へ帰還] (Eキー)",
          x: nx + 15.2,
          z: nz + 0.45,
          lx: 5,
          lz: 0,
          context: { targetLevelId: "the_hub", portalStyle: "revolving_door", rotY: 0 },
        });
        propColliders.push({ kind: "L3999_REVOLVING_DOOR", minX: nx + 14.0, maxX: nx + 16.4, minZ: nz + 0.0, maxZ: nz + 1.7, height: 2.8 });
        interactables.push({
          id: "l3999_revolving_l0",
          type: "EXIT_DOOR",
          triggerType: "EXIT_DOOR",
          label: "グランドロビー回転扉 [Level 0 / 原点へ] (Eキー)",
          x: nx + 20.6,
          z: nz + 14.0,
          lx: 6,
          lz: 4,
          context: { targetLevelId: "level_0", portalStyle: "revolving_door", rotY: Math.PI / 2 },
        });
        propColliders.push({ kind: "L3999_REVOLVING_DOOR", minX: nx + 19.95, maxX: nx + 21.25, minZ: nz + 13.35, maxZ: nz + 14.65, height: 2.5 });
        interactables.push({
          id: "l3999_glitch_wall",
          type: "GLITCH_WALL",
          triggerType: "NOCLIP_WALL",
          label: "ネオン壁面境界 (Nキーでノークリップ)",
          x: nx + 2.38,
          z: nz + 18.1,
          lx: 0,
          lz: 6,
          context: {},
        });

        for (const [lxPos, lzPos, tintHex] of [
          [3.5, 3.6, 0xfff0e0],
          [11.0, 2.8, 0xffd8b0],
          [15.8, 2.4, 0xffd8b0],
          [12.2, 3.6, 0xffeef8],
          [18.2, 3.6, 0xfff0e4],
          [4.0, 14.5, 0xf2e4ff],
          [12.0, 17.6, 0xd8f4ff],
          [19.2, 16.0, 0xffe0f2],
        ]) {
          lights.push({ x: nx + lxPos, y: h3999 - 0.05, z: nz + lzPos, rotY: 0, flickerPhase: 0, lightTint: tintHex });
        }
      } else if (cx === -1 && cz === 0) {
        // ===== (-1,0) Food Court — Official File:Level 3999.png (random purple/mint/white tiles, neon soffit, benches, Candy/Nachos/Theatre Entrance) =====
        areaId = "food_court";
        areaName = "The Final Arcade — フードコート (Level 3999.png)";

        props.push({ kind: "L3999_FOODCOURT_TILE", x: nx + 12.0, z: nz + 12.0, w: 24.0, d: 24.0 });
        props.push({ kind: "L3999_SUNBEAM", x: nx + 12.0, z: nz + 4.4, rotY: 0.14 });
        props.push({ kind: "L3999_FOODCOURT_CEILING", x: nx + 12.0, z: nz + 12.6, w: 22.8, d: 12.6 });
        props.push({ kind: "L3999_FOOD_STALLS", x: nx + 1.4, z: nz + 12.2, rotY: Math.PI / 2, w: 13.0 });
        propColliders.push({ kind: "L3999_FOOD_STALLS", minX: nx + 0.36, maxX: nx + 2.45, minZ: nz + 5.7, maxZ: nz + 18.7, height: 3.2 });
        // Grounded south theatre wall supporting THEATRE ENTRANCE sign, posters & vending machine (wide open doorway x=8.8..15.2)
        const fWallMinX = nx + 0.36;
        addWallBox(prebuiltWalls, fWallMinX, nx + 8.8, nz + 23.64, nz + 24.0, h3999, "solid");
        addWallBox(prebuiltWalls, nx + 15.2, nx + 24.0, nz + 23.64, nz + 24.0, h3999, "solid");
        addWallBox(prebuiltWalls, nx + 8.8, nx + 15.2, nz + 23.64, nz + 24.0, h3999 - 3.2, "solid", CELL_TYPES.WALL, 3.2);
        props.push({ kind: "L3999_THEATRE_SIGN", x: nx + 12.0, z: nz + 23.56, rotY: Math.PI });
        props.push({ kind: "L3999_POSTER_WALL", x: nx + 12.0, z: nz + 23.56, rotY: Math.PI, w: 12.0 });

        // Wooden benches matching File:Level 3999.png
        for (const [bx, bz] of [[8.6, 8.8], [8.6, 15.2], [14.6, 8.8], [14.6, 16.8]]) {
          props.push({ kind: "L3999_WOOD_BENCH", x: nx + bx, z: nz + bz, rotY: 0 });
          propColliders.push({ kind: "L3999_WOOD_BENCH", minX: nx + bx - 1.15, maxX: nx + bx + 1.15, minZ: nz + bz - 0.34, maxZ: nz + bz + 0.34, height: 0.55 });
        }

        // Wooden tables & chairs lined up clear of the moving walkway (z=10.9..13.1!)
        for (const [tx, tz] of [[7.8, 12.2], [11.4, 9.4], [11.4, 15.2], [15.4, 15.2]]) {
          props.push({ kind: "L3999_FOOD_TABLE", x: nx + tx, z: nz + tz, rotY: 0 });
          propColliders.push({ kind: "L3999_FOOD_TABLE", minX: nx + tx - 0.65, maxX: nx + tx + 0.65, minZ: nz + tz - 0.85, maxZ: nz + tz + 0.85, height: 0.8 });
        }
        // Subtle unbranded blue cinema recycling bin matching File:Level 3999.png foreground silhouette
        props.push({ kind: "L3999_RECYCLE_BIN", x: nx + 18.8, z: nz + 18.2, rotY: -0.35 });
        propColliders.push({ kind: "L3999_RECYCLE_BIN", minX: nx + 18.4, maxX: nx + 19.2, minZ: nz + 17.8, maxZ: nz + 18.6, height: 1.05 });

        // Moving walkway heading east into Grand Lobby
        props.push({ kind: "L3999_MOVING_WALKWAY", x: nx + 18.6, z: nz + 12.0, w: 9.2, d: 2.2, dirX: 1, dirZ: 0 });
        subZones.push({ kind: "walkway", minX: nx + 14.0, maxX: nx + 23.2, minZ: nz + 10.9, maxZ: nz + 13.1, dirX: 1, dirZ: 0, speed: 3.2 });

        // Almond Water vending machine shifted west to clear movie poster (x=7.0) + food-serving Arcade Attendant
        props.push({ kind: "L3999_VENDING_AW", x: nx + 2.6, z: nz + 22.8, rotY: Math.PI });
        propColliders.push({ kind: "L3999_VENDING_AW", minX: nx + 2.0, maxX: nx + 3.2, minZ: nz + 22.3, maxZ: nz + 23.3, height: 2.1 });
        interactables.push({
          id: "l3999_vending_fc",
          type: "PROP_INTERACT",
          triggerType: "LORE_HINT",
          label: "自販機 [Almond Water 投入口] (Eキー)",
          x: nx + 2.6,
          z: nz + 21.8,
          lx: 0,
          lz: 7,
          context: { kind: "VENDING_SNACK" },
        });

        // Food-serving Arcade Attendant positioned cleanly INSIDE the concession stand in the open serving bay BETWEEN registers!
        props.push({ kind: "L3999_ARCADE_ATTENDANT", x: nx + 1.24, z: nz + 10.6, rotY: Math.PI / 2, role: "food" });
        propColliders.push({ kind: "L3999_ATTENDANT", minX: nx + 0.92, maxX: nx + 1.56, minZ: nz + 10.25, maxZ: nz + 10.95, height: 1.55 });
        interactables.push({
          id: "l3999_attendant_food",
          type: "PROP_INTERACT",
          triggerType: "LORE_HINT",
          label: "Arcade Attendant [フードコート担当] (Eキー)",
          x: nx + 2.6,
          z: nz + 10.6,
          lx: 1,
          lz: 4,
          context: {
            kind: "ATTENDANT",
            msg: "「キャンディとナチョスをご用意しております。少し不思議な人工の風味ですが、疲労回復にお役立てください。」",
          },
        });

        for (const [lxPos, lzPos, tintHex, pCol] of [
          [5.0, 7.0, 0xff6bd6, "pink"],
          [12.0, 6.0, 0x62eeff, "cyan"],
          [18.0, 7.0, 0xff6bd6, "pink"],
          [5.0, 17.0, 0x62eeff, "cyan"],
          [12.0, 18.0, 0xff6bd6, "pink"],
          [18.0, 17.0, 0x62eeff, "cyan"],
        ]) {
          lights.push({ x: nx + lxPos, y: h3999 - 0.05, z: nz + lzPos, rotY: 0, flickerPhase: 0, panelColor: pCol, lightTint: tintHex });
        }
      } else if (cx === 1 && cz === 0) {
        // ===== (1,0) Game Area — Official File:Arcade2-scaled.jpg (navy patchwork carpet, aligned arcade cabinets, ride cabs, claw machines, KITCHEN) =====
        areaId = "arcade_zone";
        areaName = "The Final Arcade — ゲームエリア (Arcade2)";

        props.push({ kind: "L3999_LOBBY_TILE", x: nx + 12.0, z: nz + 12.0, w: 24.0, d: 24.0 });
        props.push({ kind: "L3999_SUNBEAM", x: nx + 12.0, z: nz + 4.6, rotY: 0.14 });
        props.push({ kind: "L3999_ARCADE_CARPET", x: nx + 14.0, z: nz + 13.4, w: 20.4, d: 14.8 });

        // Moving walkway heading west into Grand Lobby (shifted south to z=7.8 to clear pillar at (5.6, 5.6)!)
        props.push({ kind: "L3999_MOVING_WALKWAY", x: nx + 5.4, z: nz + 7.8, w: 9.0, d: 2.2, dirX: -1, dirZ: 0 });
        subZones.push({ kind: "walkway", minX: nx + 0.9, maxX: nx + 9.9, minZ: nz + 6.7, maxZ: nz + 8.9, dirX: -1, dirZ: 0, speed: 3.2 });

        // Neatly ordered arcade rows (Feng Shui intuitive layout per Wiki)
        for (let row = 0; row < 2; row += 1) {
          const acZ = nz + (row === 0 ? 11.2 : 15.6);
          const acRot = row === 0 ? 0 : Math.PI;
          for (let i = 0; i < 6; i += 1) {
            const acX = nx + 7.4 + i * 1.65;
            props.push({ kind: "L3999_ARCADE_CAB", x: acX, z: acZ, rotY: acRot, colorIdx: (row * 6 + i) % 4, screenIdx: (row * 6 + i) % 3 });
            propColliders.push({ kind: "L3999_ARCADE_CAB", minX: acX - 0.38, maxX: acX + 0.38, minZ: acZ - 0.42, maxZ: acZ + 0.42, height: 1.9 });
          }
        }
        // Towering centerpiece arcade cabinet matching File:Arcade2-scaled.jpg tall Space Invaders unit
        props.push({ kind: "L3999_JUMBO_CAB", x: nx + 17.6, z: nz + 10.2, rotY: -Math.PI / 2 });
        propColliders.push({ kind: "L3999_JUMBO_CAB", minX: nx + 17.15, maxX: nx + 18.05, minZ: nz + 9.2, maxZ: nz + 11.2, height: 3.1 });

        props.push({ kind: "L3999_RIDE_ARCADE", x: nx + 19.2, z: nz + 11.2, rotY: -0.25 });
        propColliders.push({ kind: "L3999_RIDE_ARCADE", minX: nx + 18.1, maxX: nx + 20.3, minZ: nz + 10.0, maxZ: nz + 12.4, height: 2.0 });
        props.push({ kind: "L3999_CLAW_MACHINE", x: nx + 19.2, z: nz + 16.0, rotY: Math.PI });
        propColliders.push({ kind: "L3999_CLAW_MACHINE", minX: nx + 18.6, maxX: nx + 19.8, minZ: nz + 15.4, maxZ: nz + 16.6, height: 2.2 });
        props.push({ kind: "L3999_CLAW_MACHINE", x: nx + 20.7, z: nz + 16.0, rotY: Math.PI });
        propColliders.push({ kind: "L3999_CLAW_MACHINE", minX: nx + 20.1, maxX: nx + 21.3, minZ: nz + 15.4, maxZ: nz + 16.6, height: 2.2 });

        // 2000s retro PC booth cubicles (CRT monitors, dividers, cool cyan glow) along east wall — flush 1.52m pitch (zero double-wall gap!)
        for (let pi = 0; pi < 3; pi += 1) {
          const pcZ = nz + 9.6 + pi * 1.52;
          props.push({ kind: "L3999_PC_BOOTH", x: nx + 22.0, z: pcZ, rotY: -Math.PI / 2 });
          propColliders.push({ kind: "L3999_PC_BOOTH", minX: nx + 21.3, maxX: nx + 22.8, minZ: pcZ - 0.76, maxZ: pcZ + 0.76, height: 1.88 });
        }

        // One lone rusted arcade cabinet in the quiet SW corner (canonical Level 399.1 exit rumor!)
        props.push({ kind: "L3999_RUSTED_CAB", x: nx + 5.8, z: nz + 19.8, rotY: Math.PI / 4 });
        propColliders.push({ kind: "L3999_RUSTED_CAB", minX: nx + 5.3, maxX: nx + 6.3, minZ: nz + 19.3, maxZ: nz + 20.3, height: 1.9 });
        interactables.push({
          id: "l3999_rusted_cab",
          type: "PROP_INTERACT",
          triggerType: "LORE_HINT",
          label: "錆びた古いアーケード筐体 [???] (Eキー)",
          x: nx + 6.4,
          z: nz + 19.2,
          lx: 2,
          lz: 6,
          context: {
            msg: "他の筐体と違い、これだけは自然回復せず錆び付いたままだ。画面は真っ暗で、微かに Level 399.1 の不穏な気配が漏れている……（ノークリップ注意）",
          },
        });

        props.push({ kind: "L3999_KITCHEN_COUNTER", x: nx + 14.0, z: nz + 20.6, rotY: Math.PI });
        propColliders.push({ kind: "L3999_KITCHEN_COUNTER", minX: nx + 11.9, maxX: nx + 16.1, minZ: nz + 19.9, maxZ: nz + 21.3, height: 1.2 });

        props.push({ kind: "L3999_ARCADE_ATTENDANT", x: nx + 17.6, z: nz + 13.4, rotY: -Math.PI / 2, role: "prize" });
        propColliders.push({ kind: "L3999_ATTENDANT", minX: nx + 17.25, maxX: nx + 17.95, minZ: nz + 13.05, maxZ: nz + 13.75, height: 1.55 });
        interactables.push({
          id: "l3999_arcade_play",
          type: "PROP_INTERACT",
          triggerType: "LORE_HINT",
          label: "大型アーケード筐体・クレーンゲーム [遊ぶ] (Eキー)",
          x: nx + 10.7,
          z: nz + 12.1,
          lx: 3,
          lz: 4,
          context: { kind: "ARCADE_PLAY" },
        });
        interactables.push({
          id: "l3999_attendant_prize",
          type: "PROP_INTERACT",
          triggerType: "LORE_HINT",
          label: "Arcade Attendant [景品係] (Eキー)",
          x: nx + 17.6,
          z: nz + 13.4,
          lx: 5,
          lz: 4,
          context: {
            kind: "ATTENDANT",
            msg: "「お楽しみいただけておりますでしょうか。お好きな筐体を自由にお遊びください。破損しても自然と元に戻ります。」",
          },
        });

        for (const [lxPos, lzPos, tintHex] of [
          [8.0, 12.0, 0x5be8ff],
          [14.0, 13.4, 0x9b59ff],
          [19.5, 13.0, 0xff4fa8],
          [14.0, 20.4, 0xffd27a],
          [6.0, 4.0, 0xffa64d],
        ]) {
          lights.push({ x: nx + lxPos, y: h3999 - 0.05, z: nz + lzPos, rotY: 0, flickerPhase: 0, lightTint: tintHex });
        }
      } else if (cx === 0 && cz === 1) {
        // ===== (0,1) Central Giant Pillar: Rosatin Hotel (399F / 3,999 rooms) =====
        // Walks directly inside the massive central pillar from the surrounding mall ring!
        areaId = "rosatin_hotel";
        areaName = "Rosatin Hotel（中央の巨大柱 / 399階・3,999室）";

        // Outer mall ring floor
        props.push({ kind: "L3999_LOBBY_TILE", x: nx + 12.0, z: nz + 12.0, w: 24.0, d: 24.0 });
        // Tower interior floor slightly brighter grid carpet/tile + pink cove ceiling (File:The_promised_Land.png)
        props.push({ kind: "L3999_ROSATIN_TOWER_SHELL", x: nx + 12.0, z: nz + 12.0, w: 14.0, d: 14.0, h: h3999 });
        subZones.push({ kind: "rosatin_interior", minX: nx + 5.0, maxX: nx + 19.0, minZ: nz + 5.0, maxZ: nz + 19.0 });

        // Tower perimeter walls with wide North open lobby portal + real interior guest rooms + transparent/Cloud windows
        // North wall (z = 5.0) — open portal x = 9.8..14.2
        addWallBox(prebuiltWalls, nx + 5.0, nx + 9.8, nz + 4.82, nz + 5.18, h3999, "rosatin_wall");
        addWallBox(prebuiltWalls, nx + 14.2, nx + 19.0, nz + 4.82, nz + 5.18, h3999, "rosatin_wall");
        addWallBox(prebuiltWalls, nx + 9.8, nx + 14.2, nz + 4.82, nz + 5.18, h3999 - 3.2, "rosatin_wall", CELL_TYPES.WALL, 3.2);
        // South wall (z = 19.0) — glazed window bay x = 8.0..16.0
        addWallBox(prebuiltWalls, nx + 5.0, nx + 8.0, nz + 18.82, nz + 19.18, h3999, "rosatin_wall");
        addWallBox(prebuiltWalls, nx + 16.0, nx + 19.0, nz + 18.82, nz + 19.18, h3999, "rosatin_wall");
        addWallBox(prebuiltWalls, nx + 8.0, nx + 16.0, nz + 18.82, nz + 19.18, 0.95, "rosatin_wall");
        addWallBox(prebuiltWalls, nx + 8.0, nx + 16.0, nz + 18.82, nz + 19.18, h3999 - 4.2, "rosatin_wall", CELL_TYPES.WALL, 4.2);
        propColliders.push({ kind: "L3999_ROSATIN_GLASS", minX: nx + 8.0, maxX: nx + 16.0, minZ: nz + 18.85, maxZ: nz + 19.15, height: 4.2 });
        // West wall (x = 5.0) — strictly trimmed inside N/S walls (z = 5.18..18.82, zero corner overlap!)
        addWallBox(prebuiltWalls, nx + 4.82, nx + 5.18, nz + 5.18, nz + 9.0, h3999, "rosatin_wall");
        addWallBox(prebuiltWalls, nx + 4.82, nx + 5.18, nz + 15.0, nz + 18.82, h3999, "rosatin_wall");
        addWallBox(prebuiltWalls, nx + 4.82, nx + 5.18, nz + 9.0, nz + 15.0, 0.95, "rosatin_wall");
        addWallBox(prebuiltWalls, nx + 4.82, nx + 5.18, nz + 9.0, nz + 15.0, h3999 - 4.2, "rosatin_wall", CELL_TYPES.WALL, 4.2);
        propColliders.push({ kind: "L3999_ROSATIN_GLASS", minX: nx + 4.85, maxX: nx + 5.15, minZ: nz + 9.0, maxZ: nz + 15.0, height: 4.2 });
        // East wall (x = 19.0) — strictly trimmed inside N/S walls (z = 5.18..18.82, zero corner overlap!)
        addWallBox(prebuiltWalls, nx + 18.82, nx + 19.18, nz + 5.18, nz + 9.0, h3999, "rosatin_wall");
        addWallBox(prebuiltWalls, nx + 18.82, nx + 19.18, nz + 15.0, nz + 18.82, h3999, "rosatin_wall");
        addWallBox(prebuiltWalls, nx + 18.82, nx + 19.18, nz + 9.0, nz + 15.0, 0.95, "rosatin_wall");
        addWallBox(prebuiltWalls, nx + 18.82, nx + 19.18, nz + 9.0, nz + 15.0, h3999 - 4.2, "rosatin_wall", CELL_TYPES.WALL, 4.2);
        propColliders.push({ kind: "L3999_ROSATIN_GLASS", minX: nx + 18.85, maxX: nx + 19.15, minZ: nz + 9.0, maxZ: nz + 15.0, height: 4.2 });

        // Dynamic Rosatin North Portal blocker (open at 1F into mall; sealed with Cloud Sea glass + collider on 2F+!)
        props.push({ kind: "L3999_ROSATIN_NORTH_PORTAL", x: nx + 12.0, z: nz + 5.0, w: 4.4 });
        // Iconic glowing red EXIT sign inside north doorway (File:The_promised_Land.png)
        props.push({ kind: "L3999_RED_EXIT_SIGN", x: nx + 12.0, z: nz + 5.26, rotY: 0 });
        propColliders.push({ kind: "L3999_ROSATIN_NORTH_BLOCK", minX: nx + 9.8, maxX: nx + 14.2, minZ: nz + 4.84, maxZ: nz + 5.16, height: 3.2, minY: 100 });
        // Dynamic Rosatin Window planes (1F: clear glass showing The Final Arcade / 2F+: 3D Pink Plane of Clouds + Cloud Trees!)
        props.push({ kind: "L3999_ROSATIN_WINDOW", x: nx + 12.0, z: nz + 19.0, rotY: 0, w: 8.0 });
        props.push({ kind: "L3999_ROSATIN_WINDOW", x: nx + 5.0, z: nz + 12.0, rotY: Math.PI / 2, w: 6.0 });
        props.push({ kind: "L3999_ROSATIN_WINDOW", x: nx + 19.0, z: nz + 12.0, rotY: -Math.PI / 2, w: 6.0 });

        // Rosatin White Key Board (canon: reception desks are REPLACED with a white board holding all room keys!)
        props.push({ kind: "L3999_ROSATIN_BOARD", x: nx + 12.0, z: nz + 15.2, rotY: 0, dynamicKeys: true });
        propColliders.push({ kind: "L3999_ROSATIN_DESK", minX: nx + 10.2, maxX: nx + 13.8, minZ: nz + 15.12, maxZ: nz + 15.78, height: 2.65 });
        // Structural white square pillar matching File:The_promised_Land.png (clear of key board & elevator sightlines)
        propColliders.push({ kind: "L3999_ROSATIN_PILLAR", minX: nx + 15.9, maxX: nx + 16.5, minZ: nz + 10.3, maxZ: nz + 10.9, height: h3999 });
        interactables.push({
          id: "l3999_rosatin_board",
          type: "PROP_INTERACT",
          triggerType: "LORE_HINT",
          label: "Rosatin Hotel 白い鍵ボード [鍵取得・返却] (Eキー)",
          x: nx + 12.0,
          z: nz + 14.35,
          lx: 3,
          lz: 4,
          context: { kind: "ROSATIN_KEY_BOARD" },
        });

        // Rosatin Lobby Sofa + exact table & palm colliders (shifted south so palm stays completely clear of CAFE kiosk!)
        addLoungeWithColliders(7.6, 11.4, Math.PI / 2);

        // Rosatin Elevator (1F .. 399F) facing SOUTH (rotY: 0) into lobby!
        props.push({ kind: "L3999_ELEVATOR", x: nx + 16.8, z: nz + 6.0, rotY: 0, scope: "hotel" });
        propColliders.push({ kind: "L3999_ELEVATOR", minX: nx + 15.6, maxX: nx + 18.0, minZ: nz + 5.35, maxZ: nz + 6.65, height: 3.1 });
        interactables.push({
          id: "l3999_hotel_elevator",
          type: "PROP_INTERACT",
          triggerType: "LORE_HINT",
          label: "Rosatin Hotel エレベーター [1F〜399F] (Eキー)",
          x: nx + 16.8,
          z: nz + 7.45,
          lx: 5,
          lz: 2,
          context: { kind: "HOTEL_ELEVATOR" },
        });

        // 2 Real Walled Empty Guest Rooms (01 SW, 02 SE) — zero wall overlap, real doorway opening + lintel!
        // Room 01 (SW corner: x=5.18..9.20, z=15.60..18.82, doorway x=6.60..7.80)
        addWallBox(prebuiltWalls, nx + 5.18, nx + 6.60, nz + 15.60, nz + 15.84, h3999, "rosatin_wall");
        addWallBox(prebuiltWalls, nx + 7.80, nx + 9.20, nz + 15.60, nz + 15.84, h3999, "rosatin_wall");
        addWallBox(prebuiltWalls, nx + 6.60, nx + 7.80, nz + 15.60, nz + 15.84, h3999 - 2.34, "rosatin_wall", CELL_TYPES.WALL, 2.34);
        addWallBox(prebuiltWalls, nx + 9.00, nx + 9.20, nz + 15.84, nz + 18.82, h3999, "rosatin_wall");
        // Room 02 (SE corner: x=14.80..18.82, z=15.60..18.82, doorway x=16.20..17.40)
        addWallBox(prebuiltWalls, nx + 14.80, nx + 16.20, nz + 15.60, nz + 15.84, h3999, "rosatin_wall");
        addWallBox(prebuiltWalls, nx + 17.40, nx + 18.82, nz + 15.60, nz + 15.84, h3999, "rosatin_wall");
        addWallBox(prebuiltWalls, nx + 16.20, nx + 17.40, nz + 15.60, nz + 15.84, h3999 - 2.34, "rosatin_wall", CELL_TYPES.WALL, 2.34);
        addWallBox(prebuiltWalls, nx + 14.80, nx + 15.00, nz + 15.84, nz + 18.82, h3999, "rosatin_wall");

        for (const [roomSlot, rx, rz, rRot, doorX, doorZ] of [
          ["01", nx + 7.2, nz + 15.72, 0, nx + 7.2, nz + 15.0],
          ["02", nx + 16.8, nz + 15.72, 0, nx + 16.8, nz + 15.0],
        ]) {
          props.push({ kind: "L3999_HOTEL_ROOM_DOOR", x: rx, z: rz, rotY: rRot, roomSlot });
          propColliders.push({ kind: `L3999_ROOM_BLOCK_${roomSlot}`, minX: rx - 0.6, maxX: rx + 0.6, minZ: rz - 0.14, maxZ: rz + 0.14, height: 2.34 });
          interactables.push({
            id: `l3999_room_door_${roomSlot}`,
            type: "PROP_INTERACT",
            triggerType: "LORE_HINT",
            label: `Rosatin 客室ドア [${roomSlot}号室] (Eキー)`,
            x: doorX,
            z: doorZ,
            lx: roomSlot === "01" ? 2 : 5,
            lz: 5,
            context: { kind: "ROSATIN_ROOM_DOOR", roomSlot },
          });
        }

        // Tiny grab-and-go self-kiosk café (NW corner) + chess table with White King rumor (Level 397)
        props.push({ kind: "L3999_HOTEL_KIOSK", x: nx + 6.9, z: nz + 7.2, rotY: Math.PI / 2 });
        propColliders.push({ kind: "L3999_HOTEL_KIOSK", minX: nx + 6.2, maxX: nx + 7.6, minZ: nz + 6.2, maxZ: nz + 8.2, height: 2.3 });
        interactables.push({
          id: "l3999_hotel_kiosk",
          type: "PROP_INTERACT",
          triggerType: "LORE_HINT",
          label: "セルフキオスク・カフェ [注文] (Eキー)",
          x: nx + 8.1,
          z: nz + 7.2,
          lx: 2,
          lz: 2,
          context: { msg: "無人のタッチパネルで注文すると、カウンター天井から温かいカフェオレが静かに降りてきた。" },
        });
        props.push({ kind: "L3999_CHESS_TABLE", x: nx + 6.5, z: nz + 11.0 });
        propColliders.push({ kind: "L3999_CHESS_TABLE", minX: nx + 6.08, maxX: nx + 6.92, minZ: nz + 10.58, maxZ: nz + 11.42, height: 0.78 });
        interactables.push({
          id: "l3999_chess_table",
          type: "PROP_INTERACT",
          triggerType: "LORE_HINT",
          label: "カフェのチェス盤 [白いキング] (Eキー)",
          x: nx + 7.1,
          z: nz + 11.0,
          lx: 2,
          lz: 3,
          context: { msg: "白いキングの駒に触れると冷たく微かに震えた。これを手に取ると Level 397 へ飛ばされるという噂がある…" },
        });
        // Room customization control switches inside Rooms 01 & 02 (Phenomenon 9 x 14)
        for (const [roomSlot, sx, sz] of [["01", nx + 7.2, nz + 18.2], ["02", nx + 16.8, nz + 18.2]]) {
          interactables.push({
            id: `l3999_room_custom_${roomSlot}`,
            type: "PROP_INTERACT",
            triggerType: "LORE_HINT",
            label: `客室 ${roomSlot} 内装照明カスタマイズ (Eキー)`,
            x: sx,
            z: sz,
            lx: roomSlot === "01" ? 2 : 5,
            lz: 6,
            context: { kind: "ROSATIN_CUSTOMIZE", roomSlot },
          });
        }

        // Minimalist unoccupied guest rooms (canon: unknown/empty concrete walls + self-cleaning carpet until customized!)
        props.push({ kind: "L3999_ROOM_MINIMAL", x: nx + 5.4, z: nz + 17.6, rotY: Math.PI / 2 });
        props.push({ kind: "L3999_ROOM_MINIMAL", x: nx + 18.6, z: nz + 17.6, rotY: -Math.PI / 2 });
        // Canonical acoustic T-bar drop-ceiling & alternating pink/cyan diffusers are built inside L3999_ROSATIN_TOWER_SHELL.
        // Retain light metadata for tests/lighting queries (main.js skips legacy protruding 3D box mesh for rosatin_hotel).
        const panelCoords = [
          [7.2, 7.2], [12.0, 7.2], [16.8, 7.2],
          [7.2, 12.0], [12.0, 12.0], [16.8, 12.0],
          [7.2, 16.8], [16.8, 16.8],
        ];
        panelCoords.forEach(([lxPos, lzPos], pIdx) => {
          lights.push({
            x: nx + lxPos,
            y: h3999 - 0.04,
            z: nz + lzPos,
            rotY: 0,
            flickerPhase: 0,
            panelColor: pIdx % 2 === 0 ? "pink" : "cyan",
            lightTint: pIdx % 2 === 0 ? 0xff6bd6 : 0x62eeff,
          });
        });
      } else if (cx === -1 && cz === 1) {
        // ===== (-1,1) West Mall Corridor (49F Elevator, Seating, Vending, Posters) =====
        areaId = "west_mall_corridor";
        areaName = "The Final Arcade — 西モール回廊 (エレベーター)";
        props.push({ kind: "L3999_LOBBY_TILE", x: nx + 12.0, z: nz + 12.0, w: 24.0, d: 24.0 });
        props.push({ kind: "L3999_ELEVATOR", x: nx + 2.2, z: nz + 12.0, rotY: Math.PI / 2, scope: "mall" });
        propColliders.push({ kind: "L3999_ELEVATOR", minX: nx + 1.0, maxX: nx + 3.4, minZ: nz + 10.6, maxZ: nz + 13.4, height: 3.1 });
        interactables.push({
          id: "l3999_mall_elevator_w",
          type: "PROP_INTERACT",
          triggerType: "LORE_HINT",
          label: "モール・エレベーター [1F〜49F] (Eキー)",
          x: nx + 4.0,
          z: nz + 12.0,
          lx: 1,
          lz: 4,
          context: { kind: "MALL_ELEVATOR" },
        });
        addLoungeWithColliders(11.4, 12.0, 0);
        props.push({ kind: "L3999_VENDING_AW", x: nx + 2.0, z: nz + 7.2, rotY: Math.PI / 2 });
        propColliders.push({ kind: "L3999_VENDING_AW", minX: nx + 1.4, maxX: nx + 2.6, minZ: nz + 6.6, maxZ: nz + 7.8, height: 2.1 });
        interactables.push({
          id: "l3999_vending_west",
          type: "PROP_INTERACT",
          triggerType: "LORE_HINT",
          label: "自販機 [Almond Water 投入口] (Eキー)",
          x: nx + 3.0,
          z: nz + 7.2,
          lx: 1,
          lz: 2,
          context: { kind: "VENDING_SNACK" },
        });
        for (const [lxPos, lzPos, tintHex] of [[8.0, 8.0, 0xb642ff], [16.0, 12.0, 0x5ceeff], [8.0, 16.0, 0xff6bd6]]) {
          lights.push({ x: nx + lxPos, y: h3999 - 0.05, z: nz + lzPos, rotY: 0, flickerPhase: 0, lightTint: tintHex });
        }
      } else if (cx === 1 && cz === 1) {
        // ===== (1,1) East Mall Corridor (49F Elevator, Lounge, Attendant) =====
        areaId = "east_mall_corridor";
        areaName = "The Final Arcade — 東モール回廊 (エレベーター)";
        props.push({ kind: "L3999_LOBBY_TILE", x: nx + 12.0, z: nz + 12.0, w: 24.0, d: 24.0 });
        props.push({ kind: "L3999_ELEVATOR", x: nx + 21.8, z: nz + 12.0, rotY: -Math.PI / 2, scope: "mall" });
        propColliders.push({ kind: "L3999_ELEVATOR", minX: nx + 20.6, maxX: nx + 23.0, minZ: nz + 10.6, maxZ: nz + 13.4, height: 3.1 });
        interactables.push({
          id: "l3999_mall_elevator_e",
          type: "PROP_INTERACT",
          triggerType: "LORE_HINT",
          label: "モール・エレベーター [1F〜49F] (Eキー)",
          x: nx + 20.0,
          z: nz + 12.0,
          lx: 6,
          lz: 4,
          context: { kind: "MALL_ELEVATOR" },
        });
        addLoungeWithColliders(12.0, 12.0, Math.PI);
        props.push({ kind: "L3999_ARCADE_ATTENDANT", x: nx + 16.4, z: nz + 15.8, rotY: -Math.PI * 0.75, role: "lobby" });
        propColliders.push({ kind: "L3999_ATTENDANT", minX: nx + 16.05, maxX: nx + 16.75, minZ: nz + 15.45, maxZ: nz + 16.15, height: 1.55 });
        for (const [lxPos, lzPos, tintHex] of [[8.0, 8.0, 0x5ceeff], [16.0, 12.0, 0xff6bd6], [8.0, 16.0, 0xb642ff]]) {
          lights.push({ x: nx + lxPos, y: h3999 - 0.05, z: nz + lzPos, rotY: 0, flickerPhase: 0, lightTint: tintHex });
        }
      } else {
        // ===== South Lobbies & Plaza (cz === 2): Secondary arrival lobbies & mall map =====
        areaId = cx === 0 ? "south_plaza" : "sub_lobby";
        areaName =
          cx === 0
            ? "The Final Arcade — サウスプラザ (案内所)"
            : cx === -1
              ? "The Final Arcade — サブロビー西 (到着地点 B)"
              : "The Final Arcade — サブロビー東 (到着地点 C)";
        props.push({ kind: "L3999_LOBBY_TILE", x: nx + 12.0, z: nz + 12.0, w: 24.0, d: 24.0 });
        addLoungeWithColliders(12.0, 10.6, Math.PI);
        props.push({ kind: "L3999_MEGACOLONY_BANNER", x: nx + (cx === 0 ? 4.8 : 12.0), z: nz + 23.56, rotY: Math.PI });
        if (cx === 0) {
          interactables.push({
            id: "l3999_nat_portal_seam",
            type: "PROP_INTERACT",
            triggerType: "LORE_HINT",
            label: "湿った紫の継ぎ目 [Neon Natatorium 境界] (Eキー / しゃがみ振り返り)",
            x: nx + 12.0,
            z: nz + 22.8,
            lx: 3,
            lz: 7,
            context: { kind: "NATATORIUM_PORTAL" },
          });
          props.push({ kind: "L3999_MALL_MAP_SIGN", x: nx + 12.0, z: nz + 16.6, rotY: Math.PI });
          propColliders.push({ kind: "L3999_MAP_SIGN", minX: nx + 11.3, maxX: nx + 12.7, minZ: nz + 16.4, maxZ: nz + 16.8, height: 2.2 });
          props.push({ kind: "L3999_VENDING_AW", x: nx + 7.2, z: nz + 22.0, rotY: Math.PI });
          propColliders.push({ kind: "L3999_VENDING_AW", minX: nx + 6.6, maxX: nx + 7.8, minZ: nz + 21.5, maxZ: nz + 22.5, height: 2.1 });
          interactables.push({
            id: "l3999_vending_south",
            type: "PROP_INTERACT",
            triggerType: "LORE_HINT",
            label: "自販機 [Almond Water 投入口] (Eキー)",
            x: nx + 7.2,
            z: nz + 21.0,
            lx: 2,
            lz: 7,
            context: { kind: "VENDING_SNACK" },
          });
        } else {
          interactables.push({
            id: `l3999_sub_lobby_door_${cx}`,
            type: "EXIT_DOOR",
            triggerType: "EXIT_DOOR",
            label: "サブロビー回転扉 [Level 4 へ] (Eキー)",
            x: nx + 12.0,
            z: nz + 22.2,
            lx: 3,
            lz: 7,
            context: { targetLevelId: "level_4", portalStyle: "revolving_door", rotY: Math.PI },
          });
          propColliders.push({ kind: "L3999_REVOLVING_DOOR", minX: nx + 11.35, maxX: nx + 12.65, minZ: nz + 21.55, maxZ: nz + 22.85, height: 2.5 });
        }
        for (const [lxPos, lzPos, tintHex] of [[8.0, 9.0, 0x5ceeff], [16.0, 14.0, 0xd13bf7]]) {
          lights.push({ x: nx + lxPos, y: h3999 - 0.05, z: nz + lzPos, rotY: 0, flickerPhase: 0, lightTint: tintHex });
        }
      }
    }
  }

  const walls = prebuiltWalls || extractChunkWalls(grid, wallStyles, cx, cz, levelData, zoneTag);

  return {
    key: chunkKey(levelId, cx, cz),
    levelId,
    cx,
    cz,
    worldSeed: seedNum,
    shiftEpoch: epoch,
    l1FloorNumber: levelId === "level_1" ? l1Floor : null,
    zoneTag,
    areaId,
    areaName,
    isSkyVoid,
    chunkHash,
    mazeMeta,
    grid,
    walls,
    propColliders,
    subZones,
    lights,
    interactables,
    props,
  };
}

/**
 * Manages active chunks within loadRadius, evicts chunks beyond unloadRadius,
 * and filters collision lookups to nearby chunk bounding boxes.
 */
export class ChunkManager {
  constructor({
    levelId = "level_0",
    worldSeed = 1999,
    loadRadius = 2,
    unloadRadius = 3,
    enableNonEuclidean = false,
    l1FloorNumber = 2,
    onChunkLoad = null,
    onChunkUnload = null,
    onChunkReload = null,
  } = {}) {
    this.levelId = levelId;
    this.worldSeed = Number(worldSeed) || 1999;
    this.loadRadius = loadRadius;
    this.unloadRadius = Math.max(unloadRadius, loadRadius);
    this.enableNonEuclidean = Boolean(enableNonEuclidean);
    this.l1FloorNumber = Math.max(1, Math.min(2000, Math.trunc(Number(l1FloorNumber) || 2)));
    this.onChunkLoad = onChunkLoad;
    this.onChunkUnload = onChunkUnload;
    this.onChunkReload = onChunkReload;
    this.chunks = new Map();
    this.chunkShiftEpochs = new Map();
    this.visitedChunks = new Set();
    this.nonEuclideanShiftCount = 0;
  }

  worldToChunk(x, z) {
    return {
      cx: Math.floor(x / CHUNK_WORLD_SIZE),
      cz: Math.floor(z / CHUNK_WORLD_SIZE),
    };
  }

  update(playerX, playerZ) {
    const { cx: pcx, cz: pcz } = this.worldToChunk(playerX, playerZ);
    this.visitedChunks.add(chunkKey(this.levelId, pcx, pcz));
    const loadedKeys = [];
    const unloadedKeys = [];

    for (let dz = -this.loadRadius; dz <= this.loadRadius; dz += 1) {
      for (let dx = -this.loadRadius; dx <= this.loadRadius; dx += 1) {
        const cx = pcx + dx;
        const cz = pcz + dz;
        const key = chunkKey(this.levelId, cx, cz);
        if (!this.chunks.has(key)) {
          const epoch =
            this.levelId === "level_0" && this.enableNonEuclidean
              ? (this.chunkShiftEpochs.get(key) || 0)
              : 0;
          const chunkData = generateChunkData(
            this.levelId,
            cx,
            cz,
            this.worldSeed,
            epoch,
            this.levelId === "level_1" ? this.l1FloorNumber : null
          );
          this.chunks.set(key, chunkData);
          loadedKeys.push(key);
          if (typeof this.onChunkLoad === "function") {
            this.onChunkLoad(chunkData);
          }
        }
      }
    }

    for (const [key, chunkData] of this.chunks.entries()) {
      const dist = Math.max(
        Math.abs(chunkData.cx - pcx),
        Math.abs(chunkData.cz - pcz)
      );
      if (dist > this.unloadRadius || chunkData.levelId !== this.levelId) {
        if (
          this.enableNonEuclidean &&
          this.levelId === "level_0" &&
          chunkData.levelId === "level_0" &&
          this.visitedChunks.has(key)
        ) {
          this.chunkShiftEpochs.set(key, (this.chunkShiftEpochs.get(key) || 0) + 1);
        }
        this.chunks.delete(key);
        unloadedKeys.push(key);
        if (typeof this.onChunkUnload === "function") {
          this.onChunkUnload(chunkData);
        }
      }
    }

    return {
      pcx,
      pcz,
      loadedKeys,
      unloadedKeys,
      activeCount: this.chunks.size,
    };
  }

  ensureChunkLoaded(wx, wz) {
    const { cx, cz } = this.worldToChunk(wx, wz);
    const key = chunkKey(this.levelId, cx, cz);
    if (this.chunks.has(key)) return this.chunks.get(key);
    const epoch = this.chunkShiftEpochs.get(key) || 0;
    const chunkData = generateChunkData(
      this.levelId,
      cx,
      cz,
      this.worldSeed,
      epoch,
      this.levelId === "level_1" ? this.l1FloorNumber : null
    );
    this.chunks.set(key, chunkData);
    if (typeof this.onChunkLoad === "function") {
      this.onChunkLoad(chunkData);
    }
    return chunkData;
  }

  /**
   * Zero-cost out-of-sight non-Euclidean topology shifter for Level 37 & Level 0.
   * Strictly exempts canonical spawn/portal anchor chunks (0,0), (1,0), (0,1), (-1,0)
   * and never modifies any chunk inside the player's gaze cone or closer than 4.0m.
   */
  tryNonEuclideanShift(playerX, playerZ, forwardX, forwardZ, opts = {}) {
    const emptyRes = { shifted: false, mode: null, chunkKey: null, shiftEpoch: 0, changedCells: [] };
    const lv = this.levelId;
    if (lv !== "level_0" && lv !== "level_37") return emptyRes;

    const fLen = Math.hypot(forwardX, forwardZ) || 1;
    const fx = forwardX / fLen;
    const fz = forwardZ / fLen;
    const isPointVisible = typeof opts.isPointVisible === "function" ? opts.isPointVisible : null;
    const { cx: pcx, cz: pcz } = this.worldToChunk(playerX, playerZ);

    const isFixedL37Chunk = (cx, cz) =>
      (cx === 0 && cz === 0) || (cx === 1 && cz === 0) || (cx === 0 && cz === 1) || (cx === -1 && cz === 0);

    const isSampleRear = (px, pz, maxDot) => {
      const dx = px - playerX;
      const dz = pz - playerZ;
      const d = Math.hypot(dx, dz) || 1;
      if ((dx / d) * fx + (dz / d) * fz >= maxDot) return false;
      if (isPointVisible && isPointVisible(px, pz)) return false;
      return true;
    };

    const rearCandidates = [];
    for (const chunk of this.chunks.values()) {
      if (chunk.levelId !== lv || !this.visitedChunks.has(chunk.key)) continue;
      if (lv === "level_37" && isFixedL37Chunk(chunk.cx, chunk.cz)) continue;
      if (Math.max(Math.abs(chunk.cx - pcx), Math.abs(chunk.cz - pcz)) !== 1) continue;
      const centerDistSq =
        (chunk.cx * CHUNK_WORLD_SIZE + 12 - playerX) ** 2 +
        (chunk.cz * CHUNK_WORLD_SIZE + 12 - playerZ) ** 2;
      rearCandidates.push({ chunk, epoch: chunk.shiftEpoch || 0, centerDistSq });
    }
    rearCandidates.sort((a, b) => a.epoch - b.epoch || a.centerDistSq - b.centerDistSq);

    for (const { chunk } of rearCandidates) {
      const minX = chunk.cx * CHUNK_WORLD_SIZE;
      const maxX = minX + CHUNK_WORLD_SIZE;
      const minZ = chunk.cz * CHUNK_WORLD_SIZE;
      const maxZ = minZ + CHUNK_WORLD_SIZE;
      const nearX = Math.max(minX, Math.min(playerX, maxX));
      const nearZ = Math.max(minZ, Math.min(playerZ, maxZ));
      if (Math.hypot(playerX - nearX, playerZ - nearZ) < 4.0) continue;

      const midX = (minX + maxX) * 0.5;
      const midZ = (minZ + maxZ) * 0.5;
      const rearPts = [
        [minX, minZ],
        [maxX, minZ],
        [minX, maxZ],
        [maxX, maxZ],
        [midX, midZ],
      ];
      if (!rearPts.every(([px, pz]) => isSampleRear(px, pz, -0.25))) continue;
      if (isPointVisible) {
        const edgePts = [[midX, minZ], [midX, maxZ], [minX, midZ], [maxX, midZ]];
        if (edgePts.some(([px, pz]) => isPointVisible(px, pz))) continue;
      }

      const nextEpoch = (this.chunkShiftEpochs.get(chunk.key) || 0) + 1;
      this.chunkShiftEpochs.set(chunk.key, nextEpoch);
      const nextChunk = generateChunkData(lv, chunk.cx, chunk.cz, this.worldSeed, nextEpoch);
      this.chunks.set(chunk.key, nextChunk);
      this.nonEuclideanShiftCount += 1;
      if (typeof this.onChunkReload === "function") {
        this.onChunkReload(nextChunk, chunk);
      }
      return {
        shifted: true,
        mode: "rear_chunk",
        chunkKey: chunk.key,
        shiftEpoch: nextEpoch,
        changedCells: [],
      };
    }

    return emptyRes;
  }

  tryL37NonEuclideanShift(playerX, playerZ, forwardX, forwardZ, opts = {}) {
    if (this.levelId !== "level_37") {
      return { shifted: false, mode: null, chunkKey: null, shiftEpoch: 0, changedCells: [] };
    }
    return this.tryNonEuclideanShift(playerX, playerZ, forwardX, forwardZ, opts);
  }

  /**
   * Resolve circle-vs-AABB collision across nearby chunk AABBs within radius + 1.6m
   * (walls + propColliders), respecting vertical feetY clearance for jumpable obstacles.
   * Performs 2 separation passes for crisp corner sliding.
   */
  resolveCollision(x, z, radius = 0.42, feetY = 0) {
    let px = x;
    let pz = z;
    let collided = false;
    const hitCellTypes = [];
    let nearbyGlitchWall = null;

    const { cx: pcx, cz: pcz } = this.worldToChunk(px, pz);
    const chunkReach = radius + 1.6;
    const candidateWalls = [];
    for (let dz = -1; dz <= 1; dz += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const cx = pcx + dx;
        const cz = pcz + dz;
        const cMinX = cx * CHUNK_WORLD_SIZE;
        const cMaxX = cMinX + CHUNK_WORLD_SIZE;
        const cMinZ = cz * CHUNK_WORLD_SIZE;
        const cMaxZ = cMinZ + CHUNK_WORLD_SIZE;
        const nearX = Math.max(cMinX, Math.min(px, cMaxX));
        const nearZ = Math.max(cMinZ, Math.min(pz, cMaxZ));
        if (Math.hypot(px - nearX, pz - nearZ) > chunkReach) continue;

        const chunk = this.chunks.get(chunkKey(this.levelId, cx, cz));
        if (chunk) {
          for (const w of chunk.walls) {
            const botY = w.minY ?? 0;
            const topY = botY + (w.height ?? 99);
            if (feetY < topY - 0.06 && feetY + 1.65 > botY + 0.06) {
              candidateWalls.push(w);
            }
          }
          if (chunk.propColliders) {
            for (const pc of chunk.propColliders) {
              const botY = pc.minY ?? 0;
              const topY = botY + (pc.height ?? 99);
              if (feetY < topY - 0.06 && feetY + 1.65 > botY + 0.06) {
                candidateWalls.push(pc);
              }
            }
          }
        }
      }
    }

    for (let pass = 0; pass < 2; pass += 1) {
      const TWO_PI = Math.PI * 2;
      const pushFromPoint = (qx, qz, tag) => {
        const dx = px - qx;
        const dz = pz - qz;
        const distSq = dx * dx + dz * dz;
        if (distSq < radius * radius) {
          collided = true;
          if (!hitCellTypes.includes(tag)) hitCellTypes.push(tag);
          if (distSq > 1e-10) {
            const dist = Math.sqrt(distSq);
            px += (dx / dist) * (radius - dist);
            pz += (dz / dist) * (radius - dist);
          } else {
            px += radius;
          }
        }
      };
      const pushFromSegment = (ax, az, bx, bz, tag) => {
        const vx = bx - ax;
        const vz = bz - az;
        const lenSq = vx * vx + vz * vz;
        const t = lenSq > 1e-10 ? Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / lenSq)) : 0;
        pushFromPoint(ax + vx * t, az + vz * t, tag);
      };

      for (const wall of candidateWalls) {
        if (wall.shape === "cylinder") {
          const dx = px - wall.cx;
          const dz = pz - wall.cz;
          const minDist = wall.r + radius;
          const distSq = dx * dx + dz * dz;
          if (distSq < minDist * minDist) {
            collided = true;
            const tag = wall.kind || "CYLINDER";
            if (!hitCellTypes.includes(tag)) hitCellTypes.push(tag);
            const dist = Math.sqrt(distSq);
            if (dist > 1e-6) {
              px = wall.cx + (dx / dist) * minDist;
              pz = wall.cz + (dz / dist) * minDist;
            } else {
              px = wall.cx + minDist;
            }
          }
          continue;
        }
        if (wall.shape === "arc") {
          const tag = wall.kind || "ARC_WALL";
          const dx = px - wall.cx;
          const dz = pz - wall.cz;
          const r = Math.hypot(dx, dz);
          const span = wall.endAng - wall.startAng;
          const ang = Math.atan2(dz, dx);
          const rel = (((ang - wall.startAng) % TWO_PI) + TWO_PI) % TWO_PI;
          if (rel <= span) {
            // Radially within curved arc span: exact smooth radial pushout (zero staircase bumps!)
            if (r > wall.innerR - radius && r < wall.outerR + radius) {
              collided = true;
              if (!hitCellTypes.includes(tag)) hitCellTypes.push(tag);
              const midR = (wall.innerR + wall.outerR) * 0.5;
              const targetR = r < midR ? Math.max(0, wall.innerR - radius) : wall.outerR + radius;
              const nx = r > 1e-6 ? dx / r : Math.cos(wall.startAng + span * 0.5);
              const nz = r > 1e-6 ? dz / r : Math.sin(wall.startAng + span * 0.5);
              px = wall.cx + nx * targetR;
              pz = wall.cz + nz * targetR;
            }
          } else {
            // Outside angular span: exact circle-vs-radial-end-cap segment pushout
            const c0 = Math.cos(wall.startAng);
            const s0 = Math.sin(wall.startAng);
            const c1 = Math.cos(wall.endAng);
            const s1 = Math.sin(wall.endAng);
            pushFromSegment(wall.cx + c0 * wall.innerR, wall.cz + s0 * wall.innerR, wall.cx + c0 * wall.outerR, wall.cz + s0 * wall.outerR, tag);
            pushFromSegment(wall.cx + c1 * wall.innerR, wall.cz + s1 * wall.innerR, wall.cx + c1 * wall.outerR, wall.cz + s1 * wall.outerR, tag);
          }
          continue;
        }
        if (wall.shape === "obb") {
          const tag = wall.kind || "OBB_WALL";
          const cosR = Math.cos(wall.rotY || 0);
          const sinR = Math.sin(wall.rotY || 0);
          const rx = px - wall.cx;
          const rz = pz - wall.cz;
          // World -> local (rotate by -rotY matching Three.js Y-axis rotation: +X=(cos,-sin), +Z=(sin,cos))
          const lx = rx * cosR - rz * sinR;
          const lz = rx * sinR + rz * cosR;
          const clx = Math.max(-wall.hw, Math.min(lx, wall.hw));
          const clz = Math.max(-wall.hd, Math.min(lz, wall.hd));
          let dlx = lx - clx;
          let dlz = lz - clz;
          const dSq = dlx * dlx + dlz * dlz;
          if (dSq < radius * radius) {
            collided = true;
            if (!hitCellTypes.includes(tag)) hitCellTypes.push(tag);
            let nlx = lx;
            let nlz = lz;
            if (dSq > 1e-10) {
              const d = Math.sqrt(dSq);
              nlx = clx + (dlx / d) * radius;
              nlz = clz + (dlz / d) * radius;
            } else {
              const penX = wall.hw - Math.abs(lx);
              const penZ = wall.hd - Math.abs(lz);
              if (penX < penZ) nlx = (lx >= 0 ? 1 : -1) * (wall.hw + radius);
              else nlz = (lz >= 0 ? 1 : -1) * (wall.hd + radius);
            }
            // Local -> world (rotate by +rotY)
            px = wall.cx + nlx * cosR + nlz * sinR;
            pz = wall.cz - nlx * sinR + nlz * cosR;
          }
          continue;
        }
        const closestX = Math.max(wall.minX, Math.min(px, wall.maxX));
        const closestZ = Math.max(wall.minZ, Math.min(pz, wall.maxZ));
        const dx = px - closestX;
        const dz = pz - closestZ;
        const distSq = dx * dx + dz * dz;

        if (
          (wall.cellType === CELL_TYPES.GLITCH_WALL ||
            wall.cellType === CELL_TYPES.OUTLET_WALL) &&
          distSq <= 1.55 * 1.55
        ) {
          nearbyGlitchWall = wall;
        }

        if (distSq < radius * radius) {
          collided = true;
          const tag = wall.cellType || wall.kind || "PROP";
          if (!hitCellTypes.includes(tag)) {
            hitCellTypes.push(tag);
          }
          if (distSq > 1e-10) {
            const dist = Math.sqrt(distSq);
            const overlap = radius - dist;
            px += (dx / dist) * overlap;
            pz += (dz / dist) * overlap;
          } else {
            const dLeft = px - wall.minX;
            const dRight = wall.maxX - px;
            const dTop = pz - wall.minZ;
            const dBottom = wall.maxZ - pz;
            const m = Math.min(dLeft, dRight, dTop, dBottom);
            if (m === dLeft) px = wall.minX - radius;
            else if (m === dRight) px = wall.maxX + radius;
            else if (m === dTop) pz = wall.minZ - radius;
            else pz = wall.maxZ + radius;
          }
        }
      }
    }

    return {
      x: px,
      z: pz,
      collided,
      hitCellTypes,
      nearbyGlitchWall,
    };
  }

  findNearestInteractable(x, z, maxDist = 2.9, feetY = null) {
    const { cx: pcx, cz: pcz } = this.worldToChunk(x, z);
    let best = null;
    let bestDist = maxDist;

    for (let dz = -1; dz <= 1; dz += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const chunk = this.chunks.get(chunkKey(this.levelId, pcx + dx, pcz + dz));
        if (!chunk) continue;
        for (const item of chunk.interactables) {
          if (feetY !== null) {
            const itemY = item.y ?? 0;
            if (Math.abs(itemY - feetY) > 1.8) continue;
          }
          const d = Math.hypot(item.x - x, item.z - z);
          if (d <= bestDist) {
            bestDist = d;
            best = { ...item, distance: d };
          }
        }
      }
    }
    return best;
  }

  reset(newLevelId, newWorldSeed = this.worldSeed, opts = {}) {
    const unloadedKeys = [];
    for (const [key, chunkData] of this.chunks.entries()) {
      unloadedKeys.push(key);
      if (typeof this.onChunkUnload === "function") {
        this.onChunkUnload(chunkData);
      }
    }
    this.chunks.clear();
    this.chunkShiftEpochs.clear();
    this.visitedChunks.clear();
    this.nonEuclideanShiftCount = 0;
    this.levelId = newLevelId;
    this.worldSeed = Number(newWorldSeed) || 1999;
    if (opts && opts.l1FloorNumber != null) {
      this.l1FloorNumber = Math.max(1, Math.min(2000, Math.trunc(Number(opts.l1FloorNumber) || 2)));
    }
    return unloadedKeys;
  }
}

/**
 * Returns candidate URLs for loading textures from either root-served or
 * src-served HTTP servers, before falling back to procedural Canvas textures.
 */
export function resolveTextureCandidates(levelId, slot) {
  const levelData = getLevelData(levelId);
  const spec = levelData.textures?.[slot];
  if (!spec) return [];
  const candidates = [];
  if (spec.bundledPath) candidates.push(spec.bundledPath);
  if (spec.datasetPath) candidates.push(`../${spec.datasetPath}`);
  return candidates;
}

/**
 * Generates high-contrast procedural fallback textures when offline or under
 * file:// origin restrictions. Returns null safely in non-DOM (Node.js) mode.
 */
export function createProceduralTextureCanvas(
  style,
  width = 256,
  height = 256,
  seed = 1337
) {
  if (typeof document === "undefined") {
    return null;
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  const rng = createMulberry32(seed);

  if (style === "level0_wallpaper") {
    ctx.fillStyle = "#c9b465";
    ctx.fillRect(0, 0, width, height);
    for (let x = 0; x < width; x += 32) {
      ctx.fillStyle = x % 64 === 0 ? "rgba(155, 134, 58, 0.35)" : "rgba(220, 200, 120, 0.22)";
      ctx.fillRect(x, 0, 14, height);
      ctx.strokeStyle = "rgba(128, 108, 42, 0.45)";
      ctx.lineWidth = 2;
      for (let y = 16; y < height; y += 32) {
        ctx.beginPath();
        ctx.moveTo(x + 8, y + 8);
        ctx.lineTo(x + 16, y);
        ctx.lineTo(x + 24, y + 8);
        ctx.stroke();
      }
    }
    const grad = ctx.createLinearGradient(0, height * 0.72, 0, height);
    grad.addColorStop(0, "rgba(70, 56, 24, 0)");
    grad.addColorStop(1, "rgba(65, 52, 20, 0.45)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, height * 0.72, width, height * 0.28);
  } else if (style === "level0_carpet") {
    ctx.fillStyle = "#8a7846";
    ctx.fillRect(0, 0, width, height);
    for (let i = 0; i < 3200; i += 1) {
      const x = Math.floor(rng() * width);
      const y = Math.floor(rng() * height);
      ctx.fillStyle = rng() > 0.5 ? "rgba(108,92,48,0.45)" : "rgba(62,53,26,0.4)";
      ctx.fillRect(x, y, 2, 2);
    }
  } else if (style === "level0_ceiling") {
    ctx.fillStyle = "#d9d2b0";
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = "#8e886c";
    ctx.lineWidth = 3;
    for (let i = 0; i <= width; i += 64) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, height);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(width, i);
      ctx.stroke();
    }
  } else if (style === "manila_wallpaper") {
    ctx.fillStyle = "#c49b5c";
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = "rgba(110, 74, 30, 0.35)";
    ctx.lineWidth = 2;
    for (let y = 0; y < height; y += 32) {
      for (let x = 0; x < width; x += 32) {
        ctx.strokeRect(x + 4, y + 4, 24, 24);
      }
    }
  } else if (style === "level1_concrete") {
    ctx.fillStyle = "#6e7378";
    ctx.fillRect(0, 0, width, height);
    for (let i = 0; i < 2400; i += 1) {
      ctx.fillStyle = rng() > 0.5 ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.09)";
      ctx.fillRect(rng() * width, rng() * height, 3, 3);
    }
    ctx.strokeStyle = "rgba(35,38,42,0.7)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(20, 40);
    ctx.lineTo(95, 110);
    ctx.lineTo(130, 195);
    ctx.stroke();
    ctx.fillStyle = "rgba(214, 165, 36, 0.55)";
    ctx.fillRect(0, height - 28, width, 10);
  } else if (style === "level1_asphalt") {
    ctx.fillStyle = "#484c52";
    ctx.fillRect(0, 0, width, height);
    for (let i = 0; i < 2500; i += 1) {
      ctx.fillStyle = rng() > 0.5 ? "rgba(255,255,255,0.05)" : "rgba(0,0,0,0.12)";
      ctx.fillRect(rng() * width, rng() * height, 2, 2);
    }
  } else if (style === "hub_tunnel") {
    ctx.fillStyle = "#5c4a3d";
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = "rgba(30,22,18,0.55)";
    ctx.lineWidth = 2;
    for (let y = 0; y < height; y += 24) {
      const offset = (y / 24) % 2 === 0 ? 0 : 24;
      for (let x = -24; x < width; x += 48) {
        ctx.strokeRect(x + offset, y, 48, 24);
      }
    }
  } else if (style === "hub_road") {
    ctx.fillStyle = "#343638";
    ctx.fillRect(0, 0, width, height);
    for (let i = 0; i < 3200; i += 1) {
      ctx.fillStyle = rng() > 0.45 ? "rgba(215,215,210,0.08)" : "rgba(0,0,0,0.22)";
      ctx.fillRect(rng() * width, rng() * height, 2, 2);
    }
  } else if (style === "hub_door") {
    ctx.fillStyle = "#6c737d";
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = "#b8963e";
    ctx.lineWidth = 6;
    ctx.strokeRect(10, 10, width - 20, height - 20);
  } else if (style === "level2_rust_pipe" || style === "level2_floor") {
    ctx.fillStyle = style === "level2_floor" ? "#3b3531" : "#4f3c31";
    ctx.fillRect(0, 0, width, height);
    for (let y = 24; y < height; y += 56) {
      ctx.fillStyle = "#6e3d22";
      ctx.fillRect(0, y, width, 18);
      ctx.fillStyle = "rgba(255,200,150,0.16)";
      ctx.fillRect(0, y + 3, width, 4);
    }
  } else if (style === "level3_brick" || style === "level3_floor") {
    ctx.fillStyle = style === "level3_floor" ? "#353330" : "#5e4338";
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = "rgba(24,18,14,0.6)";
    ctx.lineWidth = 2;
    for (let y = 0; y < height; y += 32) {
      ctx.strokeRect(0, y, width, 32);
    }
  } else if (style === "level4_wall" || style === "level4_carpet" || style === "level4_ceiling") {
    if (style === "level4_ceiling") {
      ctx.fillStyle = "#e0e3e1";
      ctx.fillRect(0, 0, width, height);
      ctx.strokeStyle = "#adb3b1";
      ctx.lineWidth = 3;
      for (let i = 0; i <= width; i += 64) {
        ctx.beginPath();
        ctx.moveTo(i, 0);
        ctx.lineTo(i, height);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, i);
        ctx.lineTo(width, i);
        ctx.stroke();
      }
    } else if (style === "level4_carpet") {
      ctx.fillStyle = "#565a66";
      ctx.fillRect(0, 0, width, height);
      for (let i = 0; i < 2000; i += 1) {
        const x = Math.floor(rng() * width);
        const y = Math.floor(rng() * height);
        ctx.fillStyle = rng() > 0.5 ? "rgba(110,114,128,0.28)" : "rgba(48,50,60,0.3)";
        ctx.fillRect(x, y, 2, 2);
      }
    } else {
      ctx.fillStyle = "#d5dad7";
      ctx.fillRect(0, 0, width, height);
      ctx.strokeStyle = "rgba(120,126,124,0.14)";
      ctx.strokeRect(4, 4, width - 8, height - 8);
    }
  } else if (style === "level11_facade" || style === "level11_road") {
    ctx.fillStyle = style === "level11_road" ? "#383b40" : "#788088";
    ctx.fillRect(0, 0, width, height);
    if (style === "level11_facade") {
      ctx.fillStyle = "#2b323a";
      for (let y = 16; y < height; y += 48) {
        for (let x = 16; x < width; x += 48) {
          ctx.fillRect(x, y, 26, 28);
        }
      }
    }
  } else if (style === "level37_ceiling") {
    ctx.fillStyle = "#e3ece8";
    ctx.fillRect(0, 0, width, height);
    for (let i = 0; i < 600; i += 1) {
      ctx.fillStyle = `rgba(180,198,192,${0.03 + rng() * 0.04})`;
      ctx.fillRect(rng() * width, rng() * height, 4 + rng() * 8, 4 + rng() * 8);
    }
  } else if (style === "level37_tile" || style === "level37_water") {
    ctx.fillStyle = style === "level37_water" ? "#2bb59e" : "#eef4f2";
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = style === "level37_water" ? "rgba(18,75,68,0.5)" : "rgba(110,126,124,0.45)";
    ctx.lineWidth = 2;
    for (let i = 0; i <= width; i += 16) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, height);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(width, i);
      ctx.stroke();
    }
  } else if (style === "level178e_shoji" || style === "level178e_tatami" || style === "level178e_cedar") {
    ctx.fillStyle = style === "level178e_tatami" ? "#9ba86c" : style === "level178e_cedar" ? "#6e472b" : "#efe5cf";
    ctx.fillRect(0, 0, width, height);
    if (style === "level178e_shoji") {
      ctx.strokeStyle = "#4d311d";
      ctx.lineWidth = 4;
      for (let i = 0; i <= width; i += 32) {
        ctx.strokeRect(i, 0, 32, height);
      }
    }
  } else if (style === "level3999_wall" || style === "level3999_marble") {
    ctx.fillStyle = style === "level3999_marble" ? "#ddd4eb" : "#281c45";
    ctx.fillRect(0, 0, width, height);
    if (style === "level3999_wall") {
      ctx.fillStyle = "#64e8f7";
      ctx.fillRect(0, 48, width, 6);
      ctx.fillStyle = "#d13bf7";
      ctx.fillRect(0, height - 54, width, 6);
    }
  } else if (style === "level188_wall") {
    ctx.fillStyle = "#d4d7da";
    ctx.fillRect(0, 0, width, height);
    for (let i = 0; i < 1200; i += 1) {
      const x = Math.floor(rng() * width);
      const y = Math.floor(rng() * height);
      ctx.fillStyle = rng() > 0.5 ? "rgba(255,255,255,0.09)" : "rgba(120,126,132,0.09)";
      ctx.fillRect(x, y, 2, 2);
    }
    ctx.strokeStyle = "rgba(140, 146, 152, 0.45)";
    ctx.lineWidth = 2;
    for (let y = 0; y <= height; y += 64) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
    for (let x = 0; x <= width; x += 128) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
  } else if (style === "level188_floor") {
    ctx.fillStyle = "#9aa0a6";
    ctx.fillRect(0, 0, width, height);
    for (let y = 0; y < height; y += 32) {
      for (let x = 0; x < width; x += 32) {
        const shade = 148 + Math.floor(rng() * 16);
        ctx.fillStyle = `rgb(${shade}, ${shade + 3}, ${shade + 6})`;
        ctx.fillRect(x + 1, y + 1, 30, 30);
      }
    }
    ctx.strokeStyle = "#70757b";
    ctx.lineWidth = 2;
    for (let i = 0; i <= width; i += 32) {
      ctx.strokeRect(i, 0, 32, height);
      ctx.strokeRect(0, i, width, 32);
    }
  } else if (style === "level188_ceiling") {
    ctx.fillStyle = "#d8dce0";
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = "#acb2b8";
    ctx.lineWidth = 3;
    for (let i = 0; i <= width; i += 64) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, height);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(width, i);
      ctx.stroke();
    }
  } else if (style === "level188_turf") {
    ctx.fillStyle = "#4d7438";
    ctx.fillRect(0, 0, width, height);
    for (let i = 0; i < 2600; i += 1) {
      const x = Math.floor(rng() * width);
      const y = Math.floor(rng() * height);
      ctx.fillStyle = rng() > 0.5 ? "rgba(96, 138, 70, 0.45)" : "rgba(52, 82, 36, 0.45)";
      ctx.fillRect(x, y, 2, 3);
    }
  } else if (style === "level188_wood_deck") {
    ctx.fillStyle = "#7d5c40";
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = "#543c28";
    ctx.lineWidth = 2;
    for (let y = 0; y < height; y += 32) {
      ctx.fillStyle = y % 64 === 0 ? "rgba(140, 105, 75, 0.25)" : "rgba(90, 64, 42, 0.2)";
      ctx.fillRect(0, y, width, 30);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
  } else if (style === "level188_carpet") {
    ctx.fillStyle = "#525b66";
    ctx.fillRect(0, 0, width, height);
    for (let i = 0; i < 2200; i += 1) {
      const x = Math.floor(rng() * width);
      const y = Math.floor(rng() * height);
      ctx.fillStyle = rng() > 0.5 ? "rgba(105, 115, 128, 0.32)" : "rgba(54, 62, 72, 0.35)";
      ctx.fillRect(x, y, 2, 2);
    }
  } else if (
    style === "level188_window" ||
    style === "level188_window_warm" ||
    style === "level188_window_cool" ||
    style === "level188_window_silhouette"
  ) {
    ctx.fillStyle =
      style === "level188_window_warm"
        ? "#e7be7c"
        : style === "level188_window_cool"
        ? "#b9d4ea"
        : style === "level188_window_silhouette"
        ? "#c7c0b0"
        : "#2d343c";
    ctx.fillRect(0, 0, width, height);
    if (style === "level188_window_silhouette") {
      ctx.fillStyle = "#161a1e";
      ctx.beginPath();
      ctx.arc(width * 0.5, height * 0.42, width * 0.08, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillRect(width * 0.42, height * 0.5, width * 0.16, height * 0.38);
    }
    ctx.strokeStyle = "#484f56";
    ctx.lineWidth = 8;
    ctx.strokeRect(4, 4, width - 8, height - 8);
    ctx.beginPath();
    ctx.moveTo(width * 0.5, 0);
    ctx.lineTo(width * 0.5, height);
    ctx.stroke();
  } else {
    ctx.fillStyle = "#7a7052";
    ctx.fillRect(0, 0, width, height);
  }

  return canvas;
}
