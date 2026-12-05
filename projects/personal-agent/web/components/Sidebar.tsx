import { useState, type FormEvent } from 'react';
import { Button } from '@jasonkeung/design-system/button';
import { Input } from '@jasonkeung/design-system/input';
import { Box, Check, ChevronRight, Hash, LogOut, Plus } from 'lucide-react';
import type { Channel, Target } from '../../shared/domain.js';
import { errorMessage } from '../api.js';

interface NavigationProps {
  channels: Channel[];
  current: string;
  onChannel: (id: string) => void;
  targets: Target[];
  targetId: string;
  onTarget: (id: string) => void;
  onCreate: (name: string) => Promise<void>;
  onSignOut?: () => void;
  mobile: boolean;
  hidden: boolean;
}

export function Sidebar({ channels, current, onChannel, targets, targetId, onTarget, onCreate, onSignOut, mobile, hidden }: NavigationProps) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await onCreate(name.trim());
      setName('');
      setCreating(false);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside id="workspace-sidebar" className="sidebar" hidden={hidden}>
      <nav className="navigation" aria-label="Workspace navigation">
        <div className="navigation-heading">
          <h2>Channels</h2>
          <Button type="button" className="new-channel" variant="ghost" size={mobile ? 'sm' : 'icon'} aria-label="New channel"
            aria-expanded={creating} onClick={() => setCreating(!creating)}>
            <Plus aria-hidden="true" />{mobile && 'New channel'}
          </Button>
        </div>
        {creating && (
          <form className="form-stack channel-form" onSubmit={submit}>
            <Input className="w-full" aria-label="Channel name" placeholder="Channel name" value={name}
              onChange={(event: React.ChangeEvent<HTMLInputElement>) => setName(event.target.value)} maxLength={100} />
            <Button type="submit" disabled={busy || !name.trim()}>Create channel</Button>
            {error && <p role="alert">{error}</p>}
          </form>
        )}
        <ul>
          {channels.map(channel => (
            <li key={channel.id}>
              <Button type="button" className="navigation-item" variant="ghost" aria-current={current === channel.id ? 'page' : undefined}
                aria-label={channel.name} aria-description={mobile ? channel.description || undefined : undefined} onClick={() => onChannel(channel.id)}>
                <Hash aria-hidden="true" />
                <span>{channel.name}{mobile && channel.description && <small>{channel.description}</small>}</span>
                {mobile && <ChevronRight className="row-end" aria-hidden="true" />}
              </Button>
            </li>
          ))}
        </ul>
        <div className="navigation-heading target-heading"><h2>Targets</h2></div>
        <ul>
          {targets.map(target => (
            <li key={target.id}>
              <Button type="button" className="navigation-item target-item" variant="ghost" aria-pressed={targetId === target.id} disabled={!target.enabled} onClick={() => onTarget(target.id)}>
                <Box aria-hidden="true" />
                <span>{target.name}<small>{target.harness} · {target.adapter}</small></span>
                {mobile && targetId === target.id && <Check className="row-end target-check" aria-hidden="true" />}
              </Button>
            </li>
          ))}
        </ul>
        {onSignOut && (
          <Button type="button" className="navigation-item sign-out" variant="ghost" onClick={onSignOut}>
            <LogOut aria-hidden="true" /> Sign out
          </Button>
        )}
      </nav>
    </aside>
  );
}
