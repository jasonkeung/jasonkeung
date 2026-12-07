import { useState } from 'react';
import { Button } from '@jasonkeung/design-system/button';
import { Field, FieldLabel } from '@jasonkeung/design-system/field';
import { Textarea } from '@jasonkeung/design-system/textarea';
import { mediaRequest } from './api';

export default function NoteEditor({ token, path, note, label, onSave, onCancel }) {
  const [draft, setDraft] = useState(note?.user_note ?? '');
  const [status, setStatus] = useState('idle');

  async function save(event) {
    event.preventDefault();
    if (status === 'saving' || draft === (note?.user_note ?? '')) return;
    setStatus('saving');
    try {
      const updated = await mediaRequest(token, path, { method: 'PATCH', body: { user_note: draft } });
      setDraft(updated.user_note);
      setStatus('saved');
      onSave(updated);
    } catch {
      setStatus('error');
    }
  }

  return (
    <form className="mt-3 max-w-xl space-y-2" onSubmit={save}>
      <Field name="user_note">
        <FieldLabel>{label}</FieldLabel>
        <Textarea value={draft} onValueChange={(value) => { setDraft(value); setStatus('idle'); }}
          maxLength={2000} rows={2} className="max-h-48" readOnly={status === 'saving'} />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={status === 'saving' || draft === (note?.user_note ?? '')}>
          {status === 'saving' ? 'Saving…' : 'Save note'}
        </Button>
        {onCancel && <Button variant="ghost" size="sm" onClick={onCancel} disabled={status === 'saving'}>Cancel</Button>}
        <span role="status" className="text-sm text-muted-foreground">{status === 'saved' ? 'Note saved' : ''}</span>
      </div>
      {status === 'error' && <p role="alert" className="text-sm text-destructive">Could not save your note. Try again.</p>}
    </form>
  );
}
