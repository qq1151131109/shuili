export type ChatPart =
  | { type: 'text'; text: string }
  | { type: 'tool_call'; name: string; args: unknown; source: string }
  | { type: 'tool_result'; name: string; content: string; source: string };

export type ChatMessage = {
  id: number;
  role: 'user' | 'assistant';
  parts: ChatPart[];
  status: 'pending' | 'done' | 'error';
  model?: string;
  error?: string;
};

export type ConversationSummary = {
  id: number;
  site_id: number;
  title: string;
  updated_at: string;
};

export type AssistantCapabilities = {
  llm_configured: boolean;
  model: string;
  tools: Array<{ name: string; label: string; source: string }>;
  skills: Array<{ id: number; name: string; title: string; description: string; enabled: boolean; source: string }>;
  mcp_servers: Array<{ id: number; name: string; url: string; enabled: boolean; last_status: string; last_tools: string[] }>;
};

export const TOOL_LABELS: Record<string, string> = {
  get_latest_water_level: '查最新水位',
  get_latest_rainfall: '查最新雨量',
  list_open_alarms: '查未闭环预警',
  get_inspection_summary: '查巡检概况',
  list_open_hazards: '查隐患与危险源',
  get_dike_overview: '查堤防概况',
  get_station_status: '查测站在线',
  get_maintenance_summary: '查管护工单',
  search_knowledge: '检索知识库',
  load_skill: '加载技能包',
};

export function toolLabel(name: string): string {
  if (TOOL_LABELS[name]) return TOOL_LABELS[name];
  return name.replace(/^mcp-/, '');
}

export function sourceLabel(source: string): string {
  if (source === 'builtin') return '平台数据';
  if (source === 'skill') return '技能包';
  if (source.startsWith('mcp:')) return `MCP·${source.slice(4)}`;
  return '外部服务';
}
