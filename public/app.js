'use strict';

const API = '/api';
const MAX_FILE_SIZE = 100 * 1024 * 1024;
const MAX_CONCURRENT_UPLOADS = 2;
const MAX_TOTAL_FILES = 500;

const $ = (id) => document.getElementById(id);

const loginView = $('login-view');
const appView = $('app-view');
const loginForm = $('login-form');
const loginError = $('login-error');
const loginBtn = $('login-btn');
const logoutBtn = $('logout-btn');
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
const themeBtn = $('theme-btn');
const soundBtn = $('sound-btn');

const uploadZone = $('upload-zone');
const fileInput = $('file-input');
const uploadQueueEl = $('upload-queue');
const uploadDockTitle = $('upload-dock-title');
const uploadDockList = $('upload-dock-list');
const uploadDockClose = $('upload-dock-close');
const fabUpload = $('fab-upload');

const filesList = $('files-list');
const statCount = $('stat-count');
const statSize = $('stat-size');
const countChip = $('files-count-chip');
const heroGreeting = $('hero-greeting');
const sortSelect = $('sort-select');

const bulkBar = $('bulk-bar');
const bulkSelectAll = $('bulk-select-all');
const bulkCount = $('bulk-count');
const bulkCancel = $('bulk-cancel');
const bulkDelete = $('bulk-delete');

const previewModal = $('preview-modal');
const previewBody = $('preview-body');
const previewTitle = $('preview-title');
const previewClose = $('preview-close');
const previewCopy = $('preview-copy');
const previewDownload = $('preview-download');

const confirmModal = $('confirm-modal');
const confirmTitle = $('confirm-title');
const confirmMessage = $('confirm-message');
const confirmIcon = $('confirm-icon');
const confirmOk = $('confirm-ok');
const confirmCancel = $('confirm-cancel');

const renameModal = $('rename-modal');
const renameInput = $('rename-input');
const renameSubtitle = $('rename-subtitle');
const renameOk = $('rename-ok');
const renameCancel = $('rename-cancel');

const toastContainer = $('toast-container');
const netBanner = $('net-banner');
const netText = $('net-text');

const searchTrigger = $('search-trigger');
const cpModal = $('command-palette');
const cpInput = $('cp-input');
const cpResults = $('cp-results');
const cpBackdrop = $('cp-backdrop');

const stashSearch = $('stash-search');
const stashSearchWrap = $('stash-search-wrap');
const stashSearchClear = $('stash-search-clear');

const state = {
  token: null,
  expiresAt: 0,
  tokenTimer: null,
  files: [],
  filteredFiles: [],
  selectedKeys: new Set(),
  busyKeys: new Set(),
  query: '',
  sortBy: 'date-desc',
  listLoaded: false,
  lastFocused: null,
  activeUploads: 0,
  uploadQueue: [],
  dockHideTimer: null,
  currentPreviewKey: null,
  currentPreviewText: null,
  previewRequestId: 0,
  previewController: null,
  loadingFiles: false,
  theme: 'default',
  muted: false,
  cpActiveIndex: 0,
  cpMatches: [],
  locked: false,
  unlockEmail: '',
  resendCooldown: 0,
  resendTimer: null,
};

const ICON_COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const ICON_CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M20 6 9 17l-5-5"/></svg>';
const ICON_X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><path d="M18 6 6 18M6 6l12 12"/></svg>';
const ICON_DL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/></svg>';

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

function relativeTime(ts) {
  const now = Date.now();
  const then = new Date(ts).getTime();
  if (!Number.isFinite(then)) return '';
  const diff = Math.floor((now - then) / 1000);
  if (diff < 10) return 'just now';
  if (diff < 60) return diff + 's ago';
  if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
  if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
  if (diff < 604800) return Math.floor(diff / 86400) + 'd ago';
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function displayName(key) {
  if (!key) return '';
  const idx = key.indexOf('_');
  return idx > 0 ? key.slice(idx + 1) : key;
}

function getFileExtension(key) {
  const name = displayName(key);
  const idx = name.lastIndexOf('.');
  return idx > 0 ? name.slice(idx + 1).toLowerCase() : '';
}

function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

function uid() {
  return 'u_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function setGreeting() {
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

let audioCtx = null;
function playSound(type) {
  if (state.muted) return;
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.connect(gain);
    gain.connect(audioCtx.destination);

    if (type === 'click') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(600, audioCtx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(300, audioCtx.currentTime + 0.1);
      gain.gain.setValueAtTime(0.05, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.1);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.1);
    } else if (type === 'success') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(400, audioCtx.currentTime);
      osc.frequency.setValueAtTime(600, audioCtx.currentTime + 0.1);
      osc.frequency.setValueAtTime(800, audioCtx.currentTime + 0.2);
      gain.gain.setValueAtTime(0.05, audioCtx.currentTime);
      gain.gain.linearRampToValueAtTime(0, audioCtx.currentTime + 0.32);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.32);
    } else if (type === 'delete') {
      osc.type = 'square';
      osc.frequency.setValueAtTime(180, audioCtx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(50, audioCtx.currentTime + 0.2);
      gain.gain.setValueAtTime(0.05, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.2);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.2);
    } else if (type === 'pop') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(900, audioCtx.currentTime);
      gain.gain.setValueAtTime(0.04, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.06);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.06);
    }
  } catch (_) {}
}

function applyMute(muted) {
  state.muted = Boolean(muted);
  if (soundBtn) {
    soundBtn.classList.toggle('muted', state.muted);
    soundBtn.setAttribute('aria-pressed', String(state.muted));
    soundBtn.setAttribute('title', state.muted ? 'unmute sound' : 'mute sound');
  }
  try { localStorage.setItem('gv-muted', state.muted ? '1' : '0'); } catch (_) {}
}

function toggleSound() {
  applyMute(!state.muted);
  if (!state.muted) playSound('pop');
  showToast(state.muted ? 'sound muted 🔇' : 'sound on 🔊', 'info');
}

if (soundBtn) soundBtn.addEventListener('click', toggleSound);

function triggerHaptic() {
  try { if (navigator.vibrate) navigator.vibrate(40); } catch (_) {}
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

  const hoverTargets = 'button, input, select, a, .cursor-magnetic, .file-row, .stat-card, .upload-zone, .stash-search, .cp-item';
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

const TOAST_ICONS = { success: '✅', error: '⚠️', info: 'ℹ️', warning: '⚡' };
const TOAST_DURATION = 3400;

function showToast(message, type = 'info', duration = TOAST_DURATION) {
  if (!message) return;
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.style.setProperty('--dur', duration + 'ms');
  toast.innerHTML = `
    <span class="toast-icon">${TOAST_ICONS[type] || 'ℹ️'}</span>
    <span class="toast-msg">${escapeHtml(message)}</span>
    <button class="toast-close" aria-label="Dismiss">${ICON_X}</button>
  `;

  const dismiss = () => {
    if (toast.classList.contains('out')) return;
    toast.classList.add('out');
    setTimeout(() => toast.remove(), 300);
  };

  toast.querySelector('.toast-close').addEventListener('click', dismiss);
  toastContainer.appendChild(toast);
  setTimeout(dismiss, duration);

  const all = toastContainer.querySelectorAll('.toast:not(.out)');
  if (all.length > 4) all[0].classList.add('out');
}

function trapFocus(container) {
  const selector = 'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';
  const handler = (e) => {
    if (e.key !== 'Tab') return;
    const focusables = Array.from(container.querySelectorAll(selector)).filter((el) => el.offsetParent !== null);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
  container.addEventListener('keydown', handler);
  return () => container.removeEventListener('keydown', handler);
}

let confirmResolve = null;
let confirmCleanup = null;

function showConfirm({ title, message, okText = 'delete', icon = '🗑️', danger = true }) {
  return new Promise((resolve) => {
    state.lastFocused = document.activeElement;
    confirmTitle.textContent = title;
    confirmMessage.textContent = message;
    confirmOk.textContent = okText;
    confirmIcon.textContent = icon;
    confirmOk.className = danger ? 'btn-danger' : 'btn-accent';
    confirmModal.classList.remove('hidden');
    confirmResolve = resolve;
    confirmCleanup = trapFocus(confirmModal);
    setTimeout(() => confirmOk.focus(), 60);
  });
}

function closeConfirm(result) {
  if (!confirmResolve) return;
  confirmModal.classList.add('hidden');
  if (confirmCleanup) confirmCleanup();
  confirmCleanup = null;
  const r = confirmResolve;
  confirmResolve = null;
  r(result);
  if (state.lastFocused && document.contains(state.lastFocused)) {
    try { state.lastFocused.focus(); } catch (_) {}
  }
}

confirmOk.addEventListener('click', () => closeConfirm(true));
confirmCancel.addEventListener('click', () => closeConfirm(false));
confirmModal.querySelector('[data-close-confirm]').addEventListener('click', () => closeConfirm(false));

let renameResolve = null;
let renameCleanup = null;

function showRename(currentName) {
  return new Promise((resolve) => {
    state.lastFocused = document.activeElement;
    renameSubtitle.textContent = `currently: ${currentName}`;
    renameInput.value = currentName;
    renameModal.classList.remove('hidden');
    renameResolve = resolve;
    renameCleanup = trapFocus(renameModal);

    setTimeout(() => {
      renameInput.focus();
      const dotIdx = currentName.lastIndexOf('.');
      if (dotIdx > 0) renameInput.setSelectionRange(0, dotIdx);
      else renameInput.select();
    }, 60);
  });
}

function closeRename(result) {
  if (!renameResolve) return;
  renameModal.classList.add('hidden');
  if (renameCleanup) renameCleanup();
  renameCleanup = null;
  const r = renameResolve;
  renameResolve = null;
  r(result);
  if (state.lastFocused && document.contains(state.lastFocused)) {
    try { state.lastFocused.focus(); } catch (_) {}
  }
}

renameOk.addEventListener('click', () => {
  const val = renameInput.value.trim();
  if (!val) {
    renameInput.focus();
    renameInput.classList.add('shake');
    setTimeout(() => renameInput.classList.remove('shake'), 400);
    return;
  }
  closeRename(val);
});

renameCancel.addEventListener('click', () => closeRename(null));
renameModal.querySelector('[data-close-rename]').addEventListener('click', () => closeRename(null));

renameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    const val = renameInput.value.trim();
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

themeBtn.addEventListener('click', toggleTheme);

function updateNetworkStatus() {
  if (navigator.onLine) {
    netBanner.classList.add('hidden');
  } else {
    netText.textContent = "you're offline — some things won't work";
    netBanner.classList.remove('hidden');
  }
}
window.addEventListener('online', updateNetworkStatus);
window.addEventListener('offline', updateNetworkStatus);
updateNetworkStatus();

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
    if (state.resendCooldown <= 0) {
      stopResendTimer();
    } else {
      unlockResendBtn.textContent = `resend in ${state.resendCooldown}s`;
    }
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
    if (data && data.locked) {
      enterLockMode('');
    }
  } catch (_) {}
}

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

    state.token = data.token;
    const ttl = Number(data.expires_in) > 0 ? Number(data.expires_in) : 900;
    state.expiresAt = Date.now() + ttl * 1000;

    if (state.tokenTimer) clearTimeout(state.tokenTimer);
    state.tokenTimer = setTimeout(() => {
      doLogout('Session expired. Login again.');
    }, ttl * 1000);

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
    if (!res.ok) {
      throw new Error(data.detail || 'Request failed');
    }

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
    if (!res.ok) {
      throw new Error(data.detail || 'Invalid or expired code');
    }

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
    if (!res.ok) {
      throw new Error(data.detail || 'Request failed');
    }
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

function transitionView(callback) {
  if (!document.startViewTransition) {
    callback();
    return;
  }
  document.startViewTransition(() => callback());
}

function showApp() {
  transitionView(() => {
    loginView.classList.add('hidden');
    appView.classList.remove('hidden');
  });
  state.query = '';
  state.selectedKeys.clear();
  state.busyKeys.clear();
  updateBulkBar();
  if (stashSearch) stashSearch.value = '';
  if (stashSearchClear) stashSearchClear.classList.add('hidden');
  if (stashSearchWrap) stashSearchWrap.classList.remove('has-query');
  setGreeting();
  loadFiles();
}

function doLogout(message) {
  state.token = null;
  state.expiresAt = 0;
  if (state.tokenTimer) clearTimeout(state.tokenTimer);
  state.tokenTimer = null;

  if (state.dockHideTimer) {
    clearTimeout(state.dockHideTimer);
    state.dockHideTimer = null;
  }

  for (const task of state.uploadQueue) {
    if (task.abortController) {
      try { task.abortController.abort(); } catch (_) {}
    }
    if (task.xhr && task.status === 'uploading') {
      try { task.xhr.abort(); } catch (_) {}
    }
  }
  state.uploadQueue = [];
  state.activeUploads = 0;
  uploadDockList.innerHTML = '';
  uploadQueueEl.classList.add('hidden');

  if (state.previewController) {
    try { state.previewController.abort(); } catch (_) {}
    state.previewController = null;
  }

  transitionView(() => {
    appView.classList.add('hidden');
    loginView.classList.remove('hidden');
  });
  loginError.textContent = message || '';

  destroyTiltIn(filesList);
  filesList.innerHTML = '';
  state.files = [];
  state.filteredFiles = [];
  state.selectedKeys.clear();
  state.busyKeys.clear();
  state.listLoaded = false;
  updateBulkBar();
  statCount.textContent = '0';
  statSize.textContent = '0 B';
  countChip.textContent = '';
  if (stashSearch) stashSearch.value = '';
  if (stashSearchClear) stashSearchClear.classList.add('hidden');
  if (stashSearchWrap) stashSearchWrap.classList.remove('has-query');
  closePreview();
}

logoutBtn.addEventListener('click', () => {
  playSound('delete');
  doLogout();
});

async function api(path, options = {}) {
  if (!state.token) throw new Error('Not authenticated');

  const res = await fetch(`${API}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${state.token}`,
      ...(options.headers || {}),
    },
  });

  if (res.status === 401) {
    doLogout('Session expired. Login again.');
    throw new Error('Unauthorized');
  }

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.detail || `Request failed (${res.status})`);
  }

  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) return res.json();
  return {};
}

const FILE_META = {
  image:   { icon: '🖼️', cls: 'file-icon-image',   exts: ['jpg','jpeg','png','gif','webp','svg','bmp','ico','avif','heic'] },
  video:   { icon: '🎬', cls: 'file-icon-video',   exts: ['mp4','webm','mov','avi','mkv','m4v'] },
  audio:   { icon: '🎵', cls: 'file-icon-audio',   exts: ['mp3','wav','ogg','flac','m4a','aac','opus'] },
  code:    { icon: '💻', cls: 'file-icon-code',    exts: ['js','mjs','cjs','jsx','ts','tsx','py','html','htm','css','scss','sass','less','json','xml','yaml','yml','toml','go','rs','java','c','h','cpp','hpp','cc','rb','php','sh','bash','zsh','fish','sql','lua','r','pl','kt','swift','dart','vue','svelte'] },
  pdf:     { icon: '📕', cls: 'file-icon-pdf',     exts: ['pdf'] },
  archive: { icon: '📦', cls: 'file-icon-archive', exts: ['zip','rar','7z','tar','gz','bz2','xz'] },
  data:    { icon: '📊', cls: 'file-icon-data',    exts: ['xls','xlsx','csv','ppt','pptx','ods','numbers'] },
  doc:     { icon: '📝', cls: 'file-icon-doc',     exts: ['doc','docx','txt','md','markdown','rtf','odt','pages'] },
};

function getFileMeta(name) {
  if (!name) return { icon: '📄', cls: '', exts: [] };
  const ext = name.split('.').pop().toLowerCase();
  for (const val of Object.values(FILE_META)) {
    if (val.exts.includes(ext)) return val;
  }
  return { icon: '📄', cls: '', exts: [] };
}

function extToPrismLang(ext) {
  const map = {
    html: 'markup', htm: 'markup', xhtml: 'markup', xml: 'markup', svg: 'markup', vue: 'markup',
    css: 'css', scss: 'scss', sass: 'sass', less: 'less',
    js: 'javascript', mjs: 'javascript', cjs: 'javascript',
    jsx: 'jsx', ts: 'typescript', tsx: 'tsx',
    py: 'python', rb: 'ruby', php: 'php', go: 'go', rs: 'rust',
    java: 'java', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp',
    cs: 'csharp', swift: 'swift', kt: 'kotlin', dart: 'dart',
    json: 'json', yaml: 'yaml', yml: 'yaml', toml: 'toml',
    md: 'markdown', markdown: 'markdown',
    sh: 'bash', bash: 'bash', zsh: 'bash', fish: 'bash',
    sql: 'sql', lua: 'lua', r: 'r', pl: 'perl',
    ini: 'ini', cfg: 'ini', conf: 'ini', env: 'bash',
    dockerfile: 'docker', makefile: 'makefile',
  };
  return map[ext] || null;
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
  try { VanillaTilt.init(els, { max: 2, speed: 400 }); } catch (_) {}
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
    const files = Array.isArray(data.files) ? data.files : [];
    state.files = files;
    state.listLoaded = true;

    const validKeys = new Set(files.map((f) => f.key));
    for (const k of Array.from(state.selectedKeys)) {
      if (!validKeys.has(k)) state.selectedKeys.delete(k);
    }

    const newCount = Number.isFinite(data.count) ? data.count : files.length;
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

    applyFilter();
  } catch (err) {
    if (err.message === 'Unauthorized') return;
    destroyTiltIn(filesList);
    filesList.innerHTML = `
      <div class="empty-state">
        <div class="icon">⚠️</div>
        <p>couldn't load your files</p>
        <p class="hint">${escapeHtml(err.message)}</p>
        <button class="retry-btn" data-retry>try again</button>
      </div>`;
    const btn = filesList.querySelector('[data-retry]');
    if (btn) btn.addEventListener('click', () => loadFiles());
  } finally {
    state.loadingFiles = false;
  }
}

function sortFiles(list) {
  const arr = list.slice();
  const mode = state.sortBy;
  arr.sort((a, b) => {
    if (mode === 'date-asc') return String(a.last_modified).localeCompare(String(b.last_modified));
    if (mode === 'name-asc') return displayName(a.key).localeCompare(displayName(b.key), undefined, { sensitivity: 'base' });
    if (mode === 'name-desc') return displayName(b.key).localeCompare(displayName(a.key), undefined, { sensitivity: 'base' });
    if (mode === 'size-desc') return (Number(b.size) || 0) - (Number(a.size) || 0);
    if (mode === 'size-asc') return (Number(a.size) || 0) - (Number(b.size) || 0);
    return String(b.last_modified).localeCompare(String(a.last_modified));
  });
  return arr;
}

function applyFilter() {
  const q = state.query.toLowerCase().trim();
  const filtered = q
    ? state.files.filter((f) => displayName(f.key).toLowerCase().includes(q))
    : state.files;
  state.filteredFiles = sortFiles(filtered);
  renderFiles(state.filteredFiles, q);
  updateBulkBar();
}

if (sortSelect) {
  sortSelect.addEventListener('change', () => {
    state.sortBy = sortSelect.value;
    try { localStorage.setItem('gv-sort', state.sortBy); } catch (_) {}
    playSound('pop');
    applyFilter();
  });
}

function highlightMatch(text, query) {
  if (!query) return escapeHtml(text);
  const re = new RegExp(`(${escapeRegex(query)})`, 'ig');
  return escapeHtml(text).replace(re, '<mark>$1</mark>');
}

function findRowByKey(key) {
  const rows = filesList.querySelectorAll('.file-row');
  for (const row of rows) {
    if (row.dataset.key === key) return row;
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
  if (!bulkBar) return;
  const count = state.selectedKeys.size;
  if (count === 0) {
    bulkBar.classList.add('hidden');
    if (bulkSelectAll) bulkSelectAll.checked = false;
    return;
  }
  bulkBar.classList.remove('hidden');
  bulkCount.textContent = `${count} selected`;
  const visibleKeys = state.filteredFiles.map((f) => f.key);
  const allVisibleSelected = visibleKeys.length > 0 && visibleKeys.every((k) => state.selectedKeys.has(k));
  bulkSelectAll.checked = allVisibleSelected;
}

function renderFiles(files, query = '') {
  destroyTiltIn(filesList);

  if (!files.length) {
    countChip.textContent = '';
    if (query) {
      filesList.innerHTML = `
        <div class="empty-state">
          <div class="icon">🔍</div>
          <p>no matches for "${escapeHtml(query)}"</p>
          <p class="hint">try a different search</p>
        </div>`;
    } else {
      filesList.innerHTML = `
        <div class="empty-state">
          <div class="icon">🌌</div>
          <p>nothing here yet</p>
          <p class="hint">drop something to get started ✨</p>
        </div>`;
    }
    return;
  }

  const prev = countChip.textContent;
  const newText = query
    ? `${files.length} / ${state.files.length}`
    : `${files.length} ${files.length === 1 ? 'file' : 'files'}`;
  countChip.textContent = newText;
  if (prev !== newText && query) {
    countChip.classList.add('bump');
    setTimeout(() => countChip.classList.remove('bump'), 500);
  }

  filesList.innerHTML = files.map((f, i) => {
    const name = displayName(f.key);
    const meta = getFileMeta(name);
    const sizeStr = formatSize(Number(f.size) || 0);
    const timeStr = relativeTime(f.last_modified);
    const delay = Math.min(i * 30, 350);
    const nameHtml = highlightMatch(name, query);
    const isSelected = state.selectedKeys.has(f.key);
    const isBusy = state.busyKeys.has(f.key);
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
          </span>
        </div>
        <div class="file-actions">
          <button class="view-btn" title="view" aria-label="View ${escapeHtml(name)}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>
          </button>
          <button class="dl-btn" title="download" aria-label="Download ${escapeHtml(name)}">
            ${ICON_DL}
          </button>
          <button class="rename-btn" title="rename" aria-label="Rename ${escapeHtml(name)}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M17 3a2.83 2.83 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>
          </button>
          <button class="del-btn" title="delete" aria-label="Delete ${escapeHtml(name)}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
          </button>
        </div>
        ${isBusy ? '<div class="row-progress"><div class="row-progress-bar"></div></div>' : ''}
      </div>`;
  }).join('');

  initTiltOn(filesList.querySelectorAll('.file-row'));
}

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
  const btn = e.target.closest('button');
  if (!btn) return;
  const row = e.target.closest('.file-row');
  if (!row) return;
  const key = row.dataset.key;
  if (!key || state.busyKeys.has(key)) return;

  playSound('pop');

  if (btn.classList.contains('view-btn')) previewFile(key);
  else if (btn.classList.contains('dl-btn')) downloadFile(key);
  else if (btn.classList.contains('rename-btn')) renameFile(key);
  else if (btn.classList.contains('del-btn')) deleteFile(key);
});

if (bulkSelectAll) {
  bulkSelectAll.addEventListener('change', () => {
    const check = bulkSelectAll.checked;
    state.filteredFiles.forEach((f) => {
      if (check) state.selectedKeys.add(f.key);
      else state.selectedKeys.delete(f.key);
    });
    filesList.querySelectorAll('.file-row').forEach((row) => {
      const k = row.dataset.key;
      const sel = state.selectedKeys.has(k);
      row.classList.toggle('selected', sel);
      const cb = row.querySelector('.file-check');
      if (cb) cb.checked = sel;
    });
    playSound('pop');
    updateBulkBar();
  });
}

if (bulkCancel) {
  bulkCancel.addEventListener('click', () => {
    state.selectedKeys.clear();
    filesList.querySelectorAll('.file-row').forEach((row) => {
      row.classList.remove('selected');
      const cb = row.querySelector('.file-check');
      if (cb) cb.checked = false;
    });
    updateBulkBar();
    playSound('pop');
  });
}

if (bulkDelete) {
  bulkDelete.addEventListener('click', async () => {
    const keys = Array.from(state.selectedKeys);
    if (!keys.length) return;

    playSound('delete');
    const ok = await showConfirm({
      title: `delete ${keys.length} ${keys.length === 1 ? 'file' : 'files'}?`,
      message: 'selected files will be permanently removed.',
      okText: 'delete all',
      icon: '🗑️',
      danger: true,
    });
    if (!ok) return;

    bulkDelete.disabled = true;
    bulkDelete.textContent = 'deleting…';
    keys.forEach((k) => setRowBusy(k, true));

    try {
      await api('/delete-bulk', {
        method: 'POST',
        body: JSON.stringify({ keys }),
      });
      keys.forEach((k) => state.selectedKeys.delete(k));
      if (state.currentPreviewKey && keys.includes(state.currentPreviewKey)) closePreview();
      showToast(`${keys.length} ${keys.length === 1 ? 'file' : 'files'} deleted`, 'success');
      playSound('success');
      await loadFiles(false);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      keys.forEach((k) => setRowBusy(k, false));
      bulkDelete.disabled = false;
      bulkDelete.textContent = 'delete selected';
      updateBulkBar();
    }
  });
}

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

searchTrigger.addEventListener('click', toggleCommandPalette);
cpBackdrop.addEventListener('click', toggleCommandPalette);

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
    const cmd = state.cpMatches[state.cpActiveIndex];
    if (cmd) cmd.run();
  }
});

function updateCpHighlight() {
  const items = cpResults.querySelectorAll('.cp-item');
  items.forEach((el, idx) => {
    const active = idx === state.cpActiveIndex;
    el.classList.toggle('active', active);
    if (active) el.scrollIntoView({ block: 'nearest' });
  });
}

function focusStashSearch() {
  if (!stashSearch) return;
  const y = stashSearchWrap.getBoundingClientRect().top + window.scrollY - 100;
  window.scrollTo({ top: y, behavior: 'smooth' });
  setTimeout(() => {
    stashSearch.focus();
    stashSearch.select();
  }, 180);
}

const stashSearchDebounced = debounce(() => {
  state.query = stashSearch.value;
  const hasQuery = !!stashSearch.value;
  stashSearchClear.classList.toggle('hidden', !hasQuery);
  stashSearchWrap.classList.toggle('has-query', hasQuery);
  applyFilter();
}, 90);

stashSearch.addEventListener('input', () => {
  stashSearchDebounced();
});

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

const CP_COMMANDS = [
  { id: 'upload', icon: '📤', label: 'Upload File', hint: 'add new', run: () => { toggleCommandPalette(); fileInput.click(); } },
  { id: 'search', icon: '🔎', label: 'Search Files', hint: 'jump to search', run: () => { toggleCommandPalette(); focusStashSearch(); } },
  { id: 'theme', icon: '🎨', label: 'Toggle Theme', hint: 'matcha / violet', run: () => { toggleTheme(); toggleCommandPalette(); } },
  { id: 'sound', icon: '🔊', label: 'Toggle Sound', hint: 'mute / unmute', run: () => { toggleSound(); toggleCommandPalette(); } },
  { id: 'refresh', icon: '🔄', label: 'Refresh Files', hint: 'reload vault', run: () => { toggleCommandPalette(); loadFiles(false); showToast('refreshed', 'info'); } },
  { id: 'logout', icon: '🚪', label: 'Logout', hint: 'end session', run: () => { toggleCommandPalette(); doLogout(); } },
];

function renderCpResults(query) {
  const q = (query || '').toLowerCase().trim();
  const matches = q
    ? CP_COMMANDS.filter((c) => c.label.toLowerCase().includes(q) || c.id.includes(q))
    : CP_COMMANDS;
  state.cpMatches = matches;

  let html = '';
  if (matches.length) {
    html += '<div class="cp-section">Commands</div>';
    matches.forEach((c, idx) => {
      const cls = idx === state.cpActiveIndex ? 'cp-item active' : 'cp-item';
      html += `<div class="${cls}" data-idx="${idx}">${c.icon} ${escapeHtml(c.label)}<span class="cp-hint">${escapeHtml(c.hint)}</span></div>`;
    });
  } else {
    html = '<div class="cp-empty">no matching command</div>';
  }

  cpResults.innerHTML = html;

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
}

let dragCounter = 0;

uploadZone.addEventListener('click', (e) => {
  if (e.target.closest('input')) return;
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

uploadZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dragCounter = 0;
  uploadZone.classList.remove('dragover');
  const files = Array.from(e.dataTransfer.files || []);
  if (files.length) enqueueFiles(files);
});

fileInput.addEventListener('change', () => {
  const files = Array.from(fileInput.files || []);
  if (files.length) enqueueFiles(files);
  fileInput.value = '';
});

fabUpload.addEventListener('click', () => fileInput.click());

document.addEventListener('paste', (e) => {
  if (appView.classList.contains('hidden')) return;
  const target = e.target;
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

  const files = Array.from(e.clipboardData?.files || []);
  if (files.length) {
    e.preventDefault();
    enqueueFiles(files);
  }
});

function updateDockHeader() {
  if (!uploadDockTitle) return;
  const total = state.uploadQueue.length;
  const active = state.uploadQueue.filter((t) => t.status === 'uploading' || t.status === 'queued').length;
  const done = state.uploadQueue.filter((t) => t.status === 'done').length;
  const failed = state.uploadQueue.filter((t) => t.status === 'error').length;

  if (active > 0) {
    uploadDockTitle.textContent = `uploading ${done}/${total}…`;
  } else if (failed > 0) {
    uploadDockTitle.textContent = `${done} done · ${failed} failed`;
  } else {
    uploadDockTitle.textContent = `${done} ${done === 1 ? 'upload' : 'uploads'} complete`;
  }
}

if (uploadDockClose) {
  uploadDockClose.addEventListener('click', async () => {
    const hasActive = state.uploadQueue.some((t) => t.status === 'uploading' || t.status === 'queued');
    if (hasActive) {
      const ok = await showConfirm({
        title: 'cancel active uploads?',
        message: 'uploads still in progress will be stopped.',
        okText: 'stop uploads',
        icon: '⚡',
        danger: true,
      });
      if (!ok) return;
      state.uploadQueue.forEach((task) => {
        if (task.status === 'uploading' || task.status === 'queued') {
          if (task.abortController) {
            try { task.abortController.abort(); } catch (_) {}
          }
          if (task.xhr) {
            try { task.xhr.abort(); } catch (_) {}
          }
          task.status = 'cancelled';
        }
      });
    }
    if (state.dockHideTimer) {
      clearTimeout(state.dockHideTimer);
      state.dockHideTimer = null;
    }
    state.uploadQueue = [];
    uploadDockList.innerHTML = '';
    uploadQueueEl.classList.add('hidden');
  });
}

function enqueueFiles(files) {
  if (!navigator.onLine) {
    showToast("you're offline — can't upload now", 'error');
    return;
  }
  if (state.files.length + files.length > MAX_TOTAL_FILES) {
    showToast(`too many files (max ${MAX_TOTAL_FILES} in vault)`, 'warning');
    return;
  }

  const emptyFiles = files.filter((f) => f.size === 0);
  if (emptyFiles.length) {
    const names = emptyFiles.slice(0, 3).map((f) => f.name).join(', ');
    showToast(`empty file skipped: ${names}`, 'warning', 4500);
  }

  const oversized = files.filter((f) => f.size > MAX_FILE_SIZE);
  if (oversized.length) {
    const names = oversized.slice(0, 3).map((f) => f.name).join(', ');
    const extra = oversized.length > 3 ? ` +${oversized.length - 3} more` : '';
    showToast(`too large (max 100 MB): ${names}${extra}`, 'error', 5000);
  }

  const valid = files.filter((f) => f.size > 0 && f.size <= MAX_FILE_SIZE);
  if (!valid.length) return;

  if (state.dockHideTimer) {
    clearTimeout(state.dockHideTimer);
    state.dockHideTimer = null;
  }

  for (const file of valid) {
    const task = {
      id: uid(),
      file,
      status: 'queued',
      progress: 0,
      speedText: '',
      error: null,
      xhr: null,
      abortController: null,
    };
    state.uploadQueue.push(task);
    renderUploadItem(task);
  }

  uploadQueueEl.classList.remove('hidden');
  updateDockHeader();
  pumpQueue();
}

function pumpQueue() {
  while (state.activeUploads < MAX_CONCURRENT_UPLOADS) {
    const next = state.uploadQueue.find((t) => t.status === 'queued');
    if (!next) break;
    startUpload(next);
  }
  updateDockHeader();

  const hasActive = state.uploadQueue.some((t) => t.status === 'queued' || t.status === 'uploading');
  const hasErrors = state.uploadQueue.some((t) => t.status === 'error');
  if (!hasActive && !hasErrors && state.uploadQueue.length) {
    if (state.dockHideTimer) clearTimeout(state.dockHideTimer);
    state.dockHideTimer = setTimeout(hideQueueIfDone, 2200);
  }
}

function renderUploadItem(task) {
  let el = uploadDockList.querySelector(`[data-upload-id="${task.id}"]`);
  const meta = getFileMeta(task.file.name);

  if (!el) {
    el = document.createElement('div');
    el.className = 'upload-item';
    el.dataset.uploadId = task.id;
    el.innerHTML = `
      <div class="upload-item-icon ${meta.cls}">${meta.icon}</div>
      <div class="upload-item-body">
        <div class="upload-item-name" title="${escapeHtml(task.file.name)}">${escapeHtml(task.file.name)}</div>
        <div class="upload-item-meta">
          <span class="upload-item-size">${formatSize(task.file.size)}</span>
          <span class="upload-item-speed"></span>
          <span class="upload-item-pct">0%</span>
        </div>
        <div class="upload-item-progress">
          <div class="upload-item-bar"></div>
        </div>
      </div>
      <button class="upload-item-cancel" aria-label="Cancel upload">${ICON_X}</button>
    `;
    el.querySelector('.upload-item-cancel').addEventListener('click', () => cancelUpload(task));
    uploadDockList.appendChild(el);
  }

  const bar = el.querySelector('.upload-item-bar');
  const pctEl = el.querySelector('.upload-item-pct');
  const speedEl = el.querySelector('.upload-item-speed');
  const cancelBtn = el.querySelector('.upload-item-cancel');

  el.classList.remove('done', 'error');
  bar.style.width = task.progress + '%';
  speedEl.textContent = task.speedText || '';

  if (task.status === 'uploading' || task.status === 'queued') {
    pctEl.textContent = task.status === 'queued' ? 'queued' : (task.progress + '%');
    cancelBtn.innerHTML = ICON_X;
    cancelBtn.disabled = false;
    cancelBtn.style.opacity = '';
    cancelBtn.setAttribute('aria-label', 'Cancel upload');
  } else if (task.status === 'done') {
    el.classList.add('done');
    bar.style.width = '100%';
    speedEl.textContent = '';
    pctEl.textContent = 'done';
    cancelBtn.innerHTML = '✓';
    cancelBtn.setAttribute('aria-label', 'Uploaded');
    cancelBtn.disabled = true;
    cancelBtn.style.opacity = '0.5';
  } else if (task.status === 'error') {
    el.classList.add('error');
    speedEl.textContent = '';
    pctEl.textContent = 'failed';
    cancelBtn.innerHTML = ICON_X;
    cancelBtn.disabled = false;
    cancelBtn.style.opacity = '';
    cancelBtn.setAttribute('aria-label', 'Remove');
  } else if (task.status === 'cancelled') {
    el.style.opacity = '0.5';
    speedEl.textContent = '';
    pctEl.textContent = 'cancelled';
    cancelBtn.disabled = true;
  }
}

async function startUpload(task) {
  task.status = 'uploading';
  state.activeUploads++;
  renderUploadItem(task);
  updateDockHeader();

  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    state.activeUploads = Math.max(0, state.activeUploads - 1);
    pumpQueue();
  };

  const controller = new AbortController();
  task.abortController = controller;

  let presign;
  try {
    presign = await api('/upload-url', {
      method: 'POST',
      signal: controller.signal,
      body: JSON.stringify({
        filename: task.file.name,
        size: task.file.size,
        content_type: task.file.type || 'application/octet-stream',
      }),
    });
  } catch (err) {
    task.abortController = null;
    if (err.name === 'AbortError') {
      task.status = 'cancelled';
      renderUploadItem(task);
      finish();
      return;
    }
    if (err.message === 'Unauthorized') {
      finish();
      return;
    }
    task.status = 'error';
    task.error = err.message || 'Upload setup failed';
    renderUploadItem(task);
    showToast(task.error, 'error');
    playSound('delete');
    finish();
    return;
  }

  task.abortController = null;
  if (task.status === 'cancelled') {
    renderUploadItem(task);
    finish();
    return;
  }

  const xhr = new XMLHttpRequest();
  task.xhr = xhr;
  xhr.open('PUT', presign.url);
  xhr.setRequestHeader('Content-Type', presign.content_type || 'application/octet-stream');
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
    renderUploadItem(task);
  };

  xhr.onload = () => {
    task.xhr = null;
    if (xhr.status >= 200 && xhr.status < 300) {
      task.status = 'done';
      task.progress = 100;
      task.speedText = '';
      renderUploadItem(task);
      showToast(`${task.file.name} uploaded`, 'success');
      playSound('success');
      triggerHaptic();
      fireConfetti();
      loadFiles(false);
    } else {
      task.status = 'error';
      task.error = `Storage upload failed (${xhr.status})`;
      renderUploadItem(task);
      showToast(task.error, 'error');
      playSound('delete');
    }
    finish();
  };

  xhr.onerror = () => {
    task.xhr = null;
    task.status = 'error';
    task.error = 'Network or CORS error during upload';
    renderUploadItem(task);
    showToast(task.error, 'error');
    playSound('delete');
    finish();
  };

  xhr.ontimeout = () => {
    task.xhr = null;
    task.status = 'error';
    task.error = 'Upload timed out';
    renderUploadItem(task);
    showToast(task.error, 'error');
    playSound('delete');
    finish();
  };

  xhr.onabort = () => {
    task.xhr = null;
    task.status = 'cancelled';
    renderUploadItem(task);
    finish();
  };

  xhr.send(task.file);
}

function cancelUpload(task) {
  if (task.status === 'uploading') {
    task.status = 'cancelled';
    if (task.abortController) {
      try { task.abortController.abort(); } catch (_) {}
    }
    if (task.xhr) {
      try { task.xhr.abort(); } catch (_) {}
    }
  } else if (task.status === 'queued') {
    task.status = 'cancelled';
    renderUploadItem(task);
    pumpQueue();
  } else if (task.status === 'error') {
    const el = uploadDockList.querySelector(`[data-upload-id="${task.id}"]`);
    if (el) el.remove();
    state.uploadQueue = state.uploadQueue.filter((t) => t.id !== task.id);
    updateDockHeader();
  }
  hideQueueIfDone();
  playSound('delete');
}

function hideQueueIfDone() {
  const remaining = state.uploadQueue.some((t) =>
    t.status === 'uploading' || t.status === 'queued' || t.status === 'error'
  );
  if (!remaining) {
    uploadQueueEl.classList.add('hidden');
    uploadDockList.innerHTML = '';
    state.uploadQueue = [];
  }
}

function fireConfetti() {
  if (!window.confetti) return;
  try {
    confetti({
      particleCount: 80,
      spread: 70,
      origin: { y: 0.6 },
      colors: state.theme === 'matcha'
        ? ['#a3e635', '#22c55e', '#4ade80']
        : ['#a855f7', '#ec4899', '#22d3ee'],
    });
  } catch (_) {}
}

async function downloadFile(key) {
  setRowBusy(key, true);
  try {
    const data = await api(`/download/${encodeURIComponent(key)}`);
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
    title: 'delete this file?',
    message: `"${name}" will be permanently removed.`,
    okText: 'delete',
    icon: '🗑️',
    danger: true,
  });
  if (!ok) return;

  setRowBusy(key, true);
  try {
    await api(`/delete-file?key=${encodeURIComponent(key)}`, { method: 'DELETE' });
    state.selectedKeys.delete(key);
    showToast(`${name} deleted`, 'success');
    playSound('success');
    if (state.currentPreviewKey === key) closePreview();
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
  const newName = await showRename(currentName);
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

async function copyTextToClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '-1000px';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
  } finally {
    ta.remove();
  }
}

previewCopy.addEventListener('click', async () => {
  if (state.currentPreviewText === null) return;
  try {
    await copyTextToClipboard(state.currentPreviewText);
    previewCopy.innerHTML = ICON_CHECK;
    previewCopy.classList.add('copied');
    playSound('pop');
    setTimeout(() => {
      previewCopy.innerHTML = ICON_COPY;
      previewCopy.classList.remove('copied');
    }, 1400);
  } catch (_) {
    showToast('copy failed', 'error');
  }
});

previewDownload.addEventListener('click', () => {
  if (state.currentPreviewKey) downloadFile(state.currentPreviewKey);
});

let previewCleanup = null;

async function previewFile(key) {
  if (state.previewController) {
    try { state.previewController.abort(); } catch (_) {}
  }
  const controller = new AbortController();
  state.previewController = controller;
  const reqId = ++state.previewRequestId;

  state.lastFocused = document.activeElement;
  state.currentPreviewKey = key;
  state.currentPreviewText = null;

  previewTitle.textContent = displayName(key);
  previewBody.innerHTML = `
    <div class="preview-loading">
      <div class="spinner-ring"></div>
      <span>loading…</span>
    </div>`;
  previewCopy.classList.add('hidden');
  previewCopy.innerHTML = ICON_COPY;
  previewCopy.classList.remove('copied');
  previewModal.classList.remove('hidden');

  if (previewCleanup) previewCleanup();
  previewCleanup = trapFocus(previewModal);
  setTimeout(() => previewClose.focus(), 60);

  try {
    const data = await api(`/preview?key=${encodeURIComponent(key)}`, {
      signal: controller.signal,
    });

    if (reqId !== state.previewRequestId || previewModal.classList.contains('hidden')) return;

    if (!data || !data.type) {
      previewBody.innerHTML = '<div class="empty-state"><div class="icon">🤔</div><p>nothing to show</p></div>';
      return;
    }

    if (data.type === 'text') {
      const ext = data.extension || getFileExtension(key);
      const lang = extToPrismLang(ext);
      const escaped = escapeHtml(data.content ?? '');
      const cls = lang ? ` class="language-${lang}"` : '';
      previewBody.innerHTML = `<pre${cls}><code${cls}>${escaped}</code></pre>`;

      if (lang && window.Prism && typeof Prism.highlightElement === 'function') {
        const codeEl = previewBody.querySelector('code');
        if (codeEl) {
          try { Prism.highlightElement(codeEl); } catch (_) {}
        }
      }

      state.currentPreviewText = data.content ?? '';
      previewCopy.classList.remove('hidden');
    } else if (data.type === 'too_large') {
      previewBody.innerHTML = `
        <div class="empty-state">
          <div class="icon">📦</div>
          <p>file too large to preview</p>
          <p class="hint">download it instead</p>
        </div>`;
    } else if (data.type === 'binary') {
      const ct = data.content_type || '';
      const url = data.url || '';

      if (ct.startsWith('image/')) {
        previewBody.innerHTML = `<img src="${escapeHtml(url)}" alt="${escapeHtml(displayName(key))}" loading="lazy">`;
      } else if (ct === 'application/pdf') {
        previewBody.innerHTML = `<iframe src="${escapeHtml(url)}" title="PDF preview"></iframe>`;
      } else if (ct.startsWith('video/')) {
        previewBody.innerHTML = `<video src="${escapeHtml(url)}" controls playsinline preload="metadata"></video>`;
      } else if (ct.startsWith('audio/')) {
        previewBody.innerHTML = `<audio src="${escapeHtml(url)}" controls preload="metadata"></audio>`;
      } else {
        previewBody.innerHTML = `
          <div class="empty-state">
            <div class="icon">👀</div>
            <p>preview not available</p>
            <p class="hint">download it to view</p>
          </div>`;
      }
    } else {
      previewBody.innerHTML = `
        <div class="empty-state">
          <div class="icon">🤔</div>
          <p>preview not available</p>
        </div>`;
    }
  } catch (err) {
    if (err.name === 'AbortError' || reqId !== state.previewRequestId) return;
    if (err.message === 'Unauthorized') return;
    previewBody.innerHTML = `
      <div class="empty-state">
        <div class="icon">⚠️</div>
        <p>couldn't load preview</p>
        <p class="hint">${escapeHtml(err.message)}</p>
      </div>`;
  }
}

function closePreview() {
  if (previewModal.classList.contains('hidden')) return;
  state.previewRequestId++;
  if (state.previewController) {
    try { state.previewController.abort(); } catch (_) {}
    state.previewController = null;
  }
  previewModal.classList.add('hidden');
  previewBody.querySelectorAll('video, audio').forEach((el) => {
    try { el.pause(); el.src = ''; } catch (_) {}
  });
  previewBody.innerHTML = '';
  state.currentPreviewText = null;
  state.currentPreviewKey = null;
  previewCopy.classList.add('hidden');
  if (previewCleanup) previewCleanup();
  previewCleanup = null;
  if (state.lastFocused && document.contains(state.lastFocused)) {
    try { state.lastFocused.focus(); } catch (_) {}
  }
}

previewClose.addEventListener('click', closePreview);
previewModal.querySelector('[data-close-preview]').addEventListener('click', closePreview);

document.addEventListener('keydown', (e) => {
  const isMac = navigator.platform.toLowerCase().includes('mac');
  const mod = isMac ? e.metaKey : e.ctrlKey;

  const anyModalOpen = !cpModal.classList.contains('hidden')
    || !previewModal.classList.contains('hidden')
    || !confirmModal.classList.contains('hidden')
    || !renameModal.classList.contains('hidden');

  const typing = e.target && (
    e.target.tagName === 'INPUT'
    || e.target.tagName === 'TEXTAREA'
    || e.target.tagName === 'SELECT'
    || e.target.isContentEditable
  );

  if (mod && e.key.toLowerCase() === 'k' && !appView.classList.contains('hidden')) {
    e.preventDefault();
    toggleCommandPalette();
    return;
  }

  if (e.key === '/' && !typing && !anyModalOpen && !appView.classList.contains('hidden')) {
    e.preventDefault();
    focusStashSearch();
    return;
  }

  if (e.key === 'Escape') {
    if (!cpModal.classList.contains('hidden')) { toggleCommandPalette(); return; }
    if (!previewModal.classList.contains('hidden')) { closePreview(); return; }
    if (!confirmModal.classList.contains('hidden')) { closeConfirm(false); return; }
    if (!renameModal.classList.contains('hidden')) { closeRename(null); return; }
    if (document.activeElement === stashSearch && stashSearch.value) {
      stashSearch.value = '';
      state.query = '';
      stashSearchClear.classList.add('hidden');
      stashSearchWrap.classList.remove('has-query');
      applyFilter();
      return;
    }
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible'
      && state.token
      && !appView.classList.contains('hidden')) {
    if (state.expiresAt && Date.now() > state.expiresAt) {
      doLogout('Session expired. Login again.');
      return;
    }
    if (state.listLoaded) loadFiles(false);
  }
});

window.addEventListener('beforeunload', (e) => {
  const active = state.uploadQueue.some((t) => t.status === 'uploading' || t.status === 'queued');
  if (active) {
    e.preventDefault();
    e.returnValue = '';
  }
});

window.addEventListener('DOMContentLoaded', () => {
  try {
    const savedTheme = localStorage.getItem('gv-theme');
    applyTheme(savedTheme === 'matcha' ? 'matcha' : 'default');
    const savedMute = localStorage.getItem('gv-muted');
    applyMute(savedMute === '1');
    const savedSort = localStorage.getItem('gv-sort');
    if (savedSort && sortSelect && Array.from(sortSelect.options).some((o) => o.value === savedSort)) {
      state.sortBy = savedSort;
      sortSelect.value = savedSort;
    }
  } catch (_) {
    applyTheme('default');
    applyMute(false);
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

window.addEventListener('resize', () => {
  const c = $('cursor');
  const f = $('cursor-follower');
  if (window.innerWidth <= 768) {
    if (c) c.style.display = 'none';
    if (f) f.style.display = 'none';
  } else {
    if (c) c.style.display = '';
    if (f) f.style.display = '';
  }
});