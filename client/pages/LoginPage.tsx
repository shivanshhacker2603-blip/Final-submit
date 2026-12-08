import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { ApiError } from '../lib/api';
import { useAuth } from '../lib/useAuth';
import { navigateTo } from '../lib/useHashRoute';
import { Alert, Button, Card, Field } from '../components/ui';

export function LoginPage(): ReactElement {
  const { signIn, completeMfa } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Second step: a password-valid login with MFA enabled receives a challenge,
  // never a session, until the code is verified.
  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  const [code, setCode] = useState('');

  // The alert announces the failure; focus then moves to the field to fix so a
  // keyboard user is not left at the bottom of the form guessing.
  useEffect(() => {
    if (!error) return;
    const target = fields.email ? 'email' : fields.password ? 'password' : challengeToken ? 'mfa-code' : null;
    if (target) document.getElementById(target)?.focus();
  }, [error, fields, challengeToken]);

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setFields({});
    try {
      const result = await signIn(email, password);
      if (result.mfaRequired) {
        setChallengeToken(result.challengeToken);
        setCode('');
        return;
      }
      navigateTo('/incidents');
    } catch (cause) {
      if (cause instanceof ApiError) {
        setError(cause.message);
        setFields(cause.fields);
      } else {
        setError('Could not reach the server. Check your connection and try again.');
      }
    } finally {
      setBusy(false);
    }
  };

  const submitCode = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!challengeToken) return;
    setBusy(true);
    setError(null);
    try {
      await completeMfa(challengeToken, code);
      navigateTo('/incidents');
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Could not verify that code. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-layout">
      <div className="auth-layout__intro">
        <p className="eyebrow">Coordination console</p>
        <h1>Turn a messy report into a verified action.</h1>
        <p>
          Lifeline Bridge reads field reports — typed, spoken or photographed — extracts the facts that matter, checks
          them against independent signals, and proposes a ranked response plan for a human to approve.
        </p>
        <ul className="feature-list">
          <li>Structured extraction with a transparent, auditable schema.</li>
          <li>Corroboration against weather, traffic and partner signals.</li>
          <li>Human approval before anything is dispatched.</li>
        </ul>
        <a className="link-arrow" href="#/report">
          Need help now? Submit a report without signing in<span aria-hidden="true"> →</span>
        </a>
      </div>

      <Card
        title={challengeToken ? 'Two-factor verification' : 'Operator sign in'}
        description={
          challengeToken
            ? 'Enter the 6-digit code from your authenticator app, or one of your recovery codes.'
            : 'Accounts are created by an administrator with the seed script.'
        }
      >
        {challengeToken ? (
          <form onSubmit={(event) => void submitCode(event)} noValidate>
            {error ? (
              <Alert tone="danger" title="Verification failed">
                {error}
              </Alert>
            ) : null}
            <Field label="Authentication code" htmlFor="mfa-code" hint="6 digits, or XXXX-XXXX-XXXX-XXXX" required>
              <input
                id="mfa-code"
                name="code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                value={code}
                onChange={(event) => setCode(event.target.value)}
              />
            </Field>
            <Button type="submit" variant="primary" busy={busy} className="btn--block">
              Verify and sign in
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setChallengeToken(null);
                setError(null);
              }}
            >
              Start over
            </Button>
          </form>
        ) : (
          <form onSubmit={(event) => void submit(event)} noValidate>
            {error ? (
              <Alert tone="danger" title="Sign in failed">
                {error}
              </Alert>
            ) : null}

            <Field label="Email address" htmlFor="email" error={fields.email} required>
              <input
                id="email"
                name="email"
                type="email"
                autoComplete="username"
                inputMode="email"
                required
                value={email}
                aria-invalid={fields.email ? true : undefined}
                aria-describedby={fields.email ? 'email-error' : undefined}
                onChange={(event) => setEmail(event.target.value)}
              />
            </Field>

            <Field label="Password" htmlFor="password" error={fields.password} required>
              <input
                id="password"
                name="password"
                type="password"
                autoComplete="current-password"
                required
                minLength={8}
                value={password}
                aria-invalid={fields.password ? true : undefined}
                onChange={(event) => setPassword(event.target.value)}
              />
            </Field>

            <Button type="submit" variant="primary" busy={busy} className="btn--block">
              Sign in
            </Button>
          </form>
        )}
      </Card>
    </div>
  );
}
