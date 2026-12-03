import {
  $, state, escapeHtml, formatSize, splitKeyPath, displayName,
  getFileCategory, getFileTags, isPinned, trapFocus, playSound,
  openAnimatedModal, closeAnimatedModal,
} from './api.js';

const JUNK_SEGMENTS = new Set([
  'node_modules', '.git', '__pycache__', '.ds_store', 'thumbs.db', 'desktop.ini',
]);

let internalDragKeys = [];

export function setInternalDragKeys(keys) {
  internalDragKeys = Array.isArray(keys) ? keys.filter(Boolean) : [];
}

export function getInternalDragKeys() {
  return internalDragKeys.slice();
}

export function clearInternalDragKeys() {
  internalDragKeys = [];
}

export function isInternalDragActive() {
  return internalDragKeys.length > 0;
}

export function isJunkPath(relPath) {
  const parts = String(relPath || '').replace(/\\/g, '/').split('/').filter(Boolean);
  return parts.some((seg) => JUNK_SEGMENTS.has(seg.toLowerCase()));
}

function readAllDirectoryEntries(reader) {
  return new Promise((resolve, reject) => {
    const out = [];
    const readBatch = () => {
      reader.readEntries((batch) => {
        if (!batch.length) {
          resolve(out);
          return;
        }
        out.push(...batch);
        readBatch();
      }, reject);
    };
    readBatch();
  });
}

function traverseEntry(entry, prefix = '') {
  return new Promise((resolve) => {
    if (entry.isFile) {
      entry.file((file) => {
        const rel = prefix ? `${prefix}/${file.name}` : file.name;
        resolve([{ file, relativePath: rel }]);
      }, () => resolve([]));
      return;
    }
    if (entry.isDirectory) {
      const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
      const reader = entry.createReader();
      readAllDirectoryEntries(reader)
        .then(async (children) => {
          const collected = [];
          for (const child of children) {
            const items = await traverseEntry(child, nextPrefix);
            collected.push(...items);
          }
          resolve(collected);
        })
        .catch(() => resolve([]));
      return;
    }
    resolve([]);
  });
}

export async function extractDroppedEntries(dataTransfer) {
  const items = Array.from(dataTransfer?.items || []);
  const supportsEntry = items.length > 0 && typeof items[0].webkitGetAsEntry === 'function';

  if (supportsEntry) {
    const rawEntries = items.map((it) => it.webkitGetAsEntry()).filter(Boolean);
    const hasDirectory = rawEntries.some((en) => en.isDirectory);
    const collected = [];
    for (const entry of rawEntries) {
      const list = await traverseEntry(entry, '');
      collected.push(...list);
    }
    return { entries: collected, hasDirectory };
  }

  const files = Array.from(dataTransfer?.files || []);
  return {
    entries: files.map((file) => ({ file, relativePath: file.webkitRelativePath || file.name })),
    hasDirectory: files.some((f) => f.webkitRelativePath && f.webkitRelativePath.includes('/')),
  };
}

export function extractInputFolderFiles(fileList) {
  return Array.from(fileList || []).map((file) => ({
    file,
    relativePath: file.webkitRelativePath || file.name,
  }));
}

let choiceResolve = null;
let choiceCleanup = null;
let choiceEntries = [];
let choiceWired = false;

function updateChoiceStats() {
  const skipJunk = $('folder-skip-junk').checked;
  const filtered = skipJunk ? choiceEntries.filter((e) => !isJunkPath(e.relativePath)) : choiceEntries;
  const skipped = choiceEntries.length - filtered.length;
  const totalBytes = filtered.reduce((acc, e) => acc + (e.file.size || 0), 0);
  const topFolders = new Set(
    filtered
      .map((e) => e.relativePath.split('/')[0])
      .filter((seg, _, arr) => seg && arr.length > 0),
  );
  $('folder-choice-summary').textContent =
    `${filtered.length} ${filtered.length === 1 ? 'file' : 'files'} · ${formatSize(totalBytes)}`
    + (topFolders.size === 1 ? ` · ${Array.from(topFolders)[0]}/` : '');
  $('folder-choice-filtered').textContent = skipped > 0
    ? `${skipped} junk ${skipped === 1 ? 'file' : 'files'} will be skipped`
    : 'all files included';
  $('folder-choice-ok').disabled = filtered.length === 0;
}

function wireChoiceModal() {
  if (choiceWired) return;
  choiceWired = true;
  const modal = $('folder-choice-modal');
  $('folder-skip-junk').addEventListener('change', () => {
    playSound('pop');
    updateChoiceStats();
  });
  $('folder-choice-cancel').addEventListener('click', () => closeFolderChoice(null));
  modal.querySelector('[data-close-folder-choice]').addEventListener('click', () => closeFolderChoice(null));
  $('folder-choice-ok').addEventListener('click', () => {
    const skipJunk = $('folder-skip-junk').checked;
    const modeEl = modal.querySelector('input[name="folder-mode"]:checked');
    const mode = modeEl ? modeEl.value : 'keep';
    const filtered = skipJunk ? choiceEntries.filter((e) => !isJunkPath(e.relativePath)) : choiceEntries;
    closeFolderChoice({ mode, entries: filtered });
  });
}

export function closeFolderChoice(result = null, instant = false) {
  if (!choiceResolve) return;
  closeAnimatedModal($('folder-choice-modal'), { instant });
  if (choiceCleanup) choiceCleanup();
  choiceCleanup = null;
  choiceEntries = [];
  const r = choiceResolve;
  choiceResolve = null;
  r(result);
  if (state.lastFocused && document.contains(state.lastFocused)) {
    try { state.lastFocused.focus(); } catch (_) {}
  }
}

export function promptFolderChoice(entries) {
  wireChoiceModal();
  return new Promise((resolve) => {
    choiceEntries = entries;
    state.lastFocused = document.activeElement;
    const modal = $('folder-choice-modal');
    const keepRadio = modal.querySelector('input[name="folder-mode"][value="keep"]');
    if (keepRadio) keepRadio.checked = true;
    $('folder-skip-junk').checked = true;
    updateChoiceStats();
    openAnimatedModal(modal);
    choiceResolve = resolve;
    choiceCleanup = trapFocus(modal);
    setTimeout(() => $('folder-choice-ok').focus(), 60);
  });
}

let newFolderResolve = null;
let newFolderCleanup = null;
let newFolderWired = false;

function wireNewFolderModal() {
  if (newFolderWired) return;
  newFolderWired = true;
  const modal = $('new-folder-modal');
  const input = $('new-folder-input');

  const submit = () => {
    const val = input.value.trim();
    if (!val) {
      input.focus();
      return;
    }
    closeNewFolder(val);
  };

  $('new-folder-ok').addEventListener('click', submit);
  $('new-folder-cancel').addEventListener('click', () => closeNewFolder(null));
  modal.querySelector('[data-close-new-folder]').addEventListener('click', () => closeNewFolder(null));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    }
  });
}

export function closeNewFolder(result = null, instant = false) {
  if (!newFolderResolve) return;
  closeAnimatedModal($('new-folder-modal'), { instant });
  if (newFolderCleanup) newFolderCleanup();
  newFolderCleanup = null;
  const r = newFolderResolve;
  newFolderResolve = null;
  r(result);
  if (state.lastFocused && document.contains(state.lastFocused)) {
    try { state.lastFocused.focus(); } catch (_) {}
  }
}

export function promptNewFolder(parentFolder) {
  wireNewFolderModal();
  return new Promise((resolve) => {
    const modal = $('new-folder-modal');
    const input = $('new-folder-input');
    state.lastFocused = document.activeElement;
    $('new-folder-parent').textContent = parentFolder ? `inside: stash / ${parentFolder}` : 'inside: stash (root)';
    input.value = '';
    openAnimatedModal(modal);
    newFolderResolve = resolve;
    newFolderCleanup = trapFocus(modal);
    setTimeout(() => input.focus(), 60);
  });
}

let moveResolve = null;
let moveCleanup = null;
let selectedMoveTarget = '';
let moveWired = false;

function wireMoveModal() {
  if (moveWired) return;
  moveWired = true;
  const modal = $('move-modal');
  $('move-cancel').addEventListener('click', () => closeMoveModal(null));
  modal.querySelector('[data-close-move]').addEventListener('click', () => closeMoveModal(null));
  $('move-ok').addEventListener('click', () => closeMoveModal(selectedMoveTarget));
}

export function closeMoveModal(result = null, instant = false) {
  if (!moveResolve) return;
  closeAnimatedModal($('move-modal'), { instant });
  if (moveCleanup) moveCleanup();
  moveCleanup = null;
  const r = moveResolve;
  moveResolve = null;
  r(result);
  if (state.lastFocused && document.contains(state.lastFocused)) {
    try { state.lastFocused.focus(); } catch (_) {}
  }
}

export function promptMoveTarget(folders, currentFolder, count) {
  wireMoveModal();
  return new Promise((resolve) => {
    const modal = $('move-modal');
    const listEl = $('move-folder-list');
    state.lastFocused = document.activeElement;
    selectedMoveTarget = currentFolder || '';
    $('move-subtitle').textContent = `moving ${count} ${count === 1 ? 'file' : 'files'}`;

    const options = [{ path: '', label: 'stash / (root)' }].concat(
      folders.map((p) => ({ path: p, label: `stash / ${p}` })),
    );

    listEl.innerHTML = options.map((opt) => `
      <button type="button" class="move-folder-item${opt.path === selectedMoveTarget ? ' active' : ''}" data-path="${escapeHtml(opt.path)}">
        <span>📁</span>
        <span>${escapeHtml(opt.label)}</span>
      </button>
    `).join('');

    listEl.querySelectorAll('.move-folder-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedMoveTarget = btn.dataset.path || '';
        listEl.querySelectorAll('.move-folder-item').forEach((b) => b.classList.toggle('active', b === btn));
        playSound('pop');
      });
    });

    openAnimatedModal(modal);
    moveResolve = resolve;
    moveCleanup = trapFocus(modal);
    setTimeout(() => $('move-ok').focus(), 60);
  });
}

export function sortFileItems(list, mode, floatPinned = true) {
  const arr = list.slice();
  arr.sort((a, b) => {
    if (floatPinned) {
      const pa = isPinned(a.key) ? 1 : 0;
      const pb = isPinned(b.key) ? 1 : 0;
      if (pa !== pb) return pb - pa;
    }
    if (mode === 'date-asc') return String(a.last_modified).localeCompare(String(b.last_modified));
    if (mode === 'name-asc') return displayName(a.key).localeCompare(displayName(b.key), undefined, { sensitivity: 'base' });
    if (mode === 'name-desc') return displayName(b.key).localeCompare(displayName(a.key), undefined, { sensitivity: 'base' });
    if (mode === 'size-desc') return (Number(b.size) || 0) - (Number(a.size) || 0);
    if (mode === 'size-asc') return (Number(a.size) || 0) - (Number(b.size) || 0);
    return String(b.last_modified).localeCompare(String(a.last_modified));
  });
  return arr;
}

export function getFolderViewItems(files, folders, currentFolder, query, filterType, sortBy, activeTag = null) {
  const q = (query || '').toLowerCase().trim();
  const scopePrefix = currentFolder ? `${currentFolder}/` : '';
  const isHashTagQuery = q.startsWith('#') && q.length > 1;
  const isCrossFolderFilter = filterType === 'pinned' || filterType === 'recent' || Boolean(activeTag) || isHashTagQuery;
  const isFiltering = Boolean(q) || filterType !== 'all' || Boolean(activeTag);
  const recentCutoff = Date.now() - 7 * 86400 * 1000;

  if (isFiltering) {
    const tagQuery = isHashTagQuery ? q.slice(1) : '';
    const notesMap = state.meta?.notes || {};

    const matched = files.filter((f) => {
      if (!isCrossFolderFilter && currentFolder && !f.key.startsWith(scopePrefix)) return false;

      if (filterType === 'pinned' && !isPinned(f.key)) return false;
      if (filterType === 'recent') {
        const ts = new Date(f.last_modified).getTime();
        if (!Number.isFinite(ts) || ts < recentCutoff) return false;
      }
      if (filterType !== 'all' && filterType !== 'pinned' && filterType !== 'recent') {
        if (getFileCategory(f.key) !== filterType) return false;
      }

      const fileTags = getFileTags(f.key);
      if (activeTag && !fileTags.includes(activeTag)) return false;

      if (q) {
        if (isHashTagQuery) {
          return fileTags.some((t) => t.includes(tagQuery));
        }
        const name = displayName(f.key).toLowerCase();
        const folder = splitKeyPath(f.key).folder.toLowerCase();
        const note = String(notesMap[f.key] || '').toLowerCase();
        return name.includes(q)
          || folder.includes(q)
          || fileTags.some((t) => t.includes(q))
          || note.includes(q);
      }
      return true;
    });
    return { subfolders: [], files: sortFileItems(matched, sortBy, true) };
  }

  const directFolders = new Map();
  for (const folderPath of folders) {
    if (currentFolder) {
      if (!folderPath.startsWith(scopePrefix)) continue;
      const rest = folderPath.slice(scopePrefix.length);
      if (!rest || rest.includes('/')) continue;
      directFolders.set(folderPath, { path: folderPath, name: rest, fileCount: 0, totalSize: 0 });
    } else {
      if (folderPath.includes('/')) continue;
      directFolders.set(folderPath, { path: folderPath, name: folderPath, fileCount: 0, totalSize: 0 });
    }
  }

  const directFiles = [];
  for (const f of files) {
    const { folder } = splitKeyPath(f.key);
    if (folder === currentFolder) {
      directFiles.push(f);
      continue;
    }
    if (currentFolder && !folder.startsWith(scopePrefix)) continue;
    const relFolder = currentFolder ? folder.slice(scopePrefix.length) : folder;
    const topSeg = relFolder.split('/')[0];
    if (!topSeg) continue;
    const topPath = currentFolder ? `${currentFolder}/${topSeg}` : topSeg;
    if (!directFolders.has(topPath)) {
      directFolders.set(topPath, { path: topPath, name: topSeg, fileCount: 0, totalSize: 0 });
    }
    const info = directFolders.get(topPath);
    info.fileCount++;
    info.totalSize += Number(f.size) || 0;
  }

  const subfolders = Array.from(directFolders.values()).sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
  );

  return { subfolders, files: sortFileItems(directFiles, sortBy, true) };
}

export function renderBreadcrumbs(container, currentFolder, trashMode, onNavigate, onDropToFolder = null) {
  if (!container) return;
  if (trashMode) {
    container.innerHTML = `<button type="button" class="crumb-btn active" data-folder="">🗑️ trash</button>`;
    return;
  }

  const parts = currentFolder ? currentFolder.split('/').filter(Boolean) : [];
  const crumbs = [{ label: 'stash', path: '' }];
  let acc = '';
  for (const seg of parts) {
    acc = acc ? `${acc}/${seg}` : seg;
    crumbs.push({ label: seg, path: acc });
  }

  container.innerHTML = crumbs.map((c, idx) => {
    const isLast = idx === crumbs.length - 1;
    const sep = idx > 0 ? '<span class="crumb-sep">/</span>' : '';
    return `${sep}<button type="button" class="crumb-btn${isLast ? ' active' : ''}" data-folder="${escapeHtml(c.path)}" title="${escapeHtml(c.path || 'stash')}">${escapeHtml(c.label)}</button>`;
  }).join('');

  container.querySelectorAll('.crumb-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.folder || '';
      if (target !== currentFolder) {
        playSound('pop');
        onNavigate(target);
      }
    });

    if (onDropToFolder) {
      btn.addEventListener('dragover', (e) => {
        if (!isInternalDragActive()) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        btn.classList.add('drop-target');
      });
      btn.addEventListener('dragleave', () => {
        btn.classList.remove('drop-target');
      });
      btn.addEventListener('drop', (e) => {
        btn.classList.remove('drop-target');
        if (!isInternalDragActive()) return;
        e.preventDefault();
        e.stopPropagation();
        const keys = getInternalDragKeys();
        clearInternalDragKeys();
        const target = btn.dataset.folder || '';
        if (keys.length) onDropToFolder(keys, target);
      });
    }
  });
}