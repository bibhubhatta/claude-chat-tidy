// The icons, drawn on a 16 by 16 grid with the text's colour.

const PATHS = {
  shared: '<circle cx="6" cy="5.4" r="2.4"/><path d="M1.8 13c.2-2.6 1.9-4 4.2-4s4 1.4 4.2 4M10.4 3.2a2.4 2.4 0 0 1 0 4.4M11.8 9.4c1.4.5 2.3 1.7 2.4 3.6"/>',
  archived: '<path d="M2 3h12v3.2H2zM3.2 6.2V13h9.6V6.2M6.5 9h3"/>',
  star: '<path class="fill" d="M8 1.6l2 4.1 4.5.6-3.3 3.1.8 4.5L8 11.7l-4 2.2.8-4.5L1.5 6.3l4.5-.6z"/>',
  dot: '<circle class="fill" cx="8" cy="8" r="4"/>',
  search: '<circle cx="7" cy="7" r="4.3"/><path d="M10.2 10.2l3.3 3.3"/>',
  close: '<path d="M4 4l8 8M12 4l-8 8"/>',
  out: '<path d="M5.5 4H12v6.5M12 4l-7.5 7.5"/>',
  plus: '<path d="M8 3.5v9M3.5 8h9"/>',
  more: '<path d="M3.5 8h.01M8 8h.01M12.5 8h.01" stroke-width="2.2"/>',
  down: '<path d="M4.5 6.5L8 10l3.5-3.5"/>',
  check: '<path d="M3.5 8.5l3 3 6-7"/>',
  alert: '<path d="M8 2.2l6.2 11.2H1.8zM8 6.5v3.2M8 11.6h.01"/>',
};

// With a label the icon says something on its own; without one it's decoration.
export function icon(name, label = '', cls = '') {
  const says = label ? `role="img" aria-label="${label}"><title>${label}</title>` : 'aria-hidden="true">';
  return `<svg class="i${cls ? ` ${cls}` : ''}" viewBox="0 0 16 16" ${says}${PATHS[name]}</svg>`;
}
