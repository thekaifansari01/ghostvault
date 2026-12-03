export const API = '/api';
export const MAX_FILE_SIZE = 500 * 1024 * 1024;
export const MAX_ENCRYPT_SIZE = 100 * 1024 * 1024;
export const MAX_TOTAL_FILES = 2000;
export const STORAGE_QUOTA_BYTES = 10 * 1024 * 1024 * 1024;

export const ICON_COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
export const ICON_CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M20 6 9 17l-5-5"/></svg>';
export const ICON_X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><path d="M18 6 6 18M6 6l12 12"/></svg>';
export const ICON_DL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="15" height="15"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/></svg>';

export const $ = (id) => document.getElementById(id);

export const state = {
  token: null,
  expiresAt: 0,
  tokenTimer: null,
  refreshTimer: null,
  refreshing: null,
  lastActivity: Date.now(),
  files: [],
  folders: [],
  trash: [],
  trashSize: 0,
  versionsSize: 0,
  meta: {
    pinned: [],
    tags: {},
    notes: {},
    shares: [],
    public_assets: [],
    activity: [],
  },
  filteredFiles: [],
  visibleFolders: [],
  selectedKeys: new Set(),
  busyKeys: new Set(),
  currentFolder: '',
  trashMode: false,
  filterType: 'all',
  activeTag: null,
  viewMode: 'list',
  query: '',
  sortBy: 'date-desc',
  listLoaded: false,
  lastListFetch: 0,
  kbIndex: -1,
  lastFocused: null,
  activeUploads: 0,
  uploadQueue: [],
  dockHideTimer: null,
  loadingFiles: false,
  theme: 'default',
  muted: false,
  cpActiveIndex: 0,
  cpMatches: [],
  locked: false,
  unlockEmail: '',
  resendCooldown: 0,
  resendTimer: null,
  thumbCache: new Map(),
};

let logoutHandler = null;
let activityCheckHandler = null;

export function registerLogoutHandler(fn) {
  logoutHandler = fn;
}

export function registerActiveTransferCheck(fn) {
  activityCheckHandler = fn;
}

export function recordUserActivity() {
  state.lastActivity = Date.now();
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

export function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

export function relativeTime(ts) {
  const now = Date.now();
  const then = typeof ts === 'number' ? ts * 1000 : new Date(ts).getTime();
  if (!Number.isFinite(then)) return '';
  const diff = Math.floor((now - then) / 1000);
  if (diff < 10) return 'just now';
  if (diff < 60) return diff + 's ago';
  if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
  if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
  if (diff < 604800) return Math.floor(diff / 86400) + 'd ago';
  return new Date(then).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function splitKeyPath(key) {
  if (!key) return { folder: '', leaf: '' };
  const idx = key.lastIndexOf('/');
  if (idx === -1) return { folder: '', leaf: key };
  return { folder: key.slice(0, idx), leaf: key.slice(idx + 1) };
}

const UUID_PREFIX_RE = /^[0-9a-f]{8}_(.+)$/;

export function displayName(key) {
  if (!key) return '';
  const { leaf } = splitKeyPath(key);
  const m = UUID_PREFIX_RE.exec(leaf);
  return m ? m[1] : leaf;
}

export function isEncryptedKey(key) {
  return displayName(key).toLowerCase().endsWith('.gvenc');
}

export function baseDisplayName(key) {
  const name = displayName(key);
  return name.toLowerCase().endsWith('.gvenc') ? name.slice(0, -6) : name;
}

export function getFileExtension(keyOrName) {
  const name = keyOrName.includes('/') || UUID_PREFIX_RE.test(keyOrName)
    ? baseDisplayName(keyOrName)
    : (keyOrName.toLowerCase().endsWith('.gvenc') ? keyOrName.slice(0, -6) : keyOrName);
  const idx = name.lastIndexOf('.');
  return idx > 0 ? name.slice(idx + 1).toLowerCase() : '';
}

export function encodeKeyPath(key) {
  return String(key).split('/').map((seg) => encodeURIComponent(seg)).join('/');
}

export function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

export function uid() {
  return 'u_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

const FILE_META = {
  image: { icon: '🖼️', cls: 'file-icon-image', exts: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif', 'heic'] },
  video: { icon: '🎬', cls: 'file-icon-video', exts: ['mp4', 'webm', 'mov', 'avi', 'mkv', 'm4v', 'ogv'] },
  audio: { icon: '🎵', cls: 'file-icon-audio', exts: ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'opus'] },
  code: { icon: '💻', cls: 'file-icon-code', exts: ['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'py', 'html', 'htm', 'css', 'scss', 'sass', 'less', 'json', 'jsonl', 'ndjson', 'xml', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env', 'go', 'rs', 'java', 'c', 'h', 'cpp', 'hpp', 'cc', 'cs', 'rb', 'php', 'sh', 'bash', 'zsh', 'fish', 'sql', 'lua', 'r', 'pl', 'kt', 'swift', 'dart', 'vue', 'svelte', 'astro', 'prisma', 'graphql', 'proto', 'tf', 'nix', 'zig', 'diff', 'patch'] },
  pdf: { icon: '📕', cls: 'file-icon-pdf', exts: ['pdf'] },
  archive: { icon: '📦', cls: 'file-icon-archive', exts: ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz'] },
  data: { icon: '📊', cls: 'file-icon-data', exts: ['xls', 'xlsx', 'csv', 'tsv', 'ppt', 'pptx', 'ods', 'numbers'] },
  doc: { icon: '📝', cls: 'file-icon-doc', exts: ['doc', 'docx', 'txt', 'md', 'markdown', 'mdx', 'rtf', 'odt', 'pages', 'log', 'srt', 'vtt'] },
};

export function getFileMeta(name) {
  if (!name) return { icon: '📄', cls: '', type: 'other' };
  const encrypted = name.toLowerCase().endsWith('.gvenc');
  const clean = encrypted ? name.slice(0, -6) : name;
  const ext = clean.includes('.') ? clean.split('.').pop().toLowerCase() : '';
  for (const [type, val] of Object.entries(FILE_META)) {
    if (val.exts.includes(ext)) {
      return { icon: encrypted ? '🔒' : val.icon, cls: encrypted ? 'file-icon-encrypted' : val.cls, type };
    }
  }
  return { icon: encrypted ? '🔒' : '📄', cls: encrypted ? 'file-icon-encrypted' : '', type: 'other' };
}

export function getFileCategory(key) {
  if (isEncryptedKey(key)) return 'encrypted';
  const meta = getFileMeta(displayName(key));
  if (meta.type === 'image') return 'image';
  if (meta.type === 'code') return 'code';
  if (meta.type === 'doc' || meta.type === 'pdf' || meta.type === 'data') return 'doc';
  if (meta.type === 'video' || meta.type === 'audio') return 'media';
  return 'other';
}

export function isPinned(key) {
  return Boolean(key && Array.isArray(state.meta?.pinned) && state.meta.pinned.includes(key));
}

export function getPublicAsset(key) {
  if (!key || !Array.isArray(state.meta?.public_assets)) return null;
  return state.meta.public_assets.find((a) => a.key === key) || null;
}

export function isPublicAsset(key) {
  return Boolean(getPublicAsset(key));
}

export function getFileTags(key) {
  if (!key || !state.meta?.tags) return [];
  const list = state.meta.tags[key];
  return Array.isArray(list) ? list : [];
}

export function getAllUniqueTags() {
  const counts = new Map();
  const tagsMap = state.meta?.tags || {};
  for (const list of Object.values(tagsMap)) {
    if (!Array.isArray(list)) continue;
    for (const tag of list) {
      counts.set(tag, (counts.get(tag) || 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([tag, count]) => ({ tag, count }));
}

export function formatFullDate(ts) {
  const d = typeof ts === 'number' ? new Date(ts * 1000) : new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

let audioCtx = null;

export function playSound(type) {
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

export function applyMute(muted) {
  state.muted = Boolean(muted);
  const soundBtn = $('sound-btn');
  if (soundBtn) {
    soundBtn.classList.toggle('muted', state.muted);
    soundBtn.setAttribute('aria-pressed', String(state.muted));
    soundBtn.setAttribute('title', state.muted ? 'unmute sound' : 'mute sound');
  }
  try { localStorage.setItem('gv-muted', state.muted ? '1' : '0'); } catch (_) {}
}

export function toggleSound() {
  applyMute(!state.muted);
  if (!state.muted) playSound('pop');
  showToast(state.muted ? 'sound muted 🔇' : 'sound on 🔊', 'info');
}

export function triggerHaptic() {
  try { if (navigator.vibrate) navigator.vibrate(40); } catch (_) {}
}

const TOAST_ICONS = { success: '✅', error: '⚠️', info: 'ℹ️', warning: '⚡' };

export function showToast(message, type = 'info', duration = 3400) {
  const toastContainer = $('toast-container');
  if (!message || !toastContainer) return;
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

export function trapFocus(container) {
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

export async function copyTextToClipboard(text) {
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

const loadedScripts = new Map();

export function loadScript(url) {
  if (loadedScripts.has(url)) return loadedScripts.get(url);
  const p = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${url}"]`);
    if (existing && existing.dataset.loaded === '1') {
      resolve();
      return;
    }
    const s = document.createElement('script');
    s.src = url;
    s.async = true;
    s.onload = () => {
      s.dataset.loaded = '1';
      resolve();
    };
    s.onerror = () => {
      loadedScripts.delete(url);
      reject(new Error('Failed to load preview engine'));
    };
    document.head.appendChild(s);
  });
  loadedScripts.set(url, p);
  return p;
}

const modalCloseTimers = new WeakMap();
const scrambleFrames = new WeakMap();
const countFrames = new WeakMap();
const revealTimers = new WeakMap();
let dockGlowTimer = null;

export function isModalOpen(modal) {
  return Boolean(modal && !modal.classList.contains('hidden') && !modal.classList.contains('closing'));
}

export function openAnimatedModal(modal) {
  if (!modal) return;
  const prev = modalCloseTimers.get(modal);
  if (prev) {
    clearTimeout(prev);
    modalCloseTimers.delete(modal);
  }
  modal.classList.remove('closing', 'hidden');
}

export function closeAnimatedModal(modal, { instant = false, onClosed = null } = {}) {
  if (!modal) {
    if (onClosed) onClosed();
    return;
  }
  const prev = modalCloseTimers.get(modal);
  if (prev) {
    clearTimeout(prev);
    modalCloseTimers.delete(modal);
  }
  if (modal.classList.contains('hidden')) {
    modal.classList.remove('closing');
    if (onClosed) onClosed();
    return;
  }
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (instant || reduced) {
    modal.classList.remove('closing');
    modal.classList.add('hidden');
    if (onClosed) onClosed();
    return;
  }
  modal.classList.add('closing');
  const timer = setTimeout(() => {
    modalCloseTimers.delete(modal);
    modal.classList.remove('closing');
    modal.classList.add('hidden');
    if (onClosed) onClosed();
  }, 210);
  modalCloseTimers.set(modal, timer);
}

export function syncSlidingIndicator(container, activeSelector) {
  if (!container) return;
  const active = container.querySelector(activeSelector);
  let pill = container.querySelector(':scope > .sliding-indicator');
  if (!active || active.classList.contains('hidden') || active.offsetWidth === 0) {
    if (pill) pill.style.opacity = '0';
    return;
  }
  if (!pill) {
    pill = document.createElement('span');
    pill.className = 'sliding-indicator';
    pill.setAttribute('aria-hidden', 'true');
    container.prepend(pill);
  }
  pill.style.width = `${active.offsetWidth}px`;
  pill.style.height = `${active.offsetHeight}px`;
  pill.style.transform = `translate3d(${active.offsetLeft}px, ${active.offsetTop}px, 0)`;
  pill.style.opacity = '1';
}

export function scrambleText(el, targetText, duration = 260) {
  if (!el) return;
  const prev = scrambleFrames.get(el);
  if (prev) {
    cancelAnimationFrame(prev);
    scrambleFrames.delete(el);
  }
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced || !targetText) {
    el.textContent = targetText;
    return;
  }
  const glyphs = '01ABCDEFXZ#@*';
  const start = performance.now();
  const len = targetText.length;

  const tick = (now) => {
    const progress = Math.min(1, (now - start) / duration);
    const revealed = Math.floor(progress * len);
    let out = '';
    for (let i = 0; i < len; i++) {
      const ch = targetText[i];
      if (i < revealed || ch === ' ' || ch === '·' || ch === '—') {
        out += ch;
      } else {
        out += glyphs[(i * 7 + Math.floor(now / 32)) % glyphs.length];
      }
    }
    el.textContent = out;
    if (progress < 1) {
      scrambleFrames.set(el, requestAnimationFrame(tick));
    } else {
      scrambleFrames.delete(el);
      el.textContent = targetText;
    }
  };

  scrambleFrames.set(el, requestAnimationFrame(tick));
}

export function triggerFrostedReveal(el) {
  if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const prev = revealTimers.get(el);
  if (prev) clearTimeout(prev);
  el.classList.remove('frosted-reveal');
  void el.offsetWidth;
  el.classList.add('frosted-reveal');
  const timer = setTimeout(() => {
    el.classList.remove('frosted-reveal');
    revealTimers.delete(el);
  }, 480);
  revealTimers.set(el, timer);
}

export function triggerDockComplete() {
  const dock = $('upload-queue');
  if (!dock || dock.classList.contains('hidden') || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (dockGlowTimer) clearTimeout(dockGlowTimer);
  dock.classList.remove('dock-complete-glow');
  void dock.offsetWidth;
  dock.classList.add('dock-complete-glow');
  dockGlowTimer = setTimeout(() => {
    dock.classList.remove('dock-complete-glow');
    dockGlowTimer = null;
  }, 950);
}

export function animateStatNumber(el, targetValue) {
  if (!el) return;
  const prev = countFrames.get(el);
  if (prev) {
    cancelAnimationFrame(prev);
    countFrames.delete(el);
  }
  const target = Number(targetValue);
  const current = parseInt(el.textContent, 10);
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!Number.isFinite(target) || !Number.isFinite(current) || current === target || reduced) {
    el.textContent = String(targetValue);
    return;
  }
  const start = performance.now();
  const duration = 380;
  el.classList.add('bump');

  const tick = (now) => {
    const t = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - t, 3);
    el.textContent = String(Math.round(current + (target - current) * eased));
    if (t < 1) {
      countFrames.set(el, requestAnimationFrame(tick));
    } else {
      countFrames.delete(el);
      el.textContent = String(target);
      setTimeout(() => el.classList.remove('bump'), 180);
    }
  };

  countFrames.set(el, requestAnimationFrame(tick));
}

let confirmResolve = null;
let confirmCleanup = null;

export function showConfirm({ title, message, okText = 'delete', icon = '🗑️', danger = true }) {
  return new Promise((resolve) => {
    const modal = $('confirm-modal');
    state.lastFocused = document.activeElement;
    $('confirm-title').textContent = title;
    $('confirm-message').textContent = message;
    const okBtn = $('confirm-ok');
    okBtn.textContent = okText;
    $('confirm-icon').textContent = icon;
    okBtn.className = danger ? 'btn-danger cursor-magnetic' : 'btn-accent cursor-magnetic';
    openAnimatedModal(modal);
    confirmResolve = resolve;
    confirmCleanup = trapFocus(modal);
    setTimeout(() => okBtn.focus(), 60);
  });
}

export function closeConfirm(result, instant = false) {
  if (!confirmResolve) return;
  closeAnimatedModal($('confirm-modal'), { instant });
  if (confirmCleanup) confirmCleanup();
  confirmCleanup = null;
  const r = confirmResolve;
  confirmResolve = null;
  r(result);
  if (state.lastFocused && document.contains(state.lastFocused)) {
    try { state.lastFocused.focus(); } catch (_) {}
  }
}

let renameResolve = null;
let renameCleanup = null;

export function showRename(currentName, title = 'rename file') {
  return new Promise((resolve) => {
    const modal = $('rename-modal');
    const input = $('rename-input');
    state.lastFocused = document.activeElement;
    $('rename-title').textContent = title;
    $('rename-subtitle').textContent = `currently: ${currentName}`;
    input.value = currentName;
    openAnimatedModal(modal);
    renameResolve = resolve;
    renameCleanup = trapFocus(modal);

    setTimeout(() => {
      input.focus();
      const dotIdx = currentName.lastIndexOf('.');
      if (dotIdx > 0 && title === 'rename file') input.setSelectionRange(0, dotIdx);
      else input.select();
    }, 60);
  });
}

export function closeRename(result, instant = false) {
  if (!renameResolve) return;
  closeAnimatedModal($('rename-modal'), { instant });
  if (renameCleanup) renameCleanup();
  renameCleanup = null;
  const r = renameResolve;
  renameResolve = null;
  r(result);
  if (state.lastFocused && document.contains(state.lastFocused)) {
    try { state.lastFocused.focus(); } catch (_) {}
  }
}

export function clearAuthSession() {
  state.token = null;
  state.expiresAt = 0;
  state.refreshing = null;
  if (state.tokenTimer) {
    clearTimeout(state.tokenTimer);
    state.tokenTimer = null;
  }
  if (state.refreshTimer) {
    clearTimeout(state.refreshTimer);
    state.refreshTimer = null;
  }
}

export function setAuthSession(token, expiresIn) {
  state.token = token;
  const ttl = Number(expiresIn) > 0 ? Number(expiresIn) : 900;
  state.expiresAt = Date.now() + ttl * 1000;

  if (state.tokenTimer) clearTimeout(state.tokenTimer);
  if (state.refreshTimer) clearTimeout(state.refreshTimer);

  const refreshDelay = Math.max(15000, (ttl - 120) * 1000);
  state.refreshTimer = setTimeout(() => {
    const recentlyActive = Date.now() - state.lastActivity < 12 * 60 * 1000;
    const busy = activityCheckHandler ? activityCheckHandler() : false;
    if (state.token && (recentlyActive || busy || document.visibilityState === 'visible')) {
      ensureFreshToken(true).catch(() => {});
    }
  }, refreshDelay);

  state.tokenTimer = setTimeout(() => {
    if (logoutHandler) logoutHandler('Session expired. Login again.');
  }, ttl * 1000);
}

export async function ensureFreshToken(force = false) {
  if (!state.token) return false;
  const remaining = state.expiresAt - Date.now();
  if (!force && remaining > 150000) return true;
  if (state.refreshing) return state.refreshing;

  state.refreshing = (async () => {
    try {
      const res = await fetch(`${API}/auth/refresh`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${state.token}`,
        },
      });
      if (!res.ok) {
        if (res.status === 401 && logoutHandler) {
          logoutHandler('Session expired. Login again.');
        }
        return false;
      }
      const data = await res.json();
      if (data && data.token) {
        setAuthSession(data.token, data.expires_in);
        return true;
      }
      return false;
    } catch (_) {
      return false;
    } finally {
      state.refreshing = null;
    }
  })();

  return state.refreshing;
}

export async function api(path, options = {}) {
  if (!state.token) throw new Error('Not authenticated');
  recordUserActivity();

  if (state.expiresAt - Date.now() < 120000 && path !== '/auth/refresh') {
    await ensureFreshToken(true);
    if (!state.token) throw new Error('Unauthorized');
  }

  const res = await fetch(`${API}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${state.token}`,
      ...(options.headers || {}),
    },
  });

  if (res.status === 401) {
    if (logoutHandler) logoutHandler('Session expired. Login again.');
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