import { describe, expect, it } from 'vitest';
import type { SafetyAppraisal, Site } from '../../types/api';
import { appraisalValidity, archiveGaps, attachmentUrl, businessDate, groupAppraisals, latestAppraisal } from './helpers';

const site = (overrides: Partial<Site> = {}): Site => ({
  id: 1,
  code: 'QS001',
  name: '青山水库',
  normal_level: 185,
  flood_limit_level: 185,
  design_flood_level: 187,
  check_flood_level: 188,
  crest_elevation: 188,
  dead_level: 175,
  safety_category: '一类坝',
  responsibility: {
    government: { name: '张建国', phone: '13800000001' },
    department: { name: '李文', phone: '13800000002' },
    management: { name: '王强', phone: '13800000003' },
    patrol: { name: '赵敏', phone: '13800000004' },
  },
  ...overrides,
});

const record = (
  id: number,
  category: string,
  appraisalDate: string,
  validUntil: string | null = null,
  fileUrl = '',
): SafetyAppraisal => ({
  id,
  site_id: 1,
  category,
  title: `记录${id}`,
  organization: '',
  appraisal_date: appraisalDate,
  valid_until: validUntil,
  conclusion: '',
  issues: '',
  file_url: fileUrl,
  created_at: '',
});

describe('工程档案语义', () => {
  it('业务日期按上海时区计算，跨 UTC 零点不乱', () => {
    expect(businessDate(new Date('2026-10-27T16:30:00Z'))).toBe('2026-10-28');
    expect(businessDate(new Date('2026-10-28T15:59:00Z'))).toBe('2026-10-28');
  });

  it('安全鉴定结论只取 appraisal 类别，不被竣工验收顶掉', () => {
    const records = [
      record(3, 'reinforcement', '2024-09-20'),
      record(2, 'appraisal', '2023-11-15', '2028-11-14'),
      record(1, 'registration', '2021-06-01', '2026-12-31'),
    ];
    expect(latestAppraisal(records)?.id).toBe(2);
  });

  it('有效期状态按业务日期区分有效、临期、过期和未登记', () => {
    expect(appraisalValidity('2028-11-14', '2026-10-28').state).toBe('valid');
    expect(appraisalValidity('2027-01-10', '2026-10-28')).toMatchObject({ state: 'expiring', days: 74 });
    expect(appraisalValidity('2026-10-27', '2026-10-28')).toMatchObject({ state: 'expired', days: -1 });
    expect(appraisalValidity(null, '2026-10-28').state).toBe('missing');
    expect(appraisalValidity('', '2026-10-28').state).toBe('missing');
  });

  it('分组保留类别顺序，并带出未知类别', () => {
    const groups = groupAppraisals([
      record(1, 'archive', '2020-01-01'),
      record(2, 'appraisal', '2023-11-15'),
      record(3, 'other', '2021-01-01'),
    ]);
    expect(groups.map((group) => group.value)).toEqual(['appraisal', 'archive', 'other']);
    expect(groups[0].records).toHaveLength(1);
  });

  it('缺口清单包含缺失水位、责任人、鉴定有效期、附件与台账', () => {
    const gaps = archiveGaps({
      site: site({ dead_level: null, responsibility: { government: { name: '张建国' } } }),
      appraisals: [record(1, 'appraisal', '2023-11-15', null)],
      ledger: [],
    });
    expect(gaps.map((gap) => gap.key)).toEqual(
      expect.arrayContaining(['levels', 'roles', 'phones', 'validity', 'attachment', 'ledger']),
    );
    expect(gaps.find((gap) => gap.key === 'levels')?.detail).toBe('死水位');
    expect(gaps.find((gap) => gap.key === 'validity')?.kind).toBe('missing');
  });

  it('没有鉴定记录时明确指出注册登记不能替代鉴定', () => {
    const gaps = archiveGaps({ site: site(), appraisals: [record(1, 'registration', '2021-06-01', '2026-12-31')], ledger: [] });
    const gap = gaps.find((item) => item.key === 'appraisal');
    expect(gap?.detail).toContain('不能替代安全鉴定');
  });

  it('台账未加载时不臆断缺哪一类，交给页面显示状态未知', () => {
    const gaps = archiveGaps({ site: site(), appraisals: [record(1, 'appraisal', '2023-11-15', '2028-11-14', '/uploads/a.pdf')] });
    expect(gaps.some((gap) => gap.key === 'ledger')).toBe(false);
  });

  it('注册登记临期也进入缺口清单，资金/复核缺失不算缺口', () => {
    const gaps = archiveGaps({
      site: site(),
      appraisals: [
        record(2, 'appraisal', '2023-11-15', '2028-11-14', '/uploads/a.pdf'),
        record(1, 'registration', '2021-06-01', '2026-12-31', '/uploads/r.pdf'),
      ],
      ledger: [
        { category: 'system', status: 'registered' },
        { category: 'plan', status: 'registered' },
        { category: 'drill', status: 'registered' },
        { category: 'training', status: 'registered' },
      ],
      today: '2026-10-28',
    });
    expect(gaps.find((gap) => gap.key === 'validity-1')?.kind).toBe('expiring');
    expect(gaps.some((gap) => gap.key === 'ledger')).toBe(false);
  });

  it('附件只接受同源路径或 http(s)，拒绝脚本协议', () => {
    expect(attachmentUrl('/uploads/appraisals/a.pdf')).toBe('/uploads/appraisals/a.pdf');
    expect(attachmentUrl('/api/files/a.pdf')).toBe('/api/files/a.pdf');
    expect(attachmentUrl('https://example.com/a.pdf')).toBe('https://example.com/a.pdf');
    for (const value of ['javascript:alert(1)', 'data:text/html,x', '//example.com/a.pdf', 'ftp://example.com/a.pdf', '']) {
      expect(attachmentUrl(value)).toBeUndefined();
    }
  });
});
