/**
 * Live Cross-Section Elevation Canvas Renderer (X or Y slice).
 * Renders joists, insulation + air gap, supports, Cross-Beams, 18mm boards,
 * safety kerbs, true-angle diagonal struts, dual skylight panes + dashed light rays,
 * roof soffit profile, eaves airflow arrows, and configurable 1.82m human reference figure.
 */

import { evaluateRoofHeight, evaluateEffectiveCeilingHeight, getRoofRidgeInfo } from './engine.js';
import { clamp, polygonBBox } from './geometry.js';

function slicePolygonIntervals(poly, axis, pos) {
  if (!poly || poly.length < 3) return [];
  const bb = polygonBBox(poly);
  if (axis === 'y') {
    if (pos < bb.minY - 1 || pos > bb.maxY + 1) return [];
    const py = clamp(pos, bb.minY + 0.5, bb.maxY - 0.5);
    const xs = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      if ((a.y <= py && b.y > py) || (b.y <= py && a.y > py)) {
        xs.push(a.x + ((py - a.y) / (b.y - a.y)) * (b.x - a.x));
      }
    }
    xs.sort((a, b) => a - b);
    const out = [];
    for (let i = 0; i + 1 < xs.length; i += 2) {
      if (xs[i + 1] - xs[i] > 1) out.push([xs[i], xs[i + 1]]);
    }
    return out;
  } else {
    if (pos < bb.minX - 1 || pos > bb.maxX + 1) return [];
    const px = clamp(pos, bb.minX + 0.5, bb.maxX - 0.5);
    const ys = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      if ((a.x <= px && b.x > px) || (b.x <= px && a.x > px)) {
        ys.push(a.y + ((px - a.x) / (b.x - a.x)) * (b.y - a.y));
      }
    }
    ys.sort((a, b) => a - b);
    const out = [];
    for (let i = 0; i + 1 < ys.length; i += 2) {
      if (ys[i + 1] - ys[i] > 1) out.push([ys[i], ys[i + 1]]);
    }
    return out;
  }
}

export class SectionViewRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.project = null;
    this.solution = null;
    this.unit = 'mm';
    this._dpr = 1;
    this._width = 800;
    this._height = 300;
    this._observeResize();
  }

  _observeResize() {
    const parent = this.canvas.parentElement;
    if (!parent || typeof ResizeObserver === 'undefined') return;
    this._ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.floor(entry.contentRect.width);
        const h = Math.floor(entry.contentRect.height);
        if (w > 10 && h > 10 && (w !== this._width || h !== this._height)) {
          this._dpr = Math.min(window.devicePixelRatio || 1, 2);
          this._width = w;
          this._height = h;
          this.canvas.width = Math.round(w * this._dpr);
          this.canvas.height = Math.round(h * this._dpr);
          this.render();
        }
      }
    });
    this._ro.observe(parent);
    const rect = parent.getBoundingClientRect();
    if (rect.width > 10 && rect.height > 10) {
      this._dpr = Math.min(window.devicePixelRatio || 1, 2);
      this._width = Math.floor(rect.width);
      this._height = Math.floor(rect.height);
      this.canvas.width = Math.round(this._width * this._dpr);
      this.canvas.height = Math.round(this._height * this._dpr);
    }
  }

  setData(project, solution) {
    this.project = project;
    this.solution = solution;
    this.render();
  }

  fmtLen(mm) {
    if (this.unit === 'm') return `${(mm / 1000).toFixed(2)} m`;
    return `${Math.round(mm)} mm`;
  }

  render() {
    const ctx = this.ctx;
    if (!ctx) return;
    const w = this._width;
    const h = this._height;

    ctx.save();
    ctx.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);

    if (!this.project || !this.solution) {
      ctx.restore();
      return;
    }

    const p = this.project;
    const sol = this.solution;
    const loft = p.loft || {};
    const sec = p.sectionLine || { axis: 'y', pos: 2400 };
    const axis = sec.axis || 'y'; // 'y' -> horizontal axis is X; 'x' -> horizontal axis is Y
    const slicePos = Number(sec.pos ?? 2400);

    const spanH = axis === 'y' ? loft.widthX || 6000 : loft.lengthY || 6400;
    const minZ = -160; // down to joist bottom
    let maxRoofZ = 1800;
    for (let s = 0; s <= spanH; s += spanH / 24) {
      const z = axis === 'y' ? evaluateRoofHeight(loft, s, slicePos) : evaluateRoofHeight(loft, slicePos, s);
      if (z > maxRoofZ) maxRoofZ = z;
    }
    const maxZ = maxRoofZ + 320;

    const padL = 54;
    const padR = 24;
    const padT = 34;
    const padB = 38;
    const drawW = Math.max(120, w - padL - padR);
    const drawH = Math.max(100, h - padT - padB);
    const scale = Math.min(drawW / spanH, drawH / (maxZ - minZ));

    const worldOX = padL + (drawW - spanH * scale) * 0.5;
    const worldOY = padT + maxZ * scale;

    const toSX = (coord) => worldOX + coord * scale;
    const toSY = (z) => worldOY - z * scale;

    // 1. Datum line Z=0 (Joist Top)
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(toSX(0), toSY(0));
    ctx.lineTo(toSX(spanH), toSY(0));
    ctx.stroke();
    ctx.setLineDash([]);

    // 2. Insulation layer (between/above joists)
    const insulAbove = Number(loft.insulationDepthAboveJoist ?? 250);
    const joistDepth = Number(p.joists?.depth ?? 100);
    if (insulAbove > 0) {
      const yTop = toSY(insulAbove);
      const yBot = toSY(-joistDepth);
      ctx.fillStyle = 'rgba(253, 224, 71, 0.25)';
      ctx.fillRect(toSX(0), yTop, spanH * scale, yBot - yTop);
      ctx.strokeStyle = 'rgba(202, 138, 4, 0.5)';
      ctx.setLineDash([3, 3]);
      ctx.strokeRect(toSX(0), yTop, spanH * scale, yBot - yTop);
      ctx.setLineDash([]);
    }

    // 3. Ceiling Joists (in profile if axis === 'y', longitudinal if axis === 'x')
    if (axis === 'y') {
      for (const j of sol.joists || []) {
        const x1 = toSX(j.x - j.width * 0.5);
        const jW = Math.max(3, j.width * scale);
        const yTop = toSY(j.dz || 0);
        const yBot = toSY((j.dz || 0) - j.depth);
        ctx.fillStyle = j.isSound ? '#b4834b' : '#dc2626';
        ctx.fillRect(x1, yTop, jW, yBot - yTop);
        ctx.strokeStyle = '#6d471d';
        ctx.lineWidth = 1;
        ctx.strokeRect(x1, yTop, jW, yBot - yTop);
      }
    } else {
      const nearestJ = (sol.joists || []).reduce(
        (best, j) => (!best || Math.abs(j.x - slicePos) < Math.abs(best.x - slicePos) ? j : best),
        null
      );
      if (nearestJ) {
        for (const [s0, s1] of nearestJ.spans || []) {
          const x1 = toSX(s0);
          const x2 = toSX(s1);
          const yTop = toSY(nearestJ.dz || 0);
          const yBot = toSY((nearestJ.dz || 0) - nearestJ.depth);
          ctx.fillStyle = '#c29258';
          ctx.fillRect(x1, yTop, x2 - x1, yBot - yTop);
          ctx.strokeStyle = '#6d471d';
          ctx.strokeRect(x1, yTop, x2 - x1, yBot - yTop);
        }
      }
    }

    // 4. Supports & Cross-Beams near slicePos
    const nearTol = axis === 'y' ? sol.beamSpacingY * 0.55 : 650;
    const supH = sol.supportHeight;
    const beamH = 42; // 42mm deep top steel profile visual

    if (axis === 'y') {
      // Find nearest beam row to slicePos
      const nearBeams = (sol.beams || []).filter((b) => Math.abs(b.y - slicePos) <= nearTol);
      const nearRowY = nearBeams.length > 0 ? nearBeams[0].y : slicePos;
      const rowSupports = (sol.supports || []).filter((s) => Math.abs(s.y - nearRowY) <= 50);

      for (const s of rowSupports) {
        const sx = toSX(s.x);
        const yBot = toSY(0);
        const yTop = toSY(supH);
        const pw = Math.max(4, (s.type === 'tri' ? 46 : 30) * scale);
        ctx.fillStyle = s.type === 'tri' ? '#2563eb' : '#0d9488';
        ctx.fillRect(sx - pw * 0.5, yTop, pw, yBot - yTop);
      }

      for (const b of nearBeams) {
        const x1 = toSX(b.x1);
        const x2 = toSX(b.x2);
        const yTop = toSY(supH);
        const yBot = toSY(supH - beamH);
        ctx.fillStyle = b.isCut ? 'rgba(217, 119, 6, 0.85)' : 'rgba(59, 130, 246, 0.85)';
        ctx.fillRect(x1, yTop, x2 - x1, yBot - yTop);
        ctx.strokeStyle = '#1e3a8a';
        ctx.strokeRect(x1, yTop, x2 - x1, yBot - yTop);
      }
    } else {
      // Looking along X: draw Cross-Beams in 80mm cross-section along Y
      const sliceBeams = (sol.beams || []).filter((b) => slicePos >= b.x1 - 20 && slicePos <= b.x2 + 20);
      for (const b of sliceBeams) {
        const bx = toSX(b.y - 40);
        const bw = Math.max(4, 80 * scale);
        const yTop = toSY(supH);
        const yBot = toSY(supH - beamH);
        ctx.fillStyle = b.isCut ? '#d97706' : '#3b82f6';
        ctx.fillRect(bx, yTop, bw, yBot - yTop);

        // Support underneath if near
        const sup = (sol.supports || []).find(
          (s) => Math.abs(s.y - b.y) < 10 && Math.abs(s.x - slicePos) < 350
        );
        if (sup) {
          const sw = Math.max(4, (sup.type === 'tri' ? 180 : 60) * scale);
          ctx.fillStyle = sup.type === 'tri' ? 'rgba(37, 99, 235, 0.7)' : 'rgba(13, 148, 136, 0.7)';
          ctx.fillRect(toSX(b.y) - sw * 0.5, toSY(supH), sw, toSY(0) - toSY(supH));
        }
      }
    }

    // 4b. Existing Flooring Zones (directly over joists Z = 0..heightMm)
    for (const ef of p.existingFloorZones || []) {
      if (ef.enabled === false) continue;
      const orthoMin = axis === 'y' ? ef.y : ef.x;
      const orthoMax = axis === 'y' ? ef.y + ef.h : ef.x + ef.w;
      if (slicePos < orthoMin - 120 || slicePos > orthoMax + 120) continue;

      const h0 = axis === 'y' ? ef.x : ef.y;
      const h1 = axis === 'y' ? ef.x + ef.w : ef.y + ef.h;
      const sx0 = toSX(h0);
      const sw = Math.max(4, (h1 - h0) * scale);
      const efH = Math.max(15, ef.heightMm ?? 22);
      const yTop = toSY(efH);
      const yBot = toSY(0);
      const inSlice = slicePos >= orthoMin && slicePos <= orthoMax;

      ctx.save();
      ctx.globalAlpha = inSlice ? 0.92 : 0.4;
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(sx0, yTop, sw, Math.max(3, yBot - yTop));
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(sx0, yTop, sw, Math.max(3, yBot - yTop));
      if (sw > 45) {
        ctx.fillStyle = '#334155';
        ctx.font = '700 8.5px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`EXISTING (${Math.round(efH)}mm)`, sx0 + sw * 0.5, yTop - 4);
      }
      ctx.restore();
    }

    // 5. Loft Boards (18 mm at [supH .. deckTop]) along slice
    const boardIntervals = [];
    for (const b of sol.boards || []) {
      for (const sp of b.solidPolygons || []) {
        const segs = slicePolygonIntervals(sp, axis, slicePos);
        for (const seg of segs) {
          boardIntervals.push(seg);
        }
      }
    }
    for (const [b0, b1] of boardIntervals) {
      const x1 = toSX(b0);
      const x2 = toSX(b1);
      const yTop = toSY(sol.deckTop);
      const yBot = toSY(supH);
      ctx.fillStyle = '#d4a373';
      ctx.fillRect(x1, yTop, x2 - x1, Math.max(3, yBot - yTop));
      ctx.strokeStyle = '#7f5539';
      ctx.lineWidth = 1;
      ctx.strokeRect(x1, yTop, x2 - x1, Math.max(3, yBot - yTop));
    }

    // 6. Safety Kerbs intersecting slice
    for (const k of sol.kerbs || []) {
      const hits =
        axis === 'y'
          ? slicePos >= Math.min(k.y1, k.y2) - 20 && slicePos <= Math.max(k.y1, k.y2) + 20
          : slicePos >= Math.min(k.x1, k.x2) - 20 && slicePos <= Math.max(k.x1, k.x2) + 20;
      if (hits) {
        const kx = axis === 'y' ? (k.x1 + k.x2) * 0.5 : (k.y1 + k.y2) * 0.5;
        const kw = Math.max(4, 38 * scale);
        const yTop = toSY(sol.deckTop + k.heightMm);
        const yBot = toSY(sol.deckTop);
        ctx.fillStyle = '#059669';
        ctx.fillRect(toSX(kx) - kw * 0.5, yTop, kw, yBot - yTop);
      }
    }

    // 7. Diagonal Roof Struts near slice (projected onto section plane)
    for (const st of sol.expandedDiagonals || []) {
      const orthoDist =
        axis === 'y'
          ? Math.min(Math.abs(st.y1 - slicePos), Math.abs(st.y2 - slicePos))
          : Math.min(Math.abs(st.x1 - slicePos), Math.abs(st.x2 - slicePos));
      if (orthoDist > 500) continue;

      const c1 = axis === 'y' ? st.x1 : st.y1;
      const c2 = axis === 'y' ? st.x2 : st.y2;
      ctx.save();
      ctx.strokeStyle = '#dc2626';
      ctx.lineWidth = Math.max(4, (st.width || 47) * scale);
      ctx.globalAlpha = orthoDist < 120 ? 0.88 : 0.4;
      ctx.beginPath();
      ctx.moveTo(toSX(c1), toSY(st.z1));
      ctx.lineTo(toSX(c2), toSY(st.z2));
      ctx.stroke();
      ctx.restore();
    }

    // 8. Dual-Pane Unboxed Skylight + Dashed Light Rays
    if (p.skylight?.enabled !== false) {
      const lay = p.skylight.laylight;
      const roof = p.skylight.roofPane;
      const inLay =
        lay &&
        lay.enabled !== false &&
        (axis === 'y'
          ? slicePos >= lay.y - 100 && slicePos <= lay.y + lay.h + 100
          : slicePos >= lay.x - 100 && slicePos <= lay.x + lay.w + 100);
      const inRoof =
        roof &&
        (axis === 'y'
          ? slicePos >= roof.y - 100 && slicePos <= roof.y + roof.h + 100
          : slicePos >= roof.x - 100 && slicePos <= roof.x + roof.w + 100);

      if (inLay && inRoof) {
        const l0 = axis === 'y' ? lay.x : lay.y;
        const l1 = axis === 'y' ? lay.x + lay.w : lay.y + lay.h;
        const r0 = axis === 'y' ? roof.x : roof.y;
        const r1 = axis === 'y' ? roof.x + roof.w : roof.y + roof.h;

        const rz0 = axis === 'y' ? evaluateRoofHeight(loft, r0, slicePos) : evaluateRoofHeight(loft, slicePos, r0);
        const rz1 = axis === 'y' ? evaluateRoofHeight(loft, r1, slicePos) : evaluateRoofHeight(loft, slicePos, r1);

        // Translucent daylight cone
        ctx.fillStyle = 'rgba(245, 158, 11, 0.16)';
        ctx.beginPath();
        ctx.moveTo(toSX(l0), toSY(0));
        ctx.lineTo(toSX(l1), toSY(0));
        ctx.lineTo(toSX(r1), toSY(rz1));
        ctx.lineTo(toSX(r0), toSY(rz0));
        ctx.closePath();
        ctx.fill();

        // Dashed light rays
        ctx.strokeStyle = '#d97706';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(toSX(l0), toSY(0));
        ctx.lineTo(toSX(r0), toSY(rz0));
        ctx.moveTo(toSX(l1), toSY(0));
        ctx.lineTo(toSX(r1), toSY(rz1));
        ctx.stroke();
        ctx.setLineDash([]);

        // Ceiling laylight glass bar
        ctx.strokeStyle = '#dc2626';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(toSX(l0), toSY(0));
        ctx.lineTo(toSX(l1), toSY(0));
        ctx.stroke();

        // Roof skylight glass bar
        ctx.strokeStyle = '#0284c7';
        ctx.lineWidth = 4.5;
        ctx.beginPath();
        ctx.moveTo(toSX(r0), toSY(rz0));
        ctx.lineTo(toSX(r1), toSY(rz1));
        ctx.stroke();
      }
    }

    // 8b. Intersecting Fixed Obstacles / Exclusions (Chimney, Tank Stand, Risers)
    for (const ez of p.exclusionZones || []) {
      if (ez.enabled === false) continue;
      const orthoMin = axis === 'y' ? ez.y : ez.x;
      const orthoMax = axis === 'y' ? ez.y + ez.h : ez.x + ez.w;
      if (slicePos < orthoMin - 150 || slicePos > orthoMax + 150) continue;

      const h0 = axis === 'y' ? ez.x : ez.y;
      const h1 = axis === 'y' ? ez.x + ez.w : ez.y + ez.h;
      const sx0 = toSX(h0);
      const sw = Math.max(4, (h1 - h0) * scale);
      const kind = ez.kind || 'exclusion';
      const inSlice = slicePos >= orthoMin && slicePos <= orthoMax;

      ctx.save();
      ctx.globalAlpha = inSlice ? 0.9 : 0.4;
      if (kind === 'chimney') {
        const midC = (h0 + h1) * 0.5;
        const zTop = Math.max(
          ez.heightMm ?? 2200,
          axis === 'y' ? evaluateRoofHeight(loft, midC, slicePos) : evaluateRoofHeight(loft, slicePos, midC)
        );
        const yTop = toSY(zTop);
        const yBot = toSY(0);
        ctx.fillStyle = 'rgba(180, 83, 9, 0.24)';
        ctx.strokeStyle = '#9a3412';
        ctx.lineWidth = 1.6;
        ctx.fillRect(sx0, yTop, sw, yBot - yTop);
        ctx.strokeRect(sx0, yTop, sw, yBot - yTop);
        ctx.fillStyle = '#7c2d12';
        ctx.font = '700 8.5px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('CHIMNEY', sx0 + sw * 0.5, (yTop + yBot) * 0.5);
      } else if (kind === 'riser') {
        const zTop = ez.heightMm ?? 1550;
        const yTop = toSY(zTop);
        const yBot = toSY(0);
        const pw = Math.max(3, Math.min(8, sw * 0.22));
        for (const frac of [0.35, 0.65]) {
          const px = sx0 + sw * frac - pw * 0.5;
          ctx.fillStyle = '#94a3b8';
          ctx.strokeStyle = '#334155';
          ctx.lineWidth = 1.1;
          ctx.fillRect(px, yTop, pw, yBot - yTop);
          ctx.strokeRect(px, yTop, pw, yBot - yTop);
        }
      } else {
        const zTop = ez.heightMm ?? (kind === 'tank-stand' ? 1050 : 1000);
        const yTop = toSY(zTop);
        const yBot = toSY(0);
        ctx.fillStyle = kind === 'tank-stand' ? 'rgba(217, 119, 6, 0.22)' : 'rgba(100, 116, 139, 0.18)';
        ctx.strokeStyle = kind === 'tank-stand' ? '#b45309' : '#475569';
        ctx.lineWidth = 1.5;
        ctx.fillRect(sx0, yTop, sw, yBot - yTop);
        ctx.strokeRect(sx0, yTop, sw, yBot - yTop);
        if (sw > 28) {
          const lbl = kind === 'tank-stand' ? (sw > 58 ? 'TANK STAND' : 'STAND') : 'EXCL';
          const cx = sx0 + sw * 0.5;
          const cy = (yTop + yBot) * 0.5;
          ctx.font = '700 8px system-ui, sans-serif';
          const tw = ctx.measureText(lbl).width + 6;
          ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
          ctx.fillRect(cx - tw * 0.5, cy - 6, tw, 12);
          ctx.fillStyle = kind === 'tank-stand' ? '#92400e' : '#334155';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(lbl, cx, cy);
        }
      }
      ctx.restore();
    }

    // 9. Roof Soffit Profile + Collar Ties + Brick Gable Highlight
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    const samples = 48;
    for (let i = 0; i <= samples; i++) {
      const c = (i / samples) * spanH;
      const rz = axis === 'y' ? evaluateRoofHeight(loft, c, slicePos) : evaluateRoofHeight(loft, slicePos, c);
      if (i === 0) ctx.moveTo(toSX(c), toSY(rz));
      else ctx.lineTo(toSX(c), toSY(rz));
    }
    ctx.stroke();

    // Brick gable wall end highlight
    const ridgeInfo = sol.roofRidgeInfo || getRoofRidgeInfo(loft);
    const minEndKey = axis === 'y' ? 'x-min' : 'y-min';
    const maxEndKey = axis === 'y' ? 'x-max' : 'y-max';
    const drawGableWall = (coordX) => {
      const rz = axis === 'y' ? evaluateRoofHeight(loft, coordX, slicePos) : evaluateRoofHeight(loft, slicePos, coordX);
      ctx.save();
      ctx.strokeStyle = '#991b1b';
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.moveTo(toSX(coordX), toSY(0));
      ctx.lineTo(toSX(coordX), toSY(rz));
      ctx.stroke();
      ctx.fillStyle = '#991b1b';
      ctx.font = '700 8.5px system-ui, sans-serif';
      ctx.textAlign = coordX === 0 ? 'left' : 'right';
      ctx.fillText('BRICK GABLE', toSX(coordX) + (coordX === 0 ? 4 : -4), toSY(rz * 0.5));
      ctx.restore();
    };
    if (ridgeInfo.gableEnds?.includes(minEndKey)) drawGableWall(0);
    if (ridgeInfo.gableEnds?.includes(maxEndKey)) drawGableWall(spanH);

    // Horizontal Collar Tie Beam & Clear-Height Callout
    const humanH = Number(p.system?.humanHeightMm ?? 1820);
    let collarBadge = null;
    if (loft.collarTieEnabled && Number(loft.collarTieHeight) > 0) {
      const collarZ = Number(loft.collarTieHeight);
      const collarDepth = Number(loft.collarTieDepth ?? 100);
      let c0 = null;
      let c1 = null;
      for (let i = 0; i <= 96; i++) {
        const c = (i / 96) * spanH;
        const rz = axis === 'y' ? evaluateRoofHeight(loft, c, slicePos) : evaluateRoofHeight(loft, slicePos, c);
        if (rz >= collarZ) {
          if (c0 === null) c0 = c;
          c1 = c;
        }
      }
      if (c0 !== null && c1 !== null && c1 - c0 > 100) {
        const x0 = toSX(c0);
        const x1 = toSX(c1);
        const yTop = toSY(collarZ + collarDepth);
        const yBot = toSY(collarZ);
        ctx.save();
        ctx.fillStyle = 'rgba(161, 98, 7, 0.85)';
        ctx.strokeStyle = '#78350f';
        ctx.lineWidth = 1.4;
        ctx.fillRect(x0, yTop, x1 - x0, Math.max(3, yBot - yTop));
        ctx.strokeRect(x0, yTop, x1 - x0, Math.max(3, yBot - yTop));
        ctx.restore();

        const collarClr = Math.round(collarZ - sol.deckTop);
        collarBadge = {
          text: `Collar Clear: ${collarClr} mm`,
          color: collarClr >= humanH ? '#059669' : '#b45309',
          x: x1 + 8,
          y: (yTop + yBot) * 0.5,
          anchorX: x1,
        };
      }
    }

    // 10. Human Reference Figure standing at peak deck height
    const deckMid =
      boardIntervals.length > 0
        ? (boardIntervals[0][0] + boardIntervals[boardIntervals.length - 1][1]) * 0.5
        : spanH * 0.5;
    let bestStandX = deckMid;
    let bestClear = -Infinity;
    for (const [b0, b1] of boardIntervals) {
      for (let c = b0 + 100; c <= b1 - 100; c += 200) {
        const rz =
          axis === 'y'
            ? evaluateEffectiveCeilingHeight(loft, c, slicePos)
            : evaluateEffectiveCeilingHeight(loft, slicePos, c);
        if (rz - sol.deckTop > bestClear) {
          bestClear = rz - sol.deckTop;
          bestStandX = c;
        }
      }
    }
    if (boardIntervals.length > 0) {
      this._drawHumanFigure(ctx, toSX(bestStandX), toSY(sol.deckTop), humanH * scale, humanH);
    }

    // Draw Collar Clear leader badge cleanly outside roof slope so it never collides with rafters or human
    if (collarBadge) {
      ctx.save();
      ctx.font = '700 9.5px ui-monospace, monospace';
      const tw = ctx.measureText(collarBadge.text).width + 10;
      const bx = Math.min(w - tw - 10, collarBadge.x + 12);
      const by = collarBadge.y;
      ctx.strokeStyle = collarBadge.color;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 2]);
      ctx.beginPath();
      ctx.moveTo(collarBadge.anchorX + 2, by);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
      ctx.strokeStyle = collarBadge.color;
      ctx.lineWidth = 1;
      ctx.fillRect(bx, by - 7.5, tw, 15);
      ctx.strokeRect(bx, by - 7.5, tw, 15);
      ctx.fillStyle = collarBadge.color;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(collarBadge.text, bx + 5, by + 0.5);
      ctx.restore();
    }

    // 11. Air Gap & Elevation Callouts (top-right, clear of badge)
    const airGap = sol.airGap;
    ctx.fillStyle = airGap >= 25 ? '#059669' : '#dc2626';
    ctx.font = '700 10.5px ui-monospace, monospace';
    ctx.textAlign = 'right';
    ctx.fillText(
      `Deck Z=${Math.round(sol.deckTop)}mm | Air Gap: ${Math.round(airGap)}mm (${airGap >= 25 ? 'OK' : 'LOW'})`,
      w - 12,
      18
    );

    // Horizontal axis scale label
    ctx.fillStyle = '#475569';
    ctx.font = '600 10.5px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(
      `Section Cut ${axis.toUpperCase()} = ${this.fmtLen(slicePos)} | Horizontal Span: ${axis === 'y' ? 'X' : 'Y'} (0 .. ${this.fmtLen(spanH)})`,
      w * 0.5,
      h - 12
    );

    // Z-axis ticks on left (prevent overlapping 0 and deckTop when scale is compact)
    ctx.textAlign = 'right';
    ctx.fillStyle = '#64748b';
    const deckSY = toSY(sol.deckTop);
    const zeroSY = toSY(0);
    const crowdDeckZero = Math.abs(zeroSY - deckSY) < 14;
    for (const zVal of [0, sol.deckTop, 1000, 2000]) {
      let sy = toSY(zVal);
      if (crowdDeckZero && zVal === 0) sy += 5;
      if (crowdDeckZero && zVal === sol.deckTop) sy -= 3;
      if (sy > padT + 8 && sy < h - padB - 4) {
        ctx.fillText(`${Math.round(zVal)}`, padL - 6, sy + 3);
      }
    }

    ctx.restore();
  }

  _drawHumanFigure(ctx, sx, footSY, pxHeight, mmHeight) {
    if (pxHeight < 12) return;
    ctx.save();
    ctx.strokeStyle = '#334155';
    ctx.fillStyle = 'rgba(51, 65, 85, 0.2)';
    ctx.lineWidth = 1.6;

    const headR = Math.max(3, pxHeight * 0.085);
    const headCY = footSY - pxHeight + headR;
    const shoulderY = headCY + headR + pxHeight * 0.04;
    const hipY = footSY - pxHeight * 0.48;

    // Head
    ctx.beginPath();
    ctx.arc(sx, headCY, headR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Torso & Limbs
    ctx.beginPath();
    ctx.moveTo(sx, headCY + headR);
    ctx.lineTo(sx, hipY);
    // Arms
    ctx.moveTo(sx - pxHeight * 0.14, shoulderY + pxHeight * 0.22);
    ctx.lineTo(sx, shoulderY);
    ctx.lineTo(sx + pxHeight * 0.14, shoulderY + pxHeight * 0.22);
    // Legs
    ctx.moveTo(sx - pxHeight * 0.1, footSY);
    ctx.lineTo(sx, hipY);
    ctx.lineTo(sx + pxHeight * 0.1, footSY);
    ctx.stroke();

    // Height tag positioned cleanly beside torso with white halo so it never overlaps collar ties
    const tag = `${(mmHeight / 1000).toFixed(2)}m`;
    const tx = sx + pxHeight * 0.16 + 5;
    const ty = (shoulderY + hipY) * 0.5;
    ctx.font = '600 9.5px ui-monospace, monospace';
    const tw = ctx.measureText(tag).width + 6;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
    ctx.fillRect(tx - 2, ty - 6.5, tw, 13);
    ctx.fillStyle = '#334155';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(tag, tx + 1, ty + 0.5);
    ctx.restore();
  }
}
