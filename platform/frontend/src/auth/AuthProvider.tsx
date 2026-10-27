import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, ApiError, jsonBody } from '../api/client';
import type { User } from '../types/api';

interface AuthContextValue {
  user: User | null;
  loading: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const token = localStorage.getItem('ros_token');
    if (!token) { setLoading(false); return; }
    api<User>('/api/auth/me').then(setUser).catch((error) => {
      if (error instanceof ApiError && error.status === 401) localStorage.removeItem('ros_token');
      setUser(null);
    }).finally(() => setLoading(false));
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
      localStorage.setItem('ros_token', result.access_token);
      setUser(result.user);
    },
    async logout() {
      try { await api('/api/auth/logout', { method: 'POST' }); } finally {
        localStorage.removeItem('ros_token');
        setUser(null);
      }
    },
  }), [loading, user]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}
