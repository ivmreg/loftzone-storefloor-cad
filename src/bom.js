/**
 * Pure Headless Bill of Materials (BOM), Costing & Load Summary Calculator.
 * Zero DOM dependencies.
 */

import { clamp } from './geometry.js';

function roundMoney(v) {
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

/**
 * Computes exact stock board sheets required using 1D FFD packing for shortened/ripped boards,
 * and separates uncut whole planks from cut/notched planks.
 */
function calculateStockBoards(boards, boardSpec, kerfMm = 3) {
  const fullW = boardSpec.laidWidth;
  const fullL = boardSpec.length;

  let wholeCount = 0;
  let notchedOnlyCount = 0;
  let rippedOnlyCount = 0;
  let shortenedOnlyCount = 0;
  let rippedAndShortenedCount = 0;

  const lengthCuts = [];
  const widthRips = [];

  for (const b of boards) {
    if (!b.isRipped && !b.isShortened) {
      if (b.isNotched) {
        notchedOnlyCount += 1;
      } else {
        wholeCount += 1;
      }
    } else if (!b.isRipped && b.isShortened) {
      shortenedOnlyCount += 1;
      lengthCuts.push(b.h);
    } else {
      if (b.isShortened) {
        rippedAndShortenedCount += 1;
      } else {
        rippedOnlyCount += 1;
      }
      widthRips.push({ w: b.w, h: b.h });
    }
  }

  // 1D FFD along length for full-width shortened boards
  lengthCuts.sort((a, b) => b - a);
  const lengthBins = [];
  for (const h of lengthCuts) {
    let placed = false;
    for (const bin of lengthBins) {
      const need = h + (bin.pieces > 0 ? kerfMm : 0);
      if (bin.rem >= need - 1e-3) {
        bin.rem -= need;
        bin.pieces += 1;
        placed = true;
        break;
      }
    }
    if (!placed) {
      lengthBins.push({ rem: Math.max(0, fullL - h), pieces: 1 });
    }
  }

  // 1D FFD along width for ripped edge strips (each bin also tracks length capacity <= fullL)
  widthRips.sort((a, b) => b.w - a.w);
  const ripBins = [];
  for (const r of widthRips) {
    let placed = false;
    for (const bin of ripBins) {
      const needW = r.w + (bin.strips > 0 ? kerfMm : 0);
      if (bin.remW >= needW - 1e-3 && r.h <= fullL + 1e-3) {
        bin.remW -= needW;
        bin.strips += 1;
        placed = true;
        break;
      }
    }
    if (!placed) {
      ripBins.push({ remW: Math.max(0, fullW - r.w), strips: 1 });
    }
  }

  const cutCount = boards.length - wholeCount;
  const wholeStockSheets = wholeCount;
  const cutStockSheets = notchedOnlyCount + lengthBins.length + ripBins.length;
  const totalNetSheets = wholeStockSheets + cutStockSheets;
  const cutOffcutsReused = Math.max(0, cutCount - cutStockSheets);

  return {
    totalNetSheets,
    wholeCount,
    cutCount,
    wholeStockSheets,
    cutStockSheets,
    cutOffcutsReused,
    rippedOnlyCount,
    shortenedOnlyCount,
    rippedAndShortenedCount,
    notchedOnlyCount,
  };
}

/**
 * Generates full Bill of Materials, Costing, Cut Lists, and Structural Load Summary.
 */
export function computeBOM(project, solution) {
  const { config, boardSpec, beams, fullBeams, cutBeams, cutBins, supports, boards, kerbs } =
    solution;
  const prices = config.prices;
  const sys = project.system || {};
  const includeSpares = Boolean(sys.includeSpares);
  const spareSupportsCount = includeSpares ? Number(sys.spareSupports ?? 2) : 0;
  const spareBoardsCount = includeSpares ? Number(sys.spareBoards ?? 1) : 0;
  const includeBoards = sys.includeBoardsInBOM !== false;
  const splitPlankCounts = sys.splitPlankCounts !== false;

  // 1. Cross-Beams
  const crossBeamsPlaced = beams.length;
  const fullBeamsCount = fullBeams.length;
  const cutBeamsFromStock = cutBins.length;
  const crossBeamsPurchased = fullBeamsCount + cutBeamsFromStock;
  const offcutsReused = Math.max(0, cutBeams.length - cutBeamsFromStock);
  const crossBeamCost = roundMoney(crossBeamsPurchased * prices.crossBeam);

  // 2. Supports
  const triCount = supports.filter((s) => s.type === 'tri').length;
  const uniCount = supports.filter((s) => s.type === 'uni').length;
  const triSpares = includeSpares ? spareSupportsCount : 0;
  const uniSpares = includeSpares ? spareSupportsCount : 0;
  const triPurchased = triCount + triSpares;
  const uniPurchased = uniCount + uniSpares;
  const isCompact = solution.supportPreset === 'compact';

  const triUnitCost = isCompact ? prices.compactSupport : prices.triSupport;
  const uniUnitCost = isCompact ? prices.compactSupport : prices.uniSupport;
  const triCost = roundMoney(triPurchased * triUnitCost);
  const uniCost = roundMoney(uniPurchased * uniUnitCost);

  // 3. Boards
  const boardsLaid = boards.length;
  const stockInfo = calculateStockBoards(boards, boardSpec, config.crossBeam.sawKerfMm);
  const boardsNeededNet = stockInfo.totalNetSheets;
  const boardsTarget = includeBoards ? boardsNeededNet + (boardsLaid > 0 ? spareBoardsCount : 0) : 0;
  const packSize = boardSpec.packSize;
  const packsNeeded = boardsTarget > 0 ? Math.ceil(boardsTarget / packSize) : 0;
  const boardsPurchased = packsNeeded * packSize;
  const boardCost = roundMoney(packsNeeded * boardSpec.packPrice);
  const extraPackAndSpareSheets = includeBoards ? Math.max(0, boardsPurchased - boardsNeededNet) : 0;
  const wholeSheetsPurchased =
    includeBoards && boardsPurchased > 0
      ? stockInfo.cutStockSheets === 0
        ? boardsPurchased
        : Math.min(boardsPurchased, stockInfo.wholeStockSheets)
      : 0;
  const cutSheetsPurchased = includeBoards ? Math.max(0, boardsPurchased - wholeSheetsPurchased) : 0;
  const wholeCost =
    includeBoards && boardsPurchased > 0
      ? stockInfo.cutStockSheets === 0
        ? boardCost
        : roundMoney(Math.min(boardCost, wholeSheetsPurchased * boardSpec.unitPrice))
      : 0;
  const cutCost =
    includeBoards && boardsPurchased > 0 ? roundMoney(Math.max(0, boardCost - wholeCost)) : 0;

  const singleBoardLaidAreaM2 = (boardSpec.laidWidth * boardSpec.length) / 1e6;
  const netBoardedAreaM2 =
    Math.round((boards.reduce((acc, b) => acc + b.netAreaMm2, 0) / 1e6) * 1000) / 1000;
  const purchasedBoardAreaM2 = boardsPurchased * singleBoardLaidAreaM2;
  const wastePct =
    purchasedBoardAreaM2 > 0
      ? Math.max(0, Math.round(((purchasedBoardAreaM2 - netBoardedAreaM2) / purchasedBoardAreaM2) * 1000) / 10)
      : 0;

  // 4. Screws (4 x 40 mm wood screws, box of 200)
  const screwsPerBoard = clamp(
    Number(sys.screwsPerBoard ?? config.screws.defaultPerBoard),
    config.screws.minPerBoard,
    config.screws.maxPerBoard
  );
  const subframeScrews =
    triCount * config.screws.perTriSupport +
    crossBeamsPlaced * config.screws.perCrossBeam +
    uniCount * config.screws.perUniSupport;
  const boardScrews = includeBoards ? boardsLaid * screwsPerBoard : 0;
  const totalScrews = subframeScrews + boardScrews;
  const screwBoxes = totalScrews > 0 ? Math.ceil(totalScrews / config.screws.boxCount) : 0;
  const screwCost = roundMoney(screwBoxes * prices.screwBox200);

  // 5. Safety Kerb Timber
  const kerbLinearMm = kerbs.reduce((sum, k) => sum + k.lengthMm, 0);
  const kerbLinearM = Math.round((kerbLinearMm / 1000) * 100) / 100;
  const kerbCost = roundMoney(kerbLinearM * prices.kerbTimberPerM);

  // 6. Subtotal & Pallet Delivery
  const subtotalCost = roundMoney(
    crossBeamCost + triCost + uniCost + boardCost + screwCost + kerbCost
  );

  let shippingCost = 0;
  let palletsRequired = 0;
  let shippingMethod = 'No parts';
  if (boardsPurchased > 0) {
    palletsRequired = Math.ceil(boardsPurchased / boardSpec.maxBoardsPerPallet);
    shippingCost = roundMoney(palletsRequired * config.delivery.palletPrice);
    shippingMethod =
      palletsRequired === 1
        ? `UK Mainland Pallet (up to ${boardSpec.maxBoardsPerPallet} boards incl. subframe)`
        : `${palletsRequired}× UK Mainland Pallets (${boardsPurchased} boards)`;
  } else if (crossBeamsPurchased > 0 || triPurchased > 0 || uniPurchased > 0) {
    shippingCost = roundMoney(config.delivery.kitOnlyPrice);
    shippingMethod = 'Parcel Courier (subframe kits/parts only, no boards)';
  }

  const totalCost = roundMoney(subtotalCost + shippingCost);

  // 7. Cut List & Board Notch Schedule
  const beamCutList = cutBeams.map((b) => ({
    id: b.id,
    rowId: b.rowId,
    cutLengthMm: Math.round(b.length),
    y: Math.round(b.y),
    x1: Math.round(b.x1),
    x2: Math.round(b.x2),
  }));

  const boardCutSchedule = boards
    .filter((b) => b.isRipped || b.isShortened || b.isNotched)
    .map((b) => ({
      id: b.id,
      finishedW: Math.round(b.w),
      finishedH: Math.round(b.h),
      ripped: b.isRipped,
      shortened: b.isShortened,
      notchCount: b.notches.length,
      notchSummary: b.notches
        .map((n) => `${n.strutName} (${Math.round(n.bbox.w)}×${Math.round(n.bbox.h)} mm)`)
        .join('; '),
    }));

  // 8. Load & Weight Summary
  const boardsDeadWeightKg = roundMoney(boardsLaid * boardSpec.weightKg);
  const subframeWeightKg = isCompact
    ? roundMoney(
        crossBeamsPlaced * 1.0 + (triCount + uniCount) * config.supports.compactWeightKg
      )
    : roundMoney(
        crossBeamsPlaced * config.crossBeam.weightKg +
          triCount * config.supports.triWeightKg +
          uniCount * config.supports.uniWeightKg
      );
  const totalDeadLoadKg = roundMoney(boardsDeadWeightKg + subframeWeightKg);
  const effectiveAreaForLoadM2 = netBoardedAreaM2 > 0 ? netBoardedAreaM2 : solution.deckAreaM2;
  const maxStorageCapacityKg = roundMoney(
    effectiveAreaForLoadM2 * config.loads.maxContinuousKgPerM2
  );

  return {
    crossBeams: {
      placed: crossBeamsPlaced,
      fullCount: fullBeamsCount,
      cutSegments: cutBeams.length,
      cutStockNeeded: cutBeamsFromStock,
      offcutsReused,
      purchased: crossBeamsPurchased,
      unitPrice: prices.crossBeam,
      cost: crossBeamCost,
      cutList: beamCutList,
      offcutSchedule: cutBins,
    },
    triSupports: {
      required: triCount,
      spares: triSpares,
      purchased: triPurchased,
      unitPrice: triUnitCost,
      cost: triCost,
      label: isCompact ? 'Compact-Support (End/Joint)' : 'Tri-Support',
    },
    uniSupports: {
      required: uniCount,
      spares: uniSpares,
      purchased: uniPurchased,
      unitPrice: uniUnitCost,
      cost: uniCost,
      label: isCompact ? 'Compact-Support (Mid/Tight)' : 'Uni-Support',
    },
    boards: {
      spec: boardSpec,
      includeBoards,
      splitPlankCounts,
      laidCount: boardsLaid,
      wholePlanksCount: stockInfo.wholeCount,
      cutPlanksCount: stockInfo.cutCount,
      wholeStockSheets: stockInfo.wholeStockSheets,
      cutStockSheets: stockInfo.cutStockSheets,
      cutOffcutsReused: stockInfo.cutOffcutsReused,
      extraPackAndSpareSheets,
      netSheetsNeeded: boardsNeededNet,
      spares: boardsLaid > 0 ? spareBoardsCount : 0,
      packSize,
      packsNeeded,
      purchased: boardsPurchased,
      unitPrice: boardSpec.unitPrice,
      packPrice: boardSpec.packPrice,
      cost: boardCost,
      wholeCost,
      cutCost,
      cutBreakdown: {
        rippedOnly: stockInfo.rippedOnlyCount,
        shortenedOnly: stockInfo.shortenedOnlyCount,
        rippedAndShortened: stockInfo.rippedAndShortenedCount,
        notchedOnly: stockInfo.notchedOnlyCount,
      },
      netBoardedAreaM2,
      purchasedBoardAreaM2: roundMoney(purchasedBoardAreaM2),
      wastePct,
      skippedThinPlanksCount: (solution.skippedThinPlanks || []).length,
      thinPlanksCount: (solution.thinPlanks || []).length,
      cutAndNotchSchedule: boardCutSchedule,
    },
    existingFloor: {
      count: (solution.existingFloorZones || []).length,
      totalAreaM2: solution.existingFloorAreaM2 || 0,
      savedDeckAreaM2: solution.existingFloorSavedDeckM2 || 0,
    },
    screws: {
      subframeScrews,
      boardScrews,
      screwsPerBoard,
      totalScrews,
      boxCount: config.screws.boxCount,
      boxesNeeded: screwBoxes,
      unitPrice: prices.screwBox200,
      cost: screwCost,
    },
    kerb: {
      segmentsCount: kerbs.length,
      linearMm: kerbLinearMm,
      linearM: kerbLinearM,
      heightMm: kerbs[0]?.heightMm ?? sys.safetyKerbHeight ?? 120,
      unitPricePerM: prices.kerbTimberPerM,
      cost: kerbCost,
    },
    costing: {
      subtotal: subtotalCost,
      shipping: shippingCost,
      shippingMethod,
      palletsRequired,
      total: totalCost,
    },
    loads: {
      boardedAreaM2: effectiveAreaForLoadM2,
      boardsDeadWeightKg,
      subframeWeightKg,
      totalDeadLoadKg,
      maxStoragePerM2Kg: config.loads.maxContinuousKgPerM2,
      maxStorageCapacityKg,
      accessNote: config.loads.occasionalAccessText,
    },
  };
}
