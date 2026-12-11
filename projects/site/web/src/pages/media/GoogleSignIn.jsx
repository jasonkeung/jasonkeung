import { useState } from 'react';
import { Button } from '@jasonkeung/design-system/button';

export default function GoogleSignIn({ signIn }) {
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);

  async function openSignIn() {
    setOpening(true);
    setFailed(false);
    try {
      await signIn();
    } catch {
      setFailed(true);
    } finally {
      setOpening(false);
    }
  }

  return (
    <>
      <Button size="lg" onClick={openSignIn} disabled={opening}>
        {opening ? 'Opening Google…' : 'Sign in with Google'}
      </Button>
      {failed && <p className="mt-3 text-sm text-destructive" role="alert">Could not sign in. Try again.</p>}
    </>
  );
}
