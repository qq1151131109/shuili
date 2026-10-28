import type { SafetyAppraisal, Site } from '../../types/api';

export const APPRAISAL_CATEGORIES = [
  { value: 'appraisal', label: '安全鉴定' },
  { value: 'registration', label: '注册登记' },
  { value: 'identification', label: '安全认定' },
  { value: 'reinforcement', label: '除险加固' },
  { value: 'archive', label: '其他档案' },
] as const;

export const LEVEL_FIELDS = [
  { key: 'normal_level', label: '正常蓄水位' },
  { key: 'flood_limit_level', label: '汛限水位' },
  { key: 'design_flood_level', label: '设计洪水位' },
  { key: 'check_flood_level', label: '校核洪水位' },
  { key: 'crest_elevation', label: '坝顶高程' },
  { key: 'dead_level', label: '死水位' },
] as const;

export const RESPONSIBILITY_ROLES = [
  { key: 'government', label: '政府责任人' },
  { key: 'department', label: '主管部门责任人' },
  { key: 'management', label: '管理单位责任人' },
  { key: 'patrol', label: '巡查责任人' },
] as const;

export const LEDGER_CATEGORIES = [
  { value: 'system', label: '制度' },
  { value: 'plan', label: '预案' },
  { value: 'drill', label: '演练' },
  { value: 'training', label: '培训' },
  { value: 'funding', label: '资金' },
  { value: 'review', label: '复核' },
] as const;

/** 检查必查的制度类台账；资金、复核缺失不单独算档案缺口。 */
export const REQUIRED_LEDGER_CATEGORIES = ['system', 'plan', 'drill', 'training'];

export function categoryLabel(value: string): string {
  return APPRAISAL_CATEGORIES.find((item) => item.value === value)?.label || value;
}

export function categoryDateLabel(value: string): string {
  return ({ appraisal: '鉴定', registration: '登记', identification: '认定', reinforcement: '验收', archive: '日期' } as Record<string, string>)[value] || '日期';
}

export type LevelKey = (typeof LEVEL_FIELDS)[number]['key'];
export type ValidityState = 'valid' | 'expiring' | 'expired' | 'missing';
export type Validity = { state: ValidityState; label: string; days?: number };

const DAY_MS = 86_400_000;

/** 平台业务日期（Asia/Shanghai），用于判断鉴定、证照是否过期。 */
export function businessDate(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

export function daysUntil(value: string, today: string = businessDate()): number | null {
  const parse = (input: string) => {
    const matched = /^(\d{4})-(\d{2})-(\d{2})/.exec(input);
    if (!matched) return null;
    return Date.UTC(Number(matched[1]), Number(matched[2]) - 1, Number(matched[3]));
  };
  const target = parse(value);
  const base = parse(today);
  if (target === null || base === null) return null;
  return Math.round((target - base) / DAY_MS);
}

export function appraisalValidity(validUntil: string | null | undefined, today: string = businessDate()): Validity {
  if (!validUntil) return { state: 'missing', label: '有效期未登记' };
  const days = daysUntil(validUntil, today);
  if (days === null) return { state: 'missing', label: '有效期格式无效' };
  if (days < 0) return { state: 'expired', label: `已过期 ${Math.abs(days)} 天`, days };
  if (days === 0) return { state: 'expiring', label: '今天到期', days };
  if (days <= 90) return { state: 'expiring', label: `${days} 天后到期`, days };
  return { state: 'valid', label: '有效期内', days };
}

/** 安全鉴定结论只认 appraisal 类别，注册登记、竣工验收不能替代。 */
export function latestAppraisal(records: SafetyAppraisal[]): SafetyAppraisal | undefined {
  return records
    .filter((record) => record.category === 'appraisal')
    .sort((left, right) => (right.appraisal_date || '').localeCompare(left.appraisal_date || ''))[0];
}

export function groupAppraisals(records: SafetyAppraisal[]) {
  const sorted = [...records].sort((left, right) => (right.appraisal_date || '').localeCompare(left.appraisal_date || ''));
  const known = APPRAISAL_CATEGORIES
    .map((category) => ({ value: category.value as string, label: category.label as string, records: sorted.filter((record) => record.category === category.value) }))
    .filter((group) => group.records.length > 0);
  const extra = [...new Set(records.map((record) => record.category))]
    .filter((category) => !APPRAISAL_CATEGORIES.some((item) => item.value === category))
    .map((category) => ({ value: category, label: category, records: sorted.filter((record) => record.category === category) }));
  return [...known, ...extra];
}

export type ArchiveGap = {
  key: string;
  kind: 'missing' | 'expiring' | 'expired' | 'attachment' | 'ledger';
  title: string;
  detail: string;
};

type LedgerItem = { category: string; status: string };

export function archiveGaps({ site, appraisals, ledger, today }: {
  site: Site;
  appraisals: SafetyAppraisal[];
  ledger?: LedgerItem[];
  today?: string;
}): ArchiveGap[] {
  const gaps: ArchiveGap[] = [];
  const missingLevels = LEVEL_FIELDS.filter((field) => site[field.key] == null).map((field) => field.label);
  if (missingLevels.length) {
    gaps.push({ key: 'levels', kind: 'missing', title: `特征水位缺 ${missingLevels.length} 项`, detail: missingLevels.join('、') });
  }

  const responsibility = site.responsibility || {};
  const missingRoles = RESPONSIBILITY_ROLES
    .filter((role) => !responsibility[role.key]?.name)
    .map((role) => role.label);
  const missingPhones = RESPONSIBILITY_ROLES
    .filter((role) => responsibility[role.key]?.name && !responsibility[role.key]?.phone)
    .map((role) => role.label);
  if (missingRoles.length) {
    gaps.push({ key: 'roles', kind: 'missing', title: `责任人缺 ${missingRoles.length} 类`, detail: missingRoles.join('、') });
  }
  if (missingPhones.length) {
    gaps.push({ key: 'phones', kind: 'missing', title: `责任人电话缺 ${missingPhones.length} 类`, detail: missingPhones.join('、') });
  }
  if (!site.safety_category) {
    gaps.push({ key: 'safety', kind: 'missing', title: '安全类别未登记', detail: '一类坝、二类坝、三类坝是检查必查项' });
  }

  const latest = latestAppraisal(appraisals);
  if (!latest) {
    gaps.push({ key: 'appraisal', kind: 'missing', title: '尚无安全鉴定记录', detail: '注册登记和竣工验收不能替代安全鉴定结论' });
  } else {
    const validity = appraisalValidity(latest.valid_until, today);
    if (validity.state === 'missing') {
      gaps.push({ key: 'validity', kind: 'missing', title: '安全鉴定有效期未登记', detail: `《${latest.title}》需补充有效期` });
    } else if (validity.state === 'expiring') {
      gaps.push({ key: 'validity', kind: 'expiring', title: '安全鉴定临近到期', detail: `${validity.label}（${latest.valid_until}），需安排下一次鉴定` });
    } else if (validity.state === 'expired') {
      gaps.push({ key: 'validity', kind: 'expired', title: '安全鉴定已过期', detail: `${validity.label}（${latest.valid_until}），需尽快补做鉴定` });
    }
  }

  for (const record of appraisals) {
    if (record.id === latest?.id || !record.valid_until) continue;
    if (!['appraisal', 'registration', 'identification'].includes(record.category)) continue;
    const validity = appraisalValidity(record.valid_until, today);
    if (validity.state !== 'expiring' && validity.state !== 'expired') continue;
    const label = categoryLabel(record.category);
    gaps.push({
      key: `validity-${record.id}`,
      kind: validity.state,
      title: `${label}${validity.state === 'expired' ? '已过期' : '临近到期'}`,
      detail: `《${record.title}》${validity.label}（${record.valid_until}）`,
    });
  }

  const withoutAttachment = appraisals.filter((record) => !record.file_url);
  if (withoutAttachment.length) {
    const names = withoutAttachment.slice(0, 3).map((record) => record.title).join('、');
    gaps.push({
      key: 'attachment',
      kind: 'attachment',
      title: `${withoutAttachment.length} 条档案记录没有附件`,
      detail: `${names}${withoutAttachment.length > 3 ? ' 等' : ''}`,
    });
  }

  if (ledger) {
    const missingLedger = LEDGER_CATEGORIES
      .filter((category) => REQUIRED_LEDGER_CATEGORIES.includes(category.value))
      .filter((category) => !ledger.some((record) => record.category === category.value))
      .map((category) => category.label);
    if (missingLedger.length) {
      gaps.push({ key: 'ledger', kind: 'ledger', title: `制度台账缺 ${missingLedger.length} 类`, detail: missingLedger.join('、') });
    }
    const abnormal = ledger.filter((record) => record.status === 'expired' || record.status === 'missing').length;
    if (abnormal) {
      gaps.push({ key: 'ledger-status', kind: 'ledger', title: `${abnormal} 项台账已过期或标记缺失`, detail: '请到管理台账更新状态' });
    }
  }
  return gaps;
}

/** 只接受同源附件路径或 http(s) 链接，避免脚本协议进入 href。 */
export function attachmentUrl(value: string | null | undefined): string | undefined {
  const url = (value || '').trim();
  if (!url) return undefined;
  if (/^\/(uploads|api)\//.test(url)) return url;
  if (/^https?:\/\//i.test(url)) return url;
  return undefined;
}
