import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { ApiRequestError, client, setCsrfToken, setUnauthorizedHandler } from './api';

type AuthState = 'checking' | 'anonymous' | 'authenticated';

const AuthContext = createContext<{
  state: AuthState;
  login: (password: string) => Promise<void>;
  logout: () => Promise<void>;
} | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>('checking');
  const queryClient = useQueryClient();

  const becomeAnonymous = useCallback(() => {
    setCsrfToken(null);
    setState('anonymous');
    queryClient.clear();
  }, [queryClient]);

  useEffect(() => {
    setUnauthorizedHandler(becomeAnonymous);
    client
      .session()
      .then((s) => {
        setCsrfToken(s.csrfToken);
        setState('authenticated');
      })
      .catch((err: unknown) => {
        if (!(err instanceof ApiRequestError) || err.status !== 401) console.error(err);
        setState('anonymous');
      });
  }, [becomeAnonymous]);

  const login = useCallback(async (password: string) => {
    const s = await client.login(password);
    setCsrfToken(s.csrfToken);
    setState('authenticated');
  }, []);

  const logout = useCallback(async () => {
    await client.logout().catch(() => {});
    becomeAnonymous();
  }, [becomeAnonymous]);

  return <AuthContext value={{ state, login, logout }}>{children}</AuthContext>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}
