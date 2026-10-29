import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthProvider';
import type { Site, Station } from '../types/api';

interface SiteContextValue {
  sites: Site[];
  stations: Station[];
  site: Site | null;
  siteId: number | null;
  loading: boolean;
  /** 水库列表加载失败；null 表示没有失败。不要把失败当成“没有水库”。 */
  error: string | null;
  /** 测站列表加载失败；null 表示没有失败。不要把失败当成“全部在线”。 */
  stationsError: string | null;
  setSiteId: (siteId: number) => void;
  refreshSites: () => void;
}

const SiteContext = createContext<SiteContextValue | null>(null);

const messageOf = (error: unknown) => (error instanceof Error ? error.message : '请求失败，请稍后重试');

export function SiteProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [sites, setSites] = useState<Site[]>([]);
  const [stations, setStations] = useState<Station[]>([]);
  const [siteId, setSiteIdState] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stationsError, setStationsError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!user) {
      setSites([]); setStations([]); setSiteIdState(null);
      setError(null); setStationsError(null);
      return;
    }
    setLoading(true);
    setError(null);
    api<Site[]>('/api/sites').then((nextSites) => {
      setSites(nextSites);
      setError(null);
      const stored = Number(localStorage.getItem('ros_site_id'));
      const nextId = nextSites.some((site) => site.id === stored) ? stored : nextSites[0]?.id ?? null;
      setSiteIdState(nextId);
    }).catch((cause) => {
      // 失败时保留空列表，但用 error 让页面区分“没有水库”和“请求失败”
      setSites([]);
      setSiteIdState(null);
      setError(messageOf(cause));
    }).finally(() => setLoading(false));
  }, [user, version]);

  useEffect(() => {
    if (!siteId) { setStations([]); setStationsError(null); return; }
    api<Station[]>(`/api/stations?site_id=${siteId}`)
      .then((rows) => { setStations(rows); setStationsError(null); })
      .catch((cause) => { setStations([]); setStationsError(messageOf(cause)); });
  }, [siteId, version]);

  const value = useMemo(() => ({
    sites, stations, site: sites.find((item) => item.id === siteId) ?? null, siteId, loading,
    error, stationsError,
    setSiteId(nextId: number) {
      localStorage.setItem('ros_site_id', String(nextId));
      queryClient.clear();
      setSiteIdState(nextId);
    },
    refreshSites() { setVersion((current) => current + 1); },
  }), [loading, error, stationsError, queryClient, siteId, sites, stations]);
  return <SiteContext.Provider value={value}>{children}</SiteContext.Provider>;
}

export function useSite() {
  const context = useContext(SiteContext);
  if (!context) throw new Error('useSite must be used inside SiteProvider');
  return context;
}
