/**
 * Main UI Controller — Connects DOM controls, localStorage, Undo/Redo,
 * Headless Solver/BOM, 2D CAD Plan, Live Cross-Section, 2.5D Isometric, and Workshop Sheet.
 */

import { DEFAULT_CONFIG } from './config.js';
import {
  solveProject,
  suggestOptimalGridOffset,
  suggestOptimalBoardOffsetX,
  snapExistingFloorZone,
  snapDeckZoneToPlanks,
  createFullPlankDeckZone,
} from './solver.js';
import { computeBOM } from './bom.js';
import { cloneProject, getPreset, MY_REAL_LOFT, MY_LOFT_STARTER, sanitizeProject } from './presets.js';
import { PlanRenderer2D, DEFAULT_LAYERS } from './renderer2d.js';
import { SectionViewRenderer } from './sectionView.js';
import { IsometricViewRenderer } from './isometricView.js';
import { buildWorkshopSheetHTML } from './exportPrint.js';

const STORAGE_KEY = 'loftzone_storefloor_project_v2';

class LoftCADApp {
  constructor() {
    this.project = this._loadSaved() || cloneProject(MY_REAL_LOFT);
    this.unit = 'mm'; // 'mm' | 'm'
    this.viewMode = 'split'; // 'split' | 'plan' | 'section' | 'iso'
    this.quickPlanksW = 4;
    this.quickPlanksL = 2;
    this.openAccordions = new Set();
    this.undoStack = [];
    this.redoStack = [];
    this.solution = null;
    this.bom = null;
    this._dragSnapshot = null;

    this._initCanvases();
    this._initTopBar();
    this._initViewportControls();
    this._initTabs();
    this._initLayerStrip();

    this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
    this.renderer2d.fitToLoft();
  }

  _loadSaved() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      return sanitizeProject(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  _saveLocal() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.project));
    } catch {
      // ignore storage quota errors
    }
  }

  _pushUndo(snapshot = null) {
    this.undoStack.push(snapshot || cloneProject(this.project));
    if (this.undoStack.length > 40) this.undoStack.shift();
    this.redoStack = [];
    this._updateUndoButtons();
  }

  _updateUndoButtons() {
    document.getElementById('btnUndo').disabled = this.undoStack.length === 0;
    document.getElementById('btnRedo').disabled = this.redoStack.length === 0;
  }

  undo() {
    if (this.undoStack.length === 0) return;
    this.redoStack.push(cloneProject(this.project));
    this.project = this.undoStack.pop();
    this._updateUndoButtons();
    this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
  }

  redo() {
    if (this.redoStack.length === 0) return;
    this.undoStack.push(cloneProject(this.project));
    this.project = this.redoStack.pop();
    this._updateUndoButtons();
    this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
  }

  _initCanvases() {
    this.renderer2d = new PlanRenderer2D(document.getElementById('canvasPlan'), {
      onHover: (info) => {
        const hud = document.getElementById('cursorHud');
        const fmt = (mm) => (this.unit === 'm' ? `${(mm / 1000).toFixed(2)}m` : `${Math.round(mm)}mm`);
        hud.textContent = `X: ${fmt(info.x)} | Y: ${fmt(info.y)} | Z_roof: ${fmt(info.zRoof)} | Clear: ${fmt(info.clearHeadroom)}${info.collarLimited ? ' (collar)' : ''}`;
      },
      onDragStart: () => {
        this._dragSnapshot = cloneProject(this.project);
      },
      onHandleDrag: (handle, tx, ty) => {
        this._applyHandleDrag(handle, tx, ty);
      },
      onDragEnd: () => {
        if (this._dragSnapshot) {
          this._pushUndo(this._dragSnapshot);
          this._dragSnapshot = null;
        }
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      },
      onDrawDeckZone: (rect) => {
        this._pushUndo();
        if (!this.project.deckZones) this.project.deckZones = [];
        this.project.deckZones.push({
          id: `deck-${Date.now()}`,
          name: `Deck ${this.project.deckZones.length + 1}`,
          type: 'rect',
          x: rect.x,
          y: rect.y,
          w: rect.w,
          h: rect.h,
          enabled: true,
        });
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      },
      onDrawExistingFloor: (rect) => {
        this._pushUndo();
        if (!this.project.existingFloorZones) this.project.existingFloorZones = [];
        this.project.existingFloorZones.push({
          id: `ef-${Date.now()}`,
          name: `Existing Floor ${this.project.existingFloorZones.length + 1}`,
          x: rect.x,
          y: rect.y,
          w: rect.w,
          h: rect.h,
          heightMm: 22,
          enabled: true,
        });
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      },
    });

    this.sectionRenderer = new SectionViewRenderer(document.getElementById('canvasSection'));
    this.isoRenderer = new IsometricViewRenderer(document.getElementById('canvasIso'));
  }

  _applyHandleDrag(handle, tx, ty) {
    const p = this.project;
    if (handle.kind === 'sectionLine') {
      const axis = p.sectionLine.axis || 'y';
      const maxSpan = axis === 'y' ? p.loft.lengthY : p.loft.widthX;
      p.sectionLine.pos = Math.max(0, Math.min(maxSpan, axis === 'y' ? ty : tx));
      this._syncSectionControls();
    } else if (handle.kind === 'existingMove') {
      const ef = (p.existingFloorZones || []).find((item) => item.id === handle.efId);
      if (ef) {
        ef.x = Math.max(0, Math.round(tx - ef.w * 0.5));
        ef.y = Math.max(0, Math.round(ty - ef.h * 0.5));
      }
    } else if (handle.kind === 'existingResizeBL') {
      const ef = (p.existingFloorZones || []).find((item) => item.id === handle.efId);
      if (ef) {
        const right = ef.x + ef.w;
        const top = ef.y + ef.h;
        const nx = Math.max(0, Math.min(right - 150, Math.round(tx)));
        const ny = Math.max(0, Math.min(top - 150, Math.round(ty)));
        ef.x = nx;
        ef.y = ny;
        ef.w = Math.max(150, right - nx);
        ef.h = Math.max(150, top - ny);
      }
    } else if (handle.kind === 'existingResizeTR') {
      const ef = (p.existingFloorZones || []).find((item) => item.id === handle.efId);
      if (ef) {
        ef.w = Math.max(150, Math.round(tx - ef.x));
        ef.h = Math.max(150, Math.round(ty - ef.y));
      }
    } else if (handle.kind === 'deckMove') {
      const z = p.deckZones.find((item) => item.id === handle.zoneId);
      if (z) {
        z.x = Math.round(tx - z.w * 0.5);
        z.y = Math.round(ty - z.h * 0.5);
      }
    } else if (handle.kind === 'deckResizeBL') {
      const z = p.deckZones.find((item) => item.id === handle.zoneId);
      if (z) {
        const right = z.x + z.w;
        const top = z.y + z.h;
        const nx = Math.max(0, Math.min(right - 300, Math.round(tx)));
        const ny = Math.max(0, Math.min(top - 300, Math.round(ty)));
        z.x = nx;
        z.y = ny;
        z.w = Math.max(300, right - nx);
        z.h = Math.max(300, top - ny);
      }
    } else if (handle.kind === 'deckResize') {
      const z = p.deckZones.find((item) => item.id === handle.zoneId);
      if (z) {
        z.w = Math.max(300, Math.round(tx - z.x));
        z.h = Math.max(300, Math.round(ty - z.y));
      }
    } else if (handle.kind === 'deckVertex') {
      const z = p.deckZones.find((item) => item.id === handle.zoneId);
      if (z && Array.isArray(z.points) && z.points[handle.vertexIdx]) {
        z.points[handle.vertexIdx].x = tx;
        z.points[handle.vertexIdx].y = ty;
      }
    } else if (handle.kind === 'diagP1') {
      const d = p.diagonals.find((item) => item.id === handle.diagId);
      if (d) {
        d.x1 = tx;
        d.y1 = ty;
      }
    } else if (handle.kind === 'diagP2') {
      const d = p.diagonals.find((item) => item.id === handle.diagId);
      if (d) {
        d.x2 = tx;
        d.y2 = ty;
      }
    } else if (handle.kind === 'laylightMove') {
      p.skylight.laylight.x = Math.round(tx - p.skylight.laylight.w * 0.5);
      p.skylight.laylight.y = Math.round(ty - p.skylight.laylight.h * 0.5);
    } else if (handle.kind === 'roofPaneMove') {
      p.skylight.roofPane.x = Math.round(tx - p.skylight.roofPane.w * 0.5);
      p.skylight.roofPane.y = Math.round(ty - p.skylight.roofPane.h * 0.5);
    } else if (handle.kind === 'hatchMove') {
      p.hatch.x = Math.round(tx - p.hatch.w * 0.5);
      p.hatch.y = Math.round(ty - p.hatch.h * 0.5);
    } else if (handle.kind === 'exclMove') {
      const ez = (p.exclusionZones || []).find((item) => item.id === handle.exclId);
      if (ez) {
        ez.x = Math.round(tx - ez.w * 0.5);
        ez.y = Math.round(ty - ez.h * 0.5);
      }
    } else if (handle.kind === 'exclResize') {
      const ez = (p.exclusionZones || []).find((item) => item.id === handle.exclId);
      if (ez) {
        ez.w = Math.max(100, Math.round(tx - ez.x));
        ez.h = Math.max(100, Math.round(ty - ez.y));
      }
    }
    this.recomputeAndRender({ rebuildLeft: false, rebuildRight: true });
  }

  _initTopBar() {
    document.getElementById('statusPill')?.addEventListener('click', () => {
      this._setRightTab('diagnostics');
    });

    const presetSel = document.getElementById('presetSelect');
    if (presetSel.querySelector(`option[value="${this.project.id}"]`)) {
      presetSel.value = this.project.id;
    }
    presetSel.addEventListener('change', () => {
      this._pushUndo();
      this.project = getPreset(presetSel.value);
      this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      this.renderer2d.fitToLoft();
    });

    const btnUnit = document.getElementById('btnUnitToggle');
    btnUnit.addEventListener('click', () => {
      this.unit = this.unit === 'mm' ? 'm' : 'mm';
      btnUnit.textContent = `Units: ${this.unit}`;
      this.renderer2d.unit = this.unit;
      this.sectionRenderer.unit = this.unit;
      this._syncSectionControls();
      this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
    });

    document.getElementById('btnUndo').addEventListener('click', () => this.undo());
    document.getElementById('btnRedo').addEventListener('click', () => this.redo());

    document.getElementById('btnOptimiseGrid').addEventListener('click', () => {
      this._pushUndo();
      const prices = this.project.system?.prices || DEFAULT_CONFIG.prices;
      const opt = suggestOptimalGridOffset(this.project, { prices });
      this.project.grid.gridOffsetX = opt.gridOffsetX;
      this.project.grid.gridOffsetY = opt.gridOffsetY;
      this.project.grid.boardOffsetX = opt.boardOffsetX ?? 0;
      this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
    });

    document.getElementById('btnExportJson').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(this.project, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${this.project.id || 'loftzone-project'}.json`;
      a.click();
      URL.revokeObjectURL(url);
    });

    const fileInput = document.getElementById('fileImportJson');
    document.getElementById('btnImportJson').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async (ev) => {
      const file = ev.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        this._pushUndo();
        this.project = sanitizeProject(JSON.parse(text));
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
        this.renderer2d.fitToLoft();
      } catch (err) {
        alert(`Could not import JSON: ${err.message}`);
      } finally {
        fileInput.value = '';
      }
    });

    document.getElementById('btnPrintSheet').addEventListener('click', () => {
      const html = buildWorkshopSheetHTML(this.project, this.solution, this.bom);
      const win = window.open('', '_blank');
      if (win) {
        win.document.open();
        win.document.write(html);
        win.document.close();
      } else {
        const blob = new Blob([html], { type: 'text/html' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${this.project.id || 'loftzone'}-workshop-sheet.html`;
        a.click();
        URL.revokeObjectURL(url);
      }
    });

    document.getElementById('btnResetStarter').addEventListener('click', () => {
      this._pushUndo();
      localStorage.removeItem(STORAGE_KEY);
      this.project = cloneProject(MY_REAL_LOFT);
      presetSel.value = 'my-real-loft';
      this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      this.renderer2d.fitToLoft();
    });
  }

  _syncDrawBanner() {
    const banner = document.getElementById('drawModeBanner');
    const textEl = document.getElementById('drawModeText');
    if (!banner) return;
    const tool = this.renderer2d.tool;
    const isDeck = tool === 'draw-deck';
    const isExisting = tool === 'draw-existing';
    banner.classList.toggle('hidden', !isDeck && !isExisting);
    banner.classList.toggle('deck-mode', isDeck);
    if (!textEl) return;

    const snapEnabled = this.renderer2d.snapEnabled;
    const snapMode = this.renderer2d.snapMode;
    const snapDesc = !snapEnabled
      ? 'Snap OFF (freehand)'
      : snapMode === 'full-plank'
        ? 'Full Planks W × L'
        : snapMode === 'plank'
          ? 'Planks & Half-Beams'
          : snapMode === 'joist'
            ? 'Joists & Beams'
            : '50 mm Grid';

    if (isDeck) {
      textEl.textContent = `Draw Loft Coverage: click & drag a rectangle (${snapDesc} • Shift = freehand • Esc = done)`;
    } else if (isExisting) {
      textEl.textContent = `Draw Existing Floor: click & drag a rectangle (${snapDesc} • Shift = freehand • Esc = done)`;
    }
  }

  setPlanTool(toolName) {
    if (
      (toolName === 'draw-existing' || toolName === 'draw-deck') &&
      (this.viewMode === 'section' || this.viewMode === 'iso')
    ) {
      this.setViewMode('split');
    }
    document.querySelectorAll('[data-tool]').forEach((b) => {
      b.classList.toggle('active', b.dataset.tool === toolName);
    });
    const sideDrawBtn = document.getElementById('btnDrawExisting');
    if (sideDrawBtn) {
      sideDrawBtn.classList.toggle('active', toolName === 'draw-existing');
    }
    const sideDeckBtn = document.getElementById('btnDrawDeck');
    if (sideDeckBtn) {
      sideDeckBtn.classList.toggle('active', toolName === 'draw-deck');
    }
    this.renderer2d.tool = toolName;
    if (toolName !== 'measure') {
      this.renderer2d.measureState = null;
    }
    if (toolName !== 'draw-existing') {
      this.renderer2d.existingDraft = null;
    }
    if (toolName !== 'draw-deck') {
      this.renderer2d.deckDraft = null;
      this.renderer2d.hoverSnapPoint = null;
    }
    if (toolName !== 'draw-existing' && toolName !== 'draw-deck') {
      this.renderer2d.activeSnapGuides = null;
    }
    this._syncDrawBanner();
    this.renderer2d.render();
  }

  _initViewportControls() {
    document.querySelectorAll('[data-viewmode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.setViewMode(btn.dataset.viewmode);
      });
    });

    document.querySelectorAll('[data-tool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.setPlanTool(btn.dataset.tool);
      });
    });

    const btnDrawDone = document.getElementById('btnDrawDone');
    if (btnDrawDone) {
      btnDrawDone.addEventListener('click', () => this.setPlanTool('select'));
    }

    document.getElementById('btnFitView').addEventListener('click', () => this.renderer2d.fitToLoft());
    document.getElementById('chkSnap').addEventListener('change', (ev) => {
      this.renderer2d.snapEnabled = ev.target.checked;
      if (!ev.target.checked) this.renderer2d.activeSnapGuides = null;
      this._syncDrawBanner();
      this.renderer2d.render();
    });

    const selSnapMode = document.getElementById('selSnapMode');
    if (selSnapMode) {
      this.renderer2d.snapMode = selSnapMode.value || 'full-plank';
      selSnapMode.addEventListener('change', (ev) => {
        this.renderer2d.snapMode = ev.target.value;
        this._syncDrawBanner();
        this.renderer2d.render();
      });
    }

    window.addEventListener('keydown', (ev) => {
      const tag = ev.target?.tagName || '';
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if (ev.key === 'Escape') {
        if (this.renderer2d.deckDraft) {
          this.renderer2d.deckDraft = null;
          this.renderer2d.dragState = null;
          this.renderer2d.render();
          return;
        }
        if (this.renderer2d.existingDraft) {
          this.renderer2d.existingDraft = null;
          this.renderer2d.dragState = null;
          this.renderer2d.render();
          return;
        }
        if (
          this.renderer2d.tool === 'draw-deck' ||
          this.renderer2d.tool === 'draw-existing' ||
          this.renderer2d.tool === 'measure'
        ) {
          this.setPlanTool('select');
          return;
        }
      }
      if ((ev.ctrlKey || ev.metaKey) && !inInput) {
        const key = ev.key.toLowerCase();
        if (key === 'z' && !ev.shiftKey) {
          ev.preventDefault();
          this.undo();
        } else if ((key === 'z' && ev.shiftKey) || key === 'y') {
          ev.preventDefault();
          this.redo();
        }
      }
    });

    const secAxis = document.getElementById('secAxisSelect');
    const secRange = document.getElementById('secPosRange');
    secAxis.addEventListener('change', () => {
      this._pushUndo();
      this.project.sectionLine.axis = secAxis.value;
      const maxSpan = secAxis.value === 'y' ? this.project.loft.lengthY : this.project.loft.widthX;
      this.project.sectionLine.pos = Math.round(maxSpan * 0.5);
      this._syncSectionControls();
      this.recomputeAndRender({ rebuildLeft: false, rebuildRight: false });
    });
    secRange.addEventListener('input', () => {
      this.project.sectionLine.pos = Number(secRange.value);
      this._syncSectionControls();
      this.renderer2d.setData(this.project, this.solution);
      this.sectionRenderer.setData(this.project, this.solution);
      this._saveLocal();
    });

    document.getElementById('btnIsoNW').addEventListener('click', () => this.isoRenderer.setViewPreset(-0.68, 0.56));
    document.getElementById('btnIsoNE').addEventListener('click', () => this.isoRenderer.setViewPreset(0.68, 0.56));
    document.getElementById('btnIsoReset').addEventListener('click', () => this.isoRenderer.setViewPreset(-0.68, 0.56));
  }

  setViewMode(mode) {
    this.viewMode = mode;
    document.querySelectorAll('[data-viewmode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.viewmode === mode);
    });
    const stage = document.getElementById('canvasStage');
    const wrapPlan = document.getElementById('wrapPlan');
    const wrapSec = document.getElementById('wrapSection');
    const wrapIso = document.getElementById('wrapIso');

    stage.classList.toggle('mode-split', mode === 'split');
    wrapPlan.classList.toggle('hidden', mode !== 'split' && mode !== 'plan');
    wrapSec.classList.toggle('hidden', mode !== 'split' && mode !== 'section');
    wrapIso.classList.toggle('hidden', mode !== 'iso');

    setTimeout(() => {
      this.renderer2d.render();
      this.sectionRenderer.render();
      this.isoRenderer.render();
    }, 20);
  }

  _syncSectionControls() {
    const sec = this.project.sectionLine || { axis: 'y', pos: 2400 };
    const axis = sec.axis || 'y';
    const maxSpan = axis === 'y' ? this.project.loft.lengthY : this.project.loft.widthX;
    const secAxis = document.getElementById('secAxisSelect');
    const secRange = document.getElementById('secPosRange');
    const secLabel = document.getElementById('secPosLabel');
    secAxis.value = axis;
    secRange.max = String(maxSpan);
    secRange.value = String(sec.pos);
    secLabel.textContent =
      this.unit === 'm' ? `${(sec.pos / 1000).toFixed(2)} m` : `${Math.round(sec.pos)} mm`;
  }

  _setRightTab(tabName) {
    document.querySelectorAll('#rightTabs .tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.rtab === tabName);
    });
    document.querySelectorAll('.sidebar-right .tab-pane').forEach((p) => {
      p.classList.toggle('active', p.dataset.rpane === tabName);
    });
  }

  _initTabs() {
    document.querySelectorAll('#leftTabs .tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#leftTabs .tab-btn').forEach((b) => b.classList.remove('active'));
        document.querySelectorAll('.sidebar-left .tab-pane').forEach((p) => p.classList.remove('active'));
        btn.classList.add('active');
        document.querySelector(`.sidebar-left .tab-pane[data-pane="${btn.dataset.tab}"]`).classList.add('active');
      });
    });

    document.querySelectorAll('#rightTabs .tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this._setRightTab(btn.dataset.rtab);
      });
    });
  }

  _initLayerStrip() {
    const defs = [
      ['joists', 'Joists', '#b4834b'],
      ['existingFloor', 'Existing Floor', '#64748b'],
      ['exclusions', 'Obstacles', '#9a3412'],
      ['diagonals', 'Diagonals', '#dc2626'],
      ['skylight', 'Skylight', '#f59e0b'],
      ['supports', 'Supports', '#2563eb'],
      ['beams', 'Cross-Beams', '#1d4ed8'],
      ['boards', 'Boards', '#c89b62'],
      ['kerbs', 'Kerbs', '#059669'],
      ['headroom', 'Headroom', '#64748b'],
      ['hatch', 'Hatch', '#334155'],
      ['services', 'Services', '#0284c7'],
      ['eaves', 'Eaves', '#60a5fa'],
      ['dimensions', 'Dims', '#475569'],
    ];
    const strip = document.getElementById('layersStrip');
    const toggleBtn = document.getElementById('btnLayersToggle');
    const popover = document.getElementById('layersPopover');
    const wrap = document.getElementById('layersMenuWrap');

    const syncLayerUI = () => {
      const activeCount = defs.filter(([k]) => this.renderer2d.layers[k]).length;
      if (toggleBtn) {
        toggleBtn.textContent = `Layers (${activeCount}/${defs.length}) ▾`;
      }
      strip.querySelectorAll('input[data-layer]').forEach((inp) => {
        inp.checked = Boolean(this.renderer2d.layers[inp.dataset.layer]);
      });
    };

    strip.innerHTML = defs
      .map(
        ([k, label, col]) => `
      <label class="layer-chip">
        <input type="checkbox" data-layer="${k}" ${DEFAULT_LAYERS[k] ? 'checked' : ''} />
        <span class="layer-dot" style="background:${col}"></span>
        ${label}
      </label>`
      )
      .join('');

    strip.querySelectorAll('input[data-layer]').forEach((inp) => {
      inp.addEventListener('change', () => {
        this.renderer2d.layers[inp.dataset.layer] = inp.checked;
        syncLayerUI();
        this.renderer2d.render();
      });
    });

    const applyPreset = (enabledKeys) => {
      for (const [k] of defs) {
        this.renderer2d.layers[k] = enabledKeys.includes(k);
      }
      syncLayerUI();
      this.renderer2d.render();
    };

    document.getElementById('btnLayersAll')?.addEventListener('click', () => {
      applyPreset(defs.map(([k]) => k));
    });
    document.getElementById('btnLayersClean')?.addEventListener('click', () => {
      applyPreset(['existingFloor', 'exclusions', 'diagonals', 'skylight', 'boards', 'kerbs', 'hatch', 'dimensions']);
    });
    document.getElementById('btnLayersSubframe')?.addEventListener('click', () => {
      applyPreset(['joists', 'existingFloor', 'exclusions', 'diagonals', 'supports', 'beams', 'hatch', 'dimensions']);
    });

    if (toggleBtn && popover && wrap) {
      toggleBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const isOpen = !popover.classList.toggle('hidden');
        toggleBtn.setAttribute('aria-expanded', String(isOpen));
        toggleBtn.classList.toggle('active', isOpen);
      });
      document.addEventListener('click', (ev) => {
        if (!wrap.contains(ev.target) && !popover.classList.contains('hidden')) {
          popover.classList.add('hidden');
          toggleBtn.setAttribute('aria-expanded', 'false');
          toggleBtn.classList.remove('active');
        }
      });
    }

    syncLayerUI();
  }

  recomputeAndRender({ rebuildLeft = false, rebuildRight = true } = {}) {
    const prices = this.project.system?.prices || DEFAULT_CONFIG.prices;
    this.solution = solveProject(this.project, { prices });
    this.bom = computeBOM(this.project, this.solution);

    this._syncSectionControls();
    this._updateStatusPill();
    this.renderer2d.setData(this.project, this.solution);
    this.sectionRenderer.setData(this.project, this.solution);
    this.isoRenderer.setData(this.project, this.solution);

    if (rebuildLeft) this._renderLeftPanels();
    if (rebuildRight) this._renderRightPanels();
    this._saveLocal();
  }

  _groupWarnings(warnings) {
    const byCode = new Map();
    const order = [];
    for (const w of warnings || []) {
      const code = w.code || 'WARNING';
      if (!byCode.has(code)) {
        byCode.set(code, []);
        order.push(code);
      }
      byCode.get(code).push(w);
    }
    return order.map((code) => ({ code, items: byCode.get(code) }));
  }

  _updateStatusPill() {
    const pill = document.getElementById('statusPill');
    const errs = this.solution.errors.length;
    const warnGroups = this._groupWarnings(this.solution.warnings);
    const warns = warnGroups.length;
    document.getElementById('diagBadge').textContent = `(${errs + warns})`;

    pill.classList.remove('ok', 'warn', 'err');
    if (errs > 0) {
      pill.classList.add('err');
      pill.textContent = `${errs} Error${errs > 1 ? 's' : ''}${warns ? ` / ${warns} Warn` : ''}`;
    } else if (warns > 0) {
      pill.classList.add('warn');
      pill.textContent = `Valid (${warns} Advisory)`;
    } else {
      pill.classList.add('ok');
      pill.textContent = 'All Checks Passed';
    }
  }

  _uVal(mm) {
    return this.unit === 'm' ? Number((mm / 1000).toFixed(3)) : Math.round(mm);
  }

  _uStep() {
    return this.unit === 'm' ? '0.01' : '10';
  }

  _fromU(val) {
    const num = Number(val);
    if (!Number.isFinite(num)) return 0;
    return this.unit === 'm' ? Math.round(num * 1000) : Math.round(num);
  }

  _uLabel(name) {
    return `${name} (${this.unit})`;
  }

  _renderLeftPanels() {
    this._renderLoftPane();
    this._renderSystemPane();
    this._renderObstaclesPane();
  }

  _renderLoftPane() {
    const p = this.project;
    const l = p.loft;
    const j = p.joists;
    const pane = document.getElementById('paneLoft');
    const step = this._uStep();

    const customJoistsHTML =
      j.mode === 'custom'
        ? `
      <div style="display:flex;flex-direction:column;gap:5px;margin-top:4px;">
        ${(j.custom || [])
          .map(
            (cj, idx) => `
          <div class="item-card">
            <div class="item-card-head">
              <span>${cj.id || `J-${idx + 1}`}</span>
              <button class="btn btn-sm btn-danger" data-del-joist="${idx}">×</button>
            </div>
            <div class="field-grid-3">
              <div class="field"><label>${this._uLabel('X')}</label><input type="number" step="${step}" value="${this._uVal(cj.x)}" data-cj="${idx}:x" /></div>
              <div class="field"><label>W (mm)</label><input type="number" value="${cj.width}" data-cj="${idx}:width" /></div>
              <div class="field"><label>dz (mm)</label><input type="number" value="${cj.dz || 0}" data-cj="${idx}:dz" /></div>
            </div>
          </div>`
          )
          .join('')}
        <button class="btn btn-sm" id="btnAddCustomJoist">+ Add Joist</button>
      </div>`
        : '';

    pane.innerHTML = `
      <div class="section-group">
        <div class="section-header"><span>Loft Envelope &amp; Roof</span></div>
        <div class="section-body">
          <div class="field-grid">
            <div class="field"><label>${this._uLabel('Width X')}</label><input id="inpLoftW" type="number" step="${step}" value="${this._uVal(l.widthX)}" /></div>
            <div class="field"><label>${this._uLabel('Length Y')}</label><input id="inpLoftL" type="number" step="${step}" value="${this._uVal(l.lengthY)}" /></div>
          </div>
          <div class="field-grid">
            <div class="field">
              <label>Roof Profile</label>
              <select id="selRoofProfile">
                <option value="gable" ${l.roofProfile === 'gable' ? 'selected' : ''}>Gable</option>
                <option value="gable-hip" ${l.roofProfile === 'gable-hip' ? 'selected' : ''}>Gable + Hip</option>
                <option value="mono-pitch" ${l.roofProfile === 'mono-pitch' ? 'selected' : ''}>Mono-Pitch</option>
                <option value="hipped" ${l.roofProfile === 'hipped' ? 'selected' : ''}>Hipped</option>
              </select>
            </div>
            <div class="field">
              <label>Ridge Axis</label>
              <select id="selRidgeAxis">
                <option value="y" ${l.ridgeAxis === 'y' ? 'selected' : ''}>Y-Axis (slopes X)</option>
                <option value="x" ${l.ridgeAxis === 'x' ? 'selected' : ''}>X-Axis (slopes Y)</option>
              </select>
            </div>
          </div>
          ${
            l.roofProfile === 'gable-hip' || l.roofProfile === 'hipped'
              ? `<div class="field-grid">
                  ${
                    l.roofProfile === 'gable-hip'
                      ? `<div class="field">
                          <label>Hip End</label>
                          <select id="selHipEnd">
                            <option value="max" ${(l.hipEnd || 'max') === 'max' ? 'selected' : ''}>Far End (+${l.ridgeAxis === 'y' ? 'Y' : 'X'})</option>
                            <option value="min" ${l.hipEnd === 'min' ? 'selected' : ''}>Near End (-${l.ridgeAxis === 'y' ? 'Y' : 'X'})</option>
                          </select>
                        </div>`
                      : ''
                  }
                  <div class="field"><label>Hip Pitch (°)</label><input id="inpHipPitch" type="number" min="5" max="75" value="${l.hipPitchDeg ?? l.pitchDeg}" /></div>
                </div>`
              : ''
          }
          <div class="field-grid-3">
            <div class="field"><label>Pitch (°)</label><input id="inpPitch" type="number" min="5" max="75" value="${l.pitchDeg}" /></div>
            <div class="field"><label>${this._uLabel('Eaves H')}</label><input id="inpEavesH" type="number" step="${step}" value="${this._uVal(l.eavesHeight)}" /></div>
            <div class="field"><label>${this._uLabel('Ridge Pos')}</label><input id="inpRidgePos" type="number" step="${step}" value="${this._uVal(l.ridgePos)}" /></div>
          </div>
          <div class="field-grid">
            <div class="field"><label>${this._uLabel('Eaves Vent')}</label><input id="inpEavesVent" type="number" step="${step}" value="${this._uVal(l.eavesVentMargin)}" /></div>
            <div class="field"><label>Insul. Depth (mm)</label><input id="inpInsul" type="number" step="10" value="${l.insulationDepthAboveJoist}" /></div>
          </div>
          <div class="check-row" style="margin-top:2px;">
            <label class="check-label"><input type="checkbox" id="chkCollarEnabled" ${l.collarTieEnabled ? 'checked' : ''} /> Horizontal Collar Ties</label>
            ${
              l.collarTieEnabled
                ? `<span class="mono" style="font-size:10.5px;font-weight:600;color:${
                    Math.round((l.collarTieHeight || 2000) - (this.solution?.deckTop || 297)) >= (p.system?.humanHeightMm ?? 1820)
                      ? '#059669'
                      : '#b45309'
                  };">Clear: ${Math.round((l.collarTieHeight || 2000) - (this.solution?.deckTop || 297))} mm</span>`
                : ''
            }
          </div>
          ${
            l.collarTieEnabled
              ? `<div class="field">
                  <label>Collar Underside Z (mm)</label>
                  <input id="inpCollarH" type="number" min="1200" max="3200" step="10" value="${l.collarTieHeight ?? 2000}" />
                </div>`
              : ''
          }
        </div>
      </div>

      <div class="section-group">
        <div class="section-header"><span>Ceiling Joists (Min 32×50 mm)</span></div>
        <div class="section-body">
          <div class="field">
            <label>Joist Layout Mode</label>
            <select id="selJoistMode">
              <option value="regular" ${j.mode === 'regular' ? 'selected' : ''}>Regular Nominal Centres</option>
              <option value="custom" ${j.mode === 'custom' ? 'selected' : ''}>Custom / Irregular Joists</option>
            </select>
          </div>
          ${
            j.mode === 'regular'
              ? `<div class="field-grid">
                  <div class="field">
                    <label>Centres (mm)</label>
                    <input id="inpJoistSpacing" type="number" list="joistPresets" step="10" value="${j.spacing}" />
                    <datalist id="joistPresets"><option value="400"><option value="450"><option value="600"></datalist>
                  </div>
                  <div class="field"><label>Start Offset (mm)</label><input id="inpJoistStart" type="number" step="10" value="${j.startOffset || 0}" /></div>
                </div>
                <div class="field-grid">
                  <div class="field"><label>Joist Width (mm)</label><input id="inpJoistW" type="number" value="${j.width}" /></div>
                  <div class="field"><label>Joist Depth (mm)</label><input id="inpJoistD" type="number" value="${j.depth}" /></div>
                </div>`
              : customJoistsHTML
          }
        </div>
      </div>
    `;

    const bindVal = (id, fn) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('change', () => {
        this._pushUndo();
        fn(el.value);
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    };

    bindVal('inpLoftW', (v) => {
      l.widthX = Math.max(1200, this._fromU(v));
      if (l.ridgeAxis === 'y') l.ridgePos = Math.round(l.widthX * 0.5);
    });
    bindVal('inpLoftL', (v) => {
      l.lengthY = Math.max(1200, this._fromU(v));
      if (l.ridgeAxis === 'x') l.ridgePos = Math.round(l.lengthY * 0.5);
    });
    bindVal('selRoofProfile', (v) => (l.roofProfile = v));
    bindVal('selRidgeAxis', (v) => {
      l.ridgeAxis = v;
      l.ridgePos = Math.round((v === 'y' ? l.widthX : l.lengthY) * 0.5);
    });
    bindVal('selHipEnd', (v) => (l.hipEnd = v));
    bindVal('inpHipPitch', (v) => (l.hipPitchDeg = Number(v)));
    bindVal('inpPitch', (v) => (l.pitchDeg = Number(v)));
    bindVal('inpEavesH', (v) => (l.eavesHeight = this._fromU(v)));
    bindVal('inpRidgePos', (v) => (l.ridgePos = this._fromU(v)));
    bindVal('inpEavesVent', (v) => (l.eavesVentMargin = Math.max(0, this._fromU(v))));
    bindVal('inpInsul', (v) => (l.insulationDepthAboveJoist = Math.max(0, Number(v))));
    const chkCollar = document.getElementById('chkCollarEnabled');
    if (chkCollar) {
      chkCollar.addEventListener('change', () => {
        this._pushUndo();
        l.collarTieEnabled = chkCollar.checked;
        if (chkCollar.checked && !l.collarTieHeight) l.collarTieHeight = 2000;
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    }
    bindVal('inpCollarH', (v) => (l.collarTieHeight = Math.max(800, Number(v))));

    bindVal('selJoistMode', (v) => {
      j.mode = v;
      if (v === 'custom' && (!j.custom || j.custom.length === 0)) {
        j.custom = this.solution.joists.map((jo) => ({
          id: jo.id,
          x: jo.x,
          width: jo.width,
          depth: jo.depth,
          dz: jo.dz || 0,
        }));
      }
    });
    bindVal('inpJoistSpacing', (v) => (j.spacing = Math.max(150, Number(v))));
    bindVal('inpJoistStart', (v) => (j.startOffset = Number(v)));
    bindVal('inpJoistW', (v) => (j.width = Math.max(10, Number(v))));
    bindVal('inpJoistD', (v) => (j.depth = Math.max(20, Number(v))));

    pane.querySelectorAll('[data-cj]').forEach((el) => {
      el.addEventListener('change', () => {
        const [idxStr, field] = el.dataset.cj.split(':');
        const idx = Number(idxStr);
        this._pushUndo();
        j.custom[idx][field] = field === 'x' ? this._fromU(el.value) : Number(el.value);
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    pane.querySelectorAll('[data-del-joist]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this._pushUndo();
        j.custom.splice(Number(btn.dataset.delJoist), 1);
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    const btnAddCJ = document.getElementById('btnAddCustomJoist');
    if (btnAddCJ) {
      btnAddCJ.addEventListener('click', () => {
        this._pushUndo();
        const lastX = j.custom.length > 0 ? j.custom[j.custom.length - 1].x : 0;
        j.custom.push({ id: `J-${j.custom.length + 1}`, x: lastX + 600, width: 47, depth: 100, dz: 0 });
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    }
  }

  _renderSystemPane() {
    const p = this.project;
    const sys = p.system;
    const grid = p.grid;
    const prices = sys.prices || DEFAULT_CONFIG.prices;
    const step = this._uStep();
    const pane = document.getElementById('paneSystem');

    const rowOptions = (this.solution?.beamRows || [])
      .map((r) => `<option value="${r.rowId}">${r.rowId} (Y=${Math.round(r.y)})</option>`)
      .join('');

    const boardSpec =
      this.solution?.boardSpec ||
      DEFAULT_CONFIG.boards[sys.boardType] ||
      DEFAULT_CONFIG.boards.superior_p4;
    const laidW = boardSpec.laidWidth;
    const boardLen = boardSpec.length;
    const gridMeta =
      grid.gridOffsetX || grid.gridOffsetY || grid.boardOffsetX
        ? `X:${grid.gridOffsetX || 0}, Y:${grid.gridOffsetY || 0}, B:${grid.boardOffsetX || 0}`
        : 'Default (0)';
    const heavyCount = (p.heavyTrafficZones || []).length;
    const accOpen = (key) => (this.openAccordions.has(key) ? 'open' : '');

    pane.innerHTML = `
      <div class="section-group">
        <div class="section-header">
          <span>Deck Coverage</span>
          <div style="display:flex;gap:3px;">
            <button class="btn btn-sm btn-deck ${this.renderer2d.tool === 'draw-deck' ? 'active' : ''}" id="btnDrawDeck" title="Click and drag on 2D Plan to draw loft coverage snapped to Full Planks (W × L)">Draw</button>
            <button class="btn btn-sm" id="btnAddDeckL" title="Add L-shape polygon zone">+L</button>
            <button class="btn btn-sm" id="btnAddCutout" title="Add rectangular deck cutout">+Cut</button>
          </div>
        </div>
        <div class="section-body">
          <div class="full-plank-placer">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:4px;">
              <strong style="font-size:11px;color:#1e3a8a;white-space:nowrap;">Full Planks:</strong>
              <div style="display:flex;align-items:center;gap:4px;">
                <input id="inpPlacePlanksW" type="number" min="1" max="30" step="1" value="${this.quickPlanksW}" class="input-compact" style="width:48px;height:24px;padding:0 4px;" title="Full planks width (along X)" />
                <span class="hint-text">×</span>
                <input id="inpPlacePlanksL" type="number" min="1" max="20" step="1" value="${this.quickPlanksL}" class="input-compact" style="width:48px;height:24px;padding:0 4px;" title="Full planks length (along Y)" />
                <button class="btn btn-sm btn-primary" id="btnPlaceFullPlanks" style="height:24px;padding:0 7px;">+ Place</button>
              </div>
            </div>
            <div id="placePlanksPreview" class="hint-text mono"></div>
          </div>
          ${(p.deckZones || [])
            .map((z, idx) => {
              const resolvedZ =
                (this.solution?.resolvedDeckZones || []).find((rz) => rz.id === z.id) || z;
              const ratioW = (z.w || 0) / laidW;
              const ratioL = (resolvedZ.h || 0) / boardLen;
              const isExactW = Math.abs(ratioW - Math.round(ratioW)) * laidW < 2;
              const isExactL = Math.abs(ratioL - Math.round(ratioL)) * boardLen < 2;
              const dispW = isExactW ? Math.round(ratioW) : Number(ratioW.toFixed(1));
              const dispL = isExactL ? Math.round(ratioL) : Number(ratioL.toFixed(1));
              return `
            <div class="item-card">
              <div class="item-card-head">
                <label class="check-label"><input type="checkbox" data-dz-en="${idx}" ${z.enabled !== false ? 'checked' : ''} /> ${z.isCutout ? 'Cutout: ' : ''}${z.name || z.id}</label>
                <div style="display:flex;gap:3px;">
                  ${!Array.isArray(z.points) && !z.isCutout ? `<button class="btn btn-sm" data-dz-snap="${idx}" title="Snap origin &amp; size to exact full planks width × full planks length">Snap Full</button>` : ''}
                  <button class="btn btn-sm btn-danger" data-dz-del="${idx}">×</button>
                </div>
              </div>
              ${
                Array.isArray(z.points)
                  ? `<div class="hint-text">Polygon (${z.points.length} vertices — drag vertices directly on 2D Plan)</div>`
                  : `<div class="field-grid">
                      <div class="field"><label>${this._uLabel('X')}</label><input type="number" step="${step}" value="${this._uVal(z.x)}" data-dz="${idx}:x" /></div>
                      <div class="field"><label>${this._uLabel('Y')}</label><input type="number" step="${step}" value="${this._uVal(z.y)}" data-dz="${idx}:y" /></div>
                      <div class="field"><label>${this._uLabel('W (X)')}</label><input type="number" step="${step}" value="${this._uVal(z.w)}" data-dz="${idx}:w" /></div>
                      <div class="field"><label>${this._uLabel('L (Y)')}</label><input type="number" step="${step}" value="${this._uVal(z.h)}" data-dz="${idx}:h" /></div>
                    </div>${
                      !z.isCutout
                        ? `<div class="field-grid plank-row">
                            <div class="field"><label>Planks W (${laidW}mm)${isExactW ? ' ✓' : ''}</label><input type="number" min="1" step="1" value="${dispW}" data-dz-planks="${idx}:w" /></div>
                            <div class="field"><label>Planks L (${boardLen}mm)${isExactL ? ' ✓' : ''}</label><input type="number" min="1" step="1" value="${dispL}" data-dz-planks="${idx}:h" /></div>
                          </div>`
                        : ''
                    }`
              }
            </div>`;
            })
            .join('')}
        </div>
      </div>

      <div class="section-group">
        <div class="section-header"><span>Hardware &amp; Boards</span></div>
        <div class="section-body">
          <div class="field-grid">
            <div class="field">
              <label>Support System</label>
              <select id="selSupportPreset">
                <option value="standard" ${sys.supportPreset === 'standard' ? 'selected' : ''}>Standard (279)</option>
                <option value="compact" ${sys.supportPreset === 'compact' ? 'selected' : ''}>Compact (159)</option>
                <option value="custom" ${sys.supportPreset === 'custom' ? 'selected' : ''}>Custom</option>
              </select>
            </div>
            <div class="field">
              <label>Elevation (mm)</label>
              <input id="inpSupportH" type="number" min="80" max="500" value="${sys.supportHeight}" />
            </div>
          </div>

          <div class="field">
            <label>Loft Board Type</label>
            <select id="selBoardType">
              <option value="superior_p4" ${sys.boardType === 'superior_p4' ? 'selected' : ''}>Superior P4 (1220×310, 3pk)</option>
              <option value="supreme_p5" ${sys.boardType === 'supreme_p5' ? 'selected' : ''}>Supreme P5 (1200×320, MR)</option>
            </select>
          </div>

          <div class="field-grid">
            <div class="field">
              <label>Outer Edge Boards</label>
              <select id="selBoardEdge">
                <option value="whole-boards" ${sys.boardEdgeMode !== 'rip-to-edge' ? 'selected' : ''}>Whole Boards</option>
                <option value="rip-to-edge" ${sys.boardEdgeMode === 'rip-to-edge' ? 'selected' : ''}>Rip to Edge</option>
              </select>
            </div>
            <div class="field">
              <label>Screws / Board (3–6)</label>
              <input id="inpScrewsPerBoard" type="number" min="3" max="6" value="${sys.screwsPerBoard ?? 4}" />
            </div>
          </div>

          <div class="check-row">
            <label class="check-label"><input type="checkbox" id="chkAlignModule" ${sys.alignLengthToBoardModule !== false ? 'checked' : ''} /> Snap modular lengths (600/610 mm)</label>
          </div>

          <div class="check-row">
            <label class="check-label" title="Skip narrow or short sliver boards &amp; merge unaffected full boards around obstacles"><input type="checkbox" id="chkAvoidThinPlanks" ${sys.avoidThinPlanks !== false ? 'checked' : ''} /> Avoid Thin</label>
            <div style="display:flex;gap:3px;align-items:center;">
              <input id="inpMinPlankW" type="number" min="40" max="250" step="10" value="${sys.minPlankWidthMm ?? 100}" style="width:56px;height:24px;padding:0 4px;" class="input-compact" title="Min plank width (mm)" />
              <span class="hint-text">×</span>
              <input id="inpMinPlankL" type="number" min="40" max="400" step="10" value="${sys.minPlankLengthMm ?? 120}" style="width:56px;height:24px;padding:0 4px;" class="input-compact" title="Min plank length (mm)" />
            </div>
          </div>

          <div class="check-row">
            <label class="check-label"><input type="checkbox" id="chkSafetyKerb" ${sys.safetyKerbEnabled !== false ? 'checked' : ''} /> Safety Kerb at Laylight</label>
            <input id="inpKerbH" type="number" min="100" max="150" value="${sys.safetyKerbHeight ?? 120}" style="width:62px;height:24px;" class="input-compact" />
          </div>

          <div class="field-grid-3">
            <div class="field"><label>Notch (mm)</label><input id="inpNotchClr" type="number" min="0" max="50" value="${sys.diagonalNotchClearanceMm ?? 10}" /></div>
            <div class="field"><label>Headroom</label><input id="inpLowHead" type="number" min="600" max="2200" value="${sys.lowHeadroomMm ?? 1200}" /></div>
            <div class="field"><label>Person (mm)</label><input id="inpHumanH" type="number" min="1200" max="2200" value="${sys.humanHeightMm ?? 1820}" /></div>
          </div>
        </div>
      </div>

      <div class="section-group">
        <div class="section-header">
          <span>Existing Floor</span>
          <div style="display:flex;gap:3px;">
            <button class="btn btn-sm btn-existing ${this.renderer2d.tool === 'draw-existing' ? 'active' : ''}" id="btnDrawExisting" title="Click and drag rectangles directly on 2D Plan">Draw</button>
            <button class="btn btn-sm" id="btnAddExisting">+ Add</button>
          </div>
        </div>
        <div class="section-body">
          ${
            (p.existingFloorZones || []).length === 0
              ? '<div class="hint-text">Draw or add zones that already have floorboards (excluded from BOM).</div>'
              : '<div class="hint-text">Subtracted from StoreFloor boards, beams &amp; supports.</div>'
          }
          ${(p.existingFloorZones || [])
            .map(
              (ef, idx) => `
            <div class="item-card">
              <div class="item-card-head">
                <label class="check-label"><input type="checkbox" data-ef-en="${idx}" ${ef.enabled !== false ? 'checked' : ''} /> <input type="text" value="${String(ef.name || 'Existing Floor').replace(/"/g, '&quot;')}" data-ef-str="${idx}:name" class="input-compact" style="width:136px;height:24px;font-weight:600;" /></label>
                <div style="display:flex;gap:3px;">
                  <button class="btn btn-sm" data-ef-snap="${idx}" title="Snap edges to current Snap mode">Snap</button>
                  <button class="btn btn-sm btn-danger" data-ef-del="${idx}">×</button>
                </div>
              </div>
              <div class="field-grid-3">
                <div class="field"><label>${this._uLabel('X')}</label><input type="number" step="${step}" value="${this._uVal(ef.x)}" data-ef="${idx}:x" /></div>
                <div class="field"><label>${this._uLabel('Y')}</label><input type="number" step="${step}" value="${this._uVal(ef.y)}" data-ef="${idx}:y" /></div>
                <div class="field"><label>${this._uLabel('W (X)')}</label><input type="number" step="${step}" value="${this._uVal(ef.w)}" data-ef="${idx}:w" /></div>
                <div class="field"><label>${this._uLabel('L (Y)')}</label><input type="number" step="${step}" value="${this._uVal(ef.h)}" data-ef="${idx}:h" /></div>
                <div class="field"><label>Z Ht (mm)</label><input type="number" step="10" min="10" max="450" value="${ef.heightMm ?? 22}" data-ef-num="${idx}:heightMm" title="22 mm = direct on joists, 297 mm = raised flush" /></div>
              </div>
            </div>`
            )
            .join('')}
        </div>
      </div>

      <details class="section-group" data-acc="grid" ${accOpen('grid')}>
        <summary class="section-header">
          <span>Grid &amp; Row Offsets</span>
          <span class="summary-meta mono">${gridMeta}</span>
        </summary>
        <div class="section-body">
          <div style="display:flex;justify-content:flex-end;">
            <button class="btn btn-sm" id="btnOptBoardX" title="Shift board seams along X to minimise cuts &amp; thin strips">Auto-Snap Planks (Opt X)</button>
          </div>
          <div class="field-grid-3">
            <div class="field"><label>Grid Off X</label><input id="inpGridOX" type="number" step="50" value="${grid.gridOffsetX || 0}" /></div>
            <div class="field"><label>Grid Off Y</label><input id="inpGridOY" type="number" step="10" value="${grid.gridOffsetY || 0}" /></div>
            <div class="field"><label>Board Off X</label><input id="inpBoardOX" type="number" step="10" value="${grid.boardOffsetX || 0}" /></div>
          </div>
          <div class="field-grid">
            <div class="field">
              <label>Shift Row Y</label>
              <select id="selOverrideRow">${rowOptions}</select>
            </div>
            <div class="field">
              <label>Delta Y (mm)</label>
              <div style="display:flex;gap:4px;">
                <input id="inpOverrideVal" type="number" step="10" value="0" />
                <button class="btn btn-sm" id="btnApplyRowShift">Set</button>
              </div>
            </div>
          </div>
        </div>
      </details>

      <details class="section-group" data-acc="heavy" ${accOpen('heavy')}>
        <summary class="section-header">
          <span>Heavy-Traffic Zones</span>
          <span class="summary-meta">${heavyCount} zone${heavyCount === 1 ? '' : 's'}</span>
        </summary>
        <div class="section-body">
          <div style="display:flex;align-items:center;justify-content:space-between;">
            <span class="hint-text">Adds 1 intermediate Uni-Support per Cross-Beam.</span>
            <button class="btn btn-sm" id="btnAddHeavy">+ Zone</button>
          </div>
          ${(p.heavyTrafficZones || [])
            .map(
              (hz, idx) => `
            <div class="item-card">
              <div class="item-card-head">
                <label class="check-label"><input type="checkbox" data-hz-en="${idx}" ${hz.enabled !== false ? 'checked' : ''} /> ${hz.name || 'Heavy Zone'}</label>
                <button class="btn btn-sm btn-danger" data-hz-del="${idx}">×</button>
              </div>
              <div class="field-grid">
                <div class="field"><label>${this._uLabel('X')}</label><input type="number" step="${step}" value="${this._uVal(hz.x)}" data-hz="${idx}:x" /></div>
                <div class="field"><label>${this._uLabel('Y')}</label><input type="number" step="${step}" value="${this._uVal(hz.y)}" data-hz="${idx}:y" /></div>
                <div class="field"><label>${this._uLabel('W')}</label><input type="number" step="${step}" value="${this._uVal(hz.w)}" data-hz="${idx}:w" /></div>
                <div class="field"><label>${this._uLabel('H')}</label><input type="number" step="${step}" value="${this._uVal(hz.h)}" data-hz="${idx}:h" /></div>
              </div>
            </div>`
            )
            .join('')}
        </div>
      </details>

      <details class="section-group" data-acc="prices" ${accOpen('prices')}>
        <summary class="section-header">
          <span>Component Prices (£)</span>
          <span class="summary-meta">Editable</span>
        </summary>
        <div class="section-body">
          <div class="field-grid">
            <div class="field"><label>Cross-Beam (£)</label><input type="number" step="0.01" value="${prices.crossBeam}" data-price="crossBeam" /></div>
            <div class="field"><label>Tri-Support (£)</label><input type="number" step="0.01" value="${prices.triSupport}" data-price="triSupport" /></div>
            <div class="field"><label>Uni-Support (£)</label><input type="number" step="0.01" value="${prices.uniSupport}" data-price="uniSupport" /></div>
            <div class="field"><label>Compact-Sup (£)</label><input type="number" step="0.01" value="${prices.compactSupport}" data-price="compactSupport" /></div>
            <div class="field"><label>Supreme P5 (£)</label><input type="number" step="0.01" value="${prices.supremeP5Board}" data-price="supremeP5Board" /></div>
            <div class="field"><label>P4 Pack of 3 (£)</label><input type="number" step="0.01" value="${prices.superiorP4Pack3}" data-price="superiorP4Pack3" /></div>
            <div class="field"><label>200 Screws (£)</label><input type="number" step="0.01" value="${prices.screwBox200}" data-price="screwBox200" /></div>
            <div class="field"><label>Kerb (£/m)</label><input type="number" step="0.01" value="${prices.kerbTimberPerM}" data-price="kerbTimberPerM" /></div>
          </div>
        </div>
      </details>
    `;

    pane.querySelectorAll('details[data-acc]').forEach((det) => {
      det.addEventListener('toggle', () => {
        if (det.open) this.openAccordions.add(det.dataset.acc);
        else this.openAccordions.delete(det.dataset.acc);
      });
    });

    const bind = (id, ev, fn) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener(ev, () => {
        this._pushUndo();
        fn(el);
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    };

    bind('selSupportPreset', 'change', (el) => {
      sys.supportPreset = el.value;
      if (el.value !== 'custom') {
        sys.supportHeight = DEFAULT_CONFIG.supportPresets[el.value].supportHeight;
      }
    });
    bind('inpSupportH', 'change', (el) => {
      sys.supportHeight = Number(el.value);
      sys.supportPreset =
        sys.supportHeight === 279 ? 'standard' : sys.supportHeight === 159 ? 'compact' : 'custom';
    });
    bind('selBoardType', 'change', (el) => (sys.boardType = el.value));
    bind('selBoardEdge', 'change', (el) => (sys.boardEdgeMode = el.value));
    bind('inpScrewsPerBoard', 'change', (el) => (sys.screwsPerBoard = Number(el.value)));
    bind('chkAlignModule', 'change', (el) => (sys.alignLengthToBoardModule = el.checked));
    bind('chkAvoidThinPlanks', 'change', (el) => (sys.avoidThinPlanks = el.checked));
    bind('inpMinPlankW', 'change', (el) => (sys.minPlankWidthMm = Math.max(40, Number(el.value) || 100)));
    bind('inpMinPlankL', 'change', (el) => (sys.minPlankLengthMm = Math.max(40, Number(el.value) || 120)));
    bind('chkSafetyKerb', 'change', (el) => (sys.safetyKerbEnabled = el.checked));
    bind('inpKerbH', 'change', (el) => (sys.safetyKerbHeight = Number(el.value)));
    bind('inpNotchClr', 'change', (el) => (sys.diagonalNotchClearanceMm = Number(el.value)));
    bind('inpLowHead', 'change', (el) => (sys.lowHeadroomMm = Number(el.value)));
    bind('inpHumanH', 'change', (el) => (sys.humanHeightMm = Number(el.value)));

    bind('inpGridOX', 'change', (el) => (grid.gridOffsetX = Number(el.value)));
    bind('inpGridOY', 'change', (el) => (grid.gridOffsetY = Number(el.value)));
    bind('inpBoardOX', 'change', (el) => (grid.boardOffsetX = Number(el.value)));

    document.getElementById('btnOptBoardX').addEventListener('click', () => {
      this._pushUndo();
      const prices = this.project.system?.prices || DEFAULT_CONFIG.prices;
      const optX = suggestOptimalBoardOffsetX(this.project, { prices });
      this.project.grid.boardOffsetX = optX.boardOffsetX;
      this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
    });

    const selRow = document.getElementById('selOverrideRow');
    const inpOv = document.getElementById('inpOverrideVal');
    if (selRow && inpOv) {
      inpOv.value = String(grid.rowOverridesY?.[selRow.value] || 0);
      selRow.addEventListener('change', () => {
        inpOv.value = String(grid.rowOverridesY?.[selRow.value] || 0);
      });
      document.getElementById('btnApplyRowShift').addEventListener('click', () => {
        this._pushUndo();
        if (!grid.rowOverridesY) grid.rowOverridesY = {};
        grid.rowOverridesY[selRow.value] = Number(inpOv.value) || 0;
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    }

    document.getElementById('btnDrawDeck').addEventListener('click', () => {
      if (this.renderer2d.snapMode === 'grid50') {
        this.renderer2d.snapMode = 'full-plank';
        const selSnap = document.getElementById('selSnapMode');
        if (selSnap) selSnap.value = 'full-plank';
      }
      this.setPlanTool('draw-deck');
    });

    const inpPW = document.getElementById('inpPlacePlanksW');
    const inpPL = document.getElementById('inpPlacePlanksL');
    const prevEl = document.getElementById('placePlanksPreview');
    const updatePlacePreview = () => {
      const cw = Math.max(1, Math.round(Number(inpPW?.value) || this.quickPlanksW || 1));
      const cl = Math.max(1, Math.round(Number(inpPL?.value) || this.quickPlanksL || 1));
      this.quickPlanksW = cw;
      this.quickPlanksL = cl;
      const mmW = cw * laidW;
      const mmL = cl * boardLen;
      const areaM2 = (mmW * mmL) / 1e6;
      const fmt = (mm) => (this.unit === 'm' ? `${(mm / 1000).toFixed(2)} m` : `${mm} mm`);
      if (prevEl) {
        prevEl.textContent = `${cw} × ${cl} = ${fmt(mmW)} × ${fmt(mmL)} • ${cw * cl} full planks (${areaM2.toFixed(2)} m²)`;
      }
    };
    if (inpPW && inpPL) {
      inpPW.addEventListener('input', updatePlacePreview);
      inpPL.addEventListener('input', updatePlacePreview);
      updatePlacePreview();
    }

    document.getElementById('btnPlaceFullPlanks')?.addEventListener('click', () => {
      this._pushUndo();
      if (!p.deckZones) p.deckZones = [];
      const zone = createFullPlankDeckZone(p, this.solution, {
        planksW: this.quickPlanksW,
        planksL: this.quickPlanksL,
      });
      p.deckZones.push(zone);
      this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
    });

    document.getElementById('btnAddDeckL').addEventListener('click', () => {
      this._pushUndo();
      p.deckZones.push({
        id: `deck-l-${Date.now()}`,
        name: 'L-Shape Extension',
        type: 'poly',
        points: [
          { x: 600, y: 600 },
          { x: 4200, y: 600 },
          { x: 4200, y: 1800 },
          { x: 2400, y: 1800 },
          { x: 2400, y: 3600 },
          { x: 600, y: 3600 },
        ],
        enabled: true,
      });
      this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
    });

    document.getElementById('btnAddCutout').addEventListener('click', () => {
      this._pushUndo();
      p.deckZones.push({
        id: `cut-${Date.now()}`,
        name: 'Cutout',
        type: 'rect',
        isCutout: true,
        x: 1800,
        y: 1800,
        w: 1000,
        h: 1000,
        enabled: true,
      });
      this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
    });

    pane.querySelectorAll('[data-dz-en]').forEach((el) => {
      el.addEventListener('change', () => {
        this._pushUndo();
        p.deckZones[Number(el.dataset.dzEn)].enabled = el.checked;
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    pane.querySelectorAll('[data-dz-snap]').forEach((el) => {
      el.addEventListener('click', () => {
        const idx = Number(el.dataset.dzSnap);
        const z = p.deckZones[idx];
        if (!z) return;
        this._pushUndo();
        const snapped = snapDeckZoneToPlanks(z, p, this.solution, { fullLength: true });
        Object.assign(z, snapped);
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    pane.querySelectorAll('[data-dz-planks]').forEach((el) => {
      el.addEventListener('change', () => {
        const [idxStr, field] = el.dataset.dzPlanks.split(':');
        const idx = Number(idxStr);
        const z = p.deckZones[idx];
        if (!z) return;
        const count = Math.max(1, Math.round(Number(el.value) || 1));
        this._pushUndo();
        if (field === 'w') {
          z.w = count * laidW;
        } else {
          z.h = count * boardLen;
        }
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    pane.querySelectorAll('[data-dz-del]').forEach((el) => {
      el.addEventListener('click', () => {
        this._pushUndo();
        p.deckZones.splice(Number(el.dataset.dzDel), 1);
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    pane.querySelectorAll('[data-dz]').forEach((el) => {
      el.addEventListener('change', () => {
        const [idxStr, field] = el.dataset.dz.split(':');
        this._pushUndo();
        p.deckZones[Number(idxStr)][field] = this._fromU(el.value);
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });

    const getEfSnapMode = () =>
      this.renderer2d.snapMode === 'full-plank'
        ? 'full-plank'
        : this.renderer2d.snapMode === 'plank'
          ? 'plank'
          : 'joist';

    document.getElementById('btnDrawExisting').addEventListener('click', () => {
      this.setPlanTool('draw-existing');
    });
    document.getElementById('btnAddExisting').addEventListener('click', () => {
      this._pushUndo();
      if (!p.existingFloorZones) p.existingFloorZones = [];
      const baseRect = {
        x: this.solution?.deckBBox?.minX || 1200,
        y: this.solution?.deckBBox?.minY || 1800,
        w: 1200,
        h: 1200,
      };
      const snapped = snapExistingFloorZone(baseRect, p, this.solution, getEfSnapMode());
      p.existingFloorZones.push({
        id: `ef-${Date.now()}`,
        name: `Existing Floor ${p.existingFloorZones.length + 1}`,
        ...snapped,
        heightMm: 22,
        enabled: true,
      });
      this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
    });
    pane.querySelectorAll('[data-ef-en]').forEach((el) => {
      el.addEventListener('change', () => {
        this._pushUndo();
        p.existingFloorZones[Number(el.dataset.efEn)].enabled = el.checked;
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    pane.querySelectorAll('[data-ef-snap]').forEach((el) => {
      el.addEventListener('click', () => {
        const idx = Number(el.dataset.efSnap);
        const ef = p.existingFloorZones[idx];
        if (!ef) return;
        this._pushUndo();
        const snapped = snapExistingFloorZone(ef, p, this.solution, getEfSnapMode());
        Object.assign(ef, snapped);
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    pane.querySelectorAll('[data-ef-del]').forEach((el) => {
      el.addEventListener('click', () => {
        this._pushUndo();
        p.existingFloorZones.splice(Number(el.dataset.efDel), 1);
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    pane.querySelectorAll('[data-ef]').forEach((el) => {
      el.addEventListener('change', () => {
        const [idxStr, field] = el.dataset.ef.split(':');
        this._pushUndo();
        p.existingFloorZones[Number(idxStr)][field] = this._fromU(el.value);
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    pane.querySelectorAll('[data-ef-str]').forEach((el) => {
      el.addEventListener('change', () => {
        const [idxStr, field] = el.dataset.efStr.split(':');
        this._pushUndo();
        p.existingFloorZones[Number(idxStr)][field] = el.value;
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    pane.querySelectorAll('[data-ef-num]').forEach((el) => {
      el.addEventListener('change', () => {
        const [idxStr, field] = el.dataset.efNum.split(':');
        this._pushUndo();
        p.existingFloorZones[Number(idxStr)][field] = Math.max(0, Number(el.value) || 0);
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });

    document.getElementById('btnAddHeavy').addEventListener('click', () => {
      this._pushUndo();
      if (!p.heavyTrafficZones) p.heavyTrafficZones = [];
      p.heavyTrafficZones.push({
        id: `ht-${Date.now()}`,
        name: `Walkway ${p.heavyTrafficZones.length + 1}`,
        x: 1800,
        y: 800,
        w: 1200,
        h: 3600,
        enabled: true,
      });
      this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
    });

    pane.querySelectorAll('[data-hz-en]').forEach((el) => {
      el.addEventListener('change', () => {
        this._pushUndo();
        p.heavyTrafficZones[Number(el.dataset.hzEn)].enabled = el.checked;
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    pane.querySelectorAll('[data-hz-del]').forEach((el) => {
      el.addEventListener('click', () => {
        this._pushUndo();
        p.heavyTrafficZones.splice(Number(el.dataset.hzDel), 1);
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    pane.querySelectorAll('[data-hz]').forEach((el) => {
      el.addEventListener('change', () => {
        const [idxStr, field] = el.dataset.hz.split(':');
        this._pushUndo();
        p.heavyTrafficZones[Number(idxStr)][field] = this._fromU(el.value);
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });

    pane.querySelectorAll('[data-price]').forEach((el) => {
      el.addEventListener('change', () => {
        this._pushUndo();
        if (!sys.prices) sys.prices = { ...DEFAULT_CONFIG.prices };
        sys.prices[el.dataset.price] = Math.max(0, Number(el.value) || 0);
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
  }

  _renderObstaclesPane() {
    const p = this.project;
    const sky = p.skylight;
    const hatch = p.hatch;
    const step = this._uStep();
    const pane = document.getElementById('paneObstacles');
    const esc = (v) =>
      String(v ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const accOpen = (key, defOpen = false) =>
      this.openAccordions.has(key) || (defOpen && !this.openAccordions.has(`closed:${key}`)) ? 'open' : '';

    pane.innerHTML = `
      <div class="section-group">
        <div class="section-header">
          <span>Fixed Obstacles</span>
          <span class="summary-meta">${(p.exclusionZones || []).length} item${(p.exclusionZones || []).length === 1 ? '' : 's'}</span>
        </div>
        <div class="section-body">
          <div style="display:flex;gap:4px;flex-wrap:wrap;">
            <button class="btn btn-sm" id="btnAddChimney">+ Chimney</button>
            <button class="btn btn-sm" id="btnAddStand">+ Stand</button>
            <button class="btn btn-sm" id="btnAddRiser">+ Pipes</button>
            <button class="btn btn-sm" id="btnAddExcl">+ Excl</button>
          </div>
          ${(p.exclusionZones || []).length === 0 ? '<div class="hint-text">No fixed floor exclusions (chimney, tank stand, vertical pipes).</div>' : ''}
          ${(p.exclusionZones || [])
            .map((ez, idx) => {
              const kind = ez.kind || 'exclusion';
              return `<div class="item-card">
                <div class="item-card-head">
                  <label class="check-label"><input type="checkbox" data-ez-en="${idx}" ${ez.enabled !== false ? 'checked' : ''} /> <input type="text" value="${esc(ez.label || 'Obstacle')}" data-ez-str="${idx}:label" class="input-compact" style="width:165px;height:24px;font-weight:600;" /></label>
                  <button class="btn btn-sm btn-danger" data-ez-del="${idx}">×</button>
                </div>
                <div class="field-grid-3">
                  <div class="field">
                    <label>Kind</label>
                    <select data-ez-str="${idx}:kind">
                      <option value="chimney" ${kind === 'chimney' ? 'selected' : ''}>Chimney</option>
                      <option value="tank-stand" ${kind === 'tank-stand' ? 'selected' : ''}>Tank Stand</option>
                      <option value="riser" ${kind === 'riser' ? 'selected' : ''}>Vert Pipes</option>
                      <option value="exclusion" ${kind === 'exclusion' ? 'selected' : ''}>Exclusion</option>
                    </select>
                  </div>
                  <div class="field"><label>${this._uLabel('X')}</label><input type="number" step="${step}" value="${this._uVal(ez.x)}" data-ez="${idx}:x" /></div>
                  <div class="field"><label>${this._uLabel('Y')}</label><input type="number" step="${step}" value="${this._uVal(ez.y)}" data-ez="${idx}:y" /></div>
                  <div class="field"><label>${this._uLabel('W')}</label><input type="number" step="${step}" value="${this._uVal(ez.w)}" data-ez="${idx}:w" /></div>
                  <div class="field"><label>${this._uLabel('H')}</label><input type="number" step="${step}" value="${this._uVal(ez.h)}" data-ez="${idx}:h" /></div>
                  <div class="field"><label>Z Ht (mm)</label><input type="number" step="50" value="${ez.heightMm ?? 1200}" data-ez-num="${idx}:heightMm" /></div>
                </div>
              </div>`;
            })
            .join('')}
        </div>
      </div>

      <div class="section-group">
        <div class="section-header">
          <span>Loft Hatch &amp; Ladder</span>
          <label class="check-label" style="text-transform:none;font-weight:500;"><input type="checkbox" id="chkHatchEnabled" ${hatch.enabled !== false ? 'checked' : ''} /> Active</label>
        </div>
        <div class="section-body">
          <div class="field-grid">
            <div class="field"><label>${this._uLabel('X')}</label><input type="number" step="${step}" value="${this._uVal(hatch.x)}" data-hatch="x" /></div>
            <div class="field"><label>${this._uLabel('Y')}</label><input type="number" step="${step}" value="${this._uVal(hatch.y)}" data-hatch="y" /></div>
            <div class="field"><label>${this._uLabel('W')}</label><input type="number" step="${step}" value="${this._uVal(hatch.w)}" data-hatch="w" /></div>
            <div class="field"><label>${this._uLabel('H')}</label><input type="number" step="${step}" value="${this._uVal(hatch.h)}" data-hatch="h" /></div>
          </div>
          <div class="field-grid">
            <div class="field">
              <label>Ladder Hinge</label>
              <select id="selHatchHinge">
                <option value="top" ${hatch.hingeEdge === 'top' ? 'selected' : ''}>Top (+Y)</option>
                <option value="bottom" ${hatch.hingeEdge === 'bottom' ? 'selected' : ''}>Bottom (-Y)</option>
                <option value="left" ${hatch.hingeEdge === 'left' ? 'selected' : ''}>Left (-X)</option>
                <option value="right" ${hatch.hingeEdge === 'right' ? 'selected' : ''}>Right (+X)</option>
              </select>
            </div>
            <div class="field">
              <label>${this._uLabel('Ladder Stow')}</label>
              <input type="number" step="${step}" value="${this._uVal(hatch.ladderStowageLength ?? 1100)}" data-hatch="ladderStowageLength" />
            </div>
          </div>
          <div class="check-row" style="margin-top:2px;">
            <label class="check-label"><input type="checkbox" id="chkHatchAutoCutout" ${hatch.autoCutout ? 'checked' : ''} /> Auto-frame deck around hatch</label>
          </div>
        </div>
      </div>

      <details class="section-group" data-obs-acc="skylight" ${accOpen('obs-skylight', sky.enabled !== false)}>
        <summary class="section-header">
          <span>Dual-Pane Skylight</span>
          <span class="summary-meta">${sky.enabled !== false ? 'Active' : 'Off'}</span>
        </summary>
        <div class="section-body">
          <label class="check-label"><input type="checkbox" id="chkSkyEnabled" ${sky.enabled !== false ? 'checked' : ''} /> Skylight &amp; Laylight Enabled</label>
          <strong style="font-size:11px;color:var(--err);">Ceiling Laylight (Z = 0, No Step)</strong>
          <div class="field-grid">
            <div class="field"><label>${this._uLabel('X')}</label><input type="number" step="${step}" value="${this._uVal(sky.laylight.x)}" data-lay="x" /></div>
            <div class="field"><label>${this._uLabel('Y')}</label><input type="number" step="${step}" value="${this._uVal(sky.laylight.y)}" data-lay="y" /></div>
            <div class="field"><label>${this._uLabel('W')}</label><input type="number" step="${step}" value="${this._uVal(sky.laylight.w)}" data-lay="w" /></div>
            <div class="field"><label>${this._uLabel('H')}</label><input type="number" step="${step}" value="${this._uVal(sky.laylight.h)}" data-lay="h" /></div>
          </div>
          <strong style="font-size:11px;color:#0284c7;">Roof Skylight Pane (Z_roof)</strong>
          <div class="field-grid">
            <div class="field"><label>${this._uLabel('X')}</label><input type="number" step="${step}" value="${this._uVal(sky.roofPane.x)}" data-roofp="x" /></div>
            <div class="field"><label>${this._uLabel('Y')}</label><input type="number" step="${step}" value="${this._uVal(sky.roofPane.y)}" data-roofp="y" /></div>
            <div class="field"><label>${this._uLabel('W')}</label><input type="number" step="${step}" value="${this._uVal(sky.roofPane.w)}" data-roofp="w" /></div>
            <div class="field"><label>${this._uLabel('H')}</label><input type="number" step="${step}" value="${this._uVal(sky.roofPane.h)}" data-roofp="h" /></div>
          </div>
        </div>
      </details>

      <details class="section-group" data-obs-acc="diags" ${accOpen('obs-diags', false)}>
        <summary class="section-header">
          <span>Struts &amp; Trusses</span>
          <span class="summary-meta">${(p.diagonals || []).length} item${(p.diagonals || []).length === 1 ? '' : 's'}</span>
        </summary>
        <div class="section-body">
          <div style="display:flex;gap:4px;">
            <button class="btn btn-sm" id="btnAddStrut">+ Strut</button>
            <button class="btn btn-sm" id="btnAddTruss">+ Truss Array</button>
          </div>
          ${(p.diagonals || [])
            .map((d, idx) =>
              d.mode === 'truss-array'
                ? `<div class="item-card">
                    <div class="item-card-head">
                      <label class="check-label"><input type="checkbox" data-diag-en="${idx}" ${d.enabled !== false ? 'checked' : ''} /> ${esc(d.name || 'Truss Array')}</label>
                      <button class="btn btn-sm btn-danger" data-diag-del="${idx}">×</button>
                    </div>
                    <div class="field-grid">
                      <div class="field"><label>Start Joist</label><input type="number" value="${d.startJoistIndex ?? 1}" data-diag="${idx}:startJoistIndex" /></div>
                      <div class="field"><label>End Joist</label><input type="number" value="${d.endJoistIndex ?? 8}" data-diag="${idx}:endJoistIndex" /></div>
                      <div class="field"><label>Step (Joists)</label><input type="number" min="1" value="${d.joistStep ?? 1}" data-diag="${idx}:joistStep" /></div>
                      <div class="field"><label>Gang-Nail r</label><input type="number" value="${d.gangNailRadius ?? 0}" data-diag="${idx}:gangNailRadius" /></div>
                    </div>
                  </div>`
                : `<div class="item-card">
                    <div class="item-card-head">
                      <label class="check-label"><input type="checkbox" data-diag-en="${idx}" ${d.enabled !== false ? 'checked' : ''} /> ${esc(d.name || `Strut ${idx + 1}`)}</label>
                      <button class="btn btn-sm btn-danger" data-diag-del="${idx}">×</button>
                    </div>
                    <div class="field-grid-3">
                      <div class="field"><label>${this._uLabel('X1')}</label><input type="number" step="${step}" value="${this._uVal(d.x1)}" data-diag="${idx}:x1" /></div>
                      <div class="field"><label>${this._uLabel('Y1')}</label><input type="number" step="${step}" value="${this._uVal(d.y1)}" data-diag="${idx}:y1" /></div>
                      <div class="field"><label>Z1 (mm)</label><input type="number" value="${d.z1 ?? 0}" data-diag="${idx}:z1" /></div>
                      <div class="field"><label>${this._uLabel('X2')}</label><input type="number" step="${step}" value="${this._uVal(d.x2)}" data-diag="${idx}:x2" /></div>
                      <div class="field"><label>${this._uLabel('Y2')}</label><input type="number" step="${step}" value="${this._uVal(d.y2)}" data-diag="${idx}:y2" /></div>
                      <div class="field"><label>Z2 (mm)</label><input type="number" value="${d.z2}" data-diag="${idx}:z2" /></div>
                    </div>
                    <div class="field-grid-3">
                      <div class="field"><label>W (mm)</label><input type="number" value="${d.width ?? 47}" data-diag="${idx}:width" /></div>
                      <div class="field"><label>D (mm)</label><input type="number" value="${d.depth ?? 75}" data-diag="${idx}:depth" /></div>
                      <div class="field"><label>Plate r</label><input type="number" value="${d.gangNailRadius ?? 0}" data-diag="${idx}:gangNailRadius" /></div>
                    </div>
                  </div>`
            )
            .join('')}
        </div>
      </details>

      <details class="section-group" data-obs-acc="services" ${accOpen('obs-services', false)}>
        <summary class="section-header">
          <span>Services (Pipes &amp; Cables)</span>
          <span class="summary-meta">${(p.services || []).length} item${(p.services || []).length === 1 ? '' : 's'}</span>
        </summary>
        <div class="section-body">
          <div style="display:flex;gap:4px;flex-wrap:wrap;">
            <button class="btn btn-sm" id="btnAddPipe">+ Pipe</button>
            <button class="btn btn-sm" id="btnAddCable">+ Cable</button>
            <button class="btn btn-sm" id="btnAddTank">+ Tank</button>
            <button class="btn btn-sm" id="btnAddLight">+ Light</button>
          </div>
          ${(p.services || [])
            .map((s, idx) => {
              let fieldsHTML = '';
              if (s.type === 'pipe' || s.type === 'cable') {
                fieldsHTML = `
                  <div class="field-grid-3">
                    <div class="field"><label>${this._uLabel('X1')}</label><input type="number" step="${step}" value="${this._uVal(s.x1 ?? 0)}" data-svc="${idx}:x1" /></div>
                    <div class="field"><label>${this._uLabel('Y1')}</label><input type="number" step="${step}" value="${this._uVal(s.y1 ?? 0)}" data-svc="${idx}:y1" /></div>
                    <div class="field"><label>R (mm)</label><input type="number" step="5" value="${s.radius ?? 35}" data-svc-num="${idx}:radius" /></div>
                    <div class="field"><label>${this._uLabel('X2')}</label><input type="number" step="${step}" value="${this._uVal(s.x2 ?? 0)}" data-svc="${idx}:x2" /></div>
                    <div class="field"><label>${this._uLabel('Y2')}</label><input type="number" step="${step}" value="${this._uVal(s.y2 ?? 0)}" data-svc="${idx}:y2" /></div>
                  </div>
                  ${
                    s.type === 'pipe'
                      ? `<div class="check-row" style="margin-top:4px;"><label class="check-label"><input type="checkbox" data-svc-blocks="${idx}" ${s.blocksBeams ? 'checked' : ''} /> High / Blocks Beams (&gt; ${this.solution?.supportHeight ?? 279} mm)</label></div>`
                      : ''
                  }
                `;
              } else if (s.type === 'downlighter') {
                fieldsHTML = `
                  <div class="field-grid-3">
                    <div class="field"><label>${this._uLabel('X')}</label><input type="number" step="${step}" value="${this._uVal(s.x ?? 0)}" data-svc="${idx}:x" /></div>
                    <div class="field"><label>${this._uLabel('Y')}</label><input type="number" step="${step}" value="${this._uVal(s.y ?? 0)}" data-svc="${idx}:y" /></div>
                    <div class="field"><label>R (mm)</label><input type="number" step="5" value="${s.radius ?? 75}" data-svc-num="${idx}:radius" /></div>
                  </div>
                `;
              } else {
                fieldsHTML = `
                  <div class="field-grid">
                    <div class="field"><label>${this._uLabel('X')}</label><input type="number" step="${step}" value="${this._uVal(s.x ?? 0)}" data-svc="${idx}:x" /></div>
                    <div class="field"><label>${this._uLabel('Y')}</label><input type="number" step="${step}" value="${this._uVal(s.y ?? 0)}" data-svc="${idx}:y" /></div>
                    <div class="field"><label>${this._uLabel('W')}</label><input type="number" step="${step}" value="${this._uVal(s.w ?? 600)}" data-svc="${idx}:w" /></div>
                    <div class="field"><label>${this._uLabel('H')}</label><input type="number" step="${step}" value="${this._uVal(s.h ?? 600)}" data-svc="${idx}:h" /></div>
                  </div>
                `;
              }
              return `<div class="item-card">
                <div class="item-card-head">
                  <label class="check-label"><input type="checkbox" data-svc-en="${idx}" ${s.enabled !== false ? 'checked' : ''} /> ${esc(s.label || s.type)}</label>
                  <button class="btn btn-sm btn-danger" data-svc-del="${idx}">×</button>
                </div>
                ${fieldsHTML}
              </div>`;
            })
            .join('')}
        </div>
      </details>
    `;

    pane.querySelectorAll('details[data-obs-acc]').forEach((det) => {
      det.addEventListener('toggle', () => {
        const key = `obs-${det.dataset.obsAcc}`;
        if (det.open) {
          this.openAccordions.add(key);
          this.openAccordions.delete(`closed:${key}`);
        } else {
          this.openAccordions.delete(key);
          this.openAccordions.add(`closed:${key}`);
        }
      });
    });

    const addExclusion = (kind, label, defaults) => {
      this._pushUndo();
      if (!p.exclusionZones) p.exclusionZones = [];
      p.exclusionZones.push({
        id: `ez-${kind}-${Date.now()}`,
        kind,
        label,
        enabled: true,
        ...defaults,
      });
      this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
    };

    document.getElementById('btnAddChimney').addEventListener('click', () =>
      addExclusion('chimney', 'Chimney Breast', { x: 4845, y: 3650, w: 555, h: 550, heightMm: 2200 })
    );
    document.getElementById('btnAddStand').addEventListener('click', () =>
      addExclusion('tank-stand', 'Tank / Printer Stand', { x: 3045, y: 1800, w: 510, h: 550, heightMm: 1050 })
    );
    document.getElementById('btnAddRiser').addEventListener('click', () =>
      addExclusion('riser', 'Vertical Pipes', { x: 4380, y: 2000, w: 200, h: 200, heightMm: 1550 })
    );
    document.getElementById('btnAddExcl').addEventListener('click', () =>
      addExclusion('exclusion', `Exclusion ${(p.exclusionZones?.length || 0) + 1}`, {
        x: 1800,
        y: 1800,
        w: 600,
        h: 600,
        heightMm: 1000,
      })
    );

    pane.querySelectorAll('[data-ez-en]').forEach((el) => {
      el.addEventListener('change', () => {
        this._pushUndo();
        p.exclusionZones[Number(el.dataset.ezEn)].enabled = el.checked;
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    pane.querySelectorAll('[data-ez-del]').forEach((el) => {
      el.addEventListener('click', () => {
        this._pushUndo();
        p.exclusionZones.splice(Number(el.dataset.ezDel), 1);
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    pane.querySelectorAll('[data-ez]').forEach((el) => {
      el.addEventListener('change', () => {
        const [idxStr, field] = el.dataset.ez.split(':');
        this._pushUndo();
        const val = this._fromU(el.value);
        p.exclusionZones[Number(idxStr)][field] = field === 'w' || field === 'h' ? Math.max(50, val) : val;
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    pane.querySelectorAll('[data-ez-num]').forEach((el) => {
      el.addEventListener('change', () => {
        const [idxStr, field] = el.dataset.ezNum.split(':');
        this._pushUndo();
        p.exclusionZones[Number(idxStr)][field] = Math.max(100, Number(el.value) || 0);
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    pane.querySelectorAll('[data-ez-str]').forEach((el) => {
      el.addEventListener('change', () => {
        const [idxStr, field] = el.dataset.ezStr.split(':');
        this._pushUndo();
        p.exclusionZones[Number(idxStr)][field] = el.value;
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });

    document.getElementById('btnAddStrut').addEventListener('click', () => {
      this._pushUndo();
      p.diagonals.push({
        id: `strut-${Date.now()}`,
        name: `Strut ${p.diagonals.length + 1}`,
        mode: 'single',
        x1: 1200,
        y1: 1200,
        z1: 0,
        x2: 1800,
        y2: 1200,
        z2: 1200,
        width: 47,
        depth: 75,
        gangNailRadius: 0,
        enabled: true,
      });
      this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
    });

    document.getElementById('btnAddTruss').addEventListener('click', () => {
      this._pushUndo();
      p.diagonals.push({
        id: `truss-${Date.now()}`,
        name: `W-Truss Array`,
        mode: 'truss-array',
        startJoistIndex: 1,
        endJoistIndex: 6,
        joistStep: 1,
        mirrorY: true,
        legs: [{ dx1: 0, y1: 1800, z1: 0, dx2: 0, y2: 1100, z2: 1100 }],
        width: 38,
        depth: 75,
        gangNailRadius: 40,
        enabled: true,
      });
      this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
    });

    pane.querySelectorAll('[data-diag-en]').forEach((el) => {
      el.addEventListener('change', () => {
        this._pushUndo();
        p.diagonals[Number(el.dataset.diagEn)].enabled = el.checked;
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    pane.querySelectorAll('[data-diag-del]').forEach((el) => {
      el.addEventListener('click', () => {
        this._pushUndo();
        p.diagonals.splice(Number(el.dataset.diagDel), 1);
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    pane.querySelectorAll('[data-diag]').forEach((el) => {
      el.addEventListener('change', () => {
        const [idxStr, field] = el.dataset.diag.split(':');
        this._pushUndo();
        const isCoordXY = ['x1', 'y1', 'x2', 'y2'].includes(field);
        p.diagonals[Number(idxStr)][field] = isCoordXY ? this._fromU(el.value) : Number(el.value);
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });

    document.getElementById('chkSkyEnabled').addEventListener('change', (ev) => {
      this._pushUndo();
      sky.enabled = ev.target.checked;
      sky.laylight.enabled = ev.target.checked;
      this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
    });
    pane.querySelectorAll('[data-lay]').forEach((el) => {
      el.addEventListener('change', () => {
        this._pushUndo();
        sky.laylight[el.dataset.lay] = this._fromU(el.value);
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    pane.querySelectorAll('[data-roofp]').forEach((el) => {
      el.addEventListener('change', () => {
        this._pushUndo();
        sky.roofPane[el.dataset.roofp] = this._fromU(el.value);
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });

    document.getElementById('chkHatchEnabled').addEventListener('change', (ev) => {
      this._pushUndo();
      hatch.enabled = ev.target.checked;
      this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
    });
    document.getElementById('chkHatchAutoCutout').addEventListener('change', (ev) => {
      this._pushUndo();
      hatch.autoCutout = ev.target.checked;
      this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
    });
    pane.querySelectorAll('[data-hatch]').forEach((el) => {
      el.addEventListener('change', () => {
        this._pushUndo();
        hatch[el.dataset.hatch] = this._fromU(el.value);
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    document.getElementById('selHatchHinge').addEventListener('change', (ev) => {
      this._pushUndo();
      hatch.hingeEdge = ev.target.value;
      this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
    });

    document.getElementById('btnAddPipe').addEventListener('click', () => {
      this._pushUndo();
      p.services.push({
        id: `svc-${Date.now()}`,
        type: 'pipe',
        label: `Pipe Run ${p.services.length + 1}`,
        x1: 1200,
        y1: 2400,
        x2: 4200,
        y2: 2400,
        radius: 35,
        blocksBeams: false,
        enabled: true,
      });
      this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
    });
    document.getElementById('btnAddCable').addEventListener('click', () => {
      this._pushUndo();
      p.services.push({
        id: `svc-${Date.now()}`,
        type: 'cable',
        label: `Cable Run ${p.services.length + 1}`,
        x1: 1800,
        y1: 3250,
        x2: 3600,
        y2: 3250,
        radius: 25,
        enabled: true,
      });
      this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
    });
    document.getElementById('btnAddTank').addEventListener('click', () => {
      this._pushUndo();
      p.services.push({
        id: `svc-${Date.now()}`,
        type: 'tank',
        label: `Water Tank`,
        x: 3600,
        y: 3600,
        w: 600,
        h: 600,
        enabled: true,
      });
      this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
    });
    document.getElementById('btnAddLight').addEventListener('click', () => {
      this._pushUndo();
      p.services.push({
        id: `svc-${Date.now()}`,
        type: 'downlighter',
        label: `Ceiling Light ${p.services.length + 1}`,
        x: 2400,
        y: 2800,
        radius: 75,
        enabled: true,
      });
      this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
    });
    pane.querySelectorAll('[data-svc-en]').forEach((el) => {
      el.addEventListener('change', () => {
        this._pushUndo();
        p.services[Number(el.dataset.svcEn)].enabled = el.checked;
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    pane.querySelectorAll('[data-svc-blocks]').forEach((el) => {
      el.addEventListener('change', () => {
        this._pushUndo();
        p.services[Number(el.dataset.svcBlocks)].blocksBeams = el.checked;
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    pane.querySelectorAll('[data-svc]').forEach((el) => {
      el.addEventListener('change', () => {
        const [idxStr, field] = el.dataset.svc.split(':');
        this._pushUndo();
        p.services[Number(idxStr)][field] = this._fromU(el.value);
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    pane.querySelectorAll('[data-svc-num]').forEach((el) => {
      el.addEventListener('change', () => {
        const [idxStr, field] = el.dataset.svcNum.split(':');
        this._pushUndo();
        p.services[Number(idxStr)][field] = Math.max(5, Number(el.value) || 0);
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
    pane.querySelectorAll('[data-svc-del]').forEach((el) => {
      el.addEventListener('click', () => {
        this._pushUndo();
        p.services.splice(Number(el.dataset.svcDel), 1);
        this.recomputeAndRender({ rebuildLeft: true, rebuildRight: true });
      });
    });
  }

  _renderRightPanels() {
    this._renderBomPane();
    this._renderDiagnosticsPane();
  }

  _renderBomPane() {
    const bom = this.bom;
    const sol = this.solution;
    const sys = this.project.system;
    const pane = document.getElementById('paneBom');

    const cutRows = bom.crossBeams.cutList
      .map(
        (c) => `<tr><td class="mono">${c.id}</td><td class="mono">${c.rowId}</td><td class="num">${c.cutLengthMm} mm</td></tr>`
      )
      .join('');

    const binRows = bom.crossBeams.offcutSchedule
      .map(
        (b) => `<div>Stock #${b.stockIndex}: ${b.cuts.map((c) => `${c.beamId} (${c.length}mm)`).join(' + ')} → <strong>${b.remaining}mm</strong> offcut</div>`
      )
      .join('');

    const notchRows = bom.boards.cutAndNotchSchedule
      .map(
        (n) => `<tr><td class="mono">${n.id}</td><td class="num">${n.finishedW}×${n.finishedH}</td><td>${n.notchSummary || (n.ripped ? 'Ripped' : 'Trimmed')}</td></tr>`
      )
      .join('');

    const existingTotalM2 = bom.existingFloor?.totalAreaM2 || 0;
    const avoidedThin = bom.boards.skippedThinPlanksCount || 0;
    const splitPlanks = bom.boards.splitPlankCounts;
    const cb = bom.boards.cutBreakdown || {};
    const cutParts = [];
    if (cb.rippedOnly) cutParts.push(`${cb.rippedOnly} rip`);
    if (cb.shortenedOnly) cutParts.push(`${cb.shortenedOnly} trim`);
    if (cb.rippedAndShortened) cutParts.push(`${cb.rippedAndShortened} rip+trim`);
    if (cb.notchedOnly) cutParts.push(`${cb.notchedOnly} notch`);
    const cutBreakdownStr = cutParts.join(', ');
    const wholeSheetsPurchased = bom.boards.includeBoards
      ? bom.boards.cutStockSheets === 0
        ? bom.boards.purchased
        : Math.min(bom.boards.purchased, bom.boards.wholeStockSheets)
      : 0;
    const cutSheetsPurchased = bom.boards.includeBoards
      ? Math.max(0, bom.boards.purchased - wholeSheetsPurchased)
      : bom.boards.cutStockSheets;
    const cutQtyDisplay =
      bom.boards.cutPlanksCount === cutSheetsPurchased
        ? String(bom.boards.cutPlanksCount)
        : `${bom.boards.cutPlanksCount} (${cutSheetsPurchased} sht)`;
    const wholeQtyDisplay = bom.boards.includeBoards
      ? bom.boards.wholePlanksCount === wholeSheetsPurchased
        ? String(bom.boards.wholePlanksCount)
        : `${bom.boards.wholePlanksCount} (${wholeSheetsPurchased} sht)`
      : `${bom.boards.wholePlanksCount} (0 buy)`;

    const boardsRowsHtml = splitPlanks
      ? `
              <tr>
                <td>
                  ${bom.boards.spec.shortName} — Whole Planks<br/>
                  <span class="hint-text">Uncut full sheets (${bom.boards.spec.length}×${bom.boards.spec.laidWidth} mm)${bom.boards.cutStockSheets === 0 && bom.boards.extraPackAndSpareSheets > 0 ? ` + ${bom.boards.extraPackAndSpareSheets} pk/sp` : ''}</span>
                </td>
                <td class="num">${wholeQtyDisplay}</td>
                <td class="num">£${bom.boards.wholeCost.toFixed(2)}</td>
              </tr>
              <tr>
                <td>
                  ${bom.boards.spec.shortName} — Cut Planks<br/>
                  <span class="hint-text">${bom.boards.cutPlanksCount} cut (${cutBreakdownStr || '0'}) → ${bom.boards.cutStockSheets} stock${bom.boards.cutOffcutsReused > 0 ? `, ${bom.boards.cutOffcutsReused} reused` : ''}${bom.boards.cutStockSheets > 0 && bom.boards.extraPackAndSpareSheets > 0 ? ` + ${bom.boards.extraPackAndSpareSheets} pk/sp` : ''}${avoidedThin > 0 ? ` • ${avoidedThin} thin avoided` : ''}</span>
                </td>
                <td class="num">${cutQtyDisplay}</td>
                <td class="num">£${bom.boards.cutCost.toFixed(2)}</td>
              </tr>`
      : `
              <tr>
                <td>
                  ${bom.boards.spec.shortName}<br/>
                  <span class="hint-text">${bom.boards.laidCount} laid | ${bom.boards.packsNeeded}×${bom.boards.packSize}pk (${bom.boards.wastePct}% waste)${avoidedThin > 0 ? ` • ${avoidedThin} thin cut(s) avoided` : ''}</span>
                </td>
                <td class="num">${bom.boards.purchased}</td>
                <td class="num">£${bom.boards.cost.toFixed(2)}</td>
              </tr>`;

    pane.innerHTML = `
      <div class="kpi-strip">
        <div class="kpi-box">
          <div class="kpi-label">${existingTotalM2 > 0 ? 'New StoreFloor' : 'Boarded Area'}</div>
          <div class="kpi-val">${bom.loads.boardedAreaM2.toFixed(2)} m²</div>
          ${existingTotalM2 > 0 ? `<div class="hint-text">+ ${existingTotalM2.toFixed(2)} m² existing</div>` : ''}
        </div>
        <div class="kpi-box">
          <div class="kpi-label">Estimated Total</div>
          <div class="kpi-val">£${bom.costing.total.toFixed(2)}</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-label">Dead Load</div>
          <div class="kpi-val">${bom.loads.totalDeadLoadKg.toFixed(0)} kg</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-label">Max Storage (25kg/m²)</div>
          <div class="kpi-val">${bom.loads.maxStorageCapacityKg.toFixed(0)} kg</div>
        </div>
      </div>

      ${
        splitPlanks
          ? `<div class="kpi-strip" style="margin-top:-4px;">
              <div class="kpi-box">
                <div class="kpi-label">Whole Planks</div>
                <div class="kpi-val">${bom.boards.wholePlanksCount}</div>
                <div class="hint-text">Uncut drop-in sheets</div>
              </div>
              <div class="kpi-box">
                <div class="kpi-label">Cut Planks</div>
                <div class="kpi-val">${bom.boards.cutPlanksCount}</div>
                <div class="hint-text">${cutBreakdownStr || 'None'} • ${bom.boards.cutStockSheets} stock</div>
              </div>
            </div>`
          : ''
      }

      <div class="section-group">
        <div class="section-header">
          <span>Bill of Materials</span>
          <label class="check-label" style="text-transform:none;font-weight:500;">
            <input type="checkbox" id="chkSpares" ${sys.includeSpares ? 'checked' : ''} /> +Spares
          </label>
        </div>
        <div class="section-body">
          <label class="check-label" style="font-size:11.5px;">
            <input type="checkbox" id="chkIncludeBoards" ${sys.includeBoardsInBOM !== false ? 'checked' : ''} /> Include Loft Boards in Order &amp; Pallet
          </label>
          <label class="check-label" style="font-size:11.5px;">
            <input type="checkbox" id="chkSplitPlankCounts" ${splitPlanks ? 'checked' : ''} /> Count Whole &amp; Cut Planks Separately
          </label>

          <table class="bom-table">
            <thead>
              <tr><th>Item</th><th class="num">Qty</th><th class="num">Cost</th></tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  1.2m Cross-Beams<br/>
                  <span class="hint-text">${bom.crossBeams.placed} placed (${bom.crossBeams.fullCount} full + ${bom.crossBeams.cutSegments} cut, ${bom.crossBeams.offcutsReused} reused)</span>
                </td>
                <td class="num">${bom.crossBeams.purchased}</td>
                <td class="num">£${bom.crossBeams.cost.toFixed(2)}</td>
              </tr>
              <tr>
                <td>
                  ${bom.triSupports.label}<br/>
                  <span class="hint-text">${bom.triSupports.required} req${bom.triSupports.spares ? ` + ${bom.triSupports.spares} spare` : ''}</span>
                </td>
                <td class="num">${bom.triSupports.purchased}</td>
                <td class="num">£${bom.triSupports.cost.toFixed(2)}</td>
              </tr>
              <tr>
                <td>
                  ${bom.uniSupports.label}<br/>
                  <span class="hint-text">${bom.uniSupports.required} req${bom.uniSupports.spares ? ` + ${bom.uniSupports.spares} spare` : ''}</span>
                </td>
                <td class="num">${bom.uniSupports.purchased}</td>
                <td class="num">£${bom.uniSupports.cost.toFixed(2)}</td>
              </tr>
              ${boardsRowsHtml}
              <tr>
                <td>
                  4×40mm Screws (200/box)<br/>
                  <span class="hint-text">${bom.screws.subframeScrews} sub + ${bom.screws.boardScrews} brd = ${bom.screws.totalScrews}</span>
                </td>
                <td class="num">${bom.screws.boxesNeeded} bx</td>
                <td class="num">£${bom.screws.cost.toFixed(2)}</td>
              </tr>
              <tr>
                <td>
                  Safety Kerb Timber<br/>
                  <span class="hint-text">${bom.kerb.segmentsCount} edge(s) @ ${bom.kerb.heightMm} mm</span>
                </td>
                <td class="num">${bom.kerb.linearM.toFixed(2)} m</td>
                <td class="num">£${bom.kerb.cost.toFixed(2)}</td>
              </tr>
              <tr>
                <td>Subtotal</td>
                <td></td>
                <td class="num">£${bom.costing.subtotal.toFixed(2)}</td>
              </tr>
              <tr>
                <td>Delivery<br/><span class="hint-text">${bom.costing.shippingMethod}</span></td>
                <td></td>
                <td class="num">£${bom.costing.shipping.toFixed(2)}</td>
              </tr>
              <tr class="total-row">
                <td>Total Estimate</td>
                <td></td>
                <td class="num">£${bom.costing.total.toFixed(2)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="load-banner">
        <strong>Structural Load Limit (BS 6399 / LoftZone):</strong><br/>
        Continuous storage limit: <strong>25 kg/m²</strong> (${bom.loads.maxStorageCapacityKg.toFixed(0)} kg total) + 1 person occasional access (joist-limited).<br/>
        Deck dead load: ${bom.loads.boardsDeadWeightKg.toFixed(1)} kg boards + ${bom.loads.subframeWeightKg.toFixed(1)} kg subframe.<br/>
        Deck top Z = ${sol.deckTop} mm | Air gap = ${Math.round(sol.airGap)} mm.
      </div>

      <details class="sublist" ${bom.crossBeams.cutList.length > 0 ? 'open' : ''}>
        <summary>Cross-Beam Cut List (${bom.crossBeams.cutList.length} cut, ${bom.crossBeams.cutStockNeeded} stock)</summary>
        <div class="sublist-body">
          ${
            cutRows
              ? `<table class="bom-table"><thead><tr><th>Beam</th><th>Row</th><th class="num">Cut</th></tr></thead><tbody>${cutRows}</tbody></table>
                 <div style="margin-top:6px;"><strong>1D FFD Offcut Packing:</strong>${binRows}</div>`
              : '<span class="hint-text">No cut Cross-Beams — all standard 1200 mm.</span>'
          }
        </div>
      </details>

      <details class="sublist" ${bom.boards.cutAndNotchSchedule.length > 0 ? 'open' : ''}>
        <summary>Board Rip &amp; Notch Schedule (${bom.boards.cutAndNotchSchedule.length})</summary>
        <div class="sublist-body">
          ${
            notchRows
              ? `<table class="bom-table"><thead><tr><th>ID</th><th class="num">Size</th><th>Notes</th></tr></thead><tbody>${notchRows}</tbody></table>`
              : '<span class="hint-text">All boards are full uncut sheets.</span>'
          }
        </div>
      </details>
    `;

    document.getElementById('chkSpares').addEventListener('change', (ev) => {
      this._pushUndo();
      sys.includeSpares = ev.target.checked;
      this.recomputeAndRender({ rebuildLeft: false, rebuildRight: true });
    });

    document.getElementById('chkIncludeBoards').addEventListener('change', (ev) => {
      this._pushUndo();
      sys.includeBoardsInBOM = ev.target.checked;
      this.recomputeAndRender({ rebuildLeft: false, rebuildRight: true });
    });

    document.getElementById('chkSplitPlankCounts').addEventListener('change', (ev) => {
      this._pushUndo();
      sys.splitPlankCounts = ev.target.checked;
      this.recomputeAndRender({ rebuildLeft: false, rebuildRight: true });
    });
  }

  _renderDiagnosticsPane() {
    const pane = document.getElementById('paneDiagnostics');
    const errors = this.solution.errors || [];
    const warnGroups = this._groupWarnings(this.solution.warnings || []);

    if (errors.length === 0 && warnGroups.length === 0) {
      pane.innerHTML = `
        <div class="load-banner" style="background:var(--ok-soft);border-color:#a7f3d0;color:var(--ok);">
          <strong>Zero errors or warnings.</strong><br/>
          All joists, Cross-Beams, supports, boards, and clearances pass LoftZone engineering rules.
        </div>`;
      return;
    }

    const focusOnPlan = (x, y) => {
      if (this.viewMode !== 'split' && this.viewMode !== 'plan') {
        this.setViewMode('split');
      }
      this.renderer2d.focusPoint(x, y);
    };

    const cards = [];

    // 1. Hard errors first (always individual)
    errors.forEach((d, idx) => {
      cards.push(`
        <button class="diag-item error" data-diag-err="${idx}">
          <div class="diag-title">
            <span class="diag-title-text">ERROR: ${d.title}</span>
            <span class="diag-coord">(${Math.round(d.x)}, ${Math.round(d.y)})</span>
          </div>
          <div class="diag-detail">${d.detail}</div>
        </button>`);
    });

    // 2. Advisories (single warnings shown directly; repeated same-code advisories grouped cleanly with focus chips)
    const groupTitleFor = (code, count) => {
      if (code === 'TIGHT_END_BEAM_ASSEMBLY') return `Constrained Beam Ends (${count})`;
      if (code === 'THIN_CUT_PLANK') return `Thin Cut Planks (${count})`;
      return `${code.replace(/_/g, ' ')} (${count})`;
    };

    const groupSummaryFor = (code, list) => {
      if (code === 'TIGHT_END_BEAM_ASSEMBLY') {
        return `Insufficient end clearance for Tri-Support on ${list.length} beam(s); assigned Uni-Support at end with backup Tri-Support on the next joist. Click a beam to locate it:`;
      }
      return `${list[0].detail} Click an item to inspect on the 2D Plan:`;
    };

    warnGroups.forEach((g, gIdx) => {
      if (g.items.length === 1) {
        const d = g.items[0];
        cards.push(`
          <button class="diag-item warning" data-diag-wg="${gIdx}:0">
            <div class="diag-title">
              <span class="diag-title-text">WARN: ${d.title}</span>
              <span class="diag-coord">(${Math.round(d.x)}, ${Math.round(d.y)})</span>
            </div>
            <div class="diag-detail">${d.detail}</div>
          </button>`);
      } else {
        const chips = g.items
          .map((item, iIdx) => {
            const label = item.entityId || `(${Math.round(item.x)},${Math.round(item.y)})`;
            return `<button type="button" class="diag-chip" data-diag-wg="${gIdx}:${iIdx}" title="${item.title} at (${Math.round(item.x)}, ${Math.round(item.y)}) mm">${label}</button>`;
          })
          .join('');
        cards.push(`
          <div class="diag-item warning" style="cursor:default;">
            <div class="diag-title">
              <span class="diag-title-text">WARN: ${groupTitleFor(g.code, g.items.length)}</span>
              <span class="diag-coord">${g.items.length}×</span>
            </div>
            <div class="diag-detail">${groupSummaryFor(g.code, g.items)}</div>
            <div class="diag-chip-row">${chips}</div>
          </div>`);
      }
    });

    pane.innerHTML = `
      <p class="hint-text" style="margin:0 0 8px;">Click any card or badge below to locate it on the 2D Plan.</p>
      <div class="diag-list">${cards.join('')}</div>
    `;

    pane.querySelectorAll('[data-diag-err]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = errors[Number(btn.dataset.diagErr)];
        if (d) focusOnPlan(d.x, d.y);
      });
    });

    pane.querySelectorAll('[data-diag-wg]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [gIdxStr, iIdxStr] = btn.dataset.diagWg.split(':');
        const d = warnGroups[Number(gIdxStr)]?.items[Number(iIdxStr)];
        if (d) focusOnPlan(d.x, d.y);
      });
    });
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__loftApp = new LoftCADApp();
});
