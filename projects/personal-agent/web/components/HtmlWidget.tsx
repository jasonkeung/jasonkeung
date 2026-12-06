import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Data, UiBlock } from '../../shared/domain.js';
import type { Theme } from '../theme.js';

export type HtmlBlock = Extract<UiBlock, { type: 'html_widget' }>;
const emptyState: Data = {};
const clampHeight = (height: number) => Math.round(Math.max(80, Math.min(900, height)));

const themeProperties = {
  '--background': '--surface-page', '--foreground': '--text-primary', '--border': '--border-subtle',
  '--accent': '--accent', '--accent-foreground': '--accent-foreground', '--muted': '--muted',
  '--muted-foreground': '--muted-foreground', '--primary': '--primary', '--primary-foreground': '--primary-foreground',
  '--card': '--surface-card', '--ring': '--ring',
};

function scriptValue(value: unknown) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

function documentFor(html: string, key: string, initialState: Data) {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<style>body{margin:0;padding:12px;background:var(--background);color:var(--foreground);font:inherit}*,*::before,*::after{box-sizing:border-box}</style>
<script>
(() => {
  const key = ${scriptValue(key)};
  let state = ${scriptValue(initialState)};
  const listeners = new Set();
  const send = (kind, fields) => parent.postMessage({ ...fields, kind, key }, '*');
  Object.defineProperty(window, 'board', { value: Object.freeze({
    getState: () => structuredClone(state),
    onStateChange: fn => { listeners.add(fn); return () => listeners.delete(fn); },
    updateState: (patch, summary) => send('patch', { patch, summary }),
    resize: height => send('resize', { height })
  }) });
  addEventListener('message', event => {
    if (event.source !== parent || event.data !== 'board:connect') return;
    const channel = new MessageChannel();
    channel.port1.onmessage = ({ data }) => {
      for (const [name, value] of Object.entries(data.tokens)) document.documentElement.style.setProperty(name, value);
      document.documentElement.style.colorScheme = data.dark ? 'dark' : 'light';
      if (JSON.stringify(state) === JSON.stringify(data.state)) return;
      state = data.state;
      for (const fn of listeners) fn(structuredClone(state));
    };
    parent.postMessage({ kind: 'ready', key }, '*', [channel.port2]);
  });
})();
</script></head><body>${html}</body></html>`;
}

function isRecord(value: unknown): value is Data {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function HtmlWidget({ block, state = block.state ?? emptyState, theme, onPatch }: {
  block: HtmlBlock; state?: Data; theme: Theme; onPatch?: (patch: Data, summary?: string) => void | Promise<unknown>;
}) {
  const [id] = useState(() => Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-"));
  const frame = useRef<HTMLIFrameElement>(null);
  const channel = useRef<MessagePort>(null);
  const [height, setHeight] = useState(() => clampHeight(block.height ?? 240));
  const [source] = useState(() => documentFor(block.html, id, state));
  const latest = useRef({ state, theme, onPatch });
  const inFlight = useRef(false);
  const queuedPatch = useRef<{ patch: Data; summary?: string } | null>(null);

  function sendState() {
    if (!frame.current || !channel.current) return;
    const styles = getComputedStyle(frame.current);
    const tokens = Object.fromEntries(Object.entries(themeProperties).map(([name, property]) =>
      [name, styles.getPropertyValue(property).trim()]));
    channel.current.postMessage({ state: latest.current.state, tokens, dark: latest.current.theme === 'dark' });
  }

  useEffect(() => {
    latest.current = { state, theme, onPatch };
    sendState();
  }, [state, theme, onPatch]);

  useLayoutEffect(() => {
    function receive(event: MessageEvent<unknown>) {
      if (event.source !== frame.current?.contentWindow || event.origin !== 'null' ||
          !isRecord(event.data) || event.data.key !== id) return;
      const data = event.data;
      if (data.kind === 'ready' && event.ports[0]) {
        channel.current?.close();
        channel.current = event.ports[0];
        sendState();
      }
      if (data.kind === 'resize' && typeof data.height === 'number' && Number.isFinite(data.height)) {
        setHeight(clampHeight(data.height));
      }
      if (data.kind === 'patch' && isRecord(data.patch)) {
        const entry = { patch: data.patch, summary: typeof data.summary === 'string' ? data.summary : undefined };
        if (inFlight.current) {
          queuedPatch.current = { ...entry, patch: { ...queuedPatch.current?.patch, ...entry.patch } };
          return;
        }
        const flush = (next: { patch: Data; summary?: string }) => {
          const handler = latest.current.onPatch;
          if (!handler) return;
          inFlight.current = true;
          void Promise.resolve(handler(next.patch, next.summary)).catch(() => undefined).finally(() => {
            inFlight.current = false;
            const pending = queuedPatch.current;
            queuedPatch.current = null;
            if (pending) flush(pending);
          });
        };
        flush(entry);
      }
    }
    window.addEventListener('message', receive);
    return () => {
      window.removeEventListener('message', receive);
      channel.current?.close();
      channel.current = null;
    };
  }, [id]);

  return <iframe ref={frame} className="html-widget-frame" title={block.title} height={height}
    sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={source} onLoad={() => {
      channel.current?.close();
      channel.current = null;
      frame.current?.contentWindow?.postMessage('board:connect', '*');
    }} />;
}
