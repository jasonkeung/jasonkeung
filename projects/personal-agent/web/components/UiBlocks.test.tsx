// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { UiBlock, WidgetStateSnapshot } from '../../shared/domain.js';
import { HtmlWidget } from './HtmlWidget.js';
import { WidgetCard } from './UiBlocks.js';

afterEach(cleanup);

function setup(block: UiBlock, snapshot?: WidgetStateSnapshot) {
  const onInteract = vi.fn().mockResolvedValue(undefined);
  const props = { block, id: 'widget', userId: 'owner', theme: 'light', onInteract } satisfies Parameters<typeof WidgetCard>[0];
  const view = render(<WidgetCard {...props} snapshot={snapshot} />);
  return { onInteract, update: (state: WidgetStateSnapshot) => view.rerender(<WidgetCard {...props} snapshot={state} />) };
}

it('toggles a checklist and applies the latest stored state', async () => {
  const { onInteract, update } = setup({ type: 'checklist', title: 'Steps', items: [{ label: 'Review', done: false }] });
  const checkbox = screen.getByRole('checkbox', { name: 'Review' });
  expect(checkbox).not.toBeChecked();
  await act(async () => fireEvent.click(checkbox));
  expect(onInteract).toHaveBeenCalledWith('widget', { action: 'toggle_checklist', patch: { itemId: '0', done: true } });
  update({ blockId: 'widget', version: 1, updatedAt: '', state: { done: { 0: true } } });
  expect(checkbox).toBeChecked();
});

it('shows vote counts and sends the selected poll option', async () => {
  const { onInteract } = setup({ type: 'poll', title: 'Pick', options: [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }],
    state: { votes: { owner: ['a'], colleague: ['b'] } } });
  expect(screen.getByRole('button', { name: /Alpha/ })).toHaveAttribute('aria-pressed', 'true');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: /Beta/ })));
  expect(onInteract).toHaveBeenCalledWith('widget', { action: 'vote', patch: { optionId: 'b' } });
});

it('decides approvals once and displays the saved decision', async () => {
  const { onInteract, update } = setup({ type: 'approval_card', title: 'Release', detail: 'Proceed?' });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Approve' })));
  expect(onInteract).toHaveBeenCalledWith('widget', { action: 'decide', patch: { decision: 'approved' } });
  update({ blockId: 'widget', version: 1, updatedAt: '', state: { decision: 'approved', note: 'Ready to ship' } });
  expect(screen.getByText('Approved')).toBeVisible();
  expect(screen.getByText('Ready to ship')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
});

it('submits typed form values and displays the saved values', async () => {
  const { onInteract, update } = setup({ type: 'form_card', title: 'Project', fields: [
    { name: 'name', label: 'Project name', kind: 'text', required: true },
    { name: 'priority', label: 'Priority', kind: 'number' },
    { name: 'internal', label: 'Internal', kind: 'checkbox' },
  ] });
  fireEvent.change(screen.getByRole('textbox', { name: /Project name/ }), { target: { value: 'Studio' } });
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Priority' }), { target: { value: '3' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Internal' }));
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Submit' })));
  expect(onInteract).toHaveBeenCalledWith('widget', { action: 'submit_form', patch: { values: { name: 'Studio', priority: 3, internal: true } } });
  update({ blockId: 'widget', version: 1, updatedAt: '', state: { values: { name: 'Studio', priority: 3, internal: true }, submittedAt: '2026-01-01' } });
  expect(screen.getByRole('status')).toHaveTextContent('Submitted');
  expect(screen.getByRole('spinbutton', { name: 'Priority' })).toHaveValue(3);
});

it('isolates HTML, verifies frame messages, clamps height, and forwards bridge patches', async () => {
  const patch = vi.fn();
  render(<HtmlWidget block={{ type: 'html_widget', title: 'Custom chart', html: '<div>Chart</div>', height: 1000 }}
    state={{ test: '</script>' }} theme="dark" onPatch={patch} />);
  const frame = screen.getByTitle<HTMLIFrameElement>('Custom chart');
  expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
  expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer');
  expect(frame).toHaveAttribute('height', '900');
  expect(frame.srcdoc).toContain("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:");
  expect(frame.srcdoc).toContain('\\u003c/script>');
  const key = /const key = "([^"]+)"/.exec(frame.srcdoc)?.[1];
  expect(key).toBeTruthy();
  const data = { kind: 'patch', key, patch: { x: 1 }, summary: 'Updated chart' };
  fireEvent(window, new MessageEvent('message', { source: window, origin: 'null', data }));
  expect(patch).not.toHaveBeenCalled();
  fireEvent(window, new MessageEvent('message', { source: frame.contentWindow, origin: 'https://other.invalid', data }));
  expect(patch).not.toHaveBeenCalled();
  fireEvent(window, new MessageEvent('message', { source: frame.contentWindow, origin: 'null', data }));
  expect(patch).toHaveBeenCalledWith({ x: 1 }, 'Updated chart');
  fireEvent(window, new MessageEvent('message', { source: frame.contentWindow, origin: 'null', data: { kind: 'resize', key, height: 1 } }));
  await waitFor(() => expect(frame).toHaveAttribute('height', '80'));
});
