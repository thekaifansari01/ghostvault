import {
  $, state, api, MAX_FILE_SIZE, MAX_TOTAL_FILES, ICON_X,
  escapeHtml, formatSize, getFileMeta, displayName, splitKeyPath,
  uid, playSound, triggerHaptic, showToast, showConfirm, loadScript, debounce,
} from './api.js';
import { encryptFile, promptPassphrase } from './crypto.js';

const MAX_CONCURRENT_UPLOADS = 3;
const PRESIGN_BATCH_SIZE = 40;
const JSZIP_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js';

let onFilesChangedCallback = null;
let debouncedRefresh = null;

function fireConfetti() {
  if (!window.confetti) return;
  try {
    confetti({
      particleCount: 70,
      spread: 68,
      origin: { y: 0.6 },
      colors: state.theme === 'matcha'
        ? ['#a3e635', '#22c55e', '#4ade80']
        : ['#a855f7', '#ec4899', '#22d3ee'],
    });
  } catch (_) {}
}

export function hasActiveTransfers() {
  return state.uploadQueue.some((t) => t.status === 'uploading' || t.status === 'queued' || t.status === 'working');
}

function updateDockHeader() {
  const titleEl = $('upload-dock-title');
  if (!titleEl) return;
  const total = state.uploadQueue.length;
  const active = state.uploadQueue.filter((t) => t.status === 'uploading' || t.status === 'queued' || t.status === 'working').length;
  const done = state.uploadQueue.filter((t) => t.status === 'done').length;
  const failed = state.uploadQueue.filter((t) => t.status === 'error').length;

  if (active > 0) {
    titleEl.textContent = `transfers ${done}/${total}…`;
  } else if (failed > 0) {
    titleEl.textContent = `${done} done · ${failed} failed`;
  } else {
    titleEl.textContent = `${done} ${done === 1 ? 'transfer' : 'transfers'} complete`;
  }
}

function hideQueueIfDone() {
  const remaining = state.uploadQueue.some((t) =>
    t.status === 'uploading' || t.status === 'queued' || t.status === 'working' || t.status === 'error',
  );
  if (!remaining) {
    $('upload-queue').classList.add('hidden');
    $('upload-dock-list').innerHTML = '';
    state.uploadQueue = [];
  }
}

function renderTaskItem(task) {
  const listEl = $('upload-dock-list');
  let el = listEl.querySelector(`[data-upload-id="${task.id}"]`);
  const meta = task.kind === 'zip'
    ? { icon: '📦', cls: 'file-icon-archive' }
    : getFileMeta(task.displayLabel || task.file?.name || '');

  if (!el) {
    el = document.createElement('div');
    el.className = 'upload-item';
    el.dataset.uploadId = task.id;
    el.innerHTML = `
      <div class="upload-item-icon ${meta.cls}">${meta.icon}</div>
      <div class="upload-item-body">
        <div class="upload-item-name" title="${escapeHtml(task.displayLabel)}">${escapeHtml(task.displayLabel)}</div>
        <div class="upload-item-meta">
          <span class="upload-item-size">${escapeHtml(task.sizeLabel || formatSize(task.file?.size || 0))}</span>
          <span class="upload-item-speed"></span>
          <span class="upload-item-pct">0%</span>
        </div>
        <div class="upload-item-progress">
          <div class="upload-item-bar"></div>
        </div>
      </div>
      <button type="button" class="upload-item-cancel" aria-label="Cancel">${ICON_X}</button>
    `;
    el.querySelector('.upload-item-cancel').addEventListener('click', () => cancelTask(task));
    listEl.appendChild(el);
  }

  const bar = el.querySelector('.upload-item-bar');
  const pctEl = el.querySelector('.upload-item-pct');
  const speedEl = el.querySelector('.upload-item-speed');
  const sizeEl = el.querySelector('.upload-item-size');
  const cancelBtn = el.querySelector('.upload-item-cancel');

  el.classList.remove('done', 'error');
  bar.style.width = task.progress + '%';
  speedEl.textContent = task.speedText || '';
  if (task.sizeLabel) sizeEl.textContent = task.sizeLabel;

  if (task.status === 'uploading' || task.status === 'queued' || task.status === 'working') {
    pctEl.textContent = task.status === 'queued' ? 'queued' : (task.statusText || `${task.progress}%`);
    cancelBtn.innerHTML = ICON_X;
    cancelBtn.disabled = false;
    cancelBtn.style.opacity = '';
  } else if (task.status === 'done') {
    el.classList.add('done');
    bar.style.width = '100%';
    speedEl.textContent = '';
    pctEl.textContent = 'done';
    cancelBtn.innerHTML = '✓';
    cancelBtn.disabled = true;
    cancelBtn.style.opacity = '0.5';
  } else if (task.status === 'error') {
    el.classList.add('error');
    speedEl.textContent = '';
    pctEl.textContent = 'failed';
    cancelBtn.innerHTML = ICON_X;
    cancelBtn.disabled = false;
    cancelBtn.style.opacity = '';
  } else if (task.status === 'cancelled') {
    el.style.opacity = '0.5';
    speedEl.textContent = '';
    pctEl.textContent = 'cancelled';
    cancelBtn.disabled = true;
  }
}

function cancelTask(task) {
  if (task.status === 'uploading' || task.status === 'working') {
    task.status = 'cancelled';
    if (task.abortController) {
      try { task.abortController.abort(); } catch (_) {}
    }
    if (task.xhr) {
      try { task.xhr.abort(); } catch (_) {}
    }
    renderTaskItem(task);
  } else if (task.status === 'queued') {
    task.status = 'cancelled';
    renderTaskItem(task);
    pumpQueue();
  } else if (task.status === 'error') {
    const el = $('upload-dock-list').querySelector(`[data-upload-id="${task.id}"]`);
    if (el) el.remove();
    state.uploadQueue = state.uploadQueue.filter((t) => t.id !== task.id);
    updateDockHeader();
  }
  hideQueueIfDone();
  playSound('delete');
}

function scheduleDockAutoHide() {
  const hasActive = hasActiveTransfers();
  const hasErrors = state.uploadQueue.some((t) => t.status === 'error');
  if (!hasActive && !hasErrors && state.uploadQueue.length) {
    if (state.dockHideTimer) clearTimeout(state.dockHideTimer);
    state.dockHideTimer = setTimeout(hideQueueIfDone, 2400);
  }
}

function pumpQueue() {
  while (state.activeUploads < MAX_CONCURRENT_UPLOADS) {
    const next = state.uploadQueue.find((t) => t.kind === 'upload' && t.status === 'queued' && t.presign);
    if (!next) break;
    startPresignedUpload(next);
  }
  updateDockHeader();
  scheduleDockAutoHide();
}

function startPresignedUpload(task) {
  task.status = 'uploading';
  state.activeUploads++;
  renderTaskItem(task);
  updateDockHeader();

  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    state.activeUploads = Math.max(0, state.activeUploads - 1);
    pumpQueue();
  };

  const xhr = new XMLHttpRequest();
  task.xhr = xhr;
  xhr.open('PUT', task.presign.url);
  xhr.setRequestHeader('Content-Type', task.presign.content_type || 'application/octet-stream');
  xhr.timeout = 600000;

  let lastTime = Date.now();
  let lastLoaded = 0;

  xhr.upload.onprogress = (e) => {
    if (!e.lengthComputable) return;
    const now = Date.now();
    const dt = (now - lastTime) / 1000;
    if (dt >= 0.35) {
      const bps = (e.loaded - lastLoaded) / dt;
      if (bps > 0) task.speedText = formatSize(bps) + '/s';
      lastTime = now;
      lastLoaded = e.loaded;
    }
    task.progress = Math.min(99, Math.round((e.loaded / e.total) * 100));
    renderTaskItem(task);
  };

  xhr.onload = () => {
    task.xhr = null;
    if (xhr.status >= 200 && xhr.status < 300) {
      task.status = 'done';
      task.progress = 100;
      task.speedText = '';
      renderTaskItem(task);
      const stillRunning = state.uploadQueue.some((t) => t.kind === 'upload' && (t.status === 'queued' || t.status === 'uploading'));
      if (!stillRunning) {
        const batchDone = state.uploadQueue.filter((t) => t.kind === 'upload' && t.status === 'done').length;
        showToast(batchDone > 1 ? `${batchDone} files uploaded` : `${task.file.name} uploaded`, 'success');
        playSound('success');
        triggerHaptic();
        fireConfetti();
        if (onFilesChangedCallback) onFilesChangedCallback();
      } else if (debouncedRefresh) {
        debouncedRefresh();
      }
    } else {
      task.status = 'error';
      task.error = `Upload failed (${xhr.status})`;
      renderTaskItem(task);
      showToast(`${task.file.name}: ${task.error}`, 'error');
      playSound('delete');
    }
    finish();
  };

  xhr.onerror = () => {
    task.xhr = null;
    task.status = 'error';
    task.error = 'Network or CORS error';
    renderTaskItem(task);
    showToast(`${task.file.name}: ${task.error}`, 'error');
    playSound('delete');
    finish();
  };

  xhr.ontimeout = () => {
    task.xhr = null;
    task.status = 'error';
    task.error = 'Upload timed out';
    renderTaskItem(task);
    showToast(`${task.file.name}: ${task.error}`, 'error');
    playSound('delete');
    finish();
  };

  xhr.onabort = () => {
    task.xhr = null;
    task.status = 'cancelled';
    renderTaskItem(task);
    finish();
  };

  xhr.send(task.file);
}

function resolveTargetFolder(relativePath, baseFolder, mode) {
  if (mode === 'flat') return baseFolder || '';
  const clean = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const idx = clean.lastIndexOf('/');
  const relDir = idx > 0 ? clean.slice(0, idx) : '';
  if (baseFolder && relDir) return `${baseFolder}/${relDir}`;
  return relDir || baseFolder || '';
}

export async function enqueueUploadEntries(entries, { targetFolder = '', mode = 'flat', encrypt = false } = {}) {
  if (!navigator.onLine) {
    showToast("you're offline — can't upload now", 'error');
    return;
  }
  if (!entries || !entries.length) return;

  if (state.files.length + entries.length > MAX_TOTAL_FILES) {
    showToast(`too many files (max ${MAX_TOTAL_FILES} in vault)`, 'warning');
    return;
  }

  const empty = entries.filter((e) => e.file.size === 0);
  if (empty.length) {
    showToast(`skipped ${empty.length} empty ${empty.length === 1 ? 'file' : 'files'}`, 'warning');
  }

  const maxAllowed = encrypt ? MAX_FILE_SIZE - 128 : MAX_FILE_SIZE;
  const oversized = entries.filter((e) => e.file.size > maxAllowed);
  if (oversized.length) {
    const names = oversized.slice(0, 2).map((e) => e.file.name).join(', ');
    showToast(`too large (max 100 MB): ${names}`, 'error', 4500);
  }

  const valid = entries.filter((e) => e.file.size > 0 && e.file.size <= maxAllowed);
  if (!valid.length) return;

  let passphrase = null;
  if (encrypt) {
    passphrase = await promptPassphrase({
      mode: 'encrypt',
      title: 'encrypt before upload',
      desc: `set a passphrase for ${valid.length} ${valid.length === 1 ? 'file' : 'files'}. remember it — GhostVault never stores it.`,
      okText: 'encrypt & upload',
    });
    if (!passphrase) return;
  }

  if (state.dockHideTimer) {
    clearTimeout(state.dockHideTimer);
    state.dockHideTimer = null;
  }

  const prepared = [];
  for (const item of valid) {
    let fileObj = item.file;
    if (passphrase) {
      try {
        fileObj = await encryptFile(fileObj, passphrase);
      } catch (err) {
        showToast(`encryption failed for ${item.file.name}`, 'error');
        continue;
      }
    }
    const folder = resolveTargetFolder(item.relativePath, targetFolder, mode);
    const task = {
      id: uid(),
      kind: 'upload',
      file: fileObj,
      folder,
      displayLabel: folder ? `${folder}/${fileObj.name}` : fileObj.name,
      sizeLabel: formatSize(fileObj.size),
      status: 'queued',
      progress: 0,
      speedText: '',
      presign: null,
      xhr: null,
      abortController: null,
    };
    prepared.push(task);
    state.uploadQueue.push(task);
    renderTaskItem(task);
  }

  passphrase = null;
  if (!prepared.length) return;

  $('upload-queue').classList.remove('hidden');
  updateDockHeader();

  for (let i = 0; i < prepared.length; i += PRESIGN_BATCH_SIZE) {
    const chunk = prepared.slice(i, i + PRESIGN_BATCH_SIZE).filter((t) => t.status !== 'cancelled');
    if (!chunk.length) continue;

    try {
      const res = await api('/upload-urls-batch', {
        method: 'POST',
        body: JSON.stringify({
          items: chunk.map((t) => ({
            filename: t.file.name,
            size: t.file.size,
            content_type: t.file.type || 'application/octet-stream',
            folder: t.folder,
          })),
        }),
      });
      const signed = Array.isArray(res.items) ? res.items : [];
      chunk.forEach((task, idx) => {
        if (task.status === 'cancelled') return;
        if (signed[idx]) {
          task.presign = signed[idx];
        } else {
          task.status = 'error';
          renderTaskItem(task);
        }
      });
      pumpQueue();
    } catch (err) {
      if (err.message === 'Unauthorized') return;
      chunk.forEach((task) => {
        if (task.status !== 'cancelled') {
          task.status = 'error';
          renderTaskItem(task);
        }
      });
      showToast(err.message || 'Upload setup failed', 'error');
      playSound('delete');
    }
  }
}

export async function downloadAsZip(fileObjects, zipName, stripPrefix = '') {
  if (!fileObjects || !fileObjects.length) {
    showToast('no files to zip', 'warning');
    return;
  }
  if (!navigator.onLine) {
    showToast("you're offline — can't download now", 'error');
    return;
  }

  if (state.dockHideTimer) {
    clearTimeout(state.dockHideTimer);
    state.dockHideTimer = null;
  }

  const controller = new AbortController();
  const task = {
    id: uid(),
    kind: 'zip',
    displayLabel: zipName,
    sizeLabel: `${fileObjects.length} ${fileObjects.length === 1 ? 'file' : 'files'}`,
    status: 'working',
    statusText: 'preparing…',
    progress: 2,
    speedText: '',
    abortController: controller,
  };
  state.uploadQueue.push(task);
  renderTaskItem(task);
  $('upload-queue').classList.remove('hidden');
  updateDockHeader();

  try {
    await loadScript(JSZIP_CDN);
    if (!window.JSZip) throw new Error('ZIP engine unavailable');
    const zip = new window.JSZip();

    const urlMap = {};
    const keys = fileObjects.map((f) => f.key);
    for (let i = 0; i < keys.length; i += 80) {
      if (task.status === 'cancelled') return;
      const res = await api('/download-batch', {
        method: 'POST',
        signal: controller.signal,
        body: JSON.stringify({ keys: keys.slice(i, i + 80), inline: false }),
      });
      Object.assign(urlMap, res.urls || {});
    }

    const usedPaths = new Set();
    let completed = 0;
    let cursor = 0;

    const worker = async () => {
      while (cursor < fileObjects.length) {
        if (task.status === 'cancelled') return;
        const item = fileObjects[cursor++];
        const url = urlMap[item.key];
        if (!url) continue;

        const resp = await fetch(url, { signal: controller.signal });
        if (!resp.ok) throw new Error(`Failed to fetch ${displayName(item.key)}`);
        const buf = await resp.arrayBuffer();

        const { folder } = splitKeyPath(item.key);
        let relFolder = folder;
        if (stripPrefix && relFolder === stripPrefix) {
          relFolder = '';
        } else if (stripPrefix && relFolder.startsWith(stripPrefix + '/')) {
          relFolder = relFolder.slice(stripPrefix.length + 1);
        }

        const cleanName = displayName(item.key);
        let zipPath = relFolder ? `${relFolder}/${cleanName}` : cleanName;
        if (usedPaths.has(zipPath)) {
          const dot = cleanName.lastIndexOf('.');
          const stem = dot > 0 ? cleanName.slice(0, dot) : cleanName;
          const ext = dot > 0 ? cleanName.slice(dot) : '';
          let n = 2;
          while (usedPaths.has(relFolder ? `${relFolder}/${stem}_${n}${ext}` : `${stem}_${n}${ext}`)) n++;
          zipPath = relFolder ? `${relFolder}/${stem}_${n}${ext}` : `${stem}_${n}${ext}`;
        }
        usedPaths.add(zipPath);
        zip.file(zipPath, buf);

        completed++;
        task.progress = Math.min(88, Math.round((completed / fileObjects.length) * 85) + 3);
        task.statusText = `${completed}/${fileObjects.length}`;
        renderTaskItem(task);
      }
    };

    const workers = Array.from({ length: Math.min(3, fileObjects.length) }, () => worker());
    await Promise.all(workers);

    if (task.status === 'cancelled') return;

    task.statusText = 'packing…';
    task.progress = 92;
    renderTaskItem(task);

    const blob = await zip.generateAsync({ type: 'blob' }, (meta) => {
      task.progress = Math.min(99, 90 + Math.round(meta.percent * 0.09));
      renderTaskItem(task);
    });

    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = zipName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 15000);

    task.status = 'done';
    task.progress = 100;
    task.sizeLabel = formatSize(blob.size);
    renderTaskItem(task);
    showToast(`downloaded ${zipName}`, 'success');
    playSound('success');
  } catch (err) {
    if (err.name === 'AbortError' || task.status === 'cancelled') {
      task.status = 'cancelled';
      renderTaskItem(task);
    } else {
      task.status = 'error';
      renderTaskItem(task);
      showToast(err.message || 'ZIP download failed', 'error');
      playSound('delete');
    }
  } finally {
    updateDockHeader();
    scheduleDockAutoHide();
  }
}

export function abortAllTransfers() {
  if (state.dockHideTimer) {
    clearTimeout(state.dockHideTimer);
    state.dockHideTimer = null;
  }
  for (const task of state.uploadQueue) {
    task.status = 'cancelled';
    if (task.abortController) {
      try { task.abortController.abort(); } catch (_) {}
    }
    if (task.xhr) {
      try { task.xhr.abort(); } catch (_) {}
    }
  }
  state.uploadQueue = [];
  state.activeUploads = 0;
  $('upload-dock-list').innerHTML = '';
  $('upload-queue').classList.add('hidden');
}

export function initUploads({ onFilesChanged }) {
  onFilesChangedCallback = onFilesChanged;
  debouncedRefresh = debounce(() => {
    if (onFilesChangedCallback) onFilesChangedCallback();
  }, 1600);

  const closeBtn = $('upload-dock-close');
  if (closeBtn) {
    closeBtn.addEventListener('click', async () => {
      if (hasActiveTransfers()) {
        const ok = await showConfirm({
          title: 'cancel active transfers?',
          message: 'uploads or downloads in progress will be stopped.',
          okText: 'stop all',
          icon: '⚡',
          danger: true,
        });
        if (!ok) return;
      }
      abortAllTransfers();
    });
  }
}