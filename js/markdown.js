// Markdown rendering + heading extraction, built on the global `marked` and `DOMPurify`
// loaded via CDN <script> tags in index.html.

function escapeHtml(str) {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function stripInlineMarkdown(text) {
  return text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .trim();
}

// Prefixed so a heading like "Title" or "Body" can never produce an id (e.g.
// "title") that collides with DOMPurify's DOM-clobbering-protection blocklist
// (which strips id/name values matching sensitive property names like
// document.title or document.body) and gets silently stripped on sanitize.
const SLUG_PREFIX = 'heading-';

function slugify(text, seen) {
  let base = text
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');
  if (!base) base = 'section';
  base = SLUG_PREFIX + base;
  let slug = base;
  let n = 1;
  while (seen.has(slug)) {
    n += 1;
    slug = `${base}-${n}`;
  }
  seen.add(slug);
  return slug;
}

// Returns an ordered array of { level, text, slug } for every heading in the document,
// using marked's own lexer so `#` inside fenced code blocks and Setext headings are
// handled correctly (a hand-rolled regex would get both wrong).
export function extractHeadings(markdownText) {
  const tokens = window.marked.lexer(markdownText || '');
  const seen = new Set();
  return tokens
    .filter((t) => t.type === 'heading')
    .map((t) => {
      const text = stripInlineMarkdown(t.text);
      return { level: t.depth, text, slug: slugify(text, seen) };
    });
}

// Renders markdown to sanitized HTML and returns both the HTML and extracted
// headings in a single pass, so callers don't have to lex the document twice.
export function renderMarkdownWithHeadings(markdownText) {
  const source = markdownText || '';
  const headings = extractHeadings(source);
  let cursor = 0;

  const renderer = new window.marked.Renderer();
  const defaultCode = renderer.code.bind(renderer);
  renderer.code = (code, infostring, escaped) => {
    const lang = (infostring || '').trim().split(/\s+/)[0].toLowerCase();
    if (lang === 'mermaid') {
      return `<pre class="mermaid">${escapeHtml(code)}</pre>\n`;
    }
    return defaultCode(code, infostring, escaped);
  };
  renderer.heading = (text, level) => {
    const heading = headings[cursor];
    cursor += 1;
    const slug = heading ? heading.slug : '';
    return `<h${level} id="${slug}">${text}</h${level}>\n`;
  };
  renderer.link = (href, title, text) => {
    const safeHref = href || '';
    const titleAttr = title ? ` title="${title}"` : '';
    return `<a href="${safeHref}"${titleAttr} target="_blank" rel="noopener noreferrer">${text}</a>`;
  };

  const rawHtml = window.marked.parse(source, { renderer });
  const html = window.DOMPurify.sanitize(rawHtml, { ADD_ATTR: ['target', 'rel'] });
  return { html, headings };
}

export function renderMarkdown(markdownText) {
  return renderMarkdownWithHeadings(markdownText).html;
}
