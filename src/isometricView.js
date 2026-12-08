/**
 * Pure Canvas 2.5D/3D Isometric Preview (Zero external CDN dependencies).
 * Interactive drag-to-orbit + scroll zoom to visually inspect diagonal & skylight clearances.
 */

import { evaluateRoofHeight, getRoofRidgeInfo } from './engine.js';
import { clamp } from './geometry.js';

export class IsometricViewRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.project = null;
    this.solution = null;
    this.yaw = -0.68; // radians
    this.pitch = 0.56; // radians
    this.zoom = 1.0;
    this._dpr = 1;
    this._width = 800;
    this._height = 600;
    this._drag = null;

    this._bindEvents();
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
  }

  _bindEvents() {
    this.canvas.addEventListener('pointerdown', (ev) => {
      this._drag = { x: ev.clientX, y: ev.clientY, yaw: this.yaw, pitch: this.pitch };
      this.canvas.setPointerCapture(ev.pointerId);
    });
    this.canvas.addEventListener('pointermove', (ev) => {
      if (!this._drag) return;
      const dx = ev.clientX - this._drag.x;
      const dy = ev.clientY - this._drag.y;
      this.yaw = this._drag.yaw + dx * 0.008;
      this.pitch = clamp(this._drag.pitch + dy * 0.006, 0.12, 1.42);
      this.render();
    });
    this.canvas.addEventListener('pointerup', (ev) => {
      this._drag = null;
      try {
        this.canvas.releasePointerCapture(ev.pointerId);
      } catch {
        // ignore
      }
    });
    this.canvas.addEventListener(
      'wheel',
      (ev) => {
        ev.preventDefault();
        this.zoom = clamp(this.zoom * (ev.deltaY < 0 ? 1.1 : 1 / 1.1), 0.4, 3.0);
        this.render();
      },
      { passive: false }
    );
  }

  setViewPreset(yaw, pitch) {
    this.yaw = yaw;
    this.pitch = pitch;
    this.zoom = 1.0;
    this.render();
  }

  setData(project, solution) {
    this.project = project;
    this.solution = solution;
    this.render();
  }

  render() {
    const ctx = this.ctx;
    if (!ctx) return;
    const w = this._width;
    const h = this._height;

    ctx.save();
    ctx.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, w, h);

    if (!this.project || !this.solution) {
      ctx.restore();
      return;
    }

    const p = this.project;
    const sol = this.solution;
    const loft = p.loft || {};
    const widthX = loft.widthX || 6000;
    const lengthY = loft.lengthY || 6400;
    const cx = widthX * 0.5;
    const cy = lengthY * 0.5;
    const cz = 600;

    const baseScale = (Math.min(w, h) / Math.max(widthX, lengthY)) * 0.72 * this.zoom;
    const cosY = Math.cos(this.yaw);
    const sinY = Math.sin(this.yaw);
    const cosP = Math.cos(this.pitch);
    const sinP = Math.sin(this.pitch);

    const project3D = (x, y, z) => {
      const dx = x - cx;
      const dy = y - cy;
      const dz = z - cz;
      // Rotate around Z (yaw), then tilt by pitch
      const rx = dx * cosY - dy * sinY;
      const ry = dx * sinY + dy * cosY;
      const rz = dz;
      const sy = ry * sinP + rz * cosP;
      const depth = -ry * cosP + rz * sinP;
      return {
        x: w * 0.5 + rx * baseScale,
        y: h * 0.54 - sy * baseScale,
        depth,
      };
    };

    const drawLine3D = (a, b, color, lw = 1.2, dash = []) => {
      const pa = project3D(a.x, a.y, a.z);
      const pb = project3D(b.x, b.y, b.z);
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
      ctx.restore();
    };

    const drawPoly3D = (pts3D, fill, stroke, lw = 1) => {
      const pts2D = pts3D.map((pt) => project3D(pt.x, pt.y, pt.z));
      ctx.save();
      ctx.beginPath();
      pts2D.forEach((pt, idx) => {
        if (idx === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      });
      ctx.closePath();
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
      }
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = lw;
        ctx.stroke();
      }
      ctx.restore();
    };

    // 1. Loft Floor Outline & Joists at Z=0
    drawPoly3D(
      [
        { x: 0, y: 0, z: 0 },
        { x: widthX, y: 0, z: 0 },
        { x: widthX, y: lengthY, z: 0 },
        { x: 0, y: lengthY, z: 0 },
      ],
      '#ffffff',
      '#64748b',
      1.5
    );

    for (const j of sol.joists || []) {
      for (const [s0, s1] of j.spans || []) {
        drawLine3D({ x: j.x, y: s0, z: 0 }, { x: j.x, y: s1, z: 0 }, 'rgba(180, 131, 75, 0.55)', 2);
      }
    }

    const drawPrism3D = (x0, y0, z0, x1, y1, z1, fill, stroke) => {
      const top = [
        { x: x0, y: y0, z: z1 },
        { x: x1, y: y0, z: z1 },
        { x: x1, y: y1, z: z1 },
        { x: x0, y: y1, z: z1 },
      ];
      const bot = [
        { x: x0, y: y0, z: z0 },
        { x: x1, y: y0, z: z0 },
        { x: x1, y: y1, z: z0 },
        { x: x0, y: y1, z: z0 },
      ];
      for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        drawPoly3D([bot[i], bot[j], top[j], top[i]], fill, stroke, 1.1);
      }
      drawPoly3D(top, fill, stroke, 1.3);
    };

    // 1b. Existing Flooring Zones (low planks directly over joists at Z=0..heightMm)
    for (const ef of p.existingFloorZones || []) {
      if (ef.enabled === false) continue;
      const efTop = Math.max(18, ef.heightMm ?? 22);
      drawPrism3D(
        ef.x,
        ef.y,
        0,
        ef.x + ef.w,
        ef.y + ef.h,
        efTop,
        'rgba(148, 163, 184, 0.42)',
        '#475569'
      );
      for (let px = ef.x + 160; px < ef.x + ef.w - 40; px += 160) {
        drawLine3D(
          { x: px, y: ef.y, z: efTop },
          { x: px, y: ef.y + ef.h, z: efTop },
          'rgba(71, 85, 105, 0.45)',
          0.9
        );
      }
    }

    // 2. Supports (0 -> supportHeight)
    const supH = sol.supportHeight;
    for (const s of sol.supports || []) {
      drawLine3D(
        { x: s.x, y: s.y, z: 0 },
        { x: s.x, y: s.y, z: supH },
        s.type === 'tri' ? '#2563eb' : '#0d9488',
        s.type === 'tri' ? 2.4 : 1.8
      );
    }

    // 3. Cross-Beams at Z = supportHeight
    for (const b of sol.beams || []) {
      drawLine3D(
        { x: b.x1, y: b.y, z: supH },
        { x: b.x2, y: b.y, z: supH },
        b.isCut ? '#d97706' : '#1d4ed8',
        2.6
      );
    }

    // 4. Loft Boards at Z = deckTop (depth sorted by polygon centroid)
    const deckTop = sol.deckTop;
    const boardItems = [];
    for (const b of sol.boards || []) {
      for (const sp of b.solidPolygons || []) {
        const pts3 = sp.map((pt) => ({ x: pt.x, y: pt.y, z: deckTop }));
        const avgD = pts3.reduce((sum, pt) => sum + project3D(pt.x, pt.y, pt.z).depth, 0) / pts3.length;
        boardItems.push({ pts3, depth: avgD, isNotched: b.isNotched });
      }
    }
    boardItems.sort((a, b) => a.depth - b.depth);
    for (const bi of boardItems) {
      drawPoly3D(
        bi.pts3,
        bi.isNotched ? 'rgba(234, 179, 8, 0.55)' : 'rgba(218, 178, 122, 0.65)',
        '#7c5329',
        1
      );
    }

    // 5. Safety Kerbs
    for (const k of sol.kerbs || []) {
      drawPoly3D(
        [
          { x: k.x1, y: k.y1, z: deckTop },
          { x: k.x2, y: k.y2, z: deckTop },
          { x: k.x2, y: k.y2, z: deckTop + k.heightMm },
          { x: k.x1, y: k.y1, z: deckTop + k.heightMm },
        ],
        'rgba(5, 150, 105, 0.6)',
        '#065f46',
        1.5
      );
    }

    // 6. Hatch at Z = 0
    if (p.hatch?.enabled !== false) {
      const ha = p.hatch;
      drawPoly3D(
        [
          { x: ha.x, y: ha.y, z: 0 },
          { x: ha.x + ha.w, y: ha.y, z: 0 },
          { x: ha.x + ha.w, y: ha.y + ha.h, z: 0 },
          { x: ha.x, y: ha.y + ha.h, z: 0 },
        ],
        'rgba(100, 116, 139, 0.25)',
        '#334155',
        1.8
      );
    }

    // 6b. Fixed Obstacles / Exclusions (Chimney, Tank Stand, Vertical Risers)
    for (const ez of p.exclusionZones || []) {
      if (ez.enabled === false) continue;
      const kind = ez.kind || 'exclusion';
      if (kind === 'riser') {
        const zTop = ez.heightMm ?? 1550;
        const cy = ez.y + ez.h * 0.5;
        const cx1 = ez.x + ez.w * 0.35;
        const cx2 = ez.x + ez.w * 0.65;
        drawLine3D({ x: cx1, y: cy, z: 0 }, { x: cx1, y: cy, z: zTop }, '#475569', 4);
        drawLine3D({ x: cx2, y: cy, z: 0 }, { x: cx2, y: cy, z: zTop }, '#64748b', 4);
      } else if (kind === 'chimney') {
        const zRoofMid = evaluateRoofHeight(loft, ez.x + ez.w * 0.5, ez.y + ez.h * 0.5);
        const zTop = Math.max(ez.heightMm ?? 2200, zRoofMid);
        drawPrism3D(ez.x, ez.y, 0, ez.x + ez.w, ez.y + ez.h, zTop, 'rgba(180, 83, 9, 0.22)', '#9a3412');
      } else if (kind === 'tank-stand') {
        drawPrism3D(
          ez.x,
          ez.y,
          0,
          ez.x + ez.w,
          ez.y + ez.h,
          ez.heightMm ?? 1050,
          'rgba(217, 119, 6, 0.20)',
          '#b45309'
        );
      } else {
        drawPrism3D(
          ez.x,
          ez.y,
          0,
          ez.x + ez.w,
          ez.y + ez.h,
          ez.heightMm ?? 1000,
          'rgba(100, 116, 139, 0.16)',
          '#475569'
        );
      }
    }

    // 7. 3D Diagonal Struts
    for (const st of sol.expandedDiagonals || []) {
      drawLine3D(
        { x: st.x1, y: st.y1, z: st.z1 },
        { x: st.x2, y: st.y2, z: st.z2 },
        '#dc2626',
        3.2
      );
    }

    // 8. Unboxed Skylight + 3D Daylight Frustum
    if (sol.skylightFrustum) {
      const fr = sol.skylightFrustum;
      drawPoly3D(fr.layCorners, 'rgba(239, 68, 68, 0.28)', '#dc2626', 2);
      for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        drawPoly3D(
          [fr.layCorners[i], fr.layCorners[j], fr.roofCorners[j], fr.roofCorners[i]],
          'rgba(245, 158, 11, 0.14)',
          'rgba(217, 119, 6, 0.45)',
          1
        );
      }
      drawPoly3D(fr.roofCorners, 'rgba(56, 189, 248, 0.3)', '#0284c7', 2);
    }

    // 9. Roof Wireframe Envelope & Collar Ties
    const eavesCorners = [
      { x: 0, y: 0, z: evaluateRoofHeight(loft, 0, 0) },
      { x: widthX, y: 0, z: evaluateRoofHeight(loft, widthX, 0) },
      { x: widthX, y: lengthY, z: evaluateRoofHeight(loft, widthX, lengthY) },
      { x: 0, y: lengthY, z: evaluateRoofHeight(loft, 0, lengthY) },
    ];
    for (let i = 0; i < 4; i++) {
      drawLine3D(eavesCorners[i], eavesCorners[(i + 1) % 4], 'rgba(30, 41, 59, 0.45)', 1.3, [5, 4]);
      drawLine3D({ x: eavesCorners[i].x, y: eavesCorners[i].y, z: 0 }, eavesCorners[i], 'rgba(30, 41, 59, 0.25)', 1);
    }

    const ridgeInfo = sol.roofRidgeInfo || getRoofRidgeInfo(loft);
    if (ridgeInfo.ridgeSegment) {
      const rs = ridgeInfo.ridgeSegment;
      drawLine3D({ x: rs.x1, y: rs.y1, z: rs.z1 }, { x: rs.x2, y: rs.y2, z: rs.z2 }, '#334155', 2, [6, 4]);
    }
    for (const hl of ridgeInfo.hipLines || []) {
      drawLine3D({ x: hl.x1, y: hl.y1, z: hl.z1 }, { x: hl.x2, y: hl.y2, z: hl.z2 }, 'rgba(30, 41, 59, 0.55)', 1.5);
    }

    // Brick Gable Wall triangles
    for (const ge of ridgeInfo.gableEnds || []) {
      let cA, cB, peak;
      if (ge === 'x-min') {
        cA = eavesCorners[0];
        cB = eavesCorners[3];
        peak = ridgeInfo.ridgeSegment ? { x: ridgeInfo.ridgeSegment.x1, y: ridgeInfo.ridgeSegment.y1, z: ridgeInfo.ridgeSegment.z1 } : null;
      } else if (ge === 'x-max') {
        cA = eavesCorners[1];
        cB = eavesCorners[2];
        peak = ridgeInfo.ridgeSegment ? { x: ridgeInfo.ridgeSegment.x2, y: ridgeInfo.ridgeSegment.y2, z: ridgeInfo.ridgeSegment.z2 } : null;
      } else if (ge === 'y-min') {
        cA = eavesCorners[0];
        cB = eavesCorners[1];
        peak = ridgeInfo.ridgeSegment ? { x: ridgeInfo.ridgeSegment.x1, y: ridgeInfo.ridgeSegment.y1, z: ridgeInfo.ridgeSegment.z1 } : null;
      } else {
        cA = eavesCorners[3];
        cB = eavesCorners[2];
        peak = ridgeInfo.ridgeSegment ? { x: ridgeInfo.ridgeSegment.x2, y: ridgeInfo.ridgeSegment.y2, z: ridgeInfo.ridgeSegment.z2 } : null;
      }
      if (peak) {
        drawPoly3D(
          [{ x: cA.x, y: cA.y, z: 0 }, { x: cB.x, y: cB.y, z: 0 }, cB, peak, cA],
          'rgba(153, 27, 27, 0.08)',
          '#991b1b',
          1.6
        );
      }
    }

    // Horizontal Collar Tie Bars
    if (loft.collarTieEnabled && Number(loft.collarTieHeight) > 0) {
      const collarZ = Number(loft.collarTieHeight);
      const axis = loft.ridgeAxis || 'x';
      const ridgeSpan = axis === 'x' ? widthX : lengthY;
      const crossSpan = axis === 'x' ? lengthY : widthX;
      for (const frac of [0.22, 0.42, 0.62, 0.8]) {
        const rCoord = ridgeSpan * frac;
        let c0 = null;
        let c1 = null;
        for (let i = 0; i <= 40; i++) {
          const s = (i / 40) * crossSpan;
          const rz = axis === 'x' ? evaluateRoofHeight(loft, rCoord, s) : evaluateRoofHeight(loft, s, rCoord);
          if (rz >= collarZ) {
            if (c0 === null) c0 = s;
            c1 = s;
          }
        }
        if (c0 !== null && c1 !== null && c1 - c0 > 120) {
          const pA = axis === 'x' ? { x: rCoord, y: c0, z: collarZ } : { x: c0, y: rCoord, z: collarZ };
          const pB = axis === 'x' ? { x: rCoord, y: c1, z: collarZ } : { x: c1, y: rCoord, z: collarZ };
          drawLine3D(pA, pB, 'rgba(161, 98, 7, 0.85)', 2.5);
        }
      }
    }

    ctx.fillStyle = '#475569';
    ctx.font = '600 11px system-ui, sans-serif';
    ctx.fillText('2.5D Isometric Clearance Preview — Drag to Orbit, Scroll to Zoom', 12, h - 10);

    ctx.restore();
  }
}
