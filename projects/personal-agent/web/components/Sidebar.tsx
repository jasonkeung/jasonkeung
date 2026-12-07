import { lazy, Suspense, useState, type FormEvent } from 'react';
import { Button } from '@jasonkeung/design-system/button';
import { Dialog, DialogTrigger } from '@jasonkeung/design-system/dialog';
import { Input } from '@jasonkeung/design-system/input';
import { SegmentedControl, SegmentedControlItem } from '@jasonkeung/design-system/segmented-control';
import { BookOpen, Box, Cable, CalendarClock, ChevronRight, Hash, Lock, LogOut, Pencil, Plus } from 'lucide-react';
import type { Agent, AgentCreation, AgentUpdate, Channel } from '../../shared/domain.js';
import { errorMessage, type Client } from '../api.js';
import { isTheme, type Theme } from '../theme.js';
import { AgentForm } from './AgentForm.js';

const CommitmentsDialog = lazy(() => import('./CommitmentsDialog.js'));
const BrainDialog = lazy(() => import('./BrainDialog.js'));

interface NavigationProps {
  channels: Channel[];
  client: Client;
  ownerId?: string;
  canProvision?: boolean;
  canEditBrain?: boolean;
  commitmentRevision: number;
  brainRevision: number;
  selectedThread?: string;
  onJump: (channel: string, thread: string) => void;
  current: string;
  onChannel: (id: string) => void;
  agents: Agent[];
  boatMode?: boolean;
  onCreateAgent: (fields: AgentCreation) => Promise<void>;
  onEditAgent: (id: string, fields: AgentUpdate) => Promise<void>;
  onCreate: (name: string) => Promise<void>;
  onSignOut?: () => void;
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
  mobile: boolean;
  hidden: boolean;
}

export function Sidebar({
  channels, client, ownerId, canProvision, current, onChannel, agents, boatMode, onCreateAgent, onEditAgent,
  onCreate, onSignOut, theme, onThemeChange, mobile, hidden,
  canEditBrain, commitmentRevision, brainRevision, selectedThread, onJump,
}: NavigationProps) {
  const [commitmentsOpen, setCommitmentsOpen] = useState(false);
  const [brainOpen, setBrainOpen] = useState(false);
  const [brainOpened, setBrainOpened] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [editor, setEditor] = useState('');
  const agentForm = { client, channels, canProvision: canProvision !== false, boatMode: boatMode === true, onCreate: onCreateAgent, onEdit: onEditAgent, onClose: () => setEditor('') };

  function toggleEditor(id: string) {
    setEditor(current => current === id ? '' : id);
  }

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
          {channels.map(channel => {
            const Icon = channel.personalOnly ? Lock : Hash;
            const label = channel.personalOnly ? `${channel.name} (Private)` : channel.name;
            return (
              <li key={channel.id}>
                <Button type="button" className="navigation-item" variant="ghost" aria-current={current === channel.id ? 'page' : undefined}
                  aria-label={label} aria-description={mobile ? channel.description || undefined : undefined} onClick={() => onChannel(channel.id)}>
                  <Icon aria-hidden="true" />
                  <span>{channel.name}{channel.personalOnly && <small className="technical">Private</small>}
                    {mobile && channel.description && <small>{channel.description}</small>}</span>
                  {mobile && <ChevronRight className="row-end" aria-hidden="true" />}
                </Button>
              </li>
            );
          })}
        </ul>
        <div className="grid gap-1">
          <Dialog open={commitmentsOpen} onOpenChange={setCommitmentsOpen}>
            <DialogTrigger render={<Button type="button" className="navigation-item" variant="ghost" />}>
              <CalendarClock aria-hidden="true" /><span>Commitments</span>
            </DialogTrigger>
            {commitmentsOpen && <Suspense fallback={null}>
              <CommitmentsDialog client={client} ownerId={ownerId} channelId={current} selectedThread={selectedThread}
                revision={commitmentRevision} onJump={(channel, thread) => {
                  setCommitmentsOpen(false);
                  onJump(channel, thread);
                }} />
            </Suspense>}
          </Dialog>
          {canEditBrain && <Dialog open={brainOpen} onOpenChange={open => {
            if (open) setBrainOpened(true);
            setBrainOpen(open);
          }}>
            <DialogTrigger render={<Button type="button" className="navigation-item" variant="ghost" />}>
              <BookOpen aria-hidden="true" /><span>Brain</span>
            </DialogTrigger>
            {brainOpened && <Suspense fallback={null}><BrainDialog client={client} revision={brainRevision} open={brainOpen} /></Suspense>}
          </Dialog>}
        </div>
        <div className="navigation-heading agent-heading">
          <h2>Agents</h2>
          <Button type="button" className="new-agent" variant="ghost" size={mobile ? 'sm' : 'icon'} aria-label="New agent"
            aria-expanded={editor === 'new'} disabled={boatMode === undefined} onClick={() => toggleEditor('new')}>
            <Plus aria-hidden="true" />{mobile && 'New agent'}
          </Button>
        </div>
        {editor === 'new' && <AgentForm key="new" {...agentForm} />}
        <ul>
          {agents.map(agent => {
            const external = agent.actorKind === 'external_agent';
            const Icon = external ? Cable : Box;
            const caption = [`@${agent.handle ?? agent.id}`, external ? 'External · MCP' : agent.harness, !agent.enabled && 'Disabled'].filter(Boolean).join(' · ');
            return (
              <li key={agent.id}>
                <div className="agent-row">
                  <div className="navigation-item agent-item">
                    <Icon size={16} aria-hidden="true" />
                    <span>{agent.name}<small className="technical">{caption}</small></span>
                  </div>
                  {(!ownerId || ownerId === agent.ownerUserId) && <Button type="button" className="edit-agent" variant="ghost" size="icon"
                    aria-label={`Edit ${agent.name}`} aria-expanded={editor === agent.id} onClick={() => toggleEditor(agent.id)}>
                    <Pencil aria-hidden="true" />
                  </Button>}
                </div>
                {editor === agent.id && <AgentForm {...agentForm} agent={agent} />}
              </li>
            );
          })}
        </ul>
      </nav>
      <footer className="sidebar-settings">
        <SegmentedControl aria-label="Theme" value={theme} className="theme-control"
          onValueChange={value => { if (isTheme(value)) onThemeChange(value); }}>
          <SegmentedControlItem value="light">Light</SegmentedControlItem>
          <SegmentedControlItem value="dark">Dark</SegmentedControlItem>
          <SegmentedControlItem value="jaycee">Jaycee</SegmentedControlItem>
        </SegmentedControl>
        {onSignOut && (
          <Button type="button" className="sign-out" variant="ghost" onClick={onSignOut}>
            <LogOut aria-hidden="true" /> Sign out
          </Button>
        )}
      </footer>
    </aside>
  );
}
