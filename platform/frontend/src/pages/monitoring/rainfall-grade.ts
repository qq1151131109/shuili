/** 24 小时降水量等级（GB/T 28592—2012）：0.1 以下按微量处理，不标等级。 */
export type RainfallGrade = { label: string; color: string };

const GRADES_24H: Array<RainfallGrade & { min: number }> = [
  { min: 250, label: '特大暴雨', color: 'red' },
  { min: 100, label: '大暴雨', color: 'magenta' },
  { min: 50, label: '暴雨', color: 'geekblue' },
  { min: 25, label: '大雨', color: 'blue' },
  { min: 10, label: '中雨', color: 'cyan' },
  { min: 0.1, label: '小雨', color: 'green' },
];

export function grade24h(mm: number | null | undefined): RainfallGrade | null {
  if (mm === null || mm === undefined || !Number.isFinite(mm)) return null;
  const grade = GRADES_24H.find((item) => mm >= item.min);
  return grade ? { label: grade.label, color: grade.color } : null;
}
