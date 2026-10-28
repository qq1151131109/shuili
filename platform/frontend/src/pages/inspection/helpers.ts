import type { InspectionRecord, InspectionTask } from '../../types/api';

export type TaskStatusFilter = 'active' | 'overdue' | 'done';
export const taskStatusOptions = [
  { value: 'active' as const, label: '待办' },
  { value: 'overdue' as const, label: '逾期' },
  { value: 'done' as const, label: '已完成' },
];

/** 筛选只从 URL 派生；保留旧 task=active 等入口。 */
export function inspectionFilters(params: URLSearchParams, manager: boolean) {
  const requested = params.has('status') ? params.getAll('status') : params.getAll('task');
  const statuses = taskStatusOptions.map(({ value }) => value).filter((value) => requested.includes(value));
  const mine = params.get('mine');
  return {
    statuses: statuses.length ? statuses : ['active'] as TaskStatusFilter[],
    mine: mine === 'true' ? true : mine === 'false' ? false : !manager,
  };
}

export function taskListParams(siteId: number, statuses: TaskStatusFilter[], mine: boolean, beforeId?: number) {
  const params = new URLSearchParams({ site_id: String(siteId), mine: String(mine), limit: '30' });
  statuses.forEach((status) => params.append('status', status));
  if (beforeId) params.set('before_id', String(beforeId));
  return params;
}

export function matchesTaskFilter(task: InspectionTask, statuses: TaskStatusFilter[], mine: boolean, username: string) {
  return (!mine || task.assignee === username) && statuses.some((status) => status === 'active'
    ? ['pending', 'in_progress', 'overdue'].includes(task.status)
    : task.status === status);
}

export function uniqueTasks(pages: InspectionTask[][]): InspectionTask[] {
  return [...new Map(pages.flat().map((task) => [task.id, task])).values()];
}

export function latestRecords(records: InspectionRecord[]) {
  const byPoint = new Map<number, InspectionRecord>();
  for (const record of records) {
    const current = byPoint.get(record.point_id);
    if (!current || new Date(record.recorded_at).getTime() >= new Date(current.recorded_at).getTime()) byPoint.set(record.point_id, record);
  }
  return byPoint;
}

export const taskStatusMeta: Record<string, { color: string; label: string }> = {
  pending: { color: 'default', label: '待开始' },
  in_progress: { color: 'processing', label: '进行中' },
  overdue: { color: 'error', label: '已逾期' },
  done: { color: 'success', label: '已完成' },
};

export function safePhotoUrl(value?: string | null): string | undefined {
  return value?.startsWith('/uploads/') && !value.startsWith('//') && !/[\\\r\n]/.test(value) ? value : undefined;
}
