import { $, state, trapFocus, playSound } from './api.js';

const MAGIC = new TextEncoder().encode('GVENC1');
const SALT_LEN = 16;
const IV_LEN = 12;
const ITERATIONS = 200000;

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

export function closeCryptoModal(result = null) {
  if (!cryptoResolve) return;
  const modal = $('crypto-modal');
  modal.classList.add('hidden');
  $('crypto-pass-input').value = '';
  $('crypto-confirm-input').value = '';
  $('crypto-pass-input').type = 'password';
  $('crypto-confirm-input').type = 'password';
  $('crypto-pw-toggle').setAttribute('aria-pressed', 'false');
  $('crypto-error').textContent = '';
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
} = {}) {
  wireCryptoModal();
  return new Promise((resolve) => {
    cryptoMode = mode;
    const modal = $('crypto-modal');
    state.lastFocused = document.activeElement;
    $('crypto-title').textContent = title;
    $('crypto-desc').textContent = desc;
    $('crypto-ok').textContent = okText;
    $('crypto-error').textContent = '';
    $('crypto-pass-input').value = '';
    $('crypto-confirm-input').value = '';
    $('crypto-confirm-wrap').classList.toggle('hidden', mode !== 'encrypt');
    modal.classList.remove('hidden');
    cryptoResolve = resolve;
    cryptoCleanup = trapFocus(modal);
    setTimeout(() => $('crypto-pass-input').focus(), 60);
  });
}