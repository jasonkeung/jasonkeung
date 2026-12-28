import { MemoryRouter } from 'react-router-dom';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from '@jasonkeung/design-system/toast';
import MediaApp from '../App';

const { auth, supabase } = vi.hoisted(() => ({
  auth: { signInWithGoogle: vi.fn(), signOut: vi.fn() },
  supabase: { auth: { onAuthStateChange: vi.fn(), setSession: vi.fn() } },
}));

vi.mock('@/contexts/SupabaseContext', () => ({
  SupabaseProvider: ({ children }) => children,
  useSupabase: () => ({ supabase, auth }),
}));
vi.mock('@/index.css', () => ({}));

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Drive UploadDialog', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('VITE_API_URL', 'http://127.0.0.1:8000');
    const style = document.createElement('style');
    style.id = 'test-popovers';
    style.textContent = '[popover][data-open] { display: block; }';
    document.head.append(style);
    supabase.auth.onAuthStateChange.mockImplementation((callback) => {
      callback('INITIAL_SESSION', { access_token: 'owner-jwt', user: { id: 'owner-1' } });
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    });
  });

  afterEach(() => {
    cleanup();
    toast.dismiss();
    document.getElementById('test-popovers')?.remove();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('opens Upload in Drive, lets the owner create a collection, upload media with a note, and refreshes the library', async () => {
    const user = userEvent.setup();
    let uploaded = false;
    const collections = [{ id: 'col-existing', name: 'Existing', kind: 'collection', description: '' }];
    const uploadedAsset = {
      id: 'asset-new',
      filename: 'reference.mp4',
      media_type: 'video',
      size_bytes: 1024,
      captured_at: '2026-12-27T12:00:00Z',
      metadata: { duration_sec: 12 },
      derivatives: {
        thumbnail: { status: 'pending', url: null },
        proxy: { status: 'pending', url: null },
      },
    };

    const fetchMock = vi.fn(async (url, options = {}) => {
      const target = String(url);
      const method = options.method || 'GET';
      if (target.endsWith('/api/media/devices')) return jsonResponse({ devices: [] });
      if (target.endsWith('/api/media/days/notes')) return jsonResponse({ notes: [] });
      if (target.includes('/api/media/assets?')) {
        return jsonResponse({ assets: uploaded ? [uploadedAsset] : [], next_offset: null });
      }
      if (target.includes('/api/media/collections?') && method === 'GET') {
        return jsonResponse({ collections, next_offset: null });
      }
      if (target.endsWith('/api/media/collections') && method === 'POST') {
        const body = JSON.parse(options.body);
        const created = { id: 'col-new', name: body.name, kind: 'collection', description: '' };
        collections.unshift(created);
        return jsonResponse(created, 201);
      }
      throw new Error(`Unexpected request: ${method} ${target}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const sent = [];
    class FakeXHR {
      constructor() {
        this.upload = {};
        this.headers = {};
      }
      open(method, url) {
        this.method = method;
        this.url = url;
      }
      setRequestHeader(key, value) {
        this.headers[key] = value;
      }
      send(form) {
        sent.push({ url: this.url, headers: this.headers, form });
        uploaded = true;
        this.upload.onprogress?.({ lengthComputable: true, loaded: 100, total: 100 });
        this.status = 201;
        this.responseText = JSON.stringify({
          asset: uploadedAsset,
          already_exists: false,
          collection_id: form.get('collection_id'),
        });
        this.onload?.();
      }
    }
    vi.stubGlobal('XMLHttpRequest', FakeXHR);

    render(<MemoryRouter><MediaApp /></MemoryRouter>);

    const uploadButton = await screen.findByRole('button', { name: 'Upload' });
    await user.click(uploadButton);

    const dialog = await screen.findByRole('dialog', { name: 'Upload to Drive' });
    await user.click(within(dialog).getByRole('button', { name: 'New collection' }));
    await user.type(within(dialog).getByLabelText('New collection name'), 'Physics Refs');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));

    expect(within(dialog).getByLabelText('Collection (optional)')).toHaveValue('col-new');

    await user.type(within(dialog).getByLabelText('Upload note'), 'Check bounce cadence');
    const fileInput = within(dialog).getByLabelText('Upload media files');
    const file = new File([new Uint8Array([1, 2, 3])], 'reference.mp4', { type: 'video/mp4' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    expect(await within(dialog).findByText('Uploaded')).toBeVisible();
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe('http://127.0.0.1:8000/api/media/upload');
    expect(sent[0].headers.Authorization).toBe('Bearer owner-jwt');
    expect(sent[0].form.get('collection_id')).toBe('col-new');
    expect(sent[0].form.get('note')).toBe('Check bounce cadence');
    expect(sent[0].form.get('captured_at')).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    await user.click(within(dialog).getByRole('button', { name: 'Close upload dialog' }));
    expect(await screen.findByRole('button', { name: /reference\.mp4/ })).toBeVisible();
  });
});
