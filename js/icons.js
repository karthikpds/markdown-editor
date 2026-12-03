// Lightweight inline SVG icons built with DOM nodes (no innerHTML, no icon
// font dependencies, and inherits theme color via currentColor).

const SVG_NS = 'http://www.w3.org/2000/svg';

const ICON_PATHS = {
  // Document with a "+" badge
  'new-file': [
    'M4 1.5h5.5L13 5v9.5H4z',
    'M9.5 1.5V5H13',
    'M8.5 8v4',
    'M6.5 10h4',
  ],
  // Folder with a "+" badge
  'new-folder': [
    'M1.5 4.5a1 1 0 0 1 1-1H6l1.5 1.5h6a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z',
    'M8 7.5v3.5',
    'M6.25 9.25h3.5',
  ],
  // Two vertical split panes with right pane highlighted
  'split-right': [
    'M2 2.5h12v11H2z',
    'M8 2.5v11',
    'M10 6h2',
    'M10 8.5h2',
  ],
};

export function createIcon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.4');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('ui-icon');

  const paths = ICON_PATHS[name] || [];
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  return svg;
}
