import { useEffect, useState } from 'react';
import { Users } from 'lucide-react';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogTitle, AlertDialogTrigger,
} from '@jasonkeung/design-system/alert-dialog';
import { Button } from '@jasonkeung/design-system/button';
import { Card } from '@jasonkeung/design-system/card';
import { Field, FieldDescription, FieldLabel } from '@jasonkeung/design-system/field';
import { Input } from '@jasonkeung/design-system/input';
import { Textarea } from '@jasonkeung/design-system/textarea';
import { mediaRequest } from './api';
import PeopleInbox from './PeopleInbox';
import PersonPortraits from './PersonPortraits';
import VisualPeopleInbox from './VisualPeopleInbox';

function PersonForm({ person, onSave, onCancel }) {
  const [name, setName] = useState(person?.name ?? '');
  const [aliases, setAliases] = useState(person?.aliases?.join(', ') ?? '');
  const [relationship, setRelationship] = useState(person?.relationship ?? '');
  const [notes, setNotes] = useState(person?.notes ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    if (!name.trim() || busy) return;
    const aliasList = aliases.split(',').map((alias) => alias.trim()).filter(Boolean);
    if (new Set(aliasList.map((alias) => alias.toLowerCase())).size > 20 || aliasList.some((alias) => [...alias].length > 80)) {
      setError('Enter up to 20 aliases with at most 80 characters each.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onSave({ name: name.trim(), aliases: aliasList, relationship, notes });
      if (!person) {
        setName('');
        setAliases('');
        setRelationship('');
        setNotes('');
      }
    } catch {
      setError('Could not save this person. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="grid gap-4" onSubmit={submit} aria-label={person ? `Edit ${person.name}` : 'Add a person'}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field name="name">
          <FieldLabel>Name</FieldLabel>
          <Input required maxLength={100} value={name} onValueChange={setName} disabled={busy} />
        </Field>
        <Field name="relationship">
          <FieldLabel>Relationship</FieldLabel>
          <Input maxLength={120} value={relationship} onValueChange={setRelationship} disabled={busy} />
        </Field>
      </div>
      <Field name="aliases">
        <FieldLabel>Aliases</FieldLabel>
        <Input value={aliases} onValueChange={setAliases} disabled={busy} />
        <FieldDescription>Separate nicknames with commas.</FieldDescription>
      </Field>
      <Field name="notes">
        <FieldLabel>Notes</FieldLabel>
        <Textarea rows={2} maxLength={1000} value={notes} onValueChange={setNotes} disabled={busy} />
      </Field>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || !name.trim()}>
          {busy ? 'Saving…' : person ? 'Save changes' : 'Add person'}
        </Button>
        {person && <Button variant="ghost" onClick={onCancel} disabled={busy}>Cancel</Button>}
      </div>
    </form>
  );
}

function DeletePerson({ person, onDelete }) {
  const [error, setError] = useState('');
  return (
    <AlertDialog>
      <AlertDialogTrigger render={<Button size="sm" variant="ghost" aria-label={`Delete ${person.name}`} />} onClick={() => setError('')}>
        Delete
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogTitle>Delete {person.name}?</AlertDialogTitle>
        <AlertDialogDescription>Their profile, reference portraits, and visible appearances will be removed. Their transcript lines will become unassigned.</AlertDialogDescription>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            data-agent-confirm={`Delete ${person.name} and clear their speaker assignments`}
            onClick={async () => {
              try {
                await onDelete(person.id);
              } catch {
                setError('Could not delete this person. Try again.');
              }
            }}
          >
            Delete person
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default function PeopleView({ token }) {
  const [people, setPeople] = useState(null);
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [groups, setGroups] = useState([]);
  const [inboxError, setInboxError] = useState('');
  const [inboxBusy, setInboxBusy] = useState(false);
  const [notice, setNotice] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    mediaRequest(token, '/speakers', { signal: controller.signal })
      .then(({ speakers }) => { if (!controller.signal.aborted) setPeople(speakers); })
      .catch(() => { if (!controller.signal.aborted) setError('Could not load people.'); });
    mediaRequest(token, '/people/inbox', { signal: controller.signal })
      .then(({ groups }) => { if (!controller.signal.aborted) setGroups(groups); })
      .catch(() => { if (!controller.signal.aborted) setInboxError('Could not load recurring voices.'); });
    return () => controller.abort();
  }, [token, retry]);

  async function updateInbox(path, body, getNotice) {
    setInboxBusy(true);
    setInboxError('');
    try {
      const result = await mediaRequest(token, path, { method: 'POST', body });
      if (getNotice) setNotice(getNotice(result));
      setRetry((current) => current + 1);
      return true;
    } catch {
      setInboxError('Could not update recurring voices. Try again.');
      setRetry((current) => current + 1);
      return false;
    } finally {
      setInboxBusy(false);
    }
  }

  async function resolveGroup(group, action, assignment) {
    const saved = await updateInbox('/people/inbox/resolve', {
      action,
      sample_ids: group.sample_ids,
      preview_sample_ids: group.previews.map((preview) => preview.sample_id),
      ...assignment,
    }, action === 'assign' ? (result) => ({
      operationId: result.operation_id,
      text: `Assigned to ${result.speaker.name} across ${result.updated_assets} ${result.updated_assets === 1 ? 'video' : 'videos'}.`,
    }) : null);
    if (saved) setGroups((current) => current.filter(({ group_id }) => group_id !== group.group_id));
  }

  async function savePerson(body, id) {
    const saved = await mediaRequest(token, id ? `/speakers/${id}` : '/speakers', { method: id ? 'PATCH' : 'POST', body });
    setPeople((current) => id
      ? current.map((person) => person.id === id ? { ...person, ...saved } : person)
      : [...current, { asset_count: 0, ...saved }]);
    if (id) setEditing((current) => current === id ? null : current);
  }

  async function deletePerson(id) {
    await mediaRequest(token, `/speakers/${id}`, { method: 'DELETE' });
    setPeople((current) => current.filter((person) => person.id !== id));
    setRetry((current) => current + 1);
  }

  return (
    <section className="mx-auto max-w-3xl pt-8">
      <header className="mb-6">
        <h1 className="flex items-center gap-3 font-(family-name:--font-display) text-5xl font-semibold tracking-tight uppercase">
          <Users aria-hidden="true" className="size-7 text-(--accent-primary-hover)" /> People
        </h1>
        <p className="mt-2 text-muted-foreground">Names, nicknames, and notes the library uses to recognize faces and voices.</p>
      </header>
      {error && (
        <div className="flex items-center gap-3">
          <p role="alert">{error}</p>
          <Button variant="outline" onClick={() => { setError(''); setRetry((current) => current + 1); }}>Try again</Button>
        </div>
      )}
      {!error && people === null && <p role="status">Loading people…</p>}
      {(groups.length > 0 || inboxError || notice) && (
        <PeopleInbox groups={groups} people={people ?? []} busy={inboxBusy} notice={notice}
          error={inboxError} onResolve={resolveGroup}
          onUndo={() => updateInbox(`/people/inbox/undo/${notice.operationId}`, undefined,
            () => ({ text: 'Assignment undone.' }))} />
      )}
      <VisualPeopleInbox token={token} revision={retry} onReview={() => setRetry((current) => current + 1)} />
      {people && (
        <>
          <Card className="gap-4 p-5 sm:p-6">
            <h2 className="text-lg font-semibold">Add a person</h2>
            <PersonForm onSave={savePerson} />
          </Card>
          {people.length === 0 && <p className="mt-5 text-muted-foreground">No people added yet.</p>}
          <ul className="mt-5 space-y-3">
            {[...people].sort((a, b) => a.name.localeCompare(b.name)).map((person) => {
              const heard = person.asset_count ?? 0;
              const seen = person.visual_asset_count ?? 0;
              return (
                <li key={person.id}>
                  <Card className="gap-3 p-5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h2 className="text-xl font-semibold wrap-anywhere">{person.name}</h2>
                        <p className="mt-1 font-mono text-xs text-muted-foreground">Heard in {heard} {heard === 1 ? 'clip' : 'clips'} · Seen in {seen} {seen === 1 ? 'clip' : 'clips'}</p>
                      </div>
                      {editing !== person.id && (
                        <div className="flex gap-1">
                          <Button size="sm" variant="ghost" aria-label={`Edit ${person.name}`} onClick={() => setEditing(person.id)}>Edit</Button>
                          <DeletePerson person={person} onDelete={deletePerson} />
                        </div>
                      )}
                    </div>
                    {editing === person.id ? (
                      <PersonForm person={person} onSave={(body) => savePerson(body, person.id)} onCancel={() => setEditing(null)} />
                    ) : (
                      <>
                        {person.aliases?.length > 0 && (
                          <ul aria-label="Aliases" className="flex flex-wrap gap-1.5">
                            {person.aliases.map((alias) => <li key={alias} className="rounded-full bg-muted px-2.5 py-1 text-sm wrap-anywhere">{alias}</li>)}
                          </ul>
                        )}
                        {person.relationship && <p className="text-sm text-muted-foreground wrap-anywhere">{person.relationship}</p>}
                        {person.notes && <p className="text-sm wrap-anywhere whitespace-pre-wrap">{person.notes}</p>}
                      </>
                    )}
                    <PersonPortraits token={token} person={person} onChange={() => setRetry((current) => current + 1)} />
                  </Card>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
