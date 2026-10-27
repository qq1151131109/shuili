import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, ensureSession, jsonBody, setAccessToken } from '../api/client';
import type { User } from '../types/api';

interface AuthContextValue {
  user: User | null;
  loading: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    localStorage.removeItem('ros_token');
    if (!document.cookie.includes('ros_session=1')) {
      setLoading(false);
      return;
    }
    ensureSession()
      .then((token) => token ? api<User>('/api/auth/me') : null)
      .then((current) => setUser(current))
      .catch(() => setUser(null))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    const onUnauthorized = () => setUser(null);
    window.addEventListener('ros:unauthorized', onUnauthorized);
    return () => window.removeEventListener('ros:unauthorized', onUnauthorized);
  }, []);

  const value = useMemo<AuthContextValue>(() => ({
    user,
    loading,
    async login(username, password) {
      const result = await api<{ access_token: string; user: User }>('/api/auth/login', {
        method: 'POST', body: jsonBody({ username, password }),
      });
      setAccessToken(result.access_token);
      setUser(result.user);
    },
    async logout() {
      try { await api('/api/auth/logout', { method: 'POST' }); } finally {
        setAccessToken(null);
        setUser(null);
      }
    },
    async refreshUser() {
      const current = await api<User>('/api/auth/me');
      setUser(current);
    },
  }), [loading, user]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}
