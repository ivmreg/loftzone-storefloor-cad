/**
 * Editable LoftZone StoreFloor Domain Constants & Engineering Rules.
 * All lengths are in millimetres (mm), weights in kilograms (kg), prices in GBP (£).
 */

export const DEFAULT_CONFIG = {
  supportPresets: {
    standard: {
      id: 'standard',
      label: 'StoreFloor Standard (279 mm)',
      supportHeight: 279,
      maxInsulationAboveJoist: 250,
    },
    compact: {
      id: 'compact',
      label: 'StoreFloor Compact (159 mm)',
      supportHeight: 159,
      maxInsulationAboveJoist: 100,
    },
    custom: {
      id: 'custom',
      label: 'Custom Support Height',
      supportHeight: 279,
      maxInsulationAboveJoist: 250,
    },
  },

  boards: {
    supreme_p5: {
      id: 'supreme_p5',
      name: 'Supreme (EN 312 P5)',
      shortName: 'Supreme P5',
      grade: 'P5',
      moistureResistant: true,
      length: 1200,
      rawWidth: 335,
      laidWidth: 320,
      thickness: 18,
      laidAreaM2: 0.384,
      beamSpacingY: 600,
      packSize: 1,
      unitPrice: 5.99,
      packPrice: 5.99,
      weightKg: 5.0,
      maxBoardsPerPallet: 150,
    },
    superior_p4: {
      id: 'superior_p4',
      name: 'Superior (EN 312 P4)',
      shortName: 'Superior P4',
      grade: 'P4',
      moistureResistant: false,
      length: 1220,
      rawWidth: 320,
      laidWidth: 310,
      thickness: 18,
      laidAreaM2: 0.3782,
      beamSpacingY: 610,
      packSize: 3,
      unitPrice: 4.99,
      packPrice: 14.97,
      weightKg: 5.0,
      maxBoardsPerPallet: 153,
    },
  },

  crossBeam: {
    length: 1200,
    width: 80,
    gaugeMm: 0.7,
    slideToleranceMm: 75,
    sawKerfMm: 3,
    minCutSegmentMm: 100,
    weightKg: 1.2,
    minBearingMm: 40,
  },

  supports: {
    triHalfWidthX: 35,
    triHalfLengthY: 130,
    triSlideHalfWidthX: 130,
    triWeightKg: 0.25,
    uniHalfWidthX: 35,
    uniHalfLengthY: 45,
    uniWeightKg: 0.1,
    compactWeightKg: 0.178,
  },

  joists: {
    minSoundWidthMm: 32,
    minSoundDepthMm: 50,
    defaultWidthMm: 47,
    defaultDepthMm: 100,
    defaultSpacingMm: 600,
  },

  screws: {
    boxCount: 200,
    perTriSupport: 2,
    perCrossBeam: 2,
    perUniSupport: 2,
    minPerBoard: 3,
    maxPerBoard: 6,
    defaultPerBoard: 4,
  },

  loads: {
    maxContinuousKgPerM2: 25,
    occasionalAccessText: '+ 1 person occasional access',
  },

  thresholds: {
    minAirGapMm: 25,
    lowHeadroomMm: 1200,
    maxCantileverMm: 50,
    diagonalNotchClearanceMm: 10,
    kerbProximityMm: 500,
    safetyKerbHeightDefault: 120,
    safetyKerbHeightMin: 100,
    safetyKerbHeightMax: 150,
    p4SkylightMoistureRadiusMm: 1500,
    endSlideClearanceMm: 150,
    hatchBeamToleranceMm: 55,
    minPlankWidthMm: 100,
    minPlankLengthMm: 120,
  },

  delivery: {
    palletPrice: 40.0,
    kitOnlyPrice: 12.0,
  },

  prices: {
    crossBeam: 5.45,
    triSupport: 4.59,
    uniSupport: 2.49,
    compactSupport: 4.29,
    screwBox200: 5.99,
    kerbTimberPerM: 3.5,
    supremeP5Board: 5.99,
    superiorP4Pack3: 14.97,
  },
};

export function mergeConfig(overrides = {}) {
  const prices = { ...DEFAULT_CONFIG.prices, ...(overrides.prices || {}) };
  const boards = {
    supreme_p5: {
      ...DEFAULT_CONFIG.boards.supreme_p5,
      unitPrice: prices.supremeP5Board,
      packPrice: prices.supremeP5Board,
      ...(overrides.boards?.supreme_p5 || {}),
    },
    superior_p4: {
      ...DEFAULT_CONFIG.boards.superior_p4,
      packPrice: prices.superiorP4Pack3,
      unitPrice: Number((prices.superiorP4Pack3 / 3).toFixed(4)),
      ...(overrides.boards?.superior_p4 || {}),
    },
  };
  return {
    ...DEFAULT_CONFIG,
    ...overrides,
    prices,
    boards,
    crossBeam: { ...DEFAULT_CONFIG.crossBeam, ...(overrides.crossBeam || {}) },
    supports: { ...DEFAULT_CONFIG.supports, ...(overrides.supports || {}) },
    joists: { ...DEFAULT_CONFIG.joists, ...(overrides.joists || {}) },
    screws: { ...DEFAULT_CONFIG.screws, ...(overrides.screws || {}) },
    loads: { ...DEFAULT_CONFIG.loads, ...(overrides.loads || {}) },
    thresholds: { ...DEFAULT_CONFIG.thresholds, ...(overrides.thresholds || {}) },
    delivery: { ...DEFAULT_CONFIG.delivery, ...(overrides.delivery || {}) },
  };
}
