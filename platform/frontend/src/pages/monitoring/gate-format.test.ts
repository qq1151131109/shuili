import { describe, expect, it } from 'vitest';
import {
  CHECKLIST_ITEMS,
  checklistText,
  deviceStateLabel,
  durationText,
  flowRegimeLabel,
  freshnessText,
  gateLabel,
  openingDelta,
} from './gate-format';

describe('闸门运行显示口径', () => {
  it('登记与遥测差值在 3% 内视为一致', () => {
    expect(openingDelta(40.5, 40.2).tone).toBe('ok');
    expect(openingDelta(40.5, 40.2).text).toBe('相差 0.3%');
    expect(openingDelta(45, 40).tone).toBe('warn');
    expect(openingDelta(45, 40).text).toContain('超过 3%');
  });

  it('缺登记值或缺遥测时不伪造差值', () => {
    expect(openingDelta(null, 40).text).toBe('无遥测可比');
    expect(openingDelta(40, null).tone).toBe('muted');
  });

  it('操作历时按起止时间计算', () => {
    expect(durationText('2026-10-29T10:00:00', '2026-10-29T10:25:00')).toBe('25 分钟');
    expect(durationText('2026-10-29T10:00:00', '2026-10-29T12:10:00')).toBe('2 小时 10 分钟');
    expect(durationText(null, '2026-10-29T12:10:00')).toBe('未记录历时');
    expect(durationText('2026-10-29T12:10:00', '2026-10-29T10:00:00')).toBe('时间异常');
  });

  it('新鲜度：离线优先于停更', () => {
    expect(freshnessText(5, false, true)).toEqual({ text: '更新于 5 分钟前', tone: 'ok' });
    expect(freshnessText(200, true, true).tone).toBe('warn');
    expect(freshnessText(200, true, false).tone).toBe('risk');
    expect(freshnessText(200, true, false).text).toContain('离线');
    expect(freshnessText(null, true, true).text).toBe('无有效观测');
  });

  it('流态与设备状况使用中文口径，未知值原样返回', () => {
    expect(flowRegimeLabel('steady')).toBe('平稳');
    expect(flowRegimeLabel('mixed')).toBe('明满流交替');
    expect(flowRegimeLabel(null)).toBe('未记录');
    expect(deviceStateLabel('abnormal')).toBe('异常');
    expect(deviceStateLabel('')).toBe('未记录');
  });

  it('检查清单文本按固定顺序拼接，缺项可识别', () => {
    expect(CHECKLIST_ITEMS).toHaveLength(4);
    expect(checklistText(['limit', 'power'])).toBe('主电源与配电正常、限位与开度指示有效');
    expect(checklistText([])).toBe('未记录');
    expect(checklistText(null)).toBe('未记录');
  });

  it('闸孔标签优先显示孔号', () => {
    expect(gateLabel('溢洪道闸门', '2')).toBe('2 号孔 · 溢洪道闸门');
    expect(gateLabel('溢洪道闸门', '')).toBe('溢洪道闸门');
    expect(gateLabel(null, null)).toBe('未编号闸孔');
  });
});
