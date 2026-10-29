import { describe, expect, it } from 'vitest';
import { grade24h } from './rainfall-grade';

describe('24-hour rainfall grade', () => {
  it('applies the GB/T 28592 24-hour thresholds', () => {
    expect(grade24h(0.1)?.label).toBe('小雨');
    expect(grade24h(9.9)?.label).toBe('小雨');
    expect(grade24h(10)?.label).toBe('中雨');
    expect(grade24h(24.9)?.label).toBe('中雨');
    expect(grade24h(25)?.label).toBe('大雨');
    expect(grade24h(49.9)?.label).toBe('大雨');
    expect(grade24h(50)?.label).toBe('暴雨');
    expect(grade24h(99.9)?.label).toBe('暴雨');
    expect(grade24h(100)?.label).toBe('大暴雨');
    expect(grade24h(249.9)?.label).toBe('大暴雨');
    expect(grade24h(250)?.label).toBe('特大暴雨');
  });
  it('treats trace, missing and invalid values as no grade', () => {
    expect(grade24h(0)).toBeNull();
    expect(grade24h(0.05)).toBeNull();
    expect(grade24h(null)).toBeNull();
    expect(grade24h(undefined)).toBeNull();
    expect(grade24h(Number.NaN)).toBeNull();
  });
});
