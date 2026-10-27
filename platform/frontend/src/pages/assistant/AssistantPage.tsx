import { ClearOutlined, SendOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Empty, Input, List, Space, Spin, Tag, Typography, message } from 'antd';
import { useState } from 'react';
import { api, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useSite } from '../../sites/SiteProvider';

type AssistantSource = { id?: number; title?: string; category?: string; score?: number; source?: string };
type AssistantAnswer = { answer: string; mode: string; sources?: AssistantSource[]; error?: string; local_answer?: string };
type ConversationItem = { id: number; question: string; result?: AssistantAnswer; requestError?: string };

const quickQuestions = [
  '当前水位是多少？',
  '有哪些未闭环预警？',
  '巡检待办情况如何？',
  '当前有哪些隐患？',
  '堤防风险情况怎么样？',
  '六项机制进度如何？',
  '汛限水位怎么控制？',
];
const modeLabel: Record<string, string> = { llm: '大模型', local: '本地数据' };

export function AssistantPage() {
  const { siteId } = useSite();
  const [question, setQuestion] = useState('');
  const [conversation, setConversation] = useState<ConversationItem[]>([]);
  const [loading, setLoading] = useState(false);

  async function ask(input: string) {
    const text = input.trim();
    if (!text || loading) return;
    if (!siteId) {
      message.warning('请先选择水库');
      return;
    }
    const id = Date.now() + Math.random();
    setQuestion('');
    setConversation((items) => [...items, { id, question: text }]);
    setLoading(true);
    try {
      const result = await api<AssistantAnswer>('/api/assistant/ask', {
        method: 'POST',
        body: jsonBody({ site_id: siteId, question: text }),
      });
      setConversation((items) => items.map((item) => item.id === id ? { ...item, result } : item));
    } catch (error) {
      const detail = error instanceof Error ? error.message : '请求失败，请稍后重试';
      setConversation((items) => items.map((item) => item.id === id ? { ...item, requestError: detail } : item));
    } finally {
      setLoading(false);
    }
  }

  return <div className="page-wrap">
    <PageHeader title="AI 助手" description="回答基于当前水库的平台数据与知识库；请核实重要结论。" extra={<Button icon={<ClearOutlined />} onClick={() => { setConversation([]); setQuestion(''); }}>清空对话</Button>} />
    <Card className="assistant-card">
      <Space wrap className="section-row">
        {quickQuestions.map((item) => <Button key={item} size="small" disabled={loading || !siteId} onClick={() => void ask(item)}>{item}</Button>)}
      </Space>
      {conversation.length === 0 ? <Empty className="section-row" description="可选择快速问题，或输入当前水位、预警、巡检和隐患相关问题。" /> : <List
        className="section-row"
        itemLayout="vertical"
        dataSource={conversation}
        renderItem={(item) => <List.Item key={item.id}>
          <Card size="small" style={{ width: '100%' }} title={<Space><Tag color="blue">我</Tag><Typography.Text>{item.question}</Typography.Text></Space>}>
            {item.result ? <Space direction="vertical" size="middle" style={{ width: '100%' }}>
              <Space><Tag color={item.result.mode === 'llm' ? 'green' : 'default'}>{modeLabel[item.result.mode] || item.result.mode || '未标注模式'}</Tag><Typography.Text strong>回答</Typography.Text></Space>
              <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', marginBottom: 0 }}>{item.result.answer || '暂无回答内容'}</Typography.Paragraph>
              {item.result.error && <Alert type="warning" showIcon message="服务提示" description={item.result.error} />}
              {!!item.result.sources?.length && <div>
                <Typography.Text strong>引用来源</Typography.Text>
                <List size="small" dataSource={item.result.sources} renderItem={(source, index) => <List.Item key={source.id ?? `${source.title}-${index}`}>
                  <Space wrap><Typography.Text>{source.title || '未命名来源'}</Typography.Text>{source.category && <Tag>{source.category}</Tag>}{source.source && <Typography.Text type="secondary">{source.source}</Typography.Text>}{source.score !== undefined && <Typography.Text type="secondary">相关度 {source.score}</Typography.Text>}</Space>
                </List.Item>} />
              </div>}
            </Space> : item.requestError ? <Alert type="error" showIcon message="请求失败" description={item.requestError} /> : <Space><Spin size="small" /><Typography.Text type="secondary">正在生成回答…</Typography.Text></Space>}
          </Card>
        </List.Item>}
      />}
      <form onSubmit={(event) => { event.preventDefault(); void ask(question); }}>
        <Space.Compact style={{ display: 'flex', width: '100%' }}>
          <Input value={question} onChange={(event) => setQuestion(event.target.value)} disabled={loading || !siteId} maxLength={500} placeholder="例如：当前水位是多少？" aria-label="输入问题" />
          <Button type="primary" htmlType="submit" icon={<SendOutlined />} loading={loading} disabled={!question.trim() || !siteId}>发送</Button>
        </Space.Compact>
      </form>
    </Card>
  </div>;
}
