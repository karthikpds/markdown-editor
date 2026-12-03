// Collapsible folder tree rendered from a FileSystemDirectoryHandle. Subfolders
// are read lazily (only on first expand) and cached, since a directory handle
// offers no change-watching API — a manual refresh clears the cache. Creating
// or copying a file/folder inserts a single new row in place instead of
// re-listing, so sibling folders keep their expand/load state.

import { listDirectoryShallow } from './fileSystem.js';
import { createIcon } from './icons.js';

let activeContainerEl = null;
let currentLeftPath = null;
let currentRightPath = null;

function applyHighlight(btn) {
  const path = btn.dataset.path;
  btn.classList.toggle('active', !!currentLeftPath && path === currentLeftPath);
  btn.classList.toggle('active-right', !!currentRightPath && path === currentRightPath);
}

export function syncActiveFiles({ leftPath = null, rightPath = null } = {}) {
  currentLeftPath = leftPath;
  currentRightPath = rightPath;
  if (!activeContainerEl) return;

  activeContainerEl.querySelectorAll('.tree-file.active').forEach((el) => {
    if (el.dataset.path !== currentLeftPath) el.classList.remove('active');
  });
  activeContainerEl.querySelectorAll('.tree-file.active-right').forEach((el) => {
    if (el.dataset.path !== currentRightPath) el.classList.remove('active-right');
  });

  if (currentLeftPath) {
    const leftBtn = activeContainerEl.querySelector(`.tree-file[data-path="${CSS.escape(currentLeftPath)}"]`);
    if (leftBtn) leftBtn.classList.add('active');
  }
  if (currentRightPath) {
    const rightBtn = activeContainerEl.querySelector(`.tree-file[data-path="${CSS.escape(currentRightPath)}"]`);
    if (rightBtn) rightBtn.classList.add('active-right');
  }
}

export function clearActiveFile() {
  syncActiveFiles({ leftPath: null, rightPath: currentRightPath });
}

// File and folder names come straight from disk and may contain "<", "&", etc.,
// so labels are built from DOM nodes (names as text nodes), never innerHTML.
function span(className, text) {
  const el = document.createElement('span');
  el.className = className;
  el.textContent = text;
  return el;
}

// Inserts a folder wrapper in sorted order among folders (always before file
// rows). Also clears the "(empty)" placeholder if present.
function insertFolderNode(containerEl, newWrapper) {
  const emptyHint = containerEl.querySelector(':scope > p.empty-hint');
  if (emptyHint) emptyHint.remove();

  const existing = Array.from(containerEl.children).find(
    (child) => child.classList.contains('tree-node') && child.dataset.name === newWrapper.dataset.name,
  );
  if (existing) return existing;

  const insertBefore = Array.from(containerEl.children).find((child) => {
    if (!child.classList.contains('tree-node')) return true;
    return child.dataset.name.localeCompare(newWrapper.dataset.name, undefined, { sensitivity: 'base' }) > 0;
  });
  containerEl.insertBefore(newWrapper, insertBefore || null);
  return newWrapper;
}

// Inserts (or, for a same-name overwrite, replaces) a file row in sorted
// order, after all folder rows. Also clears the "(empty)" placeholder.
function insertFileNode(containerEl, newRow) {
  const emptyHint = containerEl.querySelector(':scope > p.empty-hint');
  if (emptyHint) emptyHint.remove();

  const existing = Array.from(containerEl.children).find(
    (child) => child.classList.contains('tree-file-row') && child.dataset.name === newRow.dataset.name,
  );
  if (existing) {
    existing.replaceWith(newRow);
    return;
  }

  const insertBefore = Array.from(containerEl.children).find((child) => {
    if (child.classList.contains('tree-node')) return false;
    return child.dataset.name.localeCompare(newRow.dataset.name, undefined, { sensitivity: 'base' }) > 0;
  });
  containerEl.insertBefore(newRow, insertBefore || null);
}

function makeFolderNode(entry, depth, opts) {
  const wrapper = document.createElement('div');
  wrapper.className = 'tree-node';
  wrapper.dataset.name = entry.name;

  const headerRow = document.createElement('div');
  headerRow.className = 'tree-folder-row';

  const btn = document.createElement('button');
  btn.className = 'tree-folder';
  btn.style.paddingLeft = `${6 + depth * 14}px`;
  btn.append(span('chevron', '▸'), span('tree-icon', '📁'), ` ${entry.name}`);

  headerRow.appendChild(btn);

  const childrenEl = document.createElement('div');
  childrenEl.className = 'tree-children hidden';

  let loaded = false;
  let expanded = false;

  async function ensureLoaded() {
    if (loaded) return;
    loaded = true;
    const entries = await listDirectoryShallow(entry.handle);
    const withPaths = entries.map((e) => ({ ...e, path: `${entry.path}/${e.name}` }));
    renderEntries(childrenEl, withPaths, depth + 1, opts, entry.handle);
  }

  function setExpanded(value) {
    expanded = value;
    btn.querySelector('.chevron').textContent = expanded ? '▾' : '▸';
    childrenEl.classList.toggle('hidden', !expanded);
  }

  // No write-back in compatibility mode, so hide create-file / create-folder buttons.
  if (!opts.readOnly) {
    const addFileBtn = document.createElement('button');
    addFileBtn.className = 'icon-btn tree-action tree-add-file';
    addFileBtn.appendChild(createIcon('new-file'));
    addFileBtn.title = `New file in "${entry.name}"`;
    addFileBtn.setAttribute('aria-label', `New file in ${entry.name}`);
    addFileBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const wasLoaded = loaded;
      const result = await opts.onCreateFile(entry.handle, entry.path);
      if (!result) return;
      if (!expanded) setExpanded(true);
      if (wasLoaded) {
        const newRow = makeFileNode(
          { type: 'file', name: result.name, handle: result.handle, path: result.path },
          depth + 1, opts, childrenEl, entry.handle,
        );
        insertFileNode(childrenEl, newRow);
      } else {
        await ensureLoaded();
      }
      syncActiveFiles({ leftPath: result.path, rightPath: currentRightPath });
    });
    headerRow.appendChild(addFileBtn);

    const addFolderBtn = document.createElement('button');
    addFolderBtn.className = 'icon-btn tree-action tree-add-folder';
    addFolderBtn.appendChild(createIcon('new-folder'));
    addFolderBtn.title = `New folder in "${entry.name}"`;
    addFolderBtn.setAttribute('aria-label', `New folder in ${entry.name}`);
    addFolderBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const wasLoaded = loaded;
      const result = await opts.onCreateFolder(entry.handle, entry.path);
      if (!result) return;
      if (!expanded) setExpanded(true);
      if (wasLoaded) {
        const newWrapper = makeFolderNode(
          { type: 'folder', name: result.name, handle: result.handle, path: result.path },
          depth + 1, opts,
        );
        insertFolderNode(childrenEl, newWrapper);
      } else {
        await ensureLoaded();
      }
    });
    headerRow.appendChild(addFolderBtn);
  }

  btn.addEventListener('click', async () => {
    setExpanded(!expanded);
    if (expanded) await ensureLoaded();
  });

  wrapper.appendChild(headerRow);
  wrapper.appendChild(childrenEl);
  return wrapper;
}

function makeFileNode(entry, depth, opts, containerEl, parentDirHandle) {
  const row = document.createElement('div');
  row.className = 'tree-file-row';
  row.dataset.name = entry.name;

  const btn = document.createElement('button');
  btn.className = 'tree-file';
  btn.style.paddingLeft = `${6 + depth * 14}px`;
  btn.append(span('tree-icon', '📄'), ` ${entry.name}`);
  btn.dataset.path = entry.path;
  applyHighlight(btn);

  btn.addEventListener('click', () => {
    opts.onFileClick(entry.handle, { path: entry.path, isFromTree: true });
  });

  row.appendChild(btn);

  // Open in right split view (read-only safe, so available in compat mode too).
  if (opts.onOpenSplit) {
    const splitBtn = document.createElement('button');
    splitBtn.className = 'icon-btn tree-action tree-split-file';
    splitBtn.appendChild(createIcon('split-right'));
    splitBtn.title = `Open "${entry.name}" in split view (right pane)`;
    splitBtn.setAttribute('aria-label', `Open ${entry.name} in split view`);
    splitBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      opts.onOpenSplit(entry.handle, { path: entry.path, isFromTree: true });
    });
    row.appendChild(splitBtn);
  }

  // No write-back in compatibility mode, so there is nowhere to copy to.
  if (!opts.readOnly) {
    const copyBtn = document.createElement('button');
    copyBtn.className = 'icon-btn tree-action tree-copy-file';
    copyBtn.textContent = '⧉';
    copyBtn.title = `Copy "${entry.name}"`;
    copyBtn.setAttribute('aria-label', `Copy ${entry.name}`);
    copyBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const result = await opts.onCopyFile(entry.handle, parentDirHandle, entry.path);
      if (!result) return;
      const newRow = makeFileNode(
        { type: 'file', name: result.name, handle: result.handle, path: result.path },
        depth, opts, containerEl, parentDirHandle,
      );
      insertFileNode(containerEl, newRow);
      syncActiveFiles({ leftPath: result.path, rightPath: currentRightPath });
    });
    row.appendChild(copyBtn);
  }

  return row;
}

function renderEntries(containerEl, entries, depth, opts, parentDirHandle) {
  containerEl.innerHTML = '';
  if (entries.length === 0) {
    const p = document.createElement('p');
    p.className = 'empty-hint';
    p.textContent = '(empty)';
    containerEl.appendChild(p);
    return;
  }
  for (const entry of entries) {
    if (entry.type === 'folder') {
      containerEl.appendChild(makeFolderNode(entry, depth, opts));
    } else {
      containerEl.appendChild(makeFileNode(entry, depth, opts, containerEl, parentDirHandle));
    }
  }
}

export async function renderFileTree(containerEl, rootDirHandle, opts) {
  activeContainerEl = containerEl;
  containerEl.innerHTML = '';
  const entries = await listDirectoryShallow(rootDirHandle);
  const withPaths = entries.map((e) => ({ ...e, path: e.name }));
  renderEntries(containerEl, withPaths, 0, opts, rootDirHandle);

  return {
    insertRootFile({ name, handle, path }) {
      const newRow = makeFileNode(
        { type: 'file', name, handle, path },
        0, opts, containerEl, rootDirHandle,
      );
      insertFileNode(containerEl, newRow);
      syncActiveFiles({ leftPath: path, rightPath: currentRightPath });
    },
    insertRootFolder({ name, handle, path }) {
      const newWrapper = makeFolderNode(
        { type: 'folder', name, handle, path },
        0, opts,
      );
      insertFolderNode(containerEl, newWrapper);
    },
  };
}
