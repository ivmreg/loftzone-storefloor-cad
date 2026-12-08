/**
 * Pure Headless StoreFloor Layout, Cut-List & Constraint Diagnostics Solver.
 * Zero DOM dependencies — runs identically in browser ES modules and Node.js.
 */

import { DEFAULT_CONFIG, mergeConfig } from './config.js';
import {
  EPS,
  clamp,
  rectToPolygon,
  polygonArea,
  polygonBBox,
  polygonCentroid,
  pointInPolygon,
  ensureCCW,
  expandConvexPolygon,
  clipPolygonByConvex,
  subtractConvexFromPolygons,
  polygonIntersectsRect,
  rectIntersectsRect,
  pointToRectDistance,
  segmentDistanceToRect,
  decomposeRectilinearZonesToCells,
  extractPerimeterEdges,
  getHorizontalIntervalsAtY,
  subtractIntervals,
  evaluateRoofHeight,
  evaluateEffectiveCeilingHeight,
  getRoofRidgeInfo,
  getEavesExclusionRects,
  buildJoists,
  joistCoversY,
  expandDiagonals,
  computeDiagonalProjections,
  computeSkylightFrustum,
  computeHeadroomContours,
} from './engine.js';

function mergeSlotPiecesVerticalFirst(rawPieces) {
  if (!rawPieces || rawPieces.length <= 1) {
    return (rawPieces || []).map((p) => ({ ...p }));
  }
  const xsRaw = [];
  const ysRaw = [];
  for (const r of rawPieces) {
    xsRaw.push(r.x, r.x + r.w);
    ysRaw.push(r.y, r.y + r.h);
  }
  xsRaw.sort((a, b) => a - b);
  ysRaw.sort((a, b) => a - b);
  const dedupe = (arr) => {
    const out = [];
    for (const v of arr) {
      if (out.length === 0 || v - out[out.length - 1] > 0.1) out.push(v);
    }
    return out;
  };
  const xs = dedupe(xsRaw);
  const ys = dedupe(ysRaw);

  const cells = [];
  for (let i = 0; i < xs.length - 1; i++) {
    const x0 = xs[i];
    const x1 = xs[i + 1];
    const mx = (x0 + x1) * 0.5;
    for (let j = 0; j < ys.length - 1; j++) {
      const y0 = ys[j];
      const y1 = ys[j + 1];
      const my = (y0 + y1) * 0.5;
      if (rawPieces.some((r) => mx > r.x && mx < r.x + r.w && my > r.y && my < r.y + r.h)) {
        cells.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
      }
    }
  }

  // Merge vertically first (along board run Y) so obstacle cuts in adjacent columns don't slice full boards
  cells.sort((a, b) => (Math.abs(a.x - b.x) > 0.1 ? a.x - b.x : a.y - b.y));
  const vMerged = [];
  for (const c of cells) {
    const prev = vMerged[vMerged.length - 1];
    if (
      prev &&
      Math.abs(prev.x - c.x) <= 0.1 &&
      Math.abs(prev.w - c.w) <= 0.1 &&
      Math.abs(prev.y + prev.h - c.y) <= 0.1
    ) {
      prev.h += c.h;
    } else {
      vMerged.push({ ...c });
    }
  }

  vMerged.sort((a, b) => (Math.abs(a.y - b.y) > 0.1 ? a.y - b.y : a.x - b.x));
  const hMerged = [];
  for (const c of vMerged) {
    const prev = hMerged[hMerged.length - 1];
    if (
      prev &&
      Math.abs(prev.y - c.y) <= 0.1 &&
      Math.abs(prev.h - c.h) <= 0.1 &&
      Math.abs(prev.x + prev.w - c.x) <= 0.1
    ) {
      prev.w += c.w;
    } else {
      hMerged.push({ ...c });
    }
  }
  return hMerged;
}

function groupConnectedSlotRects(rects, minSharedEdge = 80) {
  if (!rects || rects.length <= 1) {
    return (rects || []).map((r) => [r]);
  }
  const n = rects.length;
  const visited = new Array(n).fill(false);
  const touches = (a, b) => {
    const touchV =
      (Math.abs(a.x + a.w - b.x) <= 0.5 || Math.abs(b.x + b.w - a.x) <= 0.5) &&
      Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) >= minSharedEdge;
    const touchH =
      (Math.abs(a.y + a.h - b.y) <= 0.5 || Math.abs(b.y + b.h - a.y) <= 0.5) &&
      Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) >= minSharedEdge;
    return touchV || touchH;
  };
  const components = [];
  for (let i = 0; i < n; i++) {
    if (visited[i]) continue;
    visited[i] = true;
    const queue = [i];
    const comp = [];
    while (queue.length > 0) {
      const idx = queue.shift();
      comp.push(rects[idx]);
      for (let j = 0; j < n; j++) {
        if (!visited[j] && touches(rects[idx], rects[j])) {
          visited[j] = true;
          queue.push(j);
        }
      }
    }
    components.push(comp);
  }
  return components;
}

/**
 * Normalizes deck zones with optional modular snapping along Y (600 mm P5 vs 610 mm P4)
 * when `system.alignLengthToBoardModule` is enabled.
 */
export function resolveDeckZones(project, boardSpec) {
  const zones = project.deckZones || [];
  const alignModule = project.system?.alignLengthToBoardModule !== false;
  if (!alignModule) return zones.map((z) => ({ ...z }));

  const spacingY = boardSpec.beamSpacingY;
  const snapLen = (len) => {
    const nHalf = Math.round(len / 600);
    if (nHalf >= 1 && Math.abs(len - nHalf * 600) <= 25) {
      return nHalf * spacingY;
    }
    return len;
  };

  return zones.map((z) => {
    if (z.enabled === false || z.isCutout || z.mode === 'cutout') {
      return { ...z };
    }
    if (Array.isArray(z.points) && z.points.length >= 3) {
      let minY = Infinity;
      for (const p of z.points) if (p.y < minY) minY = p.y;
      return {
        ...z,
        points: z.points.map((p) => ({
          x: p.x,
          y: minY + snapLen(p.y - minY),
        })),
      };
    }
    return {
      ...z,
      h: snapLen(z.h),
    };
  });
}

/**
 * 1D First-Fit Decreasing (FFD) bin-packing for cut Cross-Beam segments.
 */
export function packCutBeamsFFD(cutSegments, stockLen = 1200, kerfMm = 3) {
  const sorted = [...cutSegments]
    .filter((s) => s.length > 0)
    .sort((a, b) => b.length - a.length);

  const bins = [];
  for (const seg of sorted) {
    let placed = false;
    for (const bin of bins) {
      const needed = seg.length + (bin.cuts.length > 0 ? kerfMm : 0);
      if (bin.remaining >= needed - 1e-3) {
        bin.cuts.push({
          beamId: seg.id,
          rowId: seg.rowId,
          length: seg.length,
        });
        bin.remaining = Math.max(0, Math.round((bin.remaining - needed) * 10) / 10);
        placed = true;
        break;
      }
    }
    if (!placed) {
      if (seg.length <= stockLen + 1e-3) {
        bins.push({
          stockIndex: bins.length + 1,
          stockLength: stockLen,
          cuts: [{ beamId: seg.id, rowId: seg.rowId, length: seg.length }],
          remaining: Math.max(0, Math.round((stockLen - seg.length) * 10) / 10),
        });
      } else {
        // Longer than 1200 within 75 mm slide tolerance is still cut from / uses 1 whole beam
        bins.push({
          stockIndex: bins.length + 1,
          stockLength: stockLen,
          cuts: [{ beamId: seg.id, rowId: seg.rowId, length: seg.length }],
          remaining: 0,
        });
      }
    }
  }
  return bins;
}

/**
 * Checks whether a support footprint rectangle centered at (cx, y) clashes with
 * floor-level obstacles or openings.
 */
function checkSupportFootprintClearance(cx, y, halfW, halfL, floorObstacles, walls, joist) {
  const rect = {
    x: cx - halfW,
    y: y - halfL,
    w: halfW * 2,
    h: halfL * 2,
  };

  if (!joist) {
    return { ok: false, reason: 'No joist at coordinate', category: 'no-joist' };
  }
  if (!joist.isSound) {
    return {
      ok: false,
      reason: `Joist ${joist.id} (${joist.width}×${joist.depth} mm) is below LoftZone min spec (32×50 mm)`,
      category: 'unsound-joist',
    };
  }
  if (!joistCoversY(joist, y - halfL * 0.4, y + halfL * 0.4)) {
    return {
      ok: false,
      reason: `Joist ${joist.id} is interrupted by an opening at Y=${Math.round(y)} mm`,
      category: 'interrupted-joist',
    };
  }

  for (const obs of floorObstacles) {
    if (obs.polygon) {
      if (polygonIntersectsRect(obs.polygon, rect)) {
        return { ok: false, reason: obs.reason, category: obs.category, obstacleId: obs.id };
      }
    } else if (obs.rect) {
      if (rectIntersectsRect(obs.rect, rect, 0.5)) {
        return { ok: false, reason: obs.reason, category: obs.category, obstacleId: obs.id };
      }
    }
  }

  if (walls) {
    // Only consider outer loft wall collision if joist is strictly inside wall range
    // and footprint extends significantly outside [0, widthX]
    if (cx > 0.5 && cx - halfW < -1) {
      return {
        ok: false,
        reason: `Insufficient clearance (${Math.round(cx)} mm) from left wall at X=0`,
        category: 'wall',
      };
    }
    if (cx < walls.widthX - 0.5 && cx + halfW > walls.widthX + 1) {
      return {
        ok: false,
        reason: `Insufficient clearance (${Math.round(walls.widthX - cx)} mm) from right wall`,
        category: 'wall',
      };
    }
  }

  return { ok: true };
}

/**
 * Main deterministic solver pipeline.
 */
export function solveProject(project, configOverrides = {}) {
  const config = mergeConfig(configOverrides);
  const loft = project.loft || {};
  const system = project.system || {};
  const grid = project.grid || {};

  const boardType = system.boardType || 'superior_p4';
  const boardSpec = config.boards[boardType] || config.boards.superior_p4;
  const supportPreset = system.supportPreset || 'standard';
  const supportHeight = Number(
    system.supportHeight ?? config.supportPresets[supportPreset]?.supportHeight ?? 279
  );
  const boardThickness = boardSpec.thickness;
  const deckTop = supportHeight + boardThickness;
  const beamSpacingY = boardSpec.beamSpacingY;
  const beamWidth = config.crossBeam.width;
  const beamHalfWidth = beamWidth * 0.5;
  const beamMaxLen = config.crossBeam.length;
  const slideTol = config.crossBeam.slideToleranceMm;
  const notchClearance = Number(
    system.diagonalNotchClearanceMm ?? config.thresholds.diagonalNotchClearanceMm
  );

  const errors = [];
  const warnings = [];
  let diagIdx = 1;
  const pushError = (code, title, detail, x, y, relatedId = null) => {
    errors.push({ id: `err-${diagIdx++}`, severity: 'error', code, title, detail, x, y, relatedId });
  };
  const pushWarning = (code, title, detail, x, y, relatedId = null, extra = {}) => {
    warnings.push({
      id: `warn-${diagIdx++}`,
      severity: 'warning',
      code,
      title,
      detail,
      x,
      y,
      relatedId,
      ...extra,
    });
  };

  // 1. Joists & Openings
  const { joists, trimmers } = buildJoists(project, config);

  // Flag any custom uneven joists (dz != 0)
  const unevenJoists = joists.filter((j) => Math.abs(j.dz || 0) > 1);
  if (unevenJoists.length > 0) {
    pushWarning(
      'UNEVEN_JOISTS',
      `${unevenJoists.length} Uneven Joist(s) Detected`,
      `Joists ${unevenJoists.map((j) => `${j.id} (${j.dz > 0 ? '+' : ''}${j.dz} mm)`).join(', ')} differ from Z=0 datum. Span over proud joists or pack/shim low joists.`,
      unevenJoists[0].x,
      (loft.lengthY || 5600) * 0.5,
      unevenJoists[0].id
    );
  }

  // 2. Deck Geometry & Exclusion Zones
  const resolvedDeckZones = resolveDeckZones(project, boardSpec);
  const deckExclusions = [];
  const verticalNotchPenetrations = [];
  const hatch = project.hatch?.enabled !== false ? project.hatch : null;

  for (const ez of project.exclusionZones || []) {
    if (ez.enabled !== false && ez.w > EPS && ez.h > EPS) {
      if (ez.kind === 'riser' && ez.w <= 400 && ez.h <= 400) {
        verticalNotchPenetrations.push({
          id: ez.id,
          x: ez.x,
          y: ez.y,
          w: ez.w,
          h: ez.h,
          label: ez.label || 'Vertical Pipes',
        });
      } else {
        deckExclusions.push({
          id: ez.id,
          x: ez.x,
          y: ez.y,
          w: ez.w,
          h: ez.h,
          label: ez.label || 'Exclusion',
          kind: ez.kind || 'exclusion',
        });
      }
    }
  }

  if (hatch && hatch.autoCutout === true && hatch.w > EPS && hatch.h > EPS) {
    deckExclusions.push({
      id: 'hatch-cutout',
      x: hatch.x,
      y: hatch.y,
      w: hatch.w,
      h: hatch.h,
      label: 'Loft Hatch',
      isHatchCutout: true,
    });
  }

  for (const svc of project.services || []) {
    if (svc.enabled === false) continue;
    if (svc.type === 'riser') {
      const rw = svc.w ?? 180;
      const rh = svc.h ?? 180;
      if (rw > EPS && rh > EPS) {
        verticalNotchPenetrations.push({
          id: svc.id,
          x: svc.x ?? 0,
          y: svc.y ?? 0,
          w: rw,
          h: rh,
          label: svc.label || 'Vertical Riser',
        });
      }
    } else if (svc.type === 'pipe' && svc.blocksBeams === true) {
      const r = svc.radius ?? 45;
      const sx = Math.min(svc.x1 ?? svc.x ?? 0, svc.x2 ?? svc.x ?? 0) - r;
      const sy = Math.min(svc.y1 ?? svc.y ?? 0, svc.y2 ?? svc.y ?? 0) - r;
      const ex = Math.max(svc.x1 ?? svc.x ?? 0, svc.x2 ?? svc.x ?? 0) + r;
      const ey = Math.max(svc.y1 ?? svc.y ?? 0, svc.y2 ?? svc.y ?? 0) + r;
      deckExclusions.push({
        id: `svc-excl-${svc.id}`,
        x: sx,
        y: sy,
        w: Math.max(20, ex - sx),
        h: Math.max(20, ey - sy),
        label: svc.label || 'High Pipe',
        isServiceExclusion: true,
      });
    }
  }

  const deckCellsWithoutExisting = decomposeRectilinearZonesToCells(resolvedDeckZones, deckExclusions);
  const deckAreaWithoutExistingMm2 = deckCellsWithoutExisting.reduce((acc, c) => acc + c.w * c.h, 0);

  const existingFloorZones = (project.existingFloorZones || [])
    .filter((ef) => ef && ef.enabled !== false && ef.w > EPS && ef.h > EPS)
    .map((ef) => ({
      id: ef.id,
      name: ef.name || 'Existing Floor',
      x: Number(ef.x) || 0,
      y: Number(ef.y) || 0,
      w: Number(ef.w) || 0,
      h: Number(ef.h) || 0,
      heightMm: Number(ef.heightMm ?? 22),
      enabled: true,
    }));
  const existingBoundaryAdvisories = new Set();

  for (const ef of existingFloorZones) {
    deckExclusions.push({
      id: ef.id,
      x: ef.x,
      y: ef.y,
      w: ef.w,
      h: ef.h,
      label: ef.name,
      isExistingFloor: true,
    });
  }

  const deckCells = decomposeRectilinearZonesToCells(resolvedDeckZones, deckExclusions);
  const deckAreaMm2 = deckCells.reduce((acc, c) => acc + c.w * c.h, 0);
  const deckAreaM2 = deckAreaMm2 / 1e6;
  const existingFloorAreaM2 =
    Math.round((existingFloorZones.reduce((s, ef) => s + ef.w * ef.h, 0) / 1e6) * 1000) / 1000;
  const existingFloorSavedDeckM2 = Math.max(
    0,
    Math.round(((deckAreaWithoutExistingMm2 - deckAreaMm2) / 1e6) * 1000) / 1000
  );

  let deckMinX = Infinity;
  let deckMinY = Infinity;
  let deckMaxX = -Infinity;
  let deckMaxY = -Infinity;
  for (const c of deckCells) {
    if (c.x < deckMinX) deckMinX = c.x;
    if (c.y < deckMinY) deckMinY = c.y;
    if (c.x + c.w > deckMaxX) deckMaxX = c.x + c.w;
    if (c.y + c.h > deckMaxY) deckMaxY = c.y + c.h;
  }
  if (!Number.isFinite(deckMinX)) {
    deckMinX = 0;
    deckMinY = 0;
    deckMaxX = 0;
    deckMaxY = 0;
  }
  const deckBBox = {
    minX: deckMinX,
    minY: deckMinY,
    maxX: deckMaxX,
    maxY: deckMaxY,
    w: deckMaxX - deckMinX,
    h: deckMaxY - deckMinY,
  };

  // 3. Diagonals & 3D Plane Projections (Z=0, Z=supportHeight, Z=deckTop)
  const expandedDiagonals = expandDiagonals(project, joists);
  const diagonalProjections = expandedDiagonals.map((strut) =>
    computeDiagonalProjections(strut, supportHeight, boardThickness, notchClearance)
  );

  // 4. Build Obstacles Lists at Z=0 (supports) and Z=supportHeight (Cross-Beams)
  const floorObstacles = [];
  const beamExclusions = []; // { id, x, y, w, h, polygon?, label }

  const laylight = project.skylight?.enabled !== false ? project.skylight?.laylight : null;
  if (laylight && laylight.enabled !== false && laylight.w > EPS && laylight.h > EPS) {
    const trim = laylight.trimmerWidth ?? 47;
    const voidRect = { x: laylight.x, y: laylight.y, w: laylight.w, h: laylight.h };
    floorObstacles.push({
      id: 'laylight',
      rect: voidRect,
      reason: 'Support lands over fragile Ceiling Laylight void',
      category: 'laylight',
    });
    beamExclusions.push({
      id: 'laylight',
      x: laylight.x - trim * 0.25,
      y: laylight.y,
      w: laylight.w + trim * 0.5,
      h: laylight.h,
      label: 'Ceiling Laylight',
    });
  }

  if (hatch && hatch.w > EPS && hatch.h > EPS) {
    const hatchRect = { x: hatch.x, y: hatch.y, w: hatch.w, h: hatch.h };
    floorObstacles.push({
      id: 'hatch',
      rect: hatchRect,
      reason: 'Support lands inside Loft Hatch opening',
      category: 'hatch',
    });
    beamExclusions.push({
      id: 'hatch',
      ...hatchRect,
      label: 'Loft Hatch',
    });
  }

  for (const ez of deckExclusions) {
    if (ez.isHatchCutout || ez.isServiceExclusion || ez.isExistingFloor) continue;
    floorObstacles.push({
      id: ez.id,
      rect: { x: ez.x, y: ez.y, w: ez.w, h: ez.h },
      reason: `Support lands inside ${ez.label}`,
      category: 'exclusion',
    });
    beamExclusions.push({ ...ez, label: ez.label });
  }

  for (const pen of verticalNotchPenetrations) {
    const rect = { x: pen.x, y: pen.y, w: pen.w, h: pen.h };
    floorObstacles.push({
      id: pen.id,
      rect,
      reason: `Support lands on ${pen.label} vertical riser`,
      category: 'riser',
    });
    beamExclusions.push({
      id: pen.id,
      ...rect,
      label: pen.label,
    });
  }

  for (const dp of diagonalProjections) {
    if (dp.floorFootprint.length >= 3) {
      floorObstacles.push({
        id: `diag-floor-${dp.strut.id}`,
        polygon: dp.floorFootprint,
        reason: `Support clashes with ${dp.strut.name} base / gang-nail plate at Z=0`,
        category: 'diagonal-base',
      });
    }
    if (dp.beamFootprint.length >= 3 && dp.beamBBox) {
      beamExclusions.push({
        id: `diag-beam-${dp.strut.id}`,
        polygon: dp.beamFootprint,
        x: dp.beamBBox.minX,
        y: dp.beamBBox.minY,
        w: dp.beamBBox.w,
        h: dp.beamBBox.h,
        label: dp.strut.name,
        isDiagonal: true,
      });
    }
  }

  for (const svc of project.services || []) {
    if (svc.enabled === false) continue;
    if (svc.type === 'pipe' || svc.type === 'cable') {
      const r = svc.radius ?? (svc.blocksBeams ? 45 : 35);
      const sx = Math.min(svc.x1 ?? svc.x ?? 0, svc.x2 ?? svc.x ?? 0) - r;
      const sy = Math.min(svc.y1 ?? svc.y ?? 0, svc.y2 ?? svc.y ?? 0) - r;
      const ex = Math.max(svc.x1 ?? svc.x ?? 0, svc.x2 ?? svc.x ?? 0) + r;
      const ey = Math.max(svc.y1 ?? svc.y ?? 0, svc.y2 ?? svc.y ?? 0) + r;
      const rect = { x: sx, y: sy, w: Math.max(20, ex - sx), h: Math.max(20, ey - sy) };
      floorObstacles.push({
        id: svc.id,
        rect,
        reason: `Support lands on ${svc.label || svc.type} run (span-over allowed, landing blocked)`,
        category: 'service',
      });
      if (svc.type === 'pipe' && svc.blocksBeams === true) {
        beamExclusions.push({
          id: svc.id,
          ...rect,
          label: svc.label || 'High Pipe',
        });
      }
    } else if (svc.type === 'tank' || svc.type === 'boiler') {
      const rect = {
        x: svc.x,
        y: svc.y,
        w: svc.w ?? 600,
        h: svc.h ?? 600,
      };
      floorObstacles.push({
        id: svc.id,
        rect,
        reason: `Support lands inside ${svc.label || svc.type} exclusion zone`,
        category: 'service',
      });
      beamExclusions.push({
        id: svc.id,
        ...rect,
        label: svc.label || svc.type,
      });
    }
  }

  // 5. Generate Cross-Beam Row Y positions
  const rowOverridesY = grid.rowOverridesY || {};
  const offsetY = Number(grid.gridOffsetY || 0);
  const offsetX = Number(grid.gridOffsetX || 0);
  const baseRowYs = [];
  if (deckCells.length > 0) {
    const startOriginY = deckMinY + offsetY;
    const kStart = Math.floor((deckMinY - startOriginY) / beamSpacingY) - 1;
    const kEnd = Math.ceil((deckMaxY - startOriginY) / beamSpacingY) + 1;
    for (let k = kStart; k <= kEnd; k++) {
      const yVal = Math.round((startOriginY + k * beamSpacingY) * 100) / 100;
      if (yVal >= deckMinY - 1 && yVal <= deckMaxY + 1) {
        baseRowYs.push(yVal);
      }
    }
    // Add closing boundary rows for non-modular cell edges when gridOffsetY ~ 0
    if (system.autoCloseEdgeBeams !== false && Math.abs(offsetY) < 1) {
      const edgeYs = new Set();
      for (const c of deckCells) {
        edgeYs.add(Math.round(c.y * 100) / 100);
        edgeYs.add(Math.round((c.y + c.h) * 100) / 100);
      }
      for (const ey of edgeYs) {
        if (!baseRowYs.some((ry) => Math.abs(ry - ey) <= config.thresholds.maxCantileverMm)) {
          baseRowYs.push(ey);
        }
      }
    }
  }
  baseRowYs.sort((a, b) => a - b);

  // Dedupe close rows and apply per-row Y-overrides
  const uniqueRowYs = [];
  for (const y of baseRowYs) {
    if (uniqueRowYs.length === 0 || y - uniqueRowYs[uniqueRowYs.length - 1] > 10) {
      uniqueRowYs.push(y);
    }
  }

  const beamRows = uniqueRowYs.map((nominalY, idx) => {
    const rowId = `R-${idx + 1}`;
    const overrideShift = Number(rowOverridesY[rowId] ?? rowOverridesY[idx] ?? 0);
    return {
      rowId,
      rowIndex: idx,
      nominalY,
      y: nominalY + overrideShift,
    };
  });

  // 6. Generate Cross-Beam Segments & Beams per Row
  const beams = [];
  const beamSegments = [];
  const constrainedEndsPending = []; // evaluated for Uni-Support fallback + Tri-Support backup
  let beamCounter = 1;

  for (const row of beamRows) {
    const y = row.y;
    const baseIntervals = getHorizontalIntervalsAtY(deckCells, y, 2);
    if (baseIntervals.length === 0) continue;

    const rowBandRect = { x: deckMinX - 10, y: y - beamHalfWidth, w: deckBBox.w + 20, h: beamWidth };
    const rowExclusions = [];
    for (const ex of beamExclusions) {
      if (ex.polygon) {
        const clipped = clipPolygonByConvex(ex.polygon, rectToPolygon(rowBandRect));
        if (clipped.length >= 3) {
          const bb = polygonBBox(clipped);
          rowExclusions.push([bb.minX - 2, bb.maxX + 2]);
        }
      } else if (rectIntersectsRect(ex, rowBandRect, 0.5)) {
        rowExclusions.push([ex.x, ex.x + ex.w]);
      }
    }

    const clearIntervals = subtractIntervals(baseIntervals, rowExclusions, 50);

    for (const [segStart, segEnd] of clearIntervals) {
      let effSegStart = segStart;
      let effSegEnd = segEnd;
      const segmentHitsRowExclusions = (a, b) =>
        rowExclusions.some(([ex1, ex2]) => a < ex2 - 1 && b > ex1 + 1);

      // Find valid joists inside [segStart, segEnd] that cover y
      const segJoists = joists.filter(
        (j) =>
          j.x >= segStart - 2 &&
          j.x <= segEnd + 2 &&
          joistCoversY(j, y - beamHalfWidth * 0.5, y + beamHalfWidth * 0.5)
      );

      // Check if an unsound joist is inside the segment
      for (const j of segJoists) {
        if (!j.isSound) {
          pushError(
            'SUPPORT_ON_VOID',
            `Unsound Joist ${j.id}`,
            `Joist ${j.id} (${j.width}×${j.depth} mm) fails LoftZone minimum spec (≥ 32×50 mm).`,
            j.x,
            y,
            j.id
          );
        }
      }

      let soundJoists = segJoists.filter((j) => j.isSound);

      // Extend onto nearest enclosing joist if an edge ends off-joist (e.g. plank-snapped width or existing floor edge)
      if (soundJoists.length === 0 || soundJoists[0].x - segStart > config.thresholds.maxCantileverMm) {
        const prevJ = [...joists]
          .filter(
            (j) =>
              j.isSound &&
              j.x < segStart - 2 &&
              joistCoversY(j, y - beamHalfWidth * 0.5, y + beamHalfWidth * 0.5)
          )
          .sort((a, b) => b.x - a.x)[0];
        if (
          prevJ &&
          !segmentHitsRowExclusions(prevJ.x, segStart) &&
          checkSupportFootprintClearance(
            prevJ.x,
            y,
            config.supports.uniHalfWidthX,
            config.supports.uniHalfLengthY,
            floorObstacles,
            { widthX: loft.widthX || 4800 },
            prevJ
          ).ok
        ) {
          const efOverlap = existingFloorZones.find(
            (ef) =>
              prevJ.x > ef.x + 1 &&
              prevJ.x < ef.x + ef.w - 1 &&
              y >= ef.y - beamHalfWidth &&
              y <= ef.y + ef.h + beamHalfWidth
          );
          if (
            !efOverlap ||
            (efOverlap.heightMm < supportHeight - 40 && segStart - prevJ.x <= 150)
          ) {
            segJoists.unshift(prevJ);
            effSegStart = prevJ.x;
            soundJoists = segJoists.filter((j) => j.isSound);
            if (efOverlap && !existingBoundaryAdvisories.has(efOverlap.id)) {
              existingBoundaryAdvisories.add(efOverlap.id);
              pushWarning(
                'EXISTING_FLOOR_BOUNDARY_SUPPORT',
                `Edge Beam Bears Over Existing Floor (${efOverlap.name})`,
                `Cross-Beam extends ${Math.round(segStart - prevJ.x)} mm onto joist ${prevJ.id} at X=${Math.round(prevJ.x)} mm inside existing floor edge. Notch/trim local plank at support base or snap zone to joist.`,
                prevJ.x,
                y,
                efOverlap.id
              );
            }
          }
        }
      }

      if (
        soundJoists.length === 0 ||
        segEnd - soundJoists[soundJoists.length - 1].x > config.thresholds.maxCantileverMm
      ) {
        const nextJ = [...joists]
          .filter(
            (j) =>
              j.isSound &&
              j.x > segEnd + 2 &&
              joistCoversY(j, y - beamHalfWidth * 0.5, y + beamHalfWidth * 0.5)
          )
          .sort((a, b) => a.x - b.x)[0];
        if (
          nextJ &&
          !segmentHitsRowExclusions(segEnd, nextJ.x) &&
          checkSupportFootprintClearance(
            nextJ.x,
            y,
            config.supports.uniHalfWidthX,
            config.supports.uniHalfLengthY,
            floorObstacles,
            { widthX: loft.widthX || 4800 },
            nextJ
          ).ok
        ) {
          const efOverlap = existingFloorZones.find(
            (ef) =>
              nextJ.x > ef.x + 1 &&
              nextJ.x < ef.x + ef.w - 1 &&
              y >= ef.y - beamHalfWidth &&
              y <= ef.y + ef.h + beamHalfWidth
          );
          if (
            !efOverlap ||
            (efOverlap.heightMm < supportHeight - 40 && nextJ.x - segEnd <= 150)
          ) {
            segJoists.push(nextJ);
            effSegEnd = nextJ.x;
            soundJoists = segJoists.filter((j) => j.isSound);
            if (efOverlap && !existingBoundaryAdvisories.has(efOverlap.id)) {
              existingBoundaryAdvisories.add(efOverlap.id);
              pushWarning(
                'EXISTING_FLOOR_BOUNDARY_SUPPORT',
                `Edge Beam Bears Over Existing Floor (${efOverlap.name})`,
                `Cross-Beam extends ${Math.round(nextJ.x - segEnd)} mm onto joist ${nextJ.id} at X=${Math.round(nextJ.x)} mm inside existing floor edge. Notch/trim local plank at support base or snap zone to joist.`,
                nextJ.x,
                y,
                efOverlap.id
              );
            }
          }
        }
      }

      if (soundJoists.length < 2) {
        pushError(
          'UNSUPPORTED_BEAM_END',
          `Insufficient Joist Span on Row ${row.rowId}`,
          `Clear span [${Math.round(effSegStart)}, ${Math.round(effSegEnd)}] at Y=${Math.round(y)} mm spans fewer than 2 sound joists.`,
          (effSegStart + effSegEnd) * 0.5,
          y,
          row.rowId
        );
        continue;
      }

      // Trim beam segment strictly to valid joists (never cantilever a Cross-Beam end!)
      // Check if endpoint joists are unobstructed at Z=0; if blocked by a floor obstacle (e.g. diagonal base), step inward if possible
      let firstIdx = 0;
      let lastIdx = soundJoists.length - 1;

      // Also apply optional gridOffsetX shift if user shifts beam joints along X (snapped to joists)
      // Segment splits from firstIdx to lastIdx
      const startClearInfo = checkSupportFootprintClearance(
        soundJoists[firstIdx].x,
        y,
        config.supports.uniHalfWidthX,
        config.supports.uniHalfLengthY,
        floorObstacles,
        null,
        soundJoists[firstIdx]
      );
      if (!startClearInfo.ok && lastIdx - firstIdx >= 2) {
        firstIdx += 1;
      }
      const endClearInfo = checkSupportFootprintClearance(
        soundJoists[lastIdx].x,
        y,
        config.supports.uniHalfWidthX,
        config.supports.uniHalfLengthY,
        floorObstacles,
        null,
        soundJoists[lastIdx]
      );
      if (!endClearInfo.ok && lastIdx - firstIdx >= 2) {
        lastIdx -= 1;
      }

      const activeJoists = soundJoists.slice(firstIdx, lastIdx + 1);
      if (activeJoists.length < 2) continue;

      const segmentBeams = [];
      let curIdx = 0;
      const offsetCols = Math.round(offsetX / Math.max(1, joists[1]?.x - joists[0]?.x || 600));
      let isFirstWithOffset = offsetCols !== 0;

      while (curIdx < activeJoists.length - 1) {
        const startJ = activeJoists[curIdx];
        let bestNext = curIdx + 1;

        for (let k = curIdx + 1; k < activeJoists.length; k++) {
          const span = activeJoists[k].x - startJ.x;
          if (span <= beamMaxLen + 1) {
            bestNext = k;
          } else {
            break;
          }
        }

        // Apply subtle gridOffsetX stagger on the very first beam if valid
        if (isFirstWithOffset && bestNext > curIdx + 1) {
          isFirstWithOffset = false;
          const shiftedNext = clamp(bestNext - Math.abs(offsetCols % 2), curIdx + 1, bestNext);
          if (activeJoists[shiftedNext].x - startJ.x <= beamMaxLen + 1) {
            bestNext = shiftedNext;
          }
        }

        // If even adjacent joist exceeds 1200 mm, check 75 mm slide tolerance
        if (activeJoists[bestNext].x - startJ.x > beamMaxLen + 1) {
          if (activeJoists[bestNext].x - startJ.x > beamMaxLen + slideTol + 1) {
            pushError(
              'UNSUPPORTED_BEAM_END',
              `Joist Span Exceeds Cross-Beam Max`,
              `Span ${Math.round(activeJoists[bestNext].x - startJ.x)} mm exceeds 1200 + 75 mm tolerance.`,
              (startJ.x + activeJoists[bestNext].x) * 0.5,
              y,
              row.rowId
            );
          }
        }

        const endJ = activeJoists[bestNext];
        const spanLen = Math.round((endJ.x - startJ.x) * 10) / 10;
        const skippedJoists = activeJoists.slice(curIdx + 1, bestNext);
        const isCut = spanLen < beamMaxLen - 1;
        const beamId = `CB-${beamCounter++}`;

        const beamObj = {
          id: beamId,
          rowId: row.rowId,
          rowIndex: row.rowIndex,
          colIndex: segmentBeams.length,
          y,
          x1: startJ.x,
          x2: endJ.x,
          length: spanLen,
          isCut,
          startJoist: startJ,
          endJoist: endJ,
          skippedJoists,
          segStart: effSegStart,
          segEnd: effSegEnd,
          isLeftTerminal: curIdx === 0,
          isRightTerminal: bestNext === activeJoists.length - 1,
        };

        // Verify beam does not collide with any diagonal at Z = supportHeight
        const beamFootRect = {
          x: beamObj.x1 + 5,
          y: y - beamHalfWidth + 2,
          w: Math.max(10, beamObj.length - 10),
          h: beamWidth - 4,
        };
        for (const dp of diagonalProjections) {
          if (dp.beamFootprint.length >= 3 && polygonIntersectsRect(dp.beamFootprint, beamFootRect)) {
            pushError(
              'BEAM_DIAGONAL_COLLISION',
              `Beam ${beamId} Collides with ${dp.strut.name}`,
              `Cross-Beam ${beamId} intersects diagonal timber at Z=${supportHeight} mm.`,
              dp.beamSlice.center.x,
              y,
              beamId
            );
          }
        }

        beams.push(beamObj);
        segmentBeams.push(beamObj);
        curIdx = bestNext;
      }

      beamSegments.push({
        rowId: row.rowId,
        y,
        segStart: effSegStart,
        segEnd: effSegEnd,
        beams: segmentBeams,
      });
    }
  }

  // 7. Support Placement (Tri-Supports & Constrained-End / Intermediate Uni-Supports)
  const supports = [];
  const supportKeys = new Set(); // `${type}:${x}:${y}`
  const triAtKey = new Set(); // `${x}:${y}`
  const triHalfW = config.supports.triHalfWidthX;
  const triHalfL = config.supports.triHalfLengthY;
  const uniHalfW = config.supports.uniHalfWidthX;
  const uniHalfL = config.supports.uniHalfLengthY;
  const wallInfo = { widthX: loft.widthX || 4800 };

  const addSupport = (type, x, y, joist, role, beamId, rowId) => {
    const posKey = `${Math.round(x * 10)}:${Math.round(y * 10)}`;
    if (type === 'tri') {
      if (triAtKey.has(posKey)) return false;
      triAtKey.add(posKey);
    } else {
      const uniKey = `uni:${posKey}`;
      if (triAtKey.has(posKey) || supportKeys.has(uniKey)) return false;
      supportKeys.add(uniKey);
    }

    const halfW = type === 'tri' ? triHalfW : uniHalfW;
    const halfL = type === 'tri' ? triHalfL : uniHalfL;
    const check = checkSupportFootprintClearance(x, y, halfW, halfL, floorObstacles, wallInfo, joist);
    if (!check.ok) {
      pushError(
        'SUPPORT_ON_VOID',
        `${type === 'tri' ? 'Tri-Support' : 'Uni-Support'} Obstruction`,
        `${check.reason} at (${Math.round(x)}, ${Math.round(y)}) mm.`,
        x,
        y,
        beamId
      );
    }

    supports.push({
      id: `${type === 'tri' ? 'TS' : 'US'}-${supports.length + 1}`,
      type,
      x,
      y,
      joistId: joist?.id || null,
      role,
      beamId,
      rowId,
      valid: check.ok,
    });
    return true;
  };

  // Track which beams receive an end-backup Tri-Support on their skipped joist
  const beamHasBackupOnSkipped = new Set();

  // Pass A: Place endpoint/junction Tri-Supports (or constrained-end Uni-Supports + backup Tri-Support)
  for (const seg of beamSegments) {
    for (let i = 0; i < seg.beams.length; i++) {
      const b = seg.beams[i];
      const endpoints = [
        { joist: b.startJoist, isTerminal: b.isLeftTerminal, side: 'left', limitX: seg.segStart },
        { joist: b.endJoist, isTerminal: b.isRightTerminal, side: 'right', limitX: seg.segEnd },
      ];

      for (const ep of endpoints) {
        const posKey = `${Math.round(ep.joist.x * 10)}:${Math.round(b.y * 10)}`;
        if (triAtKey.has(posKey) || supportKeys.has(`uni:${posKey}`)) continue;

        // Check if this terminal end is constrained by an obstacle or tight wall clearance
        const triCheck = checkSupportFootprintClearance(
          ep.joist.x,
          b.y,
          triHalfW,
          triHalfL,
          floorObstacles,
          wallInfo,
          ep.joist
        );
        const triSlideHalfW = config.supports.triSlideHalfWidthX ?? 130;
        const distToSegEdge =
          ep.side === 'left' ? ep.joist.x - ep.limitX : ep.limitX - ep.joist.x;
        // Also check if an obstacle/exclusion lies immediately outside segStart/segEnd (< triSlideHalfW)
        const tightAgainstExclusion =
          ep.isTerminal &&
          distToSegEdge < triSlideHalfW - 1 &&
          floorObstacles.some((obs) => {
            const box = obs.rect || (obs.polygon ? polygonBBox(obs.polygon) : null);
            if (!box) return false;
            const obsMinX = box.x ?? box.minX;
            const obsMaxX = box.x != null ? box.x + box.w : box.maxX;
            const obsMinY = box.y ?? box.minY;
            const obsMaxY = box.y != null ? box.y + box.h : box.maxY;
            const yOverlap = b.y + triHalfL >= obsMinY && b.y - triHalfL <= obsMaxY;
            if (!yOverlap) return false;
            return ep.side === 'left'
              ? Math.abs(obsMaxX - ep.limitX) < 30 && ep.joist.x - obsMaxX < triSlideHalfW
              : Math.abs(obsMinX - ep.limitX) < 30 && obsMinX - ep.joist.x < triSlideHalfW;
          });

        const isConstrained = ep.isTerminal && (!triCheck.ok || tightAgainstExclusion);

        if (isConstrained) {
          const uniCheck = checkSupportFootprintClearance(
            ep.joist.x,
            b.y,
            uniHalfW,
            uniHalfL,
            floorObstacles,
            wallInfo,
            ep.joist
          );

          if (uniCheck.ok) {
            addSupport('uni', ep.joist.x, b.y, ep.joist, 'constrained-end', b.id, b.rowId);

            // Verify / place Tri-Support on the next-nearest joist along this beam
            const backupJoist =
              ep.side === 'left'
                ? b.skippedJoists[0] || b.endJoist
                : b.skippedJoists[b.skippedJoists.length - 1] || b.startJoist;

            if (backupJoist && backupJoist.x !== ep.joist.x) {
              addSupport('tri', backupJoist.x, b.y, backupJoist, 'end-backup', b.id, b.rowId);
              if (b.skippedJoists.includes(backupJoist)) {
                beamHasBackupOnSkipped.add(b.id);
              }
            }

            pushWarning(
              'TIGHT_END_BEAM_ASSEMBLY',
              `Constrained End on ${b.id}`,
              `Insufficient space for Tri-Support at X=${Math.round(ep.joist.x)} mm; assigned Uni-Support at end with Tri-Support on next-nearest joist (${backupJoist?.id}). Pre-engage supports onto beam and drop in as one unit.`,
              ep.joist.x,
              b.y,
              b.id
            );
            continue;
          }
        }

        // Normal Tri-Support at beam end/junction
        addSupport('tri', ep.joist.x, b.y, ep.joist, 'beam-end', b.id, b.rowId);

        // Check lateral slide clearance for wall-adjacent terminal ends
        if (ep.isTerminal) {
          const distToWall = ep.side === 'left' ? ep.joist.x : wallInfo.widthX - ep.joist.x;
          if (distToWall > 0 && distToWall < config.thresholds.endSlideClearanceMm) {
            pushWarning(
              'TIGHT_END_BEAM_ASSEMBLY',
              `Tight End-Beam Assembly (${b.id})`,
              `Beam end at X=${Math.round(ep.joist.x)} mm is ${Math.round(distToWall)} mm from wall (< 150 mm slide clearance). Pre-engage supports onto beam and drop in as one unit.`,
              ep.joist.x,
              b.y,
              b.id
            );
          }
        }
      }
    }
  }

  // Pass B: Intermediate Uni-Supports on skipped joists
  const heavyZones = (project.heavyTrafficZones || []).filter((hz) => hz.enabled !== false);
  const standardEligible = [];

  for (const b of beams) {
    if (b.skippedJoists.length === 0 || beamHasBackupOnSkipped.has(b.id)) continue;

    // Pick best skipped joist (closest to midpoint that is clear)
    const midX = (b.x1 + b.x2) * 0.5;
    const candidates = [...b.skippedJoists].sort((a, c) => Math.abs(a.x - midX) - Math.abs(c.x - midX));
    const chosen =
      candidates.find(
        (j) =>
          checkSupportFootprintClearance(j.x, b.y, uniHalfW, uniHalfL, floorObstacles, wallInfo, j).ok
      ) || candidates[0];

    const inHeavyZone = heavyZones.some((hz) =>
      rectIntersectsRect(hz, { x: b.x1, y: b.y - beamHalfWidth, w: b.length, h: beamWidth }, 1)
    );

    if (inHeavyZone) {
      addSupport('uni', chosen.x, b.y, chosen, 'heavy-traffic', b.id, b.rowId);
    } else {
      standardEligible.push({ beam: b, chosen });
    }
  }

  // Target ceil(standardEligible.length / 2) in a checkerboard pattern
  const targetStandardUnis = Math.ceil(standardEligible.length / 2);
  const checkerboardPreferred = [];
  const checkerboardSecondary = [];
  for (const item of standardEligible) {
    const parity = (item.beam.rowIndex + item.beam.colIndex) % 2 === 0;
    if (parity) checkerboardPreferred.push(item);
    else checkerboardSecondary.push(item);
  }

  const chosenStandard = [];
  for (const item of checkerboardPreferred) {
    if (chosenStandard.length < targetStandardUnis) chosenStandard.push(item);
  }
  for (const item of checkerboardSecondary) {
    if (chosenStandard.length < targetStandardUnis) chosenStandard.push(item);
  }
  for (const item of chosenStandard) {
    addSupport('uni', item.chosen.x, item.beam.y, item.chosen, 'intermediate', item.beam.id, item.beam.rowId);
  }

  // 8. Board Tiling, Per-Slot Merging & Boolean Notching
  const boards = [];
  const skippedThinPlanks = [];
  const thinPlanks = [];
  const laidWidth = boardSpec.laidWidth;
  const boardLen = boardSpec.length;
  const boardEdgeMode = system.boardEdgeMode || 'whole-boards';
  const avoidThinPlanks = system.avoidThinPlanks !== false;
  const minPlankW = Math.max(
    0,
    Number(system.minPlankWidthMm ?? config.thresholds.minPlankWidthMm ?? 100)
  );
  const minPlankL = Math.max(
    0,
    Number(system.minPlankLengthMm ?? config.thresholds.minPlankLengthMm ?? 120)
  );
  const boardStartX = deckMinX + Number(grid.boardOffsetX || 0);
  const boardStartY = deckMinY + offsetY;

  if (deckCells.length > 0) {
    const colStart = Math.floor((deckMinX - boardStartX) / laidWidth);
    const colEnd = Math.ceil((deckMaxX - boardStartX) / laidWidth);
    const rowStart = Math.floor((deckMinY - boardStartY) / boardLen);
    const rowEnd = Math.ceil((deckMaxY - boardStartY) / boardLen);

    let boardIdx = 1;
    for (let r = rowStart; r < rowEnd; r++) {
      const y0 = boardStartY + r * boardLen;
      const y1 = y0 + boardLen;
      if (y1 <= deckMinY + 1 || y0 >= deckMaxY - 1) continue;

      for (let c = colStart; c < colEnd; c++) {
        const x0 = boardStartX + c * laidWidth;
        const x1 = x0 + laidWidth;
        if (x1 <= deckMinX + 1 || x0 >= deckMaxX - 1) continue;

        // Intersect board slot with disjoint deckCells
        const rawPieces = [];
        for (const cell of deckCells) {
          const ix0 = Math.max(x0, cell.x);
          const iy0 = Math.max(y0, cell.y);
          const ix1 = Math.min(x1, cell.x + cell.w);
          const iy1 = Math.min(y1, cell.y + cell.h);
          const iw = ix1 - ix0;
          const ih = iy1 - iy0;
          if (iw > 10 && ih > 10) {
            if (boardEdgeMode === 'whole-boards' && iw < laidWidth - 1 && cell.w >= laidWidth) {
              // Skip narrow full-length outer edge rip strips in 'whole-boards' mode
              continue;
            }
            rawPieces.push({ x: ix0, y: iy0, w: iw, h: ih });
          }
        }
        if (rawPieces.length === 0) continue;

        // Merge vertically first so obstacle cuts in adjacent columns don't slice full boards
        const mergedRects = mergeSlotPiecesVerticalFirst(rawPieces);
        const keptRects = [];
        for (const rp of mergedRects) {
          const isNarrow = rp.w < minPlankW - 0.5 && rp.w < laidWidth - 1;
          const isShort = rp.h < minPlankL - 0.5 && rp.h < boardLen - 1;
          if (avoidThinPlanks && (isNarrow || isShort)) {
            skippedThinPlanks.push({
              x: rp.x,
              y: rp.y,
              w: Math.round(rp.w * 10) / 10,
              h: Math.round(rp.h * 10) / 10,
              reason: isNarrow ? 'narrow' : 'short',
            });
            continue;
          }
          keptRects.push(rp);
        }
        if (keptRects.length === 0) continue;

        // Combine L-shaped corner-notched rects within the same board slot into a single notched board
        const components = groupConnectedSlotRects(keptRects, Math.min(80, minPlankW || 80));
        const slotPieces = [];
        for (const comp of components) {
          if (comp.length === 1) {
            slotPieces.push({ ...comp[0], cutoutNotches: [] });
          } else {
            let minX = Infinity;
            let minY = Infinity;
            let maxX = -Infinity;
            let maxY = -Infinity;
            for (const cr of comp) {
              if (cr.x < minX) minX = cr.x;
              if (cr.y < minY) minY = cr.y;
              if (cr.x + cr.w > maxX) maxX = cr.x + cr.w;
              if (cr.y + cr.h > maxY) maxY = cr.y + cr.h;
            }
            const bb = { id: 'slot-bb', x: minX, y: minY, w: maxX - minX, h: maxY - minY };
            const missingRects = decomposeRectilinearZonesToCells([bb], comp);
            slotPieces.push({ ...bb, cutoutNotches: missingRects });
          }
        }

        for (const p of slotPieces) {
          let solidPolygons = [rectToPolygon(p)];
          const notches = [];

          for (const mr of p.cutoutNotches || []) {
            const mrPoly = rectToPolygon(mr);
            if (mrPoly.length >= 3 && polygonArea(mrPoly) > 4) {
              notches.push({
                strutId: 'corner-cutout',
                strutName: 'Corner Cutout',
                isCornerCutout: true,
                polygon: mrPoly,
                bbox: polygonBBox(mrPoly),
                areaMm2: polygonArea(mrPoly),
              });
              solidPolygons = subtractConvexFromPolygons(solidPolygons, mrPoly);
            }
          }

          for (const dp of diagonalProjections) {
            if (dp.notchPolygon.length < 3) continue;
            const clippedNotch = clipPolygonByConvex(rectToPolygon(p), dp.notchPolygon);
            if (clippedNotch.length >= 3 && polygonArea(clippedNotch) > 4) {
              notches.push({
                strutId: dp.strut.id,
                strutName: dp.strut.name,
                polygon: clippedNotch,
                bbox: polygonBBox(clippedNotch),
                areaMm2: polygonArea(clippedNotch),
              });
              solidPolygons = subtractConvexFromPolygons(solidPolygons, dp.notchPolygon);
            }
          }

          for (const pen of verticalNotchPenetrations) {
            const basePoly = rectToPolygon(pen);
            const penPoly = notchClearance > 0 ? expandConvexPolygon(basePoly, notchClearance) : basePoly;
            const clippedNotch = clipPolygonByConvex(rectToPolygon(p), penPoly);
            if (clippedNotch.length >= 3 && polygonArea(clippedNotch) > 4) {
              notches.push({
                strutId: pen.id,
                strutName: pen.label,
                polygon: clippedNotch,
                bbox: polygonBBox(clippedNotch),
                areaMm2: polygonArea(clippedNotch),
              });
              solidPolygons = subtractConvexFromPolygons(solidPolygons, penPoly);
            }
          }

          const netAreaMm2 = solidPolygons.reduce((sum, sp) => sum + polygonArea(sp), 0);
          if (netAreaMm2 < 100) continue;

          const boardRec = {
            id: `B-${String(boardIdx++).padStart(2, '0')}`,
            colIndex: c,
            rowIndex: r,
            x: p.x,
            y: p.y,
            w: Math.round(p.w * 10) / 10,
            h: Math.round(p.h * 10) / 10,
            nominalW: laidWidth,
            nominalH: boardLen,
            isRipped: p.w < laidWidth - 1,
            isShortened: p.h < boardLen - 1,
            isNotched: notches.length > 0,
            notches,
            solidPolygons,
            grossAreaMm2: p.w * p.h,
            netAreaMm2,
          };
          boards.push(boardRec);

          if (!avoidThinPlanks) {
            const isNarrow = boardRec.w < minPlankW - 0.5 && boardRec.w < laidWidth - 1;
            const isShort = boardRec.h < minPlankL - 0.5 && boardRec.h < boardLen - 1;
            if (isNarrow || isShort) {
              thinPlanks.push(boardRec);
            }
          }
        }
      }
    }
  }

  if (!avoidThinPlanks && thinPlanks.length > 0) {
    const worstThin = [...thinPlanks].sort(
      (a, b) => Math.min(a.w, a.h) - Math.min(b.w, b.h)
    )[0];
    pushWarning(
      'THIN_CUT_PLANK',
      `${thinPlanks.length} Thin Cut Plank(s) (< ${Math.round(minPlankW)}×${Math.round(minPlankL)} mm)`,
      `Smallest piece ${worstThin.id} is ${Math.round(worstThin.w)}×${Math.round(worstThin.h)} mm. Enable "Avoid Thin Cut Planks", use "Snap: Planks & Beams", or shift Board Off X.`,
      worstThin.x + worstThin.w * 0.5,
      worstThin.y + worstThin.h * 0.5,
      worstThin.id
    );
  }

  // 9. Check Unsupported Board Cantilevers & Void Overlaps
  const maxCantilever = config.thresholds.maxCantileverMm;
  for (const b of boards) {
    let boardFlagged = false;

    // Check overlap with unboardable voids (laylight, hatch, tanks)
    const voidChecks = [];
    if (laylight && laylight.enabled !== false) {
      voidChecks.push({ name: 'Ceiling Laylight', rect: laylight });
    }
    if (hatch) {
      voidChecks.push({ name: 'Loft Hatch', rect: hatch });
    }
    for (const v of voidChecks) {
      for (const sp of b.solidPolygons) {
        if (polygonIntersectsRect(sp, v.rect)) {
          const cen = polygonCentroid(sp);
          pushError(
            'UNSUPPORTED_BOARD_CANTILEVER',
            `Board ${b.id} Overlaps ${v.name}`,
            `Board ${b.id} extends over the ${v.name} opening. Trim deck polygon around this opening.`,
            cen.x,
            cen.y,
            b.id
          );
          boardFlagged = true;
          break;
        }
      }
      if (boardFlagged) break;
    }
    if (boardFlagged) continue;

    // Check end bearing at actual outer board Y edges (filtering out corner-cutout regions)
    const sampleEdgesY = [
      { edgeY: b.y, insideY: Math.min(b.y + b.h - 0.2, b.y + 1) },
      { edgeY: b.y + b.h, insideY: Math.max(b.y + 0.2, b.y + b.h - 1) },
    ];
    for (const { edgeY, insideY } of sampleEdgesY) {
      for (const frac of [0.03, 0.25, 0.5, 0.75, 0.97]) {
        const sx = b.x + b.w * frac;
        if (!b.solidPolygons.some((sp) => pointInPolygon({ x: sx, y: insideY }, sp))) {
          continue;
        }
        const coveringBeams = beams.filter(
          (bm) => sx >= bm.x1 - maxCantilever && sx <= bm.x2 + maxCantilever
        );
        if (coveringBeams.length === 0) {
          pushError(
            'UNSUPPORTED_BOARD_CANTILEVER',
            `Board ${b.id} Unsupported Edge`,
            `Board ${b.id} at (${Math.round(sx)}, ${Math.round(edgeY)}) mm lacks a Cross-Beam within ${maxCantilever} mm.`,
            sx,
            edgeY,
            b.id
          );
          boardFlagged = true;
          break;
        }
        let minDy = Infinity;
        for (const bm of coveringBeams) {
          const dy = Math.max(0, Math.abs(edgeY - bm.y) - beamHalfWidth);
          if (dy < minDy) minDy = dy;
        }
        if (minDy > maxCantilever + 1) {
          pushError(
            'UNSUPPORTED_BOARD_CANTILEVER',
            `Board ${b.id} Cantilevers ${Math.round(minDy)} mm`,
            `Board ${b.id} end edge at Y=${Math.round(edgeY)} mm overhangs nearest Cross-Beam by ${Math.round(minDy)} mm (> ${maxCantilever} mm limit).`,
            sx,
            edgeY,
            b.id
          );
          boardFlagged = true;
          break;
        }
      }
      if (boardFlagged) break;
    }

    // Check lateral X overhang past Cross-Beam ends per solid polygon
    if (!boardFlagged) {
      for (const sp of b.solidPolygons) {
        const sbb = polygonBBox(sp);
        const midY = (sbb.minY + sbb.maxY) * 0.5;
        const rowBeams = beams.filter(
          (bm) =>
            Math.abs(bm.y - sbb.minY) <= beamSpacingY + 50 ||
            Math.abs(bm.y - sbb.maxY) <= beamSpacingY + 50
        );
        if (rowBeams.length > 0) {
          const coveredLeft = rowBeams.some(
            (bm) => sbb.minX >= bm.x1 - maxCantilever && sbb.minX <= bm.x2 + maxCantilever
          );
          const coveredRight = rowBeams.some(
            (bm) => sbb.maxX >= bm.x1 - maxCantilever && sbb.maxX <= bm.x2 + maxCantilever
          );
          if (!coveredLeft || !coveredRight) {
            pushError(
              'UNSUPPORTED_BOARD_CANTILEVER',
              `Board ${b.id} Lateral Overhang`,
              `Board ${b.id} overhangs Cross-Beam ends beyond ${maxCantilever} mm at Y=${Math.round(midY)} mm.`,
              !coveredLeft ? sbb.minX : sbb.maxX,
              midY,
              b.id
            );
            boardFlagged = true;
            break;
          }
        }
      }
    }
  }

  // 10. Loft Hatch Ladder Hinge Beam Check
  if (hatch && hatch.w > EPS && hatch.h > EPS) {
    const hingeEdge = hatch.hingeEdge || 'bottom';
    const tol = config.thresholds.hatchBeamToleranceMm;
    let hingeSupported = false;
    let hingeX = hatch.x + hatch.w * 0.5;
    let hingeY = hatch.y;

    if (hingeEdge === 'bottom' || hingeEdge === 'top') {
      hingeY = hingeEdge === 'bottom' ? hatch.y : hatch.y + hatch.h;
      hingeSupported = beams.some(
        (bm) =>
          Math.abs(bm.y - hingeY) <= tol &&
          bm.x1 <= hatch.x + hatch.w * 0.25 + 5 &&
          bm.x2 >= hatch.x + hatch.w * 0.75 - 5
      );
    } else {
      hingeX = hingeEdge === 'left' ? hatch.x : hatch.x + hatch.w;
      hingeY = hatch.y + hatch.h * 0.5;
      const matchingRows = beams.filter(
        (bm) =>
          bm.y >= hatch.y - tol &&
          bm.y <= hatch.y + hatch.h + tol &&
          (Math.abs(bm.x1 - hingeX) <= tol ||
            Math.abs(bm.x2 - hingeX) <= tol ||
            (bm.x1 <= hingeX + tol && bm.x2 >= hingeX - tol))
      );
      hingeSupported = matchingRows.length >= 2;
    }

    if (!hingeSupported) {
      pushError(
        'MISSING_LADDER_HINGE_BEAM',
        `Missing Loft Ladder Hinge Cross-Beam`,
        `Hatch '${hingeEdge}' hinge edge at (${Math.round(hingeX)}, ${Math.round(hingeY)}) mm is not directly supported by a Cross-Beam. Shift Grid Y-Offset or add a row override.`,
        hingeX,
        hingeY,
        'hatch'
      );
    }

    if (deckCells.length > 0) {
      const boxDistToHatch = (bb) => {
        if (!bb) return Infinity;
        const dx = Math.max(0, hatch.x - bb.maxX, bb.minX - (hatch.x + hatch.w));
        const dy = Math.max(0, hatch.y - bb.maxY, bb.minY - (hatch.y + hatch.h));
        return Math.hypot(dx, dy);
      };
      const nearbyStruts = [];
      for (const dp of diagonalProjections) {
        const dMin = Math.min(boxDistToHatch(dp.floorBBox), boxDistToHatch(dp.deckBBox));
        if (dMin <= 180) {
          nearbyStruts.push({ dp, dMin });
        }
      }
      if (nearbyStruts.length > 0) {
        pushWarning(
          'HATCH_STRUT_PROXIMITY',
          `Tight Diagonal Struts Around Loft Hatch (${nearbyStruts.length})`,
          `${nearbyStruts.length} structural strut(s) pass within 180 mm of the loft hatch. Verify the ${Math.round(deckTop)} mm raised hatch collar and ladder pivot/stowage clearance before cutting boards.`,
          hatch.x + hatch.w * 0.5,
          hatch.y + hatch.h * 0.5,
          'hatch'
        );
      }
    }
  }

  // 11. Safety Kerbs & Laylight Proximity
  const kerbs = [];
  const perimeterEdges = extractPerimeterEdges(deckCells);
  if (laylight && laylight.enabled !== false && laylight.w > EPS && laylight.h > EPS) {
    const prox = config.thresholds.kerbProximityMm;
    const kerbHeight = clamp(
      Number(system.safetyKerbHeight ?? config.thresholds.safetyKerbHeightDefault),
      config.thresholds.safetyKerbHeightMin,
      config.thresholds.safetyKerbHeightMax
    );
    const layCx = laylight.x + laylight.w * 0.5;
    const layCy = laylight.y + laylight.h * 0.5;

    const facingEdges = [];
    for (const edge of perimeterEdges) {
      const dist = segmentDistanceToRect({ x: edge.x1, y: edge.y1 }, { x: edge.x2, y: edge.y2 }, laylight);
      if (dist > prox) continue;
      const midX = (edge.x1 + edge.x2) * 0.5;
      const midY = (edge.y1 + edge.y2) * 0.5;
      const dot = edge.nx * (layCx - midX) + edge.ny * (layCy - midY);
      if (dot > -1e-3) {
        // Clip kerb along the portion of the deck edge facing the laylight (+150 mm margin)
        let kx1 = edge.x1;
        let ky1 = edge.y1;
        let kx2 = edge.x2;
        let ky2 = edge.y2;
        if (edge.orientation === 'V') {
          ky1 = Math.max(edge.y1, laylight.y - 150);
          ky2 = Math.min(edge.y2, laylight.y + laylight.h + 150);
          if (ky2 <= ky1 + 50) {
            ky1 = edge.y1;
            ky2 = edge.y2;
          }
        } else {
          kx1 = Math.max(edge.x1, laylight.x - 150);
          kx2 = Math.min(edge.x2, laylight.x + laylight.w + 150);
          if (kx2 <= kx1 + 50) {
            kx1 = edge.x1;
            kx2 = edge.x2;
          }
        }
        facingEdges.push({
          ...edge,
          kx1,
          ky1,
          kx2,
          ky2,
          lengthMm: Math.hypot(kx2 - kx1, ky2 - ky1),
          dist,
        });
      }
    }

    if (facingEdges.length > 0) {
      if (system.safetyKerbEnabled !== false) {
        facingEdges.forEach((fe, idx) => {
          kerbs.push({
            id: `KERB-${idx + 1}`,
            x1: fe.kx1,
            y1: fe.ky1,
            x2: fe.kx2,
            y2: fe.ky2,
            nx: fe.nx,
            ny: fe.ny,
            lengthMm: Math.round(fe.lengthMm),
            heightMm: kerbHeight,
          });
        });
      } else {
        const first = facingEdges[0];
        pushWarning(
          'LAYLIGHT_KERB_REMINDER',
          `Safety Kerb Disabled Near Ceiling Laylight`,
          `Deck edge within ${Math.round(first.dist)} mm of unboxed floor glass has no protective ${kerbHeight} mm timber kerb upstand enabled.`,
          (first.kx1 + first.kx2) * 0.5,
          (first.ky1 + first.ky2) * 0.5,
          'laylight'
        );
      }
    }
  }

  // 12. Unboxed Skylight Daylight Frustum Clipping & P4 Moisture Rating
  const skylightFrustum = computeSkylightFrustum(project, deckTop);
  let daylightClipping = {
    clippedAreaMm2: 0,
    clippedAreaM2: 0,
    frustumAreaMm2: skylightFrustum?.frustumAreaMm2 || 0,
    occludedPct: 0,
    clippedPolygons: [],
  };

  if (skylightFrustum && skylightFrustum.frustumSlicePoly.length >= 3) {
    const clippedPolys = [];
    let clippedArea = 0;

    // Evaluate against actual laid boards (or deckCells if no boards placed)
    const testPolys =
      boards.length > 0
        ? boards.flatMap((b) => b.solidPolygons)
        : deckCells.map((c) => rectToPolygon(c));

    for (const sp of testPolys) {
      const clipped = clipPolygonByConvex(sp, skylightFrustum.frustumSlicePoly);
      if (clipped.length >= 3) {
        const area = polygonArea(clipped);
        if (area > 10) {
          clippedArea += area;
          clippedPolys.push(clipped);
        }
      }
    }

    const frustumArea = skylightFrustum.frustumAreaMm2;
    const occludedPct = frustumArea > 0 ? Math.min(100, (clippedArea / frustumArea) * 100) : 0;
    daylightClipping = {
      clippedAreaMm2: Math.round(clippedArea),
      clippedAreaM2: Math.round((clippedArea / 1e6) * 1000) / 1000,
      frustumAreaMm2: Math.round(frustumArea),
      occludedPct: Math.round(occludedPct * 10) / 10,
      clippedPolygons: clippedPolys,
    };

    if (clippedArea > 100) {
      const cen = polygonCentroid(clippedPolys[0]);
      pushWarning(
        'DAYLIGHT_CLIPPING',
        `Daylight Frustum Occluded (${daylightClipping.occludedPct.toFixed(1)}%)`,
        `Raised deck at Z=${deckTop} mm clips ${daylightClipping.clippedAreaM2.toFixed(3)} m² (${daylightClipping.occludedPct.toFixed(1)}%) of the unboxed skylight light cone.`,
        cen.x,
        cen.y,
        'skylight',
        { daylightClipping }
      );
    }
  }

  // P4 Moisture Rating Advisory near unboxed skylight
  if (boardSpec.grade === 'P4' && project.skylight?.enabled !== false && boards.length > 0) {
    const radius = config.thresholds.p4SkylightMoistureRadiusMm;
    const targetRect = laylight || project.skylight?.roofPane;
    if (targetRect) {
      let minD = Infinity;
      let nearestBoard = null;
      for (const b of boards) {
        const d = pointToRectDistance({ x: b.x + b.w * 0.5, y: b.y + b.h * 0.5 }, targetRect);
        const edgeDist = Math.max(0, d - Math.max(b.w, b.h) * 0.5);
        if (edgeDist < minD) {
          minD = edgeDist;
          nearestBoard = b;
        }
      }
      if (minD <= radius && nearestBoard) {
        pushWarning(
          'MOISTURE_RATING_P4',
          `P4 Boards Within 1.5 m of Skylight`,
          `Superior P4 (dry-use) boards sit ${Math.round(minD)} mm from the unboxed skylight. Consider Supreme P5 moisture-resistant boards to guard against winter glazing condensation.`,
          nearestBoard.x + nearestBoard.w * 0.5,
          nearestBoard.y + nearestBoard.h * 0.5,
          nearestBoard.id
        );
      }
    }
  }

  // 13. Eaves Ventilation & Insulation Air-Gap Check
  const eavesRects = getEavesExclusionRects(loft);
  for (const er of eavesRects) {
    for (const c of deckCells) {
      if (rectIntersectsRect(er, c, 1)) {
        pushWarning(
          'EAVES_VENT_BLOCKED',
          `Deck Enters Eaves Airflow Strip`,
          `Decking overlaps the ${Math.round(loft.eavesVentMargin || 0)} mm eaves ventilation exclusion zone along ${er.id}.`,
          Math.max(er.x, c.x) + 50,
          Math.max(er.y, c.y) + 50,
          er.id
        );
        break;
      }
    }
  }

  const insulAbove = Number(loft.insulationDepthAboveJoist ?? 250);
  const airGap = supportHeight - insulAbove;
  if (airGap < config.thresholds.minAirGapMm) {
    pushWarning(
      'EAVES_VENT_BLOCKED',
      `Insufficient Insulation Air-Gap (${Math.round(airGap)} mm)`,
      `Insulation (${insulAbove} mm above joists) leaves ${Math.round(airGap)} mm under boards (minimum ${config.thresholds.minAirGapMm} mm airflow gap required to prevent condensation).`,
      (deckMinX + deckMaxX) * 0.5,
      (deckMinY + deckMaxY) * 0.5,
      'insulation'
    );
  }

  // 14. Low Headroom & Collar-Tie Check
  const lowHeadroomThreshold = Number(system.lowHeadroomMm ?? config.thresholds.lowHeadroomMm);
  const lowHeadroomPoints = [];
  let minDeckHeadroom = Infinity;
  let maxDeckHeadroom = -Infinity;
  for (const c of deckCells) {
    const step = 300;
    for (let sx = c.x + 150; sx <= c.x + c.w; sx += step) {
      for (let sy = c.y + 150; sy <= c.y + c.h; sy += step) {
        const clearH = evaluateEffectiveCeilingHeight(loft, sx, sy) - deckTop;
        if (clearH < minDeckHeadroom) minDeckHeadroom = clearH;
        if (clearH > maxDeckHeadroom) maxDeckHeadroom = clearH;
        if (clearH < lowHeadroomThreshold) {
          lowHeadroomPoints.push({ x: sx, y: sy, clearH });
        }
      }
    }
  }
  if (lowHeadroomPoints.length > 0) {
    lowHeadroomPoints.sort((a, b) => a.clearH - b.clearH);
    const worst = lowHeadroomPoints[0];
    pushWarning(
      'LOW_HEADROOM',
      `Low Headroom Zone (min ${Math.round(worst.clearH)} mm)`,
      `${lowHeadroomPoints.length} deck sample point(s) have < ${lowHeadroomThreshold} mm clear height below ceiling/roof soffit (lowest ${Math.round(worst.clearH)} mm). Consider StoreFloor Compact (159 mm) or trimming perimeter.`,
      worst.x,
      worst.y,
      'headroom'
    );
  }

  let collarTieHeight = null;
  let collarClearanceMm = null;
  if (loft.collarTieEnabled && Number(loft.collarTieHeight) > 0) {
    collarTieHeight = Number(loft.collarTieHeight);
    collarClearanceMm = Math.round(collarTieHeight - deckTop);
    const humanH = Number(system.humanHeightMm ?? 1820);
    if (collarClearanceMm < humanH) {
      pushWarning(
        'COLLAR_TIE_HEADROOM',
        `Collar-Tie Clear Height (${collarClearanceMm} mm)`,
        `Clear height beneath horizontal collar ties is ${collarClearanceMm} mm (< ${humanH} mm standing reference). StoreFloor Compact (159 mm) recovers +${Math.max(0, Math.round(supportHeight - 159))} mm headroom.`,
        (deckMinX + deckMaxX) * 0.5,
        (deckMinY + deckMaxY) * 0.5,
        'collar-tie'
      );
    }
  }

  // 14b. Existing Flooring Step-Transition Advisory
  if (existingFloorZones.length > 0 && deckCells.length > 0) {
    const adjStepped = existingFloorZones.filter((ef) => {
      if (Math.abs(deckTop - ef.heightMm) <= 25) return false;
      return deckCells.some((c) => {
        const dx = Math.max(0, c.x - (ef.x + ef.w), ef.x - (c.x + c.w));
        const dy = Math.max(0, c.y - (ef.y + ef.h), ef.y - (c.y + c.h));
        return Math.hypot(dx, dy) <= 300;
      });
    });
    if (adjStepped.length > 0) {
      const first = adjStepped[0];
      const stepMm = Math.round(deckTop - first.heightMm);
      pushWarning(
        'EXISTING_FLOOR_STEP_EDGE',
        `Step Transition to Existing Flooring (${stepMm > 0 ? '+' : ''}${stepMm} mm)`,
        `${adjStepped.length} existing floor zone(s) sit at Z=${Math.round(first.heightMm)} mm beside StoreFloor at Z=${Math.round(deckTop)} mm (${Math.abs(stepMm)} mm step). Note: direct-on-joist planks compress insulation underneath.`,
        first.x + first.w * 0.5,
        first.y + first.h * 0.5,
        first.id
      );
    }
  }

  // 15. Headroom Contours
  const headroomContours = computeHeadroomContours(loft, deckTop, [500, 1000, 1500, 1800], 200);
  const roofRidgeInfo = getRoofRidgeInfo(loft);

  // 16. Cut-Beam FFD Packing
  const fullBeams = beams.filter((b) => !b.isCut);
  const cutBeams = beams.filter((b) => b.isCut);
  const cutBins = packCutBeamsFFD(cutBeams, beamMaxLen, config.crossBeam.sawKerfMm);

  return {
    config,
    boardSpec,
    supportPreset,
    supportHeight,
    boardThickness,
    deckTop,
    beamSpacingY,
    airGap,
    boardStartX,
    boardStartY,
    joists,
    trimmers,
    eavesRects,
    roofRidgeInfo,
    resolvedDeckZones,
    existingFloorZones,
    existingFloorAreaM2,
    existingFloorSavedDeckM2,
    deckExclusions,
    verticalNotchPenetrations,
    deckCells,
    deckBBox,
    deckAreaM2,
    perimeterEdges,
    expandedDiagonals,
    diagonalProjections,
    beamRows,
    beamSegments,
    beams,
    fullBeams,
    cutBeams,
    cutBins,
    supports,
    boards,
    skippedThinPlanks,
    thinPlanks,
    kerbs,
    skylightFrustum,
    daylightClipping,
    headroomContours,
    headroomStats: {
      minMm: Number.isFinite(minDeckHeadroom) ? Math.round(minDeckHeadroom) : 0,
      maxMm: Number.isFinite(maxDeckHeadroom) ? Math.round(maxDeckHeadroom) : 0,
      collarTieHeight,
      collarClearanceMm,
    },
    errors,
    warnings,
    hasBlockingErrors: errors.length > 0,
  };
}

/**
 * Snaps an existing flooring rectangle to sound joists + beam rows ('joist'),
 * laid plank seams + beam rows ('plank'), or full plank widths & lengths ('full-plank').
 */
export function snapExistingFloorZone(zone, project, solution, mode = 'joist') {
  if (!zone) return zone;
  const loft = project?.loft || {};
  const widthX = Number(loft.widthX) || 6000;
  const lengthY = Number(loft.lengthY) || 6400;
  const beamSpacingY = solution?.beamSpacingY || 600;
  const boardLen = solution?.boardSpec?.length || 1200;
  const laidWidth = solution?.boardSpec?.laidWidth || 320;
  const stepY = mode === 'full-plank' ? boardLen : beamSpacingY;
  const boardStartX = solution?.boardStartX ?? (solution?.deckBBox?.minX || 0);
  const boardStartY = solution?.boardStartY ?? (solution?.deckBBox?.minY || 0);
  const joists = (solution?.joists || []).filter((j) => j.isSound);

  const isPlankX = mode === 'plank' || mode === 'full-plank';
  const snapXCoord = (val) => {
    if (isPlankX) {
      const k = Math.round((val - boardStartX) / laidWidth);
      return clamp(Math.round(boardStartX + k * laidWidth), 0, widthX);
    }
    if (joists.length > 0) {
      let best = joists[0].x;
      let bestD = Math.abs(val - best);
      for (const j of joists) {
        const d = Math.abs(val - j.x);
        if (d < bestD) {
          bestD = d;
          best = j.x;
        }
      }
      return clamp(Math.round(best), 0, widthX);
    }
    return clamp(Math.round(val / 50) * 50, 0, widthX);
  };

  const snapYCoord = (val) => {
    const k = Math.round((val - boardStartY) / stepY);
    return clamp(Math.round(boardStartY + k * stepY), 0, lengthY);
  };

  let x1 = snapXCoord(zone.x);
  let x2 = snapXCoord(zone.x + zone.w);
  if (x2 <= x1 + 50) {
    if (isPlankX) {
      if (x1 + laidWidth <= widthX) {
        x2 = x1 + laidWidth;
      } else {
        x1 = clamp(x1 - laidWidth, 0, Math.max(0, widthX - laidWidth));
        x2 = clamp(x1 + laidWidth, 0, widthX);
      }
    } else if (joists.length > 0) {
      const nextJ = joists.find((j) => j.x > x1 + 50);
      x2 = nextJ ? nextJ.x : clamp(x1 + (project?.joists?.spacing || 600), 0, widthX);
    } else {
      x2 = clamp(x1 + 600, 0, widthX);
    }
  }

  let y1 = snapYCoord(zone.y);
  let y2 = snapYCoord(zone.y + zone.h);
  if (y2 <= y1 + 50) {
    if (y1 + stepY <= lengthY) {
      y2 = y1 + stepY;
    } else {
      y1 = clamp(y1 - stepY, 0, Math.max(0, lengthY - stepY));
      y2 = clamp(y1 + stepY, 0, lengthY);
    }
  }

  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    w: Math.max(100, Math.abs(x2 - x1)),
    h: Math.max(100, Math.abs(y2 - y1)),
  };
}

function snapCoordToPhase(val, origin, step, maxStart) {
  let k = Math.round((val - origin) / step);
  let v = Math.round(origin + k * step);
  while (v < 0 && v + step <= maxStart) v += step;
  while (v > maxStart && v - step >= 0) v -= step;
  if (v < 0 || v > maxStart) {
    return clamp(Math.round(val / 50) * 50, 0, maxStart);
  }
  return v;
}

/**
 * Snaps a rectangular deck zone to an enclosing joist or existing board-grid origin +
 * whole multiples of plank width (X) and full plank length (Y, or half-board beamSpacingY if fullLength=false).
 */
export function snapDeckZoneToPlanks(zone, project, solution, options = {}) {
  if (!zone || Array.isArray(zone.points)) return zone;
  const { fullLength = true } = options;
  const loft = project?.loft || {};
  const widthX = Number(loft.widthX) || 6000;
  const lengthY = Number(loft.lengthY) || 6400;
  const laidWidth = solution?.boardSpec?.laidWidth || 320;
  const beamSpacingY = solution?.beamSpacingY || 600;
  const boardLen = solution?.boardSpec?.length || 1200;
  const stepY = fullLength ? boardLen : beamSpacingY;
  const joists = (solution?.joists || []).filter((j) => j.isSound);

  const otherDecks = (project?.deckZones || []).filter(
    (dz) => dz.enabled !== false && !dz.isCutout && dz.mode !== 'cutout' && dz.id !== zone.id
  );

  let sx;
  let sy;
  if (otherDecks.length > 0 && solution) {
    const originX = solution.boardStartX ?? (solution.deckBBox?.minX || 0);
    const originY = solution.boardStartY ?? (solution.deckBBox?.minY || 0);
    sx = snapCoordToPhase(zone.x, originX, laidWidth, Math.max(0, widthX - laidWidth));
    sy = snapCoordToPhase(zone.y, originY, stepY, Math.max(0, lengthY - stepY));
  } else {
    sx = Math.round(zone.x / 50) * 50;
    if (joists.length > 0) {
      let bestJ = joists[0].x;
      let bestD = Math.abs(zone.x - bestJ);
      for (const j of joists) {
        const d = Math.abs(zone.x - j.x);
        if (d < bestD) {
          bestD = d;
          bestJ = j.x;
        }
      }
      sx = bestJ;
    }
    sx = clamp(Math.round(sx), 0, Math.max(0, widthX - laidWidth));
    sy = clamp(Math.round(zone.y / 50) * 50, 0, Math.max(0, lengthY - stepY));
  }

  const maxPlanksW = Math.max(1, Math.floor((widthX - sx) / laidWidth)) * laidWidth;
  const targetW = clamp(
    Math.max(1, Math.round(zone.w / laidWidth)) * laidWidth,
    laidWidth,
    maxPlanksW
  );

  const maxStepsH = Math.max(1, Math.floor((lengthY - sy) / stepY)) * stepY;
  const targetH = clamp(Math.max(1, Math.round(zone.h / stepY)) * stepY, stepY, maxStepsH);

  return { x: sx, y: sy, w: targetW, h: targetH };
}

/**
 * Creates a rectangular deck zone sized to exact whole multiples of laid plank width × full plank length
 * (`planksW × laidWidth` by `planksL × boardLength`), phase-locked to existing deck zones or sound joists.
 */
export function createFullPlankDeckZone(project, solution, options = {}) {
  const { planksW = 4, planksL = 2, x = null, y = null, name = null, id = null } = options;
  const loft = project?.loft || {};
  const widthX = Number(loft.widthX) || 6000;
  const lengthY = Number(loft.lengthY) || 6400;
  const boardType = project?.system?.boardType || 'superior_p4';
  const boardSpec =
    solution?.boardSpec || DEFAULT_CONFIG.boards[boardType] || DEFAULT_CONFIG.boards.superior_p4;
  const laidWidth = boardSpec.laidWidth;
  const boardLen = boardSpec.length;

  const maxCountW = Math.max(1, Math.floor(widthX / laidWidth));
  const maxCountL = Math.max(1, Math.floor(lengthY / boardLen));
  const countW = clamp(Math.round(Number(planksW) || 4), 1, maxCountW);
  const countL = clamp(Math.round(Number(planksL) || 2), 1, maxCountL);
  const w = countW * laidWidth;
  const h = countL * boardLen;
  const maxX = Math.max(0, widthX - w);
  const maxY = Math.max(0, lengthY - h);

  const existingDecks = (project?.deckZones || []).filter(
    (dz) => dz.enabled !== false && !dz.isCutout && dz.mode !== 'cutout'
  );
  const resolvedJoists = solution?.joists || buildJoists(project, mergeConfig()).joists;
  const joists = resolvedJoists.filter((j) => j.isSound);

  const pickSoundJoist = (targetX) => {
    const valid = joists.filter((j) => j.x >= 0 && j.x <= maxX + 1);
    const pool = valid.length > 0 ? valid : joists;
    if (pool.length === 0) return clamp(Math.round(targetX / 50) * 50, 0, maxX);
    let best = pool[0].x;
    let bestD = Math.abs(targetX - best);
    for (const j of pool) {
      const d = Math.abs(targetX - j.x);
      if (d < bestD) {
        bestD = d;
        best = j.x;
      }
    }
    return clamp(Math.round(best), 0, maxX);
  };

  let sx;
  let sy;
  if (x != null && y != null) {
    if (existingDecks.length > 0 && solution) {
      const originX = solution.boardStartX ?? (solution.deckBBox?.minX || 0);
      const originY = solution.boardStartY ?? (solution.deckBBox?.minY || 0);
      sx = snapCoordToPhase(x, originX, laidWidth, maxX);
      sy = snapCoordToPhase(y, originY, boardLen, maxY);
    } else {
      sx = pickSoundJoist(x);
      sy = clamp(Math.round(y / 50) * 50, 0, maxY);
    }
  } else if (existingDecks.length > 0 && solution?.deckBBox?.w > 0) {
    const bb = solution.deckBBox;
    const originX = solution.boardStartX ?? bb.minX;
    const originY = solution.boardStartY ?? bb.minY;
    const rightX = originX + Math.ceil((bb.maxX - originX) / laidWidth) * laidWidth;
    const topY = originY + Math.ceil((bb.maxY - originY) / boardLen) * boardLen;

    const candidates = [
      { x: rightX, y: originY },
      { x: originX, y: originY - h },
      { x: originX, y: topY },
      { x: originX - w, y: originY },
    ];

    const overlapsExisting = (cx, cy) =>
      existingDecks.some((dz) => {
        if (Array.isArray(dz.points)) return false;
        return rectIntersectsRect({ x: cx, y: cy, w, h }, dz, -1);
      });

    const chosen = candidates.find(
      (c) =>
        c.x >= -0.5 &&
        c.x <= maxX + 0.5 &&
        c.y >= -0.5 &&
        c.y <= maxY + 0.5 &&
        !overlapsExisting(c.x, c.y)
    );

    if (chosen) {
      sx = clamp(Math.round(chosen.x), 0, maxX);
      sy = clamp(Math.round(chosen.y), 0, maxY);
    } else {
      sx = snapCoordToPhase((widthX - w) * 0.5, originX, laidWidth, maxX);
      sy = snapCoordToPhase((lengthY - h) * 0.5, originY, boardLen, maxY);
    }
  } else {
    sx = pickSoundJoist((widthX - w) * 0.5);
    sy = clamp(Math.round(((lengthY - h) * 0.5) / 50) * 50, 0, maxY);
  }

  return {
    id: id || `deck-${Date.now()}`,
    name: name || `Deck ${(project?.deckZones?.length || 0) + 1}`,
    type: 'rect',
    x: Math.round(sx),
    y: Math.round(sy),
    w: Math.round(w),
    h: Math.round(h),
    enabled: true,
  };
}

/**
 * Evaluates candidate boardOffsetX values [0 .. laidWidth-10] in 10 mm increments
 * to minimize thin cut slivers and total boards required.
 */
export function suggestOptimalBoardOffsetX(project, configOverrides = {}) {
  const config = mergeConfig(configOverrides);
  const boardType = project.system?.boardType || 'superior_p4';
  const boardSpec = config.boards[boardType] || config.boards.superior_p4;
  const laidWidth = boardSpec.laidWidth;
  const avoidThin = project.system?.avoidThinPlanks !== false;
  const minPlankW = Number(
    project.system?.minPlankWidthMm ?? config.thresholds.minPlankWidthMm ?? 100
  );

  let best = null;
  for (let off = 0; off < laidWidth; off += 10) {
    const trial = {
      ...project,
      system: { ...(project.system || {}), avoidThinPlanks: avoidThin },
      grid: { ...(project.grid || {}), boardOffsetX: off },
    };
    const res = solveProject(trial, configOverrides);
    let minRippedW = laidWidth;
    let rippedCount = 0;
    let cutPlanksCount = 0;
    for (const b of res.boards) {
      if (b.isRipped) {
        rippedCount += 1;
        if (b.w < minRippedW) minRippedW = b.w;
      }
      if (b.isRipped || b.isShortened || b.isNotched) {
        cutPlanksCount += 1;
      }
    }
    const thinCount = res.thinPlanks.length;
    const skippedCount = res.skippedThinPlanks.length;
    const narrowPenalty = minRippedW < minPlankW ? (minPlankW - minRippedW) * 25 : 0;
    const score = avoidThin
      ? res.errors.length * 10000 +
        cutPlanksCount * 60 +
        rippedCount * 45 +
        res.boards.length * 40 +
        skippedCount * 10 +
        off * 0.01
      : res.errors.length * 10000 +
        thinCount * 1000 +
        narrowPenalty +
        rippedCount * 15 +
        res.boards.length * 20 +
        off * 0.01;

    if (!best || score < best.score) {
      best = {
        boardOffsetX: off,
        score,
        thinCount,
        skippedCount,
        minRippedWidthMm: Math.round(minRippedW * 10) / 10,
        rippedCount,
        cutPlanksCount,
        boardCount: res.boards.length,
      };
    }
  }
  return (
    best || {
      boardOffsetX: 0,
      thinCount: 0,
      skippedCount: 0,
      minRippedWidthMm: laidWidth,
      rippedCount: 0,
      cutPlanksCount: 0,
      boardCount: 0,
    }
  );
}

/**
 * Evaluates candidate gridOffsetY (and boardOffsetX) values to suggest an optimal grid
 * that aligns to the loft hatch hinge, minimizes hard errors, beam cuts, diagonal clashes, and thin planks.
 */
export function suggestOptimalGridOffset(project, configOverrides = {}) {
  const config = mergeConfig(configOverrides);
  const boardType = project.system?.boardType || 'superior_p4';
  const beamSpacingY = (config.boards[boardType] || config.boards.superior_p4).beamSpacingY;

  const candidatesY = new Set([0]);
  for (let y = -Math.floor(beamSpacingY / 2); y <= Math.floor(beamSpacingY / 2); y += 50) {
    candidatesY.add(y);
  }

  // Add candidate aligned directly to loft hatch hinge edge
  const deckZones = resolveDeckZones(project, config.boards[boardType] || config.boards.superior_p4);
  const cells = decomposeRectilinearZonesToCells(deckZones);
  const deckMinY = cells.reduce((m, c) => Math.min(m, c.y), Infinity);
  const hatch = project.hatch?.enabled !== false ? project.hatch : null;
  if (hatch && Number.isFinite(deckMinY)) {
    const hingeEdge = hatch.hingeEdge || 'bottom';
    const alignYs =
      hingeEdge === 'left' || hingeEdge === 'right'
        ? [hatch.y, hatch.y + hatch.h]
        : [hingeEdge === 'top' ? hatch.y + hatch.h : hatch.y];
    for (const targetY of alignYs) {
      const modOffset = (((targetY - deckMinY) % beamSpacingY) + beamSpacingY) % beamSpacingY;
      const centered = modOffset > beamSpacingY * 0.5 ? modOffset - beamSpacingY : modOffset;
      candidatesY.add(Math.round(centered));
    }
  }

  let best = null;
  for (const candY of candidatesY) {
    const trial = {
      ...project,
      grid: { ...(project.grid || {}), gridOffsetY: candY, gridOffsetX: 0 },
    };
    const res = solveProject(trial, configOverrides);
    const totalBeamsPurchased = res.fullBeams.length + res.cutBins.length;
    const notchedCount = res.boards.filter((b) => b.isNotched).length;
    const score =
      res.errors.length * 10000 +
      res.cutBeams.length * 40 +
      totalBeamsPurchased * 10 +
      notchedCount * 5 +
      res.warnings.length * 3 +
      Math.abs(candY) * 0.01;

    if (!best || score < best.score) {
      best = {
        gridOffsetX: 0,
        gridOffsetY: candY,
        score,
        errors: res.errors.length,
        warnings: res.warnings.length,
        cutBeams: res.cutBeams.length,
        totalBeamsPurchased,
      };
    }
  }

  const chosen = best || { gridOffsetX: 0, gridOffsetY: 0, score: 0 };
  const optX = suggestOptimalBoardOffsetX(
    {
      ...project,
      grid: {
        ...(project.grid || {}),
        gridOffsetX: chosen.gridOffsetX,
        gridOffsetY: chosen.gridOffsetY,
      },
    },
    configOverrides
  );
  return {
    ...chosen,
    boardOffsetX: optX.boardOffsetX,
  };
}
