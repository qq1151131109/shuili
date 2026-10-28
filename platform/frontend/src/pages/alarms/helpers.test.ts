import { describe, expect, it } from 'vitest';
import {
  alarmQuery, businessDateInput, businessDateIso, businessTimeMs, describeRule, filterError, intervalError,
  loadedPriority, nextCursor, normalizeAlarmFilter, patchSearch, positiveId, readAlarmFilters,
  retryFeedback, rulePayload, summarizeBatch, type WorkbenchRule,
} from './helpers';

const rule: WorkbenchRule = {
  id: 4, station_id: 8, name: '水位规则', metric: 'water_level', operator: 'ge', threshold_a: 10,
  level: 2, rule_type: 'threshold', cooldown_minutes: 30, enabled: true, window_minutes: 60,
  trend_points: 6, lead_minutes: 120, rate_operator: 'gt', rate_threshold: 2,
  escalate_minutes: 15, suppress_lower: true,
};

describe('URL筛选与API参数', () => {
  it('缺失或非法状态默认未闭环，兼容历史多状态URL', () => {
    expect(normalizeAlarmFilter(null)).toBe('unclosed');
    expect(normalizeAlarmFilter('invalid')).toBe('unclosed');
    expect(normalizeAlarmFilter('acked,open')).toBe('unclosed');
    expect(normalizeAlarmFilter('all')).toBe('all');
  });
  it('状态、级别、测站、关键词和时间全部发送到服务端', () => {
    const filters = readAlarmFilters(new URLSearchParams({ status: 'open,acked', level: '2', station_id: '8', q: ' 水位 & 测站 ', start: '2026-10-27T08:00', end: '2026-10-27T09:00' }));
    const query = new URLSearchParams(alarmQuery(3, filters));
    expect(Object.fromEntries(query)).toEqual({ site_id: '3', limit: '50', status: 'open,acked', level: '2', station_id: '8', keyword: '水位 & 测站', start: '2026-10-27T00:00:00.000Z', end: '2026-10-27T01:00:00.000Z' });
  });
  it('更新单项筛选保留其他筛选、分区及focus，不修改原参数', () => {
    const original = new URLSearchParams('status=all&station_id=8&focus=12&tab=rules');
    const patched = patchSearch(original, { status: 'closed', station_id: undefined });
    expect(patched.get('status')).toBe('closed');
    expect(patched.has('station_id')).toBe(false);
    expect(patched.get('focus')).toBe('12'); expect(patched.get('tab')).toBe('rules');
    expect(original.get('status')).toBe('all');
  });
  it('all不向API发送status，非法id和level不发送', () => {
    const query = new URLSearchParams(alarmQuery(3, readAlarmFilters(new URLSearchParams('status=all&level=5&station_id=-1'))));
    expect(query.has('status')).toBe(false); expect(query.has('level')).toBe(false); expect(query.has('station_id')).toBe(false);
    expect(positiveId('2.5')).toBeUndefined(); expect(positiveId('0')).toBeUndefined(); expect(positiveId('12')).toBe(12);
  });
  it('高等级入口可一次筛选Ⅰ/Ⅱ级，发送后端多等级参数', () => {
    const filters = readAlarmFilters(new URLSearchParams('status=open&level=2,1,2,9'));
    expect(filters.level).toBe('1,2');
    expect(new URLSearchParams(alarmQuery(3, filters)).get('level')).toBe('1,2');
  });
  it('北京时间输入使用固定+08而非运行机器时区', () => {
    expect(businessDateIso('2026-10-27T08:00')).toBe('2026-10-27T00:00:00.000Z');
    expect(businessDateIso('2026-10-27T00:00:00Z')).toBe('2026-10-27T00:00:00.000Z');
    expect(businessDateInput('2026-10-27T00:00:00Z')).toBe('2026-10-27T08:00');
    expect(businessTimeMs('2026-10-27T08:00:00')).toBe(businessTimeMs('2026-10-27T00:00:00Z'));
  });
  it('拒绝无效日期、时间和倒置范围，允许相同边界', () => {
    expect(businessDateIso('2026-02-30T08:00')).toBeUndefined();
    expect(businessDateIso('2026-10-27T24:01')).toBeUndefined();
    expect(filterError(readAlarmFilters(new URLSearchParams('start=bad')))).toBeTruthy();
    expect(filterError(readAlarmFilters(new URLSearchParams({ start: '2026-10-27T09:00', end: '2026-10-27T08:00' })))).toBeTruthy();
    expect(filterError(readAlarmFilters(new URLSearchParams({ start: '2026-10-27T08:00', end: '2026-10-27T08:00' })))).toBeUndefined();
  });
});

describe('游标与已加载记录排序', () => {
  it('空页或不足一页终止，满页按原始ID最小值翻页', () => {
    expect(nextCursor([], undefined, 2)).toBeUndefined();
    expect(nextCursor([{ id: 8 }], undefined, 2)).toBeUndefined();
    expect(nextCursor([{ id: 9 }, { id: 8 }], undefined, 2)).toBe(8);
  });
  it('游标未前进终止，避免服务端重复页形成无限加载', () => {
    expect(nextCursor([{ id: 9 }, { id: 8 }], 8, 2)).toBeUndefined();
    expect(nextCursor([{ id: 7 }, { id: 6 }], 8, 2)).toBe(6);
  });
  it('去重并仅在传入记录中优先未处置和高等级，不改变原列表', () => {
    const records = [{ id: 9, level: 1, status: 'acked' }, { id: 8, level: 4, status: 'open' }, { id: 7, level: 1, status: 'open' }, { id: 8, level: 4, status: 'open' }] as const;
    expect(loadedPriority([...records]).map((row) => row.id)).toEqual([7, 8, 9]);
    expect(records[0].id).toBe(9);
  });
});

describe('规则描述、校验与可写字段', () => {
  it('阈值描述含单位、冷却、升级和抑制策略', () => {
    expect(describeRule(rule, 'm')).toContain('测量值 ≥ 10 m');
    expect(describeRule(rule, 'm')).toContain('冷却 30 分钟');
    expect(describeRule(rule, 'm')).toContain('未确认 15 分钟升级通知');
    expect(describeRule(rule, 'm')).toContain('抑制低等级重复预警');
  });
  it('变化率/趋势采用单位每小时，外推含窗口预见期和免责声明', () => {
    expect(describeRule({ ...rule, rule_type: 'rate' }, 'm')).toContain('变化率 ≥ 10 m/小时；窗口 60 分钟');
    expect(describeRule({ ...rule, rule_type: 'trend' }, 'mm')).toContain('最多前 6 点及当前点');
    const text = describeRule({ ...rule, rule_type: 'forecast' }, 'm');
    expect(text).toContain('预见期 120 分钟'); expect(text).toContain('非专业洪水预报，不得作为调度依据');
  });
  it('复合规则同时展示阈值和变化率条件', () => {
    expect(describeRule({ ...rule, rule_type: 'compound' }, 'm')).toContain('测量值 ≥ 10 m 且变化率 > 2 m/小时；窗口 60 分钟');
  });
  it('区间上限必填且不能低于下限', () => {
    expect(intervalError('inside', 10, undefined)).toBeTruthy();
    expect(intervalError('outside', 10, 9)).toBeTruthy();
    expect(intervalError('outside', 10, 10)).toBeUndefined();
    expect(intervalError('ge', 10, undefined)).toBeUndefined();
  });
  it('编辑仅发送可写字段，禁止metric/site/station/id跟随表单提交', () => {
    const payload = rulePayload({ ...rule, name: '  新名称  ', site_id: 3, metric: 'rainfall', station_id: 10, arbitrary: true }, true, 3);
    expect(payload.name).toBe('新名称'); expect(payload).not.toHaveProperty('metric');
    expect(payload).not.toHaveProperty('station_id'); expect(payload).not.toHaveProperty('site_id');
    expect(payload).not.toHaveProperty('id'); expect(payload).not.toHaveProperty('arbitrary');
    expect(payload.escalate_minutes).toBe(15); expect(payload.threshold_b).toBeNull();
  });
  it('创建包含测站指标，区间保留上限', () => {
    expect(rulePayload({ ...rule, operator: 'inside', threshold_b: 20 }, false, 3)).toMatchObject({ site_id: 3, station_id: 8, metric: 'water_level', threshold_b: 20 });
  });
});

describe('批量真实结果与通知边界', () => {
  it('按逐条结果准确计数，保留失败ID与错误而不是全报成功', () => {
    expect(summarizeBatch([3, 4, 5], [{ status: 'fulfilled', value: {} }, { status: 'rejected', reason: new Error('无权限') }, { status: 'fulfilled', value: {} }])).toEqual({ succeeded: [3, 5], failed: [{ id: 4, error: '无权限' }] });
  });
  it('缺失结果视为未执行，不计入成功', () => {
    expect(summarizeBatch([3], []).failed).toEqual([{ id: 3, error: '未执行' }]);
  });
  it('retry区分sent/failed/skipped，不把发送声明为送达或应答', () => {
    expect(retryFeedback({ status: 'sent' })).toEqual({ kind: 'success', text: '发送接口已接受；不代表接收人已收到或应答' });
    expect(retryFeedback({ status: 'failed', error: '网关超时' })).toEqual({ kind: 'error', text: '发送失败：网关超时' });
    expect(retryFeedback({ status: 'skipped', error: '未配置' })).toEqual({ kind: 'warning', text: '未发送：未配置' });
    expect(retryFeedback({ status: 'unknown' }).kind).toBe('warning');
  });
});
