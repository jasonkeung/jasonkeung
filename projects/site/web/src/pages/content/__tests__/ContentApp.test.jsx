import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from '@jasonkeung/design-system/toast';

const authState = vi.hoisted(() => ({
  session: null,
  signInWithGoogle: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock('@/contexts/SupabaseContext', () => ({
  useSupabase: () => ({
    supabase: {
      auth: {
        onAuthStateChange: (callback) => {
          callback('INITIAL_SESSION', authState.session);
          return { data: { subscription: { unsubscribe() {} } } };
        },
      },
    },
    auth: {
      signInWithGoogle: authState.signInWithGoogle,
      signOut: authState.signOut,
    },
  }),
}));

import ContentApp from '../App';

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function renderContent(initialPath = '/content') {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <ContentApp />
    </MemoryRouter>,
  );
}

describe('ContentApp', () => {
  beforeEach(() => {
    authState.session = null;
    authState.signInWithGoogle.mockReset();
    authState.signOut.mockReset();
    window.localStorage.clear();
    const style = document.createElement('style');
    style.id = 'test-popovers';
    style.textContent = '[popover][data-open] { display: block; }';
    document.head.append(style);
  });

  afterEach(() => {
    cleanup();
    toast.dismiss();
    document.getElementById('test-popovers')?.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('requires Google sign-in when signed out and hides the upload UI', async () => {
    renderContent();
    expect(await screen.findByRole('heading', { name: 'Content' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Sign in with Google' })).toBeVisible();
    expect(screen.queryByLabelText('Upload video files')).not.toBeInTheDocument();
  });

  it('blocks non-owner accounts when Drive returns 403', async () => {
    authState.session = { access_token: 'other-jwt', user: { id: 'u2', email: 'guest@example.com' } };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ detail: 'Forbidden' }, 403)));

    renderContent();
    expect(await screen.findByText('This Google account does not have access to Content.')).toBeVisible();
    expect(screen.queryByLabelText('Upload video files')).not.toBeInTheDocument();
  });

  it('lets the owner create a format collection, upload a video with notes, and watch it', async () => {
    const user = userEvent.setup();
    authState.session = {
      access_token: 'owner-jwt',
      user: { id: 'owner-1', email: 'jason.keungg@gmail.com' },
    };

    const collection = {
      id: 'col-phys',
      name: 'Geometric Physics 2D',
      kind: 'collection',
      description: '2D geometric physics-based simulation reference videos',
      item_count: 0,
    };
    const uploadedAsset = {
      id: 'asset-1',
      filename: 'bouncing-ring.mp4',
      media_type: 'video',
      size_bytes: 2 * 1024 * 1024,
      metadata: { duration_sec: 18, width: 1080, height: 1920 },
      derivatives: {
        thumbnail: { status: 'ready', url: 'https://r2.example.test/thumb.jpg' },
        proxy: { status: 'ready', url: 'https://r2.example.test/proxy.mp4' },
      },
    };

    let createdCollection = false;
    let uploaded = false;
    let savedNote = 'Ball speeds up 5% on each bounce';

    const fetchMock = vi.fn(async (url, options = {}) => {
      const target = String(url);
      const method = options.method || 'GET';
      if (target.includes('/api/media/collections?') && method === 'GET') {
        return jsonResponse({
          collections: createdCollection ? [{ ...collection, item_count: uploaded ? 1 : 0 }] : [],
          next_offset: null,
        });
      }
      if (target.endsWith('/api/media/collections') && method === 'POST') {
        createdCollection = true;
        return jsonResponse(collection, 201);
      }
      if (target.includes(`/api/media/collections/${collection.id}?`) && method === 'GET') {
        return jsonResponse({
          ...collection,
          assets: uploaded ? [uploadedAsset] : [],
          next_offset: null,
        });
      }
      if (target.includes('/api/media/assets?media_type=video') && method === 'GET') {
        return jsonResponse({ assets: uploaded ? [uploadedAsset] : [], next_offset: null });
      }
      if (target.includes(`/api/media/assets/${uploadedAsset.id}/note`) && method === 'GET') {
        return jsonResponse({
          asset_id: uploadedAsset.id,
          title: '',
          auto_summary: 'Neon circle bounces inside rotating ring.',
          user_note: savedNote,
          updated_at: '2026-12-27T00:00:00Z',
        });
      }
      if (target.includes(`/api/media/assets/${uploadedAsset.id}/note`) && method === 'PATCH') {
        savedNote = JSON.parse(options.body).user_note;
        return jsonResponse({
          asset_id: uploadedAsset.id,
          title: '',
          auto_summary: 'Neon circle bounces inside rotating ring.',
          user_note: savedNote,
          updated_at: '2026-12-27T00:01:00Z',
        });
      }
      if (target.includes('/api/media/search?') && method === 'GET') {
        return jsonResponse({
          query: 'ring',
          mode: 'keyword',
          results: [
            {
              id: 'moment-1',
              asset_id: uploadedAsset.id,
              filename: uploadedAsset.filename,
              start_ms: 4000,
              end_ms: 6000,
              description: 'Ball escapes rotating concentric ring',
              proxy_url: 'https://r2.example.test/proxy.mp4',
            },
          ],
        });
      }
      throw new Error(`Unexpected fetch: ${method} ${target}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const sentForms = [];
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
        sentForms.push({ url: this.url, headers: this.headers, form });
        uploaded = true;
        this.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 });
        this.status = 201;
        this.responseText = JSON.stringify({
          asset: uploadedAsset,
          already_exists: false,
          collection_id: collection.id,
        });
        this.onload?.();
      }
    }
    vi.stubGlobal('XMLHttpRequest', FakeXHR);

    renderContent();

    // Quick-create the default 2D geometric physics collection
    const quickCreate = await screen.findByRole('button', { name: /Create “Geometric Physics 2D”/ });
    await user.click(quickCreate);
    expect(await screen.findByRole('tab', { name: /Geometric Physics 2D/ })).toHaveAttribute('aria-selected', 'true');

    // Attach a note and upload a video
    const noteInput = screen.getByLabelText('Upload study note');
    await user.type(noteInput, 'Ball speeds up 5% on each bounce');
    const fileInput = screen.getByLabelText('Upload video files');
    const file = new File([new Uint8Array([1, 2, 3, 4])], 'bouncing-ring.mp4', { type: 'video/mp4' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    expect(await screen.findByText('Uploaded to Drive')).toBeVisible();
    expect(sentForms).toHaveLength(1);
    expect(sentForms[0].url).toMatch(/\/api\/media\/upload$/);
    expect(sentForms[0].headers.Authorization).toBe('Bearer owner-jwt');
    expect(sentForms[0].form.get('collection_id')).toBe(collection.id);
    expect(sentForms[0].form.get('note')).toBe('Ball speeds up 5% on each bounce');

    // Uploaded video appears in the library and opens the player + study notes
    const videoCard = await screen.findByRole('button', { name: /bouncing-ring\.mp4/ });
    await user.click(videoCard);

    const dialog = await screen.findByRole('dialog', { name: 'bouncing-ring.mp4' });
    expect(within(dialog).getByLabelText('bouncing-ring.mp4', { selector: 'video' }))
      .toHaveAttribute('src', 'https://r2.example.test/proxy.mp4');
    expect(await screen.findByText('Neon circle bounces inside rotating ring.')).toBeVisible();
    await waitFor(() => {
      expect(screen.getByLabelText('Notes / source link / mechanics')).toHaveValue('Ball speeds up 5% on each bounce');
    });

    // Close dialog and test searching within the active collection
    await user.click(screen.getByRole('button', { name: 'Close video player' }));
    await user.type(screen.getByLabelText('Search moments and notes'), 'ring');
    await user.click(screen.getByRole('button', { name: 'Search' }));

    expect(await screen.findByText('Ball escapes rotating concentric ring')).toBeVisible();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining(`collection_id=${collection.id}`),
      expect.anything(),
    );
  });
});
