/**
 * Pure Canvas 2.5D/3D Isometric Preview (Zero external CDN dependencies).
 * Interactive drag-to-orbit + scroll zoom to visually inspect diagonal & skylight clearances.
 */

import { evaluateRoofHeight } from './engine.js';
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

    // 9. Roof Wireframe Envelope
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

    if (loft.roofProfile === 'gable' || loft.roofProfile === 'hipped') {
      const axis = loft.ridgeAxis || 'y';
      const rPos = loft.ridgePos ?? (axis === 'y' ? widthX * 0.5 : lengthY * 0.5);
      const rStart =
        axis === 'y'
          ? { x: rPos, y: 0, z: evaluateRoofHeight(loft, rPos, 0) }
          : { x: 0, y: rPos, z: evaluateRoofHeight(loft, 0, rPos) };
      const rEnd =
        axis === 'y'
          ? { x: rPos, y: lengthY, z: evaluateRoofHeight(loft, rPos, lengthY) }
          : { x: widthX, y: rPos, z: evaluateRoofHeight(loft, widthX, rPos) };
      drawLine3D(rStart, rEnd, '#334155', 1.8, [6, 4]);
      if (axis === 'y') {
        drawLine3D(eavesCorners[0], rStart, 'rgba(30, 41, 59, 0.45)', 1.2);
        drawLine3D(eavesCorners[1], rStart, 'rgba(30, 41, 59, 0.45)', 1.2);
        drawLine3D(eavesCorners[3], rEnd, 'rgba(30, 41, 59, 0.45)', 1.2);
        drawLine3D(eavesCorners[2], rEnd, 'rgba(30, 41, 59, 0.45)', 1.2);
      } else {
        drawLine3D(eavesCorners[0], rStart, 'rgba(30, 41, 59, 0.45)', 1.2);
        drawLine3D(eavesCorners[3], rStart, 'rgba(30, 41, 59, 0.45)', 1.2);
        drawLine3D(eavesCorners[1], rEnd, 'rgba(30, 41, 59, 0.45)', 1.2);
        drawLine3D(eavesCorners[2], rEnd, 'rgba(30, 41, 59, 0.45)', 1.2);
      }
    }

    ctx.fillStyle = '#475569';
    ctx.font = '600 11px system-ui, sans-serif';
    ctx.fillText('2.5D Isometric Clearance Preview — Drag to Orbit, Scroll to Zoom', 12, h - 10);

    ctx.restore();
  }
}
