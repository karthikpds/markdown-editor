import {
  isFileSystemAccessSupported, pickAndOpenFile, readFile, pickDirectory,
  queryDirPermission, requestDirPermission, saveFile,
  saveDirectoryHandle, loadDirectoryHandle,
  addRecentFolder, getRecentFolders, removeRecentFolder,
  fileExistsInDir, createFileInDir, dirExistsInDir, createDirInDir,
} from './fileSystem.js';
import { renderMarkdownWithHeadings, extractHeadings } from './markdown.js';
import { isPlainTextName, isSupportedName } from './fileTypes.js';
import { initEditor } from './editor.js';
import { buildToolbar } from './toolbar.js';
import { initSearch } from './search.js';
import { renderToc, scrollToHeading } from './toc.js';
import { renderFileTree, syncActiveFiles } from './fileTree.js';
import { renderRecentFolders } from './recentFolders.js';
import { initTheme } from './theme.js';
import { initSidebar } from './sidebar.js';
import { renderMermaidDiagrams } from './mermaid.js';
import { createIcon } from './icons.js';
import {
  isVirtualHandle, isVirtualFileHandle,
  pickFallbackFile, pickFallbackDirectory, supportsDirectoryInput,
} from './fallbackFs.js';

const unsupportedBanner = document.getElementById('unsupported-banner');
const btnOpenFile = document.getElementById('btn-open-file');
const btnOpenFolder = document.getElementById('btn-open-folder');
const btnReconnect = document.getElementById('btn-reconnect');
const btnNewFile = document.getElementById('btn-new-file');
const btnNewFolder = document.getElementById('btn-new-folder');
const btnRefreshTree = document.getElementById('btn-refresh-tree');
const btnToggleSplit = document.getElementById('btn-toggle-split');
const btnToggleTheme = document.getElementById('btn-toggle-theme');
const btnSave = document.getElementById('btn-save');
const btnToggleMode = document.getElementById('btn-toggle-mode');
const btnSidebarToggle = document.getElementById('btn-sidebar-toggle');
const btnSidebarCollapse = document.getElementById('btn-sidebar-collapse');
const appBodyEl = document.getElementById('app-body');
const sidebarEl = document.getElementById('sidebar');
const sidebarResizerEl = document.getElementById('sidebar-resizer');
const fileTreeEl = document.getElementById('file-tree');
const recentFoldersEl = document.getElementById('recent-folders-list');
const tocContainerEl = document.getElementById('toc-container');
const splitContainerEl = document.getElementById('doc-split-container');
const splitResizerEl = document.getElementById('split-resizer');
const toastContainer = document.getElementById('toast-container');

function createPaneState(id, rootEl) {
  return {
    id,
    rootEl,
    headerEl: rootEl.querySelector('.pane-header'),
    titleEl: rootEl.querySelector('.pane-title'),
    dirtyEl: rootEl.querySelector('.pane-dirty'),
    modeBadgeEl: rootEl.querySelector('.pane-mode-badge'),
    toolbarEl: rootEl.querySelector('.format-toolbar'),
    textareaEl: rootEl.querySelector('.editor-input'),
    previewPaneEl: rootEl.querySelector('.preview-pane'),
    previewContentEl: rootEl.querySelector('.preview-content'),
    openRightBtn: rootEl.querySelector('.pane-open-right-btn'),
    closeBtn: rootEl.querySelector('.pane-close-btn'),
    fileHandle: null,
    fileName: null,
    filePath: null,
    isFromTree: false,
    isDirty: false,
    mode: 'view', // 'view' | 'edit'
    previewSplit: false,
    headings: [],
    previewStale: false,
    renderGen: 0,
    editorApi: null,
  };
}

const panes = {
  left: createPaneState('left', document.getElementById('pane-left')),
  right: createPaneState('right', document.getElementById('pane-right')),
};

const state = {
  rootDirHandle: null,
  rootDirName: null,
  rootConnected: false,
  activePaneId: 'left',
  rightOpen: false,
  confirmedOverwriteHandles: new Set(),
  activeRecentFolderId: null,
  // True when the File System Access API is unavailable (Firefox, Safari):
  // files open read-only from disk and Save downloads a copy.
  compatMode: false,
};

let searchApi = null;
let treeApi = null;

function activePane() {
  return panes[state.activePaneId];
}

function showToast(message, isError = false) {
  const el = document.createElement('div');
  el.className = `toast${isError ? ' error' : ''}`;
  el.textContent = message;
  toastContainer.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

function updateFolderActionButtons() {
  const hideWriteActions = state.compatMode;
  btnNewFile.classList.toggle('hidden', hideWriteActions);
  btnNewFolder.classList.toggle('hidden', hideWriteActions);
  btnRefreshTree.classList.toggle('hidden', hideWriteActions || !state.rootConnected);

  if (hideWriteActions) return;

  const canCreate = state.rootConnected && !!state.rootDirHandle;
  btnNewFile.disabled = !canCreate;
  btnNewFolder.disabled = !canCreate;
  btnNewFile.title = canCreate
    ? `New file in "${state.rootDirName}"`
    : 'Open a folder first to create a file';
  btnNewFolder.title = canCreate
    ? `New folder in "${state.rootDirName}"`
    : 'Open a folder first to create a folder';
}

function updateHeaderButtons() {
  const pane = activePane();
  const hasFile = !!pane.fileHandle;
  btnSave.disabled = !hasFile;
  if (hasFile) {
    btnSave.title = state.compatMode
      ? `Download a copy of "${pane.fileName}" (Ctrl/Cmd+S)`
      : `Save "${pane.fileName}" (Ctrl/Cmd+S)`;
  } else {
    btnSave.title = state.compatMode ? 'Download a copy (Ctrl/Cmd+S)' : 'Save (Ctrl/Cmd+S)';
  }
  btnToggleMode.disabled = !hasFile;
  btnToggleMode.textContent = pane.mode === 'edit' ? 'View' : 'Edit';
  btnToggleSplit.disabled = !(hasFile && pane.mode === 'edit' && !isPlainTextName(pane.fileName));
  btnToggleSplit.setAttribute('aria-pressed', String(pane.previewSplit));

  const titlePane = hasFile ? pane : (state.rightOpen && panes.right.fileHandle ? panes.right : null);
  document.title = titlePane
    ? `${titlePane.isDirty ? '● ' : ''}${titlePane.fileName} — Markdown Editor`
    : 'Markdown Editor';
}

function updatePaneUi(pane) {
  pane.rootEl.classList.remove('mode-view', 'mode-edit-solo', 'mode-edit-split');
  if (pane.mode === 'view') {
    pane.rootEl.classList.add('mode-view');
    pane.toolbarEl.classList.add('hidden');
    pane.modeBadgeEl.classList.add('hidden');
  } else {
    pane.rootEl.classList.add(pane.previewSplit ? 'mode-edit-split' : 'mode-edit-solo');
    // Markdown formatting would corrupt a CSV or log file.
    pane.toolbarEl.classList.toggle('hidden', isPlainTextName(pane.fileName));
    pane.modeBadgeEl.classList.remove('hidden');
  }

  const showHeader = pane.id === 'right' ? state.rightOpen : (!!pane.fileHandle || state.rightOpen);
  pane.headerEl.classList.toggle('hidden', !showHeader);
  pane.titleEl.textContent = pane.fileName || 'No file open';
  pane.titleEl.title = pane.filePath || pane.fileName || '';
  pane.dirtyEl.classList.toggle('hidden', !pane.isDirty);

  if (pane.openRightBtn) {
    pane.openRightBtn.classList.toggle('hidden', state.rightOpen);
  }
}

function renderActiveToc() {
  const pane = activePane();
  if (!pane.fileHandle) {
    tocContainerEl.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'empty-hint';
    p.textContent = 'No document open.';
    tocContainerEl.appendChild(p);
    return;
  }
  renderToc(tocContainerEl, pane.headings, {
    onHeadingClick: (slug) => {
      if (pane.mode === 'edit' && !pane.previewSplit) {
        pane.previewSplit = true;
        if (pane.previewStale) renderPanePreview(pane, pane.editorApi.getValue());
        updatePaneUi(pane);
        updateHeaderButtons();
      }
      requestAnimationFrame(() => scrollToHeading(pane.previewContentEl, slug));
    },
  });
}

function setActivePane(paneId) {
  const targetId = paneId === 'right' && state.rightOpen ? 'right' : 'left';
  state.activePaneId = targetId;
  panes.left.rootEl.classList.toggle('active-pane', targetId === 'left');
  panes.right.rootEl.classList.toggle('active-pane', targetId === 'right');
  updateHeaderButtons();
  renderActiveToc();
  searchApi?.refresh();
}

function syncTreeHighlights() {
  syncActiveFiles({
    leftPath: panes.left.isFromTree ? panes.left.filePath : null,
    rightPath: state.rightOpen && panes.right.isFromTree ? panes.right.filePath : null,
  });
}

function renderPanePreview(pane, text) {
  const gen = ++pane.renderGen;
  pane.previewStale = false;
  if (isPlainTextName(pane.fileName)) {
    // A single text node: no parsing or sanitizing, so large logs stay cheap.
    const pre = document.createElement('pre');
    pre.className = 'plain-text';
    pre.textContent = text;
    pane.headings = [];
    pane.previewContentEl.replaceChildren(pre);
  } else {
    const { html, headings } = renderMarkdownWithHeadings(text);
    pane.headings = headings;
    pane.previewContentEl.innerHTML = html;
  }
  if (pane.id === state.activePaneId) {
    renderActiveToc();
    searchApi?.refresh();
  }
  // Mermaid swaps code blocks for SVGs after the fact, so re-sync once done.
  renderMermaidDiagrams(pane.previewContentEl).then(() => {
    if (pane.renderGen === gen && pane.id === state.activePaneId) {
      searchApi?.refresh();
    }
  });
}

function onPaneContentChange(pane, text) {
  if (!pane.fileHandle) return;
  // When editing in solo mode the preview is hidden, so defer HTML rendering,
  // DOMPurify sanitization, and Mermaid until preview is actually shown.
  if (pane.mode === 'edit' && !pane.previewSplit) {
    pane.previewStale = true;
    pane.headings = isPlainTextName(pane.fileName) ? [] : extractHeadings(text);
    if (pane.id === state.activePaneId) {
      renderActiveToc();
      searchApi?.refresh();
    }
    return;
  }
  renderPanePreview(pane, text);
}

function onPaneDirtyChange(pane, isDirty) {
  pane.isDirty = isDirty;
  pane.dirtyEl.classList.toggle('hidden', !isDirty);
  if (pane.id === state.activePaneId || !activePane().fileHandle) {
    updateHeaderButtons();
  }
}

async function confirmDiscardIfDirty(paneId) {
  const pane = panes[paneId];
  if (!pane.isDirty) return true;
  return window.confirm(`Discard unsaved changes to "${pane.fileName}"?`);
}

async function isSameFile(handleA, pathA, handleB, pathB) {
  if (!handleA || !handleB) return false;
  if (handleA === handleB) return true;
  if (!isVirtualFileHandle(handleA) && !isVirtualFileHandle(handleB)
      && typeof handleA.isSameEntry === 'function') {
    try {
      return await handleA.isSameEntry(handleB);
    } catch {
      // Fall back to path comparison below.
    }
  }
  return Boolean(pathA && pathB && pathA === pathB);
}

function clearPane(pane) {
  pane.renderGen += 1;
  pane.fileHandle = null;
  pane.fileName = null;
  pane.filePath = null;
  pane.isFromTree = false;
  pane.isDirty = false;
  pane.mode = 'view';
  pane.previewSplit = false;
  pane.headings = [];
  pane.previewStale = false;
  pane.editorApi.clear();
  pane.previewContentEl.innerHTML = '';
  const hint = document.createElement('p');
  hint.className = 'empty-hint';
  hint.textContent = 'Open a markdown or text file to see it here.';
  pane.previewContentEl.appendChild(hint);
  updatePaneUi(pane);
}

function openFileInPane(paneId, handle, text, { path, isFromTree, initialMode = 'view' }) {
  const pane = panes[paneId];
  if (paneId === 'right' && !state.rightOpen) {
    state.rightOpen = true;
    panes.right.rootEl.classList.remove('hidden');
    splitResizerEl.classList.remove('hidden');
    splitContainerEl.classList.add('has-split');
    updatePaneUi(panes.left);
  }

  pane.fileHandle = handle;
  pane.fileName = handle.name;
  pane.filePath = path;
  pane.isFromTree = isFromTree;
  pane.mode = initialMode;
  pane.previewSplit = false;
  pane.previewStale = false;
  pane.editorApi.loadContent(text);
  updatePaneUi(pane);
  setActivePane(paneId);
  if (initialMode === 'edit') {
    pane.textareaEl.focus();
  }
  syncTreeHighlights();
}

async function closeRightPane() {
  if (!state.rightOpen) return;
  if (!(await confirmDiscardIfDirty('right'))) return;
  clearPane(panes.right);
  state.rightOpen = false;
  panes.right.rootEl.classList.add('hidden');
  splitResizerEl.classList.add('hidden');
  splitContainerEl.classList.remove('has-split');
  panes.left.rootEl.style.flex = '';
  panes.right.rootEl.style.flex = '';
  updatePaneUi(panes.left);
  setActivePane('left');
  syncTreeHighlights();
}

async function handleOpenFile() {
  if (!(await confirmDiscardIfDirty('left'))) return;
  try {
    const result = state.compatMode ? await pickFallbackFile() : await pickAndOpenFile();
    if (!result) return;
    if (state.rightOpen && await isSameFile(result.handle, null, panes.right.fileHandle, panes.right.filePath)) {
      showToast(`"${result.handle.name}" is already open in the right pane.`);
      setActivePane('right');
      return;
    }
    openFileInPane('left', result.handle, result.text, { path: null, isFromTree: false });
  } catch (err) {
    showToast(`Could not open file: ${err.message}`, true);
  }
}

async function handleOpenFileInRightPicker() {
  if (!(await confirmDiscardIfDirty('right'))) return;
  try {
    const result = state.compatMode ? await pickFallbackFile() : await pickAndOpenFile();
    if (!result) return;
    if (await isSameFile(result.handle, null, panes.left.fileHandle, panes.left.filePath)) {
      showToast(`"${result.handle.name}" is already open in the left pane.`);
      setActivePane('left');
      return;
    }
    openFileInPane('right', result.handle, result.text, { path: null, isFromTree: false });
  } catch (err) {
    showToast(`Could not open file: ${err.message}`, true);
  }
}

async function handleExplorerFileClick(handle, { path, isFromTree }) {
  if (state.rightOpen && await isSameFile(handle, path, panes.right.fileHandle, panes.right.filePath)) {
    showToast(`"${handle.name}" is already open in the right pane.`);
    setActivePane('right');
    return;
  }
  if (await isSameFile(handle, path, panes.left.fileHandle, panes.left.filePath)) {
    setActivePane('left');
    return;
  }
  if (!(await confirmDiscardIfDirty('left'))) return;
  try {
    const result = await readFile(handle);
    if (!result) return;
    const { text } = result;
    openFileInPane('left', handle, text, { path, isFromTree });
  } catch (err) {
    showToast(`Could not read file: ${err.message}`, true);
  }
}

async function handleExplorerOpenSplit(handle, { path, isFromTree }) {
  if (await isSameFile(handle, path, panes.left.fileHandle, panes.left.filePath)) {
    showToast(`"${handle.name}" is already open in the left pane.`);
    setActivePane('left');
    return;
  }
  if (state.rightOpen && await isSameFile(handle, path, panes.right.fileHandle, panes.right.filePath)) {
    setActivePane('right');
    return;
  }
  if (!(await confirmDiscardIfDirty('right'))) return;
  try {
    const result = await readFile(handle);
    if (!result) return;
    const { text } = result;
    openFileInPane('right', handle, text, { path, isFromTree });
  } catch (err) {
    showToast(`Could not read file: ${err.message}`, true);
  }
}

function defaultDateFileName(ext) {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${yyyy}${mm}${dd}${ext}`;
}

function validateEntryName(rawName) {
  const trimmed = rawName.trim();
  if (!trimmed) return { ok: false, silent: true };
  if (/[\\/\x00-\x1f]/.test(trimmed) || trimmed === '.' || trimmed === '..') {
    return { ok: false, error: 'Name cannot contain "/", "\\", or control characters.' };
  }
  if (trimmed.startsWith('.') || trimmed === 'node_modules') {
    return { ok: false, error: 'Hidden names (starting with ".") and "node_modules" are not supported.' };
  }
  return { ok: true, name: trimmed };
}

// Names without a supported extension get `defaultExt`.
function normalizeFileName(rawName, defaultExt) {
  const validated = validateEntryName(rawName);
  if (!validated.ok) return validated;
  const name = isSupportedName(validated.name) ? validated.name : `${validated.name}${defaultExt}`;
  return { ok: true, name };
}

function parentPathOf(path) {
  const idx = path.lastIndexOf('/');
  return idx === -1 ? '' : path.slice(0, idx);
}

function joinPath(parentPath, name) {
  return parentPath ? `${parentPath}/${name}` : name;
}

// Prompts for a filename (defaulting to today's date), checks for a
// same-name collision with a confirm(), then writes `contents` into
// `dirHandle`. Returns { handle, name } on success, null if cancelled.
async function createFileWithPrompt(dirHandle, promptText, contents, parentPath, ext = '.md') {
  const rawName = window.prompt(promptText, defaultDateFileName(ext));
  if (rawName === null) return null;
  const parsed = normalizeFileName(rawName, ext);
  if (!parsed.ok) {
    if (!parsed.silent) showToast(parsed.error, true);
    return null;
  }
  const { name } = parsed;
  const targetPath = joinPath(parentPath, name);
  if (state.rightOpen && panes.right.isFromTree && panes.right.filePath === targetPath) {
    showToast(`Cannot overwrite "${name}" while it is open in the right pane.`, true);
    return null;
  }
  try {
    let exists = false;
    try {
      exists = await fileExistsInDir(dirHandle, name);
    } catch (err) {
      if (err.name === 'TypeMismatchError') {
        showToast(`A folder named "${name}" already exists.`, true);
        return null;
      }
      throw err;
    }
    if (exists) {
      const overwrite = window.confirm(`"${name}" already exists in this folder. Overwrite it?`);
      if (!overwrite) return null;
    }
    const handle = await createFileInDir(dirHandle, name, contents);
    showToast(`Created "${name}".`);
    return { handle, name };
  } catch (err) {
    showToast(`Could not create "${name}": ${err.message}`, true);
    return null;
  }
}

async function handleCopyFile(sourceHandle, parentDirHandle, sourcePath) {
  if (!(await confirmDiscardIfDirty('left'))) return null;
  try {
    const source = await readFile(sourceHandle);
    if (!source) return null;
    const { text } = source;
    const parentPath = parentPathOf(sourcePath);
    const created = await createFileWithPrompt(
      parentDirHandle,
      `Copy "${sourceHandle.name}" as:`,
      text,
      parentPath,
      isPlainTextName(sourceHandle.name) ? sourceHandle.name.slice(sourceHandle.name.lastIndexOf('.')) : '.md',
    );
    if (!created) return null;
    const path = joinPath(parentPath, created.name);
    openFileInPane('left', created.handle, text, { path, isFromTree: true });
    return { ...created, path };
  } catch (err) {
    showToast(`Could not copy file: ${err.message}`, true);
    return null;
  }
}

async function handleCreateFileInFolder(dirHandle, parentPath) {
  if (!(await confirmDiscardIfDirty('left'))) return null;
  const created = await createFileWithPrompt(dirHandle, `New file in "${dirHandle.name}":`, '', parentPath);
  if (!created) return null;
  const path = joinPath(parentPath, created.name);
  openFileInPane('left', created.handle, '', { path, isFromTree: true, initialMode: 'edit' });
  return { ...created, path };
}

async function handleCreateFolderInFolder(dirHandle, parentPath) {
  const rawName = window.prompt(`New folder in "${dirHandle.name}":`, '');
  if (rawName === null) return null;
  const validated = validateEntryName(rawName);
  if (!validated.ok) {
    if (!validated.silent) showToast(validated.error, true);
    return null;
  }
  const { name } = validated;
  try {
    let exists = false;
    try {
      exists = await dirExistsInDir(dirHandle, name);
    } catch (err) {
      if (err.name === 'TypeMismatchError') {
        showToast(`A file named "${name}" already exists.`, true);
        return null;
      }
      throw err;
    }
    if (exists) {
      showToast(`Folder "${name}" already exists.`, true);
      return null;
    }
    const handle = await createDirInDir(dirHandle, name);
    showToast(`Created folder "${name}".`);
    return { handle, name, path: joinPath(parentPath, name) };
  } catch (err) {
    showToast(`Could not create folder "${name}": ${err.message}`, true);
    return null;
  }
}

async function handleCreateRootFile() {
  if (!state.rootConnected || !state.rootDirHandle) return;
  const created = await handleCreateFileInFolder(state.rootDirHandle, '');
  if (created) treeApi?.insertRootFile(created);
}

async function handleCreateRootFolder() {
  if (!state.rootConnected || !state.rootDirHandle) return;
  const created = await handleCreateFolderInFolder(state.rootDirHandle, '');
  if (created) treeApi?.insertRootFolder(created);
}

async function renderTree() {
  if (!state.rootDirHandle) return;
  try {
    treeApi = await renderFileTree(fileTreeEl, state.rootDirHandle, {
      // Compat mode has no write-back: hide new-file, new-folder, and copy buttons.
      readOnly: state.compatMode,
      onFileClick: handleExplorerFileClick,
      onOpenSplit: handleExplorerOpenSplit,
      onCopyFile: handleCopyFile,
      onCreateFile: handleCreateFileInFolder,
      onCreateFolder: handleCreateFolderInFolder,
    });
    syncTreeHighlights();
  } catch (err) {
    showToast(`Could not read folder: ${err.message}`, true);
  }
}

async function refreshRecentFolders() {
  const records = await getRecentFolders();
  renderRecentFolders(recentFoldersEl, records, {
    activeId: state.activeRecentFolderId,
    onOpen: handleOpenRecentFolder,
    onRemove: handleRemoveRecentFolder,
  });
}

async function openRootFolder(dirHandle) {
  state.rootDirHandle = dirHandle;
  state.rootDirName = dirHandle.name;
  state.rootConnected = true;
  btnReconnect.classList.add('hidden');
  updateFolderActionButtons();
  await renderTree();
  // Virtual folder handles can't be persisted (and need no permission
  // re-grant), so skip the recent-folders bookkeeping in compat mode.
  if (!isVirtualHandle(dirHandle)) {
    await saveDirectoryHandle(dirHandle);
    state.activeRecentFolderId = await addRecentFolder(dirHandle);
    await refreshRecentFolders();
  }
}

async function handleOpenFolder() {
  try {
    if (state.compatMode) {
      if (!supportsDirectoryInput()) {
        showToast('This browser cannot pick folders. Use "Open File" to open a single file instead.', true);
        return;
      }
      const root = await pickFallbackDirectory();
      if (!root) return;
      await openRootFolder(root);
      return;
    }
    const dirHandle = await pickDirectory();
    if (!dirHandle) return;
    await openRootFolder(dirHandle);
  } catch (err) {
    showToast(`Could not open folder: ${err.message}`, true);
  }
}

async function handleReconnect() {
  if (!state.rootDirHandle) return;
  try {
    const perm = await requestDirPermission(state.rootDirHandle);
    if (perm === 'granted') {
      await openRootFolder(state.rootDirHandle);
    } else {
      showToast('Permission to access the folder was not granted.', true);
    }
  } catch (err) {
    showToast(`Could not reconnect to folder: ${err.message}`, true);
  }
}

async function handleOpenRecentFolder(record) {
  try {
    let perm = await queryDirPermission(record.handle);
    if (perm !== 'granted') perm = await requestDirPermission(record.handle);
    if (perm !== 'granted') {
      showToast('Permission to access the folder was not granted.', true);
      return;
    }
    await openRootFolder(record.handle);
  } catch (err) {
    showToast(`Could not open folder: ${err.message}`, true);
  }
}

async function handleRemoveRecentFolder(record) {
  await removeRecentFolder(record.id);
  if (state.activeRecentFolderId === record.id) state.activeRecentFolderId = null;
  await refreshRecentFolders();
}

async function tryRestorePersistedFolder() {
  const dirHandle = await loadDirectoryHandle();
  if (!dirHandle) return;
  state.rootDirHandle = dirHandle;
  state.rootDirName = dirHandle.name;
  try {
    const perm = await queryDirPermission(dirHandle);
    if (perm === 'granted') {
      state.rootConnected = true;
      updateFolderActionButtons();
      await renderTree();
      state.activeRecentFolderId = await addRecentFolder(dirHandle);
      await refreshRecentFolders();
    } else {
      state.rootConnected = false;
      btnReconnect.textContent = `Reconnect to "${dirHandle.name}"`;
      btnReconnect.classList.remove('hidden');
      updateFolderActionButtons();
    }
  } catch (err) {
    console.warn('Could not check folder permission:', err);
  }
}

function handleToggleMode() {
  const pane = activePane();
  if (!pane.fileHandle) return;
  pane.mode = pane.mode === 'edit' ? 'view' : 'edit';
  if (pane.mode === 'view' && pane.previewStale) {
    renderPanePreview(pane, pane.editorApi.getValue());
  }
  updatePaneUi(pane);
  updateHeaderButtons();
  searchApi?.refresh();
  if (pane.mode === 'edit') pane.textareaEl.focus();
}

function handleTogglePreviewSplit() {
  const pane = activePane();
  if (pane.mode !== 'edit') return;
  pane.previewSplit = !pane.previewSplit;
  if (pane.previewSplit && pane.previewStale) {
    renderPanePreview(pane, pane.editorApi.getValue());
  }
  updatePaneUi(pane);
  updateHeaderButtons();
  searchApi?.refresh();
}

async function handleSaveClick() {
  const pane = activePane();
  if (!pane.fileHandle) return;
  const handle = pane.fileHandle;
  // Compat mode: nothing is overwritten, so no confirmation is needed —
  // saveFile() downloads a copy for virtual handles.
  const isVirtual = isVirtualFileHandle(handle);
  if (!isVirtual && !state.confirmedOverwriteHandles.has(handle)) {
    const confirmed = window.confirm(
      `Save changes to "${pane.fileName}"? This will overwrite the original file.`,
    );
    if (!confirmed) return;
    state.confirmedOverwriteHandles.add(handle);
  }
  try {
    await saveFile(handle, pane.editorApi.getValue());
    pane.editorApi.markSaved();
    showToast(isVirtual ? `Downloaded "${pane.fileName}".` : `Saved "${pane.fileName}".`);
  } catch (err) {
    showToast(`Could not save file: ${err.message}`, true);
  }
}

function initSplitResizer() {
  let dragging = false;
  let startX = 0;
  let startLeftWidth = 0;
  let totalWidth = 0;

  splitResizerEl.addEventListener('pointerdown', (e) => {
    if (!state.rightOpen) return;
    dragging = true;
    startX = e.clientX;
    startLeftWidth = panes.left.rootEl.getBoundingClientRect().width;
    totalWidth = splitContainerEl.getBoundingClientRect().width - splitResizerEl.offsetWidth;
    splitResizerEl.setPointerCapture(e.pointerId);
    splitResizerEl.classList.add('dragging');
    document.body.style.userSelect = 'none';
  });

  splitResizerEl.addEventListener('pointermove', (e) => {
    if (!dragging || totalWidth <= 0) return;
    const minPx = totalWidth * 0.2;
    const maxPx = totalWidth * 0.8;
    const clamped = Math.min(maxPx, Math.max(minPx, startLeftWidth + (e.clientX - startX)));
    const pct = (clamped / totalWidth) * 100;
    panes.left.rootEl.style.flex = `0 0 ${pct}%`;
    panes.right.rootEl.style.flex = '1 1 0%';
  });

  function endDrag() {
    if (!dragging) return;
    dragging = false;
    splitResizerEl.classList.remove('dragging');
    document.body.style.userSelect = '';
  }
  splitResizerEl.addEventListener('pointerup', endDrag);
  splitResizerEl.addEventListener('pointercancel', endDrag);

  splitResizerEl.addEventListener('dblclick', () => {
    panes.left.rootEl.style.flex = '';
    panes.right.rootEl.style.flex = '';
  });
}

function initPane(pane) {
  pane.editorApi = initEditor(pane.textareaEl, {
    onChange: (text) => onPaneContentChange(pane, text),
    onDirtyChange: (isDirty) => onPaneDirtyChange(pane, isDirty),
  });
  buildToolbar(pane.toolbarEl, pane.textareaEl);

  const activate = (e) => {
    if (pane.closeBtn && e.target.closest('.pane-close-btn')) return;
    if (pane.openRightBtn && e.target.closest('.pane-open-right-btn')) return;
    if (state.activePaneId !== pane.id) setActivePane(pane.id);
  };
  pane.rootEl.addEventListener('pointerdown', activate);
  pane.rootEl.addEventListener('focusin', activate);

  if (pane.openRightBtn) {
    pane.openRightBtn.appendChild(createIcon('split-right'));
    pane.openRightBtn.addEventListener('click', handleOpenFileInRightPicker);
  }
  if (pane.closeBtn) {
    pane.closeBtn.addEventListener('click', closeRightPane);
  }
}

function wireButtons() {
  btnNewFile.appendChild(createIcon('new-file'));
  btnNewFolder.appendChild(createIcon('new-folder'));

  btnOpenFile.addEventListener('click', handleOpenFile);
  btnOpenFolder.addEventListener('click', handleOpenFolder);
  btnReconnect.addEventListener('click', handleReconnect);
  btnNewFile.addEventListener('click', handleCreateRootFile);
  btnNewFolder.addEventListener('click', handleCreateRootFolder);
  btnRefreshTree.addEventListener('click', renderTree);
  btnToggleMode.addEventListener('click', handleToggleMode);
  btnToggleSplit.addEventListener('click', handleTogglePreviewSplit);
  btnSave.addEventListener('click', handleSaveClick);
  btnSidebarToggle.addEventListener('click', () => sidebarEl.classList.toggle('open'));

  document.querySelectorAll('.section-header').forEach((btn) => {
    btn.addEventListener('click', () => {
      btn.closest('.sidebar-section').classList.toggle('collapsed');
    });
  });
}

function setupKeyboardShortcuts() {
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    const key = e.key.toLowerCase();
    if (key === 's') {
      e.preventDefault();
      handleSaveClick();
    } else if (key === 'e') {
      e.preventDefault();
      handleToggleMode();
    }
  });
}

function setupBeforeUnload() {
  window.addEventListener('beforeunload', (e) => {
    if (panes.left.isDirty || panes.right.isDirty) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

async function init() {
  if (!isFileSystemAccessSupported()) {
    // Compatibility mode: the app still works, but files open read-only
    // from disk and Save downloads a copy instead of writing back.
    state.compatMode = true;
    unsupportedBanner.classList.remove('hidden');
    document.getElementById('recent-folders-panel').classList.add('hidden');
    btnSave.title = 'Download a copy (Ctrl/Cmd+S)';
  }

  initTheme(btnToggleTheme);
  initSidebar({
    appBodyEl,
    sidebarEl,
    resizerEl: sidebarResizerEl,
    collapseBtn: btnSidebarCollapse,
  });
  initPane(panes.left);
  initPane(panes.right);
  initSplitResizer();

  searchApi = initSearch({
    overlayEl: document.getElementById('search-overlay'),
    getTarget: () => {
      const pane = activePane();
      return {
        hasFile: !!pane.fileHandle,
        textareaEl: pane.textareaEl,
        previewEl: pane.previewContentEl,
        previewPaneEl: pane.previewPaneEl,
        isViewMode: pane.mode === 'view',
      };
    },
    findInputEl: document.getElementById('search-find'),
    replaceInputEl: document.getElementById('search-replace'),
    matchLabelEl: document.getElementById('search-match-label'),
    caseBtn: document.getElementById('search-case'),
    prevBtn: document.getElementById('search-prev'),
    nextBtn: document.getElementById('search-next'),
    replaceOneBtn: document.getElementById('search-replace-one'),
    replaceAllBtn: document.getElementById('search-replace-all'),
    closeBtn: document.getElementById('search-close'),
    showToast,
  });

  wireButtons();
  setupKeyboardShortcuts();
  setupBeforeUnload();
  updatePaneUi(panes.left);
  updatePaneUi(panes.right);
  updateFolderActionButtons();
  setActivePane('left');

  // No persisted folder handles or permission re-grants in compat mode.
  if (!state.compatMode) {
    await refreshRecentFolders();
    await tryRestorePersistedFolder();
  }
}

init();
