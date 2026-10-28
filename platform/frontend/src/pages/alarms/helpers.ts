import type { Alarm, AlarmRule } from '../../types/api';

export type AlarmFilter = 'all' | 'unclosed' | 'open' | 'acked' | 'closed';
export const alarmFilterLabels: Record<AlarmFilter, string> = {
  all: '全部状态', unclosed: '未闭环（未处置＋已确认）', open: '未处置', acked: '已确认', closed: '已关闭',
};
export const levelMeta: Record<number, { color: string; label: string }> = {
  1: { color: 'red', label: 'Ⅰ级' }, 2: { color: 'orange', label: 'Ⅱ级' },
  3: { color: 'gold', label: 'Ⅲ级' }, 4: { color: 'blue', label: 'Ⅳ级' },
};
export const statusMeta: Record<string, { color: string; label: string }> = {
  open: { color: 'error', label: '未处置' }, acked: { color: 'warning', label: '已确认' }, closed: { color: 'default', label: '已关闭' },
};
export const POLL_INTERVAL = 15_000;
export const PAGE_SIZE = 50;

// 接口未提供的测站展示字段保持可选，由测站目录或时序查询补充。
export type AlarmRecord = Alarm & {
  station_id: number;
  rule_id?: number | null;
  metric: string;
  station_name?: string;
  unit?: string;
  inspection_task_id?: number | null;
  baseline_value?: number | null;
  trend_slope?: number | null;
};
export type WorkbenchRule = AlarmRule;

export function positiveId(value: string | null): number | undefined {
  if (!value || !/^\d+$/.test(value)) return undefined;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

export function normalizeAlarmFilter(value: string | null): AlarmFilter {
  if (!value) return 'unclosed';
  if (['open,acked', 'acked,open', 'unclosed'].includes(value)) return 'unclosed';
  return ['all', 'open', 'acked', 'closed'].includes(value) ? value as AlarmFilter : 'unclosed';
}

// datetime-local 始终按 Asia/Shanghai 解释，不使用访问者电脑的本地时区。
export function businessDateIso(value: string): string | undefined {
  const local = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value);
  const zoned = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/i.test(value);
  if (!local && !zoned) return undefined;
  const date = new Date(local ? `${value}+08:00` : value);
  if (!Number.isFinite(date.getTime())) return undefined;
  if (local && new Date(date.getTime() + 8 * 3600_000).toISOString().slice(0, value.length) !== value) return undefined;
  return date.toISOString();
}

export function businessDateInput(value: string): string {
  const iso = businessDateIso(value);
  return iso ? new Date(new Date(iso).getTime() + 8 * 3600_000).toISOString().slice(0, 16) : value;
}

export function businessTimeMs(value: string): number {
  return new Date(/(Z|[+-]\d{2}:\d{2})$/i.test(value) ? value : `${value}+08:00`).getTime();
}

export function readAlarmFilters(params: URLSearchParams) {
  const levels = [...new Set((params.get('level') || '').split(',').map(Number).filter((value) => [1, 2, 3, 4].includes(value)))].sort();
  return {
    status: normalizeAlarmFilter(params.get('status')),
    level: levels.length ? levels.join(',') : undefined,
    stationId: positiveId(params.get('station_id')),
    q: params.get('q')?.trim() || '',
    start: params.get('start') || '',
    end: params.get('end') || '',
  };
}

export function filterError(filters: ReturnType<typeof readAlarmFilters>): string | undefined {
  const start = filters.start ? businessDateIso(filters.start) : undefined;
  const end = filters.end ? businessDateIso(filters.end) : undefined;
  if ((filters.start && !start) || (filters.end && !end)) return '请输入有效起止时间（北京时间）';
  if (start && end && start > end) return '开始时间不能晚于结束时间';
  return undefined;
}

export function alarmQuery(siteId: number | null, filters: ReturnType<typeof readAlarmFilters>): string {
  const params = new URLSearchParams({ site_id: String(siteId), limit: String(PAGE_SIZE) });
  if (filters.status !== 'all') params.set('status', filters.status === 'unclosed' ? 'open,acked' : filters.status);
  if (filters.level) params.set('level', String(filters.level));
  if (filters.stationId) params.set('station_id', String(filters.stationId));
  if (filters.q) params.set('keyword', filters.q);
  if (filters.start && businessDateIso(filters.start)) params.set('start', businessDateIso(filters.start)!);
  if (filters.end && businessDateIso(filters.end)) params.set('end', businessDateIso(filters.end)!);
  return params.toString();
}

export function patchSearch(params: URLSearchParams, changes: Record<string, string | undefined>): URLSearchParams {
  const next = new URLSearchParams(params);
  Object.entries(changes).forEach(([key, value]) => { if (value === undefined || value === '') next.delete(key); else next.set(key, value); });
  return next;
}

export function nextCursor(page: Array<{ id: number }>, previous: number | undefined, size = PAGE_SIZE): number | undefined {
  if (page.length < size) return undefined;
  const next = Math.min(...page.map((row) => row.id));
  return next > 0 && (previous === undefined || next < previous) ? next : undefined;
}

export function loadedPriority<T extends Pick<Alarm, 'id' | 'level' | 'status'>>(rows: T[]): T[] {
  const unique = [...new Map(rows.map((row) => [row.id, row])).values()];
  return unique.sort((a, b) => Number(b.status === 'open') - Number(a.status === 'open') || a.level - b.level || b.id - a.id);
}

export function errorText(error: unknown): string { return error instanceof Error ? error.message : '请求失败，请稍后重试'; }

export function summarizeBatch(ids: number[], results: PromiseSettledResult<unknown>[]) {
  const succeeded: number[] = [];
  const failed: Array<{ id: number; error: string }> = [];
  ids.forEach((id, index) => {
    const result = results[index];
    if (result?.status === 'fulfilled') succeeded.push(id);
    else failed.push({ id, error: result?.status === 'rejected' ? errorText(result.reason) : '未执行' });
  });
  return { succeeded, failed };
}

const operators: Record<string, string> = { ge: '≥', gt: '>', le: '≤', lt: '<', inside: '区间内', outside: '区间外' };
export const comparisonOptions = Object.entries(operators).map(([value, label]) => ({ value, label }));
export function condition(operator: string, a: number | null | undefined, b: number | null | undefined, unit: string): string {
  const suffix = unit ? ` ${unit}` : '';
  if (operator === 'inside' || operator === 'outside') return `${operators[operator]} [${a ?? '未填写'}, ${b ?? '未填写'}]${suffix}`;
  return `${operators[operator] || operator} ${a ?? '未填写'}${suffix}`;
}

export function describeRule(rule: WorkbenchRule, unit: string): string {
  const rateUnit = unit ? `${unit}/小时` : '指标单位/小时';
  const threshold = condition(rule.operator, rule.threshold_a, rule.threshold_b, ['rate', 'trend'].includes(rule.rule_type) ? rateUnit : unit);
  let description: string;
  switch (rule.rule_type) {
    case 'rate': description = `变化率 ${threshold}；窗口 ${rule.window_minutes ?? '—'} 分钟`; break;
    case 'trend': description = `线性趋势斜率 ${threshold}；最多前 ${rule.trend_points ?? '—'} 点及当前点`; break;
    case 'forecast': description = `外推值 ${threshold}；窗口 ${rule.window_minutes ?? '—'} 分钟；预见期 ${rule.lead_minutes ?? '—'} 分钟（非专业洪水预报，不得作为调度依据）`; break;
    case 'compound': description = `测量值 ${threshold} 且变化率 ${condition(rule.rate_operator || 'ge', rule.rate_threshold, null, rateUnit)}；窗口 ${rule.window_minutes ?? '—'} 分钟`; break;
    default: description = `测量值 ${threshold}`;
  }
  const escalation = rule.escalate_minutes;
  return `${description}；冷却 ${rule.cooldown_minutes} 分钟；${escalation ? `未确认 ${escalation} 分钟升级通知` : '不自动升级'}；${rule.suppress_lower ? '抑制低等级重复预警' : '不抑制低等级预警'}`;
}

const writableRuleFields = [
  'name', 'operator', 'threshold_a', 'threshold_b', 'level', 'rule_type', 'window_minutes',
  'trend_points', 'lead_minutes', 'rate_operator', 'rate_threshold', 'cooldown_minutes',
  'escalate_minutes', 'enabled', 'message_template', 'suppress_lower',
];
export function rulePayload(values: Record<string, unknown>, editing: boolean, siteId: number | null): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  writableRuleFields.forEach((key) => { if (values[key] !== undefined) payload[key] = values[key]; });
  if (typeof payload.name === 'string') payload.name = payload.name.trim();
  if (!['inside', 'outside'].includes(String(payload.operator))) payload.threshold_b = null;
  if (!editing) Object.assign(payload, { station_id: values.station_id, metric: values.metric, site_id: siteId });
  return payload;
}

export function intervalError(operator: string, lower: unknown, upper: unknown): string | undefined {
  if (!['inside', 'outside'].includes(operator)) return undefined;
  if (typeof upper !== 'number' || !Number.isFinite(upper)) return '区间规则必须填写上限';
  if (typeof lower === 'number' && upper < lower) return '区间上限不能小于下限';
  return undefined;
}

export function retryFeedback(result: { status: string; error?: string | null }): { kind: 'success' | 'error' | 'warning'; text: string } {
  if (result.status === 'sent') return { kind: 'success', text: '发送接口已接受；不代表接收人已收到或应答' };
  if (result.status === 'failed') return { kind: 'error', text: `发送失败：${result.error || '通道未提供错误详情'}` };
  if (result.status === 'skipped') return { kind: 'warning', text: `未发送：${result.error || '通道未配置或不符合发送条件'}` };
  return { kind: 'warning', text: `发送结果：${result.status}；请核对通知记录` };
}
