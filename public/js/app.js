import {
  API, $, state, api, ICON_DL,
  escapeHtml, escapeRegex, formatSize, relativeTime, splitKeyPath,
  displayName, isEncryptedKey, getFileMeta, encodeKeyPath, debounce,
  playSound, applyMute, toggleSound, showToast, trapFocus, copyTextToClipboard,
  showConfirm, closeConfirm, showRename, closeRename,
  registerLogoutHandler, registerActiveTransferCheck,
  setAuthSession, clearAuthSession, recordUserActivity, ensureFreshToken,
} from './api.js';
import { closeCryptoModal } from './crypto.js';
import {
  extractDroppedEntries, extractInputFolderFiles,
  promptFolderChoice, closeFolderChoice,
  promptNewFolder, closeNewFolder,
  promptMoveTarget, closeMoveModal,
  getFolderViewItems, renderBreadcrumbs,
} from './folders.js';
import {
  initUploads, enqueueUploadEntries, downloadAsZip,
  abortAllTransfers, hasActiveTransfers,
} from './uploads.js';
import {
  initPreview, previewFile, closePreview,
  isPreviewOpen, isPreviewEditing, navigatePreview, getCurrentPreviewKey,
} from './preview.js';

const loginView = $('login-view');
const appView = $('app-view');
const loginForm = $('login-form');
const loginError = $('login-error');
const loginBtn = $('login-btn');
const pwToggle = $('pw-toggle');
const passwordInput = $('password');

const unlockFlow = $('unlock-flow');
const unlockEmailForm = $('unlock-email-form');
const unlockEmailInput = $('unlock-email');
const unlockSendBtn = $('unlock-send-btn');
const unlockOtpForm = $('unlock-otp-form');
const unlockOtpInput = $('unlock-otp');
const unlockVerifyBtn = $('unlock-verify-btn');
const unlockInfo = $('unlock-info');
const unlockChangeEmail = $('unlock-change-email');
const unlockResendBtn = $('unlock-resend-btn');

const uploadZone = $('upload-zone');
const fileInput = $('file-input');
const folderInput = $('folder-input');
const filesList = $('files-list');
const statCount = $('stat-count');
const statSize = $('stat-size');
const countChip = $('files-count-chip');
const sortSelect = $('sort-select');
const stashSearch = $('stash-search');
const stashSearchWrap = $('stash-search-wrap');
const stashSearchClear = $('stash-search-clear');

const bulkBar = $('bulk-bar');
const bulkSelectAll = $('bulk-select-all');
const bulkCount = $('bulk-count');
const bulkDownload = $('bulk-download');
const bulkMove = $('bulk-move');
const bulkRestore = $('bulk-restore');
const bulkCancel = $('bulk-cancel');
const bulkDelete = $('bulk-delete');

const cpModal = $('command-palette');
const cpInput = $('cp-input');
const cpResults = $('cp-results');

let thumbObserver = null;
let pendingThumbKeys = new Set();
let thumbBatchTimer = null;

function setGreeting() {
  const heroGreeting = $('hero-greeting');
  if (!heroGreeting) return;
  const h = new Date().getHours();
  let text, emoji;
  if (h < 5) { text = 'still up'; emoji = '🌙'; }
  else if (h < 12) { text = 'morning'; emoji = '☀️'; }
  else if (h < 17) { text = 'afternoon'; emoji = '🌤️'; }
  else if (h < 22) { text = 'evening'; emoji = '🌆'; }
  else { text = 'late night'; emoji = '🌙'; }
  heroGreeting.innerHTML = `${text} <span class="wave">${emoji}</span>`;
}

function applyTheme(theme) {
  state.theme = theme;
  document.body.setAttribute('data-theme', theme);
  try { localStorage.setItem('gv-theme', theme); } catch (_) {}
}

function toggleTheme() {
  const next = state.theme === 'matcha' ? 'default' : 'matcha';
  applyTheme(next);
  playSound('success');
  showToast(next === 'matcha' ? 'matcha mode on 🍵' : 'violet mode on 🎨', 'success');
}

function applyViewMode(mode) {
  state.viewMode = mode === 'grid' ? 'grid' : 'list';
  filesList.classList.toggle('grid-view', state.viewMode === 'grid');
  const btn = $('view-toggle-btn');
  if (btn) {
    btn.querySelector('.icon-grid')?.classList.toggle('hidden', state.viewMode === 'grid');
    btn.querySelector('.icon-list')?.classList.toggle('hidden', state.viewMode !== 'grid');
  }
  try { localStorage.setItem('gv-view', state.viewMode); } catch (_) {}
}

function toggleViewMode() {
  applyViewMode(state.viewMode === 'grid' ? 'list' : 'grid');
  playSound('pop');
  applyFilter();
}

function initCustomCursor() {
  if (window.matchMedia('(hover: none)').matches || window.innerWidth <= 768) return;
  const cursor = $('cursor');
  const follower = $('cursor-follower');
  if (!cursor || !follower) return;

  let mouseX = window.innerWidth / 2;
  let mouseY = window.innerHeight / 2;
  let fX = mouseX;
  let fY = mouseY;
  let rafId = null;

  function render() {
    fX += (mouseX - fX) * 0.22;
    fY += (mouseY - fY) * 0.22;
    follower.style.left = fX + 'px';
    follower.style.top = fY + 'px';
    if (Math.abs(mouseX - fX) > 0.15 || Math.abs(mouseY - fY) > 0.15) {
      rafId = requestAnimationFrame(render);
    } else {
      follower.style.left = mouseX + 'px';
      follower.style.top = mouseY + 'px';
      rafId = null;
    }
  }

  document.addEventListener('mousemove', (e) => {
    mouseX = e.clientX;
    mouseY = e.clientY;
    cursor.style.left = mouseX + 'px';
    cursor.style.top = mouseY + 'px';
    if (!rafId) rafId = requestAnimationFrame(render);
  }, { passive: true });

  const hoverTargets = 'button, input, select, a, label, .cursor-magnetic, .file-row, .stat-card, .upload-zone, .stash-search, .cp-item';
  document.addEventListener('mouseover', (e) => {
    if (!e.target.closest(hoverTargets)) return;
    cursor.classList.add('hover');
    follower.classList.add('hover');
  });
  document.addEventListener('mouseout', (e) => {
    if (!e.target.closest(hoverTargets)) return;
    cursor.classList.remove('hover');
    follower.classList.remove('hover');
  });
}

function destroyTiltIn(container) {
  if (!container) return;
  container.querySelectorAll('.file-row').forEach((el) => {
    if (el.vanillaTilt && typeof el.vanillaTilt.destroy === 'function') {
      try { el.vanillaTilt.destroy(); } catch (_) {}
    }
  });
}

function initTiltOn(els) {
  if (!window.VanillaTilt || !els || !els.length) return;
  if (window.matchMedia('(hover: none)').matches || window.innerWidth <= 768) return;
  try { window.VanillaTilt.init(els, { max: 2, speed: 400 }); } catch (_) {}
}

function updateNetworkStatus() {
  const netBanner = $('net-banner');
  const netText = $('net-text');
  if (navigator.onLine) {
    netBanner.classList.add('hidden');
  } else {
    netText.textContent = "you're offline — some things won't work";
    netBanner.classList.remove('hidden');
  }
}

function setButtonLoading(btn, loading, idleText, busyText) {
  const btnText = btn.querySelector('.btn-text');
  const btnArrow = btn.querySelector('.btn-arrow');
  const btnSpinner = btn.querySelector('.btn-spinner');
  if (loading) {
    btnText.textContent = busyText;
    btnArrow.classList.add('hidden');
    btnSpinner.classList.remove('hidden');
    btn.disabled = true;
  } else {
    btnText.textContent = idleText;
    btnArrow.classList.remove('hidden');
    btnSpinner.classList.add('hidden');
    btn.disabled = false;
  }
}

function stopResendTimer() {
  if (state.resendTimer) {
    clearInterval(state.resendTimer);
    state.resendTimer = null;
  }
  state.resendCooldown = 0;
  if (unlockResendBtn) {
    unlockResendBtn.disabled = false;
    unlockResendBtn.textContent = 'resend code';
  }
}

function startResendCooldown(seconds = 60) {
  stopResendTimer();
  state.resendCooldown = seconds;
  unlockResendBtn.disabled = true;
  unlockResendBtn.textContent = `resend in ${state.resendCooldown}s`;
  state.resendTimer = setInterval(() => {
    state.resendCooldown--;
    if (state.resendCooldown <= 0) stopResendTimer();
    else unlockResendBtn.textContent = `resend in ${state.resendCooldown}s`;
  }, 1000);
}

function enterLockMode(message = '') {
  state.locked = true;
  loginForm.classList.add('hidden');
  unlockFlow.classList.remove('hidden');
  unlockEmailForm.classList.remove('hidden');
  unlockOtpForm.classList.add('hidden');
  loginError.textContent = message;
  setTimeout(() => unlockEmailInput.focus(), 80);
}

function exitLockMode(toastMsg = '') {
  state.locked = false;
  state.unlockEmail = '';
  stopResendTimer();
  unlockEmailForm.reset();
  unlockOtpForm.reset();
  unlockInfo.textContent = '';
  unlockFlow.classList.add('hidden');
  loginForm.classList.remove('hidden');
  loginError.textContent = '';
  if (toastMsg) showToast(toastMsg, 'success');
  setTimeout(() => $('username').focus(), 80);
}

async function checkLockStatus() {
  if (!navigator.onLine) return;
  try {
    const res = await fetch(`${API}/auth/lock-status`);
    if (!res.ok) return;
    const data = await res.json().catch(() => ({}));
    if (data && data.locked) enterLockMode('');
  } catch (_) {}
}

function transitionView(callback) {
  if (!document.startViewTransition) {
    callback();
    return;
  }
  document.startViewTransition(() => callback());
}

function closeAllModals() {
  closePreview();
  closeConfirm(false);
  closeRename(null);
  closeFolderChoice(null);
  closeNewFolder(null);
  closeMoveModal(null);
  closeCryptoModal(null);
  closeNoteModal();
  closeShareModal();
  cpModal.classList.add('hidden');
  cpInput.value = '';
}

function showApp() {
  transitionView(() => {
    loginView.classList.add('hidden');
    appView.classList.remove('hidden');
  });
  state.query = '';
  state.currentFolder = '';
  state.trashMode = false;
  state.filterType = 'all';
  state.selectedKeys.clear();
  state.busyKeys.clear();
  updateFilterPillUI();
  updateTrashUI();
  updateBulkBar();
  stashSearch.value = '';
  stashSearchClear.classList.add('hidden');
  stashSearchWrap.classList.remove('has-query');
  setGreeting();
  loadFiles();
}

function doLogout(message = '', instant = false) {
  clearAuthSession();
  abortAllTransfers();
  closeAllModals();
  state.thumbCache.clear();
  if (thumbObserver) {
    thumbObserver.disconnect();
    thumbObserver = null;
  }
  pendingThumbKeys.clear();

  const switchToLogin = () => {
    appView.classList.add('hidden');
    loginView.classList.remove('hidden');
  };

  if (instant) switchToLogin();
  else transitionView(switchToLogin);

  loginError.textContent = message || '';
  destroyTiltIn(filesList);
  filesList.innerHTML = '';
  state.files = [];
  state.folders = [];
  state.trash = [];
  state.filteredFiles = [];
  state.visibleFolders = [];
  state.selectedKeys.clear();
  state.busyKeys.clear();
  state.currentFolder = '';
  state.trashMode = false;
  state.listLoaded = false;
  updateBulkBar();
  statCount.textContent = '0';
  statSize.textContent = '0 B';
  countChip.textContent = '';
  $('trash-badge').classList.add('hidden');
  stashSearch.value = '';
  stashSearchClear.classList.add('hidden');
  stashSearchWrap.classList.remove('has-query');
}

function panicLock() {
  if (appView.classList.contains('hidden')) return;
  doLogout('', true);
  setTimeout(() => $('username')?.focus(), 40);
}

function renderSkeleton(count = 3) {
  destroyTiltIn(filesList);
  filesList.innerHTML = Array.from({ length: count }).map(() => `
    <div class="skeleton-row">
      <div class="skeleton-box skeleton-icon"></div>
      <div class="skeleton-info">
        <div class="skeleton-box skeleton-line"></div>
        <div class="skeleton-box skeleton-line skeleton-line-sm"></div>
      </div>
    </div>
  `).join('');
}

async function loadFiles(showSkeleton = true) {
  if (state.loadingFiles) return;
  state.loadingFiles = true;
  if (showSkeleton) renderSkeleton();

  try {
    const data = await api('/list-files');
    state.files = Array.isArray(data.files) ? data.files : [];
    state.folders = Array.isArray(data.folders) ? data.folders : [];
    state.trash = Array.isArray(data.trash) ? data.trash : [];
    state.listLoaded = true;

    if (state.currentFolder && !state.folders.includes(state.currentFolder)) {
      const stillHasFiles = state.files.some((f) => f.key.startsWith(state.currentFolder + '/'));
      if (!stillHasFiles) state.currentFolder = '';
    }

    const validKeys = new Set(
      state.trashMode
        ? state.trash.map((t) => t.trash_key)
        : state.files.map((f) => f.key),
    );
    for (const k of Array.from(state.selectedKeys)) {
      if (!validKeys.has(k)) state.selectedKeys.delete(k);
    }

    const newCount = Number.isFinite(data.count) ? data.count : state.files.length;
    const newSize = formatSize(Number(data.total_size) || 0);
    if (statCount.textContent !== String(newCount)) {
      statCount.textContent = newCount;
      statCount.classList.add('bump');
      setTimeout(() => statCount.classList.remove('bump'), 500);
    }
    if (statSize.textContent !== newSize) {
      statSize.textContent = newSize;
      statSize.classList.add('bump');
      setTimeout(() => statSize.classList.remove('bump'), 500);
    }

    const badge = $('trash-badge');
    const trashCount = state.trash.length;
    badge.textContent = String(trashCount);
    badge.classList.toggle('hidden', trashCount === 0);

    applyFilter();
  } catch (err) {
    if (err.message === 'Unauthorized') return;
    destroyTiltIn(filesList);
    filesList.innerHTML = `
      <div class="empty-state">
        <div class="icon">⚠️</div>
        <p>couldn't load your files</p>
        <p class="hint">${escapeHtml(err.message)}</p>
        <button type="button" class="retry-btn" data-retry>try again</button>
      </div>`;
    filesList.querySelector('[data-retry]')?.addEventListener('click', () => loadFiles());
  } finally {
    state.loadingFiles = false;
  }
}

function updateFilterPillUI() {
  $('filter-pills')?.querySelectorAll('.filter-pill').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.filter === state.filterType);
  });
}

function updateTrashUI() {
  $('trash-banner').classList.toggle('hidden', !state.trashMode);
  $('btn-trash-toggle').classList.toggle('active', state.trashMode);
  $('filter-bar').classList.toggle('hidden', state.trashMode);
  $('upload-zone').classList.toggle('hidden', state.trashMode);
  $('stash-heading').textContent = state.trashMode ? 'trash bin' : 'your stash';
  bulkDownload.classList.toggle('hidden', state.trashMode);
  bulkMove.classList.toggle('hidden', state.trashMode);
  bulkRestore.classList.toggle('hidden', !state.trashMode);
  bulkDelete.textContent = state.trashMode ? 'delete forever' : 'delete';
}

function highlightMatch(text, query) {
  if (!query) return escapeHtml(text);
  const re = new RegExp(`(${escapeRegex(query)})`, 'ig');
  return escapeHtml(text).replace(re, '<mark>$1</mark>');
}

function findRowByKey(key) {
  const rows = filesList.querySelectorAll('.file-row');
  for (const row of rows) {
    if (row.dataset.key === key || row.dataset.folderPath === key) return row;
  }
  return null;
}

function setRowBusy(key, busy) {
  if (busy) state.busyKeys.add(key);
  else state.busyKeys.delete(key);

  const row = findRowByKey(key);
  if (!row) return;
  row.classList.toggle('busy', busy);

  let prog = row.querySelector('.row-progress');
  if (busy && !prog) {
    prog = document.createElement('div');
    prog.className = 'row-progress';
    prog.innerHTML = '<div class="row-progress-bar"></div>';
    row.appendChild(prog);
  } else if (!busy && prog) {
    prog.remove();
  }
}

function updateBulkBar() {
  const count = state.selectedKeys.size;
  if (count === 0) {
    bulkBar.classList.add('hidden');
    bulkSelectAll.checked = false;
    return;
  }
  bulkBar.classList.remove('hidden');
  bulkCount.textContent = `${count} selected`;
  const visibleKeys = state.trashMode
    ? state.filteredFiles.map((t) => t.trash_key)
    : state.filteredFiles.map((f) => f.key);
  bulkSelectAll.checked = visibleKeys.length > 0 && visibleKeys.every((k) => state.selectedKeys.has(k));
}

function flushThumbBatch() {
  thumbBatchTimer = null;
  const now = Date.now();
  const keysToFetch = [];
  for (const key of pendingThumbKeys) {
    const cached = state.thumbCache.get(key);
    if (cached && cached.exp > now) {
      applyThumbToDom(key, cached.url);
    } else {
      keysToFetch.push(key);
    }
  }
  pendingThumbKeys.clear();
  if (!keysToFetch.length) return;

  api('/download-batch', {
    method: 'POST',
    body: JSON.stringify({ keys: keysToFetch.slice(0, 40), inline: true }),
  }).then((res) => {
    const urls = res.urls || {};
    const exp = Date.now() + 240000;
    for (const [k, url] of Object.entries(urls)) {
      state.thumbCache.set(k, { url, exp });
      applyThumbToDom(k, url);
    }
  }).catch(() => {});
}

function applyThumbToDom(key, url) {
  const row = findRowByKey(key);
  if (!row) return;
  const img = row.querySelector('.grid-thumb-img');
  if (!img || img.src === url) return;
  img.onload = () => {
    img.classList.add('loaded');
    const fallback = row.querySelector('.grid-thumb-fallback');
    if (fallback) fallback.classList.add('hidden');
  };
  img.src = url;
}

function setupGridThumbnails() {
  if (thumbObserver) {
    thumbObserver.disconnect();
    thumbObserver = null;
  }
  if (state.viewMode !== 'grid' || state.trashMode) return;
  const imgs = filesList.querySelectorAll('.grid-thumb-img[data-thumb-key]');
  if (!imgs.length) return;

  thumbObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const key = entry.target.dataset.thumbKey;
      thumbObserver.unobserve(entry.target);
      if (!key) continue;
      const cached = state.thumbCache.get(key);
      if (cached && cached.exp > Date.now()) {
        applyThumbToDom(key, cached.url);
      } else {
        pendingThumbKeys.add(key);
        if (!thumbBatchTimer) thumbBatchTimer = setTimeout(flushThumbBatch, 70);
      }
    }
  }, { rootMargin: '120px' });

  imgs.forEach((img) => thumbObserver.observe(img));
}

function applyFilter() {
  renderBreadcrumbs($('breadcrumb-bar'), state.currentFolder, state.trashMode, (folder) => {
    state.currentFolder = folder;
    state.selectedKeys.clear();
    applyFilter();
  });

  const q = state.query.toLowerCase().trim();

  if (state.trashMode) {
    const items = q
      ? state.trash.filter((t) => displayName(t.original_key).toLowerCase().includes(q))
      : state.trash.slice();
    state.visibleFolders = [];
    state.filteredFiles = items;
    renderTrashItems(items, q);
    updateBulkBar();
    return;
  }

  const { subfolders, files } = getFolderViewItems(
    state.files,
    state.folders,
    state.currentFolder,
    q,
    state.filterType,
    state.sortBy,
  );
  state.visibleFolders = subfolders;
  state.filteredFiles = files;
  renderStashItems(subfolders, files, q);
  updateBulkBar();
}

function renderTrashItems(items, query) {
  destroyTiltIn(filesList);
  filesList.classList.remove('grid-view');

  if (!items.length) {
    countChip.textContent = '';
    filesList.innerHTML = `
      <div class="empty-state">
        <div class="icon">🗑️</div>
        <p>${query ? `no trash matches for "${escapeHtml(query)}"` : 'trash is empty'}</p>
        <p class="hint">deleted files stay here for 7 days before auto-purge</p>
      </div>`;
    return;
  }

  countChip.textContent = `${items.length} in trash`;
  const nowSec = Math.floor(Date.now() / 1000);

  filesList.innerHTML = items.map((t, i) => {
    const name = displayName(t.original_key);
    const { folder } = splitKeyPath(t.original_key);
    const meta = getFileMeta(name);
    const daysLeft = Math.max(1, Math.ceil((t.expires_at - nowSec) / 86400));
    const isSelected = state.selectedKeys.has(t.trash_key);
    const isBusy = state.busyKeys.has(t.trash_key);
    const delay = Math.min(i * 25, 300);

    return `
      <div class="file-row${isSelected ? ' selected' : ''}${isBusy ? ' busy' : ''}" data-key="${escapeHtml(t.trash_key)}" style="animation-delay:${delay}ms">
        <input type="checkbox" class="file-check" aria-label="Select ${escapeHtml(name)}"${isSelected ? ' checked' : ''}>
        <div class="file-icon-wrap ${meta.cls}">${meta.icon}</div>
        <div class="file-info">
          <span class="file-name" title="${escapeHtml(name)}">${highlightMatch(name, query)}</span>
          <span class="file-meta">
            <span>${formatSize(t.size)}</span>
            <span class="file-meta-dot"></span>
            <span>${escapeHtml(folder ? `${folder}/` : 'root')}</span>
            <span class="file-meta-dot"></span>
            <span>${daysLeft}d left</span>
          </span>
        </div>
        <div class="file-actions">
          <button type="button" class="restore-btn" title="restore" aria-label="Restore ${escapeHtml(name)}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>
          </button>
          <button type="button" class="del-btn" title="delete forever" aria-label="Delete ${escapeHtml(name)} forever">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
          </button>
        </div>
      </div>`;
  }).join('');
}

function renderStashItems(subfolders, files, query) {
  destroyTiltIn(filesList);
  filesList.classList.toggle('grid-view', state.viewMode === 'grid');

  const totalItems = subfolders.length + files.length;
  if (!totalItems) {
    countChip.textContent = '';
    if (query || state.filterType !== 'all') {
      filesList.innerHTML = `
        <div class="empty-state">
          <div class="icon">🔍</div>
          <p>no matching files</p>
          <p class="hint">try clearing search or filter</p>
        </div>`;
    } else {
      filesList.innerHTML = `
        <div class="empty-state">
          <div class="icon">🌌</div>
          <p>${state.currentFolder ? 'this folder is empty' : 'nothing here yet'}</p>
          <p class="hint">drop files or folders to get started ✨</p>
        </div>`;
    }
    return;
  }

  const parts = [];
  if (subfolders.length) parts.push(`${subfolders.length} ${subfolders.length === 1 ? 'folder' : 'folders'}`);
  if (files.length) parts.push(`${files.length} ${files.length === 1 ? 'file' : 'files'}`);
  countChip.textContent = parts.join(' · ');

  const isGrid = state.viewMode === 'grid';

  const folderHtml = subfolders.map((dir, i) => {
    const delay = Math.min(i * 25, 250);
    const isBusy = state.busyKeys.has(dir.path);
    const countText = `${dir.fileCount} ${dir.fileCount === 1 ? 'file' : 'files'}`;
    if (isGrid) {
      return `
        <div class="file-row folder-row${isBusy ? ' busy' : ''}" data-folder-path="${escapeHtml(dir.path)}" style="animation-delay:${delay}ms">
          <div class="grid-thumb-box file-icon-folder">📁</div>
          <div class="file-info">
            <span class="file-name" title="${escapeHtml(dir.name)}">${escapeHtml(dir.name)}</span>
            <span class="file-meta"><span>${countText}</span><span class="file-meta-dot"></span><span>${formatSize(dir.totalSize)}</span></span>
          </div>
          <div class="file-actions">
            <button type="button" class="dl-btn folder-zip-btn" title="download zip" aria-label="Download ${escapeHtml(dir.name)} as ZIP">${ICON_DL}</button>
            <button type="button" class="rename-btn folder-rename-btn" title="rename folder" aria-label="Rename ${escapeHtml(dir.name)}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M17 3a2.83 2.83 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>
            </button>
            <button type="button" class="del-btn folder-del-btn" title="delete folder" aria-label="Delete ${escapeHtml(dir.name)}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
            </button>
          </div>
        </div>`;
    }
    return `
      <div class="file-row folder-row${isBusy ? ' busy' : ''}" data-folder-path="${escapeHtml(dir.path)}" style="animation-delay:${delay}ms">
        <div class="file-icon-wrap file-icon-folder">📁</div>
        <div class="file-info">
          <span class="file-name" title="${escapeHtml(dir.name)}">${escapeHtml(dir.name)}</span>
          <span class="file-meta">
            <span>${countText}</span>
            <span class="file-meta-dot"></span>
            <span>${formatSize(dir.totalSize)}</span>
          </span>
        </div>
        <div class="file-actions">
          <button type="button" class="dl-btn folder-zip-btn" title="download as zip" aria-label="Download ${escapeHtml(dir.name)} as ZIP">${ICON_DL}</button>
          <button type="button" class="rename-btn folder-rename-btn" title="rename folder" aria-label="Rename ${escapeHtml(dir.name)}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M17 3a2.83 2.83 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>
          </button>
          <button type="button" class="del-btn folder-del-btn" title="delete folder" aria-label="Delete ${escapeHtml(dir.name)}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
          </button>
        </div>
      </div>`;
  }).join('');

  const fileHtml = files.map((f, i) => {
    const name = displayName(f.key);
    const { folder } = splitKeyPath(f.key);
    const meta = getFileMeta(name);
    const encrypted = isEncryptedKey(f.key);
    const sizeStr = formatSize(Number(f.size) || 0);
    const timeStr = relativeTime(f.last_modified);
    const delay = Math.min((subfolders.length + i) * 25, 320);
    const nameHtml = highlightMatch(name, query) + (encrypted ? '<span class="file-badge-lock">AES</span>' : '');
    const isSelected = state.selectedKeys.has(f.key);
    const isBusy = state.busyKeys.has(f.key);
    const showPath = Boolean(query || state.filterType !== 'all') && folder && folder !== state.currentFolder;
    const isImgThumb = isGrid && !encrypted && meta.type === 'image' && !name.toLowerCase().endsWith('.svg');

    const actionsHtml = `
      <div class="file-actions">
        <button type="button" class="view-btn" title="preview" aria-label="Preview ${escapeHtml(name)}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>
        </button>
        <button type="button" class="dl-btn" title="download" aria-label="Download ${escapeHtml(name)}">${ICON_DL}</button>
        ${!encrypted ? `<button type="button" class="share-btn" title="ghost link" aria-label="Share ${escapeHtml(name)}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>
        </button>` : ''}
        <button type="button" class="move-btn" title="move" aria-label="Move ${escapeHtml(name)}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/><path d="M12 10v6"/><path d="m15 13-3-3-3 3"/></svg>
        </button>
        <button type="button" class="rename-btn" title="rename" aria-label="Rename ${escapeHtml(name)}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M17 3a2.83 2.83 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>
        </button>
        <button type="button" class="del-btn" title="move to trash" aria-label="Delete ${escapeHtml(name)}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
        </button>
      </div>`;

    if (isGrid) {
      return `
        <div class="file-row${isSelected ? ' selected' : ''}${isBusy ? ' busy' : ''}" data-key="${escapeHtml(f.key)}" style="animation-delay:${delay}ms">
          <div class="grid-thumb-box ${meta.cls}" data-open-preview>
            <input type="checkbox" class="file-check" aria-label="Select ${escapeHtml(name)}"${isSelected ? ' checked' : ''}>
            <span class="grid-thumb-fallback">${meta.icon}</span>
            ${isImgThumb ? `<img class="grid-thumb-img" data-thumb-key="${escapeHtml(f.key)}" alt="">` : ''}
          </div>
          <div class="file-info">
            <span class="file-name" title="${escapeHtml(name)}">${nameHtml}</span>
            <span class="file-meta">
              <span>${sizeStr}</span>
              <span class="file-meta-dot"></span>
              <span>${escapeHtml(timeStr)}</span>
            </span>
          </div>
          ${actionsHtml}
        </div>`;
    }

    return `
      <div class="file-row${isSelected ? ' selected' : ''}${isBusy ? ' busy' : ''}" data-key="${escapeHtml(f.key)}" style="animation-delay:${delay}ms">
        <input type="checkbox" class="file-check" aria-label="Select ${escapeHtml(name)}"${isSelected ? ' checked' : ''}>
        <div class="file-icon-wrap ${meta.cls}">${meta.icon}</div>
        <div class="file-info">
          <span class="file-name" title="${escapeHtml(name)}">${nameHtml}</span>
          <span class="file-meta">
            <span>${sizeStr}</span>
            <span class="file-meta-dot"></span>
            <span>${escapeHtml(timeStr)}</span>
            ${showPath ? `<span class="file-meta-dot"></span><span>📁 ${escapeHtml(folder)}</span>` : ''}
          </span>
        </div>
        ${actionsHtml}
        ${isBusy ? '<div class="row-progress"><div class="row-progress-bar"></div></div>' : ''}
      </div>`;
  }).join('');

  filesList.innerHTML = folderHtml + fileHtml;
  initTiltOn(filesList.querySelectorAll('.file-row'));
  setupGridThumbnails();
}

async function downloadFile(key) {
  setRowBusy(key, true);
  try {
    const data = await api(`/download/${encodeKeyPath(key)}`);
    if (!data || !data.url) throw new Error('Download link unavailable');
    const a = document.createElement('a');
    a.href = data.url;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    showToast(`downloading ${displayName(key)}`, 'success');
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast(err.message, 'error');
  } finally {
    setRowBusy(key, false);
  }
}

async function deleteFile(key) {
  const name = displayName(key);
  playSound('delete');
  const ok = await showConfirm({
    title: 'move to trash?',
    message: `"${name}" will be moved to trash for 7 days.`,
    okText: 'move to trash',
    icon: '🗑️',
    danger: true,
  });
  if (!ok) return;

  setRowBusy(key, true);
  try {
    await api(`/delete-file?key=${encodeURIComponent(key)}`, { method: 'DELETE' });
    state.selectedKeys.delete(key);
    showToast(`${name} moved to trash`, 'success');
    playSound('success');
    if (getCurrentPreviewKey() === key) closePreview();
    await loadFiles(false);
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast(err.message, 'error');
  } finally {
    setRowBusy(key, false);
    updateBulkBar();
  }
}

async function renameFile(key) {
  const currentName = displayName(key);
  const newName = await showRename(currentName, 'rename file');
  if (!newName || newName === currentName) return;
  if (/[\\/]/.test(newName)) {
    showToast('name cannot contain slashes', 'error');
    return;
  }

  setRowBusy(key, true);
  try {
    const res = await api('/rename', {
      method: 'POST',
      body: JSON.stringify({ key, new_name: newName }),
    });
    if (res && res.status === 'unchanged') return;
    if (state.selectedKeys.has(key) && res && res.key) {
      state.selectedKeys.delete(key);
      state.selectedKeys.add(res.key);
    }
    showToast(`renamed to ${newName}`, 'success');
    playSound('success');
    await loadFiles(false);
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast(err.message, 'error');
  } finally {
    setRowBusy(key, false);
  }
}

async function moveFilesAction(keys) {
  if (!keys.length) return;
  const target = await promptMoveTarget(state.folders, state.currentFolder, keys.length);
  if (target === null) return;

  keys.forEach((k) => setRowBusy(k, true));
  try {
    const res = await api('/move', {
      method: 'POST',
      body: JSON.stringify({ keys, target_folder: target }),
    });
    keys.forEach((k) => state.selectedKeys.delete(k));
    showToast(`moved ${res.count || keys.length} ${(res.count || keys.length) === 1 ? 'file' : 'files'}`, 'success');
    playSound('success');
    await loadFiles(false);
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast(err.message, 'error');
  } finally {
    keys.forEach((k) => setRowBusy(k, false));
    updateBulkBar();
  }
}

async function createNewFolderAction() {
  const name = await promptNewFolder(state.currentFolder);
  if (!name) return;
  if (/[\\/]/.test(name)) {
    showToast('folder name cannot contain slashes', 'error');
    return;
  }
  const fullPath = state.currentFolder ? `${state.currentFolder}/${name}` : name;
  try {
    await api('/folder/create', {
      method: 'POST',
      body: JSON.stringify({ path: fullPath }),
    });
    showToast(`folder "${name}" created`, 'success');
    playSound('success');
    await loadFiles(false);
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast(err.message, 'error');
  }
}

async function renameFolderAction(folderPath) {
  const parts = folderPath.split('/');
  const oldName = parts.pop();
  const parent = parts.join('/');
  const newName = await showRename(oldName, 'rename folder');
  if (!newName || newName === oldName) return;
  if (/[\\/]/.test(newName)) {
    showToast('folder name cannot contain slashes', 'error');
    return;
  }
  const newPath = parent ? `${parent}/${newName}` : newName;
  setRowBusy(folderPath, true);
  try {
    await api('/folder/rename', {
      method: 'POST',
      body: JSON.stringify({ old_path: folderPath, new_path: newPath }),
    });
    showToast(`folder renamed to ${newName}`, 'success');
    playSound('success');
    await loadFiles(false);
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast(err.message, 'error');
  } finally {
    setRowBusy(folderPath, false);
  }
}

async function deleteFolderAction(folderPath) {
  const name = folderPath.split('/').pop();
  playSound('delete');
  const ok = await showConfirm({
    title: `delete folder "${name}"?`,
    message: 'all files inside will be moved to trash for 7 days.',
    okText: 'move to trash',
    icon: '🗑️',
    danger: true,
  });
  if (!ok) return;

  setRowBusy(folderPath, true);
  try {
    await api('/folder/delete', {
      method: 'POST',
      body: JSON.stringify({ path: folderPath }),
    });
    showToast(`folder "${name}" moved to trash`, 'success');
    playSound('success');
    await loadFiles(false);
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast(err.message, 'error');
  } finally {
    setRowBusy(folderPath, false);
  }
}

function downloadFolderAction(folderPath) {
  const prefix = `${folderPath}/`;
  const folderFiles = state.files.filter((f) => f.key.startsWith(prefix));
  if (!folderFiles.length) {
    showToast('folder is empty', 'warning');
    return;
  }
  const name = folderPath.split('/').pop() || 'folder';
  downloadAsZip(folderFiles, `${name}.zip`, folderPath);
}

async function restoreTrashAction(trashKeys) {
  if (!trashKeys.length) return;
  trashKeys.forEach((k) => setRowBusy(k, true));
  try {
    const res = await api('/trash/restore', {
      method: 'POST',
      body: JSON.stringify({ trash_keys: trashKeys }),
    });
    trashKeys.forEach((k) => state.selectedKeys.delete(k));
    showToast(`restored ${res.count || trashKeys.length} item(s)`, 'success');
    playSound('success');
    await loadFiles(false);
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast(err.message, 'error');
  } finally {
    trashKeys.forEach((k) => setRowBusy(k, false));
    updateBulkBar();
  }
}

async function permanentDeleteTrashAction(trashKeys, emptyAll = false) {
  playSound('delete');
  const ok = await showConfirm({
    title: emptyAll ? 'empty entire trash?' : `delete ${trashKeys.length} item(s) forever?`,
    message: 'this permanently removes the files from storage and cannot be undone.',
    okText: emptyAll ? 'empty trash' : 'delete forever',
    icon: '🔥',
    danger: true,
  });
  if (!ok) return;

  trashKeys.forEach((k) => setRowBusy(k, true));
  try {
    await api('/trash/delete', {
      method: 'POST',
      body: JSON.stringify({ trash_keys: trashKeys, empty_all: emptyAll }),
    });
    if (emptyAll) state.selectedKeys.clear();
    else trashKeys.forEach((k) => state.selectedKeys.delete(k));
    showToast(emptyAll ? 'trash emptied' : 'permanently deleted', 'success');
    playSound('success');
    await loadFiles(false);
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast(err.message, 'error');
  } finally {
    trashKeys.forEach((k) => setRowBusy(k, false));
    updateBulkBar();
  }
}

let noteCleanup = null;

function openNoteModal() {
  const modal = $('note-modal');
  state.lastFocused = document.activeElement;
  $('note-filename').value = '';
  $('note-content').value = '';
  $('note-encrypt').checked = $('upload-encrypt-toggle').checked;
  modal.classList.remove('hidden');
  noteCleanup = trapFocus(modal);
  setTimeout(() => $('note-filename').focus(), 60);
}

function closeNoteModal() {
  const modal = $('note-modal');
  if (modal.classList.contains('hidden')) return;
  modal.classList.add('hidden');
  if (noteCleanup) noteCleanup();
  noteCleanup = null;
  if (state.lastFocused && document.contains(state.lastFocused)) {
    try { state.lastFocused.focus(); } catch (_) {}
  }
}

async function saveNoteModal() {
  let filename = $('note-filename').value.trim();
  const content = $('note-content').value;
  if (!filename) {
    const ts = new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', '-');
    filename = `note_${ts}.md`;
  }
  if (/[\\/]/.test(filename)) {
    showToast('filename cannot contain slashes', 'error');
    return;
  }
  if (!content.length) {
    showToast('note content cannot be empty', 'warning');
    $('note-content').focus();
    return;
  }
  const encrypt = $('note-encrypt').checked;
  const file = new File([content], filename, { type: 'text/plain; charset=utf-8' });
  closeNoteModal();
  await enqueueUploadEntries([{ file, relativePath: filename }], {
    targetFolder: state.currentFolder,
    mode: 'flat',
    encrypt,
  });
}

let shareKey = null;
let shareTtl = 3600;
let shareCleanup = null;

function openShareModal(key) {
  shareKey = key;
  shareTtl = 3600;
  const modal = $('share-modal');
  state.lastFocused = document.activeElement;
  $('share-filename').textContent = displayName(key);
  $('share-result-wrap').classList.add('hidden');
  $('share-url-input').value = '';
  $('share-expiry-note').textContent = 'anyone with the link can download this file until it expires';
  $('share-ttl-pills').querySelectorAll('.ttl-pill').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.ttl) === shareTtl);
  });
  modal.classList.remove('hidden');
  shareCleanup = trapFocus(modal);
  setTimeout(() => $('share-generate-btn').focus(), 60);
}

function closeShareModal() {
  const modal = $('share-modal');
  if (modal.classList.contains('hidden')) return;
  modal.classList.add('hidden');
  shareKey = null;
  if (shareCleanup) shareCleanup();
  shareCleanup = null;
  if (state.lastFocused && document.contains(state.lastFocused)) {
    try { state.lastFocused.focus(); } catch (_) {}
  }
}

async function generateShareLink() {
  if (!shareKey) return;
  const btn = $('share-generate-btn');
  btn.disabled = true;
  btn.textContent = 'generating…';
  try {
    const res = await api('/share', {
      method: 'POST',
      body: JSON.stringify({ key: shareKey, expires_in: shareTtl }),
    });
    $('share-url-input').value = res.url;
    $('share-result-wrap').classList.remove('hidden');
    const mins = Math.round(shareTtl / 60);
    const label = mins >= 60 ? `${mins / 60}h` : `${mins}m`;
    $('share-expiry-note').textContent = `link active for ${label} · direct download`;
    await copyTextToClipboard(res.url).catch(() => {});
    showToast('ghost link copied to clipboard', 'success');
    playSound('success');
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'generate link';
  }
}

async function handleFolderEntries(entries) {
  if (!entries.length) return;
  const choice = await promptFolderChoice(entries);
  if (!choice || !choice.entries.length) return;
  await enqueueUploadEntries(choice.entries, {
    targetFolder: state.currentFolder,
    mode: choice.mode,
    encrypt: $('upload-encrypt-toggle').checked,
  });
}

function focusStashSearch() {
  const y = stashSearchWrap.getBoundingClientRect().top + window.scrollY - 100;
  window.scrollTo({ top: y, behavior: 'smooth' });
  setTimeout(() => {
    stashSearch.focus();
    stashSearch.select();
  }, 180);
}

const CP_COMMANDS = [
  { id: 'upload', icon: '📤', label: 'Upload Files', hint: 'browse', run: () => { toggleCommandPalette(); fileInput.click(); } },
  { id: 'folder-up', icon: '🗂️', label: 'Upload Folder', hint: 'keep or flat', run: () => { toggleCommandPalette(); folderInput.click(); } },
  { id: 'new-folder', icon: '📂', label: 'New Folder', hint: 'create here', run: () => { toggleCommandPalette(); createNewFolderAction(); } },
  { id: 'new-note', icon: '📝', label: 'New Note / Snippet', hint: 'quick text', run: () => { toggleCommandPalette(); openNoteModal(); } },
  { id: 'grid', icon: '🔲', label: 'Toggle Grid / List View', hint: 'layout', run: () => { toggleCommandPalette(); toggleViewMode(); } },
  { id: 'trash', icon: '🗑️', label: 'Toggle Trash Bin', hint: '7-day retention', run: () => { toggleCommandPalette(); toggleTrashMode(); } },
  { id: 'search', icon: '🔎', label: 'Search Files', hint: 'jump to search', run: () => { toggleCommandPalette(); focusStashSearch(); } },
  { id: 'theme', icon: '🎨', label: 'Toggle Theme', hint: 'matcha / violet', run: () => { toggleTheme(); toggleCommandPalette(); } },
  { id: 'sound', icon: '🔊', label: 'Toggle Sound', hint: 'mute / unmute', run: () => { toggleSound(); toggleCommandPalette(); } },
  { id: 'refresh', icon: '🔄', label: 'Refresh Vault', hint: 'reload', run: () => { toggleCommandPalette(); loadFiles(false); showToast('refreshed', 'info'); } },
  { id: 'lock', icon: '🔒', label: 'Instant Panic Lock', hint: 'Ctrl+Shift+L', run: () => { toggleCommandPalette(); panicLock(); } },
  { id: 'logout', icon: '🚪', label: 'Logout', hint: 'end session', run: () => { toggleCommandPalette(); doLogout(); } },
];

function toggleCommandPalette() {
  const isHidden = cpModal.classList.contains('hidden');
  if (isHidden) {
    cpModal.classList.remove('hidden');
    state.cpActiveIndex = 0;
    setTimeout(() => cpInput.focus(), 50);
    renderCpResults('');
    playSound('pop');
  } else {
    cpModal.classList.add('hidden');
    cpInput.value = '';
  }
}

function updateCpHighlight() {
  const items = cpResults.querySelectorAll('.cp-item');
  items.forEach((el, idx) => {
    const active = idx === state.cpActiveIndex;
    el.classList.toggle('active', active);
    if (active) el.scrollIntoView({ block: 'nearest' });
  });
}

function renderCpResults(query) {
  const q = (query || '').toLowerCase().trim();
  const matches = q
    ? CP_COMMANDS.filter((c) => c.label.toLowerCase().includes(q) || c.id.includes(q))
    : CP_COMMANDS;
  state.cpMatches = matches;

  if (matches.length) {
    cpResults.innerHTML = '<div class="cp-section">Commands</div>' + matches.map((c, idx) =>
      `<div class="${idx === state.cpActiveIndex ? 'cp-item active' : 'cp-item'}" data-idx="${idx}">${c.icon} ${escapeHtml(c.label)}<span class="cp-hint">${escapeHtml(c.hint)}</span></div>`,
    ).join('');
    cpResults.querySelectorAll('.cp-item').forEach((el) => {
      el.addEventListener('mouseenter', () => {
        state.cpActiveIndex = Number(el.dataset.idx);
        updateCpHighlight();
      });
      el.addEventListener('click', () => {
        const cmd = state.cpMatches[Number(el.dataset.idx)];
        if (cmd) cmd.run();
      });
    });
  } else {
    cpResults.innerHTML = '<div class="cp-empty">no matching command</div>';
  }
}

function toggleTrashMode(forceValue = null) {
  state.trashMode = forceValue !== null ? Boolean(forceValue) : !state.trashMode;
  state.selectedKeys.clear();
  updateTrashUI();
  applyFilter();
  playSound('pop');
}

registerLogoutHandler((msg) => doLogout(msg));
registerActiveTransferCheck(hasActiveTransfers);

initUploads({
  onFilesChanged: () => loadFiles(false),
});

initPreview({
  getNavigableKeys: () => (state.trashMode ? [] : state.filteredFiles.map((f) => f.key)),
  onDownload: (key) => downloadFile(key),
  onShare: (key) => openShareModal(key),
  onSaved: () => loadFiles(false),
});

$('confirm-ok').addEventListener('click', () => closeConfirm(true));
$('confirm-cancel').addEventListener('click', () => closeConfirm(false));
$('confirm-modal').querySelector('[data-close-confirm]').addEventListener('click', () => closeConfirm(false));

$('rename-ok').addEventListener('click', () => {
  const val = $('rename-input').value.trim();
  if (!val) {
    $('rename-input').focus();
    return;
  }
  closeRename(val);
});
$('rename-cancel').addEventListener('click', () => closeRename(null));
$('rename-modal').querySelector('[data-close-rename]').addEventListener('click', () => closeRename(null));
$('rename-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    const val = $('rename-input').value.trim();
    if (val) closeRename(val);
  }
});

pwToggle.addEventListener('click', () => {
  const isText = passwordInput.type === 'text';
  passwordInput.type = isText ? 'password' : 'text';
  pwToggle.setAttribute('aria-pressed', String(!isText));
  pwToggle.setAttribute('aria-label', isText ? 'Show password' : 'Hide password');
  passwordInput.focus();
  playSound('pop');
});

$('sound-btn').addEventListener('click', toggleSound);
$('theme-btn').addEventListener('click', toggleTheme);
$('panic-lock-btn').addEventListener('click', panicLock);
$('logout-btn').addEventListener('click', () => { playSound('delete'); doLogout(); });
$('search-trigger').addEventListener('click', toggleCommandPalette);
$('cp-backdrop').addEventListener('click', toggleCommandPalette);

cpInput.addEventListener('input', (e) => {
  state.cpActiveIndex = 0;
  renderCpResults(e.target.value);
});
cpInput.addEventListener('keydown', (e) => {
  if (!state.cpMatches.length) return;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    state.cpActiveIndex = (state.cpActiveIndex + 1) % state.cpMatches.length;
    updateCpHighlight();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    state.cpActiveIndex = (state.cpActiveIndex - 1 + state.cpMatches.length) % state.cpMatches.length;
    updateCpHighlight();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    state.cpMatches[state.cpActiveIndex]?.run();
  }
});

loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (loginBtn.disabled) return;
  loginError.textContent = '';
  const username = $('username').value.trim();
  const password = passwordInput.value;

  if (!username || !password) {
    loginError.textContent = 'both fields, please ✋';
    playSound('delete');
    return;
  }
  if (!navigator.onLine) {
    loginError.textContent = "you're offline — try again when connected";
    return;
  }

  setButtonLoading(loginBtn, true, 'enter vault', 'entering…');
  playSound('click');

  try {
    const res = await fetch(`${API}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    if (res.status === 423) {
      enterLockMode('');
      showToast('vault locked — verify owner email', 'warning');
      playSound('delete');
      return;
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.detail || 'Invalid credentials');
    }
    const data = await res.json();
    if (!data || !data.token) throw new Error('Login response was invalid');

    setAuthSession(data.token, data.expires_in);
    loginForm.reset();
    playSound('success');
    showApp();
  } catch (err) {
    loginError.textContent = err.message || 'Login failed';
    playSound('delete');
  } finally {
    setButtonLoading(loginBtn, false, 'enter vault', 'entering…');
  }
});

unlockEmailForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (unlockSendBtn.disabled) return;
  loginError.textContent = '';
  const email = unlockEmailInput.value.trim();

  if (!email || !email.includes('@')) {
    loginError.textContent = 'enter a valid email address';
    playSound('delete');
    return;
  }
  if (!navigator.onLine) {
    loginError.textContent = "you're offline — try again when connected";
    return;
  }

  setButtonLoading(unlockSendBtn, true, 'send verification code', 'checking…');
  playSound('click');

  try {
    const res = await fetch(`${API}/auth/request-unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || 'Request failed');
    if (data.status === 'unlocked') {
      exitLockMode('vault is already unlocked');
      return;
    }

    state.unlockEmail = email;
    unlockInfo.textContent = data.message || 'If this email matches the vault owner, a verification code has been sent.';
    unlockEmailForm.classList.add('hidden');
    unlockOtpForm.classList.remove('hidden');
    unlockOtpInput.value = '';
    startResendCooldown(60);
    playSound('pop');
    setTimeout(() => unlockOtpInput.focus(), 80);
  } catch (err) {
    loginError.textContent = err.message || 'Could not process request';
    playSound('delete');
  } finally {
    setButtonLoading(unlockSendBtn, false, 'send verification code', 'checking…');
  }
});

unlockOtpInput.addEventListener('input', () => {
  unlockOtpInput.value = unlockOtpInput.value.replace(/\D/g, '').slice(0, 6);
});

unlockOtpForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (unlockVerifyBtn.disabled) return;
  loginError.textContent = '';
  const code = unlockOtpInput.value.replace(/\D/g, '');
  if (code.length !== 6) {
    loginError.textContent = 'enter the 6-digit verification code';
    playSound('delete');
    return;
  }
  if (!navigator.onLine) {
    loginError.textContent = "you're offline — try again when connected";
    return;
  }

  setButtonLoading(unlockVerifyBtn, true, 'verify & reset limit', 'verifying…');
  playSound('click');

  try {
    const res = await fetch(`${API}/auth/verify-unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || 'Invalid or expired code');
    playSound('success');
    exitLockMode('login limit reset — you can sign in now');
  } catch (err) {
    loginError.textContent = err.message || 'Verification failed';
    playSound('delete');
  } finally {
    setButtonLoading(unlockVerifyBtn, false, 'verify & reset limit', 'verifying…');
  }
});

unlockChangeEmail.addEventListener('click', () => {
  loginError.textContent = '';
  unlockOtpForm.classList.add('hidden');
  unlockEmailForm.classList.remove('hidden');
  playSound('pop');
  setTimeout(() => unlockEmailInput.focus(), 60);
});

unlockResendBtn.addEventListener('click', async () => {
  if (state.resendCooldown > 0 || !state.unlockEmail) return;
  if (!navigator.onLine) {
    loginError.textContent = "you're offline — try again when connected";
    return;
  }
  loginError.textContent = '';
  unlockResendBtn.disabled = true;
  unlockResendBtn.textContent = 'sending…';
  try {
    const res = await fetch(`${API}/auth/request-unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: state.unlockEmail }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || 'Request failed');
    if (data.status === 'unlocked') {
      exitLockMode('vault is already unlocked');
      return;
    }
    unlockInfo.textContent = data.message || 'If this email matches the vault owner, a verification code has been sent.';
    startResendCooldown(60);
    playSound('pop');
  } catch (err) {
    loginError.textContent = err.message || 'Could not resend code';
    unlockResendBtn.disabled = false;
    unlockResendBtn.textContent = 'resend code';
    playSound('delete');
  }
});

$('btn-browse-files').addEventListener('click', (e) => {
  e.stopPropagation();
  fileInput.click();
});
$('btn-browse-folder').addEventListener('click', (e) => {
  e.stopPropagation();
  folderInput.click();
});
$('btn-upload-folder-bar').addEventListener('click', () => folderInput.click());
$('btn-new-folder').addEventListener('click', createNewFolderAction);
$('btn-new-note').addEventListener('click', openNoteModal);
$('btn-trash-toggle').addEventListener('click', () => toggleTrashMode());
$('btn-trash-back').addEventListener('click', () => toggleTrashMode(false));
$('btn-empty-trash').addEventListener('click', () => permanentDeleteTrashAction([], true));
$('view-toggle-btn').addEventListener('click', toggleViewMode);

$('note-close').addEventListener('click', closeNoteModal);
$('note-cancel').addEventListener('click', closeNoteModal);
$('note-modal').querySelector('[data-close-note]').addEventListener('click', closeNoteModal);
$('note-save').addEventListener('click', saveNoteModal);

$('share-close').addEventListener('click', closeShareModal);
$('share-modal').querySelector('[data-close-share]').addEventListener('click', closeShareModal);
$('share-generate-btn').addEventListener('click', generateShareLink);
$('share-copy-btn').addEventListener('click', async () => {
  const val = $('share-url-input').value;
  if (!val) return;
  await copyTextToClipboard(val).catch(() => {});
  showToast('link copied', 'success');
  playSound('pop');
});
$('share-ttl-pills').addEventListener('click', (e) => {
  const pill = e.target.closest('.ttl-pill');
  if (!pill) return;
  shareTtl = Number(pill.dataset.ttl) || 3600;
  $('share-ttl-pills').querySelectorAll('.ttl-pill').forEach((b) => b.classList.toggle('active', b === pill));
  playSound('pop');
});

$('filter-pills').addEventListener('click', (e) => {
  const pill = e.target.closest('.filter-pill');
  if (!pill) return;
  state.filterType = pill.dataset.filter || 'all';
  updateFilterPillUI();
  playSound('pop');
  applyFilter();
});

sortSelect.addEventListener('change', () => {
  state.sortBy = sortSelect.value;
  try { localStorage.setItem('gv-sort', state.sortBy); } catch (_) {}
  playSound('pop');
  applyFilter();
});

const stashSearchDebounced = debounce(() => {
  state.query = stashSearch.value;
  const hasQuery = !!stashSearch.value;
  stashSearchClear.classList.toggle('hidden', !hasQuery);
  stashSearchWrap.classList.toggle('has-query', hasQuery);
  applyFilter();
}, 90);

stashSearch.addEventListener('input', stashSearchDebounced);
stashSearch.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (stashSearch.value) {
      stashSearch.value = '';
      state.query = '';
      stashSearchClear.classList.add('hidden');
      stashSearchWrap.classList.remove('has-query');
      applyFilter();
      playSound('delete');
    } else {
      stashSearch.blur();
    }
  }
});
stashSearchClear.addEventListener('click', () => {
  stashSearch.value = '';
  state.query = '';
  stashSearchClear.classList.add('hidden');
  stashSearchWrap.classList.remove('has-query');
  applyFilter();
  stashSearch.focus();
  playSound('delete');
});

filesList.addEventListener('change', (e) => {
  const cb = e.target.closest('.file-check');
  if (!cb) return;
  const row = cb.closest('.file-row');
  if (!row) return;
  const key = row.dataset.key;
  if (!key) return;
  if (cb.checked) {
    state.selectedKeys.add(key);
    row.classList.add('selected');
  } else {
    state.selectedKeys.delete(key);
    row.classList.remove('selected');
  }
  playSound('pop');
  updateBulkBar();
});

filesList.addEventListener('click', (e) => {
  if (e.target.closest('.file-check')) return;
  const folderRow = e.target.closest('.folder-row');
  if (folderRow) {
    const folderPath = folderRow.dataset.folderPath;
    if (!folderPath || state.busyKeys.has(folderPath)) return;
    const btn = e.target.closest('button');
    if (btn) {
      playSound('pop');
      if (btn.classList.contains('folder-zip-btn')) downloadFolderAction(folderPath);
      else if (btn.classList.contains('folder-rename-btn')) renameFolderAction(folderPath);
      else if (btn.classList.contains('folder-del-btn')) deleteFolderAction(folderPath);
      return;
    }
    state.currentFolder = folderPath;
    state.selectedKeys.clear();
    playSound('pop');
    applyFilter();
    return;
  }

  const row = e.target.closest('.file-row');
  if (!row) return;
  const key = row.dataset.key;
  if (!key || state.busyKeys.has(key)) return;

  const btn = e.target.closest('button');
  if (btn) {
    playSound('pop');
    if (state.trashMode) {
      if (btn.classList.contains('restore-btn')) restoreTrashAction([key]);
      else if (btn.classList.contains('del-btn')) permanentDeleteTrashAction([key], false);
      return;
    }
    if (btn.classList.contains('view-btn')) previewFile(key);
    else if (btn.classList.contains('dl-btn')) downloadFile(key);
    else if (btn.classList.contains('share-btn')) openShareModal(key);
    else if (btn.classList.contains('move-btn')) moveFilesAction([key]);
    else if (btn.classList.contains('rename-btn')) renameFile(key);
    else if (btn.classList.contains('del-btn')) deleteFile(key);
    return;
  }

  if (!state.trashMode && e.target.closest('[data-open-preview]')) {
    playSound('pop');
    previewFile(key);
  }
});

bulkSelectAll.addEventListener('change', () => {
  const check = bulkSelectAll.checked;
  state.filteredFiles.forEach((item) => {
    const k = state.trashMode ? item.trash_key : item.key;
    if (check) state.selectedKeys.add(k);
    else state.selectedKeys.delete(k);
  });
  filesList.querySelectorAll('.file-row[data-key]').forEach((row) => {
    const sel = state.selectedKeys.has(row.dataset.key);
    row.classList.toggle('selected', sel);
    const cb = row.querySelector('.file-check');
    if (cb) cb.checked = sel;
  });
  playSound('pop');
  updateBulkBar();
});

bulkCancel.addEventListener('click', () => {
  state.selectedKeys.clear();
  filesList.querySelectorAll('.file-row[data-key]').forEach((row) => {
    row.classList.remove('selected');
    const cb = row.querySelector('.file-check');
    if (cb) cb.checked = false;
  });
  updateBulkBar();
  playSound('pop');
});

bulkDownload.addEventListener('click', () => {
  const keys = Array.from(state.selectedKeys);
  const selectedFiles = state.files.filter((f) => keys.includes(f.key));
  if (!selectedFiles.length) return;
  const label = state.currentFolder ? `${state.currentFolder.split('/').pop()}_selected.zip` : 'ghostvault_files.zip';
  downloadAsZip(selectedFiles, label, state.currentFolder);
});

bulkMove.addEventListener('click', () => {
  moveFilesAction(Array.from(state.selectedKeys));
});

bulkRestore.addEventListener('click', () => {
  restoreTrashAction(Array.from(state.selectedKeys));
});

bulkDelete.addEventListener('click', async () => {
  const keys = Array.from(state.selectedKeys);
  if (!keys.length) return;
  if (state.trashMode) {
    await permanentDeleteTrashAction(keys, false);
    return;
  }
  playSound('delete');
  const ok = await showConfirm({
    title: `move ${keys.length} ${keys.length === 1 ? 'file' : 'files'} to trash?`,
    message: 'selected files will stay in trash for 7 days.',
    okText: 'move to trash',
    icon: '🗑️',
    danger: true,
  });
  if (!ok) return;

  bulkDelete.disabled = true;
  bulkDelete.textContent = 'moving…';
  keys.forEach((k) => setRowBusy(k, true));
  try {
    await api('/delete-bulk', {
      method: 'POST',
      body: JSON.stringify({ keys }),
    });
    keys.forEach((k) => state.selectedKeys.delete(k));
    if (getCurrentPreviewKey() && keys.includes(getCurrentPreviewKey())) closePreview();
    showToast(`${keys.length} ${keys.length === 1 ? 'file' : 'files'} moved to trash`, 'success');
    playSound('success');
    await loadFiles(false);
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast(err.message, 'error');
  } finally {
    keys.forEach((k) => setRowBusy(k, false));
    bulkDelete.disabled = false;
    bulkDelete.textContent = 'delete';
    updateBulkBar();
  }
});

let dragCounter = 0;

uploadZone.addEventListener('click', (e) => {
  if (e.target.closest('input, button, label')) return;
  fileInput.click();
});
uploadZone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    fileInput.click();
  }
});
uploadZone.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragCounter++;
  if (dragCounter === 1) uploadZone.classList.add('dragover');
});
uploadZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
});
uploadZone.addEventListener('dragleave', (e) => {
  e.preventDefault();
  dragCounter--;
  if (dragCounter <= 0) {
    dragCounter = 0;
    uploadZone.classList.remove('dragover');
  }
});
uploadZone.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragCounter = 0;
  uploadZone.classList.remove('dragover');
  if (state.trashMode) return;
  const { entries, hasDirectory } = await extractDroppedEntries(e.dataTransfer);
  if (!entries.length) return;
  if (hasDirectory) {
    await handleFolderEntries(entries);
  } else {
    await enqueueUploadEntries(entries, {
      targetFolder: state.currentFolder,
      mode: 'flat',
      encrypt: $('upload-encrypt-toggle').checked,
    });
  }
});

fileInput.addEventListener('change', async () => {
  const files = Array.from(fileInput.files || []);
  fileInput.value = '';
  if (!files.length) return;
  await enqueueUploadEntries(
    files.map((file) => ({ file, relativePath: file.name })),
    {
      targetFolder: state.currentFolder,
      mode: 'flat',
      encrypt: $('upload-encrypt-toggle').checked,
    },
  );
});

folderInput.addEventListener('change', async () => {
  const entries = extractInputFolderFiles(folderInput.files);
  folderInput.value = '';
  if (!entries.length) return;
  await handleFolderEntries(entries);
});

$('fab-upload').addEventListener('click', () => {
  if (state.trashMode) toggleTrashMode(false);
  fileInput.click();
});

document.addEventListener('paste', (e) => {
  if (appView.classList.contains('hidden') || state.trashMode) return;
  const target = e.target;
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
  const files = Array.from(e.clipboardData?.files || []);
  if (files.length) {
    e.preventDefault();
    enqueueUploadEntries(
      files.map((file) => ({ file, relativePath: file.name })),
      {
        targetFolder: state.currentFolder,
        mode: 'flat',
        encrypt: $('upload-encrypt-toggle').checked,
      },
    );
  }
});

document.addEventListener('keydown', (e) => {
  recordUserActivity();
  const isMac = navigator.platform.toLowerCase().includes('mac');
  const mod = isMac ? e.metaKey : e.ctrlKey;

  if (mod && e.shiftKey && e.key.toLowerCase() === 'l' && !appView.classList.contains('hidden')) {
    e.preventDefault();
    panicLock();
    return;
  }

  if (mod && e.key.toLowerCase() === 'k' && !appView.classList.contains('hidden')) {
    e.preventDefault();
    toggleCommandPalette();
    return;
  }

  if (isPreviewOpen() && !isPreviewEditing()) {
    if (e.key === 'ArrowLeft') { e.preventDefault(); navigatePreview(-1); return; }
    if (e.key === 'ArrowRight') { e.preventDefault(); navigatePreview(1); return; }
  }

  const anyModalOpen = !cpModal.classList.contains('hidden')
    || isPreviewOpen()
    || !$('confirm-modal').classList.contains('hidden')
    || !$('rename-modal').classList.contains('hidden')
    || !$('folder-choice-modal').classList.contains('hidden')
    || !$('new-folder-modal').classList.contains('hidden')
    || !$('note-modal').classList.contains('hidden')
    || !$('share-modal').classList.contains('hidden')
    || !$('move-modal').classList.contains('hidden')
    || !$('crypto-modal').classList.contains('hidden');

  const typing = e.target && (
    e.target.tagName === 'INPUT'
    || e.target.tagName === 'TEXTAREA'
    || e.target.tagName === 'SELECT'
    || e.target.isContentEditable
  );

  if (e.key === '/' && !typing && !anyModalOpen && !appView.classList.contains('hidden')) {
    e.preventDefault();
    focusStashSearch();
    return;
  }

  if (e.key === 'Escape') {
    if (!$('crypto-modal').classList.contains('hidden')) { closeCryptoModal(null); return; }
    if (!$('confirm-modal').classList.contains('hidden')) { closeConfirm(false); return; }
    if (!$('rename-modal').classList.contains('hidden')) { closeRename(null); return; }
    if (!$('folder-choice-modal').classList.contains('hidden')) { closeFolderChoice(null); return; }
    if (!$('new-folder-modal').classList.contains('hidden')) { closeNewFolder(null); return; }
    if (!$('move-modal').classList.contains('hidden')) { closeMoveModal(null); return; }
    if (!$('note-modal').classList.contains('hidden')) { closeNoteModal(); return; }
    if (!$('share-modal').classList.contains('hidden')) { closeShareModal(); return; }
    if (!cpModal.classList.contains('hidden')) { toggleCommandPalette(); return; }
    if (isPreviewOpen()) { closePreview(); return; }
  }
});

['click', 'pointerdown', 'scroll'].forEach((evt) => {
  document.addEventListener(evt, recordUserActivity, { passive: true });
});

window.addEventListener('online', updateNetworkStatus);
window.addEventListener('offline', updateNetworkStatus);

document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'visible' && state.token && !appView.classList.contains('hidden')) {
    if (state.expiresAt && Date.now() > state.expiresAt) {
      doLogout('Session expired. Login again.');
      return;
    }
    await ensureFreshToken(false);
    if (state.listLoaded) loadFiles(false);
  }
});

window.addEventListener('beforeunload', (e) => {
  if (hasActiveTransfers()) {
    e.preventDefault();
    e.returnValue = '';
  }
});

window.addEventListener('resize', () => {
  const c = $('cursor');
  const f = $('cursor-follower');
  const hide = window.innerWidth <= 768;
  if (c) c.style.display = hide ? 'none' : '';
  if (f) f.style.display = hide ? 'none' : '';
});

window.addEventListener('DOMContentLoaded', () => {
  updateNetworkStatus();
  try {
    applyTheme(localStorage.getItem('gv-theme') === 'matcha' ? 'matcha' : 'default');
    applyMute(localStorage.getItem('gv-muted') === '1');
    applyViewMode(localStorage.getItem('gv-view') === 'grid' ? 'grid' : 'list');
    const savedSort = localStorage.getItem('gv-sort');
    if (savedSort && Array.from(sortSelect.options).some((o) => o.value === savedSort)) {
      state.sortBy = savedSort;
      sortSelect.value = savedSort;
    }
  } catch (_) {
    applyTheme('default');
    applyMute(false);
    applyViewMode('list');
  }

  initCustomCursor();
  initTiltOn(document.querySelectorAll('[data-tilt]'));
  setGreeting();

  const u = $('username');
  if (u && !loginView.classList.contains('hidden')) {
    checkLockStatus();
    setTimeout(() => {
      if (!state.locked) u.focus();
    }, 200);
  }
});