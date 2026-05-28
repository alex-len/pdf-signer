'use strict';

/* ─────────────────────────────────────────────
   SETUP
───────────────────────────────────────────── */
pdfjsLib.GlobalWorkerOptions.workerSrc = './libs/pdf.worker.min.js';

/* ─────────────────────────────────────────────
   STATE
───────────────────────────────────────────── */
const state = {
  // PDF
  pdfBytes: null,       // Uint8Array — original file bytes
  pdfJsDoc: null,       // pdfjs PDFDocumentProxy
  currentPage: 1,
  totalPages: 0,
  scale: 1.5,
  pageWidthPt: 0,       // page width in PDF points
  pageHeightPt: 0,      // page height in PDF points

  // Signature library
  signatures: [],       // [{id,name,dataUrl,createdAt}]

  // Placements (scale-independent, stored in PDF points)
  // { id, sigId, dataUrl, page, x, y, w, h }  x,y=bottom-left in pts
  placements: [],

  // Interaction
  activeSigId: null,    // id of signature selected to place
  selectedPlId: null,   // id of placed signature currently selected

  // Original file name
  fileName: 'document',
};

/* ─────────────────────────────────────────────
   DOM REFS
───────────────────────────────────────────── */
const $ = id => document.getElementById(id);

const dom = {
  html:           document.documentElement,
  fileInput:      $('file-input'),
  btnLoadPdf:     $('btn-load-pdf'),
  btnLoadDrop:    $('btn-load-pdf-drop'),
  pageNav:        $('page-nav'),
  zoomControl:    $('zoom-control'),
  pageInfo:       $('page-info'),
  btnPrev:        $('btn-prev'),
  btnNext:        $('btn-next'),
  btnZoomIn:      $('btn-zoom-in'),
  btnZoomOut:     $('btn-zoom-out'),
  zoomLabel:      $('zoom-label'),
  btnDownload:    $('btn-download'),
  btnTheme:       $('btn-theme'),
  iconMoon:       $('icon-moon'),
  iconSun:        $('icon-sun'),

  dropZone:       $('drop-zone'),
  canvasWrapper:  $('canvas-wrapper'),
  canvasContainer:$('canvas-container'),
  pdfCanvas:      $('pdf-canvas'),
  overlay:        $('placement-overlay'),

  sigList:        $('sig-list'),
  sigEmpty:       $('sig-empty'),
  btnAddSig:      $('btn-add-sig'),

  modalBackdrop:  $('modal-backdrop'),
  modalClose:     $('modal-close'),
  btnCancelSig:   $('btn-cancel-sig'),
  btnSaveSig:     $('btn-save-sig'),
  sigNameInput:   $('sig-name-input'),

  drawCanvas:     $('draw-canvas'),
  btnClearDraw:   $('btn-clear-draw'),

  uploadDrop:     $('upload-drop'),
  uploadResult:   $('upload-result'),
  btnBrowseImg:   $('btn-browse-img'),
  imgFileInput:   $('img-file-input'),
  uploadPreview:  $('upload-preview'),
  lightenSlider:  $('lighten-slider'),
  lightenVal:     $('lighten-val'),
  thresholdSlider:$('threshold-slider'),
  thresholdVal:   $('threshold-val'),
  btnChangeImg:   $('btn-change-img'),

  sigTextInput:   $('sig-text-input'),
  fontOptions:    $('font-options'),
  textPreview:    $('text-preview'),
};

/* Ghost and hint */
const ghost = document.createElement('div');
ghost.className = 'cursor-ghost';
ghost.innerHTML = '<img>';
document.body.appendChild(ghost);

const hint = document.createElement('div');
hint.className = 'placing-hint';
hint.textContent = 'Click on the PDF to place — Esc to cancel';
document.body.appendChild(hint);

/* ─────────────────────────────────────────────
   SIGNATURE PAD
───────────────────────────────────────────── */
let sigPad = null;
let currentTab = 'draw';
let rawUploadedImg = null;        // original Image object from upload
let processedUploadCanvas = null; // bg-removed + trimmed canvas
let selectedFont = 'Caveat';

/* ─────────────────────────────────────────────
   UTILS
───────────────────────────────────────────── */
function uuid() {
  return crypto.randomUUID
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
        const r = Math.random() * 16 | 0;
        return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
      });
}

function loadSignatures() {
  try {
    return JSON.parse(localStorage.getItem('signature_library') || '[]');
  } catch { return []; }
}

function saveSignatures(arr) {
  localStorage.setItem('signature_library', JSON.stringify(arr));
}

/* ─────────────────────────────────────────────
   THEME
───────────────────────────────────────────── */
function applyTheme(dark) {
  dom.html.dataset.theme = dark ? 'dark' : 'light';
  dom.iconMoon.style.display = dark ? 'block' : 'none';
  dom.iconSun.style.display  = dark ? 'none'  : 'block';
  // Refresh text preview
  if (currentTab === 'text') renderTextPreview();
}

dom.btnTheme.addEventListener('click', () => {
  const isDark = dom.html.dataset.theme === 'dark';
  applyTheme(!isDark);
});

/* ─────────────────────────────────────────────
   PDF LOADING
───────────────────────────────────────────── */
async function loadPdf(file) {
  if (!file || file.type !== 'application/pdf') {
    alert('Please select a valid PDF file.');
    return;
  }

  const reader = new FileReader();
  reader.onload = async e => {
    state.pdfBytes = new Uint8Array(e.target.result);
    state.fileName = file.name.replace(/\.pdf$/i, '');
    state.currentPage = 1;
    state.placements = [];

    try {
      state.pdfJsDoc = await pdfjsLib.getDocument({ data: state.pdfBytes.slice() }).promise;
      state.totalPages = state.pdfJsDoc.numPages;

      dom.dropZone.hidden = true;
      dom.canvasWrapper.hidden = false;
      dom.pageNav.hidden = false;
      dom.zoomControl.hidden = false;
      dom.btnDownload.disabled = false;

      await renderPage(state.currentPage);
      updatePageNav();
    } catch (err) {
      console.error(err);
      alert('Failed to load PDF: ' + err.message);
    }
  };
  reader.readAsArrayBuffer(file);
}

async function renderPage(pageNum) {
  const page = await state.pdfJsDoc.getPage(pageNum);
  const viewport = page.getViewport({ scale: state.scale });

  state.pageWidthPt  = page.getViewport({ scale: 1 }).width;
  state.pageHeightPt = page.getViewport({ scale: 1 }).height;

  const canvas = dom.pdfCanvas;
  const ctx = canvas.getContext('2d');
  canvas.width  = viewport.width;
  canvas.height = viewport.height;

  // Overlay must match canvas exactly
  dom.overlay.style.width  = canvas.width  + 'px';
  dom.overlay.style.height = canvas.height + 'px';

  await page.render({ canvasContext: ctx, viewport }).promise;

  renderPlacements();
}

function updatePageNav() {
  dom.pageInfo.textContent = `${state.currentPage} / ${state.totalPages}`;
  dom.btnPrev.disabled = state.currentPage <= 1;
  dom.btnNext.disabled = state.currentPage >= state.totalPages;
  dom.zoomLabel.textContent = Math.round(state.scale * 100) + '%';
}

dom.btnPrev.addEventListener('click', async () => {
  if (state.currentPage > 1) {
    state.currentPage--;
    await renderPage(state.currentPage);
    updatePageNav();
  }
});

dom.btnNext.addEventListener('click', async () => {
  if (state.currentPage < state.totalPages) {
    state.currentPage++;
    await renderPage(state.currentPage);
    updatePageNav();
  }
});

const SCALE_STEPS = [0.75, 1.0, 1.25, 1.5, 2.0, 2.5, 3.0];

dom.btnZoomIn.addEventListener('click', async () => {
  const curr = SCALE_STEPS.indexOf(state.scale);
  if (curr < SCALE_STEPS.length - 1) {
    state.scale = SCALE_STEPS[curr + 1];
    await renderPage(state.currentPage);
    updatePageNav();
  }
});

dom.btnZoomOut.addEventListener('click', async () => {
  const curr = SCALE_STEPS.indexOf(state.scale);
  if (curr > 0) {
    state.scale = SCALE_STEPS[curr - 1];
    await renderPage(state.currentPage);
    updatePageNav();
  }
});

/* ─────────────────────────────────────────────
   DRAG & DROP — PDF
───────────────────────────────────────────── */
dom.dropZone.addEventListener('dragover', e => {
  e.preventDefault();
  dom.dropZone.classList.add('drag-over');
});
dom.dropZone.addEventListener('dragleave', () => dom.dropZone.classList.remove('drag-over'));
dom.dropZone.addEventListener('drop', e => {
  e.preventDefault();
  dom.dropZone.classList.remove('drag-over');
  const file = e.dataTransfer.files[0];
  if (file) loadPdf(file);
});

dom.pdfCanvas.closest('.pdf-area')?.addEventListener('dragover', e => e.preventDefault());

dom.btnLoadPdf.addEventListener('click', () => dom.fileInput.click());
dom.btnLoadDrop.addEventListener('click', () => dom.fileInput.click());
dom.fileInput.addEventListener('change', e => {
  if (e.target.files[0]) loadPdf(e.target.files[0]);
  e.target.value = '';
});

/* ─────────────────────────────────────────────
   SIGNATURE LIBRARY UI
───────────────────────────────────────────── */
function renderSigLibrary() {
  const sigs = state.signatures;
  dom.sigEmpty.style.display = sigs.length ? 'none' : 'flex';

  // Remove old items (keep sig-empty)
  [...dom.sigList.querySelectorAll('.sig-item')].forEach(el => el.remove());

  sigs.forEach(sig => {
    const item = document.createElement('div');
    item.className = 'sig-item';
    item.dataset.id = sig.id;
    if (sig.id === state.activeSigId) item.classList.add('active');

    item.innerHTML = `
      <img class="sig-item-img" src="${sig.dataUrl}" alt="${sig.name}" draggable="false">
      <div class="sig-item-footer">
        <span class="sig-item-name">${sig.name}</span>
        <button class="sig-item-delete" title="Delete" data-id="${sig.id}">×</button>
      </div>`;

    // Select to place
    item.addEventListener('click', e => {
      if (e.target.classList.contains('sig-item-delete')) return;
      toggleActiveSig(sig.id);
    });

    // Delete
    item.querySelector('.sig-item-delete').addEventListener('click', e => {
      e.stopPropagation();
      deleteSig(sig.id);
    });

    dom.sigList.appendChild(item);
  });
}

function toggleActiveSig(id) {
  if (state.activeSigId === id) {
    cancelPlacingMode();
  } else {
    state.activeSigId = id;
    enterPlacingMode(id);
  }
  renderSigLibrary();
}

function enterPlacingMode(sigId) {
  const sig = state.signatures.find(s => s.id === sigId);
  if (!sig) return;

  dom.overlay.classList.add('placing-mode');
  hint.classList.add('visible');

  // Ghost follows cursor
  ghost.querySelector('img').src = sig.dataUrl;
  ghost.classList.add('active');

  deselectPlacement();
}

function cancelPlacingMode() {
  state.activeSigId = null;
  dom.overlay.classList.remove('placing-mode');
  hint.classList.remove('visible');
  ghost.classList.remove('active');
  dom.overlay.style.cursor = '';
}

function deleteSig(id) {
  if (state.activeSigId === id) cancelPlacingMode();
  state.signatures = state.signatures.filter(s => s.id !== id);
  saveSignatures(state.signatures);
  renderSigLibrary();
}

/* ─────────────────────────────────────────────
   PLACEMENT LOGIC
───────────────────────────────────────────── */

// Convert canvas pixel coords to PDF points
function canvasToPdf(cx, cy, cw, ch) {
  return {
    x: cx / state.scale,
    // PDF y: bottom-left origin, y up
    // top of element in canvas coords -> pdf y is flipped
    y: state.pageHeightPt - (cy + ch) / state.scale,
    w: cw / state.scale,
    h: ch / state.scale,
  };
}

// Convert PDF points to canvas pixel coords
function pdfToCanvas(px, py, pw, ph) {
  return {
    x: px * state.scale,
    y: (state.pageHeightPt - py - ph) * state.scale,
    w: pw * state.scale,
    h: ph * state.scale,
  };
}

function getInitialSize(dataUrl) {
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      const aspect = img.naturalWidth / img.naturalHeight;
      const w = 150; // canvas pixels initial width
      const h = w / aspect;
      resolve({ w, h });
    };
    img.src = dataUrl;
  });
}

// Handle click on overlay to place signature
dom.overlay.addEventListener('click', async e => {
  if (!state.activeSigId) return;

  const sig = state.signatures.find(s => s.id === state.activeSigId);
  if (!sig) return;

  const rect = dom.overlay.getBoundingClientRect();
  const cx = e.clientX - rect.left;
  const cy = e.clientY - rect.top;

  const { w, h } = await getInitialSize(sig.dataUrl);

  // Center signature on click point
  const left = cx - w / 2;
  const top  = cy - h / 2;

  const pdf = canvasToPdf(left, top, w, h);

  const pl = {
    id: uuid(),
    sigId: sig.id,
    dataUrl: sig.dataUrl,
    page: state.currentPage,
    x: pdf.x, y: pdf.y,
    w: pdf.w, h: pdf.h,
  };

  state.placements.push(pl);
  cancelPlacingMode();
  renderSigLibrary();
  renderPlacements();
  selectPlacement(pl.id);
});

/* ─────────────────────────────────────────────
   RENDER PLACEMENTS
───────────────────────────────────────────── */
function renderPlacements() {
  dom.overlay.innerHTML = '';

  const pagePls = state.placements.filter(p => p.page === state.currentPage);
  pagePls.forEach(pl => createPlacementEl(pl));
}

function createPlacementEl(pl) {
  const cv = pdfToCanvas(pl.x, pl.y, pl.w, pl.h);

  const el = document.createElement('div');
  el.className = 'placement';
  el.dataset.id = pl.id;
  el.style.cssText = `left:${cv.x}px;top:${cv.y}px;width:${cv.w}px;height:${cv.h}px;`;
  if (pl.id === state.selectedPlId) el.classList.add('selected');

  el.innerHTML = `
    <img src="${pl.dataUrl}" draggable="false">
    <button class="placement-delete" title="Remove">×</button>
    <div class="placement-resize"></div>`;

  // Select on click
  el.addEventListener('mousedown', e => {
    if (e.target.classList.contains('placement-resize')) return;
    if (e.target.classList.contains('placement-delete')) return;
    selectPlacement(pl.id);
    startDragMove(e, pl.id);
  });

  // Delete
  el.querySelector('.placement-delete').addEventListener('click', e => {
    e.stopPropagation();
    removePlacement(pl.id);
  });

  // Resize
  el.querySelector('.placement-resize').addEventListener('mousedown', e => {
    e.stopPropagation();
    startDragResize(e, pl.id);
  });

  dom.overlay.appendChild(el);
  return el;
}

function selectPlacement(id) {
  state.selectedPlId = id;
  dom.overlay.querySelectorAll('.placement').forEach(el => {
    el.classList.toggle('selected', el.dataset.id === id);
  });
}

function deselectPlacement() {
  state.selectedPlId = null;
  dom.overlay.querySelectorAll('.placement').forEach(el => el.classList.remove('selected'));
}

function removePlacement(id) {
  state.placements = state.placements.filter(p => p.id !== id);
  if (state.selectedPlId === id) state.selectedPlId = null;
  renderPlacements();
}

/* ─────────────────────────────────────────────
   DRAG — MOVE & RESIZE (unified handlers)
───────────────────────────────────────────── */
let dragInfo = null;

function startDragMove(e, plId) {
  e.preventDefault();
  const pl = state.placements.find(p => p.id === plId);
  if (!pl) return;
  const cv = pdfToCanvas(pl.x, pl.y, pl.w, pl.h);
  dragInfo = {
    type: 'move', plId,
    startX: e.clientX, startY: e.clientY,
    origX: cv.x, origY: cv.y,
    w: cv.w, h: cv.h,
  };
}

function startDragResize(e, plId) {
  e.preventDefault();
  const pl = state.placements.find(p => p.id === plId);
  if (!pl) return;
  const cv = pdfToCanvas(pl.x, pl.y, pl.w, pl.h);
  dragInfo = {
    type: 'resize', plId,
    startX: e.clientX, startY: e.clientY,
    origW: cv.w, origH: cv.h,
    origX: cv.x, origY: cv.y,
  };
}

window.addEventListener('mousemove', e => {
  if (!dragInfo) return;
  const el = dom.overlay.querySelector(`[data-id="${dragInfo.plId}"]`);
  if (!el) return;

  const dx = e.clientX - dragInfo.startX;
  const dy = e.clientY - dragInfo.startY;
  const canvasW = dom.pdfCanvas.width;
  const canvasH = dom.pdfCanvas.height;

  if (dragInfo.type === 'move') {
    let nx = Math.max(0, Math.min(dragInfo.origX + dx, canvasW - dragInfo.w));
    let ny = Math.max(0, Math.min(dragInfo.origY + dy, canvasH - dragInfo.h));
    el.style.left = nx + 'px';
    el.style.top  = ny + 'px';
  } else if (dragInfo.type === 'resize') {
    let nw = Math.max(30, Math.min(dragInfo.origW + dx, canvasW - dragInfo.origX));
    let nh = Math.max(15, Math.min(dragInfo.origH + dy, canvasH - dragInfo.origY));
    el.style.width  = nw + 'px';
    el.style.height = nh + 'px';
  }
});

window.addEventListener('mouseup', () => {
  if (!dragInfo) return;
  const el = dom.overlay.querySelector(`[data-id="${dragInfo.plId}"]`);
  if (el) {
    const pl = state.placements.find(p => p.id === dragInfo.plId);
    if (pl) {
      const nx = parseFloat(el.style.left);
      const ny = parseFloat(el.style.top);
      const nw = parseFloat(el.style.width);
      const nh = parseFloat(el.style.height);
      const pdf = canvasToPdf(nx, ny, nw, nh);
      pl.x = pdf.x; pl.y = pdf.y; pl.w = pdf.w; pl.h = pdf.h;
    }
  }
  dragInfo = null;
});

/* ─────────────────────────────────────────────
   KEYBOARD
───────────────────────────────────────────── */
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if (state.activeSigId) {
      cancelPlacingMode();
      renderSigLibrary();
    } else if (state.selectedPlId) {
      deselectPlacement();
    }
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') &&
       state.selectedPlId &&
       document.activeElement.tagName !== 'INPUT') {
    removePlacement(state.selectedPlId);
  }
});

/* Ghost follows mouse */
document.addEventListener('mousemove', e => {
  if (ghost.classList.contains('active')) {
    ghost.style.left = e.clientX + 'px';
    ghost.style.top  = e.clientY + 'px';
  }
});

/* Click outside overlay deselects */
dom.canvasContainer.addEventListener('mousedown', e => {
  if (e.target === dom.pdfCanvas || e.target === dom.overlay) {
    if (!state.activeSigId) deselectPlacement();
  }
});

/* ─────────────────────────────────────────────
   ADD SIGNATURE MODAL
───────────────────────────────────────────── */
dom.btnAddSig.addEventListener('click', openModal);
dom.modalClose.addEventListener('click', closeModal);
dom.btnCancelSig.addEventListener('click', closeModal);
dom.modalBackdrop.addEventListener('click', e => {
  if (e.target === dom.modalBackdrop) closeModal();
});

function openModal() {
  dom.modalBackdrop.hidden = false;
  dom.sigNameInput.value = '';
  uploadedDataUrl = null;

  // Init or reset SignaturePad
  if (!sigPad) {
    sigPad = new SignaturePad(dom.drawCanvas, {
      backgroundColor: 'rgba(255,255,255,0)',
      penColor: '#111',
      minWidth: 1.5,
      maxWidth: 3,
    });
    dom.drawCanvas.addEventListener('mousedown', () => {
      dom.drawCanvas.parentElement.querySelector('.draw-hint').classList.add('hidden');
    });
  } else {
    sigPad.clear();
    dom.drawCanvas.parentElement.querySelector('.draw-hint').classList.remove('hidden');
  }

  // Reset upload
  rawUploadedImg = null;
  processedUploadCanvas = null;
  dom.uploadDrop.hidden = false;
  dom.uploadResult.hidden = true;

  // Reset text
  dom.sigTextInput.value = '';
  clearTextPreview();

  switchTab('draw');
}

function closeModal() {
  dom.modalBackdrop.hidden = true;
}

/* ── Tabs ── */
document.querySelectorAll('.modal-tab').forEach(tab => {
  tab.addEventListener('click', () => switchTab(tab.dataset.tab));
});

function switchTab(name) {
  currentTab = name;
  document.querySelectorAll('.modal-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
  document.querySelectorAll('.tab-pane').forEach(p => p.classList.toggle('active', p.id === 'pane-' + name));
  if (name === 'text') renderTextPreview();
}

/* ── Clear draw ── */
dom.btnClearDraw.addEventListener('click', () => {
  sigPad.clear();
  dom.drawCanvas.parentElement.querySelector('.draw-hint').classList.remove('hidden');
});

/* ── Upload ── */
dom.btnBrowseImg.addEventListener('click', () => dom.imgFileInput.click());
dom.imgFileInput.addEventListener('change', e => {
  const file = e.target.files[0];
  if (file) loadUploadedImage(file);
  e.target.value = '';
});

dom.uploadDrop.addEventListener('dragover', e => {
  e.preventDefault();
  dom.uploadDrop.classList.add('drag-over');
});
dom.uploadDrop.addEventListener('dragleave', () => dom.uploadDrop.classList.remove('drag-over'));
dom.uploadDrop.addEventListener('drop', e => {
  e.preventDefault();
  dom.uploadDrop.classList.remove('drag-over');
  const file = e.dataTransfer.files[0];
  if (file && file.type.startsWith('image/')) loadUploadedImage(file);
});

function getSliderValues() {
  return {
    whitePoint: parseInt(dom.lightenSlider.value, 10),
    threshold:  parseInt(dom.thresholdSlider.value, 10),
  };
}

dom.lightenSlider.addEventListener('input', () => {
  const v = parseInt(dom.lightenSlider.value, 10);
  dom.lightenVal.textContent = v >= 255 ? 'off' : v;
  const { threshold } = getSliderValues();
  processUploadedImage(v, threshold);
});

dom.thresholdSlider.addEventListener('input', () => {
  dom.thresholdVal.textContent = dom.thresholdSlider.value;
  const { whitePoint, threshold } = getSliderValues();
  processUploadedImage(whitePoint, threshold);
});

dom.btnChangeImg.addEventListener('click', () => {
  rawUploadedImg = null;
  processedUploadCanvas = null;
  dom.uploadDrop.hidden = false;
  dom.uploadResult.hidden = true;
});

function loadUploadedImage(file) {
  const reader = new FileReader();
  reader.onload = e => {
    const img = new Image();
    img.onload = () => {
      rawUploadedImg = img;
      dom.uploadDrop.hidden = true;
      dom.uploadResult.hidden = false;
      // Reset sliders for fresh image
      dom.lightenSlider.value = 255;
      dom.lightenVal.textContent = 'off';
      dom.thresholdSlider.value = 25;
      dom.thresholdVal.textContent = '25';
      processUploadedImage(255, 25);
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

/* ── Text signature ── */
dom.sigTextInput.addEventListener('input', renderTextPreview);

dom.fontOptions.querySelectorAll('.font-opt').forEach(opt => {
  opt.addEventListener('click', () => {
    dom.fontOptions.querySelectorAll('.font-opt').forEach(o => o.classList.remove('active'));
    opt.classList.add('active');
    selectedFont = opt.dataset.font;
    renderTextPreview();
  });
});

function renderTextPreview() {
  const canvas = dom.textPreview;
  const ctx = canvas.getContext('2d');
  const text = dom.sigTextInput.value.trim() || 'Your Signature';
  const fontSize = 56;
  const fontStr = `${fontSize}px '${selectedFont}', cursive`;

  // Measure
  ctx.font = fontStr;
  const metrics = ctx.measureText(text);
  const w = Math.ceil(metrics.width) + 40;
  const h = fontSize + 20;

  canvas.width  = Math.max(200, w);
  canvas.height = h;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.font = fontStr;
  ctx.fillStyle = '#111';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 20, h / 2);
}

function clearTextPreview() {
  const canvas = dom.textPreview;
  canvas.width = 1; canvas.height = 1;
  canvas.getContext('2d').clearRect(0, 0, 1, 1);
}

/* ─────────────────────────────────────────────
   SAVE SIGNATURE
───────────────────────────────────────────── */
dom.btnSaveSig.addEventListener('click', async () => {
  const name = dom.sigNameInput.value.trim() || 'Signature';
  const dataUrl = await getCurrentTabDataUrl();
  if (!dataUrl) {
    alert('Please create a signature first.');
    return;
  }

  const sig = { id: uuid(), name, dataUrl, createdAt: Date.now() };
  state.signatures.push(sig);
  saveSignatures(state.signatures);
  renderSigLibrary();
  closeModal();
});

async function getCurrentTabDataUrl() {
  if (currentTab === 'draw') {
    if (!sigPad || sigPad.isEmpty()) return null;
    return trimCanvasToContent(dom.drawCanvas);
  }

  if (currentTab === 'upload') {
    if (!processedUploadCanvas) return null;
    return processedUploadCanvas.toDataURL('image/png');
  }

  if (currentTab === 'text') {
    const text = dom.sigTextInput.value.trim();
    if (!text) return null;
    renderTextPreview();
    return dom.textPreview.toDataURL('image/png');
  }

  return null;
}

// Trim transparent padding from a canvas, return new canvas (or null if empty)
function trimCanvas(canvas, pad = 8) {
  const ctx = canvas.getContext('2d');
  const { width, height } = canvas;
  const data = ctx.getImageData(0, 0, width, height).data;

  let top = height, bottom = 0, left = width, right = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 10) {
        if (y < top) top = y;
        if (y > bottom) bottom = y;
        if (x < left) left = x;
        if (x > right) right = x;
      }
    }
  }
  if (top > bottom || left > right) return null;

  top    = Math.max(0, top - pad);
  bottom = Math.min(height - 1, bottom + pad);
  left   = Math.max(0, left - pad);
  right  = Math.min(width - 1, right + pad);

  const out = document.createElement('canvas');
  out.width  = right - left + 1;
  out.height = bottom - top + 1;
  out.getContext('2d').drawImage(canvas, left, top, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

// Used for draw tab — trims and returns dataUrl
function trimCanvasToContent(canvas) {
  const t = trimCanvas(canvas);
  return t ? t.toDataURL('image/png') : null;
}

// White-point normalization: remap [0..whitePoint] → [0..255]
// whitePoint=255 → no effect; lower values pull cream/yellow paper to white
function applyLighten(srcCanvas, whitePoint) {
  if (whitePoint >= 255) return srcCanvas; // no-op
  const out = document.createElement('canvas');
  out.width = srcCanvas.width; out.height = srcCanvas.height;
  const ctx = out.getContext('2d');
  ctx.drawImage(srcCanvas, 0, 0);
  const id = ctx.getImageData(0, 0, out.width, out.height);
  const d = id.data;
  const factor = 255 / whitePoint;
  for (let i = 0; i < d.length; i += 4) {
    d[i]   = Math.min(255, Math.round(d[i]   * factor));
    d[i+1] = Math.min(255, Math.round(d[i+1] * factor));
    d[i+2] = Math.min(255, Math.round(d[i+2] * factor));
  }
  ctx.putImageData(id, 0, 0);
  return out;
}

// Remove near-white pixels (background) from a canvas, returns new canvas
function applyBgRemoval(srcCanvas, threshold) {
  const out = document.createElement('canvas');
  out.width  = srcCanvas.width;
  out.height = srcCanvas.height;
  const ctx = out.getContext('2d');
  ctx.drawImage(srcCanvas, 0, 0);

  const id = ctx.getImageData(0, 0, out.width, out.height);
  const d  = id.data;
  const feather = 18; // soft edge width in distance units

  for (let i = 0; i < d.length; i += 4) {
    // Euclidean distance from pure white
    const dist = Math.sqrt((255 - d[i]) ** 2 + (255 - d[i+1]) ** 2 + (255 - d[i+2]) ** 2);
    if (dist < threshold) {
      d[i+3] = 0;
    } else if (dist < threshold + feather) {
      d[i+3] = Math.round(((dist - threshold) / feather) * d[i+3]);
    }
  }

  ctx.putImageData(id, 0, 0);
  return out;
}

// Render processed image into the upload preview canvas
function processUploadedImage(whitePoint, threshold) {
  if (!rawUploadedImg) return;

  // Scale down to working size (avoids lag on huge photos)
  const MAX = 1200;
  let w = rawUploadedImg.naturalWidth, h = rawUploadedImg.naturalHeight;
  if (w > MAX) { h = Math.round(h * MAX / w); w = MAX; }
  if (h > MAX) { w = Math.round(w * MAX / h); h = MAX; }

  const work = document.createElement('canvas');
  work.width = w; work.height = h;
  work.getContext('2d').drawImage(rawUploadedImg, 0, 0, w, h);

  const lightened  = applyLighten(work, whitePoint);
  const bgRemoved  = applyBgRemoval(lightened, threshold);
  processedUploadCanvas = trimCanvas(bgRemoved) || bgRemoved;

  // Fit into preview area
  const maxW = 560, maxH = 160;
  let pw = processedUploadCanvas.width, ph = processedUploadCanvas.height;
  if (pw > maxW) { ph = Math.round(ph * maxW / pw); pw = maxW; }
  if (ph > maxH) { pw = Math.round(pw * maxH / ph); ph = maxH; }

  const preview = dom.uploadPreview;
  preview.width  = pw;
  preview.height = ph;
  const pctx = preview.getContext('2d');
  pctx.clearRect(0, 0, pw, ph);
  pctx.drawImage(processedUploadCanvas, 0, 0, pw, ph);
}

/* ─────────────────────────────────────────────
   EXPORT PDF
───────────────────────────────────────────── */
dom.btnDownload.addEventListener('click', async () => {
  if (!state.pdfBytes) return;

  dom.btnDownload.disabled = true;
  dom.btnDownload.textContent = 'Processing…';

  try {
    const pdfLibDoc = await PDFLib.PDFDocument.load(state.pdfBytes);
    const pages = pdfLibDoc.getPages();

    // Group placements by page
    const byPage = {};
    state.placements.forEach(pl => {
      if (!byPage[pl.page]) byPage[pl.page] = [];
      byPage[pl.page].push(pl);
    });

    for (const [pageNumStr, pls] of Object.entries(byPage)) {
      const pageNum = parseInt(pageNumStr, 10);
      const pdfPage = pages[pageNum - 1];
      if (!pdfPage) continue;

      const { height: pageH } = pdfPage.getSize();

      for (const pl of pls) {
        // Fetch the image data
        const resp = await fetch(pl.dataUrl);
        const imgBytes = await resp.arrayBuffer();
        const imgDataUrl = pl.dataUrl;

        let pdfImage;
        if (imgDataUrl.startsWith('data:image/png') || imgDataUrl.startsWith('data:image/gif')) {
          pdfImage = await pdfLibDoc.embedPng(imgBytes);
        } else {
          pdfImage = await pdfLibDoc.embedJpg(imgBytes);
        }

        // pl.x, pl.y, pl.w, pl.h are in PDF points from PDF.js coordinate space
        // pl.y is already the bottom of the signature in PDF point coords
        pdfPage.drawImage(pdfImage, {
          x: pl.x,
          y: pl.y,
          width:  pl.w,
          height: pl.h,
        });
      }
    }

    const outBytes = await pdfLibDoc.save();
    const blob = new Blob([outBytes], { type: 'application/pdf' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href     = url;
    a.download = state.fileName + '_signed.pdf';
    a.click();
    URL.revokeObjectURL(url);
  } catch (err) {
    console.error(err);
    alert('Export failed: ' + err.message);
  } finally {
    dom.btnDownload.disabled = false;
    dom.btnDownload.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg> Download PDF`;
  }
});

/* ─────────────────────────────────────────────
   HEART FIREWORKS 🎆
───────────────────────────────────────────── */
const HEART_CHARS  = ['♥','❤','💕','💖','💗','💓','💞'];
const HEART_COLORS = ['#ff4d6d','#ff85a1','#ff006e','#fb5607','#ff477e','#c9184a','#ff8fa3','#ffb3c1'];

document.getElementById('btn-hearts').addEventListener('click', e => {
  const btn = e.currentTarget;
  const rect = btn.getBoundingClientRect();
  const ox = rect.left + rect.width  / 2;
  const oy = rect.top  + rect.height / 2;
  const count = 28 + Math.floor(Math.random() * 14); // 28-42 hearts

  for (let i = 0; i < count; i++) {
    const el = document.createElement('span');
    el.className = 'heart-particle';
    el.textContent = HEART_CHARS[Math.floor(Math.random() * HEART_CHARS.length)];

    const angle  = (Math.random() * 360) * (Math.PI / 180);
    const dist   = 120 + Math.random() * 280;
    const tx     = Math.cos(angle) * dist;
    const ty     = Math.sin(angle) * dist - Math.random() * 120; // bias upward
    const dur    = 0.7 + Math.random() * 0.8;
    const r0     = (Math.random() - 0.5) * 40  + 'deg';
    const r1     = (Math.random() - 0.5) * 360 + 'deg';
    const sf     = 0.3 + Math.random() * 0.8;
    const size   = 16 + Math.floor(Math.random() * 20);
    const delay  = Math.random() * 0.15;

    el.style.cssText = `
      left: ${ox}px; top: ${oy}px;
      color: ${HEART_COLORS[Math.floor(Math.random() * HEART_COLORS.length)]};
      font-size: ${size}px;
      --tx: ${tx}px; --ty: ${ty}px;
      --r0: ${r0}; --r1: ${r1};
      --sf: ${sf}; --dur: ${dur}s;
      animation-delay: ${delay}s;
    `;

    document.body.appendChild(el);
    el.addEventListener('animationend', () => el.remove());
  }

  // Little shake on the button itself
  btn.style.transform = 'scale(1.4) rotate(-10deg)';
  setTimeout(() => { btn.style.transform = ''; }, 200);
});

/* ─────────────────────────────────────────────
   INIT
───────────────────────────────────────────── */
function init() {
  state.signatures = loadSignatures();
  applyTheme(true); // start dark
  renderSigLibrary();
}

init();
