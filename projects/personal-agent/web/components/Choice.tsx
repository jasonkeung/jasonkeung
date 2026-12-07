import type { Audience } from '../../shared/domain.js';
import type { ReactNode } from 'react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@jasonkeung/design-system/select';

export interface Option { value: string; label: string }

export function Choice({ label, value, options, onChange, disabled, valueContent }: {
  label: string; value: string | null; options: Option[]; onChange: (value: string) => void; disabled?: boolean;
  valueContent?: ReactNode;
}) {
  return (
    <Select items={options} value={value} onValueChange={(next: string | null) => next !== null && onChange(next)} disabled={disabled}>
      <SelectTrigger aria-label={label} className="choice">
        <SelectValue>{valueContent}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map(option => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

const audienceOptions = [
  { value: 'owner_only', label: 'Owner only' }, { value: 'shared_safe', label: 'Shared safe' },
];

export function AudienceChoice({ label, value, onChange, disabled }: {
  label: string; value: Audience; onChange: (audience: Audience) => void; disabled?: boolean;
}) {
  return <Choice label={label} value={value} options={audienceOptions} disabled={disabled}
    onChange={next => { if (next === 'owner_only' || next === 'shared_safe') onChange(next); }} />;
}
