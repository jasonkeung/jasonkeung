import { useCallback, useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react';
import { z } from 'zod';

const storageKey = 'personal-agent-panel-widths-v1';
const storedWidths = z.object({
  sidebar: z.number().optional().catch(undefined),
  threadList: z.number().optional().catch(undefined),
  sidePanel: z.number().optional().catch(undefined),
});
type Widths = z.infer<typeof storedWidths>;
type Panel = keyof Widths;
type BoardLayout = { selected: boolean; docked: boolean };

const limits = {
  sidebar: { min: 180, max: 360, initial: 216, variable: 'sidebar-width' },
  threadList: { min: 220, max: 480, initial: 300, variable: 'thread-list-width' },
  sidePanel: { min: 280, max: 640, initial: 400, variable: 'side-panel-width' },
};
const panels: Panel[] = ['sidebar', 'threadList', 'sidePanel'];
const conversationMin = 320;

export function clampWidth(width: number, min: number, max: number) {
  return Math.min(max, Math.max(min, width));
}

function readWidths(): Widths {
  try {
    return storedWidths.safeParse(JSON.parse(localStorage.getItem(storageKey) ?? '{}')).data ?? {};
  } catch {
    return {};
  }
}

function saveWidth(panel: Panel, width?: number) {
  try {
    const next = readWidths();
    if (width === undefined) delete next[panel];
    else next[panel] = width;
    if (Object.values(next).some(value => value !== undefined)) localStorage.setItem(storageKey, JSON.stringify(next));
    else localStorage.removeItem(storageKey);
  } catch {
    // Resizing still works when browser storage is unavailable.
  }
}

function resolvePanel(panel: Panel, widths: Widths, space: number) {
  const { min, max: limit, initial } = limits[panel];
  const max = Math.max(min, Math.min(limit, space));
  return { min, max, value: clampWidth(Math.round(widths[panel] ?? initial), min, max) };
}

function resolveLayout(viewport: number, sidebarOpen: boolean, { selected, docked }: BoardLayout, widths: Widths) {
  const dockMin = docked ? limits.sidePanel.min : 0;
  const boardMin = selected ? conversationMin + limits.threadList.min + dockMin : Math.max(420, conversationMin + dockMin);
  const sidebar = resolvePanel('sidebar', widths, viewport - boardMin);
  const available = viewport - (sidebarOpen ? sidebar.value : 0) - conversationMin;
  const threadList = resolvePanel('threadList', widths, available - dockMin);
  const sidePanel = resolvePanel('sidePanel', widths, available - (selected ? threadList.value : 0));

  return {
    sidebar,
    threadList: { ...threadList, max: Math.max(limits.threadList.min, Math.min(threadList.max, available - (docked ? sidePanel.value : 0))) },
    sidePanel,
  };
}

export type PanelResize = ReturnType<typeof resolvePanel> & {
  preview: (width: number) => void;
  clearPreview: () => void;
  commit: (width?: number) => void;
};

export function usePanelLayout(workspace: RefObject<HTMLDivElement | null>, sidebarOpen: boolean) {
  const [viewport, setViewport] = useState(() => window.innerWidth);
  const [widths, setWidths] = useState(readWidths);
  const [board, setBoardLayout] = useState<BoardLayout>({ selected: false, docked: false });

  const clearPreview = useCallback(() => {
    const style = workspace.current?.style;
    for (const panel of panels) style?.removeProperty(`--preview-${limits[panel].variable}`);
  }, [workspace]);

  useLayoutEffect(() => {
    const resize = () => {
      clearPreview();
      setViewport(window.innerWidth);
    };
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [clearPreview]);

  useLayoutEffect(clearPreview, [board, sidebarOpen, clearPreview]);

  const layout = resolveLayout(viewport, sidebarOpen, board, widths);
  const style: CSSProperties & Record<string, string> = {};
  for (const panel of panels) style[`--${limits[panel].variable}`] = `${layout[panel].value}px`;

  function resizePanel(panel: Panel): PanelResize {
    const { min, max, value } = layout[panel];
    return {
      min, max, value, clearPreview,
      preview(width) {
        const style = workspace.current?.style;
        const next = resolveLayout(viewport, sidebarOpen, board, { ...widths, [panel]: width });
        for (const item of panels) style?.setProperty(`--preview-${limits[item].variable}`, `${next[item].value}px`);
      },
      commit(width) {
        const next = width === undefined ? undefined : clampWidth(width, min, max);
        setWidths(previous => ({ ...previous, [panel]: next }));
        saveWidth(panel, next);
      },
    };
  }

  return { style, resizePanel, setBoardLayout };
}
