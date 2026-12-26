import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Badge } from '@jasonkeung/design-system/badge';
import { Button } from '@jasonkeung/design-system/button';
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle,
} from '@jasonkeung/design-system/dialog';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogTitle,
} from '@jasonkeung/design-system/alert-dialog';
import { Field, FieldError, FieldLabel } from '@jasonkeung/design-system/field';
import { Input } from '@jasonkeung/design-system/input';
import { toast } from '@jasonkeung/design-system/toast';
import {
  createInferenceKey,
  extractSecret,
  inferenceAdminRequest,
  inferenceBaseUrl,
  normalizeAdminPayload,
  normalizeKeyEntry,
  revokeInferenceKey,
} from './api';

const heading = 'font-(family-name:--font-display) font-semibold tracking-tight uppercase';
const mono = 'font-(family-name:--font-mono)';

function formatShortDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(date);
}

function LoadingSkeleton() {
  return (
    <div aria-busy="true" role="status" aria-label="Loading inference keys" className="space-y-6">
      <div className="h-10 w-full max-w-md rounded-md bg-muted/60" />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="h-10 flex-1 rounded-md bg-muted/60" />
        <div className="h-10 w-32 rounded-md bg-muted/60" />
      </div>
      <div className="divide-y divide-border border-t border-border">
        <div className="h-14 py-3"><div className="h-5 w-48 rounded bg-muted/60" /></div>
        <div className="h-14 py-3"><div className="h-5 w-40 rounded bg-muted/60" /></div>
      </div>
    </div>
  );
}

export default function InferencePanel({ token, onAuthError }) {
  const [state, setState] = useState({ loading: true, error: null, data: null });
  const [name, setName] = useState('');
  const [createError, setCreateError] = useState('');
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [copiedBaseUrl, setCopiedBaseUrl] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState(null);
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState('');
  const nameInputRef = useRef(null);
  const revokeButtonsRef = useRef(new Map());
  const pendingFocusIdRef = useRef(undefined);

  const load = useCallback(async (signal) => {
    setState((prev) => ({ ...prev, loading: !prev.data, error: null }));
    try {
      const raw = await inferenceAdminRequest(token, '', { signal });
      if (!signal?.aborted) {
        setState({ loading: false, error: null, data: normalizeAdminPayload(raw) });
      }
    } catch (failure) {
      if (signal?.aborted) return;
      if (failure?.status === 401 || failure?.status === 403) {
        onAuthError({ status: failure.status, message: failure.detail || '' });
        return;
      }
      setState((prev) => ({
        loading: false,
        error: { status: failure?.status || 0, message: failure?.detail || '' },
        data: prev.data,
      }));
    }
  }, [token, onAuthError]);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    if (pendingFocusIdRef.current === undefined) return;
    const targetId = pendingFocusIdRef.current;
    pendingFocusIdRef.current = undefined;
    const target = targetId ? revokeButtonsRef.current.get(targetId) : nameInputRef.current;
    target?.focus();
  }, [state.data?.keys]);

  async function handleCreate(event) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setCreateError('Enter a name for the key.');
      nameInputRef.current?.focus();
      return;
    }
    setCreateError('');
    setCreating(true);
    try {
      const created = await createInferenceKey(token, trimmed);
      const plaintext = extractSecret(created);
      const normalized = normalizeKeyEntry(created?.key_info ?? created);
      setName('');
      if (plaintext) {
        setCopiedSecret(false);
        setSecret({ name: normalized?.name || trimmed, value: plaintext });
      } else {
        toast.success('Key created.');
      }
      await load();
    } catch (failure) {
      setCreateError(failure?.detail || 'Could not create the key. Try again.');
    } finally {
      setCreating(false);
    }
  }

  async function handleRevoke() {
    if (!revokeTarget) return;
    setRevokeError('');
    setRevoking(true);
    try {
      await revokeInferenceKey(token, revokeTarget.id);
      const currentKeys = state.data?.keys ?? [];
      const index = currentKeys.findIndex(({ id }) => id === revokeTarget.id);
      const remaining = currentKeys.filter(({ id }) => id !== revokeTarget.id);
      pendingFocusIdRef.current = remaining[Math.min(index, remaining.length - 1)]?.id ?? null;
      setRevokeTarget(null);
      toast.success(`Revoked ${revokeTarget.name}.`);
      await load();
    } catch (failure) {
      setRevokeError(failure?.detail || 'Could not revoke the key. Try again.');
    } finally {
      setRevoking(false);
    }
  }

  async function copyText(text, onCopied) {
    try {
      await navigator.clipboard.writeText(text);
      onCopied(true);
      window.setTimeout(() => onCopied(false), 1800);
    } catch {
      toast.error('Could not copy. Select and copy it instead.');
    }
  }

  const keys = state.data?.keys ?? [];
  const models = state.data?.models ?? [];
  const baseUrl = state.data?.baseUrl ?? inferenceBaseUrl();

  return (
    <section aria-labelledby="inference-heading" className="space-y-8">
      <div className="flex flex-wrap items-baseline justify-between gap-4">
        <h1 id="inference-heading" className={`${heading} text-4xl sm:text-5xl`}>Inference</h1>
        <div className="flex min-w-0 items-center gap-2">
          <code className={`${mono} truncate text-sm text-muted-foreground`}>{baseUrl}</code>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Copy endpoint URL"
            title="Copy endpoint URL"
            onClick={() => copyText(baseUrl, setCopiedBaseUrl)}
          >
            {copiedBaseUrl ? <Check aria-hidden="true" className="size-4" /> : <Copy aria-hidden="true" className="size-4" />}
          </Button>
        </div>
      </div>

      {state.error && !state.data ? (
        <div className="space-y-3 border-t border-border pt-6">
          <p role="alert" className="text-sm text-[color:var(--danger-text)]">
            {state.error.message || 'Could not load inference keys.'}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => load()}>
            Try again
          </Button>
        </div>
      ) : state.loading ? (
        <LoadingSkeleton />
      ) : (
        <>
          <form onSubmit={handleCreate} className="flex flex-col gap-3 sm:flex-row sm:items-end" noValidate>
            <Field name="keyName" className="grid min-w-0 flex-1 gap-1.5" invalid={Boolean(createError)}>
              <FieldLabel className="text-sm font-medium">Key name</FieldLabel>
              <Input
                ref={nameInputRef}
                value={name}
                maxLength={100}
                autoComplete="off"
                placeholder="Warp Factory"
                onValueChange={(value) => {
                  setName(value);
                  if (createError) setCreateError('');
                }}
              />
              {createError && <FieldError>{createError}</FieldError>}
            </Field>
            <Button type="submit" disabled={creating || !name.trim()}>
              {creating ? 'Creating…' : 'Create key'}
            </Button>
          </form>

          <div>
            {keys.length > 0 ? (
              <ul className="divide-y divide-border border-t border-border">
                {keys.map((entry) => {
                  const createdLabel = formatShortDate(entry.createdAt);
                  return (
                    <li key={entry.id} className="flex flex-wrap items-center justify-between gap-3 py-3.5">
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate font-medium">{entry.name}</span>
                          {entry.revoked && <Badge variant="destructive">Revoked</Badge>}
                        </div>
                        {(entry.prefix || createdLabel) && (
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
                            {entry.prefix && <code className={mono}>{entry.prefix}</code>}
                            {createdLabel && <span>Created {createdLabel}</span>}
                          </div>
                        )}
                      </div>
                      {!entry.revoked && (
                        <Button
                          ref={(node) => {
                            if (node) revokeButtonsRef.current.set(entry.id, node);
                            else revokeButtonsRef.current.delete(entry.id);
                          }}
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={`Revoke ${entry.name}`}
                          onClick={() => {
                            setRevokeError('');
                            setRevokeTarget(entry);
                          }}
                        >
                          Revoke
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="border-t border-border pt-6 text-sm text-muted-foreground">
                No inference keys yet. Create one above to authenticate requests.
              </p>
            )}
          </div>

          {models.length > 0 && (
            <section aria-labelledby="models-heading" className="border-t border-border pt-6">
              <h2 id="models-heading" className="text-sm font-medium text-muted-foreground">Available models</h2>
              <ul className="mt-3 flex flex-wrap gap-2">
                {models.map((modelId) => (
                  <li key={modelId} className={`${mono} rounded-md bg-muted px-2.5 py-1 text-xs text-foreground`}>
                    {modelId}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      {secret && (
        <Dialog
          defaultOpen
          container={document.getElementById('admin-app')}
          closeOnOutsidePress={false}
          onOpenChange={(open) => { if (!open) setSecret(null); }}
        >
          <DialogContent showCloseButton={false}>
            <DialogTitle>{secret.name}</DialogTitle>
            <DialogDescription>Copy this key now. It will not be shown again.</DialogDescription>
            <Input
              aria-label="New inference key"
              className={mono}
              readOnly
              value={secret.value}
              autoComplete="off"
              spellCheck={false}
            />
            <DialogFooter>
              <DialogClose>Done</DialogClose>
              <Button onClick={() => copyText(secret.value, setCopiedSecret)}>
                {copiedSecret ? 'Copied' : 'Copy key'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {revokeTarget && (
        <AlertDialog
          defaultOpen
          container={document.getElementById('admin-app')}
          dismissible={!revoking}
          onOpenChange={(open) => { if (!open) setRevokeTarget(null); }}
        >
          <AlertDialogContent initialFocus="#admin-cancel-revoke">
            <AlertDialogTitle>Revoke {revokeTarget.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Clients using this key will immediately fail inference requests.
            </AlertDialogDescription>
            {revokeError && <p role="alert" className="text-sm text-destructive">{revokeError}</p>}
            <AlertDialogFooter>
              <AlertDialogCancel id="admin-cancel-revoke" disabled={revoking}>Cancel</AlertDialogCancel>
              <AlertDialogAction variant="destructive" disabled={revoking} onClick={handleRevoke}>
                Revoke key
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </section>
  );
}
