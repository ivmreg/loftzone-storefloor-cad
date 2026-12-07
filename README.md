# LoftZone StoreFloor Interactive Loft Modelling Tool

An offline-capable, zero-build HTML + CSS + vanilla ES6 JavaScript CAD-style tool for designing, validating, and costing a **LoftZone StoreFloor** raised loft boarding installation.

## Features

- **Pure Headless Geometry, Solver & BOM Engine**: Decoupled from DOM/Canvas (`src/config.js`, `src/geometry.js`, `src/engine.js`, `src/solver.js`, `src/bom.js`, `src/presets.js`) so all calculations run identically in the browser and Node.js.
- **3D Loft Geometry**:
  - Right-handed coordinate system (`X` across joists / Cross-Beams, `Y` along joists / boards, `Z` height above joist top).
  - Gable, mono-pitch, and hipped roof envelopes with eaves ventilation margins and headroom contour lines (`0.5 m`, `1.0 m`, `1.5 m`, `1.8 m`).
  - Regular (`400`, `450`, `600 mm`) or custom irregular/uneven joists (`≥ 32×50 mm` sound check) with automatic opening trimmers.
  - Individual purlin struts and repeating W-truss / Fink web arrays sliced across `Z = 0`, `Z = supportHeight`, and `Z = deckTop` (+ `10 mm` clearance) for exact boolean board notching.
  - Unboxed dual-pane skylight with 3D daylight frustum slicing at `Z = deckTop`, clipped-area calculation, P4 moisture advisory, and automatic protective timber kerbs.
  - Loft hatch with ladder hinge beam validation and stowage footprint, plus pipes/cables, downlighters, and tanks/boilers.
- **Interactive Viewports**:
  - **2D CAD Plan**: HiDPI canvas with pan/zoom, snap-to-joist dragging, measure ruler, toggleable layers, and click-to-focus diagnostics.
  - **Live Cross-Section Elevation**: Real-time X or Y slice showing joists, insulation & air gap, supports, beams, boards, diagonal struts, skylight light rays, roof slope, and configurable `1.82 m` reference figure.
  - **2.5D Isometric Preview**: Pure Canvas drag-to-orbit/zoom clearance view.
- **Bill of Materials, Costing & Workshop Sheet**:
  - Live quantities & editable GBP unit prices for 1.2 m Cross-Beams (with 1D FFD cut/offcut packing), Tri-Supports, Uni-Supports, Supreme P5 / Superior P4 boards, 4×40 mm wood screws, safety kerb timber, £40/£12 delivery logic, and `25 kg/m²` structural load summary.
  - JSON import/export, `localStorage` auto-save, Undo/Redo, and Printable Workshop Sheet (vector SVG plan + cut lists + notch schedule).

## Running Locally

Because the app uses native ES6 modules, serve the directory over any static HTTP server (or deploy directly to GitHub Pages from `main` with zero build step):

```bash
python3 -m http.server 8080
```

Then open `http://localhost:8080` in your browser.

## Running Headless Tests

Requires Node.js 20+:

```bash
node --test
```

## Module Layout

- `index.html`, `styles.css` — Workbench shell and styling
- `src/config.js` — Editable hardware specs, presets (`279 mm` Standard / `159 mm` Compact), and unit prices
- `src/geometry.js` — 2D/3D polygon clipping, boolean subtraction, cell decomposition, and perimeter extraction
- `src/engine.js` — Roof soffit evaluator, joists/trimmers, diagonal plane slicing, skylight frustum, headroom contours
- `src/solver.js` — Deterministic layout solver, FFD beam bin-packing, support placement, board notching, diagnostics, and grid optimizer
- `src/bom.js` — BOM, board/beam stock calculation, screws, shipping, and load summary
- `src/presets.js` — Built-in presets (`My Loft Starter`, `Clean Baseline 4.8m × 3.6m`, `W-Truss L-Shape`)
- `src/renderer2d.js`, `src/sectionView.js`, `src/isometricView.js`, `src/exportPrint.js`, `src/ui.js` — Canvas views, print sheet exporter, and UI controller
- `tests/solver.test.mjs` — Headless verification test suite (`node --test`)
