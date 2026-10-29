import { describe, expect, it } from 'vitest';
import type { Station, TimeSeries } from '../../types/api';
import { businessTimestamp, monitoringStations, monitoringWindow, stationSummary } from './comparison';

const station: Station = { id: 1, site_id: 1, code: 'WL', name: '上游水位站', metric: 'water_level', unit: 'm', expected_interval_minutes: 10 };
const series = (values: number[]): TimeSeries => ({ station_id: 1, station_name: '上游水位站', sample_count: values.length, truncated: false, window_total: null, window_start: '2026-10-28T00:00:00', window_end: '2026-10-29T00:30:00', metric: 'water_level', unit: 'm', points: values.map((value, i) => ({ ts: `2026-10-29T00:${String(i * 10).padStart(2, '0')}:00+08:00`, value })) });

describe('monitoring station comparison', () => {
  it('uses Shanghai business time independently of browser timezone', () => {
    expect(businessTimestamp('2026-10-29T00:10:00')).toBe(Date.parse('2026-10-28T16:10:00Z'));
    expect(businessTimestamp('2026-10-29 00:10:00')).toBe(Date.parse('2026-10-28T16:10:00Z'));
  });
  it('moves the shared time window forward on refresh', () => {
    const now = Date.parse('2026-10-29T00:00:00Z');
    expect(monitoringWindow(24, now + 60_000).end).not.toBe(monitoringWindow(24, now).end);
    expect(Date.parse(monitoringWindow(24, now).end) - Date.parse(monitoringWindow(24, now).start)).toBe(86_400_000);
  });
  it('keeps all telemetry before unconnected video points', () => {
    const items = monitoringStations([{ ...station, id: 3, type: 'video' }, { ...station, id: 2, metric: 'rainfall' }, station], 1, 'rain');
    expect(items.map((item) => item.id)).toEqual([1, 2, 3]);
  });
  it('uses full window rainfall total when chart samples are truncated', () => {
    const data = { ...series([1, 2]), metric: 'rainfall', sample_count: 3000, truncated: true, window_total: 48 };
    const summary = stationSummary(data, { ...station, metric: 'rainfall' });
    expect(summary.total).toBe(48);
    expect(summary.truncated).toBe(true);
    expect(summary.sampleCount).toBe(3000);
  });
  it('filters old site stations before queries are issued', () => {
    expect(monitoringStations([station, { ...station, id: 2, site_id: 2 }], 2, 'rain').map((item) => item.id)).toEqual([2]);
  });
  it('includes connected safety and environment instruments', () => {
    expect(monitoringStations(['pore_pressure', 'displacement', 'seepage', 'temperature'].map((metric, id) => ({ ...station, id, metric })), 1, 'safety')).toHaveLength(4);
  });
  it('keeps measured outflow gauges in the water-regime view', () => {
    const items = monitoringStations([
      { ...station, id: 1, metric: 'rainfall' },
      { ...station, id: 2, metric: 'flow' },
      { ...station, id: 3, metric: 'water_level' },
    ], 1, 'rain');
    expect(items.map((item) => item.metric)).toEqual(['water_level', 'flow', 'rainfall']);
  });
  it('retains latest database quality-normal value and only warns on a water jump', () => {
    const summary = stationSummary(series([183.684, 184.2]), station, Date.parse('2026-10-29T00:15:00+08:00'));
    expect(summary.possibleJump).toBe(true);
    expect(summary.latest?.value).toBe(184.2);
    expect(summary.points).toHaveLength(2);
    expect(summary.max).toBe(184.2);
  });
  it('does not apply a water unit jump rule to pressure or rainfall', () => {
    expect(stationSummary(series([100, 105]), { ...station, metric: 'pore_pressure' }).possibleJump).toBe(false);
    expect(stationSummary(series([0, 10]), { ...station, metric: 'rainfall' }).possibleJump).toBe(false);
  });
  it('distinguishes a real zero reading from absent or mismatched data', () => {
    expect(stationSummary(series([0]), station).latest?.value).toBe(0);
    expect(stationSummary(undefined, station).total).toBeNull();
    expect(stationSummary({ ...series([1]), station_id: 2 }, station).latest).toBeUndefined();
  });
  it('breaks the line across missing samples and reports stale observations', () => {
    const data = series([1, 1.1]);
    data.points[1].ts = '2026-10-29T01:00:00+08:00';
    const summary = stationSummary(data, station, Date.parse('2026-10-29T02:00:00+08:00'));
    expect(summary.gaps).toBe(1);
    expect(summary.data[1][1]).toBeNull();
    expect(summary.stale).toBe(true);
    expect(summary.ageMinutes).toBe(60);
  });
  it('ignores malformed points without replacing them with zero', () => {
    const data = series([1, Number.NaN]);
    data.points.push({ ts: 'not-a-date', value: 2 });
    expect(stationSummary(data, station).points).toHaveLength(1);
  });
});