/**
 * reportPdfExport.js
 *
 * Cross-platform report PDF export helper:
 *  - In Tauri desktop (macOS WKWebView ignores `window.print()`), captures each
 *    report section/card individually via `html2canvas` (staying well below
 *    WebKit's 16.7M px canvas limit and avoiding mid-row page splits), applies
 *    high-contrast print styling on the clone, packs sections onto A4 Landscape
 *    pages, and saves a standards-compliant PDF 1.4 via `TauriSutoAPI.saveBinaryFile()`.
 *  - In standard web browsers, uses `window.print()`.
 */

import html2canvas from 'html2canvas';
import TauriSutoAPI from '../api/TauriSutoAPI';

const A4_SHORT_PT = 595.28; // pt
const A4_LONG_PT = 841.89;  // pt
const PAGE_MARGIN_PT = 18;
const SECTION_GAP_PT = 8;
const MAX_WEBKIT_CANVAS_AREA = 12_000_000; // safe margin below WebKit's 16.7M px ceiling

function getPageGeometry(orientation = 'landscape') {
  const isPortrait = orientation === 'portrait';
  return {
    isPortrait,
    pageW: isPortrait ? A4_SHORT_PT : A4_LONG_PT,
    pageH: isPortrait ? A4_LONG_PT : A4_SHORT_PT,
    maxDetailCols: isPortrait ? 4 : 7,
    maxRegularCols: isPortrait ? 5 : 9,
    chunkBaseW: isPortrait ? 780 : 1120,
  };
}

/**
 * Compute column index chunks for ANY wide `.report-table` (both transposed `.caa-detail-table`
 * and wide horizontal tables like 16-column Compressor Details) so every PDF chunk repeats
 * column 0 (row title / compressor name) and never clips right-side columns.
 * Returns `null` if the table already fits on one page without splitting.
 */
function buildColumnChunksForTable(sectionEl, geom) {
  const table = sectionEl.querySelector('table.report-table');
  if (!table) return null;
  const headerRow = table.querySelector('thead tr');
  if (!headerRow) return null;

  const isDetailTable = table.classList.contains('caa-detail-table');
  const maxPerChunk = isDetailTable ? geom.maxDetailCols : geom.maxRegularCols;
  const totalCols = headerRow.children.length;
  const dataColCount = totalCols - 1;

  if (dataColCount <= maxPerChunk + 1) return null;

  const chunks = [];
  for (let start = 1; start < totalCols; start += maxPerChunk) {
    const end = Math.min(totalCols - 1, start + maxPerChunk - 1);
    const cols = [];
    for (let c = start; c <= end; c++) cols.push(c);
    chunks.push(cols);
  }

  if (chunks.length >= 2 && chunks[chunks.length - 1].length === 1) {
    const lastCol = chunks.pop()[0];
    chunks[chunks.length - 1].push(lastCol);
  }

  return chunks;
}

function dataUrlToUint8Array(dataUrl) {
  const b64 = dataUrl.split(',')[1] || '';
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

/**
 * Assemble a valid multi-page PDF 1.4 file from an array of pages,
 * where each page holds one or more placed JPEG images:
 * `pages = [{ items: [{ jpegBytes, imgW, imgH, xPt, yPt, drawW, drawH }] }]`
 */
function buildPdfFromPlacedPages(pages, pageW, pageH) {
  const encoder = new TextEncoder();
  const chunks = [];
  const offsets = [0];
  let bytePos = 0;

  const pushBytes = (u8) => {
    chunks.push(u8);
    bytePos += u8.length;
  };
  const pushStr = (s) => pushBytes(encoder.encode(s));

  pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

  // Pre-assign object IDs: 1 = Catalog, 2 = Pages, then per page: [imgIds..., contentId, pageId]
  let nextObjId = 3;
  const pagePlans = pages.map((page) => {
    const imgObjs = page.items.map((item, idx) => ({
      id: nextObjId++,
      name: `/Im${idx}`,
      ...item,
    }));
    const contentId = nextObjId++;
    const pageId = nextObjId++;
    return { imgObjs, contentId, pageId };
  });

  // Obj 1: Catalog
  offsets[1] = bytePos;
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // Obj 2: Pages
  offsets[2] = bytePos;
  pushStr(
    `2 0 obj\n<< /Type /Pages /Kids [${pagePlans.map((p) => `${p.pageId} 0 R`).join(' ')}] /Count ${pagePlans.length} >>\nendobj\n`
  );

  for (const plan of pagePlans) {
    let contentCmds = '';
    const xObjRefs = [];

    for (const img of plan.imgObjs) {
      offsets[img.id] = bytePos;
      pushStr(
        `${img.id} 0 obj\n` +
        `<< /Type /XObject /Subtype /Image /Width ${img.imgW} /Height ${img.imgH} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.jpegBytes.length} >>\nstream\n`
      );
      pushBytes(img.jpegBytes);
      pushStr('\nendstream\nendobj\n');

      xObjRefs.push(`${img.name} ${img.id} 0 R`);
      contentCmds += `q\n${img.drawW.toFixed(2)} 0 0 ${img.drawH.toFixed(2)} ${img.xPt.toFixed(2)} ${img.yPt.toFixed(2)} cm\n${img.name} Do\nQ\n`;
    }

    const contentBytes = encoder.encode(contentCmds);
    offsets[plan.contentId] = bytePos;
    pushStr(`${plan.contentId} 0 obj\n<< /Length ${contentBytes.length} >>\nstream\n`);
    pushBytes(contentBytes);
    pushStr('\nendstream\nendobj\n');

    offsets[plan.pageId] = bytePos;
    pushStr(
      `${plan.pageId} 0 obj\n` +
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)}] ` +
      `/Resources << /XObject << ${xObjRefs.join(' ')} >> >> /Contents ${plan.contentId} 0 R >>\nendobj\n`
    );
  }

  const totalObjs = nextObjId - 1;
  const xrefPos = bytePos;
  pushStr(`xref\n0 ${totalObjs + 1}\n0000000000 65535 f \n`);
  for (let id = 1; id <= totalObjs; id++) {
    pushStr(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`);

  const out = new Uint8Array(bytePos);
  let cursor = 0;
  for (const c of chunks) {
    out.set(c, cursor);
    cursor += c.length;
  }
  return out;
}

/**
 * Render a standalone `.chart-card` (title + single `<svg viewBox>`) directly onto a 2x DPI canvas
 * via XMLSerializer + Image. Avoids html2canvas SVG/height clipping completely and guarantees
 * all 4 borders and 100% of the chart (Pie/Donut/Bar) render crisply at exact aspect ratio.
 */
async function captureChartCardCanvas(cardEl, geom) {
  const svgEl = cardEl.querySelector('svg[viewBox]');
  if (!svgEl) return null;

  const vb = (svgEl.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  if (vb.length !== 4 || !(vb[2] > 0) || !(vb[3] > 0)) return null;

  const titleText = cardEl.querySelector('.card-title')?.textContent?.trim() || '';
  const cssW = geom.isPortrait ? geom.chunkBaseW : 1120;
  const padX = 14;
  const padTop = 12;
  const titleH = titleText ? 22 : 0;
  const padBottom = 12;

  const maxSvgW = cssW - padX * 2;
  const maxSvgH = geom.isPortrait ? 250 : 300;
  const scaleToFit = Math.min(maxSvgW / vb[2], maxSvgH / vb[3]);
  const drawSvgW = Math.round(vb[2] * scaleToFit);
  const drawSvgH = Math.round(vb[3] * scaleToFit);

  const svgClone = svgEl.cloneNode(true);
  svgClone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  svgClone.setAttribute('width', String(drawSvgW));
  svgClone.setAttribute('height', String(drawSvgH));
  svgClone.removeAttribute('style');

  const svgStr = new XMLSerializer().serializeToString(svgClone);
  const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgStr)}`;

  const img = await new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = (err) => reject(err);
    image.src = dataUrl;
  });

  const cssH = padTop + titleH + drawSvgH + padBottom;
  const dpr = 2;
  const canvas = document.createElement('canvas');
  canvas.width = cssW * dpr;
  canvas.height = cssH * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);

  // Crisp white background & 4-sided engineering border
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, cssW, cssH);
  ctx.strokeStyle = '#94a3b8';
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, cssW - 1, cssH - 1);

  if (titleText) {
    ctx.fillStyle = '#0f172a';
    ctx.font = '800 13px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(titleText, padX, padTop);
  }

  const svgX = Math.round((cssW - drawSvgW) / 2);
  const svgY = padTop + titleH;
  ctx.drawImage(img, svgX, svgY, drawSvgW, drawSvgH);

  return canvas;
}

async function captureSectionCanvas(sectionEl, geom, colChunkSpec = null, forcedSize = null) {
  const innerTable = sectionEl.querySelector('table.report-table');
  const innerTableW = innerTable ? innerTable.scrollWidth + 48 : 0;
  const baseW = forcedSize?.width
    ? forcedSize.width
    : (colChunkSpec
      ? Math.max(geom.isPortrait ? geom.chunkBaseW : sectionEl.offsetWidth, geom.chunkBaseW)
      : (geom.isPortrait
        ? Math.max(geom.chunkBaseW, Math.min(sectionEl.offsetWidth, 860))
        : Math.max(sectionEl.scrollWidth, sectionEl.offsetWidth, innerTableW, 900)));
  const scrollH = forcedSize?.height
    ? forcedSize.height
    : Math.max(sectionEl.scrollHeight, sectionEl.offsetHeight, 40);

  // Clamp scale so WebKit never exceeds its 16.7M px canvas backing-store ceiling
  let scale = 2;
  if (baseW * scrollH * scale * scale > MAX_WEBKIT_CANVAS_AREA) {
    scale = Math.max(1, Math.sqrt(MAX_WEBKIT_CANVAS_AREA / (baseW * scrollH)));
  }

  return html2canvas(sectionEl, {
    scale,
    backgroundColor: '#ffffff',
    useCORS: true,
    logging: false,
    scrollX: 0,
    scrollY: 0,
    width: forcedSize?.width ? baseW : baseW + 2,
    ...(forcedSize?.height ? { height: scrollH } : {}),
    windowWidth: baseW + 64,
    windowHeight: Math.max(scrollH + 400, 1200),
    ignoreElements: (el) => Boolean(
      el.classList && (
        el.classList.contains('report-header-actions') ||
        el.classList.contains('export-pdf-btn') ||
        el.classList.contains('report-view-toggle') ||
        el.classList.contains('pagination-controls') ||
        el.classList.contains('trend-graph-preview-card') ||
        el.classList.contains('print-only')
      )
    ),
    onclone: (clonedDoc, clonedEl) => {
      // Inject crisp, compact engineering-audit PDF styling into the cloned document
      const style = clonedDoc.createElement('style');
      style.textContent = `
        * { animation: none !important; transition: none !important; box-shadow: none !important; }
        .report-header { margin-bottom: 4px !important; }
        .report-main-title { font-size: 16px !important; color: #0f172a !important; }
        .report-subtitle { font-size: 10px !important; color: #334155 !important; }

        /* Force all 4 KPI metric cards onto a single compact horizontal row */
        .metrics-grid {
          display: grid !important;
          grid-template-columns: repeat(4, minmax(0, 1fr)) !important;
          gap: 8px !important;
          margin: 0 !important;
        }
        .metric-card {
          background: #ffffff !important;
          border: 1px solid #94a3b8 !important;
          border-radius: 0 !important;
          padding: 6px 10px !important;
          gap: 8px !important;
          min-width: 0 !important;
          color: #0f172a !important;
        }
        .metric-icon-wrap {
          width: 24px !important;
          height: 24px !important;
          min-width: 24px !important;
          padding: 0 !important;
          border-radius: 4px !important;
          display: flex !important;
          align-items: center !important;
          justify-content: center !important;
          box-sizing: border-box !important;
          overflow: visible !important;
          flex-shrink: 0 !important;
        }
        .metric-icon-wrap svg {
          width: 13px !important;
          height: 13px !important;
          display: block !important;
          flex-shrink: 0 !important;
        }
        .metric-label {
          font-size: 9.5px !important;
          color: #334155 !important;
          line-height: 1.2 !important;
        }
        .metric-value {
          font-size: 13px !important;
          font-weight: 800 !important;
          color: #0f172a !important;
          line-height: 1.25 !important;
        }

        /* Crisp square-cornered cards: charts keep card border; tables use only the table's own single outer border */
        .chart-card {
          background: #ffffff !important;
          border: 1px solid #94a3b8 !important;
          border-radius: 0 !important;
          padding: 8px 10px !important;
          margin: 0 !important;
          box-sizing: border-box !important;
          color: #0f172a !important;
        }
        .table-card {
          background: #ffffff !important;
          border: none !important;
          border-radius: 0 !important;
          padding: 2px 0 !important;
          margin: 0 !important;
          box-sizing: border-box !important;
          color: #0f172a !important;
        }
        .card-title {
          font-size: 11.5px !important;
          font-weight: 800 !important;
          margin: 0 0 6px 0 !important;
          color: #0f172a !important;
        }
        .comparison-legend-bar {
          padding: 4px 8px !important;
          margin-bottom: 6px !important;
          font-size: 9.5px !important;
          border-radius: 0 !important;
        }

        /* Compact engineering tables */
        .report-table-wrapper { overflow: visible !important; width: 100% !important; padding-bottom: 0 !important; }
        .report-table {
          width: 100% !important;
          table-layout: auto !important;
          border-collapse: collapse !important;
          border: 1px solid #94a3b8 !important;
          font-size: 10px !important;
          line-height: 1.25 !important;
        }
        .report-table th {
          background: #e2e8f0 !important;
          color: #0f172a !important;
          border: 1px solid #94a3b8 !important;
          font-weight: 800 !important;
          font-size: 9.5px !important;
          padding: 4px 6px !important;
          white-space: normal !important;
        }
        .report-table td {
          color: #0f172a !important;
          border: 1px solid #cbd5e1 !important;
          padding: 3.5px 6px !important;
          font-size: 10px !important;
        }
        .caa-detail-table th:first-child,
        .caa-detail-table td:first-child {
          min-width: 155px !important;
        }
        .caa-detail-table .caa-section-row td {
          background: #e2e8f0 !important;
          color: #0f172a !important;
          font-size: 9.5px !important;
          padding: 4px 6px !important;
        }
        .yx-secondary { color: #334155 !important; font-size: 9.5px !important; }

        /* Side-by-side in landscape, stacked in portrait for readable charts */
        .charts-row {
          display: flex !important;
          flex-direction: ${geom.isPortrait ? 'column' : 'row'} !important;
          flex-wrap: nowrap !important;
          gap: 10px !important;
          box-sizing: border-box !important;
        }
        .charts-row .chart-card {
          min-width: 0 !important;
          overflow: hidden !important;
        }
        .chart-card svg {
          max-width: 100% !important;
          display: block !important;
          margin: 0 auto !important;
        }
      `;
      clonedDoc.head.appendChild(style);
      clonedEl.style.opacity = '1';
      clonedEl.style.transform = 'none';
      clonedEl.style.background = '#ffffff';
      clonedEl.style.boxSizing = 'border-box';
      clonedEl.style.width = `${baseW}px`;
      if (forcedSize?.height) {
        clonedEl.style.height = `${forcedSize.height}px`;
        clonedEl.style.minHeight = `${forcedSize.height}px`;
      }

      // Explicitly shrink metric icon SVG attributes so html2canvas never clips 20x20 icons inside 24x24 badges
      clonedEl.querySelectorAll('.metric-icon-wrap svg').forEach((svg) => {
        svg.setAttribute('width', '13');
        svg.setAttribute('height', '13');
      });

      // Set exact viewBox-matched pixel dimensions on chart SVGs so html2canvas never clips or letterboxes them
      const chartSvgs = clonedEl.classList && clonedEl.classList.contains('chart-card')
        ? clonedEl.querySelectorAll('svg[viewBox]')
        : clonedEl.querySelectorAll('.chart-card svg[viewBox]');
      chartSvgs.forEach((svg) => {
        const vb = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
        if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
          const isSingleCard = clonedEl.classList && clonedEl.classList.contains('chart-card');
          const availW = isSingleCard
            ? Math.max(200, baseW - 24)
            : (svg.parentElement ? Math.max(200, svg.parentElement.clientWidth - 22) : baseW - 22);
          // Cap max rendered height to ~260px so standalone portrait charts stay crisp and well-proportioned
          const maxWByHeight = Math.round((260 * vb[2]) / vb[3]);
          const targetW = Math.min(availW, maxWByHeight);
          const targetH = Math.round((targetW * vb[3]) / vb[2]);
          svg.setAttribute('width', String(targetW));
          svg.setAttribute('height', String(targetH));
          svg.style.width = `${targetW}px`;
          svg.style.height = `${targetH}px`;
          svg.style.aspectRatio = 'auto';
        }
      });

      // If column-chunking a wide `.report-table`, keep col 0 + only the active chunk columns
      if (colChunkSpec) {
        const { cols, partIndex, totalParts } = colChunkSpec;
        const keepSet = new Set([0, ...cols]);
        const titleEl = clonedEl.querySelector('.card-title');
        if (titleEl) {
          titleEl.textContent = `${titleEl.textContent} (${partIndex + 1}/${totalParts})`;
        }
        const tableEl = clonedEl.querySelector('table.report-table');
        if (tableEl) {
          const rows = tableEl.querySelectorAll('tr');
          rows.forEach((tr) => {
            if (tr.classList.contains('caa-section-row')) {
              const td = tr.querySelector('td');
              if (td) td.colSpan = keepSet.size;
              return;
            }
            const cells = Array.from(tr.children);
            cells.forEach((cell, idx) => {
              if (!keepSet.has(idx)) {
                cell.remove();
              }
            });
          });
        }
      }
    },
  });
}

function canvasSliceToJpeg(srcCanvas, yStart, sliceH) {
  const sliceCanvas = document.createElement('canvas');
  sliceCanvas.width = srcCanvas.width;
  sliceCanvas.height = sliceH;
  const ctx = sliceCanvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, sliceCanvas.width, sliceCanvas.height);
  ctx.drawImage(srcCanvas, 0, yStart, srcCanvas.width, sliceH, 0, 0, srcCanvas.width, sliceH);
  const jpegDataUrl = sliceCanvas.toDataURL('image/jpeg', 0.96);
  return {
    jpegBytes: dataUrlToUint8Array(jpegDataUrl),
    imgW: sliceCanvas.width,
    imgH: sliceCanvas.height,
  };
}

/**
 * Export a report DOM container to PDF.
 * Uses native Save dialog in Tauri desktop, or `window.print()` in regular browsers.
 * @param {HTMLElement} element
 * @param {string} filenamePrefix
 * @param {{ orientation?: 'landscape' | 'portrait', coverElement?: HTMLElement | null, trendGraphCanvas?: HTMLCanvasElement | null }} options
 */
export async function exportReportToPdf(element, filenamePrefix = 'S4A_Analysis_Report', options = {}) {
  const orientation = options.orientation === 'portrait' ? 'portrait' : 'landscape';
  const { coverElement = null, trendGraphCanvas = null } = options;
  const geom = getPageGeometry(orientation);
  const isTauri = Boolean(TauriSutoAPI.isAvailable && TauriSutoAPI.isAvailable());

  if (!element) {
    throw new Error('Report container not found for PDF export.');
  }

  const childSections = Array.from(element.children).filter((child) => {
    if (
      child.classList &&
      (
        child.classList.contains('print-only') ||
        child.classList.contains('no-print') ||
        child.classList.contains('trend-graph-preview-card') ||
        child.classList.contains('atc-card')
      )
    ) {
      return false;
    }
    const rect = child.getBoundingClientRect();
    return rect.height > 2 && rect.width > 2;
  });
  const sections = childSections.length > 0 ? childSections : [element];

  const usableW = geom.pageW - PAGE_MARGIN_PT * 2;
  const usableH = geom.pageH - PAGE_MARGIN_PT * 2;

  const pages = [];

  // ── Page 1: Optional Audit Cover Page (fills full A4 usable page edge-to-edge) ──
  if (coverElement) {
    const coverW = geom.isPortrait ? 780 : 1120;
    const coverH = Math.round((coverW * usableH) / usableW);
    const coverCanvas = await captureSectionCanvas(coverElement, geom, null, { width: coverW, height: coverH });
    if (coverCanvas && coverCanvas.width > 0 && coverCanvas.height > 0) {
      const scale = Math.min(usableW / coverCanvas.width, usableH / coverCanvas.height);
      const drawW = coverCanvas.width * scale;
      const drawH = coverCanvas.height * scale;
      const xPt = (geom.pageW - drawW) / 2;
      const yPt = (geom.pageH - drawH) / 2;
      const { jpegBytes, imgW, imgH } = canvasSliceToJpeg(coverCanvas, 0, coverCanvas.height);
      pages.push({
        items: [{ jpegBytes, imgW, imgH, xPt, yPt, drawW, drawH }],
        usedH: drawH,
      });
    }
  }

  // ── Page 2: Optional Main Trend Graph Page (dedicated full page) ───────────
  if (trendGraphCanvas && trendGraphCanvas.width > 0 && trendGraphCanvas.height > 0) {
    const scale = Math.min(usableW / trendGraphCanvas.width, usableH / trendGraphCanvas.height);
    const drawW = trendGraphCanvas.width * scale;
    const drawH = trendGraphCanvas.height * scale;
    const xPt = (geom.pageW - drawW) / 2;
    const yPt = (geom.pageH - drawH) / 2;
    const { jpegBytes, imgW, imgH } = canvasSliceToJpeg(trendGraphCanvas, 0, trendGraphCanvas.height);
    pages.push({
      items: [{ jpegBytes, imgW, imgH, xPt, yPt, drawW, drawH }],
      usedH: drawH,
    });
  }

  // ── Page 3+: Statistics Tables & Charts ────────────────────────────────────
  pages.push({ items: [], usedH: 0 });

  const captureTasks = [];
  for (const sec of sections) {
    // In A4 Portrait, split multi-chart rows (Pie + Bar) into separate full-width stacked lines so each renders completely
    if (geom.isPortrait && sec.classList && sec.classList.contains('charts-row')) {
      const chartCards = Array.from(sec.children).filter((c) => c.classList && c.classList.contains('chart-card'));
      if (chartCards.length > 1) {
        chartCards.forEach((card) => captureTasks.push({ sec: card, colChunkSpec: null }));
        continue;
      }
    }
    const chunks = buildColumnChunksForTable(sec, geom);
    if (chunks) {
      chunks.forEach((cols, partIndex) => {
        captureTasks.push({
          sec,
          colChunkSpec: { cols, partIndex, totalParts: chunks.length },
        });
      });
    } else {
      captureTasks.push({ sec, colChunkSpec: null });
    }
  }

  for (const task of captureTasks) {
    let canvas = null;
    if (!task.colChunkSpec && task.sec.classList && task.sec.classList.contains('chart-card')) {
      try {
        canvas = await captureChartCardCanvas(task.sec, geom);
      } catch {
        canvas = null;
      }
    }
    if (!canvas) {
      canvas = await captureSectionCanvas(task.sec, geom, task.colChunkSpec);
    }
    if (!canvas || canvas.width === 0 || canvas.height === 0) continue;

    const pxPerPt = canvas.width / usableW;
    const totalDrawH = canvas.height / pxPerPt;

    if (totalDrawH <= usableH) {
      let curPage = pages[pages.length - 1];
      const isContinuedChunk = Boolean(task.colChunkSpec && task.colChunkSpec.partIndex > 0);
      const sectionGap = isContinuedChunk ? 3 : SECTION_GAP_PT;
      const gap = curPage.items.length > 0 ? sectionGap : 0;
      if (curPage.usedH + gap + totalDrawH > usableH && curPage.items.length > 0) {
        curPage = { items: [], usedH: 0 };
        pages.push(curPage);
      }
      const nextGap = curPage.items.length > 0 ? sectionGap : 0;
      const topOffsetPt = curPage.usedH + nextGap;
      const yPt = geom.pageH - PAGE_MARGIN_PT - topOffsetPt - totalDrawH;
      const { jpegBytes, imgW, imgH } = canvasSliceToJpeg(canvas, 0, canvas.height);

      curPage.items.push({
        jpegBytes,
        imgW,
        imgH,
        xPt: PAGE_MARGIN_PT,
        yPt,
        drawW: usableW,
        drawH: totalDrawH,
      });
      curPage.usedH = topOffsetPt + totalDrawH;
    } else {
      if (pages[pages.length - 1].items.length > 0) {
        pages.push({ items: [], usedH: 0 });
      }
      const slicePx = Math.max(1, Math.floor(usableH * pxPerPt));
      for (let offY = 0; offY < canvas.height; offY += slicePx) {
        if (offY > 0) pages.push({ items: [], usedH: 0 });
        const curPage = pages[pages.length - 1];
        const hPx = Math.min(slicePx, canvas.height - offY);
        const drawH = hPx / pxPerPt;
        const yPt = geom.pageH - PAGE_MARGIN_PT - drawH;
        const { jpegBytes, imgW, imgH } = canvasSliceToJpeg(canvas, offY, hPx);
        curPage.items.push({
          jpegBytes,
          imgW,
          imgH,
          xPt: PAGE_MARGIN_PT,
          yPt,
          drawW: usableW,
          drawH,
        });
        curPage.usedH = drawH;
      }
    }
  }

  const nonEmptyPages = pages.filter((p) => p.items.length > 0);
  if (nonEmptyPages.length === 0) {
    throw new Error('No printable report content found.');
  }

  const pdfBytes = buildPdfFromPlacedPages(nonEmptyPages, geom.pageW, geom.pageH);

  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const filename = `${filenamePrefix}_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.pdf`;

  if (isTauri) {
    const savedPath = await TauriSutoAPI.saveBinaryFile(filename, pdfBytes);
    return { saved: Boolean(savedPath), path: savedPath, method: 'tauri-pdf' };
  }

  // Browser Web Mode: download the identical multi-page A4 PDF directly as a Blob
  const blob = new Blob([pdfBytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  return { saved: true, path: filename, method: 'web-pdf-download' };
}
