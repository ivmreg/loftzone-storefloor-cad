/**
 * Pure Headless Loft Geometry & 3D Domain Engine (Zero DOM dependencies).
 *
 * Right-handed 3D Coordinate System:
 *   X axis: Perpendicular to ceiling joists (StoreFloor Cross-Beams run along X)
 *   Y axis: Parallel to ceiling joists (Loft boards run along Y)
 *   Z axis: Vertical height above top face of ceiling joists (Z = 0 = joist top)
 */

import {
  EPS,
  clamp,
  rectToPolygon,
  polygonArea,
  ensureCCW,
  polygonBBox,
  polygonCentroid,
  pointInPolygon,
  clipPolygonByConvex,
  subtractConvexFromPolygons,
  convexHull2D,
  expandConvexPolygon,
  rectIntersectsRect,
  polygonIntersectsRect,
  pointToRectDistance,
  segmentDistanceToRect,
  zoneToPolygon,
  decomposeRectilinearZonesToCells,
  extractPerimeterEdges,
  getHorizontalIntervalsAtY,
  subtractIntervals,
} from './geometry.js';

export {
  EPS,
  clamp,
  rectToPolygon,
  polygonArea,
  ensureCCW,
  polygonBBox,
  polygonCentroid,
  pointInPolygon,
  clipPolygonByConvex,
  subtractConvexFromPolygons,
  convexHull2D,
  expandConvexPolygon,
  rectIntersectsRect,
  polygonIntersectsRect,
  pointToRectDistance,
  segmentDistanceToRect,
  zoneToPolygon,
  decomposeRectilinearZonesToCells,
  extractPerimeterEdges,
  getHorizontalIntervalsAtY,
  subtractIntervals,
};

function degToRad(deg) {
  return (deg * Math.PI) / 180;
}

function evalGableSideHeight(loft, x, y) {
  const widthX = Math.max(1, loft.widthX || 4800);
  const lengthY = Math.max(1, loft.lengthY || 5600);
  const eavesH = loft.eavesHeight ?? 150;
  const ridgeAxis = loft.ridgeAxis || 'x';
  const pitch1 = clamp(loft.pitchDeg ?? 35, 5, 75);
  const tan1 = Math.tan(degToRad(pitch1));

  const span = ridgeAxis === 'y' ? widthX : lengthY;
  const coord = ridgeAxis === 'y' ? clamp(x, 0, span) : clamp(y, 0, span);
  const defaultRidge = span * 0.5;
  const ridgePos = clamp(loft.ridgePos ?? defaultRidge, 1, span - 1);

  if (loft.pitchDeg2 != null) {
    const tan2 = Math.tan(degToRad(clamp(loft.pitchDeg2, 5, 75)));
    return Math.min(eavesH + coord * tan1, eavesH + (span - coord) * tan2);
  }

  if (Math.abs(ridgePos - defaultRidge) <= 1e-3) {
    return eavesH + Math.min(coord, span - coord) * tan1;
  }

  const ridgeHeight = eavesH + ridgePos * tan1;
  if (coord <= ridgePos) {
    return eavesH + coord * tan1;
  }
  const frac = (span - coord) / Math.max(1, span - ridgePos);
  return eavesH + frac * (ridgeHeight - eavesH);
}

/**
 * Evaluates roof soffit height Z_roof(x, y) above joist top (Z = 0) in mm.
 * Supports: 'gable', 'mono-pitch', 'hipped', 'gable-hip'.
 */
export function evaluateRoofHeight(loft, x, y) {
  const widthX = Math.max(1, loft.widthX || 4800);
  const lengthY = Math.max(1, loft.lengthY || 5600);
  const eavesH = loft.eavesHeight ?? 150;
  const profile = loft.roofProfile || 'gable';
  const ridgeAxis = loft.ridgeAxis || 'x'; // 'x' = ridge runs parallel to X (eaves at Y=0 and Y=lengthY); 'y' = ridge parallel to Y (eaves at X=0 and X=widthX)
  const pitch1 = clamp(loft.pitchDeg ?? 35, 5, 75);
  const tan1 = Math.tan(degToRad(pitch1));

  if (profile === 'mono-pitch') {
    const span = ridgeAxis === 'y' ? widthX : lengthY;
    const coord = ridgeAxis === 'y' ? clamp(x, 0, span) : clamp(y, 0, span);
    const highSide = loft.monoHighSide || 'max';
    const distFromEaves = highSide === 'min' ? span - coord : coord;
    return eavesH + distFromEaves * tan1;
  }

  if (profile === 'hipped') {
    const pitch2 = loft.pitchDeg2 != null ? clamp(loft.pitchDeg2, 5, 75) : pitch1;
    const tan2 = Math.tan(degToRad(pitch2));
    const hipPitch = loft.hipPitchDeg != null ? clamp(loft.hipPitchDeg, 5, 75) : pitch1;
    const tanHip = Math.tan(degToRad(hipPitch));
    const cx = clamp(x, 0, widthX);
    const cy = clamp(y, 0, lengthY);

    if (ridgeAxis === 'y') {
      const zX1 = eavesH + cx * tan1;
      const zX2 = eavesH + (widthX - cx) * tan2;
      const zY1 = eavesH + cy * tanHip;
      const zY2 = eavesH + (lengthY - cy) * tanHip;
      return Math.min(zX1, zX2, zY1, zY2);
    } else {
      const zY1 = eavesH + cy * tan1;
      const zY2 = eavesH + (lengthY - cy) * tan2;
      const zX1 = eavesH + cx * tanHip;
      const zX2 = eavesH + (widthX - cx) * tanHip;
      return Math.min(zY1, zY2, zX1, zX2);
    }
  }

  if (profile === 'gable-hip') {
    const hipEnd = loft.hipEnd || 'max';
    const hipPitch = loft.hipPitchDeg != null ? clamp(loft.hipPitchDeg, 5, 75) : pitch1;
    const tanHip = Math.tan(degToRad(hipPitch));
    const cx = clamp(x, 0, widthX);
    const cy = clamp(y, 0, lengthY);
    const zSide = evalGableSideHeight(loft, x, y);
    const zHip =
      ridgeAxis === 'y'
        ? eavesH + (hipEnd === 'min' ? cy : lengthY - cy) * tanHip
        : eavesH + (hipEnd === 'min' ? cx : widthX - cx) * tanHip;
    return Math.min(zSide, zHip);
  }

  // Default: 'gable'
  return evalGableSideHeight(loft, x, y);
}

/**
 * Evaluates effective ceiling clearance Z above joist top (Z = 0) in mm,
 * capping roof height at horizontal collar ties if enabled.
 */
export function evaluateEffectiveCeilingHeight(loft, x, y) {
  const zRoof = evaluateRoofHeight(loft, x, y);
  if (loft?.collarTieEnabled && Number(loft.collarTieHeight) > 0) {
    return Math.min(zRoof, Number(loft.collarTieHeight));
  }
  return zRoof;
}

/**
 * Returns ridge segment, hip rafter segments, gable ends, hip ends, and ridge height.
 */
export function getRoofRidgeInfo(loft) {
  const widthX = Math.max(1, loft?.widthX || 4800);
  const lengthY = Math.max(1, loft?.lengthY || 5600);
  const eavesH = loft?.eavesHeight ?? 150;
  const profile = loft?.roofProfile || 'gable';
  const ridgeAxis = loft?.ridgeAxis || 'x';
  const pitch1 = clamp(loft?.pitchDeg ?? 35, 5, 75);
  const hipPitch = loft?.hipPitchDeg != null ? clamp(loft.hipPitchDeg, 5, 75) : pitch1;
  const tanHip = Math.tan(degToRad(hipPitch));

  if (profile === 'mono-pitch') {
    const highSide = loft?.monoHighSide || 'max';
    const ridgeHeight =
      ridgeAxis === 'y'
        ? evaluateRoofHeight(loft, highSide === 'min' ? 0 : widthX, 0)
        : evaluateRoofHeight(loft, 0, highSide === 'min' ? 0 : lengthY);
    return {
      ridgeSegment: null,
      hipLines: [],
      gableEnds: [],
      hipEnds: [],
      ridgeHeight,
    };
  }

  const span = ridgeAxis === 'y' ? widthX : lengthY;
  const lengthAlongRidge = ridgeAxis === 'y' ? lengthY : widthX;
  const ridgePos = clamp(loft?.ridgePos ?? span * 0.5, 1, span - 1);
  const ridgeHeight =
    ridgeAxis === 'y'
      ? evalGableSideHeight(loft, ridgePos, 0)
      : evalGableSideHeight(loft, 0, ridgePos);

  if (profile === 'gable') {
    const ridgeSegment =
      ridgeAxis === 'y'
        ? { x1: ridgePos, y1: 0, z1: ridgeHeight, x2: ridgePos, y2: lengthY, z2: ridgeHeight }
        : { x1: 0, y1: ridgePos, z1: ridgeHeight, x2: widthX, y2: ridgePos, z2: ridgeHeight };
    return {
      ridgeSegment,
      hipLines: [],
      gableEnds: ridgeAxis === 'y' ? ['y-min', 'y-max'] : ['x-min', 'x-max'],
      hipEnds: [],
      ridgeHeight,
    };
  }

  if (profile === 'hipped') {
    const hipRun = clamp((ridgeHeight - eavesH) / Math.max(EPS, tanHip), 0, lengthAlongRidge * 0.5);
    const zApexMin = eavesH + hipRun * tanHip;
    const zApexMax = zApexMin;
    if (ridgeAxis === 'y') {
      const a1 = { x: ridgePos, y: hipRun, z: zApexMin };
      const a2 = { x: ridgePos, y: lengthY - hipRun, z: zApexMax };
      return {
        ridgeSegment: { x1: a1.x, y1: a1.y, z1: a1.z, x2: a2.x, y2: a2.y, z2: a2.z },
        hipLines: [
          { x1: a1.x, y1: a1.y, z1: a1.z, x2: 0, y2: 0, z2: eavesH },
          { x1: a1.x, y1: a1.y, z1: a1.z, x2: widthX, y2: 0, z2: eavesH },
          { x1: a2.x, y1: a2.y, z1: a2.z, x2: 0, y2: lengthY, z2: eavesH },
          { x1: a2.x, y1: a2.y, z1: a2.z, x2: widthX, y2: lengthY, z2: eavesH },
        ],
        gableEnds: [],
        hipEnds: ['y-min', 'y-max'],
        ridgeHeight: zApexMin,
      };
    } else {
      const a1 = { x: hipRun, y: ridgePos, z: zApexMin };
      const a2 = { x: widthX - hipRun, y: ridgePos, z: zApexMax };
      return {
        ridgeSegment: { x1: a1.x, y1: a1.y, z1: a1.z, x2: a2.x, y2: a2.y, z2: a2.z },
        hipLines: [
          { x1: a1.x, y1: a1.y, z1: a1.z, x2: 0, y2: 0, z2: eavesH },
          { x1: a1.x, y1: a1.y, z1: a1.z, x2: 0, y2: lengthY, z2: eavesH },
          { x1: a2.x, y1: a2.y, z1: a2.z, x2: widthX, y2: 0, z2: eavesH },
          { x1: a2.x, y1: a2.y, z1: a2.z, x2: widthX, y2: lengthY, z2: eavesH },
        ],
        gableEnds: [],
        hipEnds: ['x-min', 'x-max'],
        ridgeHeight: zApexMin,
      };
    }
  }

  // 'gable-hip'
  const hipEnd = loft?.hipEnd || 'max';
  const hipRun = clamp((ridgeHeight - eavesH) / Math.max(EPS, tanHip), 0, lengthAlongRidge);
  const zApex = eavesH + hipRun * tanHip;
  if (ridgeAxis === 'y') {
    if (hipEnd === 'min') {
      const apex = { x: ridgePos, y: hipRun, z: zApex };
      return {
        ridgeSegment: { x1: apex.x, y1: apex.y, z1: apex.z, x2: ridgePos, y2: lengthY, z2: ridgeHeight },
        hipLines: [
          { x1: apex.x, y1: apex.y, z1: apex.z, x2: 0, y2: 0, z2: eavesH },
          { x1: apex.x, y1: apex.y, z1: apex.z, x2: widthX, y2: 0, z2: eavesH },
        ],
        gableEnds: ['y-max'],
        hipEnds: ['y-min'],
        ridgeHeight,
      };
    }
    const apex = { x: ridgePos, y: lengthY - hipRun, z: zApex };
    return {
      ridgeSegment: { x1: ridgePos, y1: 0, z1: ridgeHeight, x2: apex.x, y2: apex.y, z2: apex.z },
      hipLines: [
        { x1: apex.x, y1: apex.y, z1: apex.z, x2: 0, y2: lengthY, z2: eavesH },
        { x1: apex.x, y1: apex.y, z1: apex.z, x2: widthX, y2: lengthY, z2: eavesH },
      ],
      gableEnds: ['y-min'],
      hipEnds: ['y-max'],
      ridgeHeight,
    };
  } else {
    if (hipEnd === 'min') {
      const apex = { x: hipRun, y: ridgePos, z: zApex };
      return {
        ridgeSegment: { x1: apex.x, y1: apex.y, z1: apex.z, x2: widthX, y2: ridgePos, z2: ridgeHeight },
        hipLines: [
          { x1: apex.x, y1: apex.y, z1: apex.z, x2: 0, y2: 0, z2: eavesH },
          { x1: apex.x, y1: apex.y, z1: apex.z, x2: 0, y2: lengthY, z2: eavesH },
        ],
        gableEnds: ['x-max'],
        hipEnds: ['x-min'],
        ridgeHeight,
      };
    }
    const apex = { x: widthX - hipRun, y: ridgePos, z: zApex };
    return {
      ridgeSegment: { x1: 0, y1: ridgePos, z1: ridgeHeight, x2: apex.x, y2: apex.y, z2: apex.z },
      hipLines: [
        { x1: apex.x, y1: apex.y, z1: apex.z, x2: widthX, y2: 0, z2: eavesH },
        { x1: apex.x, y1: apex.y, z1: apex.z, x2: widthX, y2: lengthY, z2: eavesH },
      ],
      gableEnds: ['x-min'],
      hipEnds: ['x-max'],
      ridgeHeight,
    };
  }
}

/**
 * Returns eaves ventilation exclusion rectangles along the eaves walls of the loft.
 */
export function getEavesExclusionRects(loft) {
  const m = Math.max(0, loft.eavesVentMargin || 0);
  if (m <= EPS) return [];
  const widthX = loft.widthX || 4800;
  const lengthY = loft.lengthY || 5600;
  const profile = loft.roofProfile || 'gable';
  const ridgeAxis = loft.ridgeAxis || 'x';
  const rects = [];

  if (profile === 'mono-pitch') {
    const highSide = loft.monoHighSide || 'max';
    if (ridgeAxis === 'y') {
      rects.push(
        highSide === 'min'
          ? { id: 'eaves-x-max', x: Math.max(0, widthX - m), y: 0, w: m, h: lengthY }
          : { id: 'eaves-x-min', x: 0, y: 0, w: m, h: lengthY }
      );
    } else {
      rects.push(
        highSide === 'min'
          ? { id: 'eaves-y-max', x: 0, y: Math.max(0, lengthY - m), w: widthX, h: m }
          : { id: 'eaves-y-min', x: 0, y: 0, w: widthX, h: m }
      );
    }
    return rects;
  }

  if (profile === 'hipped') {
    rects.push({ id: 'eaves-x-min', x: 0, y: 0, w: m, h: lengthY });
    rects.push({ id: 'eaves-x-max', x: Math.max(0, widthX - m), y: 0, w: m, h: lengthY });
    rects.push({ id: 'eaves-y-min', x: 0, y: 0, w: widthX, h: m });
    rects.push({ id: 'eaves-y-max', x: 0, y: Math.max(0, lengthY - m), w: widthX, h: m });
    return rects;
  }

  if (profile === 'gable-hip') {
    const hipEnd = loft.hipEnd || 'max';
    if (ridgeAxis === 'y') {
      rects.push({ id: 'eaves-x-min', x: 0, y: 0, w: m, h: lengthY });
      rects.push({ id: 'eaves-x-max', x: Math.max(0, widthX - m), y: 0, w: m, h: lengthY });
      rects.push(
        hipEnd === 'min'
          ? { id: 'eaves-y-min', x: 0, y: 0, w: widthX, h: m }
          : { id: 'eaves-y-max', x: 0, y: Math.max(0, lengthY - m), w: widthX, h: m }
      );
    } else {
      rects.push({ id: 'eaves-y-min', x: 0, y: 0, w: widthX, h: m });
      rects.push({ id: 'eaves-y-max', x: 0, y: Math.max(0, lengthY - m), w: widthX, h: m });
      rects.push(
        hipEnd === 'min'
          ? { id: 'eaves-x-min', x: 0, y: 0, w: m, h: lengthY }
          : { id: 'eaves-x-max', x: Math.max(0, widthX - m), y: 0, w: m, h: lengthY }
      );
    }
    return rects;
  }

  // Gable
  if (ridgeAxis === 'y') {
    rects.push({ id: 'eaves-x-min', x: 0, y: 0, w: m, h: lengthY });
    rects.push({ id: 'eaves-x-max', x: Math.max(0, widthX - m), y: 0, w: m, h: lengthY });
  } else {
    rects.push({ id: 'eaves-y-min', x: 0, y: 0, w: widthX, h: m });
    rects.push({ id: 'eaves-y-max', x: 0, y: Math.max(0, lengthY - m), w: widthX, h: m });
  }
  return rects;
}

/**
 * Generates ceiling joists & perpendicular trimmers around floor openings (laylight, hatch).
 * Enforces LoftZone's minimum sound joist spec: width >= 32 mm, depth >= 50 mm.
 */
export function buildJoists(project, config) {
  const loft = project.loft || {};
  const jCfg = project.joists || {};
  const minW = config?.joists?.minSoundWidthMm ?? 32;
  const minD = config?.joists?.minSoundDepthMm ?? 50;
  const widthX = loft.widthX || 4800;
  const lengthY = loft.lengthY || 5600;

  let rawJoists = [];
  if (jCfg.mode === 'custom' && Array.isArray(jCfg.custom) && jCfg.custom.length > 0) {
    rawJoists = jCfg.custom.map((j, idx) => ({
      id: j.id || `J-${idx + 1}`,
      x: Number(j.x) || 0,
      width: Number(j.width ?? jCfg.width ?? 47),
      depth: Number(j.depth ?? jCfg.depth ?? 100),
      dz: Number(j.dz ?? 0),
    }));
  } else {
    const spacing = Math.max(100, Number(jCfg.spacing ?? 600));
    const width = Number(jCfg.width ?? 47);
    const depth = Number(jCfg.depth ?? 100);
    const startOffset = Number(jCfg.startOffset ?? 0);
    let idx = 1;
    for (let x = startOffset; x <= widthX + 1e-3; x += spacing) {
      rawJoists.push({
        id: `J-${idx++}`,
        x: Math.round(x * 1000) / 1000,
        width,
        depth,
        dz: 0,
      });
    }
  }

  rawJoists.sort((a, b) => a.x - b.x);

  // Openings that interrupt joists at Z = 0
  const openings = [];
  const laylight = project.skylight?.enabled !== false ? project.skylight?.laylight : null;
  if (laylight && laylight.enabled !== false && laylight.w > EPS && laylight.h > EPS) {
    openings.push({
      id: 'laylight',
      label: 'Skylight Laylight',
      x: laylight.x,
      y: laylight.y,
      w: laylight.w,
      h: laylight.h,
      trimmerWidth: laylight.trimmerWidth ?? 47,
    });
  }
  const hatch = project.hatch?.enabled !== false ? project.hatch : null;
  if (hatch && hatch.w > EPS && hatch.h > EPS) {
    openings.push({
      id: 'hatch',
      label: 'Loft Hatch',
      x: hatch.x,
      y: hatch.y,
      w: hatch.w,
      h: hatch.h,
      trimmerWidth: hatch.trimmerWidth ?? 47,
    });
  }

  const joists = rawJoists.map((j) => {
    const halfW = j.width / 2;
    const jLeft = j.x - halfW;
    const jRight = j.x + halfW;
    const isSound = j.width >= minW && j.depth >= minD;

    // Split joist Y span [0, lengthY] around openings intersecting [jLeft, jRight]
    let spans = [[0, lengthY]];
    for (const op of openings) {
      if (jRight > op.x + 1 && jLeft < op.x + op.w - 1) {
        spans = subtractIntervals(spans, [[op.y, op.y + op.h]], 1);
      }
    }

    return {
      ...j,
      isSound,
      spans,
      interrupted: spans.length !== 1 || spans[0][0] > 0.5 || spans[0][1] < lengthY - 0.5,
    };
  });

  // Build perpendicular trimmer timbers framing top/bottom & flanking sides of each opening
  const trimmers = [];
  for (const op of openings) {
    const tw = op.trimmerWidth;
    // Find flanking continuous joists left and right of the opening
    const leftJoist = [...joists].reverse().find((j) => j.x + j.width / 2 <= op.x + 2);
    const rightJoist = joists.find((j) => j.x - j.width / 2 >= op.x + op.w - 2);
    const spanX1 = leftJoist ? leftJoist.x : Math.max(0, op.x - tw);
    const spanX2 = rightJoist ? rightJoist.x : Math.min(widthX, op.x + op.w + tw);

    trimmers.push({
      id: `trim-${op.id}-bottom`,
      openingId: op.id,
      x: spanX1,
      y: op.y - tw,
      w: Math.max(tw, spanX2 - spanX1),
      h: tw,
    });
    trimmers.push({
      id: `trim-${op.id}-top`,
      openingId: op.id,
      x: spanX1,
      y: op.y + op.h,
      w: Math.max(tw, spanX2 - spanX1),
      h: tw,
    });
  }

  return { joists, trimmers, openings };
}

/**
 * Checks whether a joist has solid timber covering a Y range [yMin, yMax].
 */
export function joistCoversY(joist, yMin, yMax) {
  if (!joist || !joist.spans) return false;
  for (const [s0, s1] of joist.spans) {
    if (yMin >= s0 - 1e-3 && yMax <= s1 + 1e-3) return true;
  }
  return false;
}

/**
 * Expands user diagonal definitions (individual struts and repeating W-truss arrays)
 * into concrete 3D strut instances.
 */
export function expandDiagonals(project, joists) {
  const out = [];
  const lengthY = project.loft?.lengthY || 5600;
  const items = project.diagonals || [];

  for (const d of items) {
    if (d.enabled === false) continue;
    const width = Math.max(20, Number(d.width ?? 47));
    const depth = Math.max(20, Number(d.depth ?? 75));
    const gangNailRadius = Math.max(0, Number(d.gangNailRadius ?? 0));

    if (d.mode === 'truss-array') {
      const startIdx = Math.max(0, Number(d.startJoistIndex ?? 0));
      const endIdx = Math.min(joists.length - 1, Number(d.endJoistIndex ?? joists.length - 1));
      const step = Math.max(1, Number(d.joistStep ?? 1));
      const legs = Array.isArray(d.legs) && d.legs.length > 0
        ? d.legs
        : [
            {
              dx1: Number(d.dx1 ?? 0),
              y1: Number(d.y1 ?? 1400),
              z1: Number(d.z1 ?? 0),
              dx2: Number(d.dx2 ?? 0),
              y2: Number(d.y2 ?? 900),
              z2: Number(d.z2 ?? 1100),
            },
            {
              dx1: Number(d.dx1 ?? 0),
              y1: Number(d.y1 ?? 1400),
              z1: Number(d.z1 ?? 0),
              dx2: Number(d.dx2 ?? 0),
              y2: Number(d.y2Alt ?? 2400),
              z2: Number(d.z2Alt ?? 1500),
            },
          ];

      for (let i = startIdx; i <= endIdx; i += step) {
        const joist = joists[i];
        if (!joist) continue;
        legs.forEach((leg, legIdx) => {
          out.push({
            id: `${d.id}-j${i}-l${legIdx}`,
            sourceId: d.id,
            name: `${d.name || 'Truss Web'} (${joist.id})`,
            mode: 'truss-array',
            x1: joist.x + (leg.dx1 || 0),
            y1: leg.y1,
            z1: leg.z1 ?? 0,
            x2: joist.x + (leg.dx2 || 0),
            y2: leg.y2,
            z2: leg.z2,
            width,
            depth,
            gangNailRadius,
          });
          if (d.mirrorY) {
            out.push({
              id: `${d.id}-j${i}-l${legIdx}-m`,
              sourceId: d.id,
              name: `${d.name || 'Truss Web'} (${joist.id} opp.)`,
              mode: 'truss-array',
              x1: joist.x + (leg.dx1 || 0),
              y1: lengthY - leg.y1,
              z1: leg.z1 ?? 0,
              x2: joist.x + (leg.dx2 || 0),
              y2: lengthY - leg.y2,
              z2: leg.z2,
              width,
              depth,
              gangNailRadius,
            });
          }
        });
      }
    } else {
      out.push({
        id: d.id,
        sourceId: d.id,
        name: d.name || 'Diagonal Strut',
        mode: 'single',
        x1: Number(d.x1),
        y1: Number(d.y1),
        z1: Number(d.z1 ?? 0),
        x2: Number(d.x2),
        y2: Number(d.y2),
        z2: Number(d.z2),
        width,
        depth,
        gangNailRadius,
      });
    }
  }
  return out;
}

/**
 * Exact 3D intersection of an inclined rectangular timber prism (P1 -> P2, width × depth)
 * with horizontal plane Z = zPlane.
 *
 * Returns null if the timber does not reach zPlane, or:
 * { center: { x, y }, shift: { dx, dy }, polygon: [{x, y}...], bbox }
 */
export function sliceDiagonalAtZ(strut, zPlane) {
  let { x1, y1, z1, x2, y2, z2 } = strut;
  const width = Math.max(10, strut.width ?? 47);
  const depth = Math.max(10, strut.depth ?? 75);

  if (z2 < z1) {
    [x1, x2] = [x2, x1];
    [y1, y2] = [y2, y1];
    [z1, z2] = [z2, z1];
  }

  const dx = x2 - x1;
  const dy = y2 - y1;
  const dz = z2 - z1;
  const len = Math.hypot(dx, dy, dz);
  if (len < EPS) return null;

  // Handle nearly-horizontal member
  if (Math.abs(dz) < 1e-4) {
    if (Math.abs(zPlane - z1) > depth * 0.5 + EPS) return null;
    const hLen = Math.hypot(dx, dy);
    const ux = hLen > EPS ? dx / hLen : 1;
    const uy = hLen > EPS ? dy / hLen : 0;
    const vx = -uy;
    const vy = ux;
    const hw = width * 0.5;
    const poly = ensureCCW([
      { x: x1 - vx * hw, y: y1 - vy * hw },
      { x: x2 - vx * hw, y: y2 - vy * hw },
      { x: x2 + vx * hw, y: y2 + vy * hw },
      { x: x1 + vx * hw, y: y1 + vy * hw },
    ]);
    return {
      center: { x: (x1 + x2) * 0.5, y: (y1 + y2) * 0.5 },
      shift: { dx: 0, dy: 0 },
      polygon: poly,
      bbox: polygonBBox(poly),
    };
  }

  if (zPlane < z1 - EPS || zPlane > z2 + EPS) {
    return null;
  }

  const ux = dx / len;
  const uy = dy / len;
  const uz = dz / len;

  const hLen = Math.hypot(dx, dy);
  const vx = hLen > EPS ? -dy / hLen : 1;
  const vy = hLen > EPS ? dx / hLen : 0;
  // vz = 0

  // w = u × v
  const wx = -uz * vy;
  const wy = uz * vx;
  const wz = ux * vy - uy * vx;

  // Centerline intersection
  const t0 = (zPlane - z1) / uz;
  const cx = x1 + t0 * ux;
  const cy = y1 + t0 * uy;

  const hw = width * 0.5;
  const hd = depth * 0.5;
  const localCorners = [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd],
  ];

  const corners = localCorners.map(([a, b]) => {
    const tb = (zPlane - z1 - b * wz) / uz;
    return {
      x: x1 + tb * ux + a * vx + b * wx,
      y: y1 + tb * uy + a * vy + b * wy,
    };
  });

  const poly = ensureCCW(corners);
  return {
    center: { x: cx, y: cy },
    shift: { dx: cx - strut.x1, dy: cy - strut.y1 },
    polygon: poly,
    bbox: polygonBBox(poly),
  };
}

/**
 * Computes exact 2D collision projections of a diagonal strut at all 3 critical Z-planes:
 *   - Z = 0 (joist top): blocks Tri/Uni feet (+ gang-nail plate keep-out)
 *   - Z = supportHeight (beam plane): blocks Cross-Beams
 *   - Z = supportHeight + boardThickness (deck top): board notching polygon (+ clearanceMm)
 */
export function computeDiagonalProjections(strut, supportHeight, boardThickness = 18, clearanceMm = 10) {
  const deckTop = supportHeight + boardThickness;
  const floorSlice = sliceDiagonalAtZ(strut, strut.z1 ?? 0);
  const beamSlice = sliceDiagonalAtZ(strut, supportHeight);
  const deckSlice = sliceDiagonalAtZ(strut, deckTop);

  // Floor keep-out includes optional gang-nail plate radius at base
  let floorFootprint = floorSlice ? floorSlice.polygon : [];
  if (floorFootprint.length >= 3 && (strut.gangNailRadius || 0) > 0) {
    floorFootprint = expandConvexPolygon(floorFootprint, strut.gangNailRadius);
  }

  // Board notch polygon sweeps across board thickness [supportHeight, deckTop] + clearanceMm
  let notchPolygon = [];
  const sweepPts = [];
  if (beamSlice) sweepPts.push(...beamSlice.polygon);
  if (deckSlice) sweepPts.push(...deckSlice.polygon);
  if (sweepPts.length >= 3) {
    const swept = convexHull2D(sweepPts);
    notchPolygon = clearanceMm > 0 ? expandConvexPolygon(swept, clearanceMm) : swept;
  }

  return {
    strut,
    floorSlice,
    beamSlice,
    deckSlice,
    floorFootprint,
    floorBBox: floorFootprint.length >= 3 ? polygonBBox(floorFootprint) : null,
    beamFootprint: beamSlice ? beamSlice.polygon : [],
    beamBBox: beamSlice ? beamSlice.bbox : null,
    deckFootprint: deckSlice ? deckSlice.polygon : [],
    deckBBox: deckSlice ? deckSlice.bbox : null,
    notchPolygon,
    notchBBox: notchPolygon.length >= 3 ? polygonBBox(notchPolygon) : null,
  };
}

/**
 * Computes the 3D daylight frustum connecting the Roof Skylight Pane corners
 * (projected onto Z_roof(x, y) or explicit corners3D) down to the Ceiling Laylight at Z = 0,
 * and slices the frustum at Z = deckTop to produce the 2D Daylight Clipping Polygon.
 */
export function computeSkylightFrustum(project, deckTop) {
  const sky = project.skylight;
  if (!sky || sky.enabled === false) {
    return null;
  }
  const lay = sky.laylight;
  const roof = sky.roofPane;
  if (!lay || !roof || lay.w <= EPS || lay.h <= EPS || roof.w <= EPS || roof.h <= EPS) {
    return null;
  }

  // Ordered CCW corners starting from bottom-left: BL, BR, TR, TL
  const layCorners = [
    { x: lay.x, y: lay.y, z: 0 },
    { x: lay.x + lay.w, y: lay.y, z: 0 },
    { x: lay.x + lay.w, y: lay.y + lay.h, z: 0 },
    { x: lay.x, y: lay.y + lay.h, z: 0 },
  ];

  let roofCorners;
  if (Array.isArray(roof.corners3D) && roof.corners3D.length === 4) {
    roofCorners = roof.corners3D.map((c) => ({ x: c.x, y: c.y, z: c.z }));
  } else {
    const basePts = [
      { x: roof.x, y: roof.y },
      { x: roof.x + roof.w, y: roof.y },
      { x: roof.x + roof.w, y: roof.y + roof.h },
      { x: roof.x, y: roof.y + roof.h },
    ];
    roofCorners = basePts.map((p) => ({
      x: p.x,
      y: p.y,
      z: Math.max(50, evaluateRoofHeight(project.loft, p.x, p.y)),
    }));
  }

  // Slice each corner ray from layCorner (z=0) to roofCorner (z=zRoof) at z = deckTop
  const sliceCorners = layCorners.map((lc, idx) => {
    const rc = roofCorners[idx];
    const dz = rc.z - lc.z;
    if (dz <= deckTop && dz <= EPS) {
      return { x: rc.x, y: rc.y };
    }
    const t = clamp((deckTop - lc.z) / Math.max(EPS, dz), 0, 1);
    return {
      x: lc.x + t * (rc.x - lc.x),
      y: lc.y + t * (rc.y - lc.y),
    };
  });

  const frustumSlicePoly = ensureCCW(convexHull2D(sliceCorners));
  const frustumAreaMm2 = polygonArea(frustumSlicePoly);

  return {
    layCorners,
    roofCorners,
    sliceCorners,
    frustumSlicePoly,
    frustumAreaMm2,
    frustumBBox: polygonBBox(frustumSlicePoly),
  };
}

/**
 * Generates marching-squares headroom contour polylines for clear height:
 *   H(x, y) = Z_roof(x, y) - deckTop
 */
export function computeHeadroomContours(loft, deckTop, levels = [500, 1000, 1500, 1800], step = 200) {
  const widthX = loft.widthX || 4800;
  const lengthY = loft.lengthY || 5600;
  const nx = Math.max(4, Math.ceil(widthX / step));
  const ny = Math.max(4, Math.ceil(lengthY / step));
  const dx = widthX / nx;
  const dy = lengthY / ny;

  // Precompute grid heights
  const grid = Array.from({ length: ny + 1 }, (_, j) =>
    Array.from({ length: nx + 1 }, (_, i) => evaluateEffectiveCeilingHeight(loft, i * dx, j * dy) - deckTop)
  );

  const contours = {};
  for (const level of levels) {
    const segments = [];
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const v0 = grid[j][i] - level;
        const v1 = grid[j][i + 1] - level;
        const v2 = grid[j + 1][i + 1] - level;
        const v3 = grid[j + 1][i] - level;

        const mask = (v0 >= 0 ? 1 : 0) | (v1 >= 0 ? 2 : 0) | (v2 >= 0 ? 4 : 0) | (v3 >= 0 ? 8 : 0);
        if (mask === 0 || mask === 15) continue;

        const x0 = i * dx;
        const y0 = j * dy;
        const interp = (a, b, va, vb) => {
          const denom = va - vb;
          if (Math.abs(denom) < 1e-9) return (a + b) * 0.5;
          return a + (va / denom) * (b - a);
        };

        const pts = [];
        // Edge 0: bottom (0-1)
        if ((mask & 1) !== ((mask & 2) >> 1)) {
          pts.push({ x: interp(x0, x0 + dx, v0, v1), y: y0 });
        }
        // Edge 1: right (1-2)
        if (((mask & 2) >> 1) !== ((mask & 4) >> 2)) {
          pts.push({ x: x0 + dx, y: interp(y0, y0 + dy, v1, v2) });
        }
        // Edge 2: top (3-2)
        if (((mask & 8) >> 3) !== ((mask & 4) >> 2)) {
          pts.push({ x: interp(x0, x0 + dx, v3, v2), y: y0 + dy });
        }
        // Edge 3: left (0-3)
        if ((mask & 1) !== ((mask & 8) >> 3)) {
          pts.push({ x: x0, y: interp(y0, y0 + dy, v0, v3) });
        }

        if (pts.length >= 2) {
          segments.push([pts[0], pts[1]]);
          if (pts.length === 4) {
            segments.push([pts[2], pts[3]]);
          }
        }
      }
    }
    contours[level] = segments;
  }

  return contours;
}
