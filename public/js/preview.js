import {
  $, state, api, ICON_COPY, ICON_CHECK,
  escapeHtml, escapeRegex, formatSize, displayName, baseDisplayName,
  getFileExtension, isEncryptedKey, isPinned, isPublicAsset, debounce,
  playSound, showToast, showConfirm, trapFocus, copyTextToClipboard, loadScript,
  openAnimatedModal, closeAnimatedModal, isModalOpen, triggerFrostedReveal,
} from './api.js';
import { encryptBuffer, decryptWithSession, guessMimeFromName } from './crypto.js';

const MARKED_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/marked/12.0.2/marked.min.js';
const PURIFY_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/dompurify/3.1.6/purify.min.js';
const XLSX_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
const MAMMOTH_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.8.0/mammoth.browser.min.js';
const JSZIP_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js';
const PDFJS_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
const PDFJS_WORKER_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

const pState = {
  key: null,
  requestId: 0,
  controller: null,
  cleanupFocus: null,
  blobUrls: [],
  rawText: null,
  ext: '',
  mode: 'rich',
  canToggleMode: false,
  modeLabels: null,
  truncated: false,
  editing: false,
  dirty: false,
  wordWrap: true,
  isEncrypted: false,
  activePassphrase: null,
  decryptedBlob: null,
  decryptedFilename: null,
  workbook: null,
  activeSheet: 0,
  findOpen: false,
  findQuery: '',
  findHits: [],
  findIndex: -1,
  imgZoom: 1,
  imgRotate: 0,
  imgPanX: 0,
  imgPanY: 0,
  pdfUrl: null,
  pdfDoc: null,
  pdfPage: 1,
  pdfScale: 1.2,
  pdfMode: 'native',
  pdfRenderTask: null,
};

let hooks = {
  getNavigableKeys: () => [],
  onDownload: () => {},
  onShare: () => {},
  onSaved: () => {},
  onTogglePin: async () => {},
  onOpenInfo: () => {},
};

function trackBlobUrl(blob) {
  const url = URL.createObjectURL(blob);
  pState.blobUrls.push(url);
  return url;
}

function revokeAllBlobUrls() {
  for (const url of pState.blobUrls) {
    try { URL.revokeObjectURL(url); } catch (_) {}
  }
  pState.blobUrls = [];
}

function cancelPdfRenderTask() {
  if (pState.pdfRenderTask) {
    try { pState.pdfRenderTask.cancel(); } catch (_) {}
    pState.pdfRenderTask = null;
  }
}

function destroyPdfDoc() {
  cancelPdfRenderTask();
  if (pState.pdfDoc) {
    try { pState.pdfDoc.destroy(); } catch (_) {}
    pState.pdfDoc = null;
  }
}

function extToPrismLang(ext) {
  const map = {
    html: 'markup', htm: 'markup', xhtml: 'markup', xml: 'markup', svg: 'markup', vue: 'markup', astro: 'markup', svelte: 'markup',
    css: 'css', scss: 'scss', sass: 'sass', less: 'less',
    js: 'javascript', mjs: 'javascript', cjs: 'javascript',
    jsx: 'jsx', ts: 'typescript', tsx: 'tsx',
    py: 'python', rb: 'ruby', php: 'php', go: 'go', rs: 'rust',
    java: 'java', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp',
    cs: 'csharp', swift: 'swift', kt: 'kotlin', kts: 'kotlin', dart: 'dart',
    json: 'json', jsonl: 'json', ndjson: 'json', yaml: 'yaml', yml: 'yaml', toml: 'toml',
    md: 'markdown', markdown: 'markdown', mdx: 'markdown',
    sh: 'bash', bash: 'bash', zsh: 'bash', fish: 'bash', env: 'bash',
    sql: 'sql', lua: 'lua', r: 'r', pl: 'perl', graphql: 'graphql', gql: 'graphql',
    ini: 'ini', cfg: 'ini', conf: 'ini', properties: 'properties',
    diff: 'diff', patch: 'diff', dockerfile: 'docker', makefile: 'makefile',
    hcl: 'hcl', tf: 'hcl', zig: 'zig', proto: 'protobuf',
  };
  return map[ext] || null;
}

function parseCsvRows(text, delimiter = ',') {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || (ch === '\r' && next === '\n')) {
      if (ch === '\r') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      if (rows.length >= 501) break;
    } else if (ch === '\r') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      if (rows.length >= 501) break;
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function renderRowsTable(rows) {
  if (!rows || !rows.length) {
    return '<div class="empty-state"><div class="icon">📊</div><p>empty table</p></div>';
  }
  const limited = rows.slice(0, 501);
  const maxCols = Math.min(40, limited.reduce((m, r) => Math.max(m, r.length), 0));
  const head = limited[0] || [];
  const body = limited.slice(1);
  const headHtml = Array.from({ length: maxCols }).map((_, i) => `<th>${escapeHtml(head[i] ?? '')}</th>`).join('');
  const bodyHtml = body.map((r) => `<tr>${Array.from({ length: maxCols }).map((_, i) => `<td>${escapeHtml(r[i] ?? '')}</td>`).join('')}</tr>`).join('');
  const note = rows.length > 500 ? '<p class="choice-filtered" style="margin-top:10px;">showing first 500 rows</p>' : '';
  return `<div class="table-preview-wrap"><table class="data-table"><thead><tr>${headHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>${note}`;
}

function clearFindMarks() {
  pState.findHits = [];
  pState.findIndex = -1;
  $('preview-find-count').textContent = '0/0';
}

function highlightFindInElement(rootEl, query) {
  clearFindMarks();
  if (!rootEl || !query) return;
  const re = new RegExp(escapeRegex(query), 'gi');
  const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let n;
  while ((n = walker.nextNode())) {
    if (n.nodeValue && re.test(n.nodeValue)) {
      nodes.push(n);
    }
    re.lastIndex = 0;
  }

  for (const textNode of nodes) {
    const val = textNode.nodeValue;
    const frag = document.createDocumentFragment();
    let lastIdx = 0;
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(val)) !== null) {
      if (m.index > lastIdx) {
        frag.appendChild(document.createTextNode(val.slice(lastIdx, m.index)));
      }
      const mark = document.createElement('mark');
      mark.className = 'find-hit';
      mark.textContent = m[0];
      frag.appendChild(mark);
      pState.findHits.push(mark);
      lastIdx = m.index + m[0].length;
      if (pState.findHits.length >= 800) break;
    }
    if (lastIdx < val.length) {
      frag.appendChild(document.createTextNode(val.slice(lastIdx)));
    }
    textNode.parentNode?.replaceChild(frag, textNode);
    if (pState.findHits.length >= 800) break;
  }

  if (pState.findHits.length) {
    pState.findIndex = 0;
    activateFindHit(0);
  }
}

function activateFindHit(index) {
  if (!pState.findHits.length) {
    $('preview-find-count').textContent = '0/0';
    return;
  }
  const len = pState.findHits.length;
  pState.findIndex = ((index % len) + len) % len;
  pState.findHits.forEach((el, idx) => el.classList.toggle('active', idx === pState.findIndex));
  const active = pState.findHits[pState.findIndex];
  if (active) active.scrollIntoView({ block: 'center', behavior: 'smooth' });
  $('preview-find-count').textContent = `${pState.findIndex + 1}/${len}`;
}

function renderCodeBlock(text, ext) {
  const body = $('preview-body');
  const lang = extToPrismLang(ext);
  const cls = lang ? ` class="language-${lang}"` : '';
  const lineCount = Math.max(1, String(text).split('\n').length);
  const gutterNums = Array.from({ length: lineCount }, (_, i) => i + 1).join('\n');
  const wrapCls = pState.wordWrap ? '' : ' nowrap';

  body.innerHTML = `
    <div class="code-viewer-wrap${wrapCls}">
      <div class="code-gutter" aria-hidden="true">${gutterNums}</div>
      <pre${cls}><code${cls}>${escapeHtml(text)}</code></pre>
    </div>`;

  const codeEl = body.querySelector('code');
  if (lang && codeEl && text.length <= 250000 && window.Prism && typeof window.Prism.highlightElement === 'function') {
    try { window.Prism.highlightElement(codeEl); } catch (_) {}
  }

  $('preview-wrap-btn').classList.remove('hidden');
  $('preview-wrap-btn').textContent = pState.wordWrap ? 'nowrap' : 'wrap';
  $('preview-find-btn').classList.remove('hidden');

  if (pState.findOpen && pState.findQuery && codeEl) {
    highlightFindInElement(codeEl, pState.findQuery);
  }
}

async function renderTextView() {
  const body = $('preview-body');
  const modeBtn = $('preview-mode-btn');
  const text = pState.rawText ?? '';
  const ext = pState.ext;

  $('preview-wrap-btn').classList.add('hidden');
  $('preview-find-btn').classList.add('hidden');

  if (pState.canToggleMode && pState.modeLabels) {
    modeBtn.classList.remove('hidden');
    modeBtn.textContent = pState.mode === 'rich' ? pState.modeLabels.toRaw : pState.modeLabels.toRich;
  } else {
    modeBtn.classList.add('hidden');
  }

  if (pState.mode === 'rich') {
    if (ext === 'md' || ext === 'markdown' || ext === 'mdx') {
      await Promise.all([loadScript(MARKED_CDN), loadScript(PURIFY_CDN)]);
      const rawHtml = window.marked.parse(text);
      const clean = window.DOMPurify.sanitize(rawHtml);
      body.innerHTML = `<div class="md-prose">${clean}</div>`;
      if (window.Prism && typeof window.Prism.highlightAllUnder === 'function') {
        try { window.Prism.highlightAllUnder(body); } catch (_) {}
      }
      $('preview-find-btn').classList.remove('hidden');
      if (pState.findOpen && pState.findQuery) {
        highlightFindInElement(body.querySelector('.md-prose'), pState.findQuery);
      }
      return;
    }
    if (ext === 'json') {
      try {
        const pretty = JSON.stringify(JSON.parse(text), null, 2);
        renderCodeBlock(pretty, 'json');
        return;
      } catch (_) {}
    }
    if (ext === 'csv' || ext === 'tsv') {
      const rows = parseCsvRows(text, ext === 'tsv' ? '\t' : ',');
      body.innerHTML = renderRowsTable(rows);
      return;
    }
    if (ext === 'svg') {
      const blob = new Blob([text], { type: 'image/svg+xml;charset=utf-8' });
      const url = trackBlobUrl(blob);
      body.innerHTML = `<div class="svg-stage"><img src="${escapeHtml(url)}" alt="SVG preview"></div>`;
      return;
    }
    if (ext === 'html' || ext === 'htm') {
      const blob = new Blob([text], { type: 'text/html;charset=utf-8' });
      const url = trackBlobUrl(blob);
      body.innerHTML = `<iframe class="html-sandbox-frame" sandbox="" src="${escapeHtml(url)}" title="Sandboxed HTML preview"></iframe>`;
      return;
    }
  }

  renderCodeBlock(text, ext);
}

function setupTextCapabilities(text, ext, truncated, isEncryptedFile) {
  pState.rawText = text;
  pState.ext = ext;
  pState.truncated = truncated;
  pState.mode = 'rich';
  pState.canToggleMode = false;
  pState.modeLabels = null;

  if (ext === 'md' || ext === 'markdown' || ext === 'mdx') {
    pState.canToggleMode = true;
    pState.modeLabels = { toRaw: 'raw', toRich: 'rendered' };
  } else if (ext === 'json') {
    pState.canToggleMode = true;
    pState.modeLabels = { toRaw: 'raw', toRich: 'pretty' };
  } else if (ext === 'csv' || ext === 'tsv') {
    pState.canToggleMode = true;
    pState.modeLabels = { toRaw: 'raw', toRich: 'table' };
  } else if (ext === 'svg') {
    pState.canToggleMode = true;
    pState.modeLabels = { toRaw: 'code', toRich: 'visual' };
  } else if (ext === 'html' || ext === 'htm') {
    pState.canToggleMode = true;
    pState.modeLabels = { toRaw: 'code', toRich: 'sandbox' };
  }

  $('preview-copy').classList.remove('hidden');
  const canEdit = !truncated && (!isEncryptedFile || Boolean(pState.activePassphrase));
  $('preview-edit').classList.toggle('hidden', !canEdit);
}

function applyImageTransform() {
  const img = $('preview-body').querySelector('.img-viewer-stage img');
  if (!img) return;
  img.style.transform = `translate(${pState.imgPanX}px, ${pState.imgPanY}px) scale(${pState.imgZoom}) rotate(${pState.imgRotate}deg)`;
  $('img-zoom-level').textContent = `${Math.round(pState.imgZoom * 100)}%`;
}

function resetImageTransform() {
  pState.imgZoom = 1;
  pState.imgRotate = 0;
  pState.imgPanX = 0;
  pState.imgPanY = 0;
  applyImageTransform();
}

function renderImageViewer(url, alt) {
  const body = $('preview-body');
  pState.imgZoom = 1;
  pState.imgRotate = 0;
  pState.imgPanX = 0;
  pState.imgPanY = 0;

  body.innerHTML = `<div class="img-viewer-stage" id="img-viewer-stage"><img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}" draggable="false"></div>`;
  $('preview-image-bar').classList.remove('hidden');
  $('img-zoom-level').textContent = '100%';

  const stage = $('img-viewer-stage');
  const pointers = new Map();
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let pinchStartDist = 0;
  let pinchStartZoom = 1;
  let lastTapTime = 0;
  let tapMoved = false;

  const getDist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.2 : -0.2;
    pState.imgZoom = Math.min(4, Math.max(0.5, Number((pState.imgZoom + delta).toFixed(2))));
    if (pState.imgZoom <= 1) {
      pState.imgPanX = 0;
      pState.imgPanY = 0;
    }
    applyImageTransform();
  }, { passive: false });

  stage.addEventListener('pointerdown', (e) => {
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { stage.setPointerCapture(e.pointerId); } catch (_) {}

    if (pointers.size === 1) {
      dragging = true;
      tapMoved = false;
      startX = e.clientX - pState.imgPanX;
      startY = e.clientY - pState.imgPanY;
      stage.classList.add('grabbing');
    } else if (pointers.size === 2) {
      dragging = false;
      tapMoved = true;
      stage.classList.remove('grabbing');
      const [p1, p2] = Array.from(pointers.values());
      pinchStartDist = Math.max(10, getDist(p1, p2));
      pinchStartZoom = pState.imgZoom;
    }
  });

  stage.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    const prev = pointers.get(e.pointerId);
    if (Math.hypot(e.clientX - prev.x, e.clientY - prev.y) > 4) {
      tapMoved = true;
    }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 2) {
      const [p1, p2] = Array.from(pointers.values());
      const dist = getDist(p1, p2);
      pState.imgZoom = Math.min(4, Math.max(0.5, Number((pinchStartZoom * (dist / pinchStartDist)).toFixed(2))));
      if (pState.imgZoom <= 1) {
        pState.imgPanX = 0;
        pState.imgPanY = 0;
      }
      applyImageTransform();
    } else if (pointers.size === 1 && dragging) {
      pState.imgPanX = e.clientX - startX;
      pState.imgPanY = e.clientY - startY;
      applyImageTransform();
    }
  });

  const endPointer = (e) => {
    const isTouchTap = e.type === 'pointerup' && pointers.size === 1 && !tapMoved && e.pointerType === 'touch';
    pointers.delete(e.pointerId);

    if (pointers.size === 1) {
      const [rem] = Array.from(pointers.values());
      dragging = true;
      startX = rem.x - pState.imgPanX;
      startY = rem.y - pState.imgPanY;
      stage.classList.add('grabbing');
    } else {
      dragging = false;
      stage.classList.remove('grabbing');
    }

    if (isTouchTap) {
      const now = Date.now();
      if (now - lastTapTime < 280) {
        lastTapTime = 0;
        if (pState.imgZoom === 1 && pState.imgRotate === 0) {
          pState.imgZoom = 2;
          applyImageTransform();
        } else {
          resetImageTransform();
        }
      } else {
        lastTapTime = now;
      }
    }
  };

  stage.addEventListener('pointerup', endPointer);
  stage.addEventListener('pointercancel', endPointer);
  stage.addEventListener('dblclick', () => {
    if (pState.imgZoom === 1 && pState.imgRotate === 0) {
      pState.imgZoom = 2;
      applyImageTransform();
    } else {
      resetImageTransform();
    }
  });
}

async function renderPdfPage(pageNum) {
  if (!pState.pdfDoc) return;
  const total = pState.pdfDoc.numPages;
  const target = Math.min(total, Math.max(1, pageNum));
  pState.pdfPage = target;
  $('pdf-page-info').textContent = `${target} / ${total}`;
  $('pdf-prev').disabled = target <= 1;
  $('pdf-next').disabled = target >= total;

  cancelPdfRenderTask();

  const page = await pState.pdfDoc.getPage(target);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const viewport = page.getViewport({ scale: pState.pdfScale * dpr });

  const body = $('preview-body');
  let canvas = body.querySelector('.pdf-canvas-wrap canvas');
  if (!canvas) {
    body.innerHTML = '<div class="pdf-canvas-wrap"><canvas></canvas></div>';
    canvas = body.querySelector('canvas');
  }
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;

  const ctx = canvas.getContext('2d');
  const task = page.render({ canvasContext: ctx, viewport });
  pState.pdfRenderTask = task;
  try {
    await task.promise;
  } catch (err) {
    if (err?.name !== 'RenderingCancelledException') throw err;
  } finally {
    if (pState.pdfRenderTask === task) pState.pdfRenderTask = null;
  }
}

async function renderPdfView(url, reqId) {
  pState.pdfUrl = url;
  const body = $('preview-body');
  const bar = $('preview-pdf-bar');
  bar.classList.remove('hidden');

  if (pState.pdfMode === 'native') {
    destroyPdfDoc();
    $('pdf-prev').classList.add('hidden');
    $('pdf-page-info').classList.add('hidden');
    $('pdf-next').classList.add('hidden');
    $('pdf-zoom-out').classList.add('hidden');
    $('pdf-zoom-in').classList.add('hidden');
    $('pdf-native-toggle').textContent = 'pdf.js';
    body.innerHTML = `<iframe src="${escapeHtml(url)}" title="PDF preview"></iframe>`;
    return;
  }

  $('pdf-prev').classList.remove('hidden');
  $('pdf-page-info').classList.remove('hidden');
  $('pdf-next').classList.remove('hidden');
  $('pdf-zoom-out').classList.remove('hidden');
  $('pdf-zoom-in').classList.remove('hidden');
  $('pdf-native-toggle').textContent = 'native';

  body.innerHTML = '<div class="preview-loading"><div class="spinner-ring"></div><span>rendering PDF…</span></div>';
  await loadScript(PDFJS_CDN);
  if (reqId !== pState.requestId) return;
  if (!window.pdfjsLib) throw new Error('PDF viewer unavailable');
  window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_CDN;

  destroyPdfDoc();
  const loadingTask = window.pdfjsLib.getDocument(url);
  const loadedDoc = await loadingTask.promise;
  if (reqId !== pState.requestId) {
    try { loadedDoc.destroy(); } catch (_) {}
    return;
  }
  pState.pdfDoc = loadedDoc;
  pState.pdfPage = 1;
  pState.pdfScale = window.innerWidth <= 720 ? 1.0 : 1.3;
  await renderPdfPage(1);
}

function renderWorkbookSheet(index) {
  const wb = pState.workbook;
  if (!wb) return;
  pState.activeSheet = index;
  const sheetName = wb.SheetNames[index];
  const sheet = wb.Sheets[sheetName];
  const rows = window.XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });

  const tabsHtml = wb.SheetNames.length > 1
    ? `<div class="sheet-tabs">${wb.SheetNames.map((n, idx) => `<button type="button" class="filter-pill${idx === index ? ' active' : ''}" data-sheet="${idx}">${escapeHtml(n)}</button>`).join('')}</div>`
    : '';

  const body = $('preview-body');
  body.innerHTML = tabsHtml + renderRowsTable(rows);
  body.querySelectorAll('[data-sheet]').forEach((btn) => {
    btn.addEventListener('click', () => {
      playSound('pop');
      renderWorkbookSheet(Number(btn.dataset.sheet));
    });
  });
}

async function renderOfficeArrayBuffer(buf, ext) {
  const body = $('preview-body');
  if (ext === 'docx') {
    await Promise.all([loadScript(MAMMOTH_CDN), loadScript(PURIFY_CDN)]);
    const res = await window.mammoth.convertToHtml({ arrayBuffer: buf });
    const clean = window.DOMPurify.sanitize(res.value || '');
    body.innerHTML = clean
      ? `<div class="md-prose">${clean}</div>`
      : '<div class="empty-state"><div class="icon">📝</div><p>document is empty</p></div>';
    return;
  }
  if (ext === 'xlsx' || ext === 'xls') {
    await loadScript(XLSX_CDN);
    pState.workbook = window.XLSX.read(buf, { type: 'array' });
    renderWorkbookSheet(0);
  }
}

async function renderZipArrayBuffer(buf) {
  await loadScript(JSZIP_CDN);
  const zip = await window.JSZip.loadAsync(buf);
  const entries = Object.values(zip.files).sort((a, b) => a.name.localeCompare(b.name));
  const body = $('preview-body');
  if (!entries.length) {
    body.innerHTML = '<div class="empty-state"><div class="icon">📦</div><p>archive is empty</p></div>';
    return;
  }
  const items = entries.slice(0, 400).map((en) => {
    const icon = en.dir ? '📁' : '📄';
    const size = en.dir ? 'folder' : formatSize(en._data?.uncompressedSize ?? 0);
    return `<div class="zip-entry"><span class="zip-entry-name">${icon} ${escapeHtml(en.name)}</span><span class="zip-entry-size">${escapeHtml(size)}</span></div>`;
  }).join('');
  const extra = entries.length > 400 ? `<p class="choice-filtered" style="margin-top:10px;">showing 400 of ${entries.length} entries</p>` : '';
  body.innerHTML = `<div class="zip-tree">${items}</div>${extra}`;
}

function isProbablyTextBuffer(buf) {
  const bytes = new Uint8Array(buf.slice(0, 8192));
  if (!bytes.length) return true;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0) return false;
  }
  try {
    const str = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    let bad = 0;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      if (c < 32 && c !== 9 && c !== 10 && c !== 13) bad++;
    }
    return bad / Math.max(1, str.length) <= 0.05;
  } catch (_) {
    return false;
  }
}

async function renderDecryptedBuffer(buf, realName, reqId) {
  const ext = getFileExtension(realName);
  const body = $('preview-body');
  const mime = guessMimeFromName(realName);

  pState.decryptedBlob = new Blob([buf], { type: mime });
  pState.decryptedFilename = realName;

  if (mime.startsWith('image/') && ext !== 'svg') {
    const url = trackBlobUrl(pState.decryptedBlob);
    renderImageViewer(url, realName);
    return;
  }
  if (ext === 'pdf') {
    const url = trackBlobUrl(pState.decryptedBlob);
    const isMobile = window.innerWidth <= 720 || window.matchMedia('(pointer: coarse)').matches;
    pState.pdfMode = isMobile ? 'pdfjs' : 'native';
    await renderPdfView(url, reqId);
    return;
  }
  if (mime.startsWith('video/')) {
    const url = trackBlobUrl(pState.decryptedBlob);
    body.innerHTML = `<video src="${escapeHtml(url)}" controls playsinline></video>`;
    return;
  }
  if (mime.startsWith('audio/')) {
    const url = trackBlobUrl(pState.decryptedBlob);
    body.innerHTML = `<audio src="${escapeHtml(url)}" controls></audio>`;
    return;
  }
  if (ext === 'docx' || ext === 'xlsx' || ext === 'xls') {
    await renderOfficeArrayBuffer(buf, ext);
    return;
  }
  if (ext === 'zip') {
    await renderZipArrayBuffer(buf);
    return;
  }
  if (isProbablyTextBuffer(buf)) {
    const text = new TextDecoder('utf-8').decode(buf);
    setupTextCapabilities(text, ext, false, true);
    await renderTextView();
    return;
  }

  body.innerHTML = `
    <div class="empty-state">
      <div class="icon">🔓</div>
      <p>decrypted in browser</p>
      <p class="hint">binary format — click download above to save "${escapeHtml(realName)}"</p>
    </div>`;
}

function updateNavButtons() {
  const keys = hooks.getNavigableKeys();
  const idx = keys.indexOf(pState.key);
  const show = keys.length > 1 && idx !== -1 && !pState.editing;
  $('preview-prev').classList.toggle('hidden', !show);
  $('preview-next').classList.toggle('hidden', !show);
}

export function refreshPreviewPinState() {
  const btn = $('preview-pin');
  if (!btn || !pState.key) return;
  const pinned = isPinned(pState.key);
  btn.classList.toggle('pinned', pinned);
  btn.setAttribute('title', pinned ? 'unpin file' : 'pin file');

  const badge = $('preview-badge');
  if (badge && !isEncryptedKey(pState.key)) {
    if (isPublicAsset(pState.key)) {
      badge.textContent = '🌐 public';
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }
}

function resetPreviewHeader() {
  $('preview-badge').classList.add('hidden');
  $('preview-mode-btn').classList.add('hidden');
  $('preview-wrap-btn').classList.add('hidden');
  $('preview-find-btn').classList.add('hidden');
  $('preview-find-bar').classList.add('hidden');
  $('preview-image-bar').classList.add('hidden');
  $('preview-pdf-bar').classList.add('hidden');
  $('preview-edit').classList.add('hidden');
  $('preview-save').classList.add('hidden');
  $('preview-cancel-edit').classList.add('hidden');
  $('preview-copy').classList.add('hidden');
  $('preview-copy').innerHTML = ICON_COPY;
  $('preview-copy').classList.remove('copied');
  $('preview-truncated-bar').classList.add('hidden');
  $('preview-share').classList.toggle('hidden', isEncryptedKey(pState.key));
  pState.findOpen = false;
  pState.findQuery = '';
  clearFindMarks();
  refreshPreviewPinState();
}

function enterEditMode() {
  if (pState.rawText === null || pState.truncated) return;
  if (pState.isEncrypted && !pState.activePassphrase) return;
  closePreviewFind(false);
  pState.editing = true;
  pState.dirty = false;
  $('preview-edit').classList.add('hidden');
  $('preview-mode-btn').classList.add('hidden');
  $('preview-wrap-btn').classList.add('hidden');
  $('preview-find-btn').classList.add('hidden');
  $('preview-save').classList.remove('hidden');
  $('preview-cancel-edit').classList.remove('hidden');
  updateNavButtons();

  const body = $('preview-body');
  body.innerHTML = `<textarea id="preview-editor-input" class="preview-editor" spellcheck="false"></textarea>`;
  const ta = $('preview-editor-input');
  ta.value = pState.rawText;
  ta.addEventListener('input', () => {
    pState.dirty = ta.value !== pState.rawText;
  });
  ta.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveEditedFile();
    }
  });
  ta.focus();
}

async function confirmDiscardIfDirty() {
  if (!pState.editing || !pState.dirty) return true;
  return showConfirm({
    title: 'discard unsaved changes?',
    message: 'your edits have not been saved yet.',
    okText: 'discard',
    icon: '⚠️',
    danger: true,
  });
}

async function exitEditMode(force = false) {
  if (!force) {
    const ok = await confirmDiscardIfDirty();
    if (!ok) return false;
  }
  pState.editing = false;
  pState.dirty = false;
  $('preview-save').classList.add('hidden');
  $('preview-cancel-edit').classList.add('hidden');
  $('preview-edit').classList.remove('hidden');
  updateNavButtons();
  await renderTextView();
  return true;
}

async function saveEditedFile() {
  const ta = $('preview-editor-input');
  if (!ta || !pState.key) return;
  const updatedText = ta.value;
  const plainBytes = new TextEncoder().encode(updatedText);
  if (plainBytes.byteLength === 0) {
    showToast('file cannot be empty', 'warning');
    return;
  }

  const saveBtn = $('preview-save');
  saveBtn.disabled = true;
  saveBtn.textContent = 'saving…';

  try {
    let payloadBlob;
    let requestContentType = '';

    if (pState.isEncrypted) {
      if (!pState.activePassphrase) throw new Error('Session passphrase missing');
      const encBytes = await encryptBuffer(plainBytes.buffer, pState.activePassphrase);
      payloadBlob = new Blob([encBytes], { type: 'application/octet-stream' });
      requestContentType = 'application/octet-stream';
    } else {
      payloadBlob = new Blob([plainBytes], { type: 'application/octet-stream' });
      requestContentType = '';
    }

    await api('/file/snapshot', {
      method: 'POST',
      body: JSON.stringify({ key: pState.key }),
    }).catch(() => {});

    const presign = await api('/overwrite-url', {
      method: 'POST',
      body: JSON.stringify({
        key: pState.key,
        size: payloadBlob.size,
        content_type: requestContentType,
      }),
    });

    const putRes = await fetch(presign.url, {
      method: 'PUT',
      headers: { 'Content-Type': presign.content_type },
      body: payloadBlob,
    });
    if (!putRes.ok) throw new Error(`Save failed (${putRes.status})`);

    state.thumbCache.delete(pState.key);
    pState.rawText = updatedText;
    pState.dirty = false;
    if (pState.isEncrypted && pState.decryptedFilename) {
      pState.decryptedBlob = new Blob([plainBytes], { type: guessMimeFromName(pState.decryptedFilename) });
    }
    showToast(pState.isEncrypted ? 're-encrypted & saved' : 'changes saved', 'success');
    playSound('success');
    await exitEditMode(true);
    hooks.onSaved();
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast(err.message || 'Save failed', 'error');
    playSound('delete');
  } finally {
    saveBtn.disabled = false;
    saveBtn.textContent = 'save';
  }
}

export function isPreviewFindOpen() {
  return pState.findOpen;
}

export function openPreviewFind() {
  if (!isPreviewOpen() || pState.editing || pState.rawText === null) return;
  pState.findOpen = true;
  $('preview-find-bar').classList.remove('hidden');
  const inp = $('preview-find-input');
  inp.value = pState.findQuery;
  setTimeout(() => {
    inp.focus();
    inp.select();
  }, 30);
}

export function closePreviewFind(rerender = true) {
  if (!pState.findOpen) return;
  pState.findOpen = false;
  pState.findQuery = '';
  $('preview-find-bar').classList.add('hidden');
  $('preview-find-input').value = '';
  clearFindMarks();
  if (rerender && pState.rawText !== null && !pState.editing) {
    renderTextView().catch(() => {});
  }
}

export async function previewFile(key, slideDir = 0) {
  if (pState.editing && pState.dirty) {
    const ok = await confirmDiscardIfDirty();
    if (!ok) return;
  }

  if (pState.controller) {
    try { pState.controller.abort(); } catch (_) {}
  }
  destroyPdfDoc();
  revokeAllBlobUrls();

  const controller = new AbortController();
  pState.controller = controller;
  const reqId = ++pState.requestId;

  state.lastFocused = document.activeElement;
  pState.key = key;
  pState.rawText = null;
  pState.ext = '';
  pState.editing = false;
  pState.dirty = false;
  pState.truncated = false;
  pState.isEncrypted = isEncryptedKey(key);
  pState.activePassphrase = null;
  pState.decryptedBlob = null;
  pState.decryptedFilename = null;
  pState.workbook = null;
  pState.pdfUrl = null;
  pState.pdfDoc = null;

  const modal = $('preview-modal');
  const body = $('preview-body');
  $('preview-title').textContent = displayName(key);
  resetPreviewHeader();
  updateNavButtons();

  body.classList.remove('preview-slide-next', 'preview-slide-prev');
  if (slideDir !== 0) {
    void body.offsetWidth;
    body.classList.add(slideDir > 0 ? 'preview-slide-next' : 'preview-slide-prev');
  }

  body.innerHTML = `
    <div class="preview-loading">
      <div class="spinner-ring"></div>
      <span>loading…</span>
    </div>`;
  openAnimatedModal(modal);

  if (pState.cleanupFocus) pState.cleanupFocus();
  pState.cleanupFocus = trapFocus(modal);
  setTimeout(() => $('preview-close').focus(), 60);

  try {
    const data = await api(`/preview?key=${encodeURIComponent(key)}`, {
      signal: controller.signal,
    });
    if (reqId !== pState.requestId || !isPreviewOpen()) return;

    if (data.type === 'encrypted') {
      const badge = $('preview-badge');
      badge.textContent = '🔒 AES-256';
      badge.classList.remove('hidden');

      const realName = baseDisplayName(key);
      body.innerHTML = '<div class="preview-loading"><div class="spinner-ring"></div><span>fetching encrypted file…</span></div>';
      const resp = await fetch(data.url, { signal: controller.signal });
      if (!resp.ok) throw new Error('Failed to fetch encrypted file');
      const encBuf = await resp.arrayBuffer();
      if (reqId !== pState.requestId || !isPreviewOpen()) return;

      const unlocked = await decryptWithSession(encBuf, realName, {
        title: 'unlock encrypted file',
        desc: `enter passphrase to decrypt "${realName}" in your browser.`,
        okText: 'unlock',
      });
      if (!unlocked || reqId !== pState.requestId) {
        body.innerHTML = '<div class="empty-state"><div class="icon">🔒</div><p>file is locked</p><p class="hint">enter passphrase to view</p></div>';
        return;
      }

      pState.activePassphrase = unlocked.passphrase;
      badge.textContent = '🔓 unlocked';
      $('preview-title').textContent = realName;
      await renderDecryptedBuffer(unlocked.plainBuf, realName, reqId);
      triggerFrostedReveal(body);
      playSound('success');
      return;
    }

    if (data.type === 'text') {
      const ext = data.extension || getFileExtension(key);
      if (data.truncated) {
        $('preview-truncated-text').textContent =
          `showing first ${formatSize(data.preview_bytes)} of ${formatSize(data.total_size)} — download for full file`;
        $('preview-truncated-bar').classList.remove('hidden');
      }
      setupTextCapabilities(data.content ?? '', ext, Boolean(data.truncated), false);
      await renderTextView();
      return;
    }

    if (data.type === 'office') {
      body.innerHTML = '<div class="preview-loading"><div class="spinner-ring"></div><span>rendering document…</span></div>';
      const resp = await fetch(data.url, { signal: controller.signal });
      if (!resp.ok) throw new Error('Failed to fetch document');
      const buf = await resp.arrayBuffer();
      if (reqId !== pState.requestId) return;
      await renderOfficeArrayBuffer(buf, data.subtype);
      return;
    }

    if (data.type === 'archive') {
      body.innerHTML = '<div class="preview-loading"><div class="spinner-ring"></div><span>inspecting archive…</span></div>';
      const resp = await fetch(data.url, { signal: controller.signal });
      if (!resp.ok) throw new Error('Failed to fetch archive');
      const buf = await resp.arrayBuffer();
      if (reqId !== pState.requestId) return;
      await renderZipArrayBuffer(buf);
      return;
    }

    if (data.type === 'binary') {
      const ct = data.content_type || '';
      const url = data.url || '';
      if (ct.startsWith('image/')) {
        renderImageViewer(url, displayName(key));
      } else if (ct === 'application/pdf') {
        const isMobile = window.innerWidth <= 720 || window.matchMedia('(pointer: coarse)').matches;
        pState.pdfMode = isMobile ? 'pdfjs' : 'native';
        await renderPdfView(url, reqId);
      } else if (ct.startsWith('video/')) {
        body.innerHTML = `<video src="${escapeHtml(url)}" controls playsinline preload="metadata"></video>`;
      } else if (ct.startsWith('audio/')) {
        body.innerHTML = `<audio src="${escapeHtml(url)}" controls preload="metadata"></audio>`;
      } else {
        body.innerHTML = `
          <div class="empty-state">
            <div class="icon">👀</div>
            <p>binary format — preview not available</p>
            <p class="hint">download it to open locally</p>
          </div>`;
      }
      return;
    }

    body.innerHTML = '<div class="empty-state"><div class="icon">🤔</div><p>preview not available</p></div>';
  } catch (err) {
    if (err.name === 'AbortError' || reqId !== pState.requestId) return;
    if (err.message === 'Unauthorized') return;
    body.innerHTML = `
      <div class="empty-state">
        <div class="icon">⚠️</div>
        <p>couldn't load preview</p>
        <p class="hint">${escapeHtml(err.message)}</p>
      </div>`;
  }
}

export async function navigatePreview(step) {
  if (!pState.key) return;
  if (pState.editing && pState.dirty) {
    const ok = await confirmDiscardIfDirty();
    if (!ok) return;
  }
  const keys = hooks.getNavigableKeys();
  const idx = keys.indexOf(pState.key);
  if (idx === -1 || keys.length < 2) return;
  const nextIdx = (idx + step + keys.length) % keys.length;
  playSound('pop');
  previewFile(keys[nextIdx], step);
}

export async function closePreview(force = false) {
  const modal = $('preview-modal');
  if (!isModalOpen(modal)) return;
  if (!force && pState.editing && pState.dirty) {
    const ok = await confirmDiscardIfDirty();
    if (!ok) return;
  }
  if (document.fullscreenElement) {
    try { await document.exitFullscreen(); } catch (_) {}
  }
  pState.requestId++;
  if (pState.controller) {
    try { pState.controller.abort(); } catch (_) {}
    pState.controller = null;
  }
  destroyPdfDoc();
  const contentEl = modal.querySelector('.preview-content');
  if (contentEl) {
    contentEl.style.transform = '';
    contentEl.style.transition = '';
  }
  const body = $('preview-body');
  body.querySelectorAll('video, audio').forEach((el) => {
    try { el.pause(); el.src = ''; } catch (_) {}
  });
  closeAnimatedModal(modal, {
    instant: force,
    onClosed: () => {
      if (!isPreviewOpen()) body.innerHTML = '';
    },
  });
  revokeAllBlobUrls();
  pState.rawText = null;
  pState.key = null;
  pState.editing = false;
  pState.dirty = false;
  pState.isEncrypted = false;
  pState.activePassphrase = null;
  pState.decryptedBlob = null;
  pState.decryptedFilename = null;
  pState.workbook = null;
  pState.pdfDoc = null;
  pState.pdfUrl = null;
  pState.findOpen = false;
  pState.findQuery = '';
  clearFindMarks();
  if (pState.cleanupFocus) pState.cleanupFocus();
  pState.cleanupFocus = null;
  if (state.lastFocused && document.contains(state.lastFocused)) {
    try { state.lastFocused.focus(); } catch (_) {}
  }
}

export function isPreviewOpen() {
  return isModalOpen($('preview-modal'));
}

export function isPreviewEditing() {
  return pState.editing;
}

export function getCurrentPreviewKey() {
  return pState.key;
}

export function initPreview(callbacks) {
  hooks = { ...hooks, ...callbacks };

  $('preview-close').addEventListener('click', () => closePreview(false));
  $('preview-modal').querySelector('[data-close-preview]').addEventListener('click', () => closePreview(false));

  const previewModal = $('preview-modal');
  const previewContent = previewModal.querySelector('.preview-content');
  const dragTargets = [
    previewModal.querySelector('.modal-drag-handle'),
    previewModal.querySelector('.preview-title-wrap'),
  ].filter(Boolean);

  let sheetStartY = 0;
  let sheetDeltaY = 0;
  let sheetSwiping = false;

  dragTargets.forEach((el) => {
    el.addEventListener('touchstart', (e) => {
      if (window.innerWidth > 720 || e.touches.length !== 1) return;
      sheetStartY = e.touches[0].clientY;
      sheetDeltaY = 0;
      sheetSwiping = true;
      previewContent.style.transition = 'none';
    }, { passive: true });

    el.addEventListener('touchmove', (e) => {
      if (!sheetSwiping || e.touches.length !== 1) return;
      const dy = e.touches[0].clientY - sheetStartY;
      if (dy > 0) {
        sheetDeltaY = dy;
        previewContent.style.transform = `translateY(${dy}px)`;
      } else {
        sheetDeltaY = 0;
        previewContent.style.transform = '';
      }
    }, { passive: true });

    const endSwipe = () => {
      if (!sheetSwiping) return;
      sheetSwiping = false;
      if (sheetDeltaY > 90) {
        previewContent.style.transition = '';
        previewContent.style.transform = '';
        closePreview(false);
      } else {
        previewContent.style.transition = 'transform 0.25s cubic-bezier(0.22, 1, 0.36, 1)';
        previewContent.style.transform = '';
        setTimeout(() => { previewContent.style.transition = ''; }, 260);
      }
      sheetDeltaY = 0;
    };

    el.addEventListener('touchend', endSwipe, { passive: true });
    el.addEventListener('touchcancel', endSwipe, { passive: true });
  });
  $('preview-prev').addEventListener('click', () => navigatePreview(-1));
  $('preview-next').addEventListener('click', () => navigatePreview(1));
  $('preview-edit').addEventListener('click', () => { playSound('pop'); enterEditMode(); });
  $('preview-cancel-edit').addEventListener('click', () => { playSound('pop'); exitEditMode(false); });
  $('preview-save').addEventListener('click', saveEditedFile);

  $('preview-pin').addEventListener('click', async () => {
    if (!pState.key) return;
    playSound('pop');
    await hooks.onTogglePin(pState.key);
    refreshPreviewPinState();
  });

  $('preview-info').addEventListener('click', () => {
    if (!pState.key) return;
    playSound('pop');
    hooks.onOpenInfo(pState.key);
  });

  $('preview-mode-btn').addEventListener('click', async () => {
    pState.mode = pState.mode === 'rich' ? 'raw' : 'rich';
    if (pState.mode === 'rich' && ['csv', 'tsv', 'svg', 'html', 'htm'].includes(pState.ext)) {
      closePreviewFind(false);
    }
    playSound('pop');
    await renderTextView();
  });

  $('preview-wrap-btn').addEventListener('click', () => {
    pState.wordWrap = !pState.wordWrap;
    const wrap = $('preview-body').querySelector('.code-viewer-wrap');
    if (wrap) wrap.classList.toggle('nowrap', !pState.wordWrap);
    $('preview-wrap-btn').textContent = pState.wordWrap ? 'nowrap' : 'wrap';
    playSound('pop');
  });

  $('preview-find-btn').addEventListener('click', () => {
    playSound('pop');
    if (pState.findOpen) closePreviewFind(true);
    else openPreviewFind();
  });

  $('preview-find-close').addEventListener('click', () => {
    playSound('pop');
    closePreviewFind(true);
  });

  const debouncedPreviewFind = debounce(() => {
    renderTextView().catch(() => {});
  }, 140);

  $('preview-find-input').addEventListener('input', (e) => {
    pState.findQuery = e.target.value;
    debouncedPreviewFind();
  });

  $('preview-find-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      activateFindHit(pState.findIndex + (e.shiftKey ? -1 : 1));
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closePreviewFind(true);
    }
  });

  $('preview-find-prev').addEventListener('click', () => activateFindHit(pState.findIndex - 1));
  $('preview-find-next').addEventListener('click', () => activateFindHit(pState.findIndex + 1));

  $('img-zoom-in').addEventListener('click', () => {
    pState.imgZoom = Math.min(4, Number((pState.imgZoom + 0.35).toFixed(2)));
    applyImageTransform();
    playSound('pop');
  });
  $('img-zoom-out').addEventListener('click', () => {
    pState.imgZoom = Math.max(0.5, Number((pState.imgZoom - 0.35).toFixed(2)));
    if (pState.imgZoom <= 1) {
      pState.imgPanX = 0;
      pState.imgPanY = 0;
    }
    applyImageTransform();
    playSound('pop');
  });
  $('img-rotate').addEventListener('click', () => {
    pState.imgRotate = (pState.imgRotate + 90) % 360;
    applyImageTransform();
    playSound('pop');
  });
  $('img-reset').addEventListener('click', () => {
    resetImageTransform();
    playSound('pop');
  });
  $('img-fullscreen').addEventListener('click', () => {
    const stage = $('img-viewer-stage');
    if (!stage) return;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else stage.requestFullscreen?.().catch(() => {});
  });

  $('pdf-prev').addEventListener('click', () => {
    playSound('pop');
    renderPdfPage(pState.pdfPage - 1).catch(() => {});
  });
  $('pdf-next').addEventListener('click', () => {
    playSound('pop');
    renderPdfPage(pState.pdfPage + 1).catch(() => {});
  });
  $('pdf-zoom-in').addEventListener('click', () => {
    pState.pdfScale = Math.min(2.6, Number((pState.pdfScale + 0.25).toFixed(2)));
    playSound('pop');
    renderPdfPage(pState.pdfPage).catch(() => {});
  });
  $('pdf-zoom-out').addEventListener('click', () => {
    pState.pdfScale = Math.max(0.6, Number((pState.pdfScale - 0.25).toFixed(2)));
    playSound('pop');
    renderPdfPage(pState.pdfPage).catch(() => {});
  });
  $('pdf-native-toggle').addEventListener('click', () => {
    if (!pState.pdfUrl) return;
    pState.pdfMode = pState.pdfMode === 'pdfjs' ? 'native' : 'pdfjs';
    playSound('pop');
    renderPdfView(pState.pdfUrl, pState.requestId).catch((err) => {
      showToast(err.message || 'PDF render failed', 'error');
    });
  });

  $('preview-share').addEventListener('click', () => {
    if (pState.key) hooks.onShare(pState.key);
  });

  $('preview-download').addEventListener('click', () => {
    if (pState.decryptedBlob && pState.decryptedFilename) {
      const url = URL.createObjectURL(pState.decryptedBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = pState.decryptedFilename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      showToast(`downloading ${pState.decryptedFilename}`, 'success');
      return;
    }
    if (pState.key) hooks.onDownload(pState.key);
  });

  $('preview-copy').addEventListener('click', async () => {
    if (pState.rawText === null) return;
    try {
      await copyTextToClipboard(pState.rawText);
      const btn = $('preview-copy');
      btn.innerHTML = ICON_CHECK;
      btn.classList.add('copied');
      playSound('pop');
      setTimeout(() => {
        btn.innerHTML = ICON_COPY;
        btn.classList.remove('copied');
      }, 1400);
    } catch (_) {
      showToast('copy failed', 'error');
    }
  });
}