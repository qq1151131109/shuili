import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Descriptions, Tag, Typography } from 'antd';
import { formatBusinessTime, formatValue } from '../../utils/display';
import {
  CHECKLIST_ITEMS,
  checklistText,
  deviceStateLabel,
  durationText,
  flowRegimeLabel,
  openingDelta,
} from '../monitoring/gate-format';

export type PrintableTicket = {
  op_no: string;
  gate_name: string;
  gate_no: string;
  operation_type: string;
  dispatch_order_id?: number | null;
  reason: string;
  status: string;
  applicant: string;
  approver: string;
  approval_note: string;
  applied_at: string;
  approved_at: string | null;
  before_opening_pct: number | null;
  before_opening_at: number | null;
  target_opening_pct: number;
  after_opening_pct: number | null;
  executed_at: string | null;
  executor: string;
  monitor: string;
  exec_started_at: string | null;
  exec_finished_at: string | null;
  level_up_before: number | null;
  level_down_before: number | null;
  level_up_after: number | null;
  level_down_after: number | null;
  flow_regime: string;
  device_before: string;
  device_after: string;
  abnormal: string;
  measures: string;
  checklist: string[];
  signature: string;
  signed_at: string | null;
  measured_opening_pct: number | null;
  measured_at: string | null;
  note: string;
};

export type LedgerRow = PrintableTicket;

const OPERATION_LABEL: Record<string, string> = { open: '开闸', close: '关闸', adjust: '调整开度' };
const STATUS_LABEL: Record<string, string> = {
  pending: '待批准',
  approved: '已批准',
  executed: '已执行',
  cancelled: '已取消',
};

function cell(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  return String(value);
}

/**
 * 单票与月台账打印：用 portal 放到 body 上，打印时只保留记录单。
 * 打印样式见 monitoring.css 的 body.gate-printing 规则。
 */
export function GatePrintSheet({
  ticket,
  ledger,
  monthLabel,
  siteName,
}: {
  ticket?: PrintableTicket | null;
  ledger?: LedgerRow[] | null;
  monthLabel?: string;
  siteName?: string;
}) {
  const [today] = useState(() => formatBusinessTime(new Date().toISOString()));
  const content = useMemo(() => {
    if (ticket) {
      const delta = openingDelta(ticket.after_opening_pct, ticket.measured_opening_pct);
      return (
        <div className="gate-sheet">
          <h1>闸门启闭运行记录</h1>
          <div className="gate-sheet-meta">
            <span>票号：{cell(ticket.op_no)}</span>
            <span>打印时间：{today}</span>
          </div>
          <table>
            <tbody>
              <tr>
                <th>闸门</th>
                <td>{ticket.gate_no ? `${ticket.gate_no} 号孔 · ` : ''}{ticket.gate_name}</td>
                <th>操作类型</th>
                <td>{OPERATION_LABEL[ticket.operation_type] || ticket.operation_type}</td>
              </tr>
              <tr>
                <th>操作依据</th>
                <td colSpan={3}>{cell(ticket.reason)}{ticket.dispatch_order_id ? `（调度指令 #${ticket.dispatch_order_id}）` : ''}</td>
              </tr>
              <tr>
                <th>申请</th>
                <td>{cell(ticket.applicant)} · {formatBusinessTime(ticket.applied_at)}</td>
                <th>批准</th>
                <td>{cell(ticket.approver)} · {ticket.approved_at ? formatBusinessTime(ticket.approved_at) : '未批准'}</td>
              </tr>
              <tr>
                <th>操作开始</th>
                <td>{ticket.exec_started_at ? formatBusinessTime(ticket.exec_started_at) : '—'}</td>
                <th>操作结束</th>
                <td>{ticket.exec_finished_at ? formatBusinessTime(ticket.exec_finished_at) : '—'}（历时 {durationText(ticket.exec_started_at, ticket.exec_finished_at)}）</td>
              </tr>
              <tr>
                <th>开度（操作前 → 目标 → 实际）</th>
                <td colSpan={3}>
                  {ticket.before_opening_pct == null ? '—' : `${formatValue(ticket.before_opening_pct, 1)}%`} → {formatValue(ticket.target_opening_pct, 1)}% → {ticket.after_opening_pct == null ? '—' : `${formatValue(ticket.after_opening_pct, 1)}%`}
                  {ticket.measured_opening_pct != null ? `；同时段遥测 ${formatValue(ticket.measured_opening_pct, 1)}%，${delta.text}` : '；同时段无遥测可比'}
                </td>
              </tr>
              <tr>
                <th>上游水位（前 → 后）</th>
                <td>{ticket.level_up_before == null ? '—' : `${formatValue(ticket.level_up_before)} m`} → {ticket.level_up_after == null ? '—' : `${formatValue(ticket.level_up_after)} m`}</td>
                <th>下游水位（前 → 后）</th>
                <td>{ticket.level_down_before == null ? '—' : `${formatValue(ticket.level_down_before)} m`} → {ticket.level_down_after == null ? '—' : `${formatValue(ticket.level_down_after)} m`}</td>
              </tr>
              <tr>
                <th>流态</th>
                <td>{flowRegimeLabel(ticket.flow_regime)}</td>
                <th>设备状况（前 → 后）</th>
                <td>{deviceStateLabel(ticket.device_before)} → {deviceStateLabel(ticket.device_after)}</td>
              </tr>
              <tr>
                <th>异常情况</th>
                <td colSpan={3}>{cell(ticket.abnormal)}</td>
              </tr>
              <tr>
                <th>采取的措施</th>
                <td colSpan={3}>{cell(ticket.measures)}</td>
              </tr>
              <tr>
                <th>操作前检查</th>
                <td colSpan={3}>{checklistText(ticket.checklist)}</td>
              </tr>
              <tr>
                <th>操作人</th>
                <td>{cell(ticket.executor)}（签字：{cell(ticket.signature)}）</td>
                <th>监护人</th>
                <td>{cell(ticket.monitor)}</td>
              </tr>
              <tr>
                <th>备注</th>
                <td colSpan={3}>{cell(ticket.note)}</td>
              </tr>
            </tbody>
          </table>
          <p className="gate-sheet-note">
            本记录由平台按操作票登记内容打印，登记值不按遥测自动改写；遥测值仅作对账参考。状态：{STATUS_LABEL[ticket.status] || ticket.status}。
          </p>
        </div>
      );
    }
    const rows = ledger || [];
    return (
      <div className="gate-sheet">
        <h1>{siteName || ''}闸门运行操作台账</h1>
        <div className="gate-sheet-meta">
          <span>月份：{monthLabel || '—'}</span>
          <span>共 {rows.length} 条</span>
        </div>
        <table>
          <thead>
            <tr>
              <th>票号</th>
              <th>闸孔</th>
              <th>类型</th>
              <th>操作时间</th>
              <th>开度（前→目标→实际）</th>
              <th>上下游水位（前→后）</th>
              <th>监护人</th>
              <th>操作人/签字</th>
              <th>异常</th>
              <th>状态</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.op_no}>
                <td>{row.op_no}</td>
                <td>{cell(row.gate_no)}</td>
                <td>{OPERATION_LABEL[row.operation_type] || row.operation_type}</td>
                <td>{row.exec_finished_at ? formatBusinessTime(row.exec_finished_at) : formatBusinessTime(row.applied_at)}</td>
                <td>
                  {row.before_opening_pct == null ? '—' : formatValue(row.before_opening_pct, 1)}→{formatValue(row.target_opening_pct, 1)}→{row.after_opening_pct == null ? '—' : formatValue(row.after_opening_pct, 1)}
                </td>
                <td>
                  {row.level_up_before == null ? '—' : formatValue(row.level_up_before)} / {row.level_down_before == null ? '—' : formatValue(row.level_down_before)} → {row.level_up_after == null ? '—' : formatValue(row.level_up_after)} / {row.level_down_after == null ? '—' : formatValue(row.level_down_after)}
                </td>
                <td>{cell(row.monitor)}</td>
                <td>{row.executor || '—'}{row.signature ? ` / ${row.signature}` : ''}</td>
                <td>{cell(row.abnormal)}</td>
                <td>{STATUS_LABEL[row.status] || row.status}</td>
              </tr>
            ))}
            {rows.length === 0 ? (
              <tr>
                <td colSpan={10}>本月没有操作票</td>
              </tr>
            ) : null}
          </tbody>
        </table>
        <p className="gate-sheet-note">台账按申请时间归月，含调度指令来源；平台不自动改写登记值。</p>
      </div>
    );
  }, [ticket, ledger, monthLabel, siteName, today]);

  if (!ticket && !ledger) return null;
  return createPortal(content, document.body);
}

/** 打印前挂 body 类，打印结束（或超时兜底）后移除，避免影响其它页面打印。 */
export function runGatePrint() {
  if (typeof document === 'undefined') return;
  document.body.classList.add('gate-printing');
  const cleanup = () => {
    document.body.classList.remove('gate-printing');
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup);
  window.setTimeout(() => {
    try {
      window.print();
    } finally {
      window.setTimeout(cleanup, 1500);
    }
  }, 60);
}

export function GateTicketDetail({ ticket }: { ticket: PrintableTicket }) {
  const delta = openingDelta(ticket.after_opening_pct, ticket.measured_opening_pct);
  return (
    <Descriptions column={2} size="small" bordered>
      <Descriptions.Item label="票号">{ticket.op_no}</Descriptions.Item>
      <Descriptions.Item label="状态"><Tag>{STATUS_LABEL[ticket.status] || ticket.status}</Tag></Descriptions.Item>
      <Descriptions.Item label="闸门">{ticket.gate_no ? `${ticket.gate_no} 号孔 · ` : ''}{ticket.gate_name}</Descriptions.Item>
      <Descriptions.Item label="类型">{OPERATION_LABEL[ticket.operation_type] || ticket.operation_type}</Descriptions.Item>
      <Descriptions.Item label="操作依据" span={2}>{ticket.reason || '—'}</Descriptions.Item>
      <Descriptions.Item label="申请">{ticket.applicant} · {formatBusinessTime(ticket.applied_at)}</Descriptions.Item>
      <Descriptions.Item label="批准">{ticket.approver || '—'}{ticket.approved_at ? ` · ${formatBusinessTime(ticket.approved_at)}` : ''}</Descriptions.Item>
      <Descriptions.Item label="操作开始 / 结束">
        {ticket.exec_started_at ? formatBusinessTime(ticket.exec_started_at) : '—'} / {ticket.exec_finished_at ? formatBusinessTime(ticket.exec_finished_at) : '—'}
      </Descriptions.Item>
      <Descriptions.Item label="历时">{durationText(ticket.exec_started_at, ticket.exec_finished_at)}</Descriptions.Item>
      <Descriptions.Item label="开度变化">
        {ticket.before_opening_pct == null ? '—' : `${formatValue(ticket.before_opening_pct, 1)}%`} → {formatValue(ticket.target_opening_pct, 1)}% → {ticket.after_opening_pct == null ? '—' : `${formatValue(ticket.after_opening_pct, 1)}%`}
      </Descriptions.Item>
      <Descriptions.Item label="遥测对账">
        {ticket.measured_opening_pct == null ? '无同时段遥测' : `${formatValue(ticket.measured_opening_pct, 1)}%，${delta.text}`}
      </Descriptions.Item>
      <Descriptions.Item label="上游水位（前 → 后）">
        {ticket.level_up_before == null ? '—' : `${formatValue(ticket.level_up_before)} m`} → {ticket.level_up_after == null ? '—' : `${formatValue(ticket.level_up_after)} m`}
      </Descriptions.Item>
      <Descriptions.Item label="下游水位（前 → 后）">
        {ticket.level_down_before == null ? '—' : `${formatValue(ticket.level_down_before)} m`} → {ticket.level_down_after == null ? '—' : `${formatValue(ticket.level_down_after)} m`}
      </Descriptions.Item>
      <Descriptions.Item label="流态">{flowRegimeLabel(ticket.flow_regime)}</Descriptions.Item>
      <Descriptions.Item label="设备状况（前 → 后）">{deviceStateLabel(ticket.device_before)} → {deviceStateLabel(ticket.device_after)}</Descriptions.Item>
      <Descriptions.Item label="异常情况" span={2}>{ticket.abnormal || '—'}</Descriptions.Item>
      <Descriptions.Item label="采取措施" span={2}>{ticket.measures || '—'}</Descriptions.Item>
      <Descriptions.Item label="操作前检查" span={2}>{checklistText(ticket.checklist)}</Descriptions.Item>
      <Descriptions.Item label="操作人 / 签字">{ticket.executor || '—'} / {ticket.signature || '—'}</Descriptions.Item>
      <Descriptions.Item label="监护人">{ticket.monitor || '—'}</Descriptions.Item>
      <Descriptions.Item label="备注" span={2}>{ticket.note || '—'}</Descriptions.Item>
    </Descriptions>
  );
}

export function ChecklistSummary({ items }: { items?: string[] | null }) {
  if (!items || items.length === 0) return <Typography.Text type="secondary">未记录</Typography.Text>;
  return (
    <span>
      {CHECKLIST_ITEMS.filter((item) => items.includes(item.key)).map((item) => (
        <Tag key={item.key}>{item.label}</Tag>
      ))}
      {items.length < CHECKLIST_ITEMS.length ? <Tag color="warning">缺项 {CHECKLIST_ITEMS.length - items.length}</Tag> : null}
    </span>
  );
}
