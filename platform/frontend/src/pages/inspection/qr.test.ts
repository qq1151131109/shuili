import { describe, expect, it } from 'vitest';
import type { InspectionPoint } from '../../types/api';
import { resolveCachedPoint } from './qr';

const points: InspectionPoint[] = [{ id: 7, site_id: 1, code: 'P-07', name: '堤防', category: 'dike', qr_token: 'P1-P-07', hazard_types: [], active: true }];

describe('巡检缓存点位扫码', () => {
  it('离线时可按真实点位编码、二维码和旧站点前缀解析', () => {
    for (const input of ['P-07', ' P1-P-07 ', 'QS001-P-07']) expect(resolveCachedPoint(input, points, 'QS001')?.id).toBe(7);
  });
  it('不把其他路线、停用点位、空内容和部分匹配解析为当前点位', () => {
    for (const input of ['', 'P-0', 'P2-P-07']) expect(resolveCachedPoint(input, points, 'QS001')).toBeUndefined();
    expect(resolveCachedPoint('P-07', [{ ...points[0], active: false }])).toBeUndefined();
    expect(resolveCachedPoint('P-07', [])).toBeUndefined();
  });
});
