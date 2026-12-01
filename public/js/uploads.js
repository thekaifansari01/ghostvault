import {
  $, state, api, MAX_FILE_SIZE, MAX_ENCRYPT_SIZE, MAX_TOTAL_FILES, ICON_X,
  escapeHtml, formatSize, getFileMeta, displayName, baseDisplayName,
  splitKeyPath, isEncryptedKey, encodeKeyPath, uid,
  playSound, triggerHaptic, showToast, showConfirm, trapFocus, loadScript, debounce,
} from './api.js';
import {
  encryptFile, obtainEncryptPassphrase, decryptWithSession, guessMimeFromName,
} from './crypto.js';

const MAX_CONCURRENT_UPLOADS = 3;
const LAZY_PRESIGN_BATCH = 10;
const PRESIGN_SAFE_TTL_MS = 240000;
const JSZIP_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js';

let onFilesChangedCallback = null;
let debouncedRefresh = null;
let signingBatch = false;
let transferEpoch = 0;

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
    : task.kind === 'crypto'
      ? { icon: '🔐', cls: 'file-icon-encrypted' }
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

async function signNextBatch() {
  if (signingBatch) return;
  const epoch = transferEpoch;
  signingBatch = true;

  try {
    const unsignedReplace = state.uploadQueue
      .filter((t) => t.kind === 'upload' && t.status === 'queued' && !t.presign && t.replaceKey)
      .slice(0, MAX_CONCURRENT_UPLOADS);

    if (unsignedReplace.length) {
      for (const task of unsignedReplace) {
        if (epoch !== transferEpoch || task.status !== 'queued') continue;
        try {
          await api('/file/snapshot', {
            method: 'POST',
            body: JSON.stringify({ key: task.replaceKey }),
          }).catch(() => {});
          if (epoch !== transferEpoch || task.status !== 'queued') continue;
          const presign = await api('/overwrite-url', {
            method: 'POST',
            body: JSON.stringify({
              key: task.replaceKey,
              size: task.file.size,
              content_type: task.file.type || 'application/octet-stream',
            }),
          });
          if (epoch === transferEpoch && task.status === 'queued') {
            task.presign = presign;
            task.presignExpiresAt = Date.now() + PRESIGN_SAFE_TTL_MS;
          }
        } catch (err) {
          if (err.message === 'Unauthorized') return;
          if (epoch === transferEpoch && task.status === 'queued') {
            task.status = 'error';
            renderTaskItem(task);
            showToast(err.message || 'Replace setup failed', 'error');
            playSound('delete');
          }
        }
      }
      return;
    }

    const unsignedNew = state.uploadQueue
      .filter((t) => t.kind === 'upload' && t.status === 'queued' && !t.presign && !t.replaceKey)
      .slice(0, LAZY_PRESIGN_BATCH);

    if (!unsignedNew.length) return;

    try {
      const res = await api('/upload-urls-batch', {
        method: 'POST',
        body: JSON.stringify({
          items: unsignedNew.map((t) => ({
            filename: t.file.name,
            size: t.file.size,
            content_type: t.file.type || 'application/octet-stream',
            folder: t.folder,
          })),
        }),
      });
      if (epoch !== transferEpoch) return;
      const signed = Array.isArray(res.items) ? res.items : [];
      const exp = Date.now() + PRESIGN_SAFE_TTL_MS;
      unsignedNew.forEach((task, idx) => {
        if (task.status !== 'queued') return;
        if (signed[idx]) {
          task.presign = signed[idx];
          task.presignExpiresAt = exp;
        } else {
          task.status = 'error';
          renderTaskItem(task);
        }
      });
    } catch (err) {
      if (err.message === 'Unauthorized') return;
      if (epoch === transferEpoch) {
        unsignedNew.forEach((task) => {
          if (task.status === 'queued') {
            task.status = 'error';
            renderTaskItem(task);
          }
        });
        showToast(err.message || 'Upload setup failed', 'error');
        playSound('delete');
      }
    }
  } finally {
    if (epoch === transferEpoch) {
      signingBatch = false;
      pumpQueue();
    }
  }
}

function pumpQueue() {
  const now = Date.now();
  for (const t of state.uploadQueue) {
    if (t.kind === 'upload' && t.status === 'queued' && t.presign && t.presignExpiresAt <= now) {
      t.presign = null;
      t.presignExpiresAt = 0;
    }
  }

  while (state.activeUploads < MAX_CONCURRENT_UPLOADS) {
    const next = state.uploadQueue.find((t) => t.kind === 'upload' && t.status === 'queued' && t.presign);
    if (!next) break;
    startPresignedUpload(next);
  }

  if (state.activeUploads < MAX_CONCURRENT_UPLOADS && !signingBatch) {
    const needsSign = state.uploadQueue.some((t) => t.kind === 'upload' && t.status === 'queued' && !t.presign);
    if (needsSign) signNextBatch();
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
  xhr.timeout = 900000;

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
      if (task.replaceKey) state.thumbCache.delete(task.replaceKey);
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

let conflictResolve = null;
let conflictCleanup = null;
let conflictWired = false;

function wireConflictModal() {
  if (conflictWired) return;
  conflictWired = true;
  const modal = $('conflict-modal');
  const reply = (action) => {
    const applyAll = Boolean($('conflict-apply-all')?.checked);
    closeConflictModal({ action, applyAll });
  };
  $('conflict-skip').addEventListener('click', () => reply('skip'));
  $('conflict-keep').addEventListener('click', () => reply('keep'));
  $('conflict-replace').addEventListener('click', () => reply('replace'));
  modal.querySelector('[data-close-conflict]').addEventListener('click', () => reply('skip'));
}

export function closeConflictModal(result = null) {
  if (!conflictResolve) return;
  $('conflict-modal').classList.add('hidden');
  if ($('conflict-apply-all')) $('conflict-apply-all').checked = false;
  if (conflictCleanup) conflictCleanup();
  conflictCleanup = null;
  const r = conflictResolve;
  conflictResolve = null;
  r(result || { action: 'skip', applyAll: false });
  if (state.lastFocused && document.contains(state.lastFocused)) {
    try { state.lastFocused.focus(); } catch (_) {}
  }
}

function promptConflict(filename, folder, showApplyAll) {
  wireConflictModal();
  return new Promise((resolve) => {
    const modal = $('conflict-modal');
    state.lastFocused = document.activeElement;
    const loc = folder ? `stash / ${folder}` : 'stash (root)';
    $('conflict-message').textContent = `"${filename}" already exists in ${loc}. What would you like to do?`;
    $('conflict-all-wrap').classList.toggle('hidden', !showApplyAll);
    $('conflict-apply-all').checked = false;
    modal.classList.remove('hidden');
    conflictResolve = resolve;
    conflictCleanup = trapFocus(modal);
    setTimeout(() => $('conflict-replace').focus(), 60);
  });
}

function resolveTargetFolder(relativePath, baseFolder, mode) {
  if (mode === 'flat') return baseFolder || '';
  const clean = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const idx = clean.lastIndexOf('/');
  const relDir = idx > 0 ? clean.slice(0, idx) : '';
  if (baseFolder && relDir) return `${baseFolder}/${relDir}`;
  return relDir || baseFolder || '';
}

function findExistingConflict(folder, filename) {
  const lower = filename.toLowerCase();
  return state.files.find((f) => {
    const { folder: fFolder } = splitKeyPath(f.key);
    return fFolder === folder && displayName(f.key).toLowerCase() === lower;
  }) || null;
}

function disambiguateName(name, folder, usedBatchKeys) {
  const keyFor = (candidate) => `${folder}::${candidate.toLowerCase()}`;
  if (!usedBatchKeys.has(keyFor(name))) {
    usedBatchKeys.add(keyFor(name));
    return name;
  }
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let n = 2;
  let nextName = `${stem}_${n}${ext}`;
  while (usedBatchKeys.has(keyFor(nextName))) {
    n++;
    nextName = `${stem}_${n}${ext}`;
  }
  usedBatchKeys.add(keyFor(nextName));
  return nextName;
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

  const maxAllowed = encrypt ? MAX_ENCRYPT_SIZE - 128 : MAX_FILE_SIZE;
  const limitLabel = encrypt ? '100 MB encrypted' : '500 MB';
  const oversized = entries.filter((e) => e.file.size > maxAllowed);
  if (oversized.length) {
    const names = oversized.slice(0, 2).map((e) => e.file.name).join(', ');
    showToast(`too large (max ${limitLabel}): ${names}`, 'error', 4500);
  }

  const valid = entries.filter((e) => e.file.size > 0 && e.file.size <= maxAllowed);
  if (!valid.length) return;

  const usedBatchKeys = new Set();
  const plan = valid.map((item) => {
    const folder = resolveTargetFolder(item.relativePath, targetFolder, mode);
    let sourceFile = item.file;
    if (mode === 'flat') {
      const uniqueName = disambiguateName(sourceFile.name, folder, usedBatchKeys);
      if (uniqueName !== sourceFile.name) {
        sourceFile = new File([sourceFile], uniqueName, {
          type: sourceFile.type,
          lastModified: sourceFile.lastModified,
        });
      }
    }
    const finalName = encrypt && !sourceFile.name.toLowerCase().endsWith('.gvenc')
      ? `${sourceFile.name}.gvenc`
      : sourceFile.name;
    const conflict = findExistingConflict(folder, finalName);
    return { item: { ...item, file: sourceFile }, folder, finalName, conflict, replaceKey: null };
  });

  const conflictCount = plan.filter((p) => p.conflict).length;
  let rememberedAction = null;
  const resolvedPlan = [];

  for (const entry of plan) {
    if (!entry.conflict) {
      resolvedPlan.push(entry);
      continue;
    }
    let action = rememberedAction;
    if (!action) {
      const res = await promptConflict(entry.finalName, entry.folder, conflictCount > 1);
      action = res.action;
      if (res.applyAll) rememberedAction = action;
    }
    if (action === 'skip') continue;
    if (action === 'replace') entry.replaceKey = entry.conflict.key;
    resolvedPlan.push(entry);
  }

  if (!resolvedPlan.length) return;

  let passphrase = null;
  if (encrypt) {
    passphrase = await obtainEncryptPassphrase({
      title: 'encrypt before upload',
      desc: `set a passphrase for ${resolvedPlan.length} ${resolvedPlan.length === 1 ? 'file' : 'files'}. remember it — GhostVault never stores it.`,
      okText: 'encrypt & upload',
    });
    if (!passphrase) return;
  }

  if (state.dockHideTimer) {
    clearTimeout(state.dockHideTimer);
    state.dockHideTimer = null;
  }

  let queuedAny = false;
  for (const entry of resolvedPlan) {
    let fileObj = entry.item.file;
    if (passphrase) {
      try {
        fileObj = await encryptFile(fileObj, passphrase);
      } catch (_) {
        showToast(`encryption failed for ${entry.item.file.name}`, 'error');
        continue;
      }
    }
    const task = {
      id: uid(),
      kind: 'upload',
      file: fileObj,
      folder: entry.folder,
      replaceKey: entry.replaceKey,
      displayLabel: entry.folder ? `${entry.folder}/${fileObj.name}` : fileObj.name,
      sizeLabel: formatSize(fileObj.size),
      status: 'queued',
      progress: 0,
      speedText: '',
      presign: null,
      presignExpiresAt: 0,
      xhr: null,
      abortController: null,
    };
    state.uploadQueue.push(task);
    renderTaskItem(task);
    queuedAny = true;
  }

  passphrase = null;
  if (!queuedAny) return;

  $('upload-queue').classList.remove('hidden');
  pumpQueue();
}

export async function downloadEncryptedSmart(key, { raw = false } = {}) {
  if (!navigator.onLine) {
    showToast("you're offline — can't download now", 'error');
    return;
  }

  if (raw || !isEncryptedKey(key)) {
    const data = await api(`/download/${encodeKeyPath(key)}`);
    if (!data || !data.url) throw new Error('Download link unavailable');
    const a = document.createElement('a');
    a.href = data.url;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    showToast(`downloading ${displayName(key)}`, 'success');
    return;
  }

  if (state.dockHideTimer) {
    clearTimeout(state.dockHideTimer);
    state.dockHideTimer = null;
  }

  const realName = baseDisplayName(key);
  const controller = new AbortController();
  const task = {
    id: uid(),
    kind: 'crypto',
    displayLabel: `decrypt: ${realName}`,
    sizeLabel: 'fetching…',
    status: 'working',
    statusText: 'fetching',
    progress: 15,
    speedText: '',
    abortController: controller,
  };
  state.uploadQueue.push(task);
  renderTaskItem(task);
  $('upload-queue').classList.remove('hidden');
  updateDockHeader();

  try {
    const data = await api(`/download/${encodeKeyPath(key)}`, { signal: controller.signal });
    const resp = await fetch(data.url, { signal: controller.signal });
    if (!resp.ok) throw new Error('Failed to fetch encrypted file');
    const encBuf = await resp.arrayBuffer();
    task.sizeLabel = formatSize(encBuf.byteLength);
    task.progress = 55;
    task.statusText = 'unlocking';
    renderTaskItem(task);

    const unlocked = await decryptWithSession(encBuf, realName, {
      title: 'decrypt & download',
      desc: `enter passphrase to decrypt "${realName}" before saving.`,
      okText: 'decrypt & save',
    });
    if (!unlocked) {
      task.status = 'cancelled';
      renderTaskItem(task);
      return;
    }

    task.progress = 95;
    task.statusText = 'saving';
    renderTaskItem(task);

    const blob = new Blob([unlocked.plainBuf], { type: guessMimeFromName(realName) });
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = realName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);

    task.status = 'done';
    task.progress = 100;
    task.sizeLabel = formatSize(blob.size);
    renderTaskItem(task);
    showToast(`downloaded ${realName}`, 'success');
    playSound('success');
  } catch (err) {
    if (err.name === 'AbortError' || task.status === 'cancelled') {
      task.status = 'cancelled';
      renderTaskItem(task);
    } else if (err.message !== 'Unauthorized') {
      task.status = 'error';
      renderTaskItem(task);
      showToast(err.message || 'Decrypt download failed', 'error');
      playSound('delete');
    }
  } finally {
    updateDockHeader();
    scheduleDockAutoHide();
  }
}

export async function toggleFileEncryption(key) {
  if (!navigator.onLine) {
    showToast("you're offline", 'error');
    return false;
  }

  const fileRecord = state.files.find((f) => f.key === key);
  const encrypted = isEncryptedKey(key);
  const origName = displayName(key);
  const realName = baseDisplayName(key);
  const { folder } = splitKeyPath(key);

  const oldPinned = Array.isArray(state.meta?.pinned) && state.meta.pinned.includes(key);
  const oldTags = Array.isArray(state.meta?.tags?.[key]) ? state.meta.tags[key].slice() : [];
  const oldNote = state.meta?.notes?.[key] || '';

  if (!encrypted && fileRecord && Number(fileRecord.size) > MAX_ENCRYPT_SIZE - 128) {
    showToast('files over 100 MB cannot be encrypted in browser', 'warning', 4200);
    return false;
  }

  let encryptPass = null;
  if (!encrypted) {
    encryptPass = await obtainEncryptPassphrase({
      title: 'encrypt file in-place',
      desc: `encrypt "${origName}" with AES-256 and remove the unencrypted copy.`,
      okText: 'encrypt now',
    });
    if (!encryptPass) return false;
  }

  if (state.dockHideTimer) {
    clearTimeout(state.dockHideTimer);
    state.dockHideTimer = null;
  }

  const controller = new AbortController();
  const task = {
    id: uid(),
    kind: 'crypto',
    displayLabel: encrypted ? `unlock: ${realName}` : `lock: ${origName}`,
    sizeLabel: formatSize(Number(fileRecord?.size) || 0),
    status: 'working',
    statusText: 'fetching',
    progress: 12,
    speedText: '',
    abortController: controller,
  };
  state.uploadQueue.push(task);
  renderTaskItem(task);
  $('upload-queue').classList.remove('hidden');
  updateDockHeader();

  try {
    const dl = await api(`/download/${encodeKeyPath(key)}`, { signal: controller.signal });
    const resp = await fetch(dl.url, { signal: controller.signal });
    if (!resp.ok) throw new Error('Failed to fetch source file');
    const sourceBuf = await resp.arrayBuffer();

    let nextFile;
    if (encrypted) {
      task.progress = 45;
      task.statusText = 'decrypting';
      renderTaskItem(task);
      const unlocked = await decryptWithSession(sourceBuf, realName, {
        title: 'remove encryption',
        desc: `enter passphrase to permanently store "${realName}" unencrypted.`,
        okText: 'decrypt in-place',
      });
      if (!unlocked) {
        task.status = 'cancelled';
        renderTaskItem(task);
        return false;
      }
      nextFile = new File([unlocked.plainBuf], realName, { type: guessMimeFromName(realName) });
    } else {
      task.progress = 45;
      task.statusText = 'encrypting';
      renderTaskItem(task);
      nextFile = await encryptFile(new File([sourceBuf], origName), encryptPass);
    }

    task.progress = 70;
    task.statusText = 'uploading';
    renderTaskItem(task);

    const presign = await api('/upload-url', {
      method: 'POST',
      signal: controller.signal,
      body: JSON.stringify({
        filename: nextFile.name,
        size: nextFile.size,
        content_type: nextFile.type || 'application/octet-stream',
        folder,
      }),
    });

    const putRes = await fetch(presign.url, {
      method: 'PUT',
      headers: { 'Content-Type': presign.content_type },
      body: nextFile,
      signal: controller.signal,
    });
    if (!putRes.ok) throw new Error(`Upload failed (${putRes.status})`);

    task.progress = 88;
    task.statusText = 'syncing';
    renderTaskItem(task);

    if (presign.key) {
      if (oldPinned) {
        await api('/meta/pin', {
          method: 'POST',
          body: JSON.stringify({ key: presign.key, pinned: true }),
        }).catch(() => {});
      }
      if (oldTags.length) {
        await api('/meta/tags', {
          method: 'POST',
          body: JSON.stringify({ key: presign.key, tags: oldTags }),
        }).catch(() => {});
      }
      if (oldNote) {
        await api('/meta/note', {
          method: 'POST',
          body: JSON.stringify({ key: presign.key, note: oldNote }),
        }).catch(() => {});
      }
    }

    task.progress = 94;
    task.statusText = 'cleaning';
    renderTaskItem(task);

    const delRes = await api(`/delete-file?key=${encodeURIComponent(key)}`, { method: 'DELETE' });
    if (!encrypted && delRes && delRes.trash_key) {
      await api('/trash/delete', {
        method: 'POST',
        body: JSON.stringify({ trash_keys: [delRes.trash_key], empty_all: false }),
      }).catch(() => {});
    }
    state.thumbCache.delete(key);

    task.status = 'done';
    task.progress = 100;
    task.sizeLabel = formatSize(nextFile.size);
    renderTaskItem(task);
    showToast(encrypted ? `${realName} decrypted in-place` : `${origName} encrypted in-place`, 'success');
    playSound('success');
    if (onFilesChangedCallback) onFilesChangedCallback();
    return true;
  } catch (err) {
    if (err.name === 'AbortError' || task.status === 'cancelled') {
      task.status = 'cancelled';
      renderTaskItem(task);
    } else if (err.message !== 'Unauthorized') {
      task.status = 'error';
      renderTaskItem(task);
      showToast(err.message || 'Operation failed', 'error');
      playSound('delete');
    }
    return false;
  } finally {
    encryptPass = null;
    updateDockHeader();
    scheduleDockAutoHide();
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

  const totalBytes = fileObjects.reduce((acc, f) => acc + (Number(f.size) || 0), 0);
  const isMobile = window.innerWidth <= 768 || window.matchMedia('(pointer: coarse)').matches;
  const safeLimit = isMobile ? 150 * 1024 * 1024 : 350 * 1024 * 1024;
  if (totalBytes > safeLimit) {
    const ok = await showConfirm({
      title: 'large ZIP archive',
      message: `These files total ${formatSize(totalBytes)}. Packing them in browser memory may slow down or crash this tab. Continue anyway?`,
      okText: 'continue anyway',
      icon: '⚡',
      danger: false,
    });
    if (!ok) return;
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
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);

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
  transferEpoch++;
  signingBatch = false;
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