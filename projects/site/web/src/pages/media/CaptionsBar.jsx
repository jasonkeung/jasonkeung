import { Button } from '@jasonkeung/design-system/button';
import { captionLanguages } from './captions';

export default function CaptionsBar({ enabled, onToggle, language, onLanguageChange, status, error }) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <Button variant={enabled ? 'secondary' : 'ghost'} size="sm" aria-pressed={enabled} onClick={onToggle}>
        {enabled ? 'Captions on' : 'Captions off'}
      </Button>
      {enabled && (
        <select aria-label="Caption language" value={language} onChange={(event) => onLanguageChange(event.target.value)}
          className="min-h-11 rounded-md border border-input bg-card px-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
          {captionLanguages.map(({ code, label }) => <option key={code} value={code}>{label}</option>)}
        </select>
      )}
      {status === 'loading' && <p role="status" className="text-sm text-muted-foreground">Loading captions…</p>}
      {status === 'empty' && <p role="status" className="text-sm text-muted-foreground">No speech detected in this clip.</p>}
      {error && <p role="alert" className="text-sm text-muted-foreground">{error}</p>}
    </div>
  );
}
