// Drag handles between panes. Each sets a size (CSS px) through a callback, keeps it
// within bounds, remembers it in localStorage, and resets on double-click.

export interface SplitterOptions {
  /** 'x': drag sideways (a vertical bar), 'y': up and down */
  axis: 'x' | 'y';
  /** localStorage key */
  key: string;
  /** the size now (CSS px) */
  current(): number;
  /** applies a size; undefined restores the default */
  apply(size: number | undefined): void;
  /** +1: dragging right/down grows it, -1: shrinks it */
  direction: 1 | -1;
  min: number;
  /** the largest size, which may depend on the window */
  max(): number;
}

export function splitter(handle: HTMLElement, options: SplitterOptions) {
  const clamp = (size: number) => {
    const max = options.max();
    // a hidden pane has no size to fit in yet: keep what was asked for
    return Math.round(Math.max(options.min, max >= options.min ? Math.min(max, size) : size));
  };
  const saved = Number(localStorage.getItem(options.key));
  if (saved > 0) options.apply(clamp(saved));

  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    handle.classList.add('dragging');
    document.body.classList.add(options.axis === 'x' ? 'resizing-x' : 'resizing-y');
    const start = options.axis === 'x' ? e.clientX : e.clientY;
    const startSize = options.current();
    const move = (m: PointerEvent) => {
      const delta = (options.axis === 'x' ? m.clientX : m.clientY) - start;
      options.apply(clamp(startSize + delta * options.direction));
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      handle.classList.remove('dragging');
      document.body.classList.remove('resizing-x', 'resizing-y');
      localStorage.setItem(options.key, String(clamp(options.current())));
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });
  handle.addEventListener('dblclick', () => {
    localStorage.removeItem(options.key);
    options.apply(undefined);
  });
  // a saved size may no longer fit a smaller window
  window.addEventListener('resize', () => {
    const size = Number(localStorage.getItem(options.key));
    if (size > 0) options.apply(clamp(size));
  });
}
