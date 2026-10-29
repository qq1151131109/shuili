import { describe, expect, it } from 'vitest';
import { normalizeTwinStation, twinStationIdForMetric, twinStationLabel } from './stationMap';

describe('数字孪生测点映射', () => {
  it('按平台指标映射到三维测点', () => {
    expect(twinStationIdForMetric('water_level')).toBe('level');
    expect(twinStationIdForMetric('water_level_down')).toBe('tailwater');
    expect(twinStationIdForMetric('pore_pressure')).toBe('seep');
    expect(twinStationIdForMetric('gate')).toBe('gate');
  });

  it('未映射指标返回 null，不猜测三维位置', () => {
    expect(twinStationIdForMetric('video')).toBeNull();
    expect(twinStationIdForMetric(null)).toBeNull();
  });

  it('深链接同时接受三维测点 id 和平台指标', () => {
    expect(normalizeTwinStation('level')).toBe('level');
    expect(normalizeTwinStation('rainfall')).toBe('rain');
    expect(normalizeTwinStation('p12')).toBe('p12');
    expect(normalizeTwinStation('unknown')).toBeNull();
  });

  it('中文标签用于平台选择器', () => {
    expect(twinStationLabel('water_level_down')).toBe('下游尾水');
    expect(twinStationLabel('p12')).toBe('平台测点');
    expect(twinStationLabel('unknown')).toBe('未映射测点');
  });
});
