import { useEffect, useState } from 'react';
import { Badge } from '@jasonkeung/design-system/badge';
import { Button } from '@jasonkeung/design-system/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@jasonkeung/design-system/dialog';
import { Input } from '@jasonkeung/design-system/input';
import { Users } from 'lucide-react';
import type { ChannelAccess } from '../../shared/domain.js';
import { errorMessage, type Client } from '../api.js';
import { Choice } from './Choice.js';

const policies = [
  { value: 'owner_only', label: 'Owner only' },
  { value: 'channel_members', label: 'Channel members' },
];

export function ChannelAccessModal({ channelId, channelName, client, revision }: {
  channelId: string; channelName: string; client: Client; revision: number;
}) {
  const [open, setOpen] = useState(false);
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger aria-label="Channel access" render={<Button type="button" variant="ghost" size="icon" />}>
      <Users aria-hidden="true" />
    </DialogTrigger>
    <DialogContent>
      <DialogTitle>Channel access</DialogTitle>
      <DialogDescription className="break-words">Members and agent permissions for #{channelName}.</DialogDescription>
      {open && <AccessSettings channelId={channelId} client={client} revision={revision} />}
    </DialogContent>
  </Dialog>;
}

function AccessSettings({ channelId, client, revision }: { channelId: string; client: Client; revision: number }) {
  const [data, setData] = useState<ChannelAccess>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [link, setLink] = useState<{ id: string; url: string }>();
  const [removing, setRemoving] = useState<string>();
  const path = `/channels/${channelId}`;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void client.request<ChannelAccess>(`${path}/members`, 'GET', undefined, signal).then(next => {
      if (!signal.aborted) setData(next);
    }, failure => {
      if (!signal.aborted) setError(errorMessage(failure));
    });
    return () => controller.abort();
  }, [client, path, revision]);

  async function mutate(action: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    setStatus('');
    try {
      await action();
      setData(await client.request<ChannelAccess>(`${path}/members`));
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return <div className="access-settings">
    {error && <p className="access-error" role="alert">{error}</p>}
    {status && <p role="status">{status}</p>}
    {!data && !error && <p role="status">Loading channel access…</p>}
    {data && <>
      <section>
        <h3>Members</h3>
        <ul className="access-list">
          {data.members.map(member => <li key={member.userId}>
            <span className="access-item"><strong>{member.name}</strong><small>@{member.handle}</small></span>
            {member.role === 'owner' ? <Badge>Owner</Badge> : data.canManage && (removing === member.userId ?
              <div className="access-actions">
                <Button size="sm" variant="outline" disabled={busy} onClick={() => setRemoving(undefined)}>Cancel</Button>
                <Button size="sm" variant="destructive" disabled={busy} onClick={() => void mutate(async () => {
                  await client.request(`${path}/members/${member.userId}`, 'DELETE');
                  setRemoving(undefined);
                  setStatus(`${member.name} was removed.`);
                })}>Confirm removal</Button>
              </div> : <Button size="sm" variant="ghost" disabled={busy} aria-label={`Remove ${member.name}`}
                onClick={() => setRemoving(member.userId)}>Remove</Button>)}
          </li>)}
        </ul>
      </section>
      {data.canManage && <section>
        <div className="access-actions"><h3>Invites</h3>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void mutate(async () => {
            const { code, invite } = await client.request<{ code: string; invite: { id: string } }>(`${path}/invites`, 'POST',
              { maxUses: 1, expiresInHours: 24 });
            const url = new URL('/', window.location.origin);
            url.searchParams.set('invite', code);
            setLink({ id: invite.id, url: url.href });
          })}>Create invite link</Button>
        </div>
        {link && <div className="form-stack">
          <label>Invite link<Input className="w-full" value={link.url} readOnly data-agent-secret /></label>
          <Button size="sm" variant="outline" onClick={async () => {
            try {
              await navigator.clipboard.writeText(link.url);
              setStatus('Invite link copied.');
            } catch {
              setStatus('Select the invite link to copy it.');
            }
          }}>Copy invite link</Button>
        </div>}
        {data.invites.length ? <ul className="access-list">
          {data.invites.map(invite => <li key={invite.id}>
            <span className="access-item"><strong>{invite.maxUses - invite.uses} remaining use{invite.maxUses - invite.uses === 1 ? '' : 's'}</strong>
              {invite.expiresAt && <small>Expires {new Date(invite.expiresAt).toLocaleString()}</small>}</span>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void mutate(async () => {
              await client.request(`${path}/invites/${invite.id}`, 'DELETE');
              setLink(previous => previous?.id === invite.id ? undefined : previous);
              setStatus('Invite revoked.');
            })}>Revoke invite</Button>
          </li>)}
        </ul> : <p>No active invites.</p>}
      </section>}
      <section>
        <h3>Agent invocation</h3>
        {data.agentPolicies.length ? <ul className="access-list">
          {data.agentPolicies.map(policy => <li key={policy.targetId}>
            <strong>{policy.name}</strong>
            <Choice label={`Invocation policy for ${policy.name}`} value={policy.invokePolicy} options={policies}
              disabled={!policy.canEdit || busy} onChange={invokePolicy => void mutate(() =>
                client.request(`${path}/agents/${policy.targetId}/policy`, 'PUT', { invokePolicy }))} />
          </li>)}
        </ul> : <p>No internal agents.</p>}
      </section>
    </>}
  </div>;
}
