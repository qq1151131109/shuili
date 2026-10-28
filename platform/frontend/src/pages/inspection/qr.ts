import type { InspectionPoint } from '../../types/api';

export function resolveCachedPoint(value: string, points: InspectionPoint[], siteCode?: string): InspectionPoint | undefined {
  const token = value.trim();
  if (!token) return undefined;
  return points.find((point) => point.active && [point.qr_token, point.code, siteCode ? `${siteCode}-${point.code}` : ''].filter(Boolean).includes(token));
}
