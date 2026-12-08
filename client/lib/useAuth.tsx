import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import type { SessionUser } from '../../src/shared/schemas';
import { ApiError, api, onUnauthorized, setCsrfToken } from './api';

export type SignInResult = { mfaRequired: false } | { mfaRequired: true; challengeToken: string };

interface AuthContextValue {
  status: 'loading' | 'signed-out' | 'signed-in';
  user: SessionUser | null;
  signIn: (email: string, password: string) => Promise<SignInResult>;
  completeMfa: (challengeToken: string, code: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }): ReactElement {
  const [status, setStatus] = useState<AuthContextValue['status']>('loading');
  const [user, setUser] = useState<SessionUser | null>(null);

  useEffect(() => {
    let cancelled = false;
    onUnauthorized(() => {
      setCsrfToken(null);
      setUser(null);
      setStatus('signed-out');
    });

    api
      .me()
      .then((session) => {
        if (cancelled) return;
        setCsrfToken(session.csrfToken);
        setUser(session.user);
        setStatus('signed-in');
      })
      .catch(() => {
        if (cancelled) return;
        setStatus('signed-out');
      });

    return () => {
      cancelled = true;
      onUnauthorized(null);
    };
  }, []);

  const adopt = useCallback((session: { csrfToken: string; user: SessionUser }) => {
    setCsrfToken(session.csrfToken);
    setUser(session.user);
    setStatus('signed-in');
  }, []);

  const signIn = useCallback(
    async (email: string, password: string): Promise<SignInResult> => {
      const result = await api.login(email, password);
      if ('mfaRequired' in result) return { mfaRequired: true, challengeToken: result.challengeToken };
      adopt(result);
      return { mfaRequired: false };
    },
    [adopt],
  );

  const completeMfa = useCallback(
    async (challengeToken: string, code: string) => {
      adopt(await api.mfaVerify(challengeToken, code));
    },
    [adopt],
  );

  const signOut = useCallback(async () => {
    try {
      await api.logout();
    } catch (error) {
      // A revoked session is still a signed-out session; only surface real faults.
      if (!(error instanceof ApiError) || error.status >= 500) throw error;
    } finally {
      setCsrfToken(null);
      setUser(null);
      setStatus('signed-out');
    }
  }, []);

  const value = useMemo(
    () => ({ status, user, signIn, completeMfa, signOut }),
    [status, user, signIn, completeMfa, signOut],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}
