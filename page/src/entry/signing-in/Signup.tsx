// Signing up with an e-mail address: through an invitation, and where the server is open to anyone.

import { t, tx } from '../../i18n/index.ts';
import type { CodeVerified } from '../../server/index.ts';
import { useSigninOptions } from '../forms.tsx';
import { boardsLeft, noBoardLeft } from '../mail-words.ts';
import { AuthLayout } from './AuthLayout.tsx';
import { AddressForm, BackToSignIn, CodeStepPage, useCodeFlow } from './code-flow.tsx';
import { createYours } from './fields.tsx';
import { IdentityAbove, useSignupIdentity, type SignupIdentity } from './identity.tsx';
import { ProviderButtons } from './providers.tsx';
import { SignupDetails } from './SignupDetails.tsx';

type SignupDone = { kind: 'details'; address: string; handle: string | null };

const signupDone = ({ address, handle }: Pick<CodeVerified, 'address' | 'handle'>): SignupDone => ({ kind: 'details', address, handle });

/**
 * Signing up through an invitation: the address, the code, then name, handle and password. With a
 * sign-in through another service that waits (`identity`), its line stands on each step and the
 * last asks for no password.
 */
export function InviteWithAddress({ code, fixed, identity: waiting, over }: { code: string; fixed: string | null; identity: SignupIdentity; over: (error: unknown) => boolean }) {
  const options = useSigninOptions();
  const app = options?.appName ?? '';
  const flow = useCodeFlow('signup', signupDone, code);
  const { step, setStep, start } = flow;
  const identity = waiting.kind === 'ready' ? waiting.identity : null;
  const above = <IdentityAbove waiting={waiting} />;

  if (step.kind === 'loading') return <AuthLayout title={t('Checking your invitation…')}>{null}</AuthLayout>;
  if (step.kind === 'address') {
    return (
      <AuthLayout picture title={t('You’re invited')}>
        {above}
        <AddressForm start={start} app={app} options={options} hint={t('We’ll send you a code to confirm it.')} initial={step.address} message={step.message} />
        {!identity && <ProviderButtons providers={options?.providers} invite={code} />}
      </AuthLayout>
    );
  }
  if (step.kind === 'code') {
    return <CodeStepPage flow={flow} step={step} app={app} above={above} lead={tx('We sent a code to {address}.', { address: <strong>{step.address}</strong> })} />;
  }
  return <SignupDetails address={step.address} fixed={step.handle ?? fixed} app={app} options={options} identity={identity} over={over} onExpired={(message) => setStep({ kind: 'address', message, address: step.address })} />;
}

/**
 * /signup: open registration with an e-mail address and its code. Back from another service
 * (`?with=`), the account is made with that sign-in: where the service proved the address, straight
 * to the last step; otherwise the address and its code first. The last step asks for no password then.
 */
export function SignupPage() {
  const options = useSigninOptions();
  const app = options?.appName ?? '';
  const flow = useCodeFlow('signup', signupDone);
  const { step, setStep, start } = flow;
  const { identity: waiting, over } = useSignupIdentity();
  const identity = waiting.kind === 'ready' ? waiting.identity : null;
  const back = <BackToSignIn />;
  const above = <IdentityAbove waiting={waiting} />;

  if (step.kind === 'loading' || !options || waiting.kind === 'loading') return <AuthLayout title={createYours()}>{null}</AuthLayout>;
  // The address the service proved needs no code.
  if (identity && !identity.code && identity.address) {
    return <SignupDetails address={identity.address} fixed={null} app={app} options={options} identity={identity} over={over} onExpired={(message) => setStep({ kind: 'address', message })} />;
  }
  if (options.registration !== 'open' || !options.codes) {
    return (
      <AuthLayout title={createYours()} lead={t('You need an invitation here. Only an admin of {app} can send you one.', { app })}>
        <div className="auth-links">{back}</div>
      </AuthLayout>
    );
  }
  if (step.kind === 'address') {
    // With none left, no field for an address, also for this page opened directly.
    if (options.accountsLeft === 0) {
      return (
        <AuthLayout title={createYours()} lead={<span data-testid="accounts-left">{noBoardLeft()}</span>}>
          <div className="auth-links">{back}</div>
        </AuthLayout>
      );
    }
    const few = boardsLeft(options.accountsLeft);
    const left = few === null ? null : <span data-testid="accounts-left">{few}</span>;
    return (
      <AuthLayout picture title={createYours()} lead={left}>
        {above}
        <AddressForm start={start} app={app} options={options} hint={t('We’ll send you a code to confirm it.')} initial={step.address} message={step.message} />
        {!identity && <ProviderButtons providers={options.providers} />}
        <div className="auth-links">{back}</div>
      </AuthLayout>
    );
  }
  if (step.kind === 'code') {
    return <CodeStepPage flow={flow} step={step} app={app} above={above} lead={tx('We sent a code to {address}.', { address: <strong>{step.address}</strong> })} />;
  }
  return <SignupDetails address={step.address} fixed={step.handle} app={app} options={options} identity={identity} over={over} onExpired={(message) => setStep({ kind: 'address', message, address: step.address })} />;
}
