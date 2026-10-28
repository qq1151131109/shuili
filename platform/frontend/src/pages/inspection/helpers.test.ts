import { describe, expect, it } from 'vitest';
import type { InspectionTask } from '../../types/api';
import { inspectionFilters, matchesTaskFilter, safePhotoUrl, taskListParams, uniqueTasks } from './helpers';

const task = (id: number, status = 'pending', assignee = 'me'): InspectionTask => ({ id, status, assignee, site_id: 2, route_id: 3, type: 'daily', start_at: '', notes: '' });

describe('巡检 URL 与任务边界', () => {
  it('管理员默认待办全部人员，巡查员默认我的待办；显式 URL 优先', () => {
    expect(inspectionFilters(new URLSearchParams(), true)).toEqual({ statuses: ['active'], mine: false });
    expect(inspectionFilters(new URLSearchParams(), false)).toEqual({ statuses: ['active'], mine: true });
    expect(inspectionFilters(new URLSearchParams('status=done&status=overdue&mine=true'), true)).toEqual({ statuses: ['overdue', 'done'], mine: true });
    expect(inspectionFilters(new URLSearchParams('task=overdue&mine=false'), false)).toEqual({ statuses: ['overdue'], mine: false });
  });
  it('多状态与游标直接送给服务端，固定每页 30', () => {
    const params = taskListParams(2, ['active', 'overdue'], true, 71);
    expect(params.getAll('status')).toEqual(['active', 'overdue']);
    expect(Object.fromEntries(params)).toMatchObject({ site_id: '2', mine: 'true', before_id: '71', limit: '30' });
  });
  it('离线待办缓存不展示别人的任务，重页按 ID 去重', () => {
    expect(matchesTaskFilter(task(1, 'overdue'), ['active'], true, 'me')).toBe(true);
    expect(matchesTaskFilter(task(1, 'done'), ['active'], true, 'me')).toBe(false);
    expect(matchesTaskFilter(task(1, 'pending', 'other'), ['active'], true, 'me')).toBe(false);
    expect(uniqueTasks([[task(2), task(1)], [task(1, 'done')]]).map((value) => [value.id, value.status])).toEqual([[2, 'pending'], [1, 'done']]);
  });
  it('照片链接只允许同源附件绝对路径', () => {
    expect(safePhotoUrl('/uploads/inspections/2/photo.jpg')).toBe('/uploads/inspections/2/photo.jpg');
    for (const url of ['https://other/photo.jpg', '//other/photo.jpg', 'javascript:alert(1)', '/uploads/\\other']) expect(safePhotoUrl(url)).toBeUndefined();
  });
});
