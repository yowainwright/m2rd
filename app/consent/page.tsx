'use client';

import { useMachine } from '@xstate/react';
import Script from 'next/script';
import { Button } from '@/app/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/app/components/ui/card';
import { AUTH_FORM } from '@/app/state/utils';

export default function Consent() {
  const [state, send] = useMachine(AUTH_FORM);
  const submitting = state.matches('submitting') || state.matches('checking');
  const { error } = state.context;
  if (state.matches('success')) return <SignInSuccess />;
  return (
    <main className="mx-auto grid min-h-screen max-w-md content-center px-4">
      <Card>
        <CardHeader>
          <CardTitle>Allow access to m2rd?</CardTitle>
          <p className="text-sm text-muted-foreground">
            The requesting client can render Mermaid and save diagrams to unlisted Gists in your
            GitHub account.
          </p>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-3">
          <Button disabled={submitting} onClick={() => send({ type: 'submit', action: 'allow' })}>
            Allow
          </Button>
          <Button
            disabled={submitting}
            variant="outline"
            onClick={() => send({ type: 'submit', action: 'deny' })}
          >
            Deny
          </Button>
          {error && <p role="alert">{error}</p>}
        </CardContent>
      </Card>
    </main>
  );
}

function SignInSuccess() {
  return (
    <main className="mx-auto grid min-h-screen max-w-md content-center px-4">
      <Card role="status">
        <CardHeader>
          <CardTitle>Success.</CardTitle>
        </CardHeader>
        <CardContent>You can close this tab.</CardContent>
      </Card>
      <Script
        src="https://cdn.jsdelivr.net/npm/canvas-confetti@1.9.4/dist/confetti.browser.min.js"
        integrity="sha384-JSZXO0kKYHTylAsDYTb+7Kg2eUyalm19b8Pydcdf8sQ1cCKYZr9lLahoKT9+LFY5"
        crossOrigin="anonymous"
        referrerPolicy="no-referrer"
        onReady={celebrateSignIn}
      />
    </main>
  );
}

function celebrateSignIn() {
  const confetti = Reflect.get(window, 'confetti');
  if (typeof confetti !== 'function') return;
  confetti({ particleCount: 100, spread: 70, disableForReducedMotion: true });
}
