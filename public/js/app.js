import {
  API, $, state, api, ICON_DL, STORAGE_QUOTA_BYTES,
  escapeHtml, escapeRegex, formatSize, relativeTime, formatFullDate,
  splitKeyPath, displayName, baseDisplayName, isEncryptedKey,
  getFileMeta, getFileCategory, getFileExtension, isPinned, isPublicAsset, getPublicAsset, getFileTags, getAllUniqueTags,
  encodeKeyPath, debounce,
  playSound, applyMute, toggleSound, showToast, trapFocus, copyTextToClipboard,
  showConfirm, closeConfirm, showRename, closeRename,
  registerLogoutHandler, registerActiveTransferCheck,
  setAuthSession, clearAuthSession, recordUserActivity, ensureFreshToken,
  openAnimatedModal, closeAnimatedModal, isModalOpen,
  syncSlidingIndicator, scrambleText, animateStatNumber,
} from './api.js';
import {
  closeCryptoModal, registerSessionKeyListener,
  clearCachedPassphrase, computeSha256Hex,
} from './crypto.js';
import {
  extractDroppedEntries, extractInputFolderFiles,
  promptFolderChoice, closeFolderChoice,
  promptNewFolder, closeNewFolder,
  promptMoveTarget, closeMoveModal,
  getFolderViewItems, renderBreadcrumbs,
  setInternalDragKeys, getInternalDragKeys, clearInternalDragKeys, isInternalDragActive,
} from './folders.js';
import {
  initUploads, enqueueUploadEntries, downloadAsZip,
  downloadEncryptedSmart, toggleFileEncryption,
  abortAllTransfers, hasActiveTransfers, closeConflictModal,
} from './uploads.js';
import {
  initPreview, previewFile, closePreview,
  isPreviewOpen, isPreviewEditing, isPreviewFindOpen,
  openPreviewFind, closePreviewFind, navigatePreview,
  getCurrentPreviewKey, refreshPreviewPinState,
} from './preview.js';

const loginView = $('login-view');
const appView = $('app-view');
const topbar = appView?.querySelector('.topbar');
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

const globalDropOverlay = $('global-drop-overlay');
const globalDropTarget = $('global-drop-target');

const ICON_MORE = '<svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>';

let thumbObserver = null;
let pendingThumbKeys = new Set();
let thumbBatchTimer = null;
let globalDragDepth = 0;
let listRenderReason = 'init';
let pendingSharedPayload = new URLSearchParams(window.location.search).get('shared') === '1';

function setGreeting() {
  const heroGreeting = $('hero-greeting');
  if (!heroGreeting) return;
  const h = new Date().getHours();
  let text, emoji;
  if (h < 5) { text = '3am grind'; emoji = '🌙'; }
  else if (h < 12) { text = 'morning, ghost'; emoji = '☀️'; }
  else if (h < 17) { text = 'afternoon vibes'; emoji = '🌤️'; }
  else if (h < 22) { text = 'evening, ghost'; emoji = '🌆'; }
  else { text = 'late night mode'; emoji = '🌙'; }
  heroGreeting.innerHTML = `${text} <span class="wave">${emoji}</span>`;
}

function applyTheme(theme) {
  state.theme = theme;
  document.body.setAttribute('data-theme', theme);
  try { localStorage.setItem('gv-theme', theme); } catch (_) {}
}

function toggleTheme(e) {
  const next = state.theme === 'matcha' ? 'default' : 'matcha';
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finishFeedback = () => {
    playSound('success');
    showToast(next === 'matcha' ? 'matcha mode on 🍵' : 'violet mode on 🎨', 'success');
  };

  if (!document.startViewTransition || reduced) {
    applyTheme(next);
    finishFeedback();
    return;
  }

  let x = window.innerWidth / 2;
  let y = window.innerHeight / 2;
  if (e && typeof e.clientX === 'number' && (e.clientX || e.clientY)) {
    x = e.clientX;
    y = e.clientY;
  } else {
    const btnRect = $('theme-btn')?.getBoundingClientRect();
    if (btnRect && btnRect.width) {
      x = btnRect.left + btnRect.width / 2;
      y = btnRect.top + btnRect.height / 2;
    }
  }

  const maxR = Math.hypot(
    Math.max(x, window.innerWidth - x),
    Math.max(y, window.innerHeight - y),
  );
  const root = document.documentElement;
  root.style.setProperty('--ripple-x', `${x}px`);
  root.style.setProperty('--ripple-y', `${y}px`);
  root.style.setProperty('--ripple-r', `${maxR}px`);
  root.classList.add('theme-ripple');

  const transition = document.startViewTransition(() => {
    applyTheme(next);
  });

  finishFeedback();
  transition.finished.finally(() => {
    root.classList.remove('theme-ripple');
  });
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
  listRenderReason = 'view-morph';
  playSound('pop');
  applyFilter();
}

let ghostGulpTimer = null;

function syncGhostVibeTag(overrideText = null, animate = false) {
  const tagText = $('ghost-vibe-text');
  if (!tagText) return;
  const nextText = overrideText || (isUploadEncryptEnabled() ? 'stealth aes-256' : 'zero traces fr');
  if (animate) scrambleText(tagText, nextText, 240);
  else tagText.textContent = nextText;
}

function syncGhostCopy(animate = false) {
  const stealth = isUploadEncryptEnabled();
  const titleEl = $('upload-title');
  const subEl = $('upload-subtitle');
  const dropTitleEl = $('global-drop-title');
  const nextTitle = stealth ? 'stealth mode on — eyes off' : "drop it here — i won't snitch";
  if (titleEl) {
    if (animate) scrambleText(titleEl, nextTitle, 280);
    else titleEl.textContent = nextTitle;
  }
  if (subEl) {
    subEl.textContent = stealth
      ? "aes-256 in your browser · even i can't peek · 100 MB max"
      : 'ctrl+v works too · up to 500 MB · zero drama';
  }
  if (dropTitleEl) {
    dropTitleEl.textContent = stealth ? 'feed the stealth ghost' : 'feed the ghost';
  }
}

function triggerGhostGulp() {
  if (!uploadZone) return;
  if (ghostGulpTimer) clearTimeout(ghostGulpTimer);
  uploadZone.classList.remove('ghost-gulp');
  void uploadZone.offsetWidth;
  uploadZone.classList.add('ghost-gulp');
  syncGhostVibeTag('nom nom · stashed');
  ghostGulpTimer = setTimeout(() => {
    uploadZone.classList.remove('ghost-gulp');
    syncGhostVibeTag();
    ghostGulpTimer = null;
  }, 950);
}

function initGhostZone() {
  if (!uploadZone) return;
  if (window.matchMedia('(hover: none)').matches || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const face = uploadZone.querySelector('.ghost-face');
  const pupils = Array.from(uploadZone.querySelectorAll('.ghost-pupil'));
  if (!face || !pupils.length) return;

  let targetX = 0;
  let targetY = 0;
  let rafId = null;

  const updatePupils = () => {
    rafId = null;
    if (appView.classList.contains('hidden') || state.trashMode || isAnyModalOpen() || window.innerWidth <= 720) return;
    const rect = face.getBoundingClientRect();
    if (!rect.width || rect.bottom < -80 || rect.top > window.innerHeight + 80) return;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = targetX - cx;
    const dy = targetY - cy;
    const dist = Math.hypot(dx, dy) || 1;
    const factor = Math.min(1, dist / 240);
    const ox = (dx / dist) * 4.2 * factor;
    const oy = (dy / dist) * 3.2 * factor;
    const tr = `translate3d(${ox.toFixed(2)}px, ${oy.toFixed(2)}px, 0)`;
    for (const p of pupils) p.style.transform = tr;
  };

  document.addEventListener('mousemove', (e) => {
    targetX = e.clientX;
    targetY = e.clientY;
    if (!rafId) rafId = requestAnimationFrame(updatePupils);
  }, { passive: true });

  document.addEventListener('mouseleave', () => {
    for (const p of pupils) p.style.transform = 'translate3d(0, 0, 0)';
  });
}

let loginGhostSpookTimer = null;

function setLoginGhostPupils(ox, oy) {
  const ghost = $('login-ghost');
  if (!ghost) return;
  const tr = `translate3d(${ox.toFixed(2)}px, ${oy.toFixed(2)}px, 0)`;
  ghost.querySelectorAll('.login-ghost-pupil').forEach((p) => {
    p.style.transform = tr;
  });
}

function syncLoginGhostState() {
  const ghost = $('login-ghost');
  if (!ghost) return;
  const pwVisible = passwordInput.type === 'text';
  const pwFocused = document.activeElement === passwordInput;
  ghost.classList.toggle('ghost-locked', state.locked);
  ghost.classList.toggle('ghost-peek', !state.locked && pwVisible);
  ghost.classList.toggle('ghost-privacy', !state.locked && pwFocused && !pwVisible);
  if (pwVisible) setLoginGhostPupils(1.8, 2.2);
}

function triggerLoginGhostSpook() {
  const ghost = $('login-ghost');
  if (!ghost) return;
  if (loginGhostSpookTimer) clearTimeout(loginGhostSpookTimer);
  ghost.classList.remove('ghost-spook', 'ghost-happy');
  void ghost.offsetWidth;
  ghost.classList.add('ghost-spook');
  setLoginGhostPupils(0, 0);
  loginGhostSpookTimer = setTimeout(() => {
    ghost.classList.remove('ghost-spook');
    syncLoginGhostState();
    loginGhostSpookTimer = null;
  }, 750);
}

function resetLoginGhost() {
  const ghost = $('login-ghost');
  if (loginGhostSpookTimer) {
    clearTimeout(loginGhostSpookTimer);
    loginGhostSpookTimer = null;
  }
  if (passwordInput) passwordInput.type = 'password';
  if (pwToggle) {
    pwToggle.setAttribute('aria-pressed', 'false');
    pwToggle.setAttribute('aria-label', 'Show password');
  }
  if (ghost) {
    ghost.classList.remove('ghost-privacy', 'ghost-peek', 'ghost-spook', 'ghost-happy', 'ghost-locked');
  }
  loginView?.querySelector('.login-card')?.classList.remove('vault-unlocking');
  setLoginGhostPupils(0, 0);
}

function initLoginGhost() {
  const ghost = $('login-ghost');
  if (!ghost) return;
  const usernameEl = $('username');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const trackInput = (el) => {
    const ratio = Math.min(1, (el.value.length || 0) / 18);
    setLoginGhostPupils(-2.4 + ratio * 4.8, 2.4);
  };

  if (usernameEl) {
    usernameEl.addEventListener('focus', () => {
      syncLoginGhostState();
      trackInput(usernameEl);
    });
    usernameEl.addEventListener('input', () => trackInput(usernameEl));
    usernameEl.addEventListener('blur', () => {
      if (document.activeElement !== passwordInput) setLoginGhostPupils(0, 0);
    });
  }

  if (passwordInput) {
    passwordInput.addEventListener('focus', syncLoginGhostState);
    passwordInput.addEventListener('blur', (e) => {
      if (e.relatedTarget === pwToggle) return;
      syncLoginGhostState();
    });
  }

  if (unlockOtpInput) {
    unlockOtpInput.addEventListener('focus', () => setLoginGhostPupils(0, 2.5));
    unlockOtpInput.addEventListener('blur', () => setLoginGhostPupils(0, 0));
  }

  if (window.matchMedia('(hover: none)').matches || reduced) return;

  let tx = 0;
  let ty = 0;
  let rafId = null;

  const paintPupils = () => {
    rafId = null;
    if (loginView.classList.contains('hidden')) return;
    if (document.activeElement === usernameEl || document.activeElement === passwordInput) return;
    const rect = ghost.getBoundingClientRect();
    if (!rect.width) return;
    const dx = tx - (rect.left + rect.width / 2);
    const dy = ty - (rect.top + rect.height / 2);
    const dist = Math.hypot(dx, dy) || 1;
    const factor = Math.min(1, dist / 220);
    setLoginGhostPupils((dx / dist) * 3.1 * factor, (dy / dist) * 2.5 * factor);
  };

  document.addEventListener('mousemove', (e) => {
    if (loginView.classList.contains('hidden')) return;
    tx = e.clientX;
    ty = e.clientY;
    if (!rafId) rafId = requestAnimationFrame(paintPupils);
  }, { passive: true });
}

let shadesGlintTimer = null;

function setUploadEncrypt(enabled, animate = false) {
  const val = Boolean(enabled);
  const cb = $('upload-encrypt-toggle');
  const btn = $('btn-encrypt-toolbar');
  if (cb) cb.checked = val;
  if (btn) {
    btn.classList.toggle('active', val);
    btn.setAttribute('aria-pressed', String(val));
  }
  topbar?.classList.toggle('stealth-active', val);
  uploadZone?.classList.toggle('ghost-encrypted', val);
  globalDropOverlay?.classList.toggle('ghost-encrypted', val);
  const appOpen = appView && !appView.classList.contains('hidden');
  document.body.classList.toggle('stealth-cloak-on', val && appOpen);
  syncGhostCopy(animate);
  syncGhostVibeTag(null, animate);
  if (animate && val && uploadZone && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    if (shadesGlintTimer) clearTimeout(shadesGlintTimer);
    uploadZone.classList.remove('shades-glint');
    void uploadZone.offsetWidth;
    uploadZone.classList.add('shades-glint');
    shadesGlintTimer = setTimeout(() => {
      uploadZone.classList.remove('shades-glint');
      shadesGlintTimer = null;
    }, 620);
  }
}

function isUploadEncryptEnabled() {
  return Boolean($('upload-encrypt-toggle')?.checked);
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

  const releaseCursor = () => {
    cursor.classList.remove('pressed');
    follower.classList.remove('pressed');
  };

  document.addEventListener('pointerdown', () => {
    cursor.classList.add('pressed');
    follower.classList.add('pressed');
  }, { passive: true });
  document.addEventListener('pointerup', releaseCursor, { passive: true });
  window.addEventListener('blur', releaseCursor);
}

function initCardSpotlight() {
  if (window.matchMedia('(hover: none)').matches || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  let activeEl = null;
  let px = 0;
  let py = 0;
  let rafId = null;

  const paint = () => {
    rafId = null;
    if (!activeEl || !document.contains(activeEl)) return;
    const rect = activeEl.getBoundingClientRect();
    activeEl.style.setProperty('--mx', `${(px - rect.left).toFixed(1)}px`);
    activeEl.style.setProperty('--my', `${(py - rect.top).toFixed(1)}px`);
  };

  document.addEventListener('mousemove', (e) => {
    const card = e.target.closest?.('.stat-card, .file-row');
    if (!card) {
      activeEl = null;
      return;
    }
    activeEl = card;
    px = e.clientX;
    py = e.clientY;
    if (!rafId) rafId = requestAnimationFrame(paint);
  }, { passive: true });
}

function initMagneticButtons() {
  if (window.matchMedia('(hover: none)').matches || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const selector = '.topbar .btn-icon-ghost, .fab, .view-toggle-btn, .preview-nav';
  let activeBtn = null;

  const resetBtn = (btn) => {
    if (!btn) return;
    btn.style.setProperty('--mag-x', '0px');
    btn.style.setProperty('--mag-y', '0px');
  };

  document.addEventListener('pointermove', (e) => {
    const btn = e.target.closest?.(selector);
    if (activeBtn && activeBtn !== btn) {
      resetBtn(activeBtn);
      activeBtn = null;
    }
    if (!btn || btn.disabled) return;
    activeBtn = btn;
    const rect = btn.getBoundingClientRect();
    const dx = ((e.clientX - (rect.left + rect.width / 2)) / Math.max(1, rect.width / 2)) * 4;
    const dy = ((e.clientY - (rect.top + rect.height / 2)) / Math.max(1, rect.height / 2)) * 4;
    btn.style.setProperty('--mag-x', `${dx.toFixed(1)}px`);
    btn.style.setProperty('--mag-y', `${dy.toFixed(1)}px`);
  }, { passive: true });

  const clearActive = () => {
    if (!activeBtn) return;
    resetBtn(activeBtn);
    activeBtn = null;
  };

  document.addEventListener('pointerdown', clearActive, { passive: true });
  document.addEventListener('mouseleave', clearActive);
  window.addEventListener('blur', clearActive);
}

async function ghostVanishRows(keys) {
  if (!Array.isArray(keys) || !keys.length) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const rows = keys.map((k) => findRowByKey(k)).filter(Boolean);
  if (!rows.length) return;
  rows.forEach((row) => row.classList.add('ghost-vanish'));
  await new Promise((r) => setTimeout(r, 240));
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
  syncLoginGhostState();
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
  resetLoginGhost();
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

function closeAllModals(instant = false) {
  closePreview(true);
  closeConfirm(false, instant);
  closeRename(null, instant);
  closeFolderChoice(null, instant);
  closeNewFolder(null, instant);
  closeMoveModal(null, instant);
  closeCryptoModal(null, instant);
  closeConflictModal({ action: 'skip', applyAll: false }, instant);
  closeNoteModal(instant);
  closeShareModal(instant);
  closeStorageModal(instant);
  closeInfoModal(instant);
  closeFileSheet(instant);
  closeAnimatedModal(cpModal, { instant });
  cpInput.value = '';
  globalDragDepth = 0;
  globalDropOverlay?.classList.add('hidden');
}

function updateSharesBadge() {
  const shareCount = Array.isArray(state.meta?.shares) ? state.meta.shares.length : 0;
  const pubCount = Array.isArray(state.meta?.public_assets) ? state.meta.public_assets.length : 0;
  const count = shareCount + pubCount;
  const badge = $('shares-badge');
  if (badge) {
    badge.textContent = String(count);
    badge.classList.toggle('hidden', count === 0);
  }
  const activeCountEl = $('share-active-count');
  if (activeCountEl) activeCountEl.textContent = String(count);
}

function updateQuotaUI(activeBytes, trashBytes, versionsBytes) {
  const totalUsed = activeBytes + trashBytes + versionsBytes;
  const pct = Math.min(100, (totalUsed / STORAGE_QUOTA_BYTES) * 100);
  const activePct = Math.min(100, (activeBytes / STORAGE_QUOTA_BYTES) * 100);
  const trashPct = Math.min(100 - activePct, (trashBytes / STORAGE_QUOTA_BYTES) * 100);
  const verPct = Math.min(100 - activePct - trashPct, (versionsBytes / STORAGE_QUOTA_BYTES) * 100);

  const labelEl = $('stat-quota-text');
  if (labelEl) {
    const pctText = pct > 0 && pct < 0.1 ? '<0.1%' : `${pct.toFixed(1)}%`;
    labelEl.textContent = `${pctText} of 10 GB`;
  }

  const barA = $('quota-bar-active');
  const barT = $('quota-bar-trash');
  const barV = $('quota-bar-versions');
  if (barA) barA.style.width = `${activePct}%`;
  if (barT) barT.style.width = `${trashPct}%`;
  if (barV) barV.style.width = `${verPct}%`;

  const trashSizeChip = $('trash-size-chip');
  if (trashSizeChip) trashSizeChip.textContent = formatSize(trashBytes);
}

function renderTagFilterRow() {
  const row = $('tag-filter-row');
  if (!row) return;
  if (state.trashMode) {
    row.classList.add('hidden');
    return;
  }
  const tags = getAllUniqueTags();
  if (!tags.length) {
    if (state.activeTag) state.activeTag = null;
    row.classList.add('hidden');
    row.innerHTML = '';
    return;
  }
  if (state.activeTag && !tags.some((t) => t.tag === state.activeTag)) {
    state.activeTag = null;
  }
  row.classList.remove('hidden');
  row.innerHTML = tags.map((t) => `
    <button type="button" class="tag-pill${state.activeTag === t.tag ? ' active' : ''} cursor-magnetic" data-tag="${escapeHtml(t.tag)}">
      <span>#${escapeHtml(t.tag)}</span>
      <span>${t.count}</span>
    </button>
  `).join('');
}

async function consumeSharedTargetPayload() {
  if (!pendingSharedPayload) return;
  pendingSharedPayload = false;
  try {
    window.history.replaceState(null, '', '/');
  } catch (_) {}

  if (!('caches' in window)) return;
  try {
    const cache = await caches.open('gv-share-v1');
    const manifestRes = await cache.match('/__shared_manifest');
    if (!manifestRes) return;
    const payload = await manifestRes.json();
    await cache.delete('/__shared_manifest');

    const files = [];
    for (const item of payload.files || []) {
      const fRes = await cache.match(item.key);
      if (!fRes) continue;
      const blob = await fRes.blob();
      await cache.delete(item.key);
      files.push({
        file: new File([blob], item.name || 'shared_file', { type: item.type || blob.type || 'application/octet-stream' }),
        relativePath: item.name || 'shared_file',
      });
    }

    if (files.length) {
      showToast(`importing ${files.length} shared ${files.length === 1 ? 'file' : 'files'}…`, 'info');
      await enqueueUploadEntries(files, {
        targetFolder: state.currentFolder,
        mode: 'flat',
        encrypt: isUploadEncryptEnabled(),
      });
    }

    const combined = [payload.title, payload.text, payload.url].filter(Boolean).join('\n\n').trim();
    if (combined) {
      openNoteModal({
        filename: suggestFilenameForText(combined),
        content: combined,
      });
      showToast('shared content ready to save', 'info');
    }
  } catch (_) {}
}

function updateTopbarScroll() {
  if (!topbar) return;
  const scrolled = !appView.classList.contains('hidden') && window.scrollY > 12;
  topbar.classList.toggle('scrolled', scrolled);
}

function showApp() {
  loginView.querySelector('.login-card')?.classList.remove('vault-unlocking');
  transitionView(() => {
    loginView.classList.add('hidden');
    appView.classList.remove('hidden', 'dashboard-enter');
    void appView.offsetWidth;
    appView.classList.add('dashboard-enter');
    updateTopbarScroll();
  });
  state.query = '';
  state.currentFolder = '';
  state.trashMode = false;
  state.filterType = 'all';
  state.activeTag = null;
  state.kbIndex = -1;
  state.selectedKeys.clear();
  state.busyKeys.clear();
  listRenderReason = 'init';
  updateFilterPillUI();
  updateTrashUI();
  updateBulkBar();
  stashSearch.value = '';
  stashSearchClear.classList.add('hidden');
  stashSearchWrap.classList.remove('has-query');
  document.body.classList.toggle('stealth-cloak-on', isUploadEncryptEnabled());
  setGreeting();
  requestAnimationFrame(() => {
    syncSlidingIndicator($('filter-pills'), '.filter-pill.active');
  });
  loadFiles().then(() => consumeSharedTargetPayload());
}

function doLogout(message = '', instant = false) {
  clearAuthSession();
  clearCachedPassphrase();
  clearInternalDragKeys();
  abortAllTransfers();
  closeAllModals(instant);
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

  topbar?.classList.remove('scrolled');
  document.body.classList.remove('stealth-cloak-on');
  resetLoginGhost();
  loginError.textContent = message || '';
  destroyTiltIn(filesList);
  filesList.innerHTML = '';
  state.files = [];
  state.folders = [];
  state.trash = [];
  state.trashSize = 0;
  state.versionsSize = 0;
  state.meta = { pinned: [], tags: {}, notes: {}, shares: [], public_assets: [], activity: [] };
  state.filteredFiles = [];
  state.visibleFolders = [];
  state.selectedKeys.clear();
  state.busyKeys.clear();
  state.currentFolder = '';
  state.trashMode = false;
  state.activeTag = null;
  state.kbIndex = -1;
  state.listLoaded = false;
  state.lastListFetch = 0;
  updateBulkBar();
  updateSharesBadge();
  updateQuotaUI(0, 0, 0);
  renderTagFilterRow();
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
  state.lastListFetch = Date.now();
  if (showSkeleton) renderSkeleton();

  try {
    const data = await api('/list-files');
    state.files = Array.isArray(data.files) ? data.files : [];
    state.folders = Array.isArray(data.folders) ? data.folders : [];
    state.trash = Array.isArray(data.trash) ? data.trash : [];
    state.trashSize = Number(data.trash_size) || 0;
    state.versionsSize = Number(data.versions_size) || 0;
    state.meta = {
      pinned: Array.isArray(data.meta?.pinned) ? data.meta.pinned : [],
      tags: data.meta?.tags && typeof data.meta.tags === 'object' ? data.meta.tags : {},
      notes: data.meta?.notes && typeof data.meta.notes === 'object' ? data.meta.notes : {},
      shares: Array.isArray(data.meta?.shares) ? data.meta.shares : [],
      public_assets: Array.isArray(data.meta?.public_assets) ? data.meta.public_assets : [],
      activity: Array.isArray(data.meta?.activity) ? data.meta.activity : [],
    };
    state.listLoaded = true;
    state.lastListFetch = Date.now();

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

    const totalBytes = Number(data.total_size) || 0;
    const newCount = Number.isFinite(data.count) ? data.count : state.files.length;
    const newSize = formatSize(totalBytes);
    if (statCount.textContent !== String(newCount)) {
      animateStatNumber(statCount, newCount);
    }
    if (statSize.textContent !== newSize) {
      statSize.textContent = newSize;
      statSize.classList.add('bump');
      setTimeout(() => statSize.classList.remove('bump'), 500);
    }

    updateQuotaUI(totalBytes, state.trashSize, state.versionsSize);
    updateSharesBadge();

    const badge = $('trash-badge');
    const trashCount = state.trash.length;
    badge.textContent = String(trashCount);
    badge.classList.toggle('hidden', trashCount === 0);

    renderTagFilterRow();
    listRenderReason = showSkeleton ? 'init' : 'instant';
    applyFilter();
    refreshPreviewPinState();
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
  const pills = $('filter-pills');
  pills?.querySelectorAll('.filter-pill').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.filter === state.filterType);
  });
  syncSlidingIndicator(pills, '.filter-pill.active');
}

function updateTrashUI() {
  $('trash-banner').classList.toggle('hidden', !state.trashMode);
  $('btn-trash-toggle').classList.toggle('active', state.trashMode);
  $('filter-bar').classList.toggle('hidden', state.trashMode);
  $('upload-zone').classList.toggle('hidden', state.trashMode);
  $('fab-upload')?.classList.toggle('hidden', state.trashMode);
  $('stash-heading').textContent = state.trashMode ? 'the graveyard' : 'your stash';
  bulkDownload.classList.toggle('hidden', state.trashMode);
  bulkMove.classList.toggle('hidden', state.trashMode);
  bulkRestore.classList.toggle('hidden', !state.trashMode);
  bulkDelete.textContent = state.trashMode ? 'delete forever' : 'delete';
  renderTagFilterRow();
}

function highlightMatch(text, query) {
  if (!query || query.startsWith('#')) return escapeHtml(text);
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

function applyKbHighlight() {
  const rows = Array.from(filesList.querySelectorAll('.file-row'));
  rows.forEach((row, idx) => {
    const focused = idx === state.kbIndex;
    row.classList.toggle('kb-focused', focused);
    if (focused) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
}

function applyFilter() {
  state.kbIndex = -1;
  const reason = listRenderReason;
  listRenderReason = 'instant';

  filesList.classList.remove('no-row-anim', 'nav-forward', 'nav-back', 'view-morph');
  if (reason === 'instant') {
    filesList.classList.add('no-row-anim');
  } else if (reason === 'nav-in') {
    void filesList.offsetWidth;
    filesList.classList.add('nav-forward', 'no-row-anim');
  } else if (reason === 'nav-out') {
    void filesList.offsetWidth;
    filesList.classList.add('nav-back', 'no-row-anim');
  } else if (reason === 'view-morph') {
    void filesList.offsetWidth;
    filesList.classList.add('view-morph', 'no-row-anim');
  }

  renderBreadcrumbs(
    $('breadcrumb-bar'),
    state.currentFolder,
    state.trashMode,
    (folder) => {
      listRenderReason = 'nav-out';
      state.currentFolder = folder;
      state.selectedKeys.clear();
      applyFilter();
    },
    (keys, targetFolder) => moveFilesAction(keys, targetFolder),
  );

  const q = state.query.toLowerCase().trim();

  if (state.trashMode) {
    const items = q
      ? state.trash.filter((t) => {
        const label = t.is_folder ? t.folder_path : displayName(t.original_key);
        return label.toLowerCase().includes(q);
      })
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
    state.activeTag,
  );
  state.visibleFolders = subfolders;
  state.filteredFiles = files;
  renderStashItems(subfolders, files, q);
  updateBulkBar();
}

function renderMiniGhost(mood = 'chill') {
  const gradId = `gv-empty-ghost-${mood}`;
  let face = `
    <ellipse cx="26" cy="31" rx="3.4" ry="4.4" fill="#f5f5fa"/>
    <ellipse cx="46" cy="31" rx="3.4" ry="4.4" fill="#f5f5fa"/>
    <circle cx="27" cy="30" r="1.2" fill="#090912"/>
    <circle cx="47" cy="30" r="1.2" fill="#090912"/>
    <path d="M 31 41 Q 36 45, 41 41" stroke="var(--cyan)" stroke-width="2.2" stroke-linecap="round"/>
  `;
  if (mood === 'confused') {
    face = `
      <ellipse cx="26" cy="30" rx="4" ry="4.6" fill="#f5f5fa"/>
      <ellipse cx="46" cy="31" rx="3.2" ry="3.8" fill="#f5f5fa"/>
      <circle cx="27.2" cy="29.5" r="1.4" fill="#090912"/>
      <circle cx="46.8" cy="30.5" r="1.2" fill="#090912"/>
      <circle cx="36" cy="42" r="3.4" fill="rgba(168,85,247,0.22)" stroke="var(--pink)" stroke-width="2"/>
    `;
  } else if (mood === 'sleepy') {
    face = `
      <path d="M 21 32 Q 26 36, 31 32" stroke="#f5f5fa" stroke-width="2.2" stroke-linecap="round"/>
      <path d="M 41 32 Q 46 36, 51 32" stroke="#f5f5fa" stroke-width="2.2" stroke-linecap="round"/>
      <circle cx="36" cy="42" r="2.6" fill="none" stroke="var(--cyan)" stroke-width="1.8"/>
      <text x="54" y="18" fill="var(--cyan)" font-family="Geist Mono, monospace" font-size="11" font-weight="700">z</text>
    `;
  }
  return `
    <div class="empty-ghost-wrap" aria-hidden="true">
      <svg class="empty-ghost-svg" viewBox="0 0 72 76" fill="none">
        <defs>
          <linearGradient id="${gradId}" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="var(--violet)"/>
            <stop offset="50%" stop-color="var(--pink)"/>
            <stop offset="100%" stop-color="var(--cyan)"/>
          </linearGradient>
        </defs>
        <path d="M 10 36 C 10 15, 22 6, 36 6 C 50 6, 62 15, 62 36 L 62 63 Q 55.5 71, 49 63 Q 42.5 55, 36 63 Q 29.5 71, 23 63 Q 16.5 55, 10 63 Z" fill="rgba(22,22,36,0.88)" stroke="url(#${gradId})" stroke-width="2.2" stroke-linejoin="round"/>
        ${face}
      </svg>
    </div>`;
}

function renderTrashItems(items, query) {
  destroyTiltIn(filesList);
  filesList.classList.remove('grid-view');

  if (!items.length) {
    countChip.textContent = '';
    filesList.innerHTML = `
      <div class="empty-state">
        ${renderMiniGhost(query ? 'confused' : 'sleepy')}
        <p>${query ? `ghosted — nothing matched "${escapeHtml(query)}"` : 'graveyard is chill'}</p>
        <p class="hint">deleted files haunt here for 7 days before vanishing</p>
      </div>`;
    return;
  }

  countChip.textContent = `${items.length} in trash`;
  const nowSec = Math.floor(Date.now() / 1000);

  filesList.innerHTML = items.map((t, i) => {
    const isFolder = Boolean(t.is_folder);
    const name = isFolder ? (t.folder_path.split('/').pop() || t.folder_path) : displayName(t.original_key);
    const parentLoc = isFolder
      ? (t.folder_path.includes('/') ? t.folder_path.slice(0, t.folder_path.lastIndexOf('/')) : 'root')
      : (splitKeyPath(t.original_key).folder || 'root');
    const meta = isFolder ? { icon: '📁', cls: 'file-icon-folder' } : getFileMeta(name);
    const sizeLabel = isFolder ? 'empty folder' : formatSize(t.size);
    const daysLeft = Math.max(1, Math.ceil((t.expires_at - nowSec) / 86400));
    const isSelected = state.selectedKeys.has(t.trash_key);
    const isBusy = state.busyKeys.has(t.trash_key);
    const delay = Math.min(i * 25, 300);

    return `
      <div class="file-row${isSelected ? ' selected' : ''}${isBusy ? ' busy' : ''}" tabindex="0" data-key="${escapeHtml(t.trash_key)}" style="animation-delay:${delay}ms">
        <input type="checkbox" class="file-check" aria-label="Select ${escapeHtml(name)}"${isSelected ? ' checked' : ''}>
        <div class="file-icon-wrap ${meta.cls}">${meta.icon}</div>
        <div class="file-info">
          <span class="file-name" title="${escapeHtml(name)}">${highlightMatch(name, query)}</span>
          <span class="file-meta">
            <span>${escapeHtml(sizeLabel)}</span>
            <span class="file-meta-dot"></span>
            <span>${escapeHtml(parentLoc === 'root' ? 'root' : `${parentLoc}/`)}</span>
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
    if (query || state.filterType !== 'all' || state.activeTag) {
      filesList.innerHTML = `
        <div class="empty-state">
          ${renderMiniGhost('confused')}
          <p>ghosted — nothing matched</p>
          <p class="hint">try clearing search, filter, or tag</p>
        </div>`;
    } else {
      filesList.innerHTML = `
        <div class="empty-state">
          ${renderMiniGhost('chill')}
          <p>${state.currentFolder ? "this folder's a ghost town" : 'ghost town in here'}</p>
          <p class="hint">drop files or folders anywhere — i won't snitch ✨</p>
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
        <div class="file-row folder-row${isBusy ? ' busy' : ''}" tabindex="0" data-folder-path="${escapeHtml(dir.path)}" style="animation-delay:${delay}ms">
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
            <button type="button" class="more-btn" title="more actions" aria-label="More actions for ${escapeHtml(dir.name)}">${ICON_MORE}</button>
          </div>
        </div>`;
    }
    return `
      <div class="file-row folder-row${isBusy ? ' busy' : ''}" tabindex="0" data-folder-path="${escapeHtml(dir.path)}" style="animation-delay:${delay}ms">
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
          <button type="button" class="more-btn" title="more actions" aria-label="More actions for ${escapeHtml(dir.name)}">${ICON_MORE}</button>
        </div>
      </div>`;
  }).join('');

  const fileHtml = files.map((f, i) => {
    const name = displayName(f.key);
    const { folder } = splitKeyPath(f.key);
    const meta = getFileMeta(name);
    const encrypted = isEncryptedKey(f.key);
    const published = !encrypted && isPublicAsset(f.key);
    const pinned = isPinned(f.key);
    const tags = getFileTags(f.key);
    const sizeStr = formatSize(Number(f.size) || 0);
    const timeStr = relativeTime(f.last_modified);
    const delay = Math.min((subfolders.length + i) * 25, 320);
    const tagsHtml = tags.slice(0, 3).map((t) => `<span class="file-tag-chip">#${escapeHtml(t)}</span>`).join('');
    const nameHtml = (pinned ? '<span class="file-badge-pin" title="Pinned">★</span>' : '')
      + highlightMatch(name, query)
      + (encrypted ? '<span class="file-badge-lock">AES</span>' : '')
      + (published ? '<span class="file-badge-public" title="Public embed active">PUB</span>' : '')
      + tagsHtml;
    const isSelected = state.selectedKeys.has(f.key);
    const isBusy = state.busyKeys.has(f.key);
    const showPath = Boolean(query || state.filterType !== 'all' || state.activeTag) && folder && folder !== state.currentFolder;
    const isImgThumb = isGrid && !encrypted && meta.type === 'image' && !name.toLowerCase().endsWith('.svg');

    const actionsHtml = `
      <div class="file-actions">
        <button type="button" class="view-btn" title="preview" aria-label="Preview ${escapeHtml(name)}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>
        </button>
        <button type="button" class="dl-btn" title="${encrypted ? 'decrypt & download' : 'download'}" aria-label="Download ${escapeHtml(name)}">${ICON_DL}</button>
        <button type="button" class="pin-btn${pinned ? ' pinned' : ''}" title="${pinned ? 'unpin' : 'pin'}" aria-label="${pinned ? 'Unpin' : 'Pin'} ${escapeHtml(name)}">
          <svg viewBox="0 0 24 24" fill="${pinned ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
        </button>
        ${!encrypted ? `<button type="button" class="share-btn" title="share &amp; public embed" aria-label="Share ${escapeHtml(name)}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>
        </button>` : ''}
        <button type="button" class="info-btn" title="details, tags & versions" aria-label="Info for ${escapeHtml(name)}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>
        </button>
        <button type="button" class="move-btn" title="move" aria-label="Move ${escapeHtml(name)}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/><path d="M12 10v6"/><path d="m15 13-3-3-3 3"/></svg>
        </button>
        <button type="button" class="rename-btn" title="rename" aria-label="Rename ${escapeHtml(name)}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M17 3a2.83 2.83 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>
        </button>
        <button type="button" class="del-btn" title="move to trash" aria-label="Delete ${escapeHtml(name)}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
        </button>
        <button type="button" class="more-btn" title="more actions" aria-label="More actions for ${escapeHtml(name)}">${ICON_MORE}</button>
      </div>`;

    if (isGrid) {
      return `
        <div class="file-row${isSelected ? ' selected' : ''}${isBusy ? ' busy' : ''}" tabindex="0" draggable="true" data-key="${escapeHtml(f.key)}" style="animation-delay:${delay}ms">
          <div class="grid-thumb-box ${meta.cls}" data-open-preview>
            <input type="checkbox" class="file-check" aria-label="Select ${escapeHtml(name)}"${isSelected ? ' checked' : ''}>
            <span class="grid-thumb-fallback">${meta.icon}</span>
            ${isImgThumb ? `<img class="grid-thumb-img" data-thumb-key="${escapeHtml(f.key)}" alt="">` : ''}
          </div>
          <div class="file-info" data-open-preview>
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
      <div class="file-row${isSelected ? ' selected' : ''}${isBusy ? ' busy' : ''}" tabindex="0" draggable="true" data-key="${escapeHtml(f.key)}" style="animation-delay:${delay}ms">
        <input type="checkbox" class="file-check" aria-label="Select ${escapeHtml(name)}"${isSelected ? ' checked' : ''}>
        <div class="file-icon-wrap ${meta.cls}" data-open-preview>${meta.icon}</div>
        <div class="file-info" data-open-preview>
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
  setupGridThumbnails();
}

async function downloadFile(key, raw = false) {
  setRowBusy(key, true);
  try {
    await downloadEncryptedSmart(key, { raw });
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast(err.message, 'error');
  } finally {
    setRowBusy(key, false);
  }
}

async function togglePinAction(key) {
  const nextPinned = !isPinned(key);
  setRowBusy(key, true);
  try {
    await api('/meta/pin', {
      method: 'POST',
      body: JSON.stringify({ key, pinned: nextPinned }),
    });
    if (nextPinned) {
      if (!state.meta.pinned.includes(key)) state.meta.pinned.unshift(key);
    } else {
      state.meta.pinned = state.meta.pinned.filter((k) => k !== key);
    }
    showToast(nextPinned ? 'file pinned ★' : 'unpinned', 'success');
    playSound('success');
    applyFilter();
    refreshPreviewPinState();
    if (infoKey === key) renderInfoModalContent();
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
    if (getCurrentPreviewKey() === key) closePreview(true);
    if (infoKey === key) closeInfoModal();
    await ghostVanishRows([key]);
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

async function moveFilesAction(keys, presetTarget = undefined) {
  if (!keys.length) return;
  const target = presetTarget !== undefined
    ? presetTarget
    : await promptMoveTarget(state.folders, state.currentFolder, keys.length);
  if (target === null) return;

  const movable = keys.filter((k) => splitKeyPath(k).folder !== target);
  if (!movable.length) {
    showToast('already in that folder', 'info');
    return;
  }

  movable.forEach((k) => setRowBusy(k, true));
  try {
    const res = await api('/move', {
      method: 'POST',
      body: JSON.stringify({ keys: movable, target_folder: target }),
    });
    movable.forEach((k) => state.selectedKeys.delete(k));
    const count = res.count || movable.length;
    showToast(`moved ${count} ${count === 1 ? 'file' : 'files'} to ${target || 'root'}`, 'success');
    playSound('success');
    await loadFiles(false);
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast(err.message, 'error');
  } finally {
    movable.forEach((k) => setRowBusy(k, false));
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
    message: 'folder contents will be moved to trash for 7 days.',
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
    await ghostVanishRows([folderPath]);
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
    await ghostVanishRows(emptyAll ? state.trash.map((t) => t.trash_key) : trashKeys);
    await loadFiles(false);
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast(err.message, 'error');
  } finally {
    trashKeys.forEach((k) => setRowBusy(k, false));
    updateBulkBar();
  }
}

function suggestFilenameForText(text) {
  const trimmed = String(text || '').trim();
  const ts = new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', '-');
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      JSON.parse(trimmed);
      return `snippet_${ts}.json`;
    } catch (_) {}
  }
  if (/^https?:\/\/\S+$/i.test(trimmed)) {
    return `link_${ts}.txt`;
  }
  return `note_${ts}.md`;
}

let noteCleanup = null;

function openNoteModal(prefill = {}) {
  const modal = $('note-modal');
  state.lastFocused = document.activeElement;
  $('note-filename').value = prefill.filename || '';
  $('note-content').value = prefill.content || '';
  $('note-encrypt').checked = isUploadEncryptEnabled();
  openAnimatedModal(modal);
  noteCleanup = trapFocus(modal);
  setTimeout(() => {
    if (prefill.content) $('note-filename').select();
    $('note-filename').focus();
  }, 60);
}

function closeNoteModal(instant = false) {
  const modal = $('note-modal');
  if (!isModalOpen(modal)) return;
  closeAnimatedModal(modal, { instant });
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
    filename = suggestFilenameForText(content);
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

function buildPublicEmbedSnippet(asset) {
  const filename = asset?.filename || '';
  const ext = getFileExtension(filename);
  const ct = String(asset?.content_type || '').toLowerCase();
  const safeAlt = filename.replace(/"/g, '&quot;');

  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif', 'heic'].includes(ext) || ct.startsWith('image/')) {
    return {
      label: 'html <img>',
      code: `<img src="${asset.direct_url}" alt="${safeAlt}" loading="lazy">`,
    };
  }
  if (['mp4', 'webm', 'mov', 'm4v', 'ogv', 'mkv'].includes(ext) || ct.startsWith('video/')) {
    return {
      label: 'html <video>',
      code: `<video src="${asset.direct_url}" controls playsinline></video>`,
    };
  }
  if (['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'opus'].includes(ext) || ct.startsWith('audio/')) {
    return {
      label: 'html <audio>',
      code: `<audio src="${asset.direct_url}" controls></audio>`,
    };
  }
  return {
    label: 'html <iframe>',
    code: `<iframe src="${asset.embed_url}" width="100%" height="600" frameborder="0" allowfullscreen></iframe>`,
  };
}

function renderPublicEmbedPanel() {
  const asset = shareKey ? getPublicAsset(shareKey) : null;
  const unpubBtn = $('public-unpublish-btn');
  $('public-unpublished-box').classList.toggle('hidden', Boolean(asset));
  $('public-published-box').classList.toggle('hidden', !asset);
  if (unpubBtn) {
    unpubBtn.disabled = false;
    unpubBtn.textContent = 'unpublish';
    if (!asset) delete unpubBtn.dataset.assetId;
  }
  if (!asset) return;

  const snippet = buildPublicEmbedSnippet(asset);
  $('public-direct-input').value = asset.direct_url || '';
  $('public-embed-label').textContent = snippet.label;
  $('public-embed-input').value = snippet.code;
  $('public-viewer-input').value = asset.embed_url || '';
  if (unpubBtn) unpubBtn.dataset.assetId = asset.id;
}

async function publishPublicAsset() {
  if (!shareKey) return;
  const btn = $('public-publish-btn');
  btn.disabled = true;
  btn.textContent = 'publishing…';
  try {
    const res = await api('/public/publish', {
      method: 'POST',
      body: JSON.stringify({ key: shareKey }),
    });
    const record = {
      id: res.id,
      key: res.key || shareKey,
      filename: res.filename || displayName(shareKey),
      content_type: res.content_type || 'application/octet-stream',
      created_at: res.created_at || Math.floor(Date.now() / 1000),
      direct_url: res.direct_url,
      embed_url: res.embed_url,
    };
    state.meta.public_assets = [
      record,
      ...(state.meta.public_assets || []).filter((a) => a.id !== record.id && a.key !== record.key),
    ];
    updateSharesBadge();
    renderPublicEmbedPanel();
    applyFilter();
    refreshPreviewPinState();
    if (infoKey === shareKey) renderInfoModalContent();
    await copyTextToClipboard(record.direct_url).catch(() => {});
    showToast('public link live & copied 🌐', 'success');
    playSound('success');
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast(err.message, 'error');
    playSound('delete');
  } finally {
    btn.disabled = false;
    btn.textContent = 'make public';
  }
}

async function unpublishPublicAsset(assetId, triggerBtn = null) {
  if (!assetId) return;
  const prevText = triggerBtn ? triggerBtn.textContent : '';
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = '…';
  }
  try {
    await api(`/public/${encodeURIComponent(assetId)}`, { method: 'DELETE' });
    state.meta.public_assets = (state.meta.public_assets || []).filter((a) => a.id !== assetId);
    updateSharesBadge();
    renderPublicEmbedPanel();
    renderActiveSharesList();
    applyFilter();
    refreshPreviewPinState();
    if (infoKey) renderInfoModalContent();
    showToast('public embed unpublished', 'success');
    playSound('delete');
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast(err.message, 'error');
  } finally {
    if (triggerBtn && document.contains(triggerBtn)) {
      triggerBtn.disabled = false;
      triggerBtn.textContent = prevText || 'unpublish';
    }
  }
}

function switchShareTab(tab) {
  const canFileTabs = Boolean(shareKey);
  const canPublic = canFileTabs && !isEncryptedKey(shareKey);
  let target = tab;
  if (target === 'new' && !canFileTabs) target = 'active';
  if (target === 'public' && !canPublic) target = canFileTabs ? 'new' : 'active';

  $('share-tab-new').classList.toggle('active', target === 'new');
  $('share-tab-public').classList.toggle('active', target === 'public');
  $('share-tab-active').classList.toggle('active', target === 'active');

  $('share-panel-new').classList.toggle('hidden', target !== 'new');
  $('share-panel-public').classList.toggle('hidden', target !== 'public');
  $('share-panel-active').classList.toggle('hidden', target !== 'active');

  if (target === 'public') renderPublicEmbedPanel();
  if (target === 'active') renderActiveSharesList();

  requestAnimationFrame(() => {
    syncSlidingIndicator($('share-modal')?.querySelector('.modal-tabs'), '.modal-tab.active');
    if (target === 'new') syncSlidingIndicator($('share-ttl-pills'), '.ttl-pill.active');
  });
}

function renderActiveSharesList() {
  const listEl = $('share-active-list');
  const shares = state.meta?.shares || [];
  const pubAssets = state.meta?.public_assets || [];
  updateSharesBadge();

  if (!shares.length && !pubAssets.length) {
    listEl.innerHTML = '<div class="empty-state" style="padding:32px 12px;"><div class="icon">🔗</div><p>no active links or embeds</p><p class="hint">create a ghost link or public embed from any file</p></div>';
    return;
  }

  let htmlOut = '';

  if (pubAssets.length) {
    htmlOut += '<div class="share-section-head">🌐 public embeds</div>';
    htmlOut += pubAssets.map((a) => {
      const snippet = buildPublicEmbedSnippet(a);
      return `
        <div class="share-active-item" data-public-id="${escapeHtml(a.id)}">
          <div class="share-active-meta">
            <div class="share-active-name" title="${escapeHtml(a.filename)}">${escapeHtml(a.filename)}</div>
            <div class="share-active-sub">permanent · ${escapeHtml(relativeTime(a.created_at))}</div>
          </div>
          <div class="share-active-btns">
            <button type="button" class="btn-ghost bulk-btn pub-item-copy cursor-magnetic" data-copy="${escapeHtml(a.direct_url)}" data-label="direct url copied">url</button>
            <button type="button" class="btn-ghost bulk-btn pub-item-copy cursor-magnetic" data-copy="${escapeHtml(snippet.code)}" data-label="embed code copied">embed</button>
            <button type="button" class="btn-danger bulk-btn pub-item-revoke cursor-magnetic" data-id="${escapeHtml(a.id)}">unpublish</button>
          </div>
        </div>`;
    }).join('');
  }

  if (shares.length) {
    htmlOut += '<div class="share-section-head">👻 ghost links</div>';
    const nowSec = Math.floor(Date.now() / 1000);
    htmlOut += shares.map((s) => {
      const remSec = Math.max(0, s.expires_at - nowSec);
      const remLabel = remSec >= 86400
        ? `${Math.ceil(remSec / 86400)}d left`
        : remSec >= 3600
          ? `${Math.ceil(remSec / 3600)}h left`
          : `${Math.max(1, Math.ceil(remSec / 60))}m left`;
      const flags = [
        remLabel,
        s.burn_after_read ? '🔥 burn' : `${s.downloads || 0} dl`,
        s.has_password ? '🔑 pw' : '',
      ].filter(Boolean).join(' · ');

      return `
        <div class="share-active-item" data-share-id="${escapeHtml(s.id)}">
          <div class="share-active-meta">
            <div class="share-active-name" title="${escapeHtml(s.filename)}">${escapeHtml(s.filename)}</div>
            <div class="share-active-sub">${escapeHtml(flags)}</div>
          </div>
          <div class="share-active-btns">
            <button type="button" class="btn-ghost bulk-btn share-item-copy cursor-magnetic" data-url="${escapeHtml(s.url)}">copy</button>
            <button type="button" class="btn-danger bulk-btn share-item-revoke cursor-magnetic" data-id="${escapeHtml(s.id)}">revoke</button>
          </div>
        </div>`;
    }).join('');
  }

  listEl.innerHTML = htmlOut;

  listEl.querySelectorAll('.pub-item-copy').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await copyTextToClipboard(btn.dataset.copy || '').catch(() => {});
      showToast(btn.dataset.label || 'copied', 'success');
      playSound('pop');
    });
  });

  listEl.querySelectorAll('.pub-item-revoke').forEach((btn) => {
    btn.addEventListener('click', () => {
      unpublishPublicAsset(btn.dataset.id, btn);
    });
  });

  listEl.querySelectorAll('.share-item-copy').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await copyTextToClipboard(btn.dataset.url || '').catch(() => {});
      showToast('link copied', 'success');
      playSound('pop');
    });
  });

  listEl.querySelectorAll('.share-item-revoke').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.id;
      if (!id) return;
      btn.disabled = true;
      btn.textContent = '…';
      try {
        await api(`/share/${encodeURIComponent(id)}`, { method: 'DELETE' });
        state.meta.shares = state.meta.shares.filter((s) => s.id !== id);
        renderActiveSharesList();
        showToast('ghost link revoked', 'success');
        playSound('delete');
      } catch (err) {
        if (err.message !== 'Unauthorized') showToast(err.message, 'error');
        btn.disabled = false;
        btn.textContent = 'revoke';
      }
    });
  });
}

function openShareModal(key = null, defaultTab = 'new') {
  shareKey = key;
  shareTtl = 3600;
  const modal = $('share-modal');
  const canPublic = Boolean(key) && !isEncryptedKey(key);
  state.lastFocused = document.activeElement;
  $('share-tab-new').classList.toggle('hidden', !key);
  $('share-tab-public').classList.toggle('hidden', !canPublic);
  $('share-filename').textContent = key ? displayName(key) : '';
  $('public-filename').textContent = key ? displayName(key) : '';
  $('share-burn-toggle').checked = false;
  $('share-password-input').value = '';
  $('share-result-wrap').classList.add('hidden');
  $('share-url-input').value = '';
  $('share-expiry-note').textContent = 'clean revocable link — hides storage bucket URL';
  $('share-ttl-pills').querySelectorAll('.ttl-pill').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.ttl) === shareTtl);
  });

  updateSharesBadge();
  const initialTab = key ? defaultTab : 'active';
  openAnimatedModal(modal);
  switchShareTab(initialTab);
  shareCleanup = trapFocus(modal);
  setTimeout(() => {
    if (initialTab === 'new' && key) $('share-generate-btn').focus();
    else if (initialTab === 'public' && canPublic) {
      const focusEl = getPublicAsset(key) ? $('public-copy-direct') : $('public-publish-btn');
      focusEl.focus();
    } else $('share-close-active').focus();
  }, 60);
}

function closeShareModal(instant = false) {
  const modal = $('share-modal');
  if (!isModalOpen(modal)) return;
  closeAnimatedModal(modal, { instant });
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
  const burn = Boolean($('share-burn-toggle').checked);
  const password = $('share-password-input').value.trim();
  btn.disabled = true;
  btn.textContent = 'generating…';
  try {
    const res = await api('/share', {
      method: 'POST',
      body: JSON.stringify({
        key: shareKey,
        expires_in: shareTtl,
        burn_after_read: burn,
        password,
      }),
    });
    $('share-url-input').value = res.url;
    $('share-result-wrap').classList.remove('hidden');
    const mins = Math.round(shareTtl / 60);
    const label = mins >= 1440 ? `${Math.round(mins / 1440)}d` : mins >= 60 ? `${Math.round(mins / 60)}h` : `${mins}m`;
    const extras = [burn ? 'burns after 1 download' : '', password ? 'password locked' : ''].filter(Boolean).join(' · ');
    $('share-expiry-note').textContent = `active for ${label}${extras ? ` · ${extras}` : ''}`;

    state.meta.shares.unshift({
      id: res.id,
      url: res.url,
      key: shareKey,
      filename: res.filename,
      created_at: Math.floor(Date.now() / 1000),
      expires_at: res.expires_at,
      burn_after_read: res.burn_after_read,
      has_password: res.has_password,
      downloads: 0,
    });
    updateSharesBadge();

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

let storageCleanup = null;

function switchStorageTab(tab) {
  const isOverview = tab === 'overview';
  $('storage-tab-overview').classList.toggle('active', isOverview);
  $('storage-tab-activity').classList.toggle('active', !isOverview);
  $('storage-panel-overview').classList.toggle('hidden', !isOverview);
  $('storage-panel-activity').classList.toggle('hidden', isOverview);
  requestAnimationFrame(() => {
    syncSlidingIndicator($('storage-modal')?.querySelector('.modal-tabs'), '.modal-tab.active');
  });
}

function renderStorageModalContent() {
  const activeBytes = state.files.reduce((acc, f) => acc + (Number(f.size) || 0), 0);
  const trashBytes = state.trashSize || 0;
  const verBytes = state.versionsSize || 0;
  const totalBytes = activeBytes + trashBytes + verBytes;
  const pct = Math.min(100, (totalBytes / STORAGE_QUOTA_BYTES) * 100);
  const activePct = Math.min(100, (activeBytes / STORAGE_QUOTA_BYTES) * 100);
  const trashPct = Math.min(100 - activePct, (trashBytes / STORAGE_QUOTA_BYTES) * 100);
  const verPct = Math.min(100 - activePct - trashPct, (verBytes / STORAGE_QUOTA_BYTES) * 100);

  $('storage-summary-text').textContent = `${formatSize(totalBytes)} / 10 GB`;
  $('storage-summary-pct').textContent = pct > 0 && pct < 0.1 ? '<0.1%' : `${pct.toFixed(1)}%`;
  $('storage-modal-bar-active').style.width = `${activePct}%`;
  $('storage-modal-bar-trash').style.width = `${trashPct}%`;
  $('storage-modal-bar-versions').style.width = `${verPct}%`;

  $('storage-legend').innerHTML = `
    <span><span class="legend-dot" style="background:var(--violet)"></span>active: ${formatSize(activeBytes)}</span>
    <span><span class="legend-dot" style="background:var(--danger)"></span>trash: ${formatSize(trashBytes)}</span>
    <span><span class="legend-dot" style="background:var(--warning)"></span>snapshots: ${formatSize(verBytes)}</span>
  `;

  const catTotals = { image: 0, code: 0, doc: 0, media: 0, encrypted: 0, other: 0 };
  for (const f of state.files) {
    const cat = getFileCategory(f.key);
    catTotals[cat] = (catTotals[cat] || 0) + (Number(f.size) || 0);
  }
  const catLabels = {
    image: '🖼️ images',
    code: '💻 code',
    doc: '📝 docs',
    media: '🎬 media',
    encrypted: '🔒 encrypted',
    other: '📄 other',
  };
  const catRows = Object.entries(catTotals)
    .filter(([, bytes]) => bytes > 0)
    .sort((a, b) => b[1] - a[1]);

  $('storage-categories').innerHTML = catRows.length
    ? catRows.map(([cat, bytes], idx) => {
      const share = activeBytes > 0 ? Math.max(2, Math.round((bytes / activeBytes) * 100)) : 0;
      return `
        <div class="storage-cat-row">
          <div class="storage-cat-head">
            <span>${catLabels[cat] || cat}</span>
            <span>${formatSize(bytes)}</span>
          </div>
          <div class="storage-cat-bar"><div class="storage-cat-fill" style="width:${share}%;--bar-delay:${idx * 55}ms"></div></div>
        </div>`;
    }).join('')
    : '<p class="choice-filtered" style="margin:0;">no active files yet</p>';

  const largest = state.files.slice().sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0)).slice(0, 10);
  const largestEl = $('storage-largest-list');
  largestEl.innerHTML = largest.length
    ? largest.map((f) => `
      <div class="storage-file-row">
        <span class="storage-file-name" title="${escapeHtml(displayName(f.key))}">${escapeHtml(displayName(f.key))}</span>
        <span class="storage-file-size">${formatSize(Number(f.size) || 0)}</span>
        <button type="button" class="preview-pill-btn storage-open-btn cursor-magnetic" data-key="${escapeHtml(f.key)}">open</button>
      </div>
    `).join('')
    : '<p class="choice-filtered" style="margin:0;">no files in vault</p>';

  largestEl.querySelectorAll('.storage-open-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const k = btn.dataset.key;
      closeStorageModal();
      if (k) previewFile(k);
    });
  });

  const activity = state.meta?.activity || [];
  $('storage-activity-list').innerHTML = activity.length
    ? activity.map((a) => `
      <div class="activity-row">
        <span class="activity-badge">${escapeHtml(a.action || 'event')}</span>
        <span class="activity-target" title="${escapeHtml(a.target || '')}">${escapeHtml(a.target || '')}${a.detail ? ` (${escapeHtml(a.detail)})` : ''}</span>
        <span class="activity-time">${escapeHtml(relativeTime(a.ts))}</span>
      </div>
    `).join('')
    : '<div class="empty-state" style="padding:36px 12px;"><div class="icon">📜</div><p>no recent activity yet</p></div>';
}

function openStorageModal(tab = 'overview') {
  const modal = $('storage-modal');
  state.lastFocused = document.activeElement;
  renderStorageModalContent();
  openAnimatedModal(modal);
  switchStorageTab(tab);
  storageCleanup = trapFocus(modal);
  setTimeout(() => $('storage-close').focus(), 60);
}

function closeStorageModal(instant = false) {
  const modal = $('storage-modal');
  if (!isModalOpen(modal)) return;
  closeAnimatedModal(modal, { instant });
  if (storageCleanup) storageCleanup();
  storageCleanup = null;
  if (state.lastFocused && document.contains(state.lastFocused)) {
    try { state.lastFocused.focus(); } catch (_) {}
  }
}

let infoKey = null;
let infoCleanup = null;

function renderInfoTags() {
  const chipsEl = $('info-tags-chips');
  if (!chipsEl || !infoKey) return;
  const tags = getFileTags(infoKey);
  chipsEl.innerHTML = tags.length
    ? tags.map((t) => `<span class="info-tag-chip">#${escapeHtml(t)}<button type="button" data-remove-tag="${escapeHtml(t)}" aria-label="Remove tag ${escapeHtml(t)}">×</button></span>`).join('')
    : '<span class="choice-filtered" style="margin:0;">no tags yet</span>';

  chipsEl.querySelectorAll('[data-remove-tag]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetTag = btn.dataset.removeTag;
      const next = getFileTags(infoKey).filter((t) => t !== targetTag);
      saveInfoTags(next);
    });
  });
}

async function saveInfoTags(tags) {
  if (!infoKey) return;
  try {
    const res = await api('/meta/tags', {
      method: 'POST',
      body: JSON.stringify({ key: infoKey, tags }),
    });
    const clean = Array.isArray(res.tags) ? res.tags : [];
    if (clean.length) state.meta.tags[infoKey] = clean;
    else delete state.meta.tags[infoKey];
    renderInfoTags();
    renderTagFilterRow();
    applyFilter();
    playSound('pop');
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast(err.message, 'error');
  }
}

async function loadInfoVersions(key) {
  const listEl = $('info-versions-list');
  if (!listEl) return;
  listEl.innerHTML = '<span class="choice-filtered" style="margin:0;">checking snapshots…</span>';
  try {
    const res = await api(`/file/versions?key=${encodeURIComponent(key)}`);
    if (infoKey !== key) return;
    const versions = Array.isArray(res.versions) ? res.versions : [];
    if (!versions.length) {
      listEl.innerHTML = '<span class="choice-filtered" style="margin:0;">no previous snapshots yet</span>';
      return;
    }
    listEl.innerHTML = versions.map((v) => `
      <div class="version-row">
        <span>${escapeHtml(formatFullDate(v.ts))} · ${formatSize(v.size)}</span>
        <button type="button" class="preview-pill-btn version-restore-btn cursor-magnetic" data-vkey="${escapeHtml(v.version_key)}">restore</button>
      </div>
    `).join('');

    listEl.querySelectorAll('.version-restore-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const vkey = btn.dataset.vkey;
        if (!vkey || !infoKey) return;
        const ok = await showConfirm({
          title: 'restore this snapshot?',
          message: 'current file content will be replaced with the selected version.',
          okText: 'restore',
          icon: '⏪',
          danger: false,
        });
        if (!ok) return;
        btn.disabled = true;
        btn.textContent = '…';
        try {
          await api('/file/restore-version', {
            method: 'POST',
            body: JSON.stringify({ key: infoKey, version_key: vkey }),
          });
          state.thumbCache.delete(infoKey);
          showToast('snapshot restored', 'success');
          playSound('success');
          await loadFiles(false);
          if (getCurrentPreviewKey() === infoKey) previewFile(infoKey);
        } catch (err) {
          if (err.message !== 'Unauthorized') showToast(err.message, 'error');
        } finally {
          btn.disabled = false;
          btn.textContent = 'restore';
        }
      });
    });
  } catch (_) {
    if (infoKey === key) {
      listEl.innerHTML = '<span class="choice-filtered" style="margin:0;">snapshots unavailable</span>';
    }
  }
}

function renderInfoModalContent() {
  if (!infoKey) return;
  const file = state.files.find((f) => f.key === infoKey);
  if (!file) return;
  const name = displayName(infoKey);
  const { folder } = splitKeyPath(infoKey);
  const encrypted = isEncryptedKey(infoKey);
  const pinned = isPinned(infoKey);

  $('info-title').textContent = name;
  $('info-meta-grid').innerHTML = `
    <div class="info-kv"><span class="info-kv-label">folder</span><span class="info-kv-val" title="${escapeHtml(folder || 'root')}">${escapeHtml(folder || 'stash / (root)')}</span></div>
    <div class="info-kv"><span class="info-kv-label">size</span><span class="info-kv-val">${formatSize(Number(file.size) || 0)}</span></div>
    <div class="info-kv"><span class="info-kv-label">modified</span><span class="info-kv-val">${escapeHtml(formatFullDate(file.last_modified))}</span></div>
    <div class="info-kv"><span class="info-kv-label">visibility</span><span class="info-kv-val">${encrypted ? '🔒 AES-256 encrypted' : (isPublicAsset(infoKey) ? '🌐 public embed active' : 'private storage')}</span></div>
  `;

  $('info-pin-btn').textContent = pinned ? '★ unpin' : '☆ pin file';
  $('info-crypto-btn').textContent = encrypted ? '🔓 decrypt in-place' : '🔒 encrypt in-place';
  $('info-raw-dl-btn').classList.toggle('hidden', !encrypted);
  $('info-note-input').value = state.meta?.notes?.[infoKey] || '';
  renderInfoTags();
}

function openInfoModal(key) {
  const file = state.files.find((f) => f.key === key);
  if (!file) return;
  infoKey = key;
  const modal = $('info-modal');
  state.lastFocused = document.activeElement;
  $('info-hash-value').textContent = 'not computed';
  $('info-hash-btn').disabled = false;
  $('info-hash-btn').textContent = 'compute';
  delete $('info-hash-btn').dataset.hash;
  $('info-tag-input').value = '';
  renderInfoModalContent();
  loadInfoVersions(key);
  openAnimatedModal(modal);
  infoCleanup = trapFocus(modal);
  setTimeout(() => $('info-close').focus(), 60);
}

function closeInfoModal(instant = false) {
  const modal = $('info-modal');
  if (!isModalOpen(modal)) return;
  closeAnimatedModal(modal, { instant });
  infoKey = null;
  if (infoCleanup) infoCleanup();
  infoCleanup = null;
  if (state.lastFocused && document.contains(state.lastFocused)) {
    try { state.lastFocused.focus(); } catch (_) {}
  }
}

let sheetCleanup = null;

function closeFileSheet(instant = false) {
  const modal = $('file-sheet-modal');
  if (!isModalOpen(modal)) return;
  closeAnimatedModal(modal, {
    instant,
    onClosed: () => {
      if (!isModalOpen(modal)) $('file-sheet-actions').innerHTML = '';
    },
  });
  if (sheetCleanup) sheetCleanup();
  sheetCleanup = null;
  if (state.lastFocused && document.contains(state.lastFocused)) {
    try { state.lastFocused.focus(); } catch (_) {}
  }
}

function renderActionSheet({ icon, iconCls, title, subtitle, actions }) {
  const modal = $('file-sheet-modal');
  const iconEl = $('file-sheet-icon');
  const actionsEl = $('file-sheet-actions');
  state.lastFocused = document.activeElement;
  iconEl.className = `file-icon-wrap ${iconCls || ''}`.trim();
  iconEl.textContent = icon;
  $('file-sheet-title').textContent = title;
  $('file-sheet-sub').textContent = subtitle;
  actionsEl.innerHTML = actions.map((a, idx) => `
    <button type="button" class="sheet-action-btn${a.danger ? ' sheet-action-danger' : ''}" data-sheet-idx="${idx}">
      ${a.svg}
      <span>${escapeHtml(a.label)}</span>
    </button>
  `).join('');

  actionsEl.querySelectorAll('[data-sheet-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = actions[Number(btn.dataset.sheetIdx)];
      closeFileSheet();
      if (act && typeof act.run === 'function') {
        playSound('pop');
        act.run();
      }
    });
  });

  openAnimatedModal(modal);
  if (sheetCleanup) sheetCleanup();
  sheetCleanup = trapFocus(modal);
  setTimeout(() => $('file-sheet-close').focus(), 40);
}

function openFileSheet(key) {
  const file = state.files.find((f) => f.key === key);
  if (!file) return;
  const name = displayName(key);
  const { folder } = splitKeyPath(key);
  const meta = getFileMeta(name);
  const encrypted = isEncryptedKey(key);
  const pinned = isPinned(key);
  const subParts = [formatSize(Number(file.size) || 0), relativeTime(file.last_modified)];
  if (folder) subParts.push(folder);

  const actions = [
    {
      label: 'preview',
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
      run: () => previewFile(key),
    },
    {
      label: encrypted ? 'decrypt & download' : 'download',
      svg: ICON_DL,
      run: () => downloadFile(key),
    },
    {
      label: pinned ? 'unpin file' : 'pin file',
      svg: `<svg viewBox="0 0 24 24" fill="${pinned ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`,
      run: () => togglePinAction(key),
    },
  ];

  if (!encrypted) {
    actions.push(
      {
        label: 'create ghost link',
        svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>',
        run: () => openShareModal(key, 'new'),
      },
      {
        label: isPublicAsset(key) ? 'manage public embed' : 'public embed / direct url',
        svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>',
        run: () => openShareModal(key, 'public'),
      },
    );
  }

  actions.push(
    {
      label: 'details, tags & snapshots',
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
      run: () => openInfoModal(key),
    },
    {
      label: 'move to folder',
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/><path d="M12 10v6"/><path d="m15 13-3-3-3 3"/></svg>',
      run: () => moveFilesAction([key]),
    },
    {
      label: 'rename',
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><path d="M17 3a2.83 2.83 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',
      run: () => renameFile(key),
    },
    {
      label: 'move to trash',
      danger: true,
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
      run: () => deleteFile(key),
    },
  );

  renderActionSheet({
    icon: meta.icon,
    iconCls: meta.cls,
    title: name,
    subtitle: subParts.join(' · '),
    actions,
  });
}

function openFolderSheet(folderPath) {
  const dir = state.visibleFolders.find((d) => d.path === folderPath);
  const name = dir ? dir.name : folderPath.split('/').pop();
  const count = dir ? dir.fileCount : 0;
  const totalSize = dir ? dir.totalSize : 0;

  renderActionSheet({
    icon: '📁',
    iconCls: 'file-icon-folder',
    title: name,
    subtitle: `${count} ${count === 1 ? 'file' : 'files'} · ${formatSize(totalSize)}`,
    actions: [
      {
        label: 'open folder',
        svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/></svg>',
        run: () => {
          state.currentFolder = folderPath;
          state.selectedKeys.clear();
          applyFilter();
        },
      },
      {
        label: 'download as zip',
        svg: ICON_DL,
        run: () => downloadFolderAction(folderPath),
      },
      {
        label: 'rename folder',
        svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><path d="M17 3a2.83 2.83 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',
        run: () => renameFolderAction(folderPath),
      },
      {
        label: 'move folder to trash',
        danger: true,
        svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
        run: () => deleteFolderAction(folderPath),
      },
    ],
  });
}

async function handleFolderEntries(entries, targetFolder = state.currentFolder) {
  if (!entries.length) return;
  const choice = await promptFolderChoice(entries);
  if (!choice || !choice.entries.length) return;
  await enqueueUploadEntries(choice.entries, {
    targetFolder,
    mode: choice.mode,
    encrypt: isUploadEncryptEnabled(),
  });
}

function focusStashSearch() {
  const y = stashSearchWrap.getBoundingClientRect().top + window.scrollY - 114;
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
  { id: 'encrypt-toggle', icon: '🔒', label: 'Toggle Stealth Encryption', hint: 'AES-256', run: () => { setUploadEncrypt(!isUploadEncryptEnabled(), true); showToast(isUploadEncryptEnabled() ? 'stealth mode ON 🔒' : 'stealth mode OFF', 'info'); toggleCommandPalette(); } },
  { id: 'storage', icon: '📊', label: 'Storage & Activity', hint: '10 GB quota', run: () => { toggleCommandPalette(); openStorageModal('overview'); } },
  { id: 'shares', icon: '🔗', label: 'Active Links & Embeds', hint: 'ghost links / public', run: () => { toggleCommandPalette(); openShareModal(null, 'active'); } },
  { id: 'grid', icon: '🔲', label: 'Toggle Grid / List View', hint: 'layout', run: () => { toggleCommandPalette(); toggleViewMode(); } },
  { id: 'trash', icon: '🗑️', label: 'Toggle Trash Bin', hint: '7-day retention', run: () => { toggleCommandPalette(); toggleTrashMode(); } },
  { id: 'search', icon: '🔎', label: 'Search Files', hint: 'jump to search', run: () => { toggleCommandPalette(); focusStashSearch(); } },
  { id: 'theme', icon: '🎨', label: 'Toggle Theme', hint: 'matcha / violet', run: () => { toggleTheme(); toggleCommandPalette(); } },
  { id: 'sound', icon: '🔊', label: 'Toggle Sound', hint: 'mute / unmute', run: () => { toggleSound(); toggleCommandPalette(); } },
  { id: 'refresh', icon: '🔄', label: 'Refresh Vault', hint: 'reload', run: () => { toggleCommandPalette(); loadFiles(false); showToast('refreshed', 'info'); } },
  { id: 'lock', icon: '⚡', label: 'Instant Panic Lock', hint: 'Ctrl+Shift+L', run: () => { toggleCommandPalette(); panicLock(); } },
  { id: 'logout', icon: '🚪', label: 'Logout', hint: 'end session', run: () => { toggleCommandPalette(); doLogout(); } },
];

function toggleCommandPalette() {
  if (!isModalOpen(cpModal)) {
    openAnimatedModal(cpModal);
    state.cpActiveIndex = 0;
    setTimeout(() => cpInput.focus(), 50);
    renderCpResults('');
    playSound('pop');
  } else {
    closeAnimatedModal(cpModal);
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

function fuzzyScore(text, query) {
  const t = text.toLowerCase();
  const q = query.toLowerCase();
  if (t === q) return 100;
  if (t.startsWith(q)) return 80;
  const idx = t.indexOf(q);
  if (idx !== -1) return 60 - Math.min(idx, 30);
  let qi = 0;
  for (let i = 0; i < t.length && qi < q.length; i++) {
    if (t[i] === q[qi]) qi++;
  }
  return qi === q.length ? 20 : 0;
}

function renderCpResults(query) {
  const q = (query || '').trim();
  const sections = [];
  const flatItems = [];

  if (!q) {
    const pinnedFiles = state.files.filter((f) => isPinned(f.key)).slice(0, 4);
    if (pinnedFiles.length) {
      sections.push({
        title: 'Pinned Files',
        items: pinnedFiles.map((f) => {
          const name = displayName(f.key);
          const { folder } = splitKeyPath(f.key);
          return {
            icon: '★',
            label: name,
            hint: folder ? `${folder}/` : formatSize(Number(f.size) || 0),
            run: (shift) => {
              toggleCommandPalette();
              if (shift) downloadFile(f.key);
              else previewFile(f.key);
            },
          };
        }),
      });
    }
    sections.push({ title: 'Commands', items: CP_COMMANDS });
  } else {
    const fileMatches = state.files
      .map((f) => {
        const name = displayName(f.key);
        const { folder } = splitKeyPath(f.key);
        const tags = getFileTags(f.key).join(' ');
        const score = Math.max(fuzzyScore(name, q), fuzzyScore(`${folder} ${tags}`, q) - 10);
        return { f, name, folder, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map(({ f, name, folder }) => ({
        icon: getFileMeta(name).icon,
        label: name,
        hint: folder ? `${folder}/ · ⏎ view` : `${formatSize(Number(f.size) || 0)} · ⏎ view`,
        run: (shift) => {
          toggleCommandPalette();
          if (state.trashMode) toggleTrashMode(false);
          if (shift) downloadFile(f.key);
          else previewFile(f.key);
        },
      }));

    if (fileMatches.length) sections.push({ title: 'Files (Shift+Enter to download)', items: fileMatches });

    const folderMatches = state.folders
      .map((path) => ({ path, score: fuzzyScore(path, q) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map(({ path }) => ({
        icon: '📁',
        label: path,
        hint: 'open folder',
        run: () => {
          toggleCommandPalette();
          if (state.trashMode) toggleTrashMode(false);
          state.currentFolder = path;
          state.filterType = 'all';
          state.activeTag = null;
          updateFilterPillUI();
          renderTagFilterRow();
          applyFilter();
        },
      }));

    if (folderMatches.length) sections.push({ title: 'Folders', items: folderMatches });

    const cmdMatches = CP_COMMANDS.filter((c) => fuzzyScore(c.label, q) > 0 || fuzzyScore(c.id, q) > 0);
    if (cmdMatches.length) sections.push({ title: 'Commands', items: cmdMatches });
  }

  let htmlOut = '';
  for (const sec of sections) {
    htmlOut += `<div class="cp-section">${escapeHtml(sec.title)}</div>`;
    for (const item of sec.items) {
      const idx = flatItems.length;
      flatItems.push(item);
      htmlOut += `<div class="${idx === state.cpActiveIndex ? 'cp-item active' : 'cp-item'}" data-idx="${idx}">${item.icon} ${escapeHtml(item.label)}<span class="cp-hint">${escapeHtml(item.hint)}</span></div>`;
    }
  }

  state.cpMatches = flatItems;

  if (flatItems.length) {
    cpResults.innerHTML = htmlOut;
    cpResults.querySelectorAll('.cp-item').forEach((el) => {
      el.addEventListener('mouseenter', () => {
        state.cpActiveIndex = Number(el.dataset.idx);
        updateCpHighlight();
      });
      el.addEventListener('click', (e) => {
        const cmd = state.cpMatches[Number(el.dataset.idx)];
        if (cmd) cmd.run(e.shiftKey);
      });
    });
  } else {
    cpResults.innerHTML = '<div class="cp-empty">no matching files, folders, or commands</div>';
  }
}

function toggleTrashMode(forceValue = null) {
  state.trashMode = forceValue !== null ? Boolean(forceValue) : !state.trashMode;
  state.selectedKeys.clear();
  listRenderReason = state.trashMode ? 'nav-in' : 'nav-out';
  updateTrashUI();
  applyFilter();
  playSound('pop');
}

function hasOsFiles(e) {
  const types = Array.from(e.dataTransfer?.types || []);
  return types.includes('Files');
}

function isAnyModalOpen() {
  return isModalOpen(cpModal)
    || isPreviewOpen()
    || isModalOpen($('confirm-modal'))
    || isModalOpen($('rename-modal'))
    || isModalOpen($('folder-choice-modal'))
    || isModalOpen($('new-folder-modal'))
    || isModalOpen($('note-modal'))
    || isModalOpen($('share-modal'))
    || isModalOpen($('move-modal'))
    || isModalOpen($('crypto-modal'))
    || isModalOpen($('storage-modal'))
    || isModalOpen($('info-modal'))
    || isModalOpen($('file-sheet-modal'))
    || isModalOpen($('conflict-modal'));
}

registerLogoutHandler((msg) => doLogout(msg));
registerActiveTransferCheck(hasActiveTransfers);
registerSessionKeyListener((active) => {
  $('session-key-pill')?.classList.toggle('hidden', !active);
});

initUploads({
  onFilesChanged: () => loadFiles(false),
});

initPreview({
  getNavigableKeys: () => (state.trashMode ? [] : state.filteredFiles.map((f) => f.key)),
  onDownload: (key) => downloadFile(key),
  onShare: (key) => openShareModal(key, 'new'),
  onSaved: () => loadFiles(false),
  onTogglePin: (key) => togglePinAction(key),
  onOpenInfo: (key) => openInfoModal(key),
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
  syncLoginGhostState();
  playSound('pop');
});

$('session-key-pill').addEventListener('click', () => {
  clearCachedPassphrase();
  showToast('session passphrase cleared from RAM 🔒', 'info');
  playSound('delete');
});

$('shares-btn').addEventListener('click', () => {
  playSound('pop');
  openShareModal(null, 'active');
});

$('sound-btn').addEventListener('click', toggleSound);
$('theme-btn').addEventListener('click', toggleTheme);
$('panic-lock-btn').addEventListener('click', panicLock);
$('logout-btn').addEventListener('click', () => { playSound('delete'); doLogout(); });
$('search-trigger').addEventListener('click', toggleCommandPalette);
$('cp-backdrop').addEventListener('click', toggleCommandPalette);

$('stat-storage-card').addEventListener('click', () => {
  playSound('pop');
  openStorageModal('overview');
});
$('stat-storage-card').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    playSound('pop');
    openStorageModal('overview');
  }
});

$('storage-close').addEventListener('click', closeStorageModal);
$('storage-modal').querySelector('[data-close-storage]').addEventListener('click', closeStorageModal);
$('storage-tab-overview').addEventListener('click', () => { playSound('pop'); switchStorageTab('overview'); });
$('storage-tab-activity').addEventListener('click', () => { playSound('pop'); switchStorageTab('activity'); });

$('info-close').addEventListener('click', closeInfoModal);
$('info-modal').querySelector('[data-close-info]').addEventListener('click', closeInfoModal);

$('file-sheet-close').addEventListener('click', closeFileSheet);
$('file-sheet-modal').querySelector('[data-close-sheet]').addEventListener('click', closeFileSheet);

$('info-pin-btn').addEventListener('click', () => {
  if (infoKey) togglePinAction(infoKey);
});

$('info-crypto-btn').addEventListener('click', async () => {
  if (!infoKey) return;
  const targetKey = infoKey;
  closeInfoModal();
  if (getCurrentPreviewKey() === targetKey) closePreview(true);
  await toggleFileEncryption(targetKey);
});

$('info-raw-dl-btn').addEventListener('click', () => {
  if (infoKey) downloadFile(infoKey, true);
});

$('info-hash-btn').addEventListener('click', async () => {
  if (!infoKey) return;
  const btn = $('info-hash-btn');
  if (btn.dataset.hash) {
    await copyTextToClipboard(btn.dataset.hash).catch(() => {});
    showToast('SHA-256 copied', 'success');
    playSound('pop');
    return;
  }
  const file = state.files.find((f) => f.key === infoKey);
  if (file && Number(file.size) > 150 * 1024 * 1024) {
    showToast('file too large for in-browser SHA-256 (>150 MB)', 'warning');
    return;
  }
  const valEl = $('info-hash-value');
  btn.disabled = true;
  btn.textContent = '…';
  valEl.textContent = 'computing…';
  const reqKey = infoKey;
  try {
    const dl = await api(`/download/${encodeKeyPath(reqKey)}`);
    const resp = await fetch(dl.url);
    if (!resp.ok) throw new Error('Fetch failed');
    const buf = await resp.arrayBuffer();
    const hex = await computeSha256Hex(buf);
    if (infoKey !== reqKey) return;
    valEl.textContent = hex;
    btn.dataset.hash = hex;
    btn.textContent = 'copy';
    btn.disabled = false;
  } catch (err) {
    if (infoKey === reqKey) {
      delete btn.dataset.hash;
      valEl.textContent = err.message || 'failed';
      btn.textContent = 'retry';
      btn.disabled = false;
    }
  }
});

const addTagFromInput = () => {
  if (!infoKey) return;
  const raw = $('info-tag-input').value.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (!raw) return;
  const current = getFileTags(infoKey);
  if (current.includes(raw)) {
    $('info-tag-input').value = '';
    return;
  }
  $('info-tag-input').value = '';
  saveInfoTags([...current, raw]);
};

$('info-tag-add-btn').addEventListener('click', addTagFromInput);
$('info-tag-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    addTagFromInput();
  }
});

$('info-note-save-btn').addEventListener('click', async () => {
  if (!infoKey) return;
  const note = $('info-note-input').value.trim();
  try {
    const res = await api('/meta/note', {
      method: 'POST',
      body: JSON.stringify({ key: infoKey, note }),
    });
    if (res.note) state.meta.notes[infoKey] = res.note;
    else delete state.meta.notes[infoKey];
    showToast('note saved', 'success');
    playSound('success');
  } catch (err) {
    if (err.message !== 'Unauthorized') showToast(err.message, 'error');
  }
});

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
    state.cpMatches[state.cpActiveIndex]?.run(e.shiftKey);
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
    triggerLoginGhostSpook();
    playSound('delete');
    return;
  }
  if (!navigator.onLine) {
    loginError.textContent = "you're offline — try again when connected";
    triggerLoginGhostSpook();
    return;
  }

  setButtonLoading(loginBtn, true, 'slip inside', 'slipping in…');
  playSound('click');

  try {
    const res = await fetch(`${API}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    if (res.status === 423) {
      enterLockMode('');
      triggerLoginGhostSpook();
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
    resetLoginGhost();
    $('login-ghost')?.classList.add('ghost-happy');
    loginView.querySelector('.login-card')?.classList.add('vault-unlocking');
    playSound('success');
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      await new Promise((r) => setTimeout(r, 310));
    }
    showApp();
  } catch (err) {
    loginError.textContent = err.message || 'Login failed';
    triggerLoginGhostSpook();
    playSound('delete');
  } finally {
    setButtonLoading(loginBtn, false, 'slip inside', 'slipping in…');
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

$('upload-encrypt-toggle').addEventListener('change', () => {
  setUploadEncrypt(isUploadEncryptEnabled(), true);
  playSound('pop');
});

$('btn-encrypt-toolbar')?.addEventListener('click', () => {
  setUploadEncrypt(!isUploadEncryptEnabled(), true);
  playSound('pop');
  showToast(isUploadEncryptEnabled() ? 'stealth mode ON 🔒' : 'stealth mode OFF', 'info');
});

$('note-close').addEventListener('click', closeNoteModal);
$('note-cancel').addEventListener('click', closeNoteModal);
$('note-modal').querySelector('[data-close-note]').addEventListener('click', closeNoteModal);
$('note-save').addEventListener('click', saveNoteModal);

$('share-close').addEventListener('click', closeShareModal);
$('share-close-active').addEventListener('click', closeShareModal);
$('public-close-btn').addEventListener('click', closeShareModal);
$('public-close-unpub').addEventListener('click', closeShareModal);
$('share-tab-new').addEventListener('click', () => switchShareTab('new'));
$('share-tab-public').addEventListener('click', () => switchShareTab('public'));
$('share-tab-active').addEventListener('click', () => switchShareTab('active'));
$('share-modal').querySelector('[data-close-share]').addEventListener('click', closeShareModal);
$('share-generate-btn').addEventListener('click', generateShareLink);
$('public-publish-btn').addEventListener('click', publishPublicAsset);
$('public-unpublish-btn').addEventListener('click', () => {
  const id = $('public-unpublish-btn').dataset.assetId;
  if (id) unpublishPublicAsset(id, $('public-unpublish-btn'));
});
$('public-copy-direct').addEventListener('click', async () => {
  const val = $('public-direct-input').value;
  if (!val) return;
  await copyTextToClipboard(val).catch(() => {});
  showToast('direct url copied', 'success');
  playSound('pop');
});
$('public-copy-embed').addEventListener('click', async () => {
  const val = $('public-embed-input').value;
  if (!val) return;
  await copyTextToClipboard(val).catch(() => {});
  showToast('embed code copied', 'success');
  playSound('pop');
});
$('public-copy-viewer').addEventListener('click', async () => {
  const val = $('public-viewer-input').value;
  if (!val) return;
  await copyTextToClipboard(val).catch(() => {});
  showToast('viewer url copied', 'success');
  playSound('pop');
});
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
  const wrap = $('share-ttl-pills');
  wrap.querySelectorAll('.ttl-pill').forEach((b) => b.classList.toggle('active', b === pill));
  syncSlidingIndicator(wrap, '.ttl-pill.active');
  playSound('pop');
});

$('tag-filter-row').addEventListener('click', (e) => {
  const pill = e.target.closest('[data-tag]');
  if (!pill) return;
  const tag = pill.dataset.tag || '';
  state.activeTag = state.activeTag === tag ? null : tag;
  renderTagFilterRow();
  applyFilter();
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
      else if (btn.classList.contains('more-btn')) openFolderSheet(folderPath);
      return;
    }
    listRenderReason = 'nav-in';
    state.currentFolder = folderPath;
    state.selectedKeys.clear();
    playSound('pop');
    applyFilter();
    return;
  }

  const row = e.target.closest('.file-row');
  if (!row) return;
  const rows = Array.from(filesList.querySelectorAll('.file-row'));
  state.kbIndex = rows.indexOf(row);
  applyKbHighlight();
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
    else if (btn.classList.contains('pin-btn')) togglePinAction(key);
    else if (btn.classList.contains('share-btn')) openShareModal(key, 'new');
    else if (btn.classList.contains('info-btn')) openInfoModal(key);
    else if (btn.classList.contains('move-btn')) moveFilesAction([key]);
    else if (btn.classList.contains('rename-btn')) renameFile(key);
    else if (btn.classList.contains('del-btn')) deleteFile(key);
    else if (btn.classList.contains('more-btn')) openFileSheet(key);
    return;
  }

  if (!state.trashMode && e.target.closest('[data-open-preview]')) {
    playSound('pop');
    previewFile(key);
  }
});


filesList.addEventListener('dragstart', (e) => {
  const row = e.target.closest('.file-row[data-key]');
  if (!row || state.trashMode || e.target.closest('button, input, a')) {
    e.preventDefault();
    return;
  }
  const key = row.dataset.key;
  const keys = state.selectedKeys.has(key) ? Array.from(state.selectedKeys) : [key];
  setInternalDragKeys(keys);
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('application/x-ghostvault-keys', JSON.stringify(keys));
  row.classList.add('dragging-row');
});

filesList.addEventListener('dragover', (e) => {
  if (!isInternalDragActive()) return;
  const folderRow = e.target.closest('.folder-row[data-folder-path]');
  if (!folderRow) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  folderRow.classList.add('drop-target');
});

filesList.addEventListener('dragleave', (e) => {
  const folderRow = e.target.closest('.folder-row[data-folder-path]');
  if (!folderRow) return;
  if (folderRow.contains(e.relatedTarget)) return;
  folderRow.classList.remove('drop-target');
});

filesList.addEventListener('drop', (e) => {
  const folderRow = e.target.closest('.folder-row[data-folder-path]');
  if (!folderRow || !isInternalDragActive()) return;
  e.preventDefault();
  e.stopPropagation();
  folderRow.classList.remove('drop-target');
  const keys = getInternalDragKeys();
  clearInternalDragKeys();
  if (keys.length) moveFilesAction(keys, folderRow.dataset.folderPath || '');
});

filesList.addEventListener('dragend', () => {
  filesList.querySelectorAll('.dragging-row, .drop-target').forEach((el) => {
    el.classList.remove('dragging-row', 'drop-target');
  });
  clearInternalDragKeys();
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
    if (getCurrentPreviewKey() && keys.includes(getCurrentPreviewKey())) closePreview(true);
    if (infoKey && keys.includes(infoKey)) closeInfoModal();
    showToast(`${keys.length} ${keys.length === 1 ? 'file' : 'files'} moved to trash`, 'success');
    playSound('success');
    await ghostVanishRows(keys);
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

function getDropFolderTarget(target) {
  const folderRow = target?.closest?.('.folder-row[data-folder-path]');
  if (folderRow && !state.trashMode) return folderRow.dataset.folderPath || '';
  const crumb = target?.closest?.('.crumb-btn[data-folder]');
  if (crumb && !state.trashMode) return crumb.dataset.folder || '';
  return state.currentFolder || '';
}

function updateGlobalDropTarget(target) {
  if (!globalDropTarget) return;
  const folder = getDropFolderTarget(target);
  globalDropTarget.textContent = folder ? `into: ${folder}/` : 'into: stash (root)';
}

function hideGlobalDropOverlay() {
  globalDragDepth = 0;
  uploadZone?.classList.remove('dragover');
  globalDropOverlay?.classList.add('hidden');
  globalDropOverlay?.setAttribute('aria-hidden', 'true');
}

document.addEventListener('dragenter', (e) => {
  if (!hasOsFiles(e) || appView.classList.contains('hidden') || state.trashMode) return;
  e.preventDefault();
  globalDragDepth += 1;
  updateGlobalDropTarget(e.target);
  uploadZone?.classList.add('dragover');
  globalDropOverlay?.classList.remove('hidden');
  globalDropOverlay?.setAttribute('aria-hidden', 'false');
});

document.addEventListener('dragover', (e) => {
  if (!hasOsFiles(e) || appView.classList.contains('hidden') || state.trashMode) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  updateGlobalDropTarget(e.target);
});

document.addEventListener('dragleave', (e) => {
  if (!hasOsFiles(e) || appView.classList.contains('hidden')) return;
  if (e.relatedTarget === null) {
    hideGlobalDropOverlay();
    return;
  }
  globalDragDepth = Math.max(0, globalDragDepth - 1);
  if (globalDragDepth === 0) hideGlobalDropOverlay();
});

document.addEventListener('drop', async (e) => {
  if (isInternalDragActive() || !hasOsFiles(e)) return;
  if (appView.classList.contains('hidden')) return;
  e.preventDefault();
  const targetFolder = getDropFolderTarget(e.target);
  hideGlobalDropOverlay();
  if (state.trashMode) {
    showToast('leave the trash bin before uploading', 'warning');
    return;
  }
  if (isAnyModalOpen()) {
    showToast('close the open panel before uploading', 'info');
    return;
  }
  try {
    const { entries, hasDirectory } = await extractDroppedEntries(e.dataTransfer);
    if (!entries.length) return;
    triggerGhostGulp();
    if (hasDirectory) {
      await handleFolderEntries(entries, targetFolder);
    } else {
      await enqueueUploadEntries(entries, {
        targetFolder,
        mode: 'flat',
        encrypt: isUploadEncryptEnabled(),
      });
    }
  } catch (err) {
    showToast(err.message || 'could not read dropped files', 'error');
  }
});

window.addEventListener('blur', hideGlobalDropOverlay);

fileInput.addEventListener('change', async () => {
  const files = Array.from(fileInput.files || []);
  fileInput.value = '';
  if (!files.length) return;
  triggerGhostGulp();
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
  triggerGhostGulp();
  await handleFolderEntries(entries);
});

$('fab-upload').addEventListener('click', () => {
  if (state.trashMode) toggleTrashMode(false);
  fileInput.click();
});

document.addEventListener('paste', (e) => {
  if (appView.classList.contains('hidden') || state.trashMode || isAnyModalOpen()) return;
  const target = e.target;
  if (target && (
    target.tagName === 'INPUT'
    || target.tagName === 'TEXTAREA'
    || target.isContentEditable
    || target.closest?.('[contenteditable="true"]')
  )) return;

  const clipboard = e.clipboardData;
  let files = Array.from(clipboard?.files || []);
  if (!files.length && clipboard?.items) {
    files = Array.from(clipboard.items)
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter(Boolean);
  }
  if (files.length) {
    e.preventDefault();
    enqueueUploadEntries(
      files.map((file) => ({ file, relativePath: file.name })),
      {
        targetFolder: state.currentFolder,
        mode: 'flat',
        encrypt: isUploadEncryptEnabled(),
      },
    );
    return;
  }

  const text = String(clipboard?.getData('text/plain') || '').trim();
  if (!text) return;
  e.preventDefault();
  openNoteModal({
    filename: suggestFilenameForText(text),
    content: text,
  });
  showToast('clipboard text ready as a new note', 'info');
});

document.addEventListener('keydown', (e) => {
  recordUserActivity();
  const isMac = navigator.platform.toLowerCase().includes('mac');
  const mod = isMac ? e.metaKey : e.ctrlKey;
  const appVisible = !appView.classList.contains('hidden');
  const typing = e.target && (
    e.target.tagName === 'INPUT'
    || e.target.tagName === 'TEXTAREA'
    || e.target.tagName === 'SELECT'
    || e.target.isContentEditable
  );
  const listNavigationContext = !typing && (
    e.target === document.body
    || e.target === document.documentElement
    || e.target === filesList
    || Boolean(e.target.closest?.('.file-row'))
  );

  if (mod && e.shiftKey && e.key.toLowerCase() === 'l' && appVisible) {
    e.preventDefault();
    panicLock();
    return;
  }

  if (mod && e.key.toLowerCase() === 'k' && appVisible) {
    e.preventDefault();
    toggleCommandPalette();
    return;
  }

  if (mod && e.key.toLowerCase() === 'f' && isPreviewOpen() && !isPreviewEditing()) {
    e.preventDefault();
    openPreviewFind();
    return;
  }

  if (isPreviewOpen() && !isPreviewEditing() && !isPreviewFindOpen()) {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      navigatePreview(-1);
      return;
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      navigatePreview(1);
      return;
    }
  }

  if (!appVisible || isAnyModalOpen() || typing) {
    if (e.key === 'Escape') {
      if (isModalOpen($('crypto-modal'))) closeCryptoModal(null);
      else if (isModalOpen($('conflict-modal'))) closeConflictModal({ action: 'skip', applyAll: false });
      else if (isModalOpen($('file-sheet-modal'))) closeFileSheet();
      else if (isModalOpen($('info-modal'))) closeInfoModal();
      else if (isModalOpen($('storage-modal'))) closeStorageModal();
      else if (isModalOpen($('confirm-modal'))) closeConfirm(false);
      else if (isModalOpen($('rename-modal'))) closeRename(null);
      else if (isModalOpen($('folder-choice-modal'))) closeFolderChoice(null);
      else if (isModalOpen($('new-folder-modal'))) closeNewFolder(null);
      else if (isModalOpen($('move-modal'))) closeMoveModal(null);
      else if (isModalOpen($('note-modal'))) closeNoteModal();
      else if (isModalOpen($('share-modal'))) closeShareModal();
      else if (isModalOpen(cpModal)) toggleCommandPalette();
      else if (e.target.id === 'preview-find-input') closePreviewFind();
      else if (isPreviewFindOpen()) closePreviewFind();
      else if (isPreviewOpen()) closePreview();
    }
    return;
  }

  if (e.key === '/' && !typing) {
    e.preventDefault();
    focusStashSearch();
    return;
  }

  const rows = Array.from(filesList.querySelectorAll('.file-row'));
  if (!rows.length) return;

  if (listNavigationContext && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End')) {
    const activeRow = e.target.closest?.('.file-row');
    const focusedIndex = activeRow ? rows.indexOf(activeRow) : state.kbIndex;
    let nextIndex = focusedIndex;
    if (e.key === 'ArrowDown') nextIndex = focusedIndex < 0 ? 0 : Math.min(rows.length - 1, focusedIndex + 1);
    if (e.key === 'ArrowUp') nextIndex = focusedIndex < 0 ? rows.length - 1 : Math.max(0, focusedIndex - 1);
    if (e.key === 'Home') nextIndex = 0;
    if (e.key === 'End') nextIndex = rows.length - 1;
    e.preventDefault();
    state.kbIndex = nextIndex;
    applyKbHighlight();
    rows[nextIndex]?.focus({ preventScroll: true });
    return;
  }

  if (listNavigationContext && e.key === 'Enter' && state.kbIndex >= 0) {
    const row = rows[state.kbIndex];
    if (!row) return;
    e.preventDefault();
    const folderPath = row.dataset.folderPath;
    const key = row.dataset.key;
    if (folderPath) {
      listRenderReason = 'nav-in';
      state.currentFolder = folderPath;
      state.selectedKeys.clear();
      applyFilter();
    } else if (key) {
      if (state.trashMode) restoreTrashAction([key]);
      else if (e.shiftKey) downloadFile(key);
      else previewFile(key);
    }
    return;
  }

  if (listNavigationContext && e.key === ' ' && state.kbIndex >= 0) {
    const row = rows[state.kbIndex];
    const cb = row?.querySelector('.file-check');
    if (cb) {
      e.preventDefault();
      cb.checked = !cb.checked;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }
});

['click', 'pointerdown', 'scroll'].forEach((evt) => {
  document.addEventListener(evt, recordUserActivity, { passive: true });
});

window.addEventListener('online', updateNetworkStatus);
window.addEventListener('offline', updateNetworkStatus);
window.addEventListener('scroll', updateTopbarScroll, { passive: true });

document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || !state.token || appView.classList.contains('hidden')) return;
  if (state.expiresAt && Date.now() > state.expiresAt) {
    doLogout('Session expired. Login again.');
    return;
  }
  await ensureFreshToken(false);
  const elapsed = Date.now() - (Number(state.lastListFetch) || 0);
  if (!state.listLoaded || elapsed >= 45000) loadFiles(false);
});

window.addEventListener('beforeunload', (e) => {
  if (hasActiveTransfers()) {
    e.preventDefault();
    e.returnValue = '';
  }
});

const syncVisibleIndicators = debounce(() => {
  syncSlidingIndicator($('filter-pills'), '.filter-pill.active');
  if (isModalOpen($('share-modal'))) {
    syncSlidingIndicator($('share-modal')?.querySelector('.modal-tabs'), '.modal-tab.active');
    syncSlidingIndicator($('share-ttl-pills'), '.ttl-pill.active');
  }
  if (isModalOpen($('storage-modal'))) {
    syncSlidingIndicator($('storage-modal')?.querySelector('.modal-tabs'), '.modal-tab.active');
  }
}, 80);

window.addEventListener('resize', () => {
  const c = $('cursor');
  const f = $('cursor-follower');
  const hide = window.innerWidth <= 768;
  if (c) c.style.display = hide ? 'none' : '';
  if (f) f.style.display = hide ? 'none' : '';
  syncVisibleIndicators();
});

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
}

window.addEventListener('DOMContentLoaded', () => {
  registerServiceWorker();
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
  initCardSpotlight();
  initMagneticButtons();
  initLoginGhost();
  initGhostZone();
  setUploadEncrypt(isUploadEncryptEnabled(), false);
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