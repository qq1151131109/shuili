import { Tag, Typography } from 'antd';
import { ThoughtChain } from '@ant-design/x';
import { LoadingOutlined, ToolOutlined } from '@ant-design/icons';
import type { ChatMessage } from './types';
import { sourceLabel, toolLabel } from './types';

type ChainStep = {
  key: string;
  title: string;
  description: React.ReactNode;
  status: 'pending' | 'success' | 'error';
  icon: React.ReactNode;
};

/** assistant 消息正文：工具步骤（ThoughtChain）+ 文本段落 + 错误提示。 */
export function MessageBody({ message }: { message: ChatMessage }) {
  const steps: ChainStep[] = [];
  let pendingCall: { name: string; source: string } | null = null;
  let stepIndex = 0;

  for (const part of message.parts) {
    if (part.type === 'tool_call') {
      pendingCall = { name: part.name, source: part.source };
    } else if (part.type === 'tool_result') {
      stepIndex += 1;
      steps.push({
        key: `step-${stepIndex}`,
        title: toolLabel(part.name),
        description: (
          <span>
            <Tag style={{ marginRight: 4 }}>{sourceLabel(part.source)}</Tag>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>{part.content.slice(0, 160)}</Typography.Text>
          </span>
        ),
        status: 'success',
        icon: <ToolOutlined />,
      });
      pendingCall = null;
    }
  }
  if (pendingCall) {
    stepIndex += 1;
    steps.push({
      key: `step-${stepIndex}`,
      title: toolLabel(pendingCall.name),
      description: <Tag>{sourceLabel(pendingCall.source)}</Tag>,
      status: 'pending',
      icon: <LoadingOutlined />,
    });
  }

  const textParts = message.parts.filter((part): part is { type: 'text'; text: string } => part.type === 'text');
  const text = textParts.map((part) => part.text).join('');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
      {steps.length > 0 && <ThoughtChain items={steps} size="small" collapsible />}
      {text ? <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', marginBottom: 0 }}>{text}</Typography.Paragraph> : null}
      {!text && steps.length === 0 && message.status === 'pending' && (
        <Typography.Text type="secondary">正在思考…</Typography.Text>
      )}
      {message.status === 'error' && message.error && (
        <Typography.Text type="danger" style={{ fontSize: 12 }}>出错了：{message.error}</Typography.Text>
      )}
      {message.status === 'done' && message.model && text && (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {message.model === 'local' ? '本地规则回答（未配置大模型）' : `模型：${message.model}`}
        </Typography.Text>
      )}
    </div>
  );
}
