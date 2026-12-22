// Which files the app opens, and how. Markdown is parsed and rendered; plain
// text (.csv, .txt, .log) is shown verbatim and never goes through marked.

const MARKDOWN_RE = /\.(md|markdown)$/i;
const PLAIN_TEXT_RE = /\.(csv|txt|log)$/i;
const LARGE_FILE_BYTES = 10 * 1024 * 1024;

export const PICKER_ACCEPT = {
  'text/markdown': ['.md', '.markdown'],
  'text/plain': ['.txt', '.log'],
  'text/csv': ['.csv'],
};

export function isPlainTextName(name) {
  return PLAIN_TEXT_RE.test(name || '');
}

export function isSupportedName(name) {
  return MARKDOWN_RE.test(name) || PLAIN_TEXT_RE.test(name);
}

// Logs can be huge, and the whole file is held in memory, so ask before
// reading one. Returns false if the user backs out.
export function confirmLargeFile(file) {
  if (file.size <= LARGE_FILE_BYTES) return true;
  const mb = Math.round(file.size / (1024 * 1024));
  return window.confirm(`"${file.name}" is ${mb} MB and may be slow to open. Open it anyway?`);
}
