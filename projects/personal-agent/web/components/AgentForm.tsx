import { useState, type FormEvent } from 'react';
import { Button } from '@jasonkeung/design-system/button';
import { Checkbox } from '@jasonkeung/design-system/checkbox';
import { Input } from '@jasonkeung/design-system/input';
import { agentHarnesses, machineTypes, type Agent, type AgentCreation, type AgentUpdate } from '../../shared/domain.js';
import { errorMessage } from '../api.js';
import { Choice } from './Choice.js';

const harnessOptions = agentHarnesses.filter(value => value !== 'fake').map(value => ({ value, label: value }));
const sandboxOptions = [
  { value: 'new', label: 'Create new Boat box' },
  { value: 'existing', label: 'Use existing box ID' },
];
const machineOptions = machineTypes.map(value => ({ value, label: value }));

function fieldValue(fields: FormData, name: string) {
  return String(fields.get(name) ?? '').trim();
}

function setting(agent: Agent | undefined, key: string) {
  const value = agent?.config?.[key];
  return typeof value === 'string' ? value : '';
}

export function AgentForm({ agent, boatMode, onCreate, onEdit, onClose }: {
  agent?: Agent;
  boatMode: boolean;
  onCreate: (fields: AgentCreation) => Promise<void>;
  onEdit: (id: string, fields: AgentUpdate) => Promise<void>;
  onClose: () => void;
}) {
  const [harness, setHarness] = useState(agent?.harness ?? 'codex');
  const [sandboxMode, setSandboxMode] = useState('new');
  const [machineType, setMachineType] = useState('default');
  const [enabled, setEnabled] = useState(agent?.enabled ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const options = agent && !harnessOptions.some(option => option.value === agent.harness)
    ? [...harnessOptions, { value: agent.harness, label: agent.harness }]
    : harnessOptions;
  const showSandboxId = agent ? agent.adapter === 'boat' : boatMode && sandboxMode === 'existing';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    const name = fieldValue(fields, 'name');
    const model = fieldValue(fields, 'model');
    const sandboxId = fieldValue(fields, 'sandboxId');
    const provider = agentHarnesses.find(value => value === harness);
    if (!name || (!agent && showSandboxId && !sandboxId)) {
      setError(!name ? 'Enter an agent name.' : 'Enter a Boat box ID.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (agent) {
        const description = String(fields.get('description') ?? '');
        const reasoningEffort = fieldValue(fields, 'reasoningEffort');
        await onEdit(agent.id, {
          ...(name !== agent.name ? { name } : {}),
          ...(description !== agent.description ? { description } : {}),
          ...(provider && provider !== agent.harness ? { harness: provider } : {}),
          ...(enabled !== agent.enabled ? { enabled } : {}),
          ...(sandboxId && sandboxId !== agent.sandboxId ? { sandboxId } : {}),
          config: {
            ...(model !== setting(agent, 'model') ? { model: model || null } : {}),
            ...(reasoningEffort !== setting(agent, 'reasoningEffort') ? { reasoningEffort: reasoningEffort || null } : {}),
          },
        });
      } else {
        await onCreate({
          name, harness: provider, model: model || undefined,
          ...(boatMode ? {
            sandboxMode: sandboxMode === 'existing' ? 'existing' : 'new',
            ...(showSandboxId ? { sandboxId } : { machineType: machineTypes.find(value => value === machineType) }),
          } : {}),
        });
      }
      onClose();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="agent-form" aria-label={agent ? 'Edit agent' : 'New agent'} onSubmit={submit}>
      <fieldset className="form-stack" disabled={busy}>
        <label>Agent name
          <Input name="name" defaultValue={agent?.name} placeholder="e.g. Scout, Coder, Trips" maxLength={100} required />
        </label>
        <div className="agent-field"><span aria-hidden="true">Harness</span>
          <Choice label="Harness" value={harness} options={options} onChange={setHarness} disabled={busy} />
        </div>
        {!agent && boatMode && (
          <>
            <div className="agent-field"><span aria-hidden="true">Sandbox</span>
              <Choice label="Sandbox" value={sandboxMode} options={sandboxOptions} onChange={setSandboxMode} disabled={busy} />
            </div>
            {sandboxMode === 'new' && <div className="agent-field"><span aria-hidden="true">Machine size</span>
              <Choice label="Machine size" value={machineType} options={machineOptions} onChange={setMachineType} disabled={busy} />
            </div>}
          </>
        )}
        {showSandboxId && <label>Boat box ID
          <Input name="sandboxId" defaultValue={agent?.sandboxId} placeholder="bx_…" maxLength={200} required={!agent} />
        </label>}
        <label>Model <span className="field-note">(optional)</span>
          <Input name="model" defaultValue={setting(agent, 'model')} placeholder={boatMode ? 'Boat default' : undefined} maxLength={200} />
        </label>
        {agent && (
          <>
            <label>Description
              <Input name="description" defaultValue={agent.description} />
            </label>
            <label>Reasoning effort <span className="field-note">(optional)</span>
              <Input name="reasoningEffort" defaultValue={setting(agent, 'reasoningEffort')} maxLength={200} />
            </label>
            <label className="agent-enabled"><Checkbox className="agent-enabled-control" checked={enabled} onCheckedChange={setEnabled} /> Enabled</label>
          </>
        )}
        <div className="agent-form-actions">
          <Button type="submit" size="sm">
            {agent ? (busy ? 'Saving agent…' : 'Save agent') : (busy ? 'Creating agent…' : 'Create agent')}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
        </div>
      </fieldset>
      {busy && <span className="sr-only" role="status">{agent ? 'Saving agent…' : 'Creating agent…'}</span>}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
