/** 闸门运行的显示口径：状态、流态、检查清单、对账差值、历时与新鲜度。 */

export const FLOW_REGIME_LABELS: Record<string, string> = {
  steady: '平稳',
  unsteady: '波动',
  mixed: '明满流交替',
  unknown: '未记录',
};

export const DEVICE_STATE_LABELS: Record<string, string> = {
  normal: '正常',
  abnormal: '异常',
};

export const CHECKLIST_ITEMS: Array<{ key: string; label: string }> = [
  { key: 'power', label: '主电源与配电正常' },
  { key: 'standby', label: '备用启闭方式可用' },
  { key: 'path', label: '闸门运行路径无卡阻' },
  { key: 'limit', label: '限位与开度指示有效' },
];

export const CHECKLIST_LABELS: Record<string, string> = Object.fromEntries(
  CHECKLIST_ITEMS.map((item) => [item.key, item.label]),
);

export function flowRegimeLabel(value?: string | null): string {
  if (!value) return '未记录';
  return FLOW_REGIME_LABELS[value] || value;
}

export function deviceStateLabel(value?: string | null): string {
  if (!value) return '未记录';
  return DEVICE_STATE_LABELS[value] || value;
}

export function checklistText(items?: string[] | null): string {
  if (!items || items.length === 0) return '未记录';
  const ordered = CHECKLIST_ITEMS.filter((item) => items.includes(item.key)).map((item) => item.label);
  const extra = items.filter((key) => !CHECKLIST_LABELS[key]);
  return [...ordered, ...extra].join('、');
}

export type Tone = 'ok' | 'warn' | 'risk' | 'muted';

/** 登记开度与遥测开度的差值；容差 3%，与后端体检口径一致。 */
export function openingDelta(
  registered?: number | null,
  measured?: number | null,
): { text: string; tone: Tone } {
  if (registered == null || measured == null) return { text: '无遥测可比', tone: 'muted' };
  const delta = Number((registered - measured).toFixed(1));
  if (Math.abs(delta) <= 3) return { text: `相差 ${Math.abs(delta).toFixed(1)}%`, tone: 'ok' };
  return { text: `相差 ${Math.abs(delta).toFixed(1)}%（超过 3%）`, tone: 'warn' };
}

/** 操作历时：按开始/结束时间计算，缺一不可。 */
export function durationText(start?: string | null, end?: string | null): string {
  if (!start || !end) return '未记录历时';
  const started = new Date(start).getTime();
  const finished = new Date(end).getTime();
  if (Number.isNaN(started) || Number.isNaN(finished) || finished < started) return '时间异常';
  const minutes = Math.round((finished - started) / 60000);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
}

/** 数据新鲜度：离线优先，其次停更；都用实测时间判断，不用操作票时间。 */
export function freshnessText(
  ageMinutes?: number | null,
  stale?: boolean,
  online?: boolean,
): { text: string; tone: Tone } {
  if (ageMinutes == null) return { text: '无有效观测', tone: 'risk' };
  if (online === false) return { text: `测站离线 · ${Math.round(ageMinutes)} 分钟前`, tone: 'risk' };
  if (stale) return { text: `数据停更 ${Math.round(ageMinutes)} 分钟`, tone: 'warn' };
  return { text: `更新于 ${Math.round(ageMinutes)} 分钟前`, tone: 'ok' };
}

export function gateLabel(name?: string | null, gateNo?: string | null): string {
  if (gateNo) return `${gateNo} 号孔${name ? ` · ${name}` : ''}`;
  return name || '未编号闸孔';
}
