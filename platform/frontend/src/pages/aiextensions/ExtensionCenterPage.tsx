import { ApiOutlined, CloudUploadOutlined, ExperimentOutlined, ReloadOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  App,
  Button,
  Card,
  Col,
  Form,
  Input,
  Modal,
  Popconfirm,
  Row,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
  Upload,
} from 'antd';
import { useState } from 'react';
import { api } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useSite } from '../../sites/SiteProvider';
import { formatBusinessTime } from '../../utils/display';
import type { AssistantCapabilities } from '../../assistant/types';

type SkillRow = AssistantCapabilities['skills'][number] & { directory: string; site_id: number | null };
type McpRow = AssistantCapabilities['mcp_servers'][number] & {
  remark: string;
  last_error: string;
  last_check_at: string | null;
  site_id: number | null;
};

export function ExtensionCenterPage() {
  const { siteId } = useSite();
  const queryClient = useQueryClient();
  const { message } = App.useApp();
  const [mcpModalOpen, setMcpModalOpen] = useState(false);
  const [form] = Form.useForm<{ name: string; url: string; remark: string }>();
  const [uploading, setUploading] = useState(false);

  const capabilities = useQuery({
    queryKey: ['assistant-capabilities-admin', siteId],
    queryFn: () => api<AssistantCapabilities>(`/api/assistant/capabilities?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const skills = useQuery({
    queryKey: ['agent-skills'],
    queryFn: () => api<SkillRow[]>('/api/assistant/skills'),
  });
  const mcpServers = useQuery({
    queryKey: ['agent-mcp'],
    queryFn: () => api<McpRow[]>('/api/assistant/mcp'),
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['agent-skills'] });
    void queryClient.invalidateQueries({ queryKey: ['agent-mcp'] });
    void queryClient.invalidateQueries({ queryKey: ['assistant-capabilities-admin'] });
  };

  const toggleSkill = useMutation({
    mutationFn: (payload: { id: number; enabled: boolean }) =>
      api(`/api/assistant/skills/${payload.id}`, { method: 'PATCH', body: JSON.stringify({ enabled: payload.enabled }) }),
    onSuccess: invalidate,
    onError: (error: Error) => message.error(`操作失败：${error.message}`),
  });

  const removeSkill = useMutation({
    mutationFn: (id: number) => api(`/api/assistant/skills/${id}`, { method: 'DELETE' }),
    onSuccess: () => { message.success('已删除'); invalidate(); },
    onError: (error: Error) => message.error(error.message),
  });

  const createMcp = useMutation({
    mutationFn: (values: { name: string; url: string; remark: string }) =>
      api('/api/assistant/mcp', { method: 'POST', body: JSON.stringify(values) }),
    onSuccess: () => { message.success('已登记，默认停用；测试通过后再启用'); setMcpModalOpen(false); form.resetFields(); invalidate(); },
    onError: (error: Error) => message.error(error.message),
  });

  const toggleMcp = useMutation({
    mutationFn: (payload: { id: number; enabled: boolean }) =>
      api(`/api/assistant/mcp/${payload.id}`, { method: 'PATCH', body: JSON.stringify({ enabled: payload.enabled }) }),
    onSuccess: invalidate,
    onError: (error: Error) => message.error(error.message),
  });

  const removeMcp = useMutation({
    mutationFn: (id: number) => api(`/api/assistant/mcp/${id}`, { method: 'DELETE' }),
    onSuccess: () => { message.success('已删除'); invalidate(); },
    onError: (error: Error) => message.error(error.message),
  });

  const testMcp = useMutation<{ ok: boolean; tools: string[]; error: string }, Error, number>({
    mutationFn: (id: number) => api<{ ok: boolean; tools: string[]; error: string }>(`/api/assistant/mcp/${id}/test`, { method: 'POST' }),
    onSuccess: (data) => {
      if (data.ok) message.success(`连通成功，发现 ${data.tools.length} 个工具：${data.tools.slice(0, 5).join('、')}${data.tools.length > 5 ? '…' : ''}`);
      else message.warning(`连通失败：${data.error}`);
      invalidate();
    },
    onError: (error: Error) => message.error(error.message),
  });

  async function uploadSkill(file: File) {
    setUploading(true);
    try {
      const body = new FormData();
      body.append('file', file);
      await api('/api/assistant/skills', { method: 'POST', body });
      message.success('技能包已上传并启用');
      invalidate();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '上传失败');
    } finally {
      setUploading(false);
    }
  }

  const llmConfigured = capabilities.data?.llm_configured ?? false;

  return <div className="page-wrap">
    <PageHeader
      title="Agent 扩展"
      description="管理 Agent 助手的内置工具、技能包与外部 MCP 服务；扩展按水库范围生效，来源全程留痕。"
      extra={<Button icon={<ReloadOutlined />} onClick={() => invalidate()}>刷新</Button>}
    />
    {!llmConfigured && (
      <Alert
        className="section-row"
        type="info"
        showIcon
        message="未配置大模型"
        description="Agent 助手当前为本地规则模式（可在任意页面随手问固定口径问题）。在系统设置或环境变量配置 LLM_BASE_URL/LLM_API_KEY/LLM_MODEL 后，将自动启用多轮对话、工具调用与技能包加载。"
      />
    )}
    <Row gutter={[16, 16]}>
      <Col xs={24} lg={8}>
        <Card size="small" title={<Space><ThunderboltOutlined />内置工具</Space>}>
          <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
            只读查询当前水库数据，随平台交付；配置大模型后由模型按需调用。
          </Typography.Paragraph>
          <Space wrap>
            {(capabilities.data?.tools ?? []).map((tool: AssistantCapabilities['tools'][number]) => <Tag key={tool.name} color="blue">{tool.label}</Tag>)}
          </Space>
        </Card>
      </Col>
      <Col xs={24} lg={16}>
        <Card size="small" title={<Space><ExperimentOutlined />技能包（SKILL.md）</Space>} extra={
          <Upload accept=".zip,.md" showUploadList={false} beforeUpload={(file) => { void uploadSkill(file); return false; }}>
            <Button size="small" loading={uploading}>上传技能包（zip / SKILL.md）</Button>
          </Upload>
        }>
          <Table
            size="small"
            rowKey="id"
            loading={skills.isLoading}
            dataSource={skills.data ?? []}
            pagination={false}
            columns={[
              { title: '名称', dataIndex: 'name', render: (_: unknown, row: SkillRow) => <Space direction="vertical" size={0}><Typography.Text strong>{row.title || row.name}</Typography.Text><Typography.Text type="secondary" style={{ fontSize: 12 }}>{row.name}</Typography.Text></Space> },
              { title: '描述', dataIndex: 'description', ellipsis: true },
              { title: '来源', dataIndex: 'source', width: 90, render: (value: string) => <Tag>{value === 'builtin' ? '内置' : '上传'}</Tag> },
              { title: '启用', dataIndex: 'enabled', width: 80, render: (value: boolean, row: SkillRow) => <Switch size="small" checked={value} onChange={(checked) => toggleSkill.mutate({ id: row.id, enabled: checked })} /> },
              {
                title: '操作', width: 80, render: (_: unknown, row: SkillRow) =>
                  row.source === 'builtin' ? <Typography.Text type="secondary" style={{ fontSize: 12 }}>不可删除</Typography.Text> : (
                    <Popconfirm title="删除该技能包？" onConfirm={() => removeSkill.mutate(row.id)}>
                      <Button size="small" type="link" danger>删除</Button>
                    </Popconfirm>
                  ),
              },
            ]}
          />
        </Card>
      </Col>
      <Col xs={24}>
        <Card size="small" title={<Space><ApiOutlined />外部 MCP 服务</Space>} extra={
          <Button size="small" icon={<CloudUploadOutlined />} onClick={() => setMcpModalOpen(true)}>登记服务</Button>
        }>
          <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
            登记后先测试连通并查看工具清单，确认无误再启用；服务仅在服务端调用，浏览器不直连外部地址。
          </Typography.Paragraph>
          <Table
            size="small"
            rowKey="id"
            loading={mcpServers.isLoading}
            dataSource={mcpServers.data ?? []}
            pagination={false}
            columns={[
              { title: '名称', dataIndex: 'name', width: 140 },
              { title: '地址', dataIndex: 'url', ellipsis: true, render: (value: string) => <Typography.Text copyable={{ text: value }} style={{ fontSize: 12 }}>{value}</Typography.Text> },
              {
                title: '连通状态', dataIndex: 'last_status', width: 200,
                render: (value: string, row: McpRow) => (
                  <Space direction="vertical" size={0}>
                    <Space>
                      {value === 'ok' ? <Tag color="green">正常 · {row.last_tools.length} 个工具</Tag> : value === 'error' ? <Tag color="red">失败</Tag> : <Tag>未测试</Tag>}
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>{row.last_check_at ? formatBusinessTime(row.last_check_at) : ''}</Typography.Text>
                    </Space>
                    {row.last_error && <Typography.Text type="danger" style={{ fontSize: 12 }} ellipsis>{row.last_error}</Typography.Text>}
                  </Space>
                ),
              },
              { title: '启用', dataIndex: 'enabled', width: 80, render: (value: boolean, row: McpRow) => <Switch size="small" checked={value} onChange={(checked) => toggleMcp.mutate({ id: row.id, enabled: checked })} /> },
              {
                title: '操作', width: 140, render: (_: unknown, row: McpRow) => (
                  <Space>
                    <Button size="small" type="link" loading={testMcp.isPending && testMcp.variables === row.id} onClick={() => testMcp.mutate(row.id)}>测试</Button>
                    <Popconfirm title="删除该服务？" onConfirm={() => removeMcp.mutate(row.id)}>
                      <Button size="small" type="link" danger>删除</Button>
                    </Popconfirm>
                  </Space>
                ),
              },
            ]}
          />
        </Card>
      </Col>
    </Row>

    <Modal
      title="登记 MCP 服务"
      open={mcpModalOpen}
      onCancel={() => setMcpModalOpen(false)}
      onOk={() => form.validateFields().then((values) => createMcp.mutate(values))}
      confirmLoading={createMcp.isPending}
      okText="登记"
      cancelText="取消"
    >
      <Form form={form} layout="vertical" initialValues={{ remark: '' }}>
        <Form.Item name="name" label="服务名（小写字母数字与连字符）" rules={[{ required: true, pattern: /^[a-z0-9][a-z0-9-]*$/, message: '仅小写字母、数字与连字符' }]}>
          <Input placeholder="video-analysis" />
        </Form.Item>
        <Form.Item name="url" label="服务地址（HTTP，支持 streamable HTTP / SSE）" rules={[{ required: true, type: 'url', message: '请输入有效地址' }]}>
          <Input placeholder="http://192.168.1.10:9000/mcp" />
        </Form.Item>
        <Form.Item name="remark" label="备注">
          <Input placeholder="例如：视频水尺分析服务" />
        </Form.Item>
      </Form>
    </Modal>
  </div>;
}
