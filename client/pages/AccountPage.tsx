import { useCallback, useEffect, useState, type FormEvent, type ReactElement } from 'react';
import type { MfaStatus } from '../../src/shared/schemas';
import { api, ApiError } from '../lib/api';
import { Alert, Badge, Button, Card, Field, LoadingState } from '../components/ui';

/**
 * Account security. Enrolment requires the current password; confirmation needs
 * a code; removal needs both. Recovery codes are shown exactly once and only
 * their hashes are stored by the server.
 */
export function AccountPage(): ReactElement {
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [secret, setSecret] = useState<string | null>(null);
  const [otpauthUri, setOtpauthUri] = useState<string | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(async (): Promise<void> => {
    setStatus(await api.mfaStatus());
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    api
      .mfaStatus(controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setStatus(result);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(cause instanceof Error ? cause.message : 'Security settings could not be loaded.');
      });
    return () => controller.abort();
  }, []);

  const run = async (work: () => Promise<string>): Promise<void> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setNotice(await work());
      await reload();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'That change could not be completed.');
    } finally {
      setBusy(false);
    }
  };

  const startEnrollment = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void run(async () => {
      const enrollment = await api.mfaEnroll(password);
      setSecret(enrollment.secret);
      setOtpauthUri(enrollment.otpauthUri);
      setPassword('');
      return 'Scan or enter the setup key in your authenticator app, then confirm with a code.';
    });
  };

  const confirmEnrollment = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void run(async () => {
      const result = await api.mfaConfirm(code);
      setRecoveryCodes(result.recoveryCodes);
      setSecret(null);
      setOtpauthUri(null);
      setCode('');
      return 'Two-factor authentication is now required at sign-in.';
    });
  };

  const disable = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void run(async () => {
      await api.mfaDisable(password, code);
      setPassword('');
      setCode('');
      setRecoveryCodes(null);
      return 'Two-factor authentication was removed from this account.';
    });
  };

  if (loadError) {
    return (
      <Alert tone="danger" title="Security settings unavailable">
        {loadError}
      </Alert>
    );
  }
  if (!status) return <LoadingState label="Loading security settings…" />;

  return (
    <div className="stack">
      <header className="page-heading">
        <div>
          <p className="eyebrow">Account security</p>
          <h1>Two-factor authentication</h1>
          <p className="page-heading__lede">
            A time-based code from an authenticator app is required after your password. Enrolment and removal both need
            your current password, so a stolen session alone cannot change this.
          </p>
        </div>
        <Badge tone={status.enabled ? 'success' : 'warning'}>{status.enabled ? 'Enabled' : 'Not enabled'}</Badge>
      </header>

      {!status.available ? (
        <Alert tone="warning" title="Not configured on this server">
          Set <code>DATA_ENCRYPTION_KEY</code> to a 32-byte key before enrolling; the shared secret is encrypted at rest
          and is never stored in plaintext.
        </Alert>
      ) : null}

      {error ? (
        <Alert tone="danger" title="Not completed">
          {error}
        </Alert>
      ) : null}
      {notice ? (
        <Alert tone="success" title="Saved">
          {notice}
        </Alert>
      ) : null}

      {recoveryCodes ? (
        <Card
          title="Recovery codes"
          description="Each code works once. Store them offline; this is the only time they are shown."
        >
          <ul className="recovery-codes">
            {recoveryCodes.map((value) => (
              <li key={value}>
                <code>{value}</code>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {status.available && !status.enabled && secret ? (
        <Card title="Confirm enrolment" description="Enter the current code from the authenticator app.">
          <p className="muted">Setup key:</p>
          <p>
            <code>{secret}</code>
          </p>
          <p className="muted">Provisioning URI (paste into an authenticator that accepts a URI):</p>
          <p className="code-block">
            <code>{otpauthUri}</code>
          </p>
          <form onSubmit={confirmEnrollment} noValidate>
            <Field label="Authentication code" htmlFor="mfa-confirm-code" required>
              <input
                id="mfa-confirm-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                required
              />
            </Field>
            <Button type="submit" variant="primary" busy={busy}>
              Enable two-factor authentication
            </Button>
          </form>
        </Card>
      ) : null}

      {status.available && !status.enabled && !secret ? (
        <Card title="Enable two-factor authentication" description="Confirm your password to start.">
          <form onSubmit={startEnrollment} noValidate>
            <Field label="Current password" htmlFor="mfa-password" required>
              <input
                id="mfa-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
                minLength={8}
              />
            </Field>
            <Button type="submit" variant="primary" busy={busy}>
              Start enrolment
            </Button>
          </form>
        </Card>
      ) : null}

      {status.available && status.enabled ? (
        <Card
          title="Disable two-factor authentication"
          description={`${status.recoveryCodesRemaining} recovery code${status.recoveryCodesRemaining === 1 ? '' : 's'} remaining. A current code and your password are required.`}
        >
          <form onSubmit={disable} noValidate>
            <Field label="Current password" htmlFor="mfa-disable-password" required>
              <input
                id="mfa-disable-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
                minLength={8}
              />
            </Field>
            <Field label="Authenticator or recovery code" htmlFor="mfa-disable-code" required>
              <input
                id="mfa-disable-code"
                autoComplete="one-time-code"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                required
              />
            </Field>
            <Button type="submit" variant="danger" busy={busy}>
              Remove two-factor authentication
            </Button>
          </form>
        </Card>
      ) : null}
    </div>
  );
}
