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

const A4_LANDSCAPE_W = 841.89; // pt
const A4_LANDSCAPE_H = 595.28; // pt
const PAGE_MARGIN_PT = 18;
const SECTION_GAP_PT = 8;
const MAX_WEBKIT_CANVAS_AREA = 12_000_000; // safe margin below WebKit's 16.7M px ceiling
const MAX_DETAIL_COLS_PER_PDF_CHUNK = 7; // .caa-detail-table: 1 Parameter col + 7 channels (+ Total)
const MAX_REGULAR_COLS_PER_PDF_CHUNK = 9; // regular report-table: 1 Name col + 9 metric cols

/**
 * Compute column index chunks for ANY wide `.report-table` (both transposed `.caa-detail-table`
 * and wide horizontal tables like 16-column Compressor Details) so every PDF chunk repeats
 * column 0 (row title / compressor name) and never clips right-side columns.
 * Returns `null` if the table already fits on one A4 Landscape page without splitting.
 */
function buildColumnChunksForTable(sectionEl) {
  const table = sectionEl.querySelector('table.report-table');
  if (!table) return null;
  const headerRow = table.querySelector('thead tr');
  if (!headerRow) return null;

  const isDetailTable = table.classList.contains('caa-detail-table');
  const maxPerChunk = isDetailTable ? MAX_DETAIL_COLS_PER_PDF_CHUNK : MAX_REGULAR_COLS_PER_PDF_CHUNK;
  const totalCols = headerRow.children.length;
  const dataColCount = totalCols - 1;

  // Fits on a single A4 Landscape page if within limit (allowing +1 so Total isn't orphaned)
  if (dataColCount <= maxPerChunk + 1) return null;

  const chunks = [];
  for (let start = 1; start < totalCols; start += maxPerChunk) {
    const end = Math.min(totalCols - 1, start + maxPerChunk - 1);
    const cols = [];
    for (let c = start; c <= end; c++) cols.push(c);
    chunks.push(cols);
  }

  // Avoid a lone 1-column orphan chunk (e.g. only Total or only CO2) by merging into previous chunk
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
function buildPdfFromPlacedPages(pages) {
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
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4_LANDSCAPE_W.toFixed(2)} ${A4_LANDSCAPE_H.toFixed(2)}] ` +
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

async function captureSectionCanvas(sectionEl, colChunkSpec = null) {
  // Measure inner table width too (since .report-table-wrapper has overflow-x: auto,
  // sectionEl.scrollWidth alone doesn't include overflowed table columns).
  const innerTable = sectionEl.querySelector('table.report-table');
  const innerTableW = innerTable ? innerTable.scrollWidth + 48 : 0;
  const baseW = colChunkSpec
    ? Math.max(sectionEl.offsetWidth, 1120)
    : Math.max(sectionEl.scrollWidth, sectionEl.offsetWidth, innerTableW, 900);
  const scrollH = Math.max(sectionEl.scrollHeight, sectionEl.offsetHeight, 40);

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
    width: baseW + 2,
    ...(colChunkSpec ? {} : { height: scrollH }),
    windowWidth: baseW + 64,
    windowHeight: scrollH + 200,
    ignoreElements: (el) => Boolean(
      el.classList && (
        el.classList.contains('export-pdf-btn') ||
        el.classList.contains('report-view-toggle') ||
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
          width: 26px !important;
          height: 26px !important;
          border-radius: 4px !important;
          flex-shrink: 0 !important;
        }
        .metric-icon-wrap svg {
          width: 14px !important;
          height: 14px !important;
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

        /* Crisp square-cornered cards with tight padding */
        .table-card, .chart-card {
          background: #ffffff !important;
          border: 1px solid #94a3b8 !important;
          border-radius: 0 !important;
          padding: 8px 10px !important;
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

        /* Side-by-side charts keeping native SVG viewBox aspect ratio */
        .charts-row {
          display: flex !important;
          flex-direction: row !important;
          flex-wrap: nowrap !important;
          gap: 10px !important;
          box-sizing: border-box !important;
        }
        .charts-row .chart-card {
          min-width: 0 !important;
          overflow: hidden !important;
        }
      `;
      clonedDoc.head.appendChild(style);
      clonedEl.style.opacity = '1';
      clonedEl.style.transform = 'none';
      clonedEl.style.background = '#ffffff';
      clonedEl.style.boxSizing = 'border-box';
      clonedEl.style.width = `${baseW}px`;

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
 */
export async function exportReportToPdf(element, filenamePrefix = 'S4A_Analysis_Report') {
  const isTauri = Boolean(TauriSutoAPI.isAvailable && TauriSutoAPI.isAvailable());

  if (!isTauri) {
    window.print();
    return { saved: true, method: 'browser-print' };
  }

  if (!element) {
    throw new Error('Report container not found for PDF export.');
  }

  // Collect visible direct child sections so each card stays well below WebKit's canvas limit
  const childSections = Array.from(element.children).filter((child) => {
    if (child.classList && child.classList.contains('print-only')) return false;
    const rect = child.getBoundingClientRect();
    return rect.height > 2 && rect.width > 2;
  });
  const sections = childSections.length > 0 ? childSections : [element];

  const usableW = A4_LANDSCAPE_W - PAGE_MARGIN_PT * 2;
  const usableH = A4_LANDSCAPE_H - PAGE_MARGIN_PT * 2;

  const pages = [{ items: [], usedH: 0 }];

  // Expand ALL wide `.report-table` sections into column-chunked capture tasks
  const captureTasks = [];
  for (const sec of sections) {
    const chunks = buildColumnChunksForTable(sec);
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
    const canvas = await captureSectionCanvas(task.sec, task.colChunkSpec);
    if (!canvas || canvas.width === 0 || canvas.height === 0) continue;

    // Fit section width to A4 Landscape usable width
    const pxPerPt = canvas.width / usableW;
    const totalDrawH = canvas.height / pxPerPt;

    if (totalDrawH <= usableH) {
      let curPage = pages[pages.length - 1];
      const gap = curPage.items.length > 0 ? SECTION_GAP_PT : 0;
      if (curPage.usedH + gap + totalDrawH > usableH && curPage.items.length > 0) {
        curPage = { items: [], usedH: 0 };
        pages.push(curPage);
      }
      const nextGap = curPage.items.length > 0 ? SECTION_GAP_PT : 0;
      const topOffsetPt = curPage.usedH + nextGap;
      const yPt = A4_LANDSCAPE_H - PAGE_MARGIN_PT - topOffsetPt - totalDrawH;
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
      // Single ultra-tall table: start on a fresh page and slice cleanly
      if (pages[pages.length - 1].items.length > 0) {
        pages.push({ items: [], usedH: 0 });
      }
      const slicePx = Math.max(1, Math.floor(usableH * pxPerPt));
      for (let offY = 0; offY < canvas.height; offY += slicePx) {
        if (offY > 0) pages.push({ items: [], usedH: 0 });
        const curPage = pages[pages.length - 1];
        const hPx = Math.min(slicePx, canvas.height - offY);
        const drawH = hPx / pxPerPt;
        const yPt = A4_LANDSCAPE_H - PAGE_MARGIN_PT - drawH;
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

  const pdfBytes = buildPdfFromPlacedPages(nonEmptyPages);

  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const filename = `${filenamePrefix}_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.pdf`;

  const savedPath = await TauriSutoAPI.saveBinaryFile(filename, pdfBytes);
  return { saved: Boolean(savedPath), path: savedPath, method: 'tauri-pdf' };
}
