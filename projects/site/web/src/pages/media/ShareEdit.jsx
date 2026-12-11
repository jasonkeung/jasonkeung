import { useEffect, useState } from 'react';
import { Check, Globe, Link2, LockKeyhole, Mail, RotateCw, Share2, X } from 'lucide-react';
import { Button } from '@jasonkeung/design-system/button';
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from '@jasonkeung/design-system/dialog';
import { Field, FieldLabel } from '@jasonkeung/design-system/field';
import { Input } from '@jasonkeung/design-system/input';
import { SegmentedControl, SegmentedControlItem } from '@jasonkeung/design-system/segmented-control';
import { editPath, mediaRequest } from './api';
import { sharedEditUrl } from './routes';

const modes = [
  ['private', LockKeyhole, 'Private', 'Only you and invited Google accounts can watch.'],
  ['link', Link2, 'Anyone with the link', 'No sign-in required. Anyone can forward this link.'],
  ['public', Globe, 'Public', 'Anyone can find and watch this edit in the public gallery.'],
];

function invitation(email, title, url) {
  const subject = encodeURIComponent(`Watch ${title.replace(/[\r\n]+/g, ' ')}`);
  const body = encodeURIComponent(`I shared a video with you. Sign in with ${email} to watch it.\n\n${url}`);
  return `mailto:${encodeURIComponent(email).replace('%40', '@')}?subject=${subject}&body=${body}`;
}

function SharingSettings({ token, edit, saving, setSaving, onSaved }) {
  const path = `${editPath(edit.id)}/sharing`;
  const [saved, setSaved] = useState(null);
  const [mode, setMode] = useState('private');
  const [emails, setEmails] = useState([]);
  const [email, setEmail] = useState('');
  const [rotate, setRotate] = useState(false);
  const [retry, setRetry] = useState(0);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [manualCopy, setManualCopy] = useState(false);

  function apply(settings) {
    setSaved(settings);
    setMode(settings.mode);
    setEmails(settings.emails);
    setEmail('');
    setRotate(false);
  }

  useEffect(() => {
    if (saved) return;
    const controller = new AbortController();
    mediaRequest(token, path, { signal: controller.signal })
      .then((settings) => { if (!controller.signal.aborted) apply(settings); })
      .catch(() => { if (!controller.signal.aborted) setError('Could not load sharing settings.'); });
    return () => controller.abort();
  }, [token, path, retry, saved]);

  if (!saved) return error ? (
    <div>
      <p role="alert" className="mb-2 text-sm text-destructive">{error}</p>
      <Button variant="outline" onClick={() => { setError(''); setRetry((n) => n + 1); }}>Try again</Button>
    </div>
  ) : <p role="status">Loading sharing settings…</p>;

  const restricted = mode === 'private';
  const dirty = mode !== saved.mode || rotate || (restricted && (
    emails.length !== saved.emails.length || emails.some((address) => !saved.emails.includes(address))
  ));
  const viewerUrl = sharedEditUrl(edit.id, saved.token);
  const pendingAddress = restricted && Boolean(email.trim());
  const canShare = !dirty && !pendingAddress && (!restricted || emails.length > 0);

  function clearFeedback() {
    setError('');
    setMessage('');
    setManualCopy(false);
  }

  function add(event) {
    event.preventDefault();
    clearFeedback();
    const address = email.trim().toLowerCase();
    if (emails.includes(address)) {
      setError('That address is already on the list.');
      return;
    }
    setEmails([...emails, address]);
    setEmail('');
  }

  async function save() {
    clearFeedback();
    setSaving(true);
    try {
      const updated = await mediaRequest(token, path, {
        method: 'PUT', body: { mode, emails: restricted ? emails : [], ...(rotate && { rotate: true }) },
      });
      apply(updated);
      onSaved?.(edit.id, updated.mode);
      setMessage(rotate ? 'New link ready. The previous link has expired.' : 'Sharing settings saved.');
    } catch (failure) {
      setError(failure.status === 422 ? 'Check the email addresses and try again.'
        : failure.status === 409 ? 'Wait for the render to finish before sharing.'
          : 'Could not save your sharing settings. Try again.');
    } finally {
      setSaving(false);
    }
  }

  async function copy() {
    clearFeedback();
    try {
      await navigator.clipboard.writeText(viewerUrl);
      setMessage('Viewer link copied.');
    } catch {
      setManualCopy(true);
      setError('Select the viewer link and copy it manually.');
    }
  }

  return (
    <>
      <SegmentedControl aria-label="Who can watch" name="access" orientation="vertical" className="w-full"
        disabled={saving} value={mode} onValueChange={(next) => {
          if (!next) return;
          clearFeedback();
          setMode(next);
          setRotate(false);
        }}>
        {modes.map(([value, Icon, label, description]) => (
          <SegmentedControlItem key={value} value={value} className="justify-start gap-3 px-3 py-2 text-left">
            <Icon aria-hidden="true" className="size-4 shrink-0" />
            <span className="flex-1">
              <span className="block font-semibold">{label}</span>
              <span className="block text-sm font-normal text-muted-foreground">{description}</span>
            </span>
            {mode === value && <Check aria-hidden="true" className="size-4 shrink-0" />}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      {restricted && (
        <div className="space-y-2">
          {emails.length < 100 ? (
            <form onSubmit={add} className="flex items-end gap-2">
              <Field name="invitee" className="min-w-0 flex-1">
                <FieldLabel>Google account email</FieldLabel>
                <Input type="email" autoComplete="off" maxLength={254} required disabled={saving}
                  value={email} onValueChange={(value) => { clearFeedback(); setEmail(value); }} />
              </Field>
              <Button type="submit" variant="outline" disabled={!pendingAddress || saving}>Add</Button>
            </form>
          ) : <p className="text-sm">You can invite up to 100 people.</p>}
          {pendingAddress && <p className="text-sm text-muted-foreground">Add the address to the list before saving.</p>}
          {emails.length > 0 && (
            <>
              <ul aria-label="Viewers" className="max-h-44 divide-y divide-border overflow-y-auto overscroll-contain">
                {emails.map((address) => (
                  <li key={address} className="flex items-center gap-1">
                    <span className="min-w-0 flex-1 text-sm wrap-anywhere">{address}</span>
                    {canShare && <Button variant="ghost" size="icon" aria-label={`Email invite to ${address}`} title="Email invite"
                      render={<a href={invitation(address, edit.title || 'Untitled cut', viewerUrl)} />}>
                      <Mail aria-hidden="true" />
                    </Button>}
                    <Button variant="ghost" size="icon" title="Remove viewer" aria-label={`Remove ${address}`}
                      disabled={saving} onClick={() => { clearFeedback(); setEmails(emails.filter((item) => item !== address)); }}>
                      <X aria-hidden="true" />
                    </Button>
                  </li>
                ))}
              </ul>
              <p className="text-sm text-muted-foreground">
                {dirty || pendingAddress ? 'Save access, then copy the link or open an invitation in your mail app.'
                  : 'Use the envelope to draft an invitation in your mail app. No emails are sent automatically.'}
              </p>
            </>
          )}
        </div>
      )}
      {!restricted && saved.emails.length > 0 && <p className="text-sm">Saving removes the private invite list.</p>}
      {saved.mode === 'link' && mode === 'link' && (
        <Button className="justify-self-start" variant="outline" disabled={saving}
          onClick={() => { clearFeedback(); setRotate(!rotate); }}>
          <RotateCw aria-hidden="true" /> {rotate ? 'Keep current link' : 'Reset link'}
        </Button>
      )}
      {saved.mode === 'link' && dirty && <p className="text-sm">Saving invalidates the current sharing key.</p>}
      {dirty && <p className="text-sm text-muted-foreground">Existing playback URLs may work for up to five minutes after access changes.</p>}
      {manualCopy && <Input aria-label="Viewer link" readOnly data-agent-hidden value={viewerUrl} onFocus={(event) => event.target.select()} />}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {message && <p role="status" className="text-sm">{message}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
        {canShare && <Button variant="outline" onClick={copy} className="mr-auto"><Link2 aria-hidden="true" /> Copy viewer link</Button>}
        <DialogClose variant={dirty ? 'ghost' : 'default'} disabled={saving}>{dirty || email ? 'Cancel' : 'Done'}</DialogClose>
        {dirty && <Button data-agent-confirm="Changes who can watch this edit" onClick={save} disabled={saving || pendingAddress}>
          {saving ? 'Saving…' : 'Save changes'}
        </Button>}
      </div>
    </>
  );
}

export default function ShareEdit({ token, edit, onSaved }) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  return (
    <Dialog container={document.getElementById('media-app')} open={open} closeOnOutsidePress={false}
      onOpenChange={(next, details) => { if (saving) details.cancel(); else setOpen(next); }}>
      <DialogTrigger render={<Button variant="outline" size="sm" />} aria-label={`Share ${edit.title || 'Untitled cut'}`}>
        <Share2 aria-hidden="true" /> Share
      </DialogTrigger>
      <DialogContent className="grid-cols-[minmax(0,1fr)]" showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>Share edit</DialogTitle>
          <DialogDescription className="wrap-anywhere">{edit.title || 'Untitled cut'}</DialogDescription>
        </DialogHeader>
        {open && <SharingSettings token={token} edit={edit} saving={saving} setSaving={setSaving} onSaved={onSaved} />}
      </DialogContent>
    </Dialog>
  );
}
