import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Film, LockKeyhole, Play } from 'lucide-react';
import { Button } from '@jasonkeung/design-system/button';
import { mediaRequest, presignedUrl } from './api';
import GoogleSignIn from './GoogleSignIn';
import { formatTimestamp } from './format';

const heading = 'font-(family-name:--font-display) text-4xl font-semibold uppercase leading-none tracking-tight sm:text-5xl';

function LoadError({ retry }) {
  return (
    <div className="space-y-4">
      <p role="alert">Could not load this page. Check your connection and try again.</p>
      <Button variant="outline" onClick={retry}>Try again</Button>
    </div>
  );
}

function PublicEdits() {
  const [edits, setEdits] = useState(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    mediaRequest(null, '/shared/edits', { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setEdits(result.edits); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [attempt]);

  return (
    <>
      <h1 className={heading}>Public films</h1>
      <div className="mt-8">
        {failed ? <LoadError retry={() => { setFailed(false); setAttempt(attempt + 1); }} />
          : !edits ? <p role="status">Loading films…</p>
          : edits.length === 0 ? <p>No public films yet.</p>
          : <ul className="divide-y divide-border border-y border-border">
            {edits.map((edit) => (
              <li key={edit.id}>
                <Link to={`?watch=${encodeURIComponent(edit.id)}`}
                  className="flex items-center gap-4 py-5 hover:underline focus-visible:outline-2 focus-visible:outline-ring">
                  <Play className="size-5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 flex-1 text-xl font-semibold wrap-anywhere">{edit.title || 'Untitled cut'}</span>
                  <span className="font-mono text-sm text-muted-foreground">{formatTimestamp(edit.duration_ms)}</span>
                </Link>
              </li>
            ))}
          </ul>}
      </div>
    </>
  );
}

function SharedPlayer({ editId, shareKey, session, signIn, signOut }) {
  const [edit, setEdit] = useState(null);
  const [failure, setFailure] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const position = useRef(0);
  const token = session?.access_token;

  useEffect(() => {
    if (edit) return;
    const controller = new AbortController();
    mediaRequest(token, `/shared/edits/${encodeURIComponent(editId)}`, {
      signal: controller.signal, method: 'POST', body: shareKey ? { token: shareKey } : {},
    }).then((result) => {
      if (controller.signal.aborted) return;
      const src = presignedUrl(result.output_url);
      if (!src || result.id !== editId) throw new Error('Invalid shared edit');
      setFailure(null);
      setEdit({ title: result.title || 'Untitled cut', duration: formatTimestamp(result.duration_ms), src });
    }).catch((error) => {
      if (!controller.signal.aborted) setFailure(error.status || true);
    });
    return () => controller.abort();
  }, [token, editId, shareKey, attempt, edit]);

  useEffect(() => {
    if (!edit) return;
    const previous = document.title;
    document.title = edit.title;
    return () => { document.title = previous; };
  }, [edit]);

  function retry() {
    setEdit(null);
    setFailure(null);
    setAttempt(attempt + 1);
  }

  if ([401, 403, 404].includes(failure)) return (
    <section className="mx-auto max-w-md space-y-5 py-12 text-center">
      <LockKeyhole aria-hidden="true" className="mx-auto size-8" />
      <h1 className={heading}>Access required</h1>
      {session ? (
        <>
          <p role="alert">This link may have changed, or {session.user?.email || 'this account'} doesn’t have access.
            Ask the owner for a new link or sign in with the invited Google account.</p>
          <Button variant="outline" onClick={signOut}>Sign out</Button>
        </>
      ) : (
        <>
          <p>Sign in with the Google account the owner invited. If you had a viewing link, ask for the latest one.</p>
          <GoogleSignIn signIn={signIn} />
        </>
      )}
    </section>
  );
  if (failure === 'playback') return (
    <div className="space-y-4">
      <p role="alert">Playback stopped. Refresh the viewing link or try a different browser.</p>
      <Button variant="outline" onClick={retry}>Reload film</Button>
    </div>
  );
  if (failure) return <LoadError retry={retry} />;
  if (!edit) return <p role="status">Opening film…</p>;
  return (
    <>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <h1 className={`${heading} min-w-0 wrap-anywhere`}>{edit.title}</h1>
        <span className="font-mono text-sm text-muted-foreground">{edit.duration}</span>
      </div>
      <video src={edit.src} aria-label={edit.title} controls playsInline preload="metadata"
        className="max-h-[75dvh] w-full rounded-xl bg-(--surface-inverse)"
        onLoadedMetadata={(event) => { if (position.current) event.currentTarget.currentTime = position.current; }}
        onError={(event) => {
          position.current = event.currentTarget.currentTime;
          setFailure('playback');
        }} />
    </>
  );
}

export default function SharedEdits({ editId, session, signIn, signOut }) {
  const { pathname, hash } = useLocation();
  const key = new URLSearchParams(hash.slice(1)).get('key');
  const shareKey = key && /^[\w-]{43}$/.test(key) ? key : null;
  return (
    <main className="mx-auto max-w-5xl px-4 pb-12 sm:px-8">
      <meta name="referrer" content="no-referrer" />
      {editId && <meta name="robots" content="noindex" />}
      <nav aria-label="Films" className="mb-10 flex min-h-16 items-center justify-between border-b border-border">
        <Link to={pathname} className="flex items-center gap-2 font-semibold hover:underline">
          <Film aria-hidden="true" className="size-5" /> Drive
        </Link>
        {editId && <Link to="?tab=public" className="py-3 text-sm hover:underline">Public films</Link>}
      </nav>
      {editId ? <SharedPlayer key={`${editId}:${shareKey}:${session?.user?.id}`} editId={editId}
        shareKey={shareKey} session={session} signIn={signIn} signOut={signOut} /> : <PublicEdits />}
    </main>
  );
}
