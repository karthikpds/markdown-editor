// File System Access API wrapper + IndexedDB persistence of the last-opened folder.
// In compatibility mode (no File System Access API) the virtual handles from
// fallbackFs.js are accepted by readFile/saveFile/listDirectoryShallow;
// saving a virtual file downloads a copy since write-back is impossible.

import { isVirtualFileHandle, isVirtualDirHandle, downloadFile } from './fallbackFs.js';
import { PICKER_ACCEPT, isSupportedName, confirmLargeFile } from './fileTypes.js';

const DB_NAME = 'markdown-editor-db';
const DB_VERSION = 2;
const STORE_NAME = 'handles';
const DIR_KEY = 'lastDirectory';
const RECENTS_STORE = 'recentFolders';
const MAX_RECENTS = 10;

export function isFileSystemAccessSupported() {
  return typeof window.showOpenFilePicker === 'function'
    && typeof window.showDirectoryPicker === 'function';
}

// Opens the native file picker. Returns { handle, file, text } or null if the
// user cancelled (AbortError), which is the common case and not an error.
export async function pickAndOpenFile() {
  try {
    const [handle] = await window.showOpenFilePicker({
      types: [{
        description: 'Markdown and text files',
        accept: PICKER_ACCEPT,
      }],
      excludeAcceptAllOption: false,
      multiple: false,
    });
    const file = await handle.getFile();
    if (!confirmLargeFile(file)) return null;
    const text = await file.text();
    return { handle, file, text };
  } catch (err) {
    if (err.name === 'AbortError') return null;
    throw err;
  }
}

// Reads a file's current contents from an already-open handle (used when a
// tree click opens a file we haven't read yet). Accepts virtual file handles
// from compatibility mode, which wrap a plain File object. Returns null if the
// user declines to open a very large file.
export async function readFile(handle) {
  const file = isVirtualFileHandle(handle) ? handle.file : await handle.getFile();
  if (!confirmLargeFile(file)) return null;
  const text = await file.text();
  return { file, text };
}

export async function pickDirectory() {
  try {
    // Request readwrite up front so later saves of files inside this folder
    // don't need a second permission prompt.
    return await window.showDirectoryPicker({ mode: 'readwrite' });
  } catch (err) {
    if (err.name === 'AbortError') return null;
    throw err;
  }
}

export async function queryDirPermission(dirHandle) {
  return dirHandle.queryPermission({ mode: 'readwrite' });
}

// Must be invoked directly inside a user-gesture handler (e.g. a button click)
// or the browser will silently resolve to 'prompt' without showing anything.
export async function requestDirPermission(dirHandle) {
  return dirHandle.requestPermission({ mode: 'readwrite' });
}

async function verifyWritePermission(fileHandle) {
  const opts = { mode: 'readwrite' };
  if ((await fileHandle.queryPermission(opts)) === 'granted') return true;
  return (await fileHandle.requestPermission(opts)) === 'granted';
}

// Writes `contents` to `fileHandle`, overwriting it. Permission is checked as
// the very first step (before any other await) to stay inside the calling
// user gesture's transient-activation window. Virtual file handles (compat
// mode) can't be written back, so saving downloads a copy instead.
export async function saveFile(fileHandle, contents) {
  if (isVirtualFileHandle(fileHandle)) {
    downloadFile(fileHandle.name, contents);
    return;
  }
  const granted = await verifyWritePermission(fileHandle);
  if (!granted) {
    throw new Error('Write permission was not granted for this file.');
  }
  const writable = await fileHandle.createWritable();
  try {
    await writable.write(contents);
  } finally {
    await writable.close();
  }
}

export async function fileExistsInDir(dirHandle, name) {
  try {
    await dirHandle.getFileHandle(name);
    return true;
  } catch (err) {
    if (err.name === 'NotFoundError') return false;
    throw err;
  }
}

// Creates (or overwrites) a file named `name` inside `dirHandle` with
// `contents`, and returns its handle.
export async function createFileInDir(dirHandle, name, contents) {
  const granted = await verifyWritePermission(dirHandle);
  if (!granted) {
    throw new Error('Write permission was not granted for this folder.');
  }
  const fileHandle = await dirHandle.getFileHandle(name, { create: true });
  await saveFile(fileHandle, contents);
  return fileHandle;
}

export async function dirExistsInDir(dirHandle, name) {
  try {
    await dirHandle.getDirectoryHandle(name);
    return true;
  } catch (err) {
    if (err.name === 'NotFoundError') return false;
    throw err;
  }
}

// Creates a subfolder named `name` inside `dirHandle` and returns its handle.
export async function createDirInDir(dirHandle, name) {
  const granted = await verifyWritePermission(dirHandle);
  if (!granted) {
    throw new Error('Write permission was not granted for this folder.');
  }
  return dirHandle.getDirectoryHandle(name, { create: true });
}

const SKIP_NAMES = new Set(['node_modules', '.git']);

// Reads exactly one level of a directory (no recursion, to stay fast on huge
// folders). Folders are always included for navigation; files are filtered to
// supported extensions. Sorted folders-first, then alphabetically. Accepts
// virtual directory handles from compatibility mode.
export async function listDirectoryShallow(dirHandle) {
  if (isVirtualDirHandle(dirHandle)) {
    return listVirtualDirectory(dirHandle);
  }
  const folders = [];
  const files = [];
  for await (const [name, handle] of dirHandle.entries()) {
    if (name.startsWith('.') || SKIP_NAMES.has(name)) continue;
    if (handle.kind === 'directory') {
      folders.push({ type: 'folder', name, handle });
    } else if (isSupportedName(name)) {
      files.push({ type: 'file', name, handle });
    }
  }
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  folders.sort(byName);
  files.sort(byName);
  return [...folders, ...files];
}

// Lists one level of a virtual directory (compatibility mode). Children were
// already filtered to supported files when the tree was built.
function listVirtualDirectory(node) {
  const folders = [];
  const files = [];
  for (const child of node.children.values()) {
    if (isVirtualDirHandle(child)) {
      folders.push({ type: 'folder', name: child.name, handle: child });
    } else {
      files.push({ type: 'file', name: child.name, handle: child });
    }
  }
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  folders.sort(byName);
  files.sort(byName);
  return [...folders, ...files];
}

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
      if (!db.objectStoreNames.contains(RECENTS_STORE)) {
        db.createObjectStore(RECENTS_STORE, { keyPath: 'id', autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveDirectoryHandle(dirHandle) {
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(dirHandle, DIR_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('Could not persist folder handle:', err);
  }
}

export async function loadDirectoryHandle() {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(DIR_KEY);
      req.onsuccess = () => resolve(req.result || undefined);
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn('Could not load persisted folder handle:', err);
    return undefined;
  }
}

export async function clearDirectoryHandle() {
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(DIR_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('Could not clear persisted folder handle:', err);
  }
}

function getAllRecents(db) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(RECENTS_STORE, 'readonly');
    const req = tx.objectStore(RECENTS_STORE).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

// Adds/updates a recent-folder entry, keyed by handle identity (there's no
// stable string id for a directory handle, so existing entries are matched
// via isSameEntry). Keeps only the MAX_RECENTS most recently opened. Returns
// the record's id so the caller can track/highlight it as the active entry.
export async function addRecentFolder(dirHandle) {
  try {
    const db = await openDb();
    const existing = await getAllRecents(db);

    let matchId = null;
    for (const rec of existing) {
      try {
        if (await rec.handle.isSameEntry(dirHandle)) {
          matchId = rec.id;
          break;
        }
      } catch {
        // Stale/unreadable handle - skip it.
      }
    }

    const savedId = await new Promise((resolve, reject) => {
      const tx = db.transaction(RECENTS_STORE, 'readwrite');
      const store = tx.objectStore(RECENTS_STORE);
      const record = { handle: dirHandle, name: dirHandle.name, lastOpened: Date.now() };
      if (matchId !== null) record.id = matchId;
      const req = store.put(record);
      let id;
      req.onsuccess = () => { id = req.result; };
      tx.oncomplete = () => resolve(id);
      tx.onerror = () => reject(tx.error);
    });

    const all = await getAllRecents(db);
    if (all.length > MAX_RECENTS) {
      const overflow = all.sort((a, b) => b.lastOpened - a.lastOpened).slice(MAX_RECENTS);
      const tx = db.transaction(RECENTS_STORE, 'readwrite');
      const store = tx.objectStore(RECENTS_STORE);
      overflow.forEach((rec) => store.delete(rec.id));
    }

    return savedId;
  } catch (err) {
    console.warn('Could not update recent folders:', err);
    return null;
  }
}

export async function getRecentFolders() {
  try {
    const db = await openDb();
    const all = await getAllRecents(db);
    return all.sort((a, b) => b.lastOpened - a.lastOpened);
  } catch (err) {
    console.warn('Could not load recent folders:', err);
    return [];
  }
}

export async function removeRecentFolder(id) {
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(RECENTS_STORE, 'readwrite');
      tx.objectStore(RECENTS_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('Could not remove recent folder:', err);
  }
}
