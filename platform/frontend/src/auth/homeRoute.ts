import type { Role } from '../types/api';

/** 控制台首页：巡检员落在巡检工作台，其余角色落在总览。 */
export function consoleHomePath(role: Role | undefined | null): string {
  return role === 'inspector' ? '/inspection' : '/overview';
}
