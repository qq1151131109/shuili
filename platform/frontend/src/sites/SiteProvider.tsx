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
      // 记住当前水库：离线进入时要靠它定位巡检缓存（按 用户+水库 分区）。
      // 持久化只是尽力而为：配额写满时绝不能把刚拿到的列表连带清空。
      if (nextId) {
        try { localStorage.setItem('ros_site_id', String(nextId)); } catch { /* 存不下只影响下次离线，不阻断本次 */ }
      }
      setSiteIdState(nextId);
    }).catch((cause) => {
      // 失败时保留空列表，但用 error 让页面区分“没有水库”和“请求失败”。
      // 离线时沿用上次选中的水库：巡检缓存按 (用户, 水库) 分区，没有 siteId
      // 就取不到本地点位与任务，断网巡检会直接不可用。
      setSites([]);
      const stored = Number(localStorage.getItem('ros_site_id'));
      setSiteIdState(Number.isFinite(stored) && stored > 0 ? stored : null);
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
      // 同上：写入失败只影响下次离线进入，切换本身必须完成。
      try { localStorage.setItem('ros_site_id', String(nextId)); } catch { /* 配额满，忽略 */ }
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
