import { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { Button } from '@jasonkeung/design-system/button';
import { Input } from '@jasonkeung/design-system/input';

const editable = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

export default function SearchBar({ onSearch, onClear, searching, active }) {
  const [value, setValue] = useState('');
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

  function submit(event) {
    event.preventDefault();
    const query = value.trim();
    if (query) onSearch(query);
  }

  function clear() {
    setValue('');
    onClear();
    inputRef.current?.focus();
  }

  return (
    <form ref={formRef} role="search" onSubmit={submit} className="flex w-full max-w-md items-center gap-2">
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
    </form>
  );
}
