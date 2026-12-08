/**
 * Interactive 2D Architectural CAD Canvas Renderer.
 * Coordinate mapping: world X -> right, world Y -> UP (screen Y flipped).
 */

import { evaluateRoofHeight, evaluateEffectiveCeilingHeight, getRoofRidgeInfo } from './engine.js';
import { clamp, polygonCentroid } from './geometry.js';

export const DEFAULT_LAYERS = {
  joists: true,
  existingFloor: true,
  eaves: true,
  exclusions: true,
  diagonals: true,
  skylight: true,
  supports: true,
  beams: true,
  boards: true,
  kerbs: true,
  headroom: true,
  hatch: true,
  services: true,
  dimensions: true,
  sectionLine: true,
};

export class PlanRenderer2D {
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.callbacks = callbacks;

    this.scale = 0.11; // px per mm
    this.offsetX = 80;
    this.offsetY = 520;
    this.unit = 'mm'; // 'mm' | 'm'
    this.tool = 'select'; // 'select' | 'draw-deck' | 'draw-existing' | 'pan' | 'measure'
    this.snapEnabled = true;
    this.snapMode = 'full-plank'; // 'full-plank' | 'plank' | 'joist' | 'grid50'
    this.layers = { ...DEFAULT_LAYERS };

    this.project = null;
    this.solution = null;
    this.handles = [];
    this.dragState = null;
    this.hoverHandle = null;
    this.measureState = null; // { p1, p2 }
    this.existingDraft = null; // { x1, y1, x2, y2 }
    this.deckDraft = null; // { x1, y1, x2, y2 }
    this.hoverSnapPoint = null; // { x, y }
    this.activeSnapGuides = null; // { x, y, xLabel, yLabel }
    this.focusReticle = null; // { x, y, until }

    this._dpr = 1;
    this._width = 800;
    this._height = 600;
    this._hasFittedOnce = false;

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
          this._resizeCanvas(w, h);
        }
      }
    });
    this._ro.observe(parent);
    const rect = parent.getBoundingClientRect();
    if (rect.width > 10 && rect.height > 10) {
      this._resizeCanvas(Math.floor(rect.width), Math.floor(rect.height));
    }
  }

  _resizeCanvas(w, h) {
    this._dpr = Math.min(window.devicePixelRatio || 1, 2);
    this._width = w;
    this._height = h;
    this.canvas.width = Math.round(w * this._dpr);
    this.canvas.height = Math.round(h * this._dpr);
    if (!this._hasFittedOnce && this.project) {
      this.fitToLoft();
      this._hasFittedOnce = true;
    }
    this.render();
  }

  worldToScreen(wx, wy) {
    return {
      x: this.offsetX + wx * this.scale,
      y: this.offsetY - wy * this.scale,
    };
  }

  screenToWorld(sx, sy) {
    return {
      x: (sx - this.offsetX) / this.scale,
      y: (this.offsetY - sy) / this.scale,
    };
  }

  fitToLoft() {
    if (!this.project) return;
    const widthX = this.project.loft?.widthX || 6000;
    const lengthY = this.project.loft?.lengthY || 6400;
    const pad = 70;
    const availW = Math.max(100, this._width - pad * 2);
    const availH = Math.max(100, this._height - pad * 2);
    this.scale = clamp(Math.min(availW / widthX, availH / lengthY), 0.02, 1.5);
    this.offsetX = (this._width - widthX * this.scale) * 0.5;
    this.offsetY = (this._height + lengthY * this.scale) * 0.5;
    this.render();
  }

  focusPoint(wx, wy) {
    this.offsetX = this._width * 0.5 - wx * this.scale;
    this.offsetY = this._height * 0.5 + wy * this.scale;
    this.focusReticle = { x: wx, y: wy, until: performance.now() + 2600 };
    this.render();
    const tick = () => {
      if (!this.focusReticle) return;
      if (performance.now() < this.focusReticle.until) {
        this.render();
        requestAnimationFrame(tick);
      } else {
        this.focusReticle = null;
        this.render();
      }
    };
    requestAnimationFrame(tick);
  }

  setData(project, solution) {
    const isFirst = !this.project;
    this.project = project;
    this.solution = solution;
    this._rebuildHandles();
    if (isFirst || !this._hasFittedOnce) {
      this.fitToLoft();
      this._hasFittedOnce = true;
    } else {
      this.render();
    }
  }

  fmtLen(mm) {
    if (this.unit === 'm') return `${(mm / 1000).toFixed(2)} m`;
    return `${Math.round(mm)} mm`;
  }

  _snapPoint(wx, wy, bypassSnap = false, context = 'default', anchor = null, opts = {}) {
    const widthX = this.project?.loft?.widthX || 6000;
    const lengthY = this.project?.loft?.lengthY || 6400;
    const isZoneCtx = context === 'existing' || context === 'deck';

    if (!this.snapEnabled || bypassSnap) {
      return {
        x: isZoneCtx ? clamp(Math.round(wx), 0, widthX) : Math.round(wx),
        y: isZoneCtx ? clamp(Math.round(wy), 0, lengthY) : Math.round(wy),
        snappedJoist: false,
        xLabel: null,
        yLabel: null,
      };
    }

    const laidW = this.solution?.boardSpec?.laidWidth || 320;
    const boardLen = this.solution?.boardSpec?.length || 1200;
    const beamY = this.solution?.beamSpacingY || 600;
    const hasDeck = opts.hasDeck !== undefined ? opts.hasDeck : (this.solution?.deckCells?.length || 0) > 0;
    const originX = opts.fixedOriginX ?? this.solution?.boardStartX ?? (this.solution?.deckBBox?.minX || 0);
    const originY = opts.fixedOriginY ?? this.solution?.boardStartY ?? (this.solution?.deckBBox?.minY || 0);

    let nearestJoistX = null;
    let nearestJoistD = Infinity;
    for (const j of this.solution?.joists || []) {
      if (j.isSound === false) continue;
      const d = Math.abs(wx - j.x);
      if (d < nearestJoistD) {
        nearestJoistD = d;
        nearestJoistX = j.x;
      }
    }

    let sx = Math.round(wx / 50) * 50;
    let sy = Math.round(wy / 50) * 50;
    let snappedJoist = false;
    let xLabel = '50mm';
    let yLabel = '50mm';

    const snapPhaseAxis = (val, origin, step, maxBound) => {
      let k = Math.round((val - origin) / step);
      let v = Math.round(origin + k * step);
      while (v < 0 && v + step <= maxBound) v += step;
      while (v > maxBound && v - step >= 0) v -= step;
      return clamp(v, 0, maxBound);
    };

    if (isZoneCtx && this.snapMode === 'full-plank') {
      if (anchor) {
        let kX = Math.round((wx - anchor.x) / laidW);
        let kY = Math.round((wy - anchor.y) / boardLen);
        if (anchor.sideX === 1) kX = Math.max(1, kX);
        else if (anchor.sideX === -1) kX = Math.min(-1, kX);
        else if (anchor.minStep && Math.abs(wx - anchor.x) > 25 && kX === 0) kX = wx >= anchor.x ? 1 : -1;

        if (anchor.sideY === 1) kY = Math.max(1, kY);
        else if (anchor.sideY === -1) kY = Math.min(-1, kY);
        else if (anchor.minStep && Math.abs(wy - anchor.y) > 25 && kY === 0) kY = wy >= anchor.y ? 1 : -1;

        sx = Math.round(anchor.x + kX * laidW);
        sy = Math.round(anchor.y + kY * boardLen);

        const minKX = anchor.sideX === 1 ? 1 : -100;
        const maxKX = anchor.sideX === -1 ? -1 : 100;
        while (sx > widthX && kX > minKX) {
          kX -= 1;
          sx = Math.round(anchor.x + kX * laidW);
        }
        while (sx < 0 && kX < maxKX) {
          kX += 1;
          sx = Math.round(anchor.x + kX * laidW);
        }

        const minKY = anchor.sideY === 1 ? 1 : -100;
        const maxKY = anchor.sideY === -1 ? -1 : 100;
        while (sy > lengthY && kY > minKY) {
          kY -= 1;
          sy = Math.round(anchor.y + kY * boardLen);
        }
        while (sy < 0 && kY < maxKY) {
          kY += 1;
          sy = Math.round(anchor.y + kY * boardLen);
        }

        sx = clamp(sx, 0, widthX);
        sy = clamp(sy, 0, lengthY);
        xLabel = `${Math.abs(kX)}p W`;
        yLabel = `${Math.abs(kY)}p L`;
      } else if (hasDeck) {
        sx = snapPhaseAxis(wx, originX, laidW, widthX);
        sy = snapPhaseAxis(wy, originY, boardLen, lengthY);
        xLabel = 'Plank seam';
        yLabel = 'Full plank Y';
      } else {
        if (nearestJoistX != null) {
          sx = clamp(Math.round(nearestJoistX), 0, widthX);
          snappedJoist = true;
          xLabel = 'Joist';
        } else {
          sx = clamp(Math.round(wx / 50) * 50, 0, widthX);
        }
        sy = clamp(Math.round(wy / 50) * 50, 0, lengthY);
        yLabel = '50mm';
      }
    } else if (isZoneCtx && this.snapMode === 'plank') {
      const kX = Math.round((wx - originX) / laidW);
      const plankX = Math.round(originX + kX * laidW);
      if (nearestJoistX != null && nearestJoistD <= 14 && Math.abs(wx - plankX) > 18) {
        sx = Math.round(nearestJoistX);
        snappedJoist = true;
        xLabel = 'Joist';
      } else {
        sx = plankX;
        xLabel = 'Plank seam';
      }
      const kY = Math.round((wy - originY) / beamY);
      sy = Math.round(originY + kY * beamY);
      yLabel = 'Beam row';
    } else if (isZoneCtx && this.snapMode === 'joist') {
      if (nearestJoistX != null) {
        sx = Math.round(nearestJoistX);
        snappedJoist = true;
        xLabel = 'Joist';
      }
      const kY = Math.round((wy - originY) / beamY);
      sy = Math.round(originY + kY * beamY);
      yLabel = 'Beam row';
    } else if (nearestJoistX != null && nearestJoistD < 35) {
      sx = nearestJoistX;
      snappedJoist = true;
      xLabel = 'Joist';
    }

    if (isZoneCtx) {
      sx = clamp(sx, 0, widthX);
      sy = clamp(sy, 0, lengthY);
    }

    return { x: sx, y: sy, snappedJoist, xLabel, yLabel };
  }

  _rebuildHandles() {
    this.handles = [];
    if (!this.project) return;
    const p = this.project;

    // Section line handle
    if (this.layers.sectionLine && p.sectionLine) {
      const axis = p.sectionLine.axis || 'y';
      const pos = p.sectionLine.pos ?? 2400;
      const hx = axis === 'x' ? pos : (p.loft?.widthX || 6000) * 0.5;
      const hy = axis === 'y' ? pos : (p.loft?.lengthY || 6400) * 0.5;
      this.handles.push({
        id: 'sectionLine',
        kind: 'sectionLine',
        x: hx,
        y: hy,
        label: `Section ${axis.toUpperCase()}`,
      });
    }

    // Existing Flooring Zone handles (Move + BL/TR corners)
    if (this.layers.existingFloor) {
      for (const ef of p.existingFloorZones || []) {
        if (ef.enabled === false) continue;
        this.handles.push({
          id: `ef-${ef.id}-move`,
          kind: 'existingMove',
          efId: ef.id,
          zoneW: ef.w,
          zoneH: ef.h,
          x: ef.x + ef.w * 0.5,
          y: ef.y + ef.h * 0.5,
          label: `Move ${ef.name || 'Existing Floor'}`,
        });
        this.handles.push({
          id: `ef-${ef.id}-bl`,
          kind: 'existingResizeBL',
          efId: ef.id,
          anchorX: ef.x + ef.w,
          anchorY: ef.y + ef.h,
          sideX: -1,
          sideY: -1,
          x: ef.x,
          y: ef.y,
          label: `Resize SW ${ef.name || 'Existing Floor'}`,
        });
        this.handles.push({
          id: `ef-${ef.id}-tr`,
          kind: 'existingResizeTR',
          efId: ef.id,
          anchorX: ef.x,
          anchorY: ef.y,
          sideX: 1,
          sideY: 1,
          x: ef.x + ef.w,
          y: ef.y + ef.h,
          label: `Resize NE ${ef.name || 'Existing Floor'}`,
        });
      }
    }

    // Deck zone handles (rect move + SW/NE resize, or polygon vertices)
    for (const z of p.deckZones || []) {
      if (z.enabled === false) continue;
      if (Array.isArray(z.points) && z.points.length >= 3) {
        z.points.forEach((pt, idx) => {
          this.handles.push({
            id: `deck-${z.id}-pt-${idx}`,
            kind: 'deckVertex',
            zoneId: z.id,
            vertexIdx: idx,
            x: pt.x,
            y: pt.y,
            label: `${z.name || z.id} V${idx + 1}`,
          });
        });
      } else {
        this.handles.push({
          id: `deck-${z.id}-move`,
          kind: 'deckMove',
          zoneId: z.id,
          zoneW: z.w,
          zoneH: z.h,
          x: z.x + z.w * 0.5,
          y: z.y + z.h * 0.5,
          label: `Move ${z.name || 'Deck'}`,
        });
        this.handles.push({
          id: `deck-${z.id}-bl`,
          kind: 'deckResizeBL',
          zoneId: z.id,
          anchorX: z.x + z.w,
          anchorY: z.y + z.h,
          sideX: -1,
          sideY: -1,
          x: z.x,
          y: z.y,
          label: `Resize SW ${z.name || 'Deck'}`,
        });
        this.handles.push({
          id: `deck-${z.id}-resize`,
          kind: 'deckResize',
          zoneId: z.id,
          anchorX: z.x,
          anchorY: z.y,
          sideX: 1,
          sideY: 1,
          x: z.x + z.w,
          y: z.y + z.h,
          label: `Resize NE ${z.name || 'Deck'}`,
        });
      }
    }

    // Diagonal struts (single mode)
    if (this.layers.diagonals) {
      for (const d of p.diagonals || []) {
        if (d.enabled === false || d.mode === 'truss-array') continue;
        this.handles.push({
          id: `diag-${d.id}-p1`,
          kind: 'diagP1',
          diagId: d.id,
          x: d.x1,
          y: d.y1,
          label: `${d.name} Base`,
        });
        this.handles.push({
          id: `diag-${d.id}-p2`,
          kind: 'diagP2',
          diagId: d.id,
          x: d.x2,
          y: d.y2,
          label: `${d.name} Top`,
        });
      }
    }

    // Skylight panes
    if (this.layers.skylight && p.skylight?.enabled !== false) {
      const lay = p.skylight.laylight;
      if (lay && lay.enabled !== false) {
        this.handles.push({
          id: 'laylight-move',
          kind: 'laylightMove',
          x: lay.x + lay.w * 0.5,
          y: lay.y + lay.h * 0.5,
          label: 'Move Laylight',
        });
      }
      const roof = p.skylight.roofPane;
      if (roof) {
        this.handles.push({
          id: 'roofPane-move',
          kind: 'roofPaneMove',
          x: roof.x + roof.w * 0.5,
          y: roof.y + roof.h * 0.5,
          label: 'Move Roof Skylight',
        });
      }
    }

    // Loft Hatch
    if (this.layers.hatch && p.hatch?.enabled !== false) {
      this.handles.push({
        id: 'hatch-move',
        kind: 'hatchMove',
        x: p.hatch.x + p.hatch.w * 0.5,
        y: p.hatch.y + p.hatch.h * 0.5,
        label: 'Move Hatch',
      });
    }

    // Fixed Obstacles / Exclusions
    if (this.layers.exclusions) {
      for (const ez of p.exclusionZones || []) {
        if (ez.enabled === false) continue;
        this.handles.push({
          id: `excl-${ez.id}-move`,
          kind: 'exclMove',
          exclId: ez.id,
          x: ez.x + ez.w * 0.5,
          y: ez.y + ez.h * 0.5,
          label: `Move ${ez.label || 'Obstacle'}`,
        });
        this.handles.push({
          id: `excl-${ez.id}-resize`,
          kind: 'exclResize',
          exclId: ez.id,
          x: ez.x + ez.w,
          y: ez.y + ez.h,
          label: `Resize ${ez.label || 'Obstacle'}`,
        });
      }
    }
  }

  _hitHandle(sx, sy) {
    let best = null;
    let bestDist = 13;
    for (const h of this.handles) {
      const p = this.worldToScreen(h.x, h.y);
      const d = Math.hypot(sx - p.x, sy - p.y);
      if (d < bestDist) {
        bestDist = d;
        best = h;
      }
    }
    return best;
  }

  _bindEvents() {
    const getPos = (ev) => {
      const r = this.canvas.getBoundingClientRect();
      return { x: ev.clientX - r.left, y: ev.clientY - r.top };
    };

    this.canvas.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      const pos = getPos(ev);
      const before = this.screenToWorld(pos.x, pos.y);
      const factor = ev.deltaY < 0 ? 1.12 : 1 / 1.12;
      this.scale = clamp(this.scale * factor, 0.02, 2.0);
      this.offsetX = pos.x - before.x * this.scale;
      this.offsetY = pos.y + before.y * this.scale;
      this.render();
    }, { passive: false });

    this.canvas.addEventListener('pointerdown', (ev) => {
      const pos = getPos(ev);
      const world = this.screenToWorld(pos.x, pos.y);
      this.canvas.setPointerCapture(ev.pointerId);

      if (ev.button === 1 || this.tool === 'pan') {
        this.dragState = {
          type: 'pan',
          startSX: pos.x,
          startSY: pos.y,
          origOX: this.offsetX,
          origOY: this.offsetY,
        };
        return;
      }

      if (this.tool === 'draw-deck' && ev.button === 0) {
        const snapped = this._snapPoint(world.x, world.y, ev.shiftKey, 'deck');
        this.deckDraft = { x1: snapped.x, y1: snapped.y, x2: snapped.x, y2: snapped.y };
        this.hoverSnapPoint = { x: snapped.x, y: snapped.y };
        this.dragState = { type: 'draw-deck' };
        this.activeSnapGuides =
          this.snapEnabled && !ev.shiftKey
            ? { x: snapped.x, y: snapped.y, xLabel: snapped.xLabel, yLabel: snapped.yLabel }
            : null;
        this.render();
        return;
      }

      if (this.tool === 'draw-existing' && ev.button === 0) {
        const snapped = this._snapPoint(world.x, world.y, ev.shiftKey, 'existing');
        this.existingDraft = { x1: snapped.x, y1: snapped.y, x2: snapped.x, y2: snapped.y };
        this.dragState = { type: 'draw-existing' };
        this.activeSnapGuides =
          this.snapEnabled && !ev.shiftKey
            ? { x: snapped.x, y: snapped.y, xLabel: snapped.xLabel, yLabel: snapped.yLabel }
            : null;
        this.render();
        return;
      }

      if (this.tool === 'measure') {
        if (!this.measureState || this.measureState.locked) {
          const snapped = this._snapPoint(world.x, world.y, ev.shiftKey);
          this.measureState = { p1: snapped, p2: snapped, locked: false };
        } else {
          const snapped = this._snapPoint(world.x, world.y, ev.shiftKey);
          this.measureState.p2 = snapped;
          this.measureState.locked = true;
        }
        this.render();
        return;
      }

      const hit = this._hitHandle(pos.x, pos.y);
      if (hit) {
        let hasOtherDecks = (this.solution?.deckCells?.length || 0) > 0;
        if (hit.kind === 'deckMove' || hit.kind === 'deckResize' || hit.kind === 'deckResizeBL') {
          const others = (this.project?.deckZones || []).filter(
            (dz) =>
              dz.enabled !== false && !dz.isCutout && dz.mode !== 'cutout' && dz.id !== hit.zoneId
          );
          hasOtherDecks = others.length > 0;
        }
        this.dragState = {
          type: 'handle',
          handle: hit,
          startWX: world.x,
          startWY: world.y,
          origX: hit.x,
          origY: hit.y,
          origAnchor:
            hit.anchorX != null
              ? { x: hit.anchorX, y: hit.anchorY, sideX: hit.sideX, sideY: hit.sideY }
              : null,
          zoneW: hit.zoneW ?? null,
          zoneH: hit.zoneH ?? null,
          hasOtherDecks,
          fixedOriginX: this.solution?.boardStartX ?? (this.solution?.deckBBox?.minX || 0),
          fixedOriginY: this.solution?.boardStartY ?? (this.solution?.deckBBox?.minY || 0),
        };
        this.callbacks.onDragStart?.();
      } else {
        this.dragState = {
          type: 'pan',
          startSX: pos.x,
          startSY: pos.y,
          origOX: this.offsetX,
          origOY: this.offsetY,
        };
      }
    });

    this.canvas.addEventListener('pointermove', (ev) => {
      const pos = getPos(ev);
      const world = this.screenToWorld(pos.x, pos.y);

      if (this.project) {
        const zRoof = evaluateRoofHeight(this.project.loft, world.x, world.y);
        const zEff = evaluateEffectiveCeilingHeight(this.project.loft, world.x, world.y);
        const deckTop = this.solution?.deckTop ?? 297;
        this.callbacks.onHover?.({
          x: world.x,
          y: world.y,
          zRoof,
          clearHeadroom: zEff - deckTop,
          collarLimited: zEff < zRoof - 0.5,
        });
      }

      if (this.tool === 'draw-deck' && !this.dragState) {
        const snapped = this._snapPoint(world.x, world.y, ev.shiftKey, 'deck');
        this.hoverSnapPoint = { x: snapped.x, y: snapped.y };
        this.activeSnapGuides =
          this.snapEnabled && !ev.shiftKey
            ? { x: snapped.x, y: snapped.y, xLabel: snapped.xLabel, yLabel: snapped.yLabel }
            : null;
        this.canvas.style.cursor = 'crosshair';
        this.render();
        return;
      }

      if (this.dragState?.type === 'draw-deck' && this.deckDraft) {
        const anchor = { x: this.deckDraft.x1, y: this.deckDraft.y1, minStep: true };
        const snapped = this._snapPoint(world.x, world.y, ev.shiftKey, 'deck', anchor);
        this.deckDraft.x2 = snapped.x;
        this.deckDraft.y2 = snapped.y;
        this.activeSnapGuides =
          this.snapEnabled && !ev.shiftKey
            ? { x: snapped.x, y: snapped.y, xLabel: snapped.xLabel, yLabel: snapped.yLabel }
            : null;
        this.render();
        return;
      }

      if (this.tool === 'draw-existing' && !this.dragState) {
        const snapped = this._snapPoint(world.x, world.y, ev.shiftKey, 'existing');
        this.activeSnapGuides =
          this.snapEnabled && !ev.shiftKey
            ? { x: snapped.x, y: snapped.y, xLabel: snapped.xLabel, yLabel: snapped.yLabel }
            : null;
        this.canvas.style.cursor = 'crosshair';
        this.render();
        return;
      }

      if (this.dragState?.type === 'draw-existing' && this.existingDraft) {
        const anchor = { x: this.existingDraft.x1, y: this.existingDraft.y1, minStep: true };
        const snapped = this._snapPoint(world.x, world.y, ev.shiftKey, 'existing', anchor);
        this.existingDraft.x2 = snapped.x;
        this.existingDraft.y2 = snapped.y;
        this.activeSnapGuides =
          this.snapEnabled && !ev.shiftKey
            ? { x: snapped.x, y: snapped.y, xLabel: snapped.xLabel, yLabel: snapped.yLabel }
            : null;
        this.render();
        return;
      }

      if (this.tool === 'measure' && this.measureState && !this.measureState.locked) {
        this.measureState.p2 = this._snapPoint(world.x, world.y, ev.shiftKey);
        this.render();
        return;
      }

      if (!this.dragState) {
        const hit = this.tool === 'select' ? this._hitHandle(pos.x, pos.y) : null;
        if (hit !== this.hoverHandle) {
          this.hoverHandle = hit;
          this.canvas.style.cursor = hit ? 'grab' : this.tool === 'pan' ? 'grab' : 'crosshair';
          this.render();
        }
        return;
      }

      if (this.dragState.type === 'pan') {
        this.offsetX = this.dragState.origOX + (pos.x - this.dragState.startSX);
        this.offsetY = this.dragState.origOY + (pos.y - this.dragState.startSY);
        this.render();
        return;
      }

      if (this.dragState.type === 'handle') {
        this.canvas.style.cursor = 'grabbing';
        const dx = world.x - this.dragState.startWX;
        const dy = world.y - this.dragState.startWY;
        const hKind = this.dragState.handle.kind || '';
        const ctxKind = hKind.startsWith('existing')
          ? 'existing'
          : hKind.startsWith('deck')
            ? 'deck'
            : 'default';

        if ((hKind === 'deckMove' || hKind === 'existingMove') && this.dragState.zoneW != null) {
          const zw = this.dragState.zoneW;
          const zh = this.dragState.zoneH;
          const blRawX = this.dragState.origX - zw * 0.5 + dx;
          const blRawY = this.dragState.origY - zh * 0.5 + dy;
          const snapOpts =
            hKind === 'deckMove'
              ? {
                  hasDeck: this.dragState.hasOtherDecks,
                  fixedOriginX: this.dragState.fixedOriginX,
                  fixedOriginY: this.dragState.fixedOriginY,
                }
              : {
                  fixedOriginX: this.dragState.fixedOriginX,
                  fixedOriginY: this.dragState.fixedOriginY,
                };
          const blSnap = this._snapPoint(blRawX, blRawY, ev.shiftKey, ctxKind, null, snapOpts);
          const widthX = this.project?.loft?.widthX || 6000;
          const lengthY = this.project?.loft?.lengthY || 6400;
          const laidW = this.solution?.boardSpec?.laidWidth || 320;
          const boardLen = this.solution?.boardSpec?.length || 1200;
          const stepXMove = this.snapMode === 'full-plank' && this.dragState.hasOtherDecks ? laidW : 50;
          const stepYMove = this.snapMode === 'full-plank' && this.dragState.hasOtherDecks ? boardLen : 50;
          let blX = blSnap.x;
          let blY = blSnap.y;
          while (blX + zw > widthX && blX - stepXMove >= 0) blX -= stepXMove;
          while (blY + zh > lengthY && blY - stepYMove >= 0) blY -= stepYMove;
          blX = clamp(blX, 0, Math.max(0, widthX - zw));
          blY = clamp(blY, 0, Math.max(0, lengthY - zh));
          this.activeSnapGuides =
            this.snapEnabled && !ev.shiftKey
              ? { x: blX, y: blY, xLabel: blSnap.xLabel, yLabel: blSnap.yLabel }
              : null;
          this.callbacks.onHandleDrag?.(this.dragState.handle, blX + zw * 0.5, blY + zh * 0.5);
          return;
        }

        const snapOpts = hKind.startsWith('deck')
          ? {
              hasDeck: this.dragState.hasOtherDecks,
              fixedOriginX: this.dragState.fixedOriginX,
              fixedOriginY: this.dragState.fixedOriginY,
            }
          : ctxKind === 'existing'
            ? {
                fixedOriginX: this.dragState.fixedOriginX,
                fixedOriginY: this.dragState.fixedOriginY,
              }
            : {};

        const target = this._snapPoint(
          this.dragState.origX + dx,
          this.dragState.origY + dy,
          ev.shiftKey,
          ctxKind,
          this.dragState.origAnchor,
          snapOpts
        );
        this.activeSnapGuides =
          this.snapEnabled && !ev.shiftKey && (ctxKind === 'existing' || ctxKind === 'deck')
            ? { x: target.x, y: target.y, xLabel: target.xLabel, yLabel: target.yLabel }
            : null;
        this.callbacks.onHandleDrag?.(this.dragState.handle, target.x, target.y);
      }
    });

    this.canvas.addEventListener('pointerup', (ev) => {
      if (this.dragState?.type === 'draw-deck' && this.deckDraft) {
        const x = Math.min(this.deckDraft.x1, this.deckDraft.x2);
        const y = Math.min(this.deckDraft.y1, this.deckDraft.y2);
        const w = Math.abs(this.deckDraft.x2 - this.deckDraft.x1);
        const h = Math.abs(this.deckDraft.y2 - this.deckDraft.y1);
        this.deckDraft = null;
        this.activeSnapGuides = null;
        this.dragState = null;
        if (w >= 100 && h >= 100) {
          this.callbacks.onDrawDeckZone?.({
            x: Math.round(x),
            y: Math.round(y),
            w: Math.round(w),
            h: Math.round(h),
          });
        } else {
          this.render();
        }
      } else if (this.dragState?.type === 'draw-existing' && this.existingDraft) {
        const x = Math.min(this.existingDraft.x1, this.existingDraft.x2);
        const y = Math.min(this.existingDraft.y1, this.existingDraft.y2);
        const w = Math.abs(this.existingDraft.x2 - this.existingDraft.x1);
        const h = Math.abs(this.existingDraft.y2 - this.existingDraft.y1);
        this.existingDraft = null;
        this.activeSnapGuides = null;
        this.dragState = null;
        if (w >= 100 && h >= 100) {
          this.callbacks.onDrawExistingFloor?.({
            x: Math.round(x),
            y: Math.round(y),
            w: Math.round(w),
            h: Math.round(h),
          });
        } else {
          this.render();
        }
      } else {
        if (this.dragState?.type === 'handle') {
          this.activeSnapGuides = null;
          this.callbacks.onDragEnd?.();
        }
        this.dragState = null;
      }
      try {
        this.canvas.releasePointerCapture(ev.pointerId);
      } catch {
        // ignore
      }
    });

    this.canvas.addEventListener('pointerleave', () => {
      if (!this.dragState && (this.activeSnapGuides || this.hoverSnapPoint)) {
        this.activeSnapGuides = null;
        this.hoverSnapPoint = null;
        this.render();
      }
    });
  }

  render() {
    const ctx = this.ctx;
    if (!ctx) return;
    const w = this._width;
    const h = this._height;

    ctx.save();
    ctx.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#fafbfd';
    ctx.fillRect(0, 0, w, h);

    if (!this.project || !this.solution) {
      ctx.restore();
      return;
    }

    const p = this.project;
    const sol = this.solution;
    const widthX = p.loft?.widthX || 6000;
    const lengthY = p.loft?.lengthY || 6400;

    // 1. Subtle drafting background grid (500 mm)
    this._drawGrid(ctx, widthX, lengthY);

    // 2. Loft outer walls
    const bl = this.worldToScreen(0, 0);
    const tr = this.worldToScreen(widthX, lengthY);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(bl.x, tr.y, tr.x - bl.x, bl.y - tr.y);
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 2;
    ctx.strokeRect(bl.x, tr.y, tr.x - bl.x, bl.y - tr.y);

    // 2b. Ridge, Hip Lines & Brick Gable Wall Highlight
    this._drawRoofEnvelopeOverlays(ctx, widthX, lengthY, sol);

    // 3. Eaves Ventilation Exclusion Strips
    if (this.layers.eaves) {
      for (const er of sol.eavesRects || []) {
        this._fillHatchRect(ctx, er, 'rgba(59, 130, 246, 0.08)', '#60a5fa', 10);
      }
    }

    // 4. Ceiling Joists & Trimmers
    if (this.layers.joists) {
      this._drawJoists(ctx, sol);
    }

    // 5. Heavy Traffic Zones (subtle tint)
    for (const hz of p.heavyTrafficZones || []) {
      if (hz.enabled === false) continue;
      const a = this.worldToScreen(hz.x, hz.y + hz.h);
      const b = this.worldToScreen(hz.x + hz.w, hz.y);
      ctx.fillStyle = 'rgba(13, 148, 136, 0.06)';
      ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
      ctx.strokeStyle = 'rgba(13, 148, 136, 0.45)';
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1;
      ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
      ctx.setLineDash([]);
    }

    // 5b. Existing Flooring Zones (direct on joists — excluded from new StoreFloor)
    if (this.layers.existingFloor) {
      this._drawExistingFloorZones(ctx, p);
    }

    // 6. Loft Boards (underlayed beneath beam/support overlays or semi-transparent so structure shows!)
    if (this.layers.boards) {
      this._drawBoards(ctx, sol);
    }

    // 6b. Fixed Obstacles / Exclusions (Chimney, Tank Stand, Vertical Risers)
    if (this.layers.exclusions) {
      this._drawExclusions(ctx, p);
    }

    // 7. Cross-Beams
    if (this.layers.beams) {
      this._drawBeams(ctx, sol);
    }

    // 8. Tri-Supports & Uni-Supports
    if (this.layers.supports) {
      this._drawSupports(ctx, sol);
    }

    // 9. Safety Kerbs
    if (this.layers.kerbs) {
      this._drawKerbs(ctx, sol);
    }

    // 10. Diagonal Roof Struts (Z=0 dashed vs Z=deckTop solid + notch outline)
    if (this.layers.diagonals) {
      this._drawDiagonals(ctx, sol);
    }

    // 11. Loft Hatch & Ladder Stowage
    if (this.layers.hatch && p.hatch?.enabled !== false) {
      this._drawHatch(ctx, p.hatch);
    }

    // 12. Services
    if (this.layers.services) {
      this._drawServices(ctx, p.services || []);
    }

    // 13. Unboxed Skylight (Ceiling Laylight, Roof Pane, Daylight Frustum Slice & Clipped Area)
    if (this.layers.skylight && p.skylight?.enabled !== false) {
      this._drawSkylight(ctx, p.skylight, sol);
    }

    // 14. Headroom Contours
    if (this.layers.headroom) {
      this._drawHeadroomContours(ctx, sol.headroomContours);
    }

    // 15. Live Section Line
    if (this.layers.sectionLine && p.sectionLine) {
      this._drawSectionLine(ctx, p.sectionLine, widthX, lengthY);
    }

    // 16. Dimensions
    if (this.layers.dimensions) {
      this._drawDimensions(ctx, widthX, lengthY, sol);
    }

    // 17. Interactive Handles
    if (this.tool === 'select') {
      this._drawHandles(ctx);
    }

    // 17b. Snap Alignment Guides (Plank / Joist / Beam Row)
    if (this.activeSnapGuides) {
      this._drawSnapGuides(ctx, this.activeSnapGuides, widthX, lengthY);
    }

    // 18. Ruler Tool Overlay
    if (this.measureState) {
      this._drawMeasure(ctx, this.measureState);
    }

    // 18b. Draw-Existing Rectangle Rubber-Band Preview
    if (this.existingDraft) {
      this._drawExistingDraft(ctx, this.existingDraft, sol);
    }

    // 18c. Draw-Deck Hover 1-Plank Ghost & Rubber-Band Preview with Full-Plank Grid
    if (
      this.tool === 'draw-deck' &&
      !this.deckDraft &&
      this.hoverSnapPoint &&
      this.snapEnabled &&
      this.snapMode === 'full-plank'
    ) {
      const laidW = sol?.boardSpec?.laidWidth || 320;
      const boardLen = sol?.boardSpec?.length || 1200;
      const gx = clamp(this.hoverSnapPoint.x, 0, Math.max(0, widthX - laidW));
      const gy = clamp(this.hoverSnapPoint.y, 0, Math.max(0, lengthY - boardLen));
      const tl = this.worldToScreen(gx, Math.min(lengthY, gy + boardLen));
      const br = this.worldToScreen(Math.min(widthX, gx + laidW), gy);
      ctx.save();
      ctx.fillStyle = 'rgba(29, 78, 216, 0.10)';
      ctx.fillRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
      ctx.strokeStyle = 'rgba(29, 78, 216, 0.25)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
      ctx.restore();
    }

    if (this.deckDraft) {
      this._drawDeckDraft(ctx, this.deckDraft, sol);
    }

    // 19. Diagnostic Focus Pulse Reticle
    if (this.focusReticle) {
      this._drawFocusReticle(ctx, this.focusReticle);
    }

    ctx.restore();
  }

  _drawGrid(ctx, widthX, lengthY) {
    const step = 600;
    const minW = this.screenToWorld(0, this._height);
    const maxW = this.screenToWorld(this._width, 0);
    const startX = Math.floor(minW.x / step) * step;
    const endX = Math.ceil(maxW.x / step) * step;
    const startY = Math.floor(minW.y / step) * step;
    const endY = Math.ceil(maxW.y / step) * step;

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = startX; x <= endX; x += step) {
      const s = this.worldToScreen(x, 0);
      ctx.moveTo(s.x, 0);
      ctx.lineTo(s.x, this._height);
    }
    for (let y = startY; y <= endY; y += step) {
      const s = this.worldToScreen(0, y);
      ctx.moveTo(0, s.y);
      ctx.lineTo(this._width, s.y);
    }
    ctx.stroke();
  }

  _drawRoofEnvelopeOverlays(ctx, widthX, lengthY, sol) {
    const ridgeInfo = sol.roofRidgeInfo || getRoofRidgeInfo(this.project.loft || {});
    ctx.save();

    if (ridgeInfo.ridgeSegment) {
      const a = this.worldToScreen(ridgeInfo.ridgeSegment.x1, ridgeInfo.ridgeSegment.y1);
      const b = this.worldToScreen(ridgeInfo.ridgeSegment.x2, ridgeInfo.ridgeSegment.y2);
      ctx.strokeStyle = 'rgba(100, 116, 139, 0.45)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (ridgeInfo.hipLines && ridgeInfo.hipLines.length > 0) {
      ctx.strokeStyle = 'rgba(71, 85, 105, 0.42)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      for (const hl of ridgeInfo.hipLines) {
        const a = this.worldToScreen(hl.x1, hl.y1);
        const b = this.worldToScreen(hl.x2, hl.y2);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    const drawEndEdge = (endKey, isGable) => {
      let p1, p2, tx, ty, rot = 0;
      if (endKey === 'x-min') {
        p1 = this.worldToScreen(0, 0);
        p2 = this.worldToScreen(0, lengthY);
        tx = p1.x - 10;
        ty = (p1.y + p2.y) * 0.5;
        rot = -Math.PI / 2;
      } else if (endKey === 'x-max') {
        p1 = this.worldToScreen(widthX, 0);
        p2 = this.worldToScreen(widthX, lengthY);
        tx = p1.x + 12;
        ty = (p1.y + p2.y) * 0.5;
        rot = Math.PI / 2;
      } else if (endKey === 'y-min') {
        p1 = this.worldToScreen(0, 0);
        p2 = this.worldToScreen(widthX, 0);
        tx = (p1.x + p2.x) * 0.5;
        ty = p1.y + 12;
      } else {
        p1 = this.worldToScreen(0, lengthY);
        p2 = this.worldToScreen(widthX, lengthY);
        tx = (p1.x + p2.x) * 0.5;
        ty = p1.y - 10;
      }

      if (isGable) {
        ctx.strokeStyle = '#991b1b';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
      }

      ctx.save();
      ctx.translate(tx, ty);
      ctx.rotate(rot);
      ctx.font = '700 9px system-ui, sans-serif';
      ctx.fillStyle = isGable ? '#991b1b' : '#1d4ed8';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(isGable ? 'BRICK GABLE WALL' : 'HIPPED EAVES', 0, 0);
      ctx.restore();
    };

    for (const ge of ridgeInfo.gableEnds || []) {
      drawEndEdge(ge, true);
    }
    for (const he of ridgeInfo.hipEnds || []) {
      drawEndEdge(he, false);
    }
    ctx.restore();
  }

  _fillHatchRect(ctx, rect, fill, stroke, spacing = 10) {
    const tl = this.worldToScreen(rect.x, rect.y + rect.h);
    const br = this.worldToScreen(rect.x + rect.w, rect.y);
    const rw = br.x - tl.x;
    const rh = br.y - tl.y;
    ctx.save();
    ctx.fillStyle = fill;
    ctx.fillRect(tl.x, tl.y, rw, rh);
    ctx.beginPath();
    ctx.rect(tl.x, tl.y, rw, rh);
    ctx.clip();
    ctx.strokeStyle = stroke;
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let d = -rh; d < rw + rh; d += spacing) {
      ctx.moveTo(tl.x + d, tl.y);
      ctx.lineTo(tl.x + d - rh, tl.y + rh);
    }
    ctx.stroke();
    ctx.restore();
  }

  _drawJoists(ctx, sol) {
    for (const j of sol.joists || []) {
      const x1 = j.x - j.width * 0.5;
      const x2 = j.x + j.width * 0.5;
      for (const [s0, s1] of j.spans || []) {
        const tl = this.worldToScreen(x1, s1);
        const br = this.worldToScreen(x2, s0);
        ctx.fillStyle = j.isSound ? 'rgba(194, 145, 92, 0.32)' : 'rgba(220, 38, 38, 0.35)';
        ctx.strokeStyle = j.isSound ? 'rgba(146, 98, 45, 0.65)' : '#dc2626';
        ctx.lineWidth = 1;
        ctx.fillRect(tl.x, tl.y, Math.max(2, br.x - tl.x), br.y - tl.y);
        ctx.strokeRect(tl.x, tl.y, Math.max(2, br.x - tl.x), br.y - tl.y);
      }
      // Centreline
      const topC = this.worldToScreen(j.x, this.project.loft?.lengthY || 6400);
      const botC = this.worldToScreen(j.x, 0);
      ctx.strokeStyle = 'rgba(146, 98, 45, 0.25)';
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(botC.x, botC.y);
      ctx.lineTo(topC.x, topC.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    for (const t of sol.trimmers || []) {
      const tl = this.worldToScreen(t.x, t.y + t.h);
      const br = this.worldToScreen(t.x + t.w, t.y);
      ctx.fillStyle = 'rgba(180, 125, 65, 0.45)';
      ctx.strokeStyle = '#784e23';
      ctx.lineWidth = 1;
      ctx.fillRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
      ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
    }
  }

  _drawExistingFloorZones(ctx, project) {
    for (const ef of project.existingFloorZones || []) {
      if (ef.enabled === false) continue;
      const tl = this.worldToScreen(ef.x, ef.y + ef.h);
      const br = this.worldToScreen(ef.x + ef.w, ef.y);
      const rw = br.x - tl.x;
      const rh = br.y - tl.y;

      ctx.save();
      ctx.fillStyle = 'rgba(100, 116, 139, 0.18)';
      ctx.fillRect(tl.x, tl.y, rw, rh);

      // Draw longitudinal plank joint texture inside existing floor rectangle
      ctx.save();
      ctx.beginPath();
      ctx.rect(tl.x, tl.y, rw, rh);
      ctx.clip();
      ctx.strokeStyle = 'rgba(71, 85, 105, 0.30)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let px = ef.x + 150; px < ef.x + ef.w - 30; px += 150) {
        const sp = this.worldToScreen(px, ef.y);
        ctx.moveTo(sp.x, tl.y);
        ctx.lineTo(sp.x, br.y);
      }
      ctx.stroke();
      ctx.restore();

      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 1.8;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(tl.x, tl.y, rw, rh);
      ctx.setLineDash([]);

      if (rw > 34 && rh > 20) {
        const areaM2 = (ef.w * ef.h) / 1e6;
        const shortName =
          rw > 95 ? (ef.name || 'EXISTING FLOOR').slice(0, 18).toUpperCase() : 'EXISTING';
        const line1 = shortName;
        const line2 = `${areaM2.toFixed(2)} m² (Z=${Math.round(ef.heightMm ?? 22)}mm)`;
        const cx = tl.x + rw * 0.5;
        const cy = tl.y + rh * 0.5;
        ctx.font = '700 8.5px system-ui, sans-serif';
        const tw = Math.max(ctx.measureText(line1).width, rh > 34 ? ctx.measureText(line2).width : 0) + 10;
        const boxH = rh > 34 ? 24 : 13;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
        ctx.fillRect(cx - tw * 0.5, cy - boxH * 0.5, tw, boxH);
        ctx.fillStyle = '#334155';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        if (rh > 34) {
          ctx.fillText(line1, cx, cy - 5);
          ctx.font = '600 8px ui-monospace, monospace';
          ctx.fillStyle = '#475569';
          ctx.fillText(line2, cx, cy + 6);
        } else {
          ctx.fillText(line1, cx, cy);
        }
      }
      ctx.restore();
    }
  }

  _drawBoards(ctx, sol) {
    for (const b of sol.boards || []) {
      const tl = this.worldToScreen(b.x, b.y + b.h);
      const br = this.worldToScreen(b.x + b.w, b.y);
      const rw = br.x - tl.x;
      const rh = br.y - tl.y;
      const hasCornerCutout = (b.notches || []).some((n) => n.isCornerCutout);

      ctx.save();
      const fillCol = b.isNotched
        ? 'rgba(234, 179, 8, 0.28)'
        : b.isRipped || b.isShortened
          ? 'rgba(214, 172, 114, 0.34)'
          : 'rgba(222, 184, 135, 0.28)';

      if (hasCornerCutout && (b.solidPolygons || []).length > 0) {
        for (const sp of b.solidPolygons) {
          this._drawPoly(ctx, sp, fillCol, 'rgba(138, 96, 48, 0.72)', 1, []);
        }
      } else {
        // Draw board face with evenodd path cutting out any diagonal/riser notches
        ctx.beginPath();
        ctx.rect(tl.x, tl.y, rw, rh);
        for (const n of b.notches || []) {
          if (n.polygon.length >= 3) {
            n.polygon.forEach((pt, idx) => {
              const sp = this.worldToScreen(pt.x, pt.y);
              if (idx === 0) ctx.moveTo(sp.x, sp.y);
              else ctx.lineTo(sp.x, sp.y);
            });
            ctx.closePath();
          }
        }
        ctx.fillStyle = fillCol;
        ctx.fill('evenodd');

        // Board perimeter
        ctx.strokeStyle = 'rgba(138, 96, 48, 0.72)';
        ctx.lineWidth = 1;
        ctx.strokeRect(tl.x, tl.y, rw, rh);
      }

      // Highlight diagonal / riser notch cutout edge (skip L-corner box edges)
      for (const n of b.notches || []) {
        if (n.isCornerCutout) continue;
        ctx.beginPath();
        n.polygon.forEach((pt, idx) => {
          const sp = this.worldToScreen(pt.x, pt.y);
          if (idx === 0) ctx.moveTo(sp.x, sp.y);
          else ctx.lineTo(sp.x, sp.y);
        });
        ctx.closePath();
        ctx.strokeStyle = '#dc2626';
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }

      // Label if wide enough on screen
      if (rw > 26 && rh > 24) {
        let lx = tl.x + rw * 0.5;
        let ly = tl.y + rh * 0.5;
        if (hasCornerCutout && b.solidPolygons?.length > 0) {
          const c = polygonCentroid(b.solidPolygons[0]);
          const sc = this.worldToScreen(c.x, c.y);
          lx = sc.x;
          ly = sc.y;
        }
        ctx.fillStyle = 'rgba(71, 52, 30, 0.75)';
        ctx.font = '600 9.5px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(b.id, lx, ly);
      }
      ctx.restore();
    }
  }

  _drawBeams(ctx, sol) {
    const bw = sol.config.crossBeam.width;
    for (const b of sol.beams || []) {
      const tl = this.worldToScreen(b.x1, b.y + bw * 0.5);
      const br = this.worldToScreen(b.x2, b.y - bw * 0.5);
      ctx.fillStyle = b.isCut ? 'rgba(217, 119, 6, 0.28)' : 'rgba(37, 99, 235, 0.22)';
      ctx.strokeStyle = b.isCut ? '#b45309' : '#1d4ed8';
      ctx.lineWidth = 1.5;
      ctx.fillRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
      ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);

      if (b.isCut && br.x - tl.x > 40) {
        ctx.fillStyle = '#92400e';
        ctx.font = '700 9px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`${Math.round(b.length)}`, (tl.x + br.x) * 0.5, (tl.y + br.y) * 0.5);
      }
    }
  }

  _drawSupports(ctx, sol) {
    for (const s of sol.supports || []) {
      const p = this.worldToScreen(s.x, s.y);
      if (s.type === 'tri') {
        const hw = Math.max(4, 38 * this.scale);
        const hl = Math.max(6, 120 * this.scale);
        ctx.fillStyle = s.valid ? 'rgba(37, 99, 235, 0.85)' : '#dc2626';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y - hl);
        ctx.lineTo(p.x + hw, p.y + hl * 0.65);
        ctx.lineTo(p.x - hw, p.y + hl * 0.65);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else {
        const r = Math.max(4, 36 * this.scale);
        ctx.fillStyle = !s.valid
          ? '#dc2626'
          : s.role === 'constrained-end'
          ? '#7c3aed'
          : '#0d9488';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1;
        ctx.fillRect(p.x - r, p.y - r, r * 2, r * 2);
        ctx.strokeRect(p.x - r, p.y - r, r * 2, r * 2);
      }
    }
  }

  _drawKerbs(ctx, sol) {
    for (const k of sol.kerbs || []) {
      const a = this.worldToScreen(k.x1, k.y1);
      const b = this.worldToScreen(k.x2, k.y2);
      ctx.save();
      ctx.strokeStyle = '#059669';
      ctx.lineWidth = 5;
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();

      const mx = (a.x + b.x) * 0.5;
      const my = (a.y + b.y) * 0.5;
      const isVertical = Math.abs(b.y - a.y) > Math.abs(b.x - a.x);
      const lbl = `KERB ${k.heightMm}mm`;
      ctx.save();
      ctx.font = '700 8.5px ui-monospace, monospace';
      const tw = ctx.measureText(lbl).width + 6;
      if (isVertical) {
        ctx.translate(mx - k.nx * 9, my);
        ctx.rotate(-Math.PI / 2);
      } else {
        ctx.translate(mx, my + k.ny * 10);
      }
      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.fillRect(-tw * 0.5, -6, tw, 12);
      ctx.fillStyle = '#065f46';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(lbl, 0, 0);
      ctx.restore();
      ctx.restore();
    }
  }

  _drawDiagonals(ctx, sol) {
    for (const dp of sol.diagonalProjections || []) {
      // Z = 0 floor footprint (dashed)
      if (dp.floorFootprint.length >= 3) {
        this._drawPoly(ctx, dp.floorFootprint, 'rgba(71, 85, 105, 0.14)', '#475569', 1.2, [4, 3]);
      }

      // Line from base center to deck center
      if (dp.floorSlice && dp.deckSlice) {
        const p1 = this.worldToScreen(dp.floorSlice.center.x, dp.floorSlice.center.y);
        const p2 = this.worldToScreen(dp.deckSlice.center.x, dp.deckSlice.center.y);
        ctx.strokeStyle = '#991b1b';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
      }

      // Z = deckTop + 10mm notch zone (light halo)
      if (dp.notchPolygon.length >= 3) {
        this._drawPoly(ctx, dp.notchPolygon, 'rgba(220, 38, 38, 0.1)', 'rgba(220, 38, 38, 0.55)', 1, [3, 2]);
      }

      // Z = deckTop solid strut section
      if (dp.deckFootprint.length >= 3) {
        this._drawPoly(ctx, dp.deckFootprint, 'rgba(220, 38, 38, 0.58)', '#991b1b', 1.6, []);
      }
    }
  }

  _drawHatch(ctx, hatch) {
    const tl = this.worldToScreen(hatch.x, hatch.y + hatch.h);
    const br = this.worldToScreen(hatch.x + hatch.w, hatch.y);
    const rw = br.x - tl.x;
    const rh = br.y - tl.y;

    const hinge = hatch.hingeEdge || 'bottom';
    const stowLen = Math.max(0, Number(hatch.ladderStowageLength || 0));
    if (stowLen > 10) {
      let sx = hatch.x;
      let sy = hatch.y;
      let sw = hatch.w;
      let sh = hatch.h;
      if (hinge === 'top') {
        sy = hatch.y + hatch.h;
        sh = stowLen;
      } else if (hinge === 'bottom') {
        sy = hatch.y - stowLen;
        sh = stowLen;
      } else if (hinge === 'left') {
        sx = hatch.x - stowLen;
        sw = stowLen;
      } else {
        sx = hatch.x + hatch.w;
        sw = stowLen;
      }
      const stl = this.worldToScreen(sx, sy + sh);
      const sbr = this.worldToScreen(sx + sw, sy);
      ctx.save();
      ctx.fillStyle = 'rgba(37, 99, 235, 0.06)';
      ctx.strokeStyle = 'rgba(37, 99, 235, 0.48)';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([5, 4]);
      ctx.fillRect(stl.x, stl.y, sbr.x - stl.x, sbr.y - stl.y);
      ctx.strokeRect(stl.x, stl.y, sbr.x - stl.x, sbr.y - stl.y);
      ctx.setLineDash([]);
      const stowW = sbr.x - stl.x;
      const stowH = sbr.y - stl.y;
      if (stowW > 36 && stowH > 18) {
        const cx = (stl.x + sbr.x) * 0.5;
        const cy = (stl.y + sbr.y) * 0.5;
        ctx.font = '700 8px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        if (stowW < 76 && stowH >= 26) {
          const tw = ctx.measureText('LADDER').width + 6;
          ctx.fillStyle = 'rgba(255, 255, 255, 0.86)';
          ctx.fillRect(cx - tw * 0.5, cy - 10, tw, 20);
          ctx.fillStyle = 'rgba(30, 64, 175, 0.85)';
          ctx.fillText('LADDER', cx, cy - 4.5);
          ctx.fillText('STOW', cx, cy + 4.5);
        } else {
          const lbl = stowW >= 76 ? 'LADDER STOW' : 'LADDER';
          const tw = ctx.measureText(lbl).width + 6;
          ctx.fillStyle = 'rgba(255, 255, 255, 0.86)';
          ctx.fillRect(cx - tw * 0.5, cy - 6, tw, 12);
          ctx.fillStyle = 'rgba(30, 64, 175, 0.85)';
          ctx.fillText(lbl, cx, cy);
        }
      }
      ctx.restore();
    }

    ctx.fillStyle = 'rgba(241, 245, 249, 0.94)';
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 2;
    ctx.fillRect(tl.x, tl.y, rw, rh);
    ctx.strokeRect(tl.x, tl.y, rw, rh);

    // X diagonal cross inside hatch
    ctx.strokeStyle = 'rgba(51, 65, 85, 0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(tl.x, tl.y);
    ctx.lineTo(br.x, br.y);
    ctx.moveTo(br.x, tl.y);
    ctx.lineTo(tl.x, br.y);
    ctx.stroke();

    // Hinge edge indicator
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 3;
    ctx.beginPath();
    if (hinge === 'top') {
      ctx.moveTo(tl.x, tl.y);
      ctx.lineTo(br.x, tl.y);
    } else if (hinge === 'bottom') {
      ctx.moveTo(tl.x, br.y);
      ctx.lineTo(br.x, br.y);
    } else if (hinge === 'left') {
      ctx.moveTo(tl.x, tl.y);
      ctx.lineTo(tl.x, br.y);
    } else {
      ctx.moveTo(br.x, tl.y);
      ctx.lineTo(br.x, br.y);
    }
    ctx.stroke();

    if (rw > 24 && rh > 16) {
      const hcx = tl.x + rw * 0.5;
      const hcy = tl.y + rh * 0.5;
      ctx.font = '700 9.5px system-ui, sans-serif';
      const htw = ctx.measureText('HATCH').width + 6;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.fillRect(hcx - htw * 0.5, hcy - 6.5, htw, 13);
      ctx.fillStyle = '#0f172a';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('HATCH', hcx, hcy);
    }
  }

  _drawExclusions(ctx, project) {
    for (const ez of project.exclusionZones || []) {
      if (ez.enabled === false) continue;
      const tl = this.worldToScreen(ez.x, ez.y + ez.h);
      const br = this.worldToScreen(ez.x + ez.w, ez.y);
      const rw = br.x - tl.x;
      const rh = br.y - tl.y;
      const kind = ez.kind || 'exclusion';

      if (kind === 'chimney') {
        this._fillHatchRect(ctx, ez, 'rgba(180, 83, 9, 0.22)', '#9a3412', 8);
        ctx.strokeStyle = '#9a3412';
        ctx.lineWidth = 2;
        ctx.strokeRect(tl.x, tl.y, rw, rh);
      } else if (kind === 'tank-stand') {
        this._fillHatchRect(ctx, ez, 'rgba(217, 119, 6, 0.16)', '#b45309', 10);
        ctx.strokeStyle = '#b45309';
        ctx.lineWidth = 1.8;
        ctx.strokeRect(tl.x, tl.y, rw, rh);
      } else if (kind === 'riser') {
        ctx.fillStyle = 'rgba(100, 116, 139, 0.22)';
        ctx.strokeStyle = '#475569';
        ctx.lineWidth = 1.6;
        ctx.fillRect(tl.x, tl.y, rw, rh);
        ctx.strokeRect(tl.x, tl.y, rw, rh);
        // Twin vertical grey pipe circles inside riser footprint
        const cy = tl.y + rh * 0.5;
        const r = Math.max(3, Math.min(rw, rh) * 0.18);
        for (const ox of [-r * 1.15, r * 1.15]) {
          ctx.fillStyle = '#94a3b8';
          ctx.strokeStyle = '#334155';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.arc(tl.x + rw * 0.5 + ox, cy, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      } else {
        this._fillHatchRect(ctx, ez, 'rgba(100, 116, 139, 0.15)', '#475569', 9);
        ctx.strokeStyle = '#475569';
        ctx.lineWidth = 1.6;
        ctx.strokeRect(tl.x, tl.y, rw, rh);
      }

      if (rw > 24 && rh > 14) {
        const shortLabel =
          kind === 'chimney'
            ? 'CHIMNEY'
            : kind === 'tank-stand'
              ? 'TANK STAND'
              : kind === 'riser'
                ? 'PIPES'
                : (ez.label || 'EXCL').slice(0, 12).toUpperCase();
        const lx = tl.x + rw * 0.5;
        const ly = kind === 'riser' ? tl.y - 8 : tl.y + rh * 0.5;
        ctx.save();
        ctx.font = '700 8.5px system-ui, sans-serif';
        const tw = ctx.measureText(shortLabel).width + 6;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
        ctx.fillRect(lx - tw * 0.5, ly - 6, tw, 12);
        ctx.fillStyle = kind === 'chimney' ? '#7c2d12' : kind === 'tank-stand' ? '#92400e' : '#334155';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(shortLabel, lx, ly);
        ctx.restore();
      }
    }
  }

  _drawServices(ctx, services) {
    for (const s of services) {
      if (s.enabled === false) continue;
      if (s.type === 'pipe' || s.type === 'cable') {
        const a = this.worldToScreen(s.x1 ?? s.x ?? 0, s.y1 ?? s.y ?? 0);
        const b = this.worldToScreen(s.x2 ?? s.x ?? 0, s.y2 ?? s.y ?? 0);
        if (s.type === 'pipe' && s.blocksBeams === true) {
          const padPx = Math.max(6, (s.radius ?? 45) * 2 * this.scale);
          ctx.save();
          ctx.strokeStyle = 'rgba(220, 38, 38, 0.35)';
          ctx.lineWidth = padPx;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
          ctx.restore();
        }
        ctx.strokeStyle =
          s.type === 'pipe' ? (s.blocksBeams ? '#dc2626' : '#0284c7') : '#ca8a04';
        ctx.lineWidth = s.blocksBeams ? 3.5 : 3;
        ctx.setLineDash(s.type === 'cable' ? [6, 4] : s.blocksBeams ? [8, 3] : []);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.setLineDash([]);

        if (this.scale >= 0.08 && s.label) {
          const mx = (a.x + b.x) * 0.5;
          const my = (a.y + b.y) * 0.5 - 8;
          const tag = s.label.split('(')[0].trim();
          ctx.save();
          ctx.font = '600 8.5px system-ui, sans-serif';
          ctx.fillStyle = s.blocksBeams ? '#b91c1c' : '#0369a1';
          ctx.textAlign = 'center';
          ctx.fillText(tag, mx, my);
          ctx.restore();
        }
      } else if (s.type === 'downlighter') {
        const p = this.worldToScreen(s.x, s.y);
        const r = Math.max(6, (s.radius ?? 75) * this.scale);
        ctx.fillStyle = 'rgba(234, 179, 8, 0.28)';
        ctx.strokeStyle = '#ca8a04';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else if (s.type === 'tank' || s.type === 'boiler' || s.type === 'riser') {
        const tl = this.worldToScreen(s.x, s.y + (s.h ?? (s.type === 'riser' ? 180 : 600)));
        const br = this.worldToScreen(s.x + (s.w ?? (s.type === 'riser' ? 180 : 600)), s.y);
        ctx.fillStyle = s.type === 'riser' ? 'rgba(100, 116, 139, 0.24)' : 'rgba(14, 165, 233, 0.18)';
        ctx.strokeStyle = s.type === 'riser' ? '#475569' : '#0369a1';
        ctx.lineWidth = 1.5;
        ctx.fillRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
        ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
      }
    }
  }

  _drawSkylight(ctx, sky, sol) {
    const lay = sky.laylight;
    const roof = sky.roofPane;

    // 1. Daylight Frustum Slice at Z = deckTop (amber translucent)
    const fr = sol.skylightFrustum;
    if (fr && fr.frustumSlicePoly.length >= 3) {
      this._drawPoly(
        ctx,
        fr.frustumSlicePoly,
        'rgba(245, 158, 11, 0.20)',
        '#d97706',
        1.5,
        [6, 4]
      );

      // Rays from roof pane corners to laylight corners
      ctx.strokeStyle = 'rgba(217, 119, 6, 0.45)';
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1;
      for (let i = 0; i < 4; i++) {
        const lc = this.worldToScreen(fr.layCorners[i].x, fr.layCorners[i].y);
        const rc = this.worldToScreen(fr.roofCorners[i].x, fr.roofCorners[i].y);
        ctx.beginPath();
        ctx.moveTo(lc.x, lc.y);
        ctx.lineTo(rc.x, rc.y);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }

    // 2. Clipped deck overlap polygons (bright warning highlight)
    for (const cp of sol.daylightClipping?.clippedPolygons || []) {
      this._drawPoly(ctx, cp, 'rgba(249, 115, 22, 0.48)', '#c2410c', 2, []);
    }

    // 3. Ceiling Laylight (Red Cross-Hatch No-Step Zone)
    if (lay && lay.enabled !== false) {
      this._fillHatchRect(ctx, lay, 'rgba(239, 68, 68, 0.16)', '#dc2626', 9);
      const tl = this.worldToScreen(lay.x, lay.y + lay.h);
      const br = this.worldToScreen(lay.x + lay.w, lay.y);
      ctx.strokeStyle = '#dc2626';
      ctx.lineWidth = 2;
      ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
      if (br.x - tl.x > 34) {
        const label = br.x - tl.x > 90 ? 'LAYLIGHT (NO STEP)' : 'NO STEP';
        const lx = (tl.x + br.x) * 0.5;
        const ly = (tl.y + br.y) * 0.5;
        ctx.font = '700 9.5px system-ui, sans-serif';
        const tw = ctx.measureText(label).width + 8;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
        ctx.fillRect(lx - tw * 0.5, ly - 7, tw, 14);
        ctx.fillStyle = '#991b1b';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, lx, ly);
      }
    }

    // 4. Roof Skylight Pane
    if (roof && roof.w > 0 && roof.h > 0) {
      const tl = this.worldToScreen(roof.x, roof.y + roof.h);
      const br = this.worldToScreen(roof.x + roof.w, roof.y);
      ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
      ctx.strokeStyle = '#0284c7';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([7, 4]);
      ctx.fillRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
      ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
      ctx.setLineDash([]);
      if (br.x - tl.x > 38) {
        const label = br.x - tl.x > 80 ? 'ROOF SKYLIGHT' : 'SKYLIGHT';
        const lx = (tl.x + br.x) * 0.5;
        const ly = tl.y + 11;
        ctx.font = '600 9.5px system-ui, sans-serif';
        const tw = ctx.measureText(label).width + 6;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
        ctx.fillRect(lx - tw * 0.5, ly - 6, tw, 12);
        ctx.fillStyle = '#0369a1';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, lx, ly);
      }
    }
  }

  _drawHeadroomContours(ctx, contours) {
    if (!contours) return;
    const styles = {
      500: { color: '#94a3b8', label: '0.5m', frac: 0.12 },
      1000: { color: '#64748b', label: '1.0m', frac: 0.30 },
      1500: { color: '#3b82f6', label: '1.5m', frac: 0.68 },
      1800: { color: '#1d4ed8', label: '1.8m', frac: 0.86 },
    };
    for (const [lvlStr, segs] of Object.entries(contours)) {
      const st = styles[lvlStr] || { color: '#64748b', label: `${Number(lvlStr) / 1000}m`, frac: 0.5 };
      ctx.strokeStyle = st.color;
      ctx.lineWidth = 1.1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      for (const [a, b] of segs) {
        const sa = this.worldToScreen(a.x, a.y);
        const sb = this.worldToScreen(b.x, b.y);
        ctx.moveTo(sa.x, sa.y);
        ctx.lineTo(sb.x, sb.y);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      if (segs.length > 0) {
        const midSeg = segs[Math.min(segs.length - 1, Math.floor(segs.length * st.frac))];
        const p = this.worldToScreen(midSeg[0].x, midSeg[0].y);
        ctx.font = '700 9px ui-monospace, monospace';
        const tw = ctx.measureText(st.label).width + 4;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.82)';
        ctx.fillRect(p.x + 1, p.y - 9, tw, 11);
        ctx.fillStyle = st.color;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(st.label, p.x + 3, p.y - 1);
      }
    }
  }

  _drawSectionLine(ctx, sec, widthX, lengthY) {
    const axis = sec.axis || 'y';
    const pos = sec.pos ?? 2400;
    const a = axis === 'y' ? this.worldToScreen(-150, pos) : this.worldToScreen(pos, -140);
    const b =
      axis === 'y'
        ? this.worldToScreen(widthX + 150, pos)
        : this.worldToScreen(pos, lengthY + 140);

    ctx.save();
    ctx.strokeStyle = '#be185d';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([9, 5, 2, 5]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.setLineDash([]);

    const drawMarker = (x, y) => {
      ctx.fillStyle = '#be185d';
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 9px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('A', x, y + 0.5);
    };

    if (axis === 'x') {
      drawMarker(a.x + 12, a.y);
      drawMarker(b.x + 12, b.y);
    } else {
      drawMarker(a.x, a.y - 10);
      drawMarker(b.x, b.y - 10);
    }
    ctx.restore();
  }

  _drawDimensions(ctx, widthX, lengthY, sol) {
    ctx.save();
    ctx.strokeStyle = '#64748b';
    ctx.fillStyle = '#334155';
    ctx.lineWidth = 1;
    ctx.font = '600 10.5px ui-monospace, monospace';

    const ridgeInfo = sol.roofRidgeInfo || getRoofRidgeInfo(this.project.loft || {});
    const hasLeftWallLabel =
      (ridgeInfo.gableEnds || []).includes('x-min') || (ridgeInfo.hipEnds || []).includes('x-min');

    // Bottom loft width dimension
    const l1 = this.worldToScreen(0, -250);
    const l2 = this.worldToScreen(widthX, -250);
    ctx.beginPath();
    ctx.moveTo(l1.x, l1.y);
    ctx.lineTo(l2.x, l2.y);
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.fillText(`Loft X: ${this.fmtLen(widthX)}`, (l1.x + l2.x) * 0.5, l1.y + 14);

    // Left loft length dimension (extra clearance when Brick Gable / Hipped Eaves label sits on x-min)
    const leftOffset = hasLeftWallLabel ? -380 : -240;
    const v1 = this.worldToScreen(leftOffset, 0);
    const v2 = this.worldToScreen(leftOffset, lengthY);
    ctx.beginPath();
    ctx.moveTo(v1.x, v1.y);
    ctx.lineTo(v2.x, v2.y);
    ctx.stroke();
    ctx.save();
    ctx.translate(v1.x - 12, (v1.y + v2.y) * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(`Loft Y: ${this.fmtLen(lengthY)}`, 0, 0);
    ctx.restore();

    // Deck bounding box callout cleanly outside top loft edge with white halo
    if (sol.deckBBox.w > 0 && sol.deckBBox.h > 0) {
      const dimY = Math.max(lengthY + 290, sol.deckBBox.maxY + 220);
      const db1 = this.worldToScreen(sol.deckBBox.minX, dimY);
      const db2 = this.worldToScreen(sol.deckBBox.maxX, dimY);
      const e1 = this.worldToScreen(sol.deckBBox.minX, sol.deckBBox.maxY);
      const e2 = this.worldToScreen(sol.deckBBox.maxX, sol.deckBBox.maxY);
      ctx.strokeStyle = 'rgba(29, 78, 216, 0.35)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(e1.x, e1.y);
      ctx.lineTo(db1.x, db1.y);
      ctx.moveTo(e2.x, e2.y);
      ctx.lineTo(db2.x, db2.y);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.strokeStyle = '#1d4ed8';
      ctx.beginPath();
      ctx.moveTo(db1.x, db1.y);
      ctx.lineTo(db2.x, db2.y);
      ctx.stroke();

      const lbl = `Deck: ${this.fmtLen(sol.deckBBox.w)} × ${this.fmtLen(sol.deckBBox.h)}`;
      const mx = (db1.x + db2.x) * 0.5;
      const my = db1.y - 8;
      const tw = ctx.measureText(lbl).width + 10;
      ctx.fillStyle = 'rgba(250, 251, 253, 0.92)';
      ctx.fillRect(mx - tw * 0.5, my - 7, tw, 14);
      ctx.fillStyle = '#1d4ed8';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(lbl, mx, my);
    }
    ctx.restore();
  }

  _drawHandles(ctx) {
    for (const h of this.handles) {
      const p = this.worldToScreen(h.x, h.y);
      const isHover = this.hoverHandle && this.hoverHandle.id === h.id;
      const isExisting = (h.kind || '').startsWith('existing');
      ctx.save();
      ctx.fillStyle =
        h.kind === 'sectionLine'
          ? '#be185d'
          : isExisting
            ? isHover
              ? '#b45309'
              : '#fffbeb'
            : isHover
              ? '#1d4ed8'
              : '#ffffff';
      ctx.strokeStyle =
        h.kind === 'sectionLine' ? '#ffffff' : isExisting ? '#b45309' : '#1d4ed8';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, isHover ? 6.5 : 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      if (isHover) {
        ctx.fillStyle = '#0f172a';
        ctx.font = '600 10.5px system-ui, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(h.label, p.x + 9, p.y - 6);
      }
      ctx.restore();
    }
  }

  _drawSnapGuides(ctx, guide, widthX, lengthY) {
    if (!guide) return;
    ctx.save();
    ctx.strokeStyle = 'rgba(13, 148, 136, 0.55)';
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 4]);

    const xBot = this.worldToScreen(guide.x, 0);
    const xTop = this.worldToScreen(guide.x, lengthY);
    const yLeft = this.worldToScreen(0, guide.y);
    const yRight = this.worldToScreen(widthX, guide.y);

    ctx.beginPath();
    ctx.moveTo(xBot.x, xBot.y);
    ctx.lineTo(xTop.x, xTop.y);
    ctx.moveTo(yLeft.x, yLeft.y);
    ctx.lineTo(yRight.x, yRight.y);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.font = '700 9px ui-monospace, monospace';
    if (guide.xLabel) {
      const txt = `${guide.xLabel}: ${Math.round(guide.x)}`;
      const tw = ctx.measureText(txt).width + 8;
      ctx.fillStyle = 'rgba(15, 118, 110, 0.9)';
      ctx.fillRect(xTop.x - tw * 0.5, xTop.y - 16, tw, 13);
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(txt, xTop.x, xTop.y - 9.5);
    }
    if (guide.yLabel) {
      const txt = `${guide.yLabel}: ${Math.round(guide.y)}`;
      const tw = ctx.measureText(txt).width + 8;
      ctx.fillStyle = 'rgba(15, 118, 110, 0.9)';
      ctx.fillRect(yRight.x + 4, yRight.y - 6.5, tw, 13);
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(txt, yRight.x + 8, yRight.y);
    }
    ctx.restore();
  }

  _drawMeasure(ctx, ms) {
    const a = this.worldToScreen(ms.p1.x, ms.p1.y);
    const b = this.worldToScreen(ms.p2.x, ms.p2.y);
    const dx = Math.abs(ms.p2.x - ms.p1.x);
    const dy = Math.abs(ms.p2.y - ms.p1.y);
    const dist = Math.hypot(dx, dy);

    ctx.save();
    ctx.strokeStyle = '#7c3aed';
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.setLineDash([]);

    const mx = (a.x + b.x) * 0.5;
    const my = (a.y + b.y) * 0.5;
    const label = `${this.fmtLen(dist)} (ΔX ${this.fmtLen(dx)}, ΔY ${this.fmtLen(dy)})`;
    ctx.font = '700 11px ui-monospace, monospace';
    const tw = ctx.measureText(label).width + 12;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
    ctx.fillRect(mx - tw * 0.5, my - 24, tw, 18);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, mx, my - 15);
    ctx.restore();
  }

  _drawExistingDraft(ctx, draft, sol) {
    const x = Math.min(draft.x1, draft.x2);
    const y = Math.min(draft.y1, draft.y2);
    const w = Math.abs(draft.x2 - draft.x1);
    const h = Math.abs(draft.y2 - draft.y1);
    const tl = this.worldToScreen(x, y + h);
    const br = this.worldToScreen(x + w, y);
    const rw = br.x - tl.x;
    const rh = br.y - tl.y;

    ctx.save();
    ctx.fillStyle = 'rgba(217, 119, 6, 0.16)';
    ctx.fillRect(tl.x, tl.y, rw, rh);
    ctx.strokeStyle = '#b45309';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(tl.x, tl.y, rw, rh);
    ctx.setLineDash([]);

    const laidW = sol?.boardSpec?.laidWidth || 320;
    const beamY = sol?.beamSpacingY || 600;
    const pRatio = w / laidW;
    const rRatio = h / beamY;
    const fmtCount = (v) =>
      Math.abs(v - Math.round(v)) * laidW < 2.5 ? `${Math.round(v)}` : v.toFixed(1);
    const fmtRows = (v) =>
      Math.abs(v - Math.round(v)) * beamY < 2.5 ? `${Math.round(v)}` : v.toFixed(1);
    const areaM2 = (w * h) / 1e6;
    const label = `${this.fmtLen(w)} × ${this.fmtLen(h)} (${areaM2.toFixed(2)} m²) • ${fmtCount(pRatio)}p × ${fmtRows(rRatio)}r`;

    const mx = tl.x + rw * 0.5;
    const my = tl.y + rh * 0.5;
    ctx.font = '700 10.5px ui-monospace, monospace';
    const tw = ctx.measureText(label).width + 12;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
    ctx.fillRect(mx - tw * 0.5, my - 10, tw, 20);
    ctx.fillStyle = '#fef3c7';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, mx, my);
    ctx.restore();
  }

  _drawDeckDraft(ctx, draft, sol) {
    const x = Math.min(draft.x1, draft.x2);
    const y = Math.min(draft.y1, draft.y2);
    const w = Math.abs(draft.x2 - draft.x1);
    const h = Math.abs(draft.y2 - draft.y1);
    const tl = this.worldToScreen(x, y + h);
    const br = this.worldToScreen(x + w, y);
    const rw = br.x - tl.x;
    const rh = br.y - tl.y;

    const laidW = sol?.boardSpec?.laidWidth || 320;
    const boardLen = sol?.boardSpec?.length || 1200;

    ctx.save();
    ctx.fillStyle = 'rgba(37, 99, 235, 0.12)';
    ctx.fillRect(tl.x, tl.y, rw, rh);

    // Draw individual full-plank tiles inside draft rectangle
    if (w > 10 && h > 10) {
      for (let px = x; px < x + w - 0.5; px += laidW) {
        const pw = Math.min(laidW, x + w - px);
        for (let py = y; py < y + h - 0.5; py += boardLen) {
          const ph = Math.min(boardLen, y + h - py);
          const ptl = this.worldToScreen(px, py + ph);
          const pbr = this.worldToScreen(px + pw, py);
          const isFull = pw >= laidW - 1 && ph >= boardLen - 1;
          ctx.fillStyle = isFull ? 'rgba(219, 234, 254, 0.35)' : 'rgba(251, 191, 36, 0.28)';
          ctx.fillRect(ptl.x, ptl.y, pbr.x - ptl.x, pbr.y - ptl.y);
          ctx.strokeStyle = isFull ? 'rgba(29, 78, 216, 0.45)' : 'rgba(180, 83, 9, 0.55)';
          ctx.lineWidth = 1;
          ctx.setLineDash([]);
          ctx.strokeRect(ptl.x, ptl.y, pbr.x - ptl.x, pbr.y - ptl.y);
        }
      }
    }

    ctx.strokeStyle = '#1d4ed8';
    ctx.lineWidth = 2.2;
    ctx.setLineDash([7, 4]);
    ctx.strokeRect(tl.x, tl.y, rw, rh);
    ctx.setLineDash([]);

    const nW = Math.round(w / laidW);
    const nL = Math.round(h / boardLen);
    const isExactFull =
      nW >= 1 && nL >= 1 && Math.abs(w - nW * laidW) < 2 && Math.abs(h - nL * boardLen) < 2;
    const areaM2 = (w * h) / 1e6;
    const label = isExactFull
      ? `${nW} × ${nL} full planks (${nW * nL} pcs) • ${this.fmtLen(w)} × ${this.fmtLen(h)} (${areaM2.toFixed(2)} m²)`
      : `${this.fmtLen(w)} × ${this.fmtLen(h)} (${areaM2.toFixed(2)} m²) • ${(w / laidW).toFixed(1)}p W × ${(h / boardLen).toFixed(1)}p L`;

    const mx = tl.x + rw * 0.5;
    const my = tl.y + rh * 0.5;
    ctx.font = '700 10.5px ui-monospace, monospace';
    const tw = ctx.measureText(label).width + 12;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
    ctx.fillRect(mx - tw * 0.5, my - 10, tw, 20);
    ctx.fillStyle = '#dbeafe';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, mx, my);
    ctx.restore();
  }

  _drawFocusReticle(ctx, ret) {
    const p = this.worldToScreen(ret.x, ret.y);
    const phase = ((ret.until - performance.now()) % 600) / 600;
    const r = 14 + (1 - phase) * 18;
    ctx.save();
    ctx.strokeStyle = '#dc2626';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  _drawPoly(ctx, poly, fill, stroke, lineWidth = 1.5, dash = []) {
    if (!poly || poly.length < 3) return;
    ctx.save();
    ctx.beginPath();
    poly.forEach((pt, idx) => {
      const sp = this.worldToScreen(pt.x, pt.y);
      if (idx === 0) ctx.moveTo(sp.x, sp.y);
      else ctx.lineTo(sp.x, sp.y);
    });
    ctx.closePath();
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth;
      ctx.setLineDash(dash);
      ctx.stroke();
    }
    ctx.restore();
  }
}
