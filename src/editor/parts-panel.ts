// The parts list: every part in component tree order, with its colour, visibility and
// lock; the selected parts open to show their shape options.

import type { EditorDocument } from '../document/document.ts';
import { isTrue } from '../document/snapshot.ts';

export interface PartsPanelHost {
  selectedPartIds(): string[];
  selectPart(partId: string, additive: boolean): void;
}

const FLAGS: { key: string; label: string; title: string }[] = [
  { key: 'xMirrored', label: 'Mirror X', title: 'Mirror across the front origin (M)' },
  { key: 'subdived', label: 'Subdivide', title: 'Smooth the part by subdivision (B)' },
  { key: 'rounded', label: 'Round ends', title: 'Round the end caps (U)' },
  { key: 'chamfered', label: 'Chamfer', title: 'Bevel the cross-section edges (C)' },
  { key: 'disabled', label: 'Disabled', title: 'Keep the part out of the mesh (J)' },
];

const EYE = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M1 8s2.6-5 7-5 7 5 7 5-2.6 5-7 5-7-5-7-5z" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="8" cy="8" r="2.2" fill="currentColor"/></svg>';
const EYE_OFF = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M1 8s2.6-5 7-5 7 5 7 5-2.6 5-7 5-7-5-7-5z" fill="none" stroke="currentColor" stroke-width="1.4" opacity=".45"/><path d="M2 14L14 2" stroke="currentColor" stroke-width="1.4"/></svg>';
const LOCK = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5" fill="currentColor"/><path d="M5 7V5a3 3 0 016 0v2" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';
const UNLOCK = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4" opacity=".45"/><path d="M5 7V5a3 3 0 015.6-1.5" fill="none" stroke="currentColor" stroke-width="1.4" opacity=".45"/></svg>';

/** Dust3D stores colours as #AARRGGBB (QColor::HexArgb). */
export function componentColor(argb: string | undefined): string {
  if (!argb) return '#ffffff';
  const hex = argb.replace('#', '');
  return `#${hex.length === 8 ? hex.slice(2) : hex.slice(0, 6)}`;
}

export class PartsPanel {
  private list = document.createElement('ul');
  private doc: EditorDocument;
  private host: PartsPanelHost;

  constructor(container: HTMLElement, doc: EditorDocument, host: PartsPanelHost) {
    this.doc = doc;
    this.host = host;
    this.list.className = 'parts-list';
    this.list.setAttribute('aria-label', 'Parts');
    container.appendChild(this.list);
  }

  setDocument(doc: EditorDocument) {
    this.doc = doc;
    this.render();
  }

  render() {
    const doc = this.doc;
    const selected = new Set(this.host.selectedPartIds());
    const rows: HTMLElement[] = [];
    const partIds = doc.partsInTreeOrder();
    partIds.forEach((partId, i) => {
      const part = doc.part(partId)!;
      const componentId = doc.componentOfPart(partId);
      const component = componentId ? doc.snapshot.components.get(componentId) : undefined;
      const li = document.createElement('li');
      li.className = 'part-row';
      li.classList.toggle('selected', selected.has(partId));
      li.classList.toggle('hidden-part', part.visible === 'false');

      const head = document.createElement('div');
      head.className = 'part-head';
      head.onclick = (e) => this.host.selectPart(partId, e.shiftKey || e.metaKey || e.ctrlKey);

      const swatch = document.createElement('input');
      swatch.type = 'color';
      swatch.className = 'swatch';
      swatch.title = 'Colour';
      swatch.value = componentColor(component?.color);
      swatch.onclick = (e) => e.stopPropagation();
      swatch.oninput = () => {
        if (!componentId) return;
        // live while picking, one undo step per pick
        doc.beginGesture();
        doc.edit(() => doc.setComponentAttributes([componentId], { color: `#ff${swatch.value.slice(1)}` }));
      };
      swatch.onchange = () => doc.endGesture();

      const name = document.createElement('span');
      name.className = 'part-name';
      name.textContent = part.name || component?.name || `Part ${i + 1}`;
      const count = [...doc.snapshot.nodes.values()].filter((n) => n.partId === partId).length;
      const meta = document.createElement('span');
      meta.className = 'part-meta';
      meta.textContent = `${count}${isTrue(part.xMirrored) ? ' · mirrored' : ''}${part.target && part.target !== 'Model' ? ` · ${part.target}` : ''}`;

      const visible = part.visible !== 'false';
      const eye = iconButton(visible ? EYE : EYE_OFF, visible ? 'Hide (H)' : 'Show (H)', () =>
        doc.edit(() => doc.setPartAttributes([partId], { visible: visible ? 'false' : 'true' })),
      );
      const locked = isTrue(part.locked);
      const lock = iconButton(locked ? LOCK : UNLOCK, locked ? 'Unlock (L)' : 'Lock (L)', () =>
        doc.edit(() => doc.setPartAttributes([partId], { locked: locked ? 'false' : 'true' })),
      );
      lock.classList.toggle('on', locked);

      head.append(swatch, name, meta, eye, lock);
      li.append(head);

      if (selected.has(partId)) {
        const flags = document.createElement('div');
        flags.className = 'part-flags';
        for (const flag of FLAGS) {
          const on = isTrue(part[flag.key]);
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'flag';
          b.classList.toggle('on', on);
          b.textContent = flag.label;
          b.title = flag.title;
          b.setAttribute('aria-pressed', String(on));
          b.onclick = () => doc.edit(() => doc.setPartAttributes([partId], { [flag.key]: on ? 'false' : 'true' }));
          flags.append(b);
        }
        li.append(flags);
      }
      rows.push(li);
    });
    if (!rows.length) {
      const empty = document.createElement('li');
      empty.className = 'parts-empty';
      empty.textContent = 'No parts yet. Press A and click in the canvas to start one.';
      rows.push(empty);
    }
    this.list.replaceChildren(...rows);
    this.list.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
  }
}

function iconButton(svg: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'icon';
  b.title = title;
  b.setAttribute('aria-label', title);
  b.innerHTML = svg; // static markup from this module
  b.onclick = (e) => {
    e.stopPropagation();
    onClick();
  };
  return b;
}
