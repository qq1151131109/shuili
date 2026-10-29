import {
  DeleteOutlined,
  MessageOutlined,
  PlusOutlined,
  RobotOutlined,
} from '@ant-design/icons';
import { Alert, App as AntApp, Button, Drawer, Empty, Popconfirm, Skeleton, Space, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Bubble, Conversations, Sender } from '@ant-design/x';
import { useMemo, useState } from 'react';
import { api } from '../api/client';
import { useSite } from '../sites/SiteProvider';
import { formatBusinessTime } from '../utils/display';
import { MessageBody } from './MessageBody';
import type { AssistantCapabilities, ChatMessage } from './types';
import { useAgentChat } from './useAgentChat';

const QUICK_QUESTIONS = [
  '当前水位是多少？',
  '有哪些未闭环预警？',
  '巡检待办情况如何？',
  '当前有哪些隐患？',
  '堤防风险情况怎么样？',
  '六项机制进度如何？',
  '汛限水位怎么控制？',
];

export function AssistantDrawer({ open, onClose, context }: { open: boolean; onClose: () => void; context?: string }) {
  const { message: toast } = AntApp.useApp();
  const { siteId } = useSite();
  const [input, setInput] = useState('');
  const [showConversations, setShowConversations] = useState(false);
  const { messages, conversationId, loading, conversations, send, stop, newConversation, openConversation, deleteConversation } =
    useAgentChat(siteId, context);

  const capabilities = useQuery({
    queryKey: ['assistant-capabilities', siteId],
    queryFn: () => api<AssistantCapabilities>(`/api/assistant/capabilities?site_id=${siteId}`),
    enabled: Boolean(siteId) && open,
    staleTime: 60_000,
  });

  const bubbleItems = useMemo(
    () =>
      messages.map((item: ChatMessage) => ({
        key: item.id,
        role: item.role,
        loading: item.role === 'assistant' && item.status === 'pending' && item.parts.length === 0,
        content: item,
        messageRender: () => (item.role === 'user'
          ? <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', marginBottom: 0 }}>{item.parts[0]?.type === 'text' ? item.parts[0].text : ''}</Typography.Paragraph>
          : <MessageBody message={item} />),
      })),
    [messages],
  );

  async function submit(question: string) {
    const text = question.trim();
    if (!text) return;
    if (!siteId) {
      toast.warning('请先选择水库');
      return;
    }
    setInput('');
    await send(text);
  }

  return (
    <Drawer
      open={open}
      onClose={onClose}
      placement="right"
      width={520}
      title={
        <Space>
          <RobotOutlined style={{ color: '#0f6b87' }} />
          <span>Agent 助手</span>
          {capabilities.data && (
            <Typography.Text type="secondary" style={{ fontSize: 12, fontWeight: 400 }}>
              {capabilities.data.llm_configured ? capabilities.data.model : '本地规则模式'}
            </Typography.Text>
          )}
        </Space>
      }
      extra={
        <Space>
          <Button
            size="small"
            icon={<MessageOutlined />}
            onClick={() => setShowConversations((value) => !value)}
          >
            会话
          </Button>
          <Button size="small" icon={<PlusOutlined />} onClick={newConversation}>
            新对话
          </Button>
        </Space>
      }
      styles={{
        wrapper: { maxWidth: '100%' },
        body: { display: 'flex', flexDirection: 'column', padding: '12px 12px 0' },
      }}
    >
      {capabilities.data && !capabilities.data.llm_configured && (
        <Alert
          style={{ marginBottom: 8 }}
          type="info"
          showIcon
          message="未配置大模型"
          description="当前回答来自平台本地规则（水位/预警/巡检等固定口径）；配置 LLM 后自动升级为多轮问数与工具调用。"
        />
      )}

      {showConversations && (
        <div style={{ marginBottom: 8, maxHeight: 200, overflow: 'auto' }}>
          {conversations.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无历史会话" />
          ) : (
            <Conversations
              activeKey={conversationId === null ? undefined : String(conversationId)}
              onActiveChange={(key) => {
                void openConversation(Number(key));
                setShowConversations(false);
              }}
              items={conversations.map((item) => ({
                key: String(item.id),
                label: (
                  <Space direction="vertical" size={0} style={{ width: '100%' }}>
                    <Typography.Text ellipsis style={{ maxWidth: 260 }}>{item.title || '未命名会话'}</Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>{formatBusinessTime(item.updated_at)}</Typography.Text>
                  </Space>
                ),
              }))}
              menu={(item) => ({
                items: [
                  {
                    key: 'delete',
                    label: (
                      <Popconfirm title="删除该会话？" onConfirm={() => void deleteConversation(Number(item.key))}>
                        <Space><DeleteOutlined />删除</Space>
                      </Popconfirm>
                    ),
                  },
                ],
              })}
            />
          )}
        </div>
      )}

      <div style={{ flex: 1, overflow: 'auto', minHeight: 0 }}>
        {messages.length === 0 ? (
          <div style={{ padding: '24px 8px' }}>
            <Typography.Title level={5} style={{ marginTop: 0 }}>问平台数据，随手一问</Typography.Title>
            <Typography.Paragraph type="secondary">
              回答基于当前水库的实时数据与知识库；工具查询步骤全程留痕。
              {capabilities.data?.skills?.length ? ` 已加载 ${capabilities.data.skills.filter((skill) => skill.enabled).length} 个技能包。` : ''}
            </Typography.Paragraph>
            <Space direction="vertical" size={4} style={{ width: '100%' }}>
              {QUICK_QUESTIONS.map((question) => (
                <Button key={question} block style={{ textAlign: 'left' }} disabled={!siteId || loading} onClick={() => void submit(question)}>
                  {question}
                </Button>
              ))}
            </Space>
            {capabilities.isLoading && <Skeleton active paragraph={{ rows: 2 }} style={{ marginTop: 16 }} />}
          </div>
        ) : (
          <Bubble.List
            autoScroll
            roles={{
              user: { placement: 'end', variant: 'filled', styles: { content: { background: '#0f6b87', color: '#fff', maxWidth: '85%' } } },
              assistant: { placement: 'start', variant: 'outlined', styles: { content: { maxWidth: '100%' } } },
            }}
            items={bubbleItems}
          />
        )}
      </div>

      <div style={{ position: 'sticky', bottom: 0, background: 'inherit', padding: '8px 0 12px' }}>
        <Sender
          value={input}
          onChange={setInput}
          onSubmit={(value) => void submit(value)}
          loading={loading}
          onCancel={stop}
          disabled={!siteId}
          placeholder={siteId ? '例如：当前水位是多少？回车发送' : '请先选择水库'}
        />
        <Typography.Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 6 }}>
          回答基于平台数据与知识库检索，重要结论请以页面数据与正式文件为准；预报预演不作调度依据。
        </Typography.Text>
      </div>
    </Drawer>
  );
}
