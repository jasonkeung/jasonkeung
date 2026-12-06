import { useRef, useState, type FormEvent, type PointerEvent } from 'react';
import { Button } from '@jasonkeung/design-system/button';
import { Input } from '@jasonkeung/design-system/input';
import { Pencil, Square, StickyNote, Undo2 } from 'lucide-react';
import type { ChannelSurface, Data } from '../../shared/domain.js';
import { whiteboardState, type WhiteboardItem } from '../../shared/surfaces.js';
import { errorMessage } from '../api.js';

type Point = [number, number];
type Edit = { undo: Data; version?: number };
const size = { width: 480, height: 360 };

export function WhiteboardSurface({ board, create, update }: {
  board?: ChannelSurface;
  create: () => Promise<ChannelSurface>;
  update: (id: string, patch: Data, expectedVersion?: number) => Promise<ChannelSurface>;
}) {
  const [tool, setTool] = useState<'stroke' | 'box'>('stroke');
  const [note, setNote] = useState('');
  const [undo, setUndo] = useState<Edit[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState('');
  const gesture = useRef<{ pointer: number; points: Point[] }>(null);
  const stroke = useRef<SVGPolylineElement>(null);
  const box = useRef<SVGRectElement>(null);
  const parsed = whiteboardState.safeParse(board?.state);
  const items = parsed.success ? parsed.data.items ?? [] : [];

  async function apply(patch: Data, inverse?: Data, version?: number) {
    if (!board || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await update(board.id, patch, version);
      if (inverse) setUndo(previous => [...previous.slice(-19), { undo: inverse, version: version === undefined ? undefined : result.version }]);
      return result;
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  async function add(item: WhiteboardItem) {
    return apply({ items: [item] }, { removeIds: [item.id] });
  }

  async function addNote(event: FormEvent) {
    event.preventDefault();
    if (!note.trim()) return;
    const slot = items.length % 16;
    if (await add({ kind: 'note', id: crypto.randomUUID(), text: note.trim(), x: 16 + slot % 4 * 112, y: 16 + Math.floor(slot / 4) * 86 })) {
      setNote('');
    }
  }

  function pointerPoint(event: PointerEvent<SVGSVGElement>): Point {
    const bounds = event.currentTarget.getBoundingClientRect();
    return [Math.round(event.clientX - bounds.left) * size.width / (bounds.width || size.width),
      Math.round(event.clientY - bounds.top) * size.height / (bounds.height || size.height)];
  }

  function start(event: PointerEvent<SVGSVGElement>) {
    if (busy || gesture.current || event.button !== 0 || !event.isPrimary) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { pointer: event.pointerId, points: [pointerPoint(event)] };
  }

  function draw(event: PointerEvent<SVGSVGElement>) {
    const current = gesture.current;
    if (!current || current.pointer !== event.pointerId) return;
    const point = pointerPoint(event);
    const origin = current.points[0];
    if (tool === 'stroke' && current.points.length < 999) {
      current.points.push(point);
      stroke.current?.setAttribute('points', current.points.map(pair => pair.join(',')).join(' '));
    }
    if (tool === 'box') {
      const { x, y, width, height } = rectangle(origin, point);
      for (const [key, value] of Object.entries({ x, y, width, height })) box.current?.setAttribute(key, String(value));
    }
  }

  function reset() {
    gesture.current = null;
    stroke.current?.removeAttribute('points');
    box.current?.setAttribute('width', '0');
    box.current?.setAttribute('height', '0');
  }

  function finish(event: PointerEvent<SVGSVGElement>) {
    const current = gesture.current;
    if (!current || current.pointer !== event.pointerId) return;
    reset();
    const id = crypto.randomUUID();
    const end = pointerPoint(event);
    void add(tool === 'stroke'
      ? { kind: 'stroke', id, points: [...current.points, end] }
      : { kind: 'box', id, ...rectangle(current.points[0], end) });
  }

  if (!board) return <div className="surface-stack">
    <p className="muted">Share notes and sketches with this channel.</p>
    <Button disabled={busy} onClick={async () => {
      setBusy(true);
      try { await create(); } catch (failure) { setError(errorMessage(failure)); } finally { setBusy(false); }
    }}>Create whiteboard</Button>
    {error && <p role="alert">{error}</p>}
  </div>;

  const last = undo.at(-1);
  return <div className="surface-stack">
    <div className="board-controls" aria-label="Whiteboard tools">
      <Button size="sm" variant="outline" aria-pressed={tool === 'stroke'} onClick={() => setTool('stroke')}><Pencil aria-hidden="true" />Draw</Button>
      <Button size="sm" variant="outline" aria-pressed={tool === 'box'} onClick={() => setTool('box')}><Square aria-hidden="true" />Box</Button>
      <Button size="sm" variant="ghost" disabled={busy || !last} onClick={async () => {
        if (last && await apply(last.undo, undefined, last.version)) setUndo(previous => previous.slice(0, -1));
      }}><Undo2 aria-hidden="true" />Undo</Button>
      <Button size="sm" variant="ghost" disabled={busy || !items.length} onClick={() => setConfirmClear(value => !value)}>Clear</Button>
    </div>
    {confirmClear && <div className="surface-form-row">
      <span>Clear all items for this channel?</span>
      <Button size="sm" variant="outline" disabled={busy} onClick={async () => {
        if (await apply({ clear: true }, { items }, board.version)) setConfirmClear(false);
      }}>Clear board</Button>
      <Button size="sm" variant="ghost" onClick={() => setConfirmClear(false)}>Cancel</Button>
    </div>}
    <svg className="whiteboard-canvas" viewBox={`0 0 ${size.width} ${size.height}`}
      role="img" aria-label="Whiteboard drawing" onPointerDown={start} onPointerMove={draw}
      onPointerUp={finish} onPointerCancel={reset} onLostPointerCapture={reset}>
      {items.map(item => {
        if (item.kind === 'stroke') return <polyline key={item.id} data-color={item.color} className="board-drawing"
          points={item.points.map(point => point.join(',')).join(' ')} />;
        if (item.kind === 'box') return <rect key={item.id} data-color={item.color} className="board-drawing"
          x={item.x} y={item.y} width={item.width} height={item.height} rx="3" />;
        return <foreignObject key={item.id} x={item.x} y={item.y} width="108" height="82">
          <div className="whiteboard-note" data-color={item.color ?? 'gold'}>{item.title && <strong>{item.title}</strong>}{item.text}</div>
        </foreignObject>;
      })}
      <polyline className="board-drawing" ref={stroke} />
      <rect className="board-drawing" ref={box} rx="3" />
    </svg>
    <form className="surface-form-row" onSubmit={addNote}>
      <Input aria-label="Sticky note" name="note" maxLength={2000} placeholder="Write a sticky note" value={note}
        onChange={event => setNote(event.currentTarget.value)} />
      <Button type="submit" size="sm" disabled={busy || !note.trim()}><StickyNote aria-hidden="true" />Add note</Button>
    </form>
    {items.some(item => item.kind === 'note') && <details className="surface-notes"><summary>Read sticky notes</summary>
      <ul>{items.flatMap(item => item.kind === 'note' ? [<li key={item.id}>{item.title && <strong>{item.title} </strong>}{item.text}</li>] : [])}</ul>
    </details>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

function rectangle(start: Point, end: Point) {
  return { x: Math.min(start[0], end[0]), y: Math.min(start[1], end[1]),
    width: Math.abs(start[0] - end[0]), height: Math.abs(start[1] - end[1]) };
}
