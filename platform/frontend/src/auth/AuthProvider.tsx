import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, ensureSession, jsonBody, setAccessToken } from '../api/client';
import type { User } from '../types/api';

interface AuthContextValue {
  user: User | null;
  loading: boolean;
  /** 处于离线会话：用户来自本地缓存，接口全部不可用。 */
  offline: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

// 断网巡检的前提是「重新打开 App 还能进去」：整页刷新会丢掉内存里的访问令牌，
// 离线时刷新会话和取用户资料又必然失败。所以缓存最近一次的用户资料，只在确认
// 离线时用它进入只读的离线会话；令牌真过期（401）仍然退回登录页。
const OFFLINE_USER_KEY = 'ros_offline_user_v1';
const OFFLINE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function readCachedUser(): User | null {
  try {
    const raw = localStorage.getItem(OFFLINE_USER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { user?: User; at?: number };
    if (!parsed?.user || !parsed.at) return null;
    if (Date.now() - parsed.at > OFFLINE_TTL_MS) {
      localStorage.removeItem(OFFLINE_USER_KEY);
      return null;
    }
    return parsed.user;
  } catch {
    return null;
  }
}

function cacheUser(user: User) {
  try {
    localStorage.setItem(OFFLINE_USER_KEY, JSON.stringify({ user, at: Date.now() }));
  } catch {
    // 配额满或隐私模式下写不进去，不影响在线使用
  }
}

function clearCachedUser() {
  try {
    localStorage.removeItem(OFFLINE_USER_KEY);
  } catch {
    // 忽略
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    localStorage.removeItem('ros_token');
    if (!document.cookie.includes('ros_session=1')) {
      setLoading(false);
      return;
    }
    const fallBackToOffline = () => {
      const cached = readCachedUser();
      if (!navigator.onLine && cached) {
        setUser(cached);
        setOffline(true);
        return;
      }
      clearCachedUser();
      setUser(null);
      setOffline(false);
    };
    ensureSession()
      .then((token) => token ? api<User>('/api/auth/me') : null)
      .then((current) => {
        if (current) {
          cacheUser(current);
          setUser(current);
          setOffline(false);
          return;
        }
        fallBackToOffline();
      })
      .catch(() => { fallBackToOffline(); })
      .finally(() => setLoading(false));
  }, []);

  // 网络恢复后自动做一次真正的会话校验：通过就退出离线态，401 则退回登录页。
  useEffect(() => {
    if (!offline) return;
    const restore = () => {
      void ensureSession()
        .then((token) => token ? api<User>('/api/auth/me') : null)
        .then((current) => {
          if (!current) return;
          cacheUser(current);
          setUser(current);
          setOffline(false);
        })
        .catch(() => { /* 仍然不可用就继续留在离线态 */ });
    };
    window.addEventListener('online', restore);
    return () => window.removeEventListener('online', restore);
  }, [offline]);

  useEffect(() => {
    const onUnauthorized = () => {
      clearCachedUser();
      setUser(null);
      setOffline(false);
    };
    window.addEventListener('ros:unauthorized', onUnauthorized);
    return () => window.removeEventListener('ros:unauthorized', onUnauthorized);
  }, []);

  const value = useMemo<AuthContextValue>(() => ({
    user,
    loading,
    offline,
    async login(username, password) {
      const result = await api<{ access_token: string; user: User }>('/api/auth/login', {
        method: 'POST', body: jsonBody({ username, password }),
      });
      setAccessToken(result.access_token);
      cacheUser(result.user);
      setUser(result.user);
      setOffline(false);
    },
    async logout() {
      try { await api('/api/auth/logout', { method: 'POST' }); } finally {
        setAccessToken(null);
        clearCachedUser();
        setUser(null);
        setOffline(false);
      }
    },
    async refreshUser() {
      const current = await api<User>('/api/auth/me');
      cacheUser(current);
      setUser(current);
    },
  }), [loading, user, offline]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}
