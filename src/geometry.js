/**
 * Pure 2D / 3D Computational Geometry Helpers (Zero DOM dependencies).
 * All coordinates in millimetres (mm).
 */

export const EPS = 1e-6;

export function nearlyEqual(a, b, eps = EPS) {
  return Math.abs(a - b) <= eps;
}

export function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function rectToPolygon(rect) {
  const { x, y, w, h } = rect;
  if (w <= EPS || h <= EPS) return [];
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

export function signedPolygonArea(poly) {
  if (!poly || poly.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

export function polygonArea(poly) {
  return Math.abs(signedPolygonArea(poly));
}

export function ensureCCW(poly) {
  if (!poly || poly.length < 3) return poly ? [...poly] : [];
  const cloned = poly.map((p) => ({ x: p.x, y: p.y }));
  return signedPolygonArea(cloned) < 0 ? cloned.reverse() : cloned;
}

export function polygonBBox(poly) {
  if (!poly || poly.length === 0) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, w: 0, h: 0 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

export function polygonCentroid(poly) {
  if (!poly || poly.length === 0) return { x: 0, y: 0 };
  const area2 = signedPolygonArea(poly) * 2;
  if (Math.abs(area2) < EPS) {
    const b = polygonBBox(poly);
    return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
  }
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const cross = a.x * b.y - b.x * a.y;
    cx += (a.x + b.x) * cross;
    cy += (a.y + b.y) * cross;
  }
  return { x: cx / (3 * area2), y: cy / (3 * area2) };
}

export function dedupePolygon(poly, eps = 1e-4) {
  if (!poly || poly.length === 0) return [];
  const out = [];
  for (const p of poly) {
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > eps) {
      out.push({ x: p.x, y: p.y });
    }
  }
  if (out.length > 1 && Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) <= eps) {
    out.pop();
  }
  return out.length >= 3 ? out : [];
}

/**
 * Ray-casting point-in-polygon check (boundary inclusive).
 */
export function pointInPolygon(pt, poly) {
  if (!poly || poly.length < 3) return false;
  // Check boundary segments first
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (pointOnSegment(pt, a, b, 1e-5)) return true;
  }
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect = yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointOnSegment(p, a, b, eps = 1e-5) {
  const cross = (p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x);
  if (Math.abs(cross) > eps * (Math.hypot(b.x - a.x, b.y - a.y) + 1)) return false;
  const dot = (p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y);
  if (dot < -eps) return false;
  const lenSq = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  return dot <= lenSq + eps;
}

/**
 * Clips a polygon against a single half-plane defined by directed line a -> b.
 * keepInside = true keeps left side (>= 0); false keeps right side (<= 0).
 */
export function clipPolygonByHalfPlane(subjectPoly, a, b, keepInside = true) {
  if (!subjectPoly || subjectPoly.length < 3) return [];
  const sign = keepInside ? 1 : -1;
  const isInside = (p) => sign * ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) >= -1e-7;

  const intersect = (p1, p2) => {
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const denom = dx * ey - dy * ex;
    if (Math.abs(denom) < 1e-12) return { x: p2.x, y: p2.y };
    const t = ((a.x - p1.x) * ey - (a.y - p1.y) * ex) / denom;
    return {
      x: p1.x + t * dx,
      y: p1.y + t * dy,
    };
  };

  const out = [];
  for (let i = 0; i < subjectPoly.length; i++) {
    const cur = subjectPoly[i];
    const prev = subjectPoly[(i + subjectPoly.length - 1) % subjectPoly.length];
    const curIn = isInside(cur);
    const prevIn = isInside(prev);
    if (curIn) {
      if (!prevIn) out.push(intersect(prev, cur));
      out.push({ x: cur.x, y: cur.y });
    } else if (prevIn) {
      out.push(intersect(prev, cur));
    }
  }
  const clean = dedupePolygon(out);
  return polygonArea(clean) > 1e-3 ? clean : [];
}

/**
 * Sutherland-Hodgman clip of subjectPoly by convex clipPoly.
 * Normalizes both inputs to CCW first to avoid winding inversion bugs.
 */
export function clipPolygonByConvex(subjectPoly, clipConvexPoly) {
  if (!subjectPoly || subjectPoly.length < 3 || !clipConvexPoly || clipConvexPoly.length < 3) {
    return [];
  }
  let output = ensureCCW(subjectPoly);
  const clip = ensureCCW(clipConvexPoly);
  for (let i = 0; i < clip.length; i++) {
    const a = clip[i];
    const b = clip[(i + 1) % clip.length];
    output = clipPolygonByHalfPlane(output, a, b, true);
    if (output.length < 3) return [];
  }
  return output;
}

/**
 * Exact boolean subtraction of a convex polygon `clipConvexPoly` from a list of polygons.
 * Returns disjoint polygons whose union equals union(polygons) \ clipConvexPoly.
 */
export function subtractConvexFromPolygons(polygons, clipConvexPoly) {
  if (!clipConvexPoly || clipConvexPoly.length < 3 || polygonArea(clipConvexPoly) <= 1e-3) {
    return polygons.map((p) => ensureCCW(p)).filter((p) => p.length >= 3);
  }
  const clip = ensureCCW(clipConvexPoly);
  const result = [];

  for (const rawPoly of polygons) {
    let rem = ensureCCW(rawPoly);
    if (rem.length < 3) continue;
    for (let i = 0; i < clip.length; i++) {
      const a = clip[i];
      const b = clip[(i + 1) % clip.length];
      const outside = clipPolygonByHalfPlane(rem, a, b, false);
      if (outside.length >= 3 && polygonArea(outside) > 1e-2) {
        result.push(ensureCCW(outside));
      }
      rem = clipPolygonByHalfPlane(rem, a, b, true);
      if (rem.length < 3) break;
    }
  }

  return result;
}

/**
 * Monotone chain 2D convex hull (CCW).
 */
export function convexHull2D(points) {
  if (!points || points.length === 0) return [];
  const pts = points
    .map((p) => ({ x: p.x, y: p.y }))
    .sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));

  const unique = [];
  for (const p of pts) {
    const last = unique[unique.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 1e-5) {
      unique.push(p);
    }
  }
  if (unique.length < 3) return unique;

  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower = [];
  for (const p of unique) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-7) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper = [];
  for (let i = unique.length - 1; i >= 0; i--) {
    const p = unique[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-7) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/**
 * Outward offset of a convex CCW polygon by `margin` (mitered intersection of shifted edges).
 */
export function expandConvexPolygon(poly, margin) {
  if (!poly || poly.length < 3 || Math.abs(margin) <= EPS) return ensureCCW(poly);
  const ccw = ensureCCW(poly);
  const n = ccw.length;
  const shiftedLines = [];
  for (let i = 0; i < n; i++) {
    const a = ccw[i];
    const b = ccw[(i + 1) % n];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < EPS) continue;
    // Outward right-hand normal for CCW edge: (dy/len, -dx/len)
    const nx = dy / len;
    const ny = -dx / len;
    shiftedLines.push({
      a: { x: a.x + nx * margin, y: a.y + ny * margin },
      b: { x: b.x + nx * margin, y: b.y + ny * margin },
    });
  }
  if (shiftedLines.length < 3) return ccw;
  const out = [];
  const m = shiftedLines.length;
  for (let i = 0; i < m; i++) {
    const l1 = shiftedLines[(i + m - 1) % m];
    const l2 = shiftedLines[i];
    const inter = lineIntersection(l1.a, l1.b, l2.a, l2.b);
    if (inter) {
      out.push(inter);
    } else {
      out.push({ x: l2.a.x, y: l2.a.y });
    }
  }
  return dedupePolygon(out);
}

export function lineIntersection(p1, p2, p3, p4) {
  const x1 = p1.x;
  const y1 = p1.y;
  const x2 = p2.x;
  const y2 = p2.y;
  const x3 = p3.x;
  const y3 = p3.y;
  const x4 = p4.x;
  const y4 = p4.y;
  const denom = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
  if (Math.abs(denom) < 1e-10) return null;
  const px = ((x1 * y2 - y1 * x2) * (x3 - x4) - (x1 - x2) * (x3 * y4 - y3 * x4)) / denom;
  const py = ((x1 * y2 - y1 * x2) * (y3 - y4) - (y1 - y2) * (x3 * y4 - y3 * x4)) / denom;
  return { x: px, y: py };
}

export function rectIntersectsRect(a, b, tol = 1e-4) {
  return (
    a.x < b.x + b.w - tol &&
    a.x + a.w > b.x + tol &&
    a.y < b.y + b.h - tol &&
    a.y + a.h > b.y + tol
  );
}

export function rectContainsPoint(rect, pt, tol = 1e-4) {
  return (
    pt.x >= rect.x - tol &&
    pt.x <= rect.x + rect.w + tol &&
    pt.y >= rect.y - tol &&
    pt.y <= rect.y + rect.h + tol
  );
}

export function polygonIntersectsRect(poly, rect) {
  const inter = clipPolygonByConvex(poly, rectToPolygon(rect));
  return inter.length >= 3 && polygonArea(inter) > 1e-2;
}

export function pointToSegmentDistance(pt, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return Math.hypot(pt.x - a.x, pt.y - a.y);
  const t = clamp(((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq, 0, 1);
  const px = a.x + t * dx;
  const py = a.y + t * dy;
  return Math.hypot(pt.x - px, pt.y - py);
}

export function pointToRectDistance(pt, rect) {
  const cx = clamp(pt.x, rect.x, rect.x + rect.w);
  const cy = clamp(pt.y, rect.y, rect.y + rect.h);
  return Math.hypot(pt.x - cx, pt.y - cy);
}

export function segmentDistanceToRect(a, b, rect) {
  // Exact min distance from segment a-b to axis-aligned rect
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  if (rectContainsPoint(rect, a, 0) || rectContainsPoint(rect, b, 0) || rectContainsPoint(rect, mid, 0)) {
    return 0;
  }
  const corners = [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.w, y: rect.y },
    { x: rect.x + rect.w, y: rect.y + rect.h },
    { x: rect.x, y: rect.y + rect.h },
  ];
  let minD = Math.min(pointToRectDistance(a, rect), pointToRectDistance(b, rect));
  for (const c of corners) {
    minD = Math.min(minD, pointToSegmentDistance(c, a, b));
  }
  // Check intersection with rect edges
  for (let i = 0; i < 4; i++) {
    const c1 = corners[i];
    const c2 = corners[(i + 1) % 4];
    if (segmentsIntersect(a, b, c1, c2)) return 0;
  }
  return minD;
}

export function segmentsIntersect(a, b, c, d) {
  const ccw = (p1, p2, p3) => (p3.y - p1.y) * (p2.x - p1.x) - (p2.y - p1.y) * (p3.x - p1.x);
  const d1 = ccw(a, b, c);
  const d2 = ccw(a, b, d);
  const d3 = ccw(c, d, a);
  const d4 = ccw(c, d, b);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }
  return (
    (Math.abs(d1) < 1e-6 && pointOnSegment(c, a, b)) ||
    (Math.abs(d2) < 1e-6 && pointOnSegment(d, a, b)) ||
    (Math.abs(d3) < 1e-6 && pointOnSegment(a, c, d)) ||
    (Math.abs(d4) < 1e-6 && pointOnSegment(b, c, d))
  );
}

/**
 * Converts a deckZone (rect or rectilinear polygon) to polygon points.
 */
export function zoneToPolygon(zone) {
  if (!zone) return [];
  if (Array.isArray(zone.points) && zone.points.length >= 3) {
    return ensureCCW(zone.points);
  }
  if (typeof zone.x === 'number' && typeof zone.y === 'number' && zone.w > EPS && zone.h > EPS) {
    return rectToPolygon(zone);
  }
  return [];
}

/**
 * 2D Coordinate-Compression Cell Decomposition for rectilinear deck zones (rectangles,
 * L-shapes, T-shapes, split walkways) minus cutouts/exclusions.
 * Returns merged non-overlapping axis-aligned rectangles { x, y, w, h, zoneId }.
 */
export function decomposeRectilinearZonesToCells(deckZones, exclusionRects = []) {
  const additive = [];
  const cutouts = [...exclusionRects.filter((r) => r && r.w > EPS && r.h > EPS)];

  for (const z of deckZones || []) {
    if (z.enabled === false) continue;
    const poly = zoneToPolygon(z);
    if (poly.length < 3) continue;
    if (z.isCutout || z.mode === 'cutout') {
      cutouts.push({ poly, id: z.id });
    } else {
      additive.push({ id: z.id, poly, bbox: polygonBBox(poly) });
    }
  }

  if (additive.length === 0) return [];

  const xsSet = new Set();
  const ysSet = new Set();
  const pushCoord = (set, v) => {
    const rounded = Math.round(v * 1000) / 1000;
    set.add(rounded);
  };

  for (const a of additive) {
    for (const p of a.poly) {
      pushCoord(xsSet, p.x);
      pushCoord(ysSet, p.y);
    }
  }
  for (const c of cutouts) {
    if (c.poly) {
      for (const p of c.poly) {
        pushCoord(xsSet, p.x);
        pushCoord(ysSet, p.y);
      }
    } else {
      pushCoord(xsSet, c.x);
      pushCoord(xsSet, c.x + c.w);
      pushCoord(ysSet, c.y);
      pushCoord(ysSet, c.y + c.h);
    }
  }

  const xs = Array.from(xsSet).sort((a, b) => a - b);
  const ys = Array.from(ysSet).sort((a, b) => a - b);

  // Dedupe coordinates closer than 1e-3
  const cleanCoords = (arr) => {
    const res = [];
    for (const v of arr) {
      if (res.length === 0 || v - res[res.length - 1] > 1e-3) {
        res.push(v);
      }
    }
    return res;
  };
  const cxArr = cleanCoords(xs);
  const cyArr = cleanCoords(ys);

  const rawGrid = [];
  for (let j = 0; j < cyArr.length - 1; j++) {
    const y0 = cyArr[j];
    const y1 = cyArr[j + 1];
    const my = (y0 + y1) * 0.5;
    for (let i = 0; i < cxArr.length - 1; i++) {
      const x0 = cxArr[i];
      const x1 = cxArr[i + 1];
      const mx = (x0 + x1) * 0.5;
      const mid = { x: mx, y: my };

      let matchedZoneId = null;
      for (const a of additive) {
        if (
          mx >= a.bbox.minX - 1e-4 &&
          mx <= a.bbox.maxX + 1e-4 &&
          my >= a.bbox.minY - 1e-4 &&
          my <= a.bbox.maxY + 1e-4 &&
          pointInPolygon(mid, a.poly)
        ) {
          matchedZoneId = a.id;
          break;
        }
      }
      if (!matchedZoneId) continue;

      let excluded = false;
      for (const c of cutouts) {
        if (c.poly) {
          if (pointInPolygon(mid, c.poly)) {
            excluded = true;
            break;
          }
        } else if (mx > c.x && mx < c.x + c.w && my > c.y && my < c.y + c.h) {
          excluded = true;
          break;
        }
      }
      if (!excluded) {
        rawGrid.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0, zoneId: matchedZoneId });
      }
    }
  }

  // Merge horizontally adjacent cells with identical y and h
  const hMerged = [];
  rawGrid.sort((a, b) => (a.y !== b.y ? a.y - b.y : a.x - b.x));
  for (const cell of rawGrid) {
    const prev = hMerged[hMerged.length - 1];
    if (
      prev &&
      nearlyEqual(prev.y, cell.y, 1e-3) &&
      nearlyEqual(prev.h, cell.h, 1e-3) &&
      nearlyEqual(prev.x + prev.w, cell.x, 1e-3)
    ) {
      prev.w += cell.w;
    } else {
      hMerged.push({ ...cell });
    }
  }

  // Merge vertically adjacent strips with identical x and w
  const vMerged = [];
  hMerged.sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
  for (const cell of hMerged) {
    const prev = vMerged[vMerged.length - 1];
    if (
      prev &&
      nearlyEqual(prev.x, cell.x, 1e-3) &&
      nearlyEqual(prev.w, cell.w, 1e-3) &&
      nearlyEqual(prev.y + prev.h, cell.y, 1e-3)
    ) {
      prev.h += cell.h;
    } else {
      vMerged.push({ ...cell });
    }
  }

  return vMerged;
}

/**
 * Extracts merged outer perimeter segments { x1, y1, x2, y2, nx, ny, length, orientation }
 * from disjoint axis-aligned deck cells (including internal hole boundaries).
 */
export function extractPerimeterEdges(cells) {
  if (!cells || cells.length === 0) return [];

  const xsSet = new Set();
  const ysSet = new Set();
  for (const c of cells) {
    xsSet.add(Math.round(c.x * 1000) / 1000);
    xsSet.add(Math.round((c.x + c.w) * 1000) / 1000);
    ysSet.add(Math.round(c.y * 1000) / 1000);
    ysSet.add(Math.round((c.y + c.h) * 1000) / 1000);
  }
  const xs = Array.from(xsSet).sort((a, b) => a - b);
  const ys = Array.from(ysSet).sort((a, b) => a - b);

  const isActive = (mx, my) => {
    for (const c of cells) {
      if (mx > c.x && mx < c.x + c.w && my > c.y && my < c.y + c.h) return true;
    }
    return false;
  };

  const horizSegments = [];
  for (let j = 0; j < ys.length; j++) {
    const y = ys[j];
    for (let i = 0; i < xs.length - 1; i++) {
      const x1 = xs[i];
      const x2 = xs[i + 1];
      if (x2 - x1 <= 1e-3) continue;
      const mx = (x1 + x2) * 0.5;
      const above = isActive(mx, y + 0.5);
      const below = isActive(mx, y - 0.5);
      if (above !== below) {
        horizSegments.push({
          x1,
          y1: y,
          x2,
          y2: y,
          nx: 0,
          ny: above ? -1 : 1,
          orientation: 'H',
        });
      }
    }
  }

  const vertSegments = [];
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i];
    for (let j = 0; j < ys.length - 1; j++) {
      const y1 = ys[j];
      const y2 = ys[j + 1];
      if (y2 - y1 <= 1e-3) continue;
      const my = (y1 + y2) * 0.5;
      const right = isActive(x + 0.5, my);
      const left = isActive(x - 0.5, my);
      if (right !== left) {
        vertSegments.push({
          x1: x,
          y1,
          x2: x,
          y2,
          nx: right ? -1 : 1,
          ny: 0,
          orientation: 'V',
        });
      }
    }
  }

  // Merge collinear adjacent segments with same outward normal
  const mergedH = [];
  horizSegments.sort((a, b) => (a.y1 !== b.y1 ? a.y1 - b.y1 : a.ny !== b.ny ? a.ny - b.ny : a.x1 - b.x1));
  for (const s of horizSegments) {
    const prev = mergedH[mergedH.length - 1];
    if (
      prev &&
      nearlyEqual(prev.y1, s.y1, 1e-3) &&
      prev.ny === s.ny &&
      nearlyEqual(prev.x2, s.x1, 1e-3)
    ) {
      prev.x2 = s.x2;
    } else {
      mergedH.push({ ...s });
    }
  }

  const mergedV = [];
  vertSegments.sort((a, b) => (a.x1 !== b.x1 ? a.x1 - b.x1 : a.nx !== b.nx ? a.nx - b.nx : a.y1 - b.y1));
  for (const s of vertSegments) {
    const prev = mergedV[mergedV.length - 1];
    if (
      prev &&
      nearlyEqual(prev.x1, s.x1, 1e-3) &&
      prev.nx === s.nx &&
      nearlyEqual(prev.y2, s.y1, 1e-3)
    ) {
      prev.y2 = s.y2;
    } else {
      mergedV.push({ ...s });
    }
  }

  const all = mergedH.concat(mergedV);
  return all.map((s) => ({
    ...s,
    length: Math.hypot(s.x2 - s.x1, s.y2 - s.y1),
  }));
}

/**
 * Returns merged horizontal X intervals [x1, x2] covered by cells at coordinate Y.
 * A half-open/inclusive boundary sample tolerance ensures rows at exact top/bottom edges match.
 */
export function getHorizontalIntervalsAtY(cells, y, tol = 1e-3) {
  if (!cells || cells.length === 0) return [];
  const raw = [];
  for (const c of cells) {
    if (y >= c.y - tol && y <= c.y + c.h + tol) {
      raw.push([c.x, c.x + c.w]);
    }
  }
  if (raw.length === 0) return [];
  raw.sort((a, b) => a[0] - b[0]);
  const merged = [raw[0]];
  for (let i = 1; i < raw.length; i++) {
    const last = merged[merged.length - 1];
    if (raw[i][0] <= last[1] + 1e-3) {
      last[1] = Math.max(last[1], raw[i][1]);
    } else {
      merged.push(raw[i]);
    }
  }
  return merged;
}

/**
 * Subtract an array of exclusion intervals [[ex1, ex2], ...] from base intervals [[x1, x2], ...].
 */
export function subtractIntervals(baseIntervals, exclusions, minLen = 1e-3) {
  let result = baseIntervals.map(([a, b]) => [a, b]);
  for (const [ex1, ex2] of exclusions) {
    const next = [];
    for (const [a, b] of result) {
      if (ex2 <= a + 1e-4 || ex1 >= b - 1e-4) {
        next.push([a, b]);
      } else {
        if (ex1 - a > minLen) next.push([a, ex1]);
        if (b - ex2 > minLen) next.push([ex2, b]);
      }
    }
    result = next;
  }
  return result;
}
