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
  setSiteId: (siteId: number) => void;
  refreshSites: () => void;
}

const SiteContext = createContext<SiteContextValue | null>(null);

export function SiteProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [sites, setSites] = useState<Site[]>([]);
  const [stations, setStations] = useState<Station[]>([]);
  const [siteId, setSiteIdState] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!user) { setSites([]); setStations([]); setSiteIdState(null); return; }
    setLoading(true);
    api<Site[]>('/api/sites').then((nextSites) => {
      setSites(nextSites);
      const stored = Number(localStorage.getItem('ros_site_id'));
      const nextId = nextSites.some((site) => site.id === stored) ? stored : nextSites[0]?.id ?? null;
      setSiteIdState(nextId);
    }).finally(() => setLoading(false));
  }, [user, version]);

  useEffect(() => {
    if (!siteId) { setStations([]); return; }
    api<Station[]>(`/api/stations?site_id=${siteId}`).then(setStations).catch(() => setStations([]));
  }, [siteId, version]);

  const value = useMemo(() => ({
    sites, stations, site: sites.find((item) => item.id === siteId) ?? null, siteId, loading,
    setSiteId(nextId: number) {
      localStorage.setItem('ros_site_id', String(nextId));
      queryClient.clear();
      setSiteIdState(nextId);
    },
    refreshSites() { setVersion((current) => current + 1); },
  }), [loading, queryClient, siteId, sites, stations]);
  return <SiteContext.Provider value={value}>{children}</SiteContext.Provider>;
}

export function useSite() {
  const context = useContext(SiteContext);
  if (!context) throw new Error('useSite must be used inside SiteProvider');
  return context;
}
