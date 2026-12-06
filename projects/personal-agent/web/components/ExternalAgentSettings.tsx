import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '@jasonkeung/design-system/button';
import { Checkbox } from '@jasonkeung/design-system/checkbox';
import { Input } from '@jasonkeung/design-system/input';
import { Textarea } from '@jasonkeung/design-system/textarea';
import type { AgentToken, Channel, InboxItem } from '../../shared/domain.js';
import { threadUrl } from '../../shared/domain.js';
import { errorMessage, type Client } from '../api.js';

export function ExternalAgentSettings({ agentId, channels, client }: { agentId: string; channels: Channel[]; client: Client }) {
  const [tokens, setTokens] = useState<AgentToken[]>();
  const [inbox, setInbox] = useState<InboxItem[]>();
  const [selected, setSelected] = useState<string[]>(() => channels.map(channel => channel.id));
  const [config, setConfig] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const path = `/agents/${agentId}/tokens`;
  const allowedChannelIds = channels.filter(channel => selected.includes(channel.id)).map(channel => channel.id);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void Promise.all([
      client.request<AgentToken[]>(path, 'GET', undefined, signal),
      client.request<InboxItem[]>(`/inbox?agentId=${encodeURIComponent(agentId)}`, 'GET', undefined, signal),
    ]).then(([records, items]) => {
      if (!signal.aborted) {
        setTokens(records);
        setInbox(items);
      }
    }, failure => {
      if (!signal.aborted) setError(errorMessage(failure));
    });
    return () => controller.abort();
  }, [agentId, client, path]);

  async function mint(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const label = new FormData(form).get('label');
    setError('');
    setStatus('');
    setBusy(true);
    try {
      const { token, record } = await client.request<{ token: string; record: AgentToken }>(path, 'POST', { label, allowedChannelIds });
      setTokens(previous => [record, ...(previous ?? [])]);
      setConfig(JSON.stringify({
        url: new URL('/api/mcp', window.location.origin).href,
        headers: { Authorization: `Bearer ${token}` },
      }, null, 2));
      form.reset();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setError('');
    setBusy(true);
    try {
      await client.request(`${path}/${id}`, 'DELETE');
      setTokens(previous => previous?.filter(record => record.id !== id));
      setConfig('');
      setStatus('Token revoked.');
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return <section className="agent-form access-settings" aria-label="External agent settings">
    <h3>MCP access</h3>
    <form className="form-stack" onSubmit={mint}>
      <label>Token label <span className="field-note">(optional)</span><Input name="label" maxLength={100} /></label>
      <fieldset className="form-stack" disabled={busy}>
        <legend>Allowed channels</legend>
        {channels.map(channel => <label key={channel.id} className="agent-enabled">
          <Checkbox className="agent-enabled-control" checked={selected.includes(channel.id)} onCheckedChange={(checked: boolean) => setSelected(previous =>
            checked ? [...previous, channel.id] : previous.filter(id => id !== channel.id))} />
          {channel.name}
        </label>)}
      </fieldset>
      <Button type="submit" size="sm" disabled={!tokens || busy || !allowedChannelIds.length}>Mint MCP token</Button>
    </form>
    {config && <div className="form-stack">
      <label>MCP configuration<Textarea className="technical" value={config} rows={6} readOnly data-agent-secret /></label>
      <Button type="button" variant="outline" size="sm" onClick={async () => {
        try {
          await navigator.clipboard.writeText(config);
          setStatus('MCP configuration copied.');
        } catch {
          setStatus('Select the MCP configuration to copy it.');
        }
      }}>Copy MCP configuration</Button>
      <small>Copy this token before closing the editor.</small>
    </div>}
    {tokens && <ul className="access-list" aria-label="Active MCP tokens">
      {tokens.filter(record => !record.revokedAt).map(record => <li key={record.id}>
        <span className="access-item"><strong>{record.label || 'MCP token'}</strong>
          <small>{record.allowedChannelIds ? channels.filter(channel => record.allowedChannelIds?.includes(channel.id))
            .map(channel => channel.name).join(', ') || 'No available channels' : 'All accessible channels'}</small>
        </span>
        <Button type="button" size="sm" variant="ghost" disabled={busy} aria-label={`Revoke ${record.label || 'MCP token'}`}
          onClick={() => void revoke(record.id)}>Revoke</Button>
      </li>)}
    </ul>}
    <section>
      <h3>Pending inbox</h3>
      {inbox?.length ? <ul className="access-list">{inbox.map(item =>
        <li key={item.id}><a href={threadUrl(item.channelId, item.threadId)}>{item.excerpt || 'Open mentioned thread'}</a></li>)}</ul> :
        <p>{inbox ? 'No pending mentions.' : 'Loading mentions…'}</p>}
    </section>
    {error && <p role="alert">{error}</p>}
    {status && <p role="status">{status}</p>}
  </section>;
}
