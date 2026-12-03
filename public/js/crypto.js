import { $, state, trapFocus, playSound, getFileExtension, openAnimatedModal, closeAnimatedModal } from './api.js';

const MAGIC = new TextEncoder().encode('GVENC1');
const SALT_LEN = 16;
const IV_LEN = 12;
const ITERATIONS = 200000;

let sessionPassphrase = null;
let sessionKeyListener = null;

export function registerSessionKeyListener(fn) {
  sessionKeyListener = fn;
  if (sessionKeyListener) sessionKeyListener(Boolean(sessionPassphrase));
}

export function hasCachedPassphrase() {
  return Boolean(sessionPassphrase);
}

export function getCachedPassphrase() {
  return sessionPassphrase;
}

export function setCachedPassphrase(pass) {
  sessionPassphrase = pass || null;
  if (sessionKeyListener) sessionKeyListener(Boolean(sessionPassphrase));
}

export function clearCachedPassphrase() {
  sessionPassphrase = null;
  if (sessionKeyListener) sessionKeyListener(false);
}

async function deriveKey(passphrase, salt, usages) {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    usages,
  );
}

export async function encryptBuffer(arrayBuffer, passphrase) {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_LEN));
  const iv = crypto.getRandomValues(new Uint8Array(IV_LEN));
  const key = await deriveKey(passphrase, salt, ['encrypt']);
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, arrayBuffer),
  );
  const out = new Uint8Array(MAGIC.length + SALT_LEN + IV_LEN + encrypted.length);
  out.set(MAGIC, 0);
  out.set(salt, MAGIC.length);
  out.set(iv, MAGIC.length + SALT_LEN);
  out.set(encrypted, MAGIC.length + SALT_LEN + IV_LEN);
  return out;
}

export async function decryptBuffer(arrayBuffer, passphrase) {
  const bytes = new Uint8Array(arrayBuffer);
  const headerLen = MAGIC.length + SALT_LEN + IV_LEN;
  if (bytes.length <= headerLen) {
    throw new Error('Invalid encrypted file format');
  }
  for (let i = 0; i < MAGIC.length; i++) {
    if (bytes[i] !== MAGIC[i]) throw new Error('Unrecognized encrypted header');
  }
  const salt = bytes.slice(MAGIC.length, MAGIC.length + SALT_LEN);
  const iv = bytes.slice(MAGIC.length + SALT_LEN, headerLen);
  const ciphertext = bytes.slice(headerLen);
  const key = await deriveKey(passphrase, salt, ['decrypt']);
  try {
    return await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
  } catch (_) {
    throw new Error('Wrong passphrase or corrupted file');
  }
}

export async function encryptFile(file, passphrase) {
  const raw = await file.arrayBuffer();
  const encBytes = await encryptBuffer(raw, passphrase);
  const name = file.name.toLowerCase().endsWith('.gvenc') ? file.name : `${file.name}.gvenc`;
  return new File([encBytes], name, { type: 'application/octet-stream' });
}

export function guessMimeFromName(filename) {
  const ext = getFileExtension(filename || '');
  const map = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
    webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif',
    svg: 'image/svg+xml', pdf: 'application/pdf',
    mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/mp4', ogv: 'video/ogg',
    mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac', m4a: 'audio/mp4', aac: 'audio/aac', opus: 'audio/opus',
    json: 'application/json', html: 'text/html', htm: 'text/html', css: 'text/css',
    js: 'application/javascript', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv',
    zip: 'application/zip',
  };
  return map[ext] || 'application/octet-stream';
}

export async function decryptToBlob(arrayBuffer, originalFilename, passphrase) {
  const plainBuf = await decryptBuffer(arrayBuffer, passphrase);
  const mime = guessMimeFromName(originalFilename);
  return {
    plainBuf,
    blob: new Blob([plainBuf], { type: mime }),
    filename: originalFilename,
    mime,
  };
}

export async function computeSha256Hex(arrayBuffer) {
  const digest = await crypto.subtle.digest('SHA-256', arrayBuffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

let cryptoResolve = null;
let cryptoCleanup = null;
let cryptoMode = 'decrypt';
let cryptoWired = false;

function wireCryptoModal() {
  if (cryptoWired) return;
  cryptoWired = true;

  const modal = $('crypto-modal');
  const passInput = $('crypto-pass-input');
  const confirmInput = $('crypto-confirm-input');
  const rememberCheck = $('crypto-remember-check');
  const errEl = $('crypto-error');
  const toggleBtn = $('crypto-pw-toggle');

  const submit = () => {
    const pass = passInput.value;
    errEl.textContent = '';
    if (!pass || pass.length < 4) {
      errEl.textContent = 'passphrase must be at least 4 characters';
      playSound('delete');
      passInput.focus();
      return;
    }
    if (cryptoMode === 'encrypt' && pass !== confirmInput.value) {
      errEl.textContent = 'passphrases do not match';
      playSound('delete');
      confirmInput.focus();
      return;
    }
    if (rememberCheck && rememberCheck.checked) {
      setCachedPassphrase(pass);
    }
    closeCryptoModal(pass);
  };

  $('crypto-ok').addEventListener('click', submit);
  $('crypto-cancel').addEventListener('click', () => closeCryptoModal(null));
  modal.querySelector('[data-close-crypto]').addEventListener('click', () => closeCryptoModal(null));

  passInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (cryptoMode === 'encrypt') confirmInput.focus();
      else submit();
    }
  });

  confirmInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    }
  });

  toggleBtn.addEventListener('click', () => {
    const isText = passInput.type === 'text';
    passInput.type = isText ? 'password' : 'text';
    confirmInput.type = isText ? 'password' : 'text';
    toggleBtn.setAttribute('aria-pressed', String(!isText));
    playSound('pop');
  });
}

export function closeCryptoModal(result = null, instant = false) {
  if (!cryptoResolve) return;
  const modal = $('crypto-modal');
  closeAnimatedModal(modal, { instant });
  $('crypto-pass-input').value = '';
  $('crypto-confirm-input').value = '';
  $('crypto-pass-input').type = 'password';
  $('crypto-confirm-input').type = 'password';
  $('crypto-pw-toggle').setAttribute('aria-pressed', 'false');
  $('crypto-error').textContent = '';
  if ($('crypto-remember-check')) $('crypto-remember-check').checked = false;
  if (cryptoCleanup) cryptoCleanup();
  cryptoCleanup = null;
  const r = cryptoResolve;
  cryptoResolve = null;
  r(result);
  if (state.lastFocused && document.contains(state.lastFocused)) {
    try { state.lastFocused.focus(); } catch (_) {}
  }
}

export function promptPassphrase({
  mode = 'decrypt',
  title = 'passphrase required',
  desc = 'enter a passphrase to unlock this file.',
  okText = 'continue',
  initialError = '',
  showRemember = true,
} = {}) {
  wireCryptoModal();
  return new Promise((resolve) => {
    cryptoMode = mode;
    const modal = $('crypto-modal');
    state.lastFocused = document.activeElement;
    $('crypto-title').textContent = title;
    $('crypto-desc').textContent = desc;
    $('crypto-ok').textContent = okText;
    $('crypto-error').textContent = initialError || '';
    $('crypto-pass-input').value = '';
    $('crypto-confirm-input').value = '';
    $('crypto-confirm-wrap').classList.toggle('hidden', mode !== 'encrypt');
    const remWrap = $('crypto-remember-wrap');
    if (remWrap) remWrap.classList.toggle('hidden', !showRemember);
    const remCheck = $('crypto-remember-check');
    if (remCheck) remCheck.checked = hasCachedPassphrase();
    openAnimatedModal(modal);
    cryptoResolve = resolve;
    cryptoCleanup = trapFocus(modal);
    setTimeout(() => $('crypto-pass-input').focus(), 60);
  });
}

export async function obtainEncryptPassphrase({
  title = 'encrypt before upload',
  desc = 'set a passphrase. GhostVault never stores it.',
  okText = 'encrypt & upload',
} = {}) {
  const cached = getCachedPassphrase();
  if (cached) return cached;
  return promptPassphrase({ mode: 'encrypt', title, desc, okText, showRemember: true });
}

export async function decryptWithSession(arrayBuffer, realName, {
  title = 'unlock encrypted file',
  desc = '',
  okText = 'unlock',
} = {}) {
  const cached = getCachedPassphrase();
  if (cached) {
    try {
      const plainBuf = await decryptBuffer(arrayBuffer, cached);
      return { plainBuf, passphrase: cached };
    } catch (_) {}
  }

  let errorMsg = '';
  const finalDesc = desc || `enter passphrase to decrypt "${realName}" in your browser.`;

  for (let attempt = 0; attempt < 4; attempt++) {
    const pass = await promptPassphrase({
      mode: 'decrypt',
      title,
      desc: finalDesc,
      okText,
      initialError: errorMsg,
      showRemember: true,
    });
    if (!pass) return null;
    try {
      const plainBuf = await decryptBuffer(arrayBuffer, pass);
      return { plainBuf, passphrase: pass };
    } catch (_) {
      errorMsg = 'wrong passphrase — try again';
      playSound('delete');
    }
  }
  throw new Error('Wrong passphrase or corrupted file');
}