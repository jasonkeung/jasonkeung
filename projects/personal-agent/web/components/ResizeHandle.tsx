import { useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { clampWidth, type PanelResize } from '../panelWidths.js';

type Drag = { pointerId: number; startX: number; startWidth: number; width?: number };

export function ResizeHandle({ label, controls, edge = 'end', size }: {
  label: string; controls: string; edge?: 'start' | 'end'; size: PanelResize;
}) {
  const drag = useRef<Drag | null>(null);
  const { clearPreview } = size;
  const directionFor = (element: HTMLElement) => {
    const rtl = getComputedStyle(element).direction === 'rtl' ? -1 : 1;
    return (edge === 'start' ? -1 : 1) * rtl;
  };

  useLayoutEffect(() => () => {
    if (!drag.current) return;
    drag.current = null;
    clearPreview();
    delete document.documentElement.dataset.resizing;
  }, [clearPreview]);

  function start(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || document.documentElement.dataset.resizing) return;
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    handle.focus({ preventScroll: true });
    drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: size.value };
    handle.dataset.dragging = 'true';
    document.documentElement.dataset.resizing = 'true';
    event.preventDefault();
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (active?.pointerId !== event.pointerId) return;
    const direction = directionFor(event.currentTarget);
    const width = clampWidth(active.startWidth + direction * (event.clientX - active.startX), size.min, size.max);
    active.width = width;
    size.preview(width);
    event.currentTarget.setAttribute('aria-valuenow', String(width));
  }

  function end(event: PointerEvent<HTMLDivElement>, commit: boolean) {
    const active = drag.current;
    if (active?.pointerId !== event.pointerId) return;
    drag.current = null;
    delete event.currentTarget.dataset.dragging;
    delete document.documentElement.dataset.resizing;
    clearPreview();
    if (!commit) {
      event.currentTarget.setAttribute('aria-valuenow', String(active.startWidth));
      return;
    }
    const width = active.width === undefined ? size.value : clampWidth(active.width, size.min, size.max);
    event.currentTarget.setAttribute('aria-valuenow', String(width));
    if (active.width !== undefined) size.commit(width);
  }

  function finish(event: PointerEvent<HTMLDivElement>) { end(event, true); }
  function cancel(event: PointerEvent<HTMLDivElement>) { end(event, false); }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (drag.current) return;
    const direction = directionFor(event.currentTarget);
    const step = event.shiftKey ? 48 : 16;
    switch (event.key) {
      case 'ArrowLeft': size.commit(size.value - direction * step); break;
      case 'ArrowRight': size.commit(size.value + direction * step); break;
      case 'Home': size.commit(size.min); break;
      case 'End': size.commit(size.max); break;
      case 'Enter':
      case 'Backspace': size.commit(); break;
      default: return;
    }
    event.preventDefault();
  }

  return <div className="pane-resize-handle" data-edge={edge} role="separator" aria-orientation="vertical"
    aria-label={label} aria-controls={controls} aria-valuemin={size.min} aria-valuemax={size.max} aria-valuenow={size.value}
    tabIndex={0} onKeyDown={keyDown} onDoubleClick={() => size.commit()}
    onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={cancel} onLostPointerCapture={cancel} />;
}
