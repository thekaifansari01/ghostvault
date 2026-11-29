import {
  $, state, api, ICON_COPY, ICON_CHECK,
  escapeHtml, formatSize, displayName, baseDisplayName, getFileExtension,
  isEncryptedKey, playSound, showToast, trapFocus, copyTextToClipboard, loadScript,
} from './api.js';
import { decryptBuffer, promptPassphrase } from './crypto.js';

const MARKED_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/marked/12.0.2/marked.min.js';
const PURIFY_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/dompurify/3.1.6/purify.min.js';
const XLSX_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
const MAMMOTH_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.8.0/mammoth.browser.min.js';
const JSZIP_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js';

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
  decryptedBlob: null,
  decryptedFilename: null,
  workbook: null,
  activeSheet: 0,
};

let hooks = {
  getNavigableKeys: () => [],
  onDownload: () => {},
  onShare: () => {},
  onSaved: () => {},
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

function renderCodeBlock(text, ext) {
  const body = $('preview-body');
  const lang = extToPrismLang(ext);
  const cls = lang ? ` class="language-${lang}"` : '';
  body.innerHTML = `<pre${cls}><code${cls}>${escapeHtml(text)}</code></pre>`;
  if (lang && window.Prism && typeof window.Prism.highlightElement === 'function') {
    const codeEl = body.querySelector('code');
    if (codeEl) {
      try { window.Prism.highlightElement(codeEl); } catch (_) {}
    }
  }
}

async function renderTextView() {
  const body = $('preview-body');
  const modeBtn = $('preview-mode-btn');
  const text = pState.rawText ?? '';
  const ext = pState.ext;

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
  }

  renderCodeBlock(text, ext);
}

function setupTextCapabilities(text, ext, truncated, isDecrypted) {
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
  }

  $('preview-copy').classList.remove('hidden');
  $('preview-edit').classList.toggle('hidden', truncated || isDecrypted);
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

async function renderDecryptedBuffer(buf, realName) {
  const ext = getFileExtension(realName);
  const body = $('preview-body');

  const imgMimes = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif' };
  const vidMimes = { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/mp4', ogv: 'video/ogg' };
  const audMimes = { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac', m4a: 'audio/mp4', aac: 'audio/aac', opus: 'audio/opus' };

  const mime = imgMimes[ext] || vidMimes[ext] || audMimes[ext] || (ext === 'pdf' ? 'application/pdf' : 'application/octet-stream');
  pState.decryptedBlob = new Blob([buf], { type: mime });
  pState.decryptedFilename = realName;

  if (imgMimes[ext]) {
    const url = trackBlobUrl(pState.decryptedBlob);
    body.innerHTML = `<img src="${escapeHtml(url)}" alt="${escapeHtml(realName)}">`;
    return;
  }
  if (ext === 'pdf') {
    const url = trackBlobUrl(pState.decryptedBlob);
    body.innerHTML = `<iframe src="${escapeHtml(url)}" title="PDF preview"></iframe>`;
    return;
  }
  if (vidMimes[ext]) {
    const url = trackBlobUrl(pState.decryptedBlob);
    body.innerHTML = `<video src="${escapeHtml(url)}" controls playsinline></video>`;
    return;
  }
  if (audMimes[ext]) {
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

function resetPreviewHeader() {
  $('preview-badge').classList.add('hidden');
  $('preview-mode-btn').classList.add('hidden');
  $('preview-edit').classList.add('hidden');
  $('preview-save').classList.add('hidden');
  $('preview-cancel-edit').classList.add('hidden');
  $('preview-copy').classList.add('hidden');
  $('preview-copy').innerHTML = ICON_COPY;
  $('preview-copy').classList.remove('copied');
  $('preview-truncated-bar').classList.add('hidden');
  $('preview-share').classList.toggle('hidden', isEncryptedKey(pState.key));
}

function enterEditMode() {
  if (pState.rawText === null || pState.truncated) return;
  pState.editing = true;
  $('preview-edit').classList.add('hidden');
  $('preview-mode-btn').classList.add('hidden');
  $('preview-save').classList.remove('hidden');
  $('preview-cancel-edit').classList.remove('hidden');
  updateNavButtons();

  const body = $('preview-body');
  body.innerHTML = `<textarea id="preview-editor-input" class="preview-editor" spellcheck="false"></textarea>`;
  const ta = $('preview-editor-input');
  ta.value = pState.rawText;
  ta.focus();
}

async function exitEditMode() {
  pState.editing = false;
  $('preview-save').classList.add('hidden');
  $('preview-cancel-edit').classList.add('hidden');
  $('preview-edit').classList.remove('hidden');
  updateNavButtons();
  await renderTextView();
}

async function saveEditedFile() {
  const ta = $('preview-editor-input');
  if (!ta || !pState.key) return;
  const updatedText = ta.value;
  const blob = new Blob([updatedText], { type: 'text/plain; charset=utf-8' });
  if (blob.size === 0) {
    showToast('file cannot be empty', 'warning');
    return;
  }

  const saveBtn = $('preview-save');
  saveBtn.disabled = true;
  saveBtn.textContent = 'saving…';

  try {
    const presign = await api('/overwrite-url', {
      method: 'POST',
      body: JSON.stringify({
        key: pState.key,
        size: blob.size,
        content_type: 'text/plain; charset=utf-8',
      }),
    });
    const putRes = await fetch(presign.url, {
      method: 'PUT',
      headers: { 'Content-Type': presign.content_type },
      body: blob,
    });
    if (!putRes.ok) throw new Error(`Save failed (${putRes.status})`);

    pState.rawText = updatedText;
    showToast('changes saved', 'success');
    playSound('success');
    await exitEditMode();
    hooks.onSaved();
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast(err.message || 'Save failed', 'error');
    playSound('delete');
  } finally {
    saveBtn.disabled = false;
    saveBtn.textContent = 'save';
  }
}

export async function previewFile(key) {
  if (pState.controller) {
    try { pState.controller.abort(); } catch (_) {}
  }
  revokeAllBlobUrls();

  const controller = new AbortController();
  pState.controller = controller;
  const reqId = ++pState.requestId;

  state.lastFocused = document.activeElement;
  pState.key = key;
  pState.rawText = null;
  pState.ext = '';
  pState.editing = false;
  pState.truncated = false;
  pState.decryptedBlob = null;
  pState.decryptedFilename = null;
  pState.workbook = null;

  const modal = $('preview-modal');
  const body = $('preview-body');
  $('preview-title').textContent = displayName(key);
  resetPreviewHeader();
  updateNavButtons();

  body.innerHTML = `
    <div class="preview-loading">
      <div class="spinner-ring"></div>
      <span>loading…</span>
    </div>`;
  modal.classList.remove('hidden');

  if (pState.cleanupFocus) pState.cleanupFocus();
  pState.cleanupFocus = trapFocus(modal);
  setTimeout(() => $('preview-close').focus(), 60);

  try {
    const data = await api(`/preview?key=${encodeURIComponent(key)}`, {
      signal: controller.signal,
    });
    if (reqId !== pState.requestId || modal.classList.contains('hidden')) return;

    if (data.type === 'encrypted') {
      const badge = $('preview-badge');
      badge.textContent = '🔒 AES-256';
      badge.classList.remove('hidden');

      const realName = baseDisplayName(key);
      const pass = await promptPassphrase({
        mode: 'decrypt',
        title: 'unlock encrypted file',
        desc: `enter passphrase to decrypt "${realName}" in your browser.`,
        okText: 'unlock',
      });
      if (!pass || reqId !== pState.requestId) {
        body.innerHTML = '<div class="empty-state"><div class="icon">🔒</div><p>file is locked</p><p class="hint">enter passphrase to view</p></div>';
        return;
      }

      body.innerHTML = '<div class="preview-loading"><div class="spinner-ring"></div><span>decrypting locally…</span></div>';
      const resp = await fetch(data.url, { signal: controller.signal });
      if (!resp.ok) throw new Error('Failed to fetch encrypted file');
      const encBuf = await resp.arrayBuffer();
      const plainBuf = await decryptBuffer(encBuf, pass);
      if (reqId !== pState.requestId) return;

      badge.textContent = '🔓 unlocked';
      $('preview-title').textContent = realName;
      await renderDecryptedBuffer(plainBuf, realName);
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
        body.innerHTML = `<img src="${escapeHtml(url)}" alt="${escapeHtml(displayName(key))}" loading="lazy">`;
      } else if (ct === 'application/pdf') {
        body.innerHTML = `<iframe src="${escapeHtml(url)}" title="PDF preview"></iframe>`;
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

export function navigatePreview(step) {
  if (pState.editing || !pState.key) return;
  const keys = hooks.getNavigableKeys();
  const idx = keys.indexOf(pState.key);
  if (idx === -1 || keys.length < 2) return;
  const nextIdx = (idx + step + keys.length) % keys.length;
  playSound('pop');
  previewFile(keys[nextIdx]);
}

export function closePreview() {
  const modal = $('preview-modal');
  if (modal.classList.contains('hidden')) return;
  pState.requestId++;
  if (pState.controller) {
    try { pState.controller.abort(); } catch (_) {}
    pState.controller = null;
  }
  modal.classList.add('hidden');
  const body = $('preview-body');
  body.querySelectorAll('video, audio').forEach((el) => {
    try { el.pause(); el.src = ''; } catch (_) {}
  });
  body.innerHTML = '';
  revokeAllBlobUrls();
  pState.rawText = null;
  pState.key = null;
  pState.editing = false;
  pState.decryptedBlob = null;
  pState.decryptedFilename = null;
  pState.workbook = null;
  if (pState.cleanupFocus) pState.cleanupFocus();
  pState.cleanupFocus = null;
  if (state.lastFocused && document.contains(state.lastFocused)) {
    try { state.lastFocused.focus(); } catch (_) {}
  }
}

export function isPreviewOpen() {
  return !$('preview-modal').classList.contains('hidden');
}

export function isPreviewEditing() {
  return pState.editing;
}

export function getCurrentPreviewKey() {
  return pState.key;
}

export function initPreview(callbacks) {
  hooks = { ...hooks, ...callbacks };

  $('preview-close').addEventListener('click', closePreview);
  $('preview-modal').querySelector('[data-close-preview]').addEventListener('click', closePreview);
  $('preview-prev').addEventListener('click', () => navigatePreview(-1));
  $('preview-next').addEventListener('click', () => navigatePreview(1));
  $('preview-edit').addEventListener('click', () => { playSound('pop'); enterEditMode(); });
  $('preview-cancel-edit').addEventListener('click', () => { playSound('pop'); exitEditMode(); });
  $('preview-save').addEventListener('click', saveEditedFile);

  $('preview-mode-btn').addEventListener('click', async () => {
    pState.mode = pState.mode === 'rich' ? 'raw' : 'rich';
    playSound('pop');
    await renderTextView();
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
      setTimeout(() => URL.revokeObjectURL(url), 10000);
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