import { describe, expect, it } from 'vitest';
import { enumLabel, formatBusinessTime, formatValue, formatSummaryValue } from './display';

describe('display helpers', () => {
  it('maps business enums to Chinese', () => {
    expect(enumLabel('water_level')).toBe('水位');
    expect(enumLabel('suspect')).toBe('可疑');
    expect(enumLabel('bad')).toBe('剔除');
    expect(enumLabel('')).toBe('—');
  });

  it('formats values without inventing data', () => {
    expect(formatValue(null)).toBe('暂无数据');
    expect(formatValue(184.2, 2, 'm')).toBe('184.20 m');
    expect(formatValue(Number.NaN)).toBe('暂无数据');
  });

  it('keeps business time as local naive time', () => {
    expect(formatBusinessTime('2026-10-27T23:59:00')).toBe('2026-10-27 23:59');
    expect(formatBusinessTime(null)).toBe('暂无数据');
  });

  it('summarizes objects into readable text', () => {
    expect(formatSummaryValue({ station_total: 8, online_rate: 0.875 })).toContain('测站总数');
    expect(formatSummaryValue([])).toBe('暂无记录');
  });
});
