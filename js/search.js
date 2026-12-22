// Custom find/replace overlay. In edit mode it operates directly on the editor
// textarea (find + replace); in view mode it searches the rendered preview
// (find only) so opening it never switches modes. Ctrl/Cmd+F is intercepted
// before the browser's native find bar can appear.

import { notifyProgrammaticChange } from './editor.js';

const BLOCK_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, td, th, pre, blockquote, div';
// Highlight painting slows sharply beyond several thousand ranges (a one-letter
// query in a big log), so only this many matches around the active one are painted.
const MAX_PAINTED = 2000;
const supportsHighlights = typeof CSS !== 'undefined' && 'highlights' in CSS
  && typeof Highlight !== 'undefined';

export function initSearch({ overlayEl, getTarget, findInputEl,
  replaceInputEl, matchLabelEl, caseBtn, prevBtn, nextBtn, replaceOneBtn, replaceAllBtn,
  closeBtn, showToast }) {
  let matches = [];
  let activeIndex = -1;
  let lastPreviewEl = null;
  let caseSensitive = false;
  // View mode only: the preview's text nodes with their offsets into the
  // concatenated text that matches index into.
  let segments = [];

  // Concatenates the preview's text so matches can span inline elements
  // (e.g. "foo **bar**"); a newline between blocks stops them spanning those.
  function collectPreviewText(previewEl) {
    segments = [];
    let text = '';
    let lastBlock = null;
    const walker = document.createTreeWalker(previewEl, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => (node.parentElement.closest('style, script')
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT),
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const block = node.parentElement.closest(BLOCK_SELECTOR);
      if (lastBlock && block !== lastBlock) text += '\n';
      lastBlock = block;
      segments.push({ node, start: text.length });
      text += node.data;
    }
    return text;
  }

  function segmentAt(pos) {
    let lo = 0;
    let hi = segments.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (segments[mid].start <= pos) lo = mid; else hi = mid - 1;
    }
    return segments[lo];
  }

  function toRange(start, end) {
    const first = segmentAt(start);
    const last = segmentAt(end - 1);
    const range = document.createRange();
    range.setStart(first.node, start - first.start);
    range.setEnd(last.node, end - last.start);
    return range;
  }

  function clearHighlights() {
    if (!supportsHighlights) return;
    CSS.highlights.delete('search-match');
    CSS.highlights.delete('search-active');
  }

  function paintHighlights() {
    if (!supportsHighlights) return;
    const { isViewMode, hasFile } = getTarget();
    if (!hasFile || !isViewMode || !isOpen() || matches.length === 0) {
      clearHighlights();
      return;
    }
    const all = new Highlight();
    const from = Math.max(0, activeIndex - MAX_PAINTED / 2);
    matches.slice(from, from + MAX_PAINTED).forEach((m) => all.add(toRange(m.start, m.end)));
    CSS.highlights.set('search-match', all);
    if (activeIndex === -1) {
      CSS.highlights.delete('search-active');
      return;
    }
    const { start, end } = matches[activeIndex];
    const active = new Highlight(toRange(start, end));
    active.priority = 1;
    CSS.highlights.set('search-active', active);
  }

  function buildRegex(query) {
    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(escaped, caseSensitive ? 'g' : 'gi');
  }

  function computeMatches() {
    const target = getTarget();
    const { hasFile, isViewMode, textareaEl, previewEl } = target;
    if (lastPreviewEl !== previewEl) {
      lastPreviewEl = previewEl;
      activeIndex = -1;
    }
    const query = findInputEl.value;
    matches = [];
    if (hasFile && query) {
      const text = isViewMode ? collectPreviewText(previewEl) : textareaEl.value;
      const regex = buildRegex(query);
      for (let match = regex.exec(text); match; match = regex.exec(text)) {
        matches.push({ start: match.index, end: match.index + match[0].length });
      }
    }
    if (activeIndex >= matches.length) activeIndex = matches.length - 1;
    updateLabel();
    paintHighlights();
  }

  function updateLabel() {
    matchLabelEl.textContent = matches.length === 0
      ? '0/0'
      : `${activeIndex + 1}/${matches.length}`;
  }

  // Scrolls the preview pane only if the match isn't already visible, and
  // leaves focus in the find input so Enter keeps stepping through matches.
  function revealRange(range, previewPaneEl) {
    const rect = range.getBoundingClientRect();
    const paneRect = previewPaneEl.getBoundingClientRect();
    if (rect.top < paneRect.top || rect.bottom > paneRect.bottom) {
      previewPaneEl.scrollTop += rect.top - paneRect.top - (paneRect.height - rect.height) / 2;
    }
    if (!supportsHighlights) {
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }
  }

  function goToMatch(index) {
    if (matches.length === 0) return;
    const { isViewMode, textareaEl, previewPaneEl } = getTarget();
    activeIndex = ((index % matches.length) + matches.length) % matches.length;
    const { start, end } = matches[activeIndex];
    if (isViewMode) {
      revealRange(toRange(start, end), previewPaneEl);
    } else {
      textareaEl.focus();
      textareaEl.setSelectionRange(start, end);
    }
    updateLabel();
    paintHighlights();
  }

  function findNext() {
    computeMatches();
    goToMatch(activeIndex + 1);
  }

  function findPrev() {
    computeMatches();
    goToMatch(activeIndex - 1 < 0 ? matches.length - 1 : activeIndex - 1);
  }

  function replaceOne() {
    const { hasFile, isViewMode, textareaEl } = getTarget();
    if (!hasFile || isViewMode) return;
    if (matches.length === 0 || activeIndex === -1) {
      findNext();
      if (matches.length === 0) return;
    }
    const replacement = replaceInputEl.value;
    const { start, end } = matches[activeIndex];
    const value = textareaEl.value;
    textareaEl.value = value.slice(0, start) + replacement + value.slice(end);
    notifyProgrammaticChange(textareaEl);
    const nextPos = start + replacement.length;
    computeMatches();
    const nextIdx = matches.findIndex((m) => m.start >= nextPos);
    goToMatch(nextIdx === -1 ? 0 : nextIdx);
  }

  function replaceAll() {
    const { hasFile, isViewMode, textareaEl } = getTarget();
    if (!hasFile || isViewMode) return;
    const query = findInputEl.value;
    if (!query) return;
    const replacement = replaceInputEl.value;
    const value = textareaEl.value;
    const regex = buildRegex(query);
    let count = 0;
    const nextValue = value.replace(regex, () => {
      count += 1;
      return replacement;
    });
    if (count === 0) {
      showToast('No matches to replace.');
      return;
    }
    textareaEl.value = nextValue;
    notifyProgrammaticChange(textareaEl);
    computeMatches();
    showToast(`Replaced ${count} occurrence${count === 1 ? '' : 's'}.`);
  }

  // The replace row only makes sense while editing.
  function applyMode() {
    const { isViewMode } = getTarget();
    overlayEl.classList.toggle('find-only', isViewMode);
    overlayEl.setAttribute('aria-label', isViewMode ? 'Find' : 'Find and replace');
  }

  function selectedText() {
    const { hasFile, isViewMode, textareaEl, previewEl } = getTarget();
    if (!hasFile) return '';
    if (!isViewMode) {
      return textareaEl.value.slice(textareaEl.selectionStart, textareaEl.selectionEnd);
    }
    const selection = window.getSelection();
    if (selection.isCollapsed || !previewEl.contains(selection.anchorNode)) return '';
    const text = selection.toString();
    return text.includes('\n') ? '' : text;
  }

  function open() {
    const selected = selectedText();
    if (selected) findInputEl.value = selected;
    applyMode();
    overlayEl.classList.remove('hidden');
    computeMatches();
    if (getTarget().isViewMode && matches.length > 0) goToMatch(Math.max(activeIndex, 0));
    findInputEl.focus();
    findInputEl.select();
  }

  function close() {
    overlayEl.classList.add('hidden');
    clearHighlights();
    const { hasFile, isViewMode, textareaEl } = getTarget();
    if (hasFile && !isViewMode) textareaEl.focus();
  }

  function isOpen() {
    return !overlayEl.classList.contains('hidden');
  }

  // Re-syncs an open overlay after the mode flips, active pane changes,
  // or the preview re-renders.
  function refresh() {
    if (!isOpen()) return;
    applyMode();
    computeMatches();
  }

  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      open();
    } else if (e.key === 'Escape' && isOpen()) {
      close();
    }
  });

  findInputEl.addEventListener('input', () => {
    computeMatches();
    // Editing jumps via the textarea, which would steal focus mid-typing;
    // the preview doesn't, so it can search as you type.
    if (getTarget().isViewMode && matches.length > 0) goToMatch(0);
  });
  findInputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.shiftKey) findPrev(); else findNext();
    }
  });

  caseBtn?.addEventListener('click', () => {
    caseSensitive = !caseSensitive;
    caseBtn.setAttribute('aria-pressed', String(caseSensitive));
    activeIndex = -1;
    computeMatches();
    if (getTarget().isViewMode && matches.length > 0) goToMatch(0);
  });

  prevBtn.addEventListener('click', findPrev);
  nextBtn.addEventListener('click', findNext);
  replaceOneBtn.addEventListener('click', replaceOne);
  replaceAllBtn.addEventListener('click', replaceAll);
  closeBtn.addEventListener('click', close);

  return { open, close, isOpen, refresh };
}
