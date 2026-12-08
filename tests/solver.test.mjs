import test from 'node:test';
import assert from 'node:assert/strict';

import {
  evaluateRoofHeight,
  evaluateEffectiveCeilingHeight,
  getRoofRidgeInfo,
  getEavesExclusionRects,
  sliceDiagonalAtZ,
  computeDiagonalProjections,
  computeSkylightFrustum,
  polygonArea,
} from '../src/engine.js';
import {
  solveProject,
  suggestOptimalGridOffset,
  suggestOptimalBoardOffsetX,
  snapExistingFloorZone,
  snapDeckZoneToPlanks,
  createFullPlankDeckZone,
  packCutBeamsFFD,
} from '../src/solver.js';
import { computeBOM } from '../src/bom.js';
import { buildWorkshopSheetHTML } from '../src/exportPrint.js';
import {
  cloneProject,
  CLEAN_BASELINE_48X36,
  MY_LOFT_STARTER,
  MY_REAL_LOFT,
  W_TRUSS_L_SHAPE,
} from '../src/presets.js';

test('1. Configurator Parity Test (Baseline 4.8m x 3.6m, 600mm joists, Superior P4 1220mm)', () => {
  const project = cloneProject(CLEAN_BASELINE_48X36);
  const solution = solveProject(project);
  const bom = computeBOM(project, solution);

  assert.equal(solution.errors.length, 0, `Expected 0 errors, got: ${JSON.stringify(solution.errors)}`);
  assert.equal(solution.deckBBox.w, 3600);
  assert.equal(solution.deckBBox.h, 4880, 'Superior P4 1220mm boards snap 4.8m to 4.88m');
  assert.equal(bom.crossBeams.purchased, 27, 'Expected 27 Cross-Beams');
  assert.equal(bom.triSupports.purchased, 36, 'Expected 36 Tri-Supports');
  assert.equal(bom.uniSupports.purchased, 14, 'Expected 14 Uni-Supports');
  assert.equal(bom.boards.purchased, 45, 'Expected 45 boards (15 packs of 3)');
  assert.equal(bom.boards.packsNeeded, 15);
  assert.equal(bom.screws.subframeScrews, 154, 'Expected 154 subframe screws (2*36 + 2*27 + 2*14)');
});

test('2. Board Metric Switch Test (4.8m x 3.6m switched to Supreme P5 1200x320mm laid)', () => {
  const project = cloneProject(CLEAN_BASELINE_48X36);
  project.system.boardType = 'supreme_p5';
  const solution = solveProject(project);
  const bom = computeBOM(project, solution);

  assert.equal(solution.errors.length, 0);
  assert.equal(solution.beamSpacingY, 600, 'Tri-Support rows must tighten to 600mm centres');
  assert.equal(solution.deckBBox.h, 4800, 'Deck length must be 4.80m instead of 4.88m');
  assert.equal(bom.boards.packSize, 1, 'Supreme P5 is sold individually rather than packs of 3');
  assert.equal(bom.boards.purchased, 44);
  assert.equal(bom.boards.unitPrice, 5.99);
  assert.equal(bom.boards.cost, Number((44 * 5.99).toFixed(2)));
});

test('3. Diagonal 3D Projection Test (1200,1200,0 -> 1800,1200,1200)', () => {
  const strut = {
    id: 'test-strut',
    name: 'Test Strut',
    x1: 1200,
    y1: 1200,
    z1: 0,
    x2: 1800,
    y2: 1200,
    z2: 1200,
    width: 47,
    depth: 75,
    gangNailRadius: 0,
  };

  const atBeamPlane = sliceDiagonalAtZ(strut, 279);
  const atDeckTop = sliceDiagonalAtZ(strut, 297);

  assert.ok(atBeamPlane, 'Must intersect Z = 279 mm');
  assert.ok(atDeckTop, 'Must intersect Z = 297 mm');
  assert.ok(Math.abs(atBeamPlane.shift.dx - 139.5) < 1e-6, `Expected +139.5mm shift, got ${atBeamPlane.shift.dx}`);
  assert.ok(Math.abs(atDeckTop.shift.dx - 148.5) < 1e-6, `Expected +148.5mm shift, got ${atDeckTop.shift.dx}`);
  assert.ok(Math.abs(atBeamPlane.center.x - 1339.5) < 1e-6);
  assert.ok(Math.abs(atDeckTop.center.x - 1348.5) < 1e-6);

  const proj = computeDiagonalProjections(strut, 279, 18, 10);
  assert.ok(proj.notchPolygon.length >= 4);
  assert.ok(polygonArea(proj.notchPolygon) > polygonArea(proj.deckFootprint));
});

test('4. Unboxed Skylight Frustum Test (Laylight outside deck, offset roof pane clips frustum & triggers kerb)', () => {
  const project = cloneProject(CLEAN_BASELINE_48X36);
  project.loft.widthX = 6000;
  project.loft.ridgePos = 3000;
  project.loft.eavesHeight = 400;
  project.loft.pitchDeg = 38;
  project.system.safetyKerbEnabled = true;

  // Ceiling laylight cleanly outside deck (deck x is 600..4200, laid boards up to 4010)
  project.skylight = {
    enabled: true,
    laylight: { enabled: true, x: 4250, y: 2000, w: 750, h: 1100, trimmerWidth: 47 },
    // Roof pane shifted westward on the roof slope so daylight cone clips the laid deck boards
    roofPane: { x: 1850, y: 2050, w: 750, h: 1000 },
  };

  const solution = solveProject(project);

  // Zero structural errors because laylight is outside the deck polygon
  assert.equal(solution.errors.length, 0, `Expected 0 structural errors, got: ${JSON.stringify(solution.errors)}`);

  // Daylight clipping warning must fire with positive clipped area
  const clipWarn = solution.warnings.find((w) => w.code === 'DAYLIGHT_CLIPPING');
  assert.ok(clipWarn, 'Expected DAYLIGHT_CLIPPING warning');
  assert.ok(solution.daylightClipping.clippedAreaMm2 > 0);
  assert.ok(solution.daylightClipping.occludedPct > 0);

  // Mandatory timber kerb generated on deck edge facing laylight
  assert.ok(solution.kerbs.length >= 1, 'Expected automatic Timber Kerb segment along facing deck edge');
  assert.equal(solution.kerbs[0].x1, 4200);
  assert.equal(solution.kerbs[0].heightMm, 120);

  // Disabling kerb must emit LAYLIGHT_KERB_REMINDER
  project.system.safetyKerbEnabled = false;
  const solNoKerb = solveProject(project);
  assert.ok(solNoKerb.warnings.some((w) => w.code === 'LAYLIGHT_KERB_REMINDER'));
});

test('5. Cut-Beam & Tight-End Support Test (Splitting 3.6m row around 1.0m x 1.0m exclusion + constrained-end Uni fallback)', () => {
  // Case A: Constrained end where joist at X=1200 sits 60mm from exclusion at X=1260 (< 130mm Tri half-width)
  const projA = cloneProject(CLEAN_BASELINE_48X36);
  projA.deckZones = [{ id: 'd1', x: 0, y: 0, w: 3600, h: 2400, enabled: true }];
  projA.exclusionZones = [{ id: 'ex1', x: 1260, y: 700, w: 1000, h: 1000, label: '1m Exclusion', enabled: true }];

  const solA = solveProject(projA);
  // Look at row around Y=1220 which cuts right through the exclusion zone
  const splitBeams = solA.beams.filter((b) => Math.abs(b.y - 1220) < 20);
  assert.equal(splitBeams.length, 2, 'Expected 2 trimmed beams flanking the 1m exclusion');

  for (const b of splitBeams) {
    // Every beam end must land exactly on a valid joist (zero cantilevered beam ends)
    assert.equal(b.x1, b.startJoist.x);
    assert.equal(b.x2, b.endJoist.x);
    assert.ok(b.x2 <= b.segEnd + 1e-3 && b.x1 >= b.segStart - 1e-3);
  }

  // At constrained end (x=1200, y=1220), Uni-Support must be used and Tri-Support placed on adjacent joist (x=600)
  const endUni = solA.supports.find(
    (s) => s.type === 'uni' && s.role === 'constrained-end' && Math.abs(s.x - 1200) < 5 && Math.abs(s.y - 1220) < 20
  );
  const backupTri = solA.supports.find(
    (s) => s.type === 'tri' && Math.abs(s.x - 600) < 5 && Math.abs(s.y - 1220) < 20
  );
  assert.ok(endUni, 'Expected constrained-end Uni-Support fallback at X=1200');
  assert.ok(backupTri, 'Expected Tri-Support verified on adjacent joist X=600');

  // Case B: Exclusion at X=1150..2150 forces a 600mm cut beam [0..600] + 1200mm beam [2400..3600]
  const projB = cloneProject(CLEAN_BASELINE_48X36);
  projB.deckZones = [{ id: 'd1', x: 0, y: 0, w: 3600, h: 2400, enabled: true }];
  projB.exclusionZones = [{ id: 'ex2', x: 1150, y: 700, w: 1000, h: 1000, label: '1m Exclusion', enabled: true }];
  const solB = solveProject(projB);
  const cutRowBeams = solB.beams.filter((b) => Math.abs(b.y - 1220) < 20);
  assert.equal(cutRowBeams.length, 2);
  assert.equal(cutRowBeams[0].length, 600);
  assert.equal(cutRowBeams[0].isCut, true);
  assert.equal(cutRowBeams[1].length, 1200);
  assert.equal(cutRowBeams[1].isCut, false);
});

test('6. Roof Profiles (Gable, Mono-Pitch, Hipped) & Joist Min Spec Validation', () => {
  const mono = { roofProfile: 'mono-pitch', ridgeAxis: 'y', widthX: 4000, lengthY: 5000, eavesHeight: 300, pitchDeg: 30, monoHighSide: 'max' };
  assert.ok(Math.abs(evaluateRoofHeight(mono, 0, 1000) - 300) < 1e-6);
  assert.ok(evaluateRoofHeight(mono, 4000, 1000) > 2500);

  const hipped = { roofProfile: 'hipped', ridgeAxis: 'y', widthX: 4000, lengthY: 6000, eavesHeight: 200, pitchDeg: 45, hipPitchDeg: 45 };
  assert.ok(Math.abs(evaluateRoofHeight(hipped, 2000, 3000) - 2200) < 1e-6);
  assert.ok(Math.abs(evaluateRoofHeight(hipped, 2000, 500) - 700) < 1e-6);

  // Sub-spec joist width < 32 mm triggers hard error
  const badJoistProj = cloneProject(CLEAN_BASELINE_48X36);
  badJoistProj.joists.width = 25;
  const badSol = solveProject(badJoistProj);
  assert.ok(badSol.errors.some((e) => e.code === 'SUPPORT_ON_VOID'));
});

test('7. Loft Hatch Hinge Check, Starter Preset Integrity & W-Truss L-Shape', () => {
  const starter = cloneProject(MY_LOFT_STARTER);
  const starterSol = solveProject(starter);
  assert.equal(starterSol.errors.length, 0, `Starter preset should have 0 hard errors: ${JSON.stringify(starterSol.errors)}`);
  assert.ok(starterSol.boards.some((b) => b.isNotched), 'Starter preset should demonstrate notched boards');
  assert.ok(starterSol.kerbs.length > 0, 'Starter preset should include safety kerb along laylight');

  // Moving hatch hinge off Cross-Beam triggers MISSING_LADDER_HINGE_BEAM
  const brokenHatch = cloneProject(MY_LOFT_STARTER);
  brokenHatch.hatch.y = 320; // top hinge at 1000mm (away from rows at 800 and 1410)
  const brokenSol = solveProject(brokenHatch);
  assert.ok(brokenSol.errors.some((e) => e.code === 'MISSING_LADDER_HINGE_BEAM'));

  // Auto grid optimizer suggests an offset that aligns with hatch hinge / minimizes cuts
  const opt = suggestOptimalGridOffset(brokenHatch);
  assert.equal(typeof opt.gridOffsetY, 'number');

  // Clean Baseline must pass with 0 errors and 0 warnings
  const cleanSol = solveProject(cloneProject(CLEAN_BASELINE_48X36));
  assert.equal(cleanSol.errors.length, 0);
  assert.equal(cleanSol.warnings.length, 0);

  // W-Truss L-shape preset runs cleanly with 0 hard errors and places heavy-traffic Uni-Supports
  const wTruss = cloneProject(W_TRUSS_L_SHAPE);
  const wSol = solveProject(wTruss);
  assert.equal(wSol.errors.length, 0, `Expected 0 errors on W-Truss preset: ${JSON.stringify(wSol.errors)}`);
  assert.ok(wSol.expandedDiagonals.length >= 16);
  assert.ok(wSol.supports.some((s) => s.role === 'heavy-traffic'));
});

test('8. 400mm Joists, FFD Cut-Beam Offcut Reuse & P4 Moisture Rating Advisory', () => {
  const proj400 = cloneProject(CLEAN_BASELINE_48X36);
  proj400.joists.spacing = 400;
  proj400.deckZones[0].x = 800; // align deck edge to 400mm joist grid
  const sol400 = solveProject(proj400);
  assert.equal(sol400.errors.length, 0);
  // Each 1200mm Cross-Beam on 400mm joists skips 2 intermediate joists (e.g. 1200 and 1600)
  assert.equal(sol400.beams[0].length, 1200);
  assert.equal(sol400.beams[0].skippedJoists.length, 2);

  // FFD offcut packing: two 550mm cuts pack into 1 x 1200mm stock beam with 97mm remaining (3mm kerf)
  const ffdBins = packCutBeamsFFD(
    [
      { id: 'C1', rowId: 'R-1', length: 550 },
      { id: 'C2', rowId: 'R-2', length: 550 },
    ],
    1200,
    3
  );
  assert.equal(ffdBins.length, 1);
  assert.equal(ffdBins[0].remaining, 97);

  // Starter preset with P4 near skylight triggers MOISTURE_RATING_P4 advisory
  const starter = cloneProject(MY_LOFT_STARTER);
  const starterSol = solveProject(starter);
  assert.ok(starterSol.warnings.some((w) => w.code === 'MOISTURE_RATING_P4'));

  // Switching starter to Supreme P5 clears moisture advisory
  starter.system.boardType = 'supreme_p5';
  const p5Sol = solveProject(starter);
  assert.ok(!p5Sol.warnings.some((w) => w.code === 'MOISTURE_RATING_P4'));
});

test('9. Gable+Hip Roof Profile, Ridge Info & 3-Edge Eaves Ventilation', () => {
  const loft = {
    widthX: 7200,
    lengthY: 6000,
    roofProfile: 'gable-hip',
    ridgeAxis: 'x',
    ridgePos: 3000,
    hipEnd: 'max',
    pitchDeg: 45,
    hipPitchDeg: 45,
    eavesHeight: 200,
    eavesVentMargin: 450,
  };

  // Gable end at X=0 has full ridge height; hipped end at X=7200 slopes down
  assert.ok(Math.abs(evaluateRoofHeight(loft, 0, 3000) - 3200) < 1e-6);
  assert.ok(Math.abs(evaluateRoofHeight(loft, 6000, 3000) - 1400) < 1e-6);

  const ridgeInfo = getRoofRidgeInfo(loft);
  assert.deepEqual(ridgeInfo.gableEnds, ['x-min']);
  assert.deepEqual(ridgeInfo.hipEnds, ['x-max']);
  assert.equal(ridgeInfo.hipLines.length, 2);
  assert.ok(ridgeInfo.ridgeSegment.x1 === 0 && ridgeInfo.ridgeSegment.x2 === 4200);

  // 3 eaves ventilation strips (Y=min, Y=max, X=max), NO eaves strip on X=0 brick gable wall
  const eaves = getEavesExclusionRects(loft);
  assert.equal(eaves.length, 3);
  assert.ok(!eaves.some((r) => r.id === 'eaves-x-min'));
  assert.ok(eaves.some((r) => r.id === 'eaves-x-max'));
});

test('10. Collar-Tie Headroom Cap, Elevated Pipe Blocking & Vertical Riser Board Notching', () => {
  const proj = cloneProject(CLEAN_BASELINE_48X36);
  proj.loft.collarTieEnabled = true;
  proj.loft.collarTieHeight = 2000;

  // Evaluate effective height capped at collarTieHeight
  assert.equal(evaluateEffectiveCeilingHeight(proj.loft, 2400, 2400), 2000);
  const stdSol = solveProject(proj);
  const collarWarn = stdSol.warnings.find((w) => w.code === 'COLLAR_TIE_HEADROOM');
  assert.ok(collarWarn, 'Expected COLLAR_TIE_HEADROOM warning on 279mm Standard (clear 1703mm < 1820mm)');
  assert.equal(stdSol.headroomStats.collarClearanceMm, 1703);

  // Switching to Compact 159mm gains +120mm headroom (1823mm >= 1820mm) and clears warning
  proj.system.supportPreset = 'compact';
  proj.system.supportHeight = 159;
  const cmpSol = solveProject(proj);
  assert.equal(cmpSol.headroomStats.collarClearanceMm, 1823);
  assert.ok(!cmpSol.warnings.some((w) => w.code === 'COLLAR_TIE_HEADROOM'));

  // Small riser exclusion notches boards cleanly without error
  const riserProj = cloneProject(CLEAN_BASELINE_48X36);
  riserProj.exclusionZones.push({
    id: 'test-riser',
    kind: 'riser',
    label: 'Twin Risers',
    x: 2020,
    y: 1950,
    w: 180,
    h: 180,
    enabled: true,
  });
  const riserSol = solveProject(riserProj);
  assert.equal(riserSol.errors.length, 0);
  assert.ok(riserSol.boards.some((b) => b.notches.some((n) => n.strutId === 'test-riser')));

  // Elevated pipe with blocksBeams=true splits beam row & deck
  const pipeProj = cloneProject(CLEAN_BASELINE_48X36);
  pipeProj.services.push({
    id: 'high-pipe',
    type: 'pipe',
    label: 'High Pipe',
    x1: 2000,
    y1: 1100,
    x2: 2000,
    y2: 2500,
    radius: 60,
    blocksBeams: true,
    enabled: true,
  });
  const pipeSol = solveProject(pipeProj);
  assert.ok(pipeSol.deckExclusions.some((e) => e.id === 'svc-excl-high-pipe'));
});

test('11. MY_REAL_LOFT Video Preset Integrity & Removable Tank Stand', () => {
  const p = cloneProject(MY_REAL_LOFT);
  const sol = solveProject(p);

  assert.equal(sol.errors.length, 0, `Expected 0 errors on MY_REAL_LOFT, got: ${JSON.stringify(sol.errors)}`);
  assert.equal(p.loft.roofProfile, 'gable-hip');
  assert.equal(p.loft.ridgeAxis, 'x');
  assert.ok(sol.boards.some((b) => b.isNotched), 'Expected notched boards from struts and vertical pipes');
  assert.ok(
    sol.boards.some((b) => b.notches.some((n) => n.strutId === 'ex-vert-pipes')),
    'Expected board notch around vertical lagged pipes'
  );
  assert.ok(sol.kerbs.length >= 1, 'Expected laylight safety kerb');
  assert.ok(sol.warnings.some((w) => w.code === 'COLLAR_TIE_HEADROOM'));
  assert.ok(sol.warnings.some((w) => w.code === 'HATCH_STRUT_PROXIMITY'));

  // Removing old tank stand cleanly increases boarded area with 0 hard errors
  const pRemoved = cloneProject(MY_REAL_LOFT);
  pRemoved.exclusionZones.find((ez) => ez.id === 'ex-tank-stand').enabled = false;
  const solRemoved = solveProject(pRemoved);
  assert.equal(solRemoved.errors.length, 0);
  assert.ok(solRemoved.deckAreaM2 > sol.deckAreaM2);
});

test('12. Existing Flooring Zones Subtract Coverage, Reduce BOM & Handle Boundary Bearing Safely', () => {
  const projBase = cloneProject(CLEAN_BASELINE_48X36);
  const solBase = solveProject(projBase);
  const bomBase = computeBOM(projBase, solBase);

  // Case A: Joist-aligned existing flooring (600..1800 x 600..1820)
  const projA = cloneProject(CLEAN_BASELINE_48X36);
  projA.existingFloorZones = [
    {
      id: 'ef-1',
      name: 'Existing Boards Corner',
      x: 600,
      y: 600,
      w: 1200,
      h: 1220,
      heightMm: 22,
      enabled: true,
    },
  ];
  const solA = solveProject(projA);
  const bomA = computeBOM(projA, solA);

  assert.equal(solA.errors.length, 0, `Expected 0 errors, got: ${JSON.stringify(solA.errors)}`);
  assert.ok(solA.existingFloorAreaM2 > 1.4);
  assert.ok(solA.existingFloorSavedDeckM2 > 1.4);
  assert.ok(bomA.boards.laidCount < bomBase.boards.laidCount);
  assert.ok(bomA.crossBeams.placed < bomBase.crossBeams.placed);
  assert.ok(
    bomA.triSupports.required + bomA.uniSupports.required <
      bomBase.triSupports.required + bomBase.uniSupports.required
  );
  assert.ok(bomA.costing.total < bomBase.costing.total);
  assert.equal(bomA.existingFloor.count, 1);
  assert.ok(solA.warnings.some((w) => w.code === 'EXISTING_FLOOR_STEP_EDGE'));

  // Case B: Non-joist-aligned existing edge within 150 mm (600..1900 ends 100 mm past joist 1800) with rip-to-edge
  const projB = cloneProject(CLEAN_BASELINE_48X36);
  projB.system.boardEdgeMode = 'rip-to-edge';
  projB.existingFloorZones = [
    {
      id: 'ef-2',
      name: 'Arbitrary Planks',
      x: 600,
      y: 600,
      w: 1300,
      h: 1220,
      heightMm: 22,
      enabled: true,
    },
  ];
  const solB = solveProject(projB);
  assert.equal(solB.errors.length, 0, `Expected 0 errors with enclosing joist support, got: ${JSON.stringify(solB.errors)}`);
  assert.ok(solB.warnings.some((w) => w.code === 'EXISTING_FLOOR_BOUNDARY_SUPPORT'));

  // Case C: Flush existing floor height clears step-transition advisory
  const projC = cloneProject(projA);
  projC.existingFloorZones[0].heightMm = solA.deckTop;
  const solC = solveProject(projC);
  assert.ok(!solC.warnings.some((w) => w.code === 'EXISTING_FLOOR_STEP_EDGE'));
});

test('13. Per-Slot Board Merging, L-Shape Corner Notches & Thin-Plank Avoidance', () => {
  const pAvoid = cloneProject(MY_REAL_LOFT);
  pAvoid.system.avoidThinPlanks = true;
  const solAvoid = solveProject(pAvoid);

  assert.equal(solAvoid.errors.length, 0);
  assert.ok(
    solAvoid.boards.length < 35,
    `Expected clean merged boards (< 35), got ${solAvoid.boards.length}`
  );
  assert.ok(solAvoid.skippedThinPlanks.length > 0, 'Expected narrow/short slivers to be avoided');
  assert.ok(
    solAvoid.boards.some((b) => b.notches.some((n) => n.isCornerCutout)),
    'Expected L-shaped corner cutout board around chimney'
  );

  // Turning avoidThinPlanks off exposes the thin strips and raises THIN_CUT_PLANK warning
  const pKeep = cloneProject(MY_REAL_LOFT);
  pKeep.system.avoidThinPlanks = false;
  const solKeep = solveProject(pKeep);
  assert.equal(solKeep.errors.length, 0);
  assert.ok(solKeep.thinPlanks.length > 0);
  assert.ok(solKeep.warnings.some((w) => w.code === 'THIN_CUT_PLANK'));
});

test('14. Snap-to-Planks, Snap-to-Joists & Optimal Board Offset X', () => {
  // Clean 4.8m width on Supreme P5 (320mm boards): snapDeckZoneToPlanks trims 4200x2450 -> 4160x2400 with 0 errors & 0 thin planks
  const cleanP5 = cloneProject(CLEAN_BASELINE_48X36);
  cleanP5.loft.widthX = 7200;
  cleanP5.loft.ridgePos = 3600;
  cleanP5.system.boardType = 'supreme_p5';
  cleanP5.system.boardEdgeMode = 'rip-to-edge';
  cleanP5.system.avoidThinPlanks = false;
  cleanP5.deckZones = [{ id: 'd-snap', x: 600, y: 600, w: 4200, h: 2450, enabled: true }];
  const solBefore = solveProject(cleanP5);
  const snappedDeck = snapDeckZoneToPlanks(cleanP5.deckZones[0], cleanP5, solBefore);
  assert.equal(snappedDeck.w, 4160);
  assert.equal(snappedDeck.h, 2400);

  Object.assign(cleanP5.deckZones[0], snappedDeck);
  const solAfter = solveProject(cleanP5);
  assert.equal(solAfter.errors.length, 0, `Expected 0 errors after deck snap, got: ${JSON.stringify(solAfter.errors)}`);
  assert.equal(solAfter.thinPlanks.length, 0, 'Expected 0 thin planks after snapping to whole plank widths');

  // snapExistingFloorZone works cleanly in both 'joist' and 'plank' modes
  const real = cloneProject(MY_REAL_LOFT);
  const solReal = solveProject(real);
  const efRaw = { x: 1260, y: 1850, w: 1120, h: 1180 };
  const efJoist = snapExistingFloorZone(efRaw, real, solReal, 'joist');
  assert.equal(efJoist.x, 1200);
  assert.equal(efJoist.w, 1200);
  assert.equal(efJoist.y, 1800);
  assert.equal(efJoist.h, 1200);

  const efPlank = snapExistingFloorZone({ x: 1500, y: 1850, w: 980, h: 1180 }, real, solReal, 'plank');
  assert.equal((efPlank.x - solReal.boardStartX) % 320, 0);
  assert.equal(efPlank.w % 320, 0);
  assert.equal(efPlank.h % 600, 0);

  // suggestOptimalBoardOffsetX reduces thin cut planks on MY_REAL_LOFT
  const pOpt = cloneProject(MY_REAL_LOFT);
  pOpt.system.avoidThinPlanks = false;
  const solZero = solveProject(pOpt);
  const optX = suggestOptimalBoardOffsetX(pOpt);
  assert.ok(optX.boardOffsetX > 0);
  pOpt.grid.boardOffsetX = optX.boardOffsetX;
  const solOpt = solveProject(pOpt);
  assert.ok(solOpt.thinPlanks.length < solZero.thinPlanks.length);
});

test('15. Split Whole Planks vs Cut Planks Counts, Stock Sheets, Costs & Workshop Sheet', () => {
  // Case A: Clean Baseline (all uncut full sheets)
  const clean = cloneProject(CLEAN_BASELINE_48X36);
  const solClean = solveProject(clean);
  const bomClean = computeBOM(clean, solClean);

  assert.equal(bomClean.boards.splitPlankCounts, true);
  assert.equal(bomClean.boards.wholePlanksCount, bomClean.boards.laidCount);
  assert.equal(bomClean.boards.cutPlanksCount, 0);
  assert.equal(bomClean.boards.cutStockSheets, 0);
  assert.equal(bomClean.boards.wholeCost, bomClean.boards.cost);
  assert.equal(bomClean.boards.cutCost, 0);

  // Case B: MY_REAL_LOFT (mix of whole drop-in planks and cut/notched planks)
  const real = cloneProject(MY_REAL_LOFT);
  const solReal = solveProject(real);
  const bomReal = computeBOM(real, solReal);

  assert.ok(bomReal.boards.wholePlanksCount > 0);
  assert.ok(bomReal.boards.cutPlanksCount > 0);
  assert.equal(
    bomReal.boards.wholePlanksCount + bomReal.boards.cutPlanksCount,
    bomReal.boards.laidCount
  );
  assert.equal(
    bomReal.boards.wholeStockSheets + bomReal.boards.cutStockSheets,
    bomReal.boards.netSheetsNeeded
  );
  assert.equal(
    Number((bomReal.boards.wholeCost + bomReal.boards.cutCost).toFixed(2)),
    bomReal.boards.cost
  );
  const cb = bomReal.boards.cutBreakdown;
  assert.equal(
    cb.rippedOnly + cb.shortenedOnly + cb.rippedAndShortened + cb.notchedOnly,
    bomReal.boards.cutPlanksCount
  );

  // Workshop Sheet shows separate rows when enabled, single row when toggled off
  const htmlSplit = buildWorkshopSheetHTML(real, solReal, bomReal);
  assert.ok(htmlSplit.includes('Whole Planks'));
  assert.ok(htmlSplit.includes('Cut / Notched Planks'));

  real.system.splitPlankCounts = false;
  const bomCombined = computeBOM(real, solReal);
  assert.equal(bomCombined.boards.splitPlankCounts, false);
  const htmlCombined = buildWorkshopSheetHTML(real, solReal, bomCombined);
  assert.ok(!htmlCombined.includes('Whole Planks (Uncut'));
});

test('16. Full-Plank (W × L) Deck Creation, Multi-Zone Phase-Lock & Full-Plank Snapping', () => {
  // 1. Supreme P5 (320 x 1200): 4 x 2 full planks => 1280 x 2400 with 8 whole planks, 0 cut planks, 0 errors
  const p5 = cloneProject(CLEAN_BASELINE_48X36);
  p5.loft.widthX = 7200;
  p5.loft.ridgePos = 3600;
  p5.loft.lengthY = 6400;
  p5.system.boardType = 'supreme_p5';
  p5.system.boardEdgeMode = 'whole-boards';
  p5.deckZones = [];
  const zP5 = createFullPlankDeckZone(p5, null, { planksW: 4, planksL: 2, x: 1200, y: 1200 });
  assert.equal(zP5.w, 1280);
  assert.equal(zP5.h, 2400);
  p5.deckZones.push(zP5);
  const solP5 = solveProject(p5);
  const bomP5 = computeBOM(p5, solP5);
  assert.equal(solP5.errors.length, 0, `Expected 0 errors on P5 full-plank deck: ${JSON.stringify(solP5.errors)}`);
  assert.equal(bomP5.boards.wholePlanksCount, 8);
  assert.equal(bomP5.boards.cutPlanksCount, 0);

  // 2. Auto-place second P5 full-plank deck zone (3 x 2): phase-locked, non-overlapping, 14 whole planks, 0 cut/thin planks
  const zP5b = createFullPlankDeckZone(p5, solP5, { planksW: 3, planksL: 2 });
  assert.equal(zP5b.w, 960);
  assert.equal(zP5b.h, 2400);
  assert.equal((zP5b.x - solP5.boardStartX) % 320, 0);
  assert.equal((zP5b.y - solP5.boardStartY) % 1200, 0);
  const overlapX = Math.max(0, Math.min(zP5.x + zP5.w, zP5b.x + zP5b.w) - Math.max(zP5.x, zP5b.x));
  const overlapY = Math.max(0, Math.min(zP5.y + zP5.h, zP5b.y + zP5b.h) - Math.max(zP5.y, zP5b.y));
  assert.equal(overlapX * overlapY, 0, 'Expected auto-placed second deck zone not to overlap first');

  p5.deckZones.push(zP5b);
  const solP5Multi = solveProject(p5);
  const bomP5Multi = computeBOM(p5, solP5Multi);
  assert.equal(solP5Multi.errors.length, 0, `Expected 0 errors on multi-zone full planks: ${JSON.stringify(solP5Multi.errors)}`);
  assert.equal(solP5Multi.thinPlanks.length, 0);
  assert.equal(bomP5Multi.boards.cutPlanksCount, 0);
  assert.equal(bomP5Multi.boards.wholePlanksCount, 14);

  // 3. Superior P4 (310 x 1220): 5 x 2 full planks => 1550 x 2440 even with alignLengthToBoardModule=true
  const p4 = cloneProject(CLEAN_BASELINE_48X36);
  p4.loft.widthX = 7200;
  p4.loft.ridgePos = 3600;
  p4.loft.lengthY = 6400;
  p4.system.boardType = 'superior_p4';
  p4.system.alignLengthToBoardModule = true;
  p4.deckZones = [];
  const zP4 = createFullPlankDeckZone(p4, null, { planksW: 5, planksL: 2, x: 1200, y: 1200 });
  assert.equal(zP4.w, 1550);
  assert.equal(zP4.h, 2440);
  p4.deckZones.push(zP4);
  const solP4 = solveProject(p4);
  const bomP4 = computeBOM(p4, solP4);
  assert.equal(solP4.errors.length, 0, `Expected 0 errors on P4 full-plank deck: ${JSON.stringify(solP4.errors)}`);
  assert.equal(bomP4.boards.wholePlanksCount, 10);
  assert.equal(bomP4.boards.cutPlanksCount, 0);

  // 4. snapDeckZoneToPlanks fullLength=true vs fullLength=false on P5 and P4
  const oddZone = { id: 'odd', x: 1200, y: 1200, w: 1700, h: 1900, enabled: true };
  const sP5Full = snapDeckZoneToPlanks(oddZone, p5, solP5, { fullLength: true });
  assert.equal(sP5Full.w, 1600);
  assert.equal(sP5Full.h, 2400);

  const sP5Half = snapDeckZoneToPlanks(oddZone, p5, solP5, { fullLength: false });
  assert.equal(sP5Half.w, 1600);
  assert.equal(sP5Half.h, 1800);

  const sP4Full = snapDeckZoneToPlanks(oddZone, p4, solP4, { fullLength: true });
  assert.equal(sP4Full.w, 1550);
  assert.equal(sP4Full.h, 2440);

  // 5. snapExistingFloorZone in 'full-plank' mode snaps X to 320 and Y to 1200 on P5
  const efFull = snapExistingFloorZone(
    { x: 1510, y: 1300, w: 630, h: 1180 },
    p5,
    solP5,
    'full-plank'
  );
  assert.equal((efFull.x - solP5.boardStartX) % 320, 0);
  assert.equal(efFull.w % 320, 0);
  assert.equal((efFull.y - solP5.boardStartY) % 1200, 0);
  assert.equal(efFull.h % 1200, 0);
});
