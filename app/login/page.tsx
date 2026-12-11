'use client';

import { useMachine } from '@xstate/react';
import { Button } from '@/app/components/ui/button';
import { SIGN_IN_FORM } from '@/app/state/utils';

export default function Login() {
  const [state, send] = useMachine(SIGN_IN_FORM);
  const signingIn = state.matches('signingIn');
  const message = state.context.error ?? 'Opening GitHub sign-in…';
  return (
    <main className="mx-auto grid min-h-screen max-w-md content-center gap-4 px-4">
      <p role="status">{message}</p>
      <Button disabled={signingIn} onClick={() => send({ type: 'retry' })}>
        Continue with GitHub
      </Button>
    </main>
  );
}
