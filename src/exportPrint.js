/**
 * Printable Workshop Sheet Generator (Self-Contained Vector SVG + HTML Print Layout).
 */

import { getRoofRidgeInfo } from './engine.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildWorkshopSVG(project, solution) {
  const loft = project.loft || {};
  const widthX = loft.widthX || 6000;
  const lengthY = loft.lengthY || 6400;
  const pad = 420;
  const vbW = widthX + pad * 2;
  const vbH = lengthY + pad * 2;
  const sy = (wy) => lengthY - wy; // Flip Y for SVG top-down

  const parts = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-pad} ${-pad} ${vbW} ${vbH}" style="width:100%;max-height:500px;background:#fff;border:1px solid #cbd5e1;">`
  );

  // Outer Loft Frame
  parts.push(
    `<rect x="0" y="0" width="${widthX}" height="${lengthY}" fill="#ffffff" stroke="#1e293b" stroke-width="18"/>`
  );

  // Ridge, Hip Lines & Brick Gable Wall Highlight
  const ridgeInfo = solution.roofRidgeInfo || getRoofRidgeInfo(loft);
  if (ridgeInfo.ridgeSegment) {
    const rs = ridgeInfo.ridgeSegment;
    parts.push(
      `<line x1="${rs.x1}" y1="${sy(rs.y1)}" x2="${rs.x2}" y2="${sy(rs.y2)}" stroke="#64748b" stroke-width="10" stroke-dasharray="40 25"/>`
    );
  }
  for (const hl of ridgeInfo.hipLines || []) {
    parts.push(
      `<line x1="${hl.x1}" y1="${sy(hl.y1)}" x2="${hl.x2}" y2="${sy(hl.y2)}" stroke="#64748b" stroke-width="8" stroke-dasharray="30 20"/>`
    );
  }
  for (const ge of ridgeInfo.gableEnds || []) {
    if (ge === 'x-min') {
      parts.push(`<line x1="0" y1="0" x2="0" y2="${lengthY}" stroke="#991b1b" stroke-width="28"/>`);
    } else if (ge === 'x-max') {
      parts.push(`<line x1="${widthX}" y1="0" x2="${widthX}" y2="${lengthY}" stroke="#991b1b" stroke-width="28"/>`);
    } else if (ge === 'y-min') {
      parts.push(`<line x1="0" y1="${sy(0)}" x2="${widthX}" y2="${sy(0)}" stroke="#991b1b" stroke-width="28"/>`);
    } else {
      parts.push(`<line x1="0" y1="${sy(lengthY)}" x2="${widthX}" y2="${sy(lengthY)}" stroke="#991b1b" stroke-width="28"/>`);
    }
  }

  // Eaves margin
  for (const er of solution.eavesRects || []) {
    parts.push(
      `<rect x="${er.x}" y="${sy(er.y + er.h)}" width="${er.w}" height="${er.h}" fill="#eff6ff" stroke="#93c5fd" stroke-width="6" stroke-dasharray="30 20"/>`
    );
  }

  // Joists
  for (const j of solution.joists || []) {
    for (const [s0, s1] of j.spans || []) {
      parts.push(
        `<rect x="${j.x - j.width * 0.5}" y="${sy(s1)}" width="${j.width}" height="${s1 - s0}" fill="rgba(180,131,75,0.28)" stroke="#92400e" stroke-width="4"/>`
      );
    }
  }

  // Existing Flooring Zones (excluded from new StoreFloor coverage)
  for (const ef of project.existingFloorZones || []) {
    if (ef.enabled === false) continue;
    parts.push(
      `<rect x="${ef.x}" y="${sy(ef.y + ef.h)}" width="${ef.w}" height="${ef.h}" fill="rgba(148,163,184,0.22)" stroke="#475569" stroke-width="10" stroke-dasharray="30 20"/>`
    );
    for (let px = ef.x + 150; px < ef.x + ef.w - 30; px += 150) {
      parts.push(
        `<line x1="${px}" y1="${sy(ef.y)}" x2="${px}" y2="${sy(ef.y + ef.h)}" stroke="rgba(71,85,105,0.28)" stroke-width="4"/>`
      );
    }
    parts.push(
      `<text x="${ef.x + ef.w * 0.5}" y="${sy(ef.y + ef.h * 0.5)}" font-size="68" font-family="sans-serif" font-weight="bold" fill="#334155" text-anchor="middle" dominant-baseline="middle">EXISTING FLOOR</text>`
    );
  }

  // Boards
  for (const b of solution.boards || []) {
    parts.push(
      `<rect x="${b.x}" y="${sy(b.y + b.h)}" width="${b.w}" height="${b.h}" fill="rgba(222,184,135,0.3)" stroke="#78350f" stroke-width="5"/>`
    );
    for (const n of b.notches || []) {
      const pts = n.polygon.map((p) => `${p.x.toFixed(1)},${sy(p.y).toFixed(1)}`).join(' ');
      parts.push(`<polygon points="${pts}" fill="#ffffff" stroke="#dc2626" stroke-width="8"/>`);
    }
    parts.push(
      `<text x="${b.x + b.w * 0.5}" y="${sy(b.y + b.h * 0.5)}" font-size="68" font-family="monospace" fill="#451a03" text-anchor="middle" dominant-baseline="middle">${escapeHtml(b.id)}</text>`
    );
  }

  // Cross-Beams
  const bw = solution.config.crossBeam.width;
  for (const bm of solution.beams || []) {
    parts.push(
      `<rect x="${bm.x1}" y="${sy(bm.y + bw * 0.5)}" width="${bm.length}" height="${bw}" fill="${
        bm.isCut ? 'rgba(217,119,6,0.3)' : 'rgba(37,99,235,0.22)'
      }" stroke="${bm.isCut ? '#b45309' : '#1d4ed8'}" stroke-width="7"/>`
    );
  }

  // Supports
  for (const s of solution.supports || []) {
    if (s.type === 'tri') {
      parts.push(`<circle cx="${s.x}" cy="${sy(s.y)}" r="34" fill="#2563eb" stroke="#fff" stroke-width="5"/>`);
    } else {
      parts.push(`<rect x="${s.x - 24}" y="${sy(s.y) - 24}" width="48" height="48" fill="#0d9488" stroke="#fff" stroke-width="5"/>`);
    }
  }

  // Kerbs
  for (const k of solution.kerbs || []) {
    parts.push(
      `<line x1="${k.x1}" y1="${sy(k.y1)}" x2="${k.x2}" y2="${sy(k.y2)}" stroke="#059669" stroke-width="28"/>`
    );
  }

  // Hatch
  if (project.hatch?.enabled !== false) {
    const ha = project.hatch;
    parts.push(
      `<rect x="${ha.x}" y="${sy(ha.y + ha.h)}" width="${ha.w}" height="${ha.h}" fill="#f1f5f9" stroke="#334155" stroke-width="12"/>`
    );
    parts.push(
      `<text x="${ha.x + ha.w * 0.5}" y="${sy(ha.y + ha.h * 0.5)}" font-size="85" font-family="sans-serif" font-weight="bold" fill="#1e293b" text-anchor="middle">HATCH</text>`
    );
  }

  // Skylight & Frustum
  if (project.skylight?.enabled !== false) {
    const lay = project.skylight.laylight;
    if (lay && lay.enabled !== false) {
      parts.push(
        `<rect x="${lay.x}" y="${sy(lay.y + lay.h)}" width="${lay.w}" height="${lay.h}" fill="rgba(239,68,68,0.16)" stroke="#dc2626" stroke-width="14"/>`
      );
      parts.push(
        `<text x="${lay.x + lay.w * 0.5}" y="${sy(lay.y + lay.h * 0.5)}" font-size="70" font-family="sans-serif" font-weight="bold" fill="#991b1b" text-anchor="middle">LAYLIGHT</text>`
      );
    }
    if (solution.skylightFrustum?.frustumSlicePoly?.length >= 3) {
      const pts = solution.skylightFrustum.frustumSlicePoly
        .map((p) => `${p.x.toFixed(1)},${sy(p.y).toFixed(1)}`)
        .join(' ');
      parts.push(
        `<polygon points="${pts}" fill="rgba(245,158,11,0.2)" stroke="#d97706" stroke-width="10" stroke-dasharray="40 25"/>`
      );
    }
  }

  // Fixed Obstacles / Exclusions
  for (const ez of project.exclusionZones || []) {
    if (ez.enabled === false) continue;
    const kind = ez.kind || 'exclusion';
    const fill =
      kind === 'chimney'
        ? 'rgba(180,83,9,0.22)'
        : kind === 'tank-stand'
          ? 'rgba(217,119,6,0.18)'
          : 'rgba(100,116,139,0.18)';
    const stroke = kind === 'chimney' ? '#9a3412' : kind === 'tank-stand' ? '#b45309' : '#475569';
    parts.push(
      `<rect x="${ez.x}" y="${sy(ez.y + ez.h)}" width="${ez.w}" height="${ez.h}" fill="${fill}" stroke="${stroke}" stroke-width="10"/>`
    );
    if (kind === 'riser') {
      const cy = sy(ez.y + ez.h * 0.5);
      const r = Math.max(18, Math.min(ez.w, ez.h) * 0.18);
      parts.push(`<circle cx="${ez.x + ez.w * 0.35}" cy="${cy}" r="${r}" fill="#94a3b8" stroke="#334155" stroke-width="6"/>`);
      parts.push(`<circle cx="${ez.x + ez.w * 0.65}" cy="${cy}" r="${r}" fill="#94a3b8" stroke="#334155" stroke-width="6"/>`);
    }
    const shortTag =
      kind === 'chimney' ? 'CHIMNEY' : kind === 'tank-stand' ? 'TANK STAND' : kind === 'riser' ? 'PIPES' : 'EXCL';
    parts.push(
      `<text x="${ez.x + ez.w * 0.5}" y="${sy(ez.y + ez.h * 0.5)}" font-size="60" font-family="sans-serif" font-weight="bold" fill="${stroke}" text-anchor="middle" dominant-baseline="middle">${shortTag}</text>`
    );
  }

  // Diagonals
  for (const dp of solution.diagonalProjections || []) {
    if (dp.notchPolygon.length >= 3) {
      const pts = dp.notchPolygon.map((p) => `${p.x.toFixed(1)},${sy(p.y).toFixed(1)}`).join(' ');
      parts.push(`<polygon points="${pts}" fill="rgba(220,38,38,0.22)" stroke="#dc2626" stroke-width="10"/>`);
    }
  }

  // Dimensions
  parts.push(
    `<text x="${widthX * 0.5}" y="${lengthY + 220}" font-size="110" font-family="monospace" font-weight="bold" fill="#0f172a" text-anchor="middle">Loft Width X: ${widthX} mm | Deck: ${Math.round(solution.deckBBox.w)} × ${Math.round(solution.deckBBox.h)} mm</text>`
  );
  parts.push(
    `<text x="-210" y="${lengthY * 0.5}" font-size="110" font-family="monospace" font-weight="bold" fill="#0f172a" text-anchor="middle" transform="rotate(-90 -210 ${lengthY * 0.5})">Loft Length Y: ${lengthY} mm</text>`
  );

  parts.push('</svg>');
  return parts.join('\n');
}

export function buildWorkshopSheetHTML(project, solution, bom) {
  const svg = buildWorkshopSVG(project, solution);

  const cutRows = bom.crossBeams.cutList
    .map(
      (c) =>
        `<tr><td>${escapeHtml(c.id)}</td><td>${escapeHtml(c.rowId)}</td><td>${c.cutLengthMm} mm</td><td>X: ${c.x1}–${c.x2}, Y: ${c.y}</td></tr>`
    )
    .join('');

  const binRows = bom.crossBeams.offcutSchedule
    .map(
      (b) =>
        `<tr><td>Stock #${b.stockIndex} (1200 mm)</td><td>${b.cuts
          .map((c) => `${escapeHtml(c.beamId)} (${c.length} mm)`)
          .join(', ')}</td><td>${b.remaining} mm</td></tr>`
    )
    .join('');

  const notchRows = bom.boards.cutAndNotchSchedule
    .map(
      (n) =>
        `<tr><td>${escapeHtml(n.id)}</td><td>${n.finishedW} × ${n.finishedH} mm</td><td>${
          n.ripped ? 'Rip ' : ''
        }${n.shortened ? 'Trim ' : ''}${n.notchCount > 0 ? `${n.notchCount} Notch` : ''}</td><td>${escapeHtml(
          n.notchSummary || 'Straight cut'
        )}</td></tr>`
    )
    .join('');

  const diagItems = [...solution.errors, ...solution.warnings]
    .map(
      (d) =>
        `<li><strong>[${d.severity.toUpperCase()}] ${escapeHtml(d.title)}:</strong> ${escapeHtml(d.detail)}</li>`
    )
    .join('');

  const collarMeta =
    solution.headroomStats?.collarClearanceMm != null
      ? ` | Collar Clear: <strong>${solution.headroomStats.collarClearanceMm} mm</strong>`
      : '';
  const existingMeta =
    bom.existingFloor?.totalAreaM2 > 0
      ? ` | Existing Floor: <strong>${bom.existingFloor.totalAreaM2.toFixed(2)} m²</strong> (excluded)`
      : '';
  const plankSplitMeta = bom.boards.splitPlankCounts
    ? ` | Planks: <strong>${bom.boards.wholePlanksCount} whole + ${bom.boards.cutPlanksCount} cut</strong>`
    : '';
  const wholeSheetsPurchased = bom.boards.includeBoards
    ? bom.boards.cutStockSheets === 0
      ? bom.boards.purchased
      : Math.min(bom.boards.purchased, bom.boards.wholeStockSheets)
    : 0;
  const cutSheetsPurchased = bom.boards.includeBoards
    ? Math.max(0, bom.boards.purchased - wholeSheetsPurchased)
    : bom.boards.cutStockSheets;
  const wholePrintQty = bom.boards.includeBoards
    ? bom.boards.wholePlanksCount === wholeSheetsPurchased
      ? String(bom.boards.wholePlanksCount)
      : `${bom.boards.wholePlanksCount} (${wholeSheetsPurchased} sht)`
    : `${bom.boards.wholePlanksCount} (0 buy)`;
  const boardPrintRows = bom.boards.splitPlankCounts
    ? `<tr><td>${escapeHtml(bom.boards.spec.shortName)} — Whole Planks (Uncut ${bom.boards.spec.length}×${bom.boards.spec.laidWidth} mm)</td><td class="num">${wholePrintQty}</td><td class="num">£${bom.boards.unitPrice.toFixed(2)}</td><td class="num">£${bom.boards.wholeCost.toFixed(2)}</td></tr>
           <tr><td>${escapeHtml(bom.boards.spec.shortName)} — Cut / Notched Planks (${bom.boards.cutPlanksCount} cut → ${bom.boards.cutStockSheets} stock${bom.boards.cutOffcutsReused > 0 ? `, ${bom.boards.cutOffcutsReused} offcuts reused` : ''}${bom.boards.cutStockSheets > 0 && bom.boards.extraPackAndSpareSheets > 0 ? ` + ${bom.boards.extraPackAndSpareSheets} pk/sp` : ''})</td><td class="num">${bom.boards.cutPlanksCount === cutSheetsPurchased ? bom.boards.cutPlanksCount : `${bom.boards.cutPlanksCount} (${cutSheetsPurchased} sht)`}</td><td class="num">£${bom.boards.unitPrice.toFixed(2)}</td><td class="num">£${bom.boards.cutCost.toFixed(2)}</td></tr>`
    : `<tr><td>${escapeHtml(bom.boards.spec.shortName)} (${bom.boards.packsNeeded} × pack of ${bom.boards.packSize}, ${bom.boards.wastePct}% waste)</td><td class="num">${bom.boards.purchased}</td><td class="num">£${bom.boards.unitPrice.toFixed(2)}</td><td class="num">£${bom.boards.cost.toFixed(2)}</td></tr>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>LoftZone StoreFloor Workshop Sheet — ${escapeHtml(project.name)}</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; margin: 24px; line-height: 1.4; font-size: 12px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  h2 { font-size: 14px; text-transform: uppercase; letter-spacing: 0.04em; border-bottom: 2px solid #0f172a; padding-bottom: 3px; margin: 18px 0 8px; }
  .meta { color: #475569; margin-bottom: 14px; font-size: 12px; }
  .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 10px; }
  th, td { border-bottom: 1px solid #cbd5e1; padding: 5px 6px; text-align: left; }
  th { background: #f8fafc; font-size: 11px; text-transform: uppercase; color: #475569; }
  .num { text-align: right; font-family: monospace; }
  .total td { border-top: 2px solid #0f172a; font-weight: 700; font-size: 13px; }
  .note-box { background: #eff6ff; border: 1px solid #bfdbfe; padding: 8px 10px; border-radius: 4px; margin-top: 8px; }
  @media print { body { margin: 10mm; } button.no-print { display: none; } }
</style>
</head>
<body>
  <button class="no-print" onclick="window.print()" style="float:right;padding:6px 14px;cursor:pointer;">Print / Save PDF</button>
  <h1>LoftZone StoreFloor Workshop &amp; Assembly Sheet</h1>
  <div class="meta">
    Project: <strong>${escapeHtml(project.name)}</strong> |
    System: <strong>${escapeHtml(solution.supportPreset)} (${solution.supportHeight} mm)</strong> |
    Deck Top: <strong>${solution.deckTop} mm</strong> |
    Board: <strong>${escapeHtml(bom.boards.spec.name)}</strong> |
    Boarded Area: <strong>${bom.loads.boardedAreaM2.toFixed(2)} m²</strong>${collarMeta}${existingMeta}${plankSplitMeta}
  </div>

  <h2>Dimensioned 2D Plan</h2>
  ${svg}

  <div class="grid-2">
    <div>
      <h2>Bill of Materials &amp; Costing</h2>
      <table>
        <thead><tr><th>Component</th><th class="num">Qty</th><th class="num">Unit</th><th class="num">Total</th></tr></thead>
        <tbody>
          <tr><td>1.2m Cross-Beams (${bom.crossBeams.placed} placed; ${bom.crossBeams.offcutsReused} offcuts reused)</td><td class="num">${bom.crossBeams.purchased}</td><td class="num">£${bom.crossBeams.unitPrice.toFixed(2)}</td><td class="num">£${bom.crossBeams.cost.toFixed(2)}</td></tr>
          <tr><td>${escapeHtml(bom.triSupports.label)}</td><td class="num">${bom.triSupports.purchased}</td><td class="num">£${bom.triSupports.unitPrice.toFixed(2)}</td><td class="num">£${bom.triSupports.cost.toFixed(2)}</td></tr>
          <tr><td>${escapeHtml(bom.uniSupports.label)}</td><td class="num">${bom.uniSupports.purchased}</td><td class="num">£${bom.uniSupports.unitPrice.toFixed(2)}</td><td class="num">£${bom.uniSupports.cost.toFixed(2)}</td></tr>
          ${boardPrintRows}
          <tr><td>4×40mm Wood Screws (${bom.screws.totalScrews} req: ${bom.screws.subframeScrews} subframe + ${bom.screws.boardScrews} board)</td><td class="num">${bom.screws.boxesNeeded} box</td><td class="num">£${bom.screws.unitPrice.toFixed(2)}</td><td class="num">£${bom.screws.cost.toFixed(2)}</td></tr>
          <tr><td>Safety Kerb Timber (${bom.kerb.heightMm}mm upstand)</td><td class="num">${bom.kerb.linearM.toFixed(2)} m</td><td class="num">£${bom.kerb.unitPricePerM.toFixed(2)}</td><td class="num">£${bom.kerb.cost.toFixed(2)}</td></tr>
          <tr><td>Subtotal</td><td></td><td></td><td class="num">£${bom.costing.subtotal.toFixed(2)}</td></tr>
          <tr><td>Delivery (${escapeHtml(bom.costing.shippingMethod)})</td><td></td><td></td><td class="num">£${bom.costing.shipping.toFixed(2)}</td></tr>
          <tr class="total"><td>Estimated Grand Total</td><td></td><td></td><td class="num">£${bom.costing.total.toFixed(2)}</td></tr>
        </tbody>
      </table>
      <div class="note-box">
        <strong>Structural Load Summary:</strong>
        Dead Load: ${bom.loads.totalDeadLoadKg.toFixed(1)} kg (Boards ${bom.loads.boardsDeadWeightKg.toFixed(1)} kg + Subframe ${bom.loads.subframeWeightKg.toFixed(1)} kg).<br/>
        Max Recommended Continuous Storage Capacity: <strong>${bom.loads.maxStorageCapacityKg.toFixed(0)} kg</strong> (25 kg/m² ${escapeHtml(bom.loads.accessNote)}).
      </div>
    </div>

    <div>
      <h2>Cross-Beam Cut List &amp; Offcut Packing</h2>
      ${
        cutRows
          ? `<table><thead><tr><th>Beam</th><th>Row</th><th>Cut Len</th><th>Location</th></tr></thead><tbody>${cutRows}</tbody></table>
             <table><thead><tr><th>Stock Beam</th><th>Cuts Packed</th><th>Offcut</th></tr></thead><tbody>${binRows}</tbody></table>`
          : '<p>All Cross-Beams are full 1200 mm uncut lengths.</p>'
      }
      <h2>Board Cut &amp; Diagonal Notch Schedule</h2>
      ${
        notchRows
          ? `<table><thead><tr><th>Board</th><th>Size</th><th>Op</th><th>Details</th></tr></thead><tbody>${notchRows}</tbody></table>`
          : '<p>All boards are full uncut sheets.</p>'
      }
    </div>
  </div>

  <h2>Diagnostics &amp; Assembly Checks</h2>
  ${diagItems ? `<ul>${diagItems}</ul>` : '<p>No structural errors or advisory warnings.</p>'}
</body>
</html>`;
}
