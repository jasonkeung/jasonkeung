import { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { Button } from '@jasonkeung/design-system/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@jasonkeung/design-system/select';
import { Input } from '@jasonkeung/design-system/input';
import { mediaRequest } from './api';

const editable = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

const presenceOptions = [
  { value: 'either', label: 'Any' },
  { value: 'visible', label: 'Visible' },
  { value: 'heard', label: 'Heard' },
];

export default function SearchBar({ token, onSearch, onClear, searching, active }) {
  const [value, setValue] = useState('');
  const [person, setPerson] = useState('anyone');
  const [presence, setPresence] = useState('either');
  const [options, setOptions] = useState([{ value: 'anyone', label: 'Anyone' }]);
  const [requested, setRequested] = useState(false);
  const [peopleError, setPeopleError] = useState(false);
  const inputRef = useRef(null);
  const formRef = useRef(null);

  useEffect(() => {
    function shortcuts(event) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = document.activeElement;
      const inSearch = formRef.current?.contains(target);
      if (target?.closest('[role="dialog"]') || (!inSearch && target?.closest(editable))) return;
      if (event.key === '/' && !target?.closest(editable)) {
        event.preventDefault();
        inputRef.current?.focus();
      } else if (event.key === 'Escape' && (active || inSearch)) {
        event.preventDefault();
        setValue('');
        if (active) onClear();
        if (inSearch) target.blur();
      }
    }

    window.addEventListener('keydown', shortcuts);
    return () => window.removeEventListener('keydown', shortcuts);
  }, [active, onClear]);

  useEffect(() => {
    if (!requested) return;
    const controller = new AbortController();
    mediaRequest(token, '/speakers', { signal: controller.signal })
      .then(({ speakers }) => {
        if (controller.signal.aborted) return;
        setOptions([{ value: 'anyone', label: 'Anyone' }, ...speakers.map(({ id, name }) => ({ value: id, label: name }))]);
        setPeopleError(false);
      })
      .catch(() => { if (!controller.signal.aborted) setPeopleError(true); });
    return () => controller.abort();
  }, [token, requested]);

  function submit(event) {
    event.preventDefault();
    const query = value.trim();
    if (query) {
      setRequested(true);
      onSearch(query, undefined, { person, presence });
    }
  }

  function clear() {
    setValue('');
    onClear();
    inputRef.current?.focus();
  }

  return (
    <form ref={formRef} role="search" onSubmit={submit} className="grid w-full max-w-md gap-2">
      <div className="flex items-center gap-2">
        <div className="group relative min-w-0 flex-1">
          <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input ref={inputRef} type="search" name="q" aria-label="Search library" aria-keyshortcuts="/"
            placeholder="Search your library" value={value} onValueChange={setValue}
            className="pr-11 pl-9 [&::-webkit-search-cancel-button]:hidden" />
          {value || active ? (
            <Button type="button" variant="ghost" size="icon" aria-label="Clear search" onClick={clear}
              className="absolute inset-y-0 right-0">
              <X aria-hidden="true" />
            </Button>
          ) : (
            <kbd aria-hidden="true" className="pointer-events-none absolute top-1/2 right-3 hidden -translate-y-1/2 rounded-sm border border-border px-1.5 font-mono text-xs text-muted-foreground group-focus-within:hidden sm:inline">/</kbd>
          )}
        </div>
        <Button type="submit" disabled={searching || !value.trim()}>Search</Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Select name="person" items={options} value={person} onValueChange={setPerson}
          onOpenChange={(open) => { if (open) setRequested(true); }}>
          <SelectTrigger aria-label="Person"><SelectValue /></SelectTrigger>
          <SelectContent>
            {options.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select name="presence" items={presenceOptions} value={presence} onValueChange={setPresence} disabled={person === 'anyone'}>
          <SelectTrigger aria-label="Presence"><SelectValue /></SelectTrigger>
          <SelectContent>
            {presenceOptions.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      {peopleError && <p className="text-xs text-muted-foreground">Could not load people for filtering.</p>}
    </form>
  );
}
