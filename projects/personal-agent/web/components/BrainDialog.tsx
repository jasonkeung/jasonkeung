import { useEffect, useRef, useState } from 'react';
import { Badge } from '@jasonkeung/design-system/badge';
import { Button } from '@jasonkeung/design-system/button';
import { DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@jasonkeung/design-system/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@jasonkeung/design-system/tabs';
import { Textarea } from '@jasonkeung/design-system/textarea';
import { brainDocSchema, brainSlugSchema, type BrainDoc, type BrainSlug } from '../../shared/domain.js';
import { ApiError, errorMessage, type Client } from '../api.js';
import { AudienceChoice } from './Choice.js';

function keepNewest(previous: BrainDoc[], next: BrainDoc[]) {
  const merged = new Map(previous.map(doc => [doc.slug, doc]));
  for (const doc of next) if ((merged.get(doc.slug)?.version ?? 0) <= doc.version) merged.set(doc.slug, doc);
  return [...merged.values()];
}

export default function BrainDialog({ client, revision, open }: { client: Client; revision: number; open: boolean }) {
  const [docs, setDocs] = useState<BrainDoc[]>([]);
  const [drafts, setDrafts] = useState<Partial<Record<BrainSlug, BrainDoc>>>({});
  const [slug, setSlug] = useState<BrainSlug>('MEMORY.md');
  const [confirm, setConfirm] = useState<BrainSlug>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const busy = useRef(false);
  const sharedConfirmedAt = useRef<Partial<Record<BrainSlug, number>>>({});
  const doc = docs.find(item => item.slug === slug);
  const draft = drafts[slug] ?? doc;
  const dirty = Boolean(draft && doc && (draft.content !== doc.content || draft.audience !== doc.audience));
  const conflict = Boolean(draft && doc && drafts[slug] && draft.version < doc.version);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void client.request<BrainDoc[]>('/brain', 'GET', undefined, controller.signal).then(result => {
      if (!controller.signal.aborted) setDocs(previous => keepNewest(previous, result));
    }, failure => {
      if (!controller.signal.aborted) setError(errorMessage(failure));
    });
    return () => controller.abort();
  }, [client, open, revision]);

  function edit(patch: Partial<Pick<BrainDoc, 'audience' | 'content'>>) {
    if (!draft) return;
    setDrafts(previous => ({ ...previous, [slug]: { ...draft, ...patch } }));
    setStatus('');
  }

  async function save(force = false) {
    if (!draft || !doc || busy.current) return;
    if (doc.audience === 'owner_only' && draft.audience === 'shared_safe' && sharedConfirmedAt.current[slug] !== doc.version) {
      setConfirm(slug);
      return;
    }
    busy.current = true;
    setPending(true);
    setError('');
    setStatus('');
    try {
      const updated = await client.request<BrainDoc>(`/brain/${slug}`, 'PUT', {
        content: draft.content, audience: draft.audience, expectedVersion: force ? doc.version : draft.version,
      });
      setDocs(previous => keepNewest(previous, [updated]));
      setDrafts(previous => ({ ...previous, [slug]: undefined }));
      setStatus(`Saved ${slug}.`);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409) {
        const current = brainDocSchema.safeParse(failure.current);
        if (current.success) setDocs(previous => keepNewest(previous, [current.data]));
        else setError(errorMessage(failure));
      } else setError(errorMessage(failure));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return <DialogContent className="sm:max-w-2xl" keepMounted>
    <DialogHeader className="min-w-0">
      <DialogTitle>Markdown Brain</DialogTitle>
      <DialogDescription className="max-w-prose">Edit the memory and guidance available to your Main Agent.</DialogDescription>
    </DialogHeader>
    {error && <p role="alert" className="access-error">{error}</p>}
    {status && <p role="status">{status}</p>}
    {!doc && !error && <p role="status">Loading documents…</p>}
    <Tabs className="min-w-0" value={slug} onValueChange={(value: unknown) => {
      const next = brainSlugSchema.safeParse(value);
      if (next.success) {
        setSlug(next.data);
        setConfirm(undefined);
      }
    }}>
      <TabsList aria-label="Brain documents" className="w-full">
        {brainSlugSchema.options.map(item => <TabsTrigger key={item} value={item} className="min-w-0 px-1 text-xs sm:text-sm">{item}</TabsTrigger>)}
      </TabsList>
      {doc && draft && <TabsContent value={slug} className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span>Audience</span>
            <AudienceChoice label="Brain audience" value={draft.audience} disabled={pending}
              onChange={value => {
                if (value === 'shared_safe' && draft.audience === 'owner_only') setConfirm(slug);
                if (value === 'owner_only') {
                  setConfirm(undefined);
                  edit({ audience: value });
                }
              }} />
          </div>
          <Badge>v{draft.version}</Badge>
        </div>
        {confirm === slug && <div className="grid gap-2 rounded-lg border border-border bg-muted p-3" role="group" aria-label="Confirm audience change">
          <p>Saving as shared safe lets the Main Agent use this document in shared channels.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setConfirm(undefined)}>Keep owner only</Button>
            <Button data-agent-confirm={`Makes ${slug} available in shared channels when saved`} onClick={() => {
              sharedConfirmedAt.current[slug] = doc.version;
              edit({ audience: 'shared_safe' });
              setConfirm(undefined);
            }}>Confirm shared safe</Button>
          </div>
        </div>}
        <label className="grid gap-1">Markdown
          <Textarea name="markdown" className="min-h-44 max-h-[45dvh] font-mono" data-agent-secret={draft.audience === 'owner_only' ? '' : undefined}
            value={draft.content} maxLength={64000} disabled={pending} onChange={event => edit({ content: event.target.value })} />
        </label>
        {conflict && <div className="grid gap-2 rounded-lg border border-border bg-muted p-3">
          <p role="status">Version {doc.version} is on the server. Your draft is still here.</p>
          <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words text-sm" data-agent-secret={doc.audience === 'owner_only' ? '' : undefined}>{doc.content}</pre>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={pending} onClick={() => {
              setDrafts(previous => ({ ...previous, [slug]: undefined }));
              setConfirm(undefined);
              setError('');
            }}>Reload server version</Button>
            <Button disabled={pending || confirm === slug} data-agent-confirm={`Overwrites server version ${doc.version}`}
              onClick={() => void save(true)}>Force save over newer version</Button>
          </div>
        </div>}
        <Button className="justify-self-start" disabled={!dirty || conflict || pending || confirm === slug}
          onClick={() => void save()}>{pending ? 'Saving…' : 'Save'}</Button>
      </TabsContent>}
    </Tabs>
  </DialogContent>;
}
