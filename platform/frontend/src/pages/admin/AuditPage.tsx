import { DownloadOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Input, Select, Space, Table, Tag, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { api, exportCsv } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useAuth } from '../../auth/AuthProvider';
import { formatBusinessTime } from '../../utils/display';

interface AuditRow {
  id: number;
  username: string;
  method: string;
  path: string;
  status_code: number;
  ip: string;
  created_at: string;
}

export function AuditPage() {
  const { user } = useAuth();
  const [keyword, setKeyword] = useState('');
  const [method, setMethod] = useState<string>();
  const logs = useQuery({
    queryKey: ['audit-logs'],
    queryFn: () => api<AuditRow[]>('/api/audit-logs?limit=500'),
    enabled: user?.role === 'admin',
    refetchInterval: 60_000,
  });

  const rows = useMemo(() => (logs.data || []).filter((row) => {
    if (method && row.method !== method) return false;
    if (!keyword) return true;
    const text = `${row.username} ${row.path} ${row.ip}`.toLowerCase();
    return text.includes(keyword.toLowerCase());
  }), [keyword, logs.data, method]);

  if (user?.role !== 'admin') {
    return <div className="page-wrap"><Alert type="warning" showIcon message="仅系统管理员可查看操作日志" /></div>;
  }

  return (
    <div className="page-wrap">
      <PageHeader
        title="操作日志"
        description="所有写操作留痕：账号、方法、路径、状态码与来源 IP；不记录请求体"
        extra={<Space wrap>
          <Input allowClear value={keyword} onChange={(event) => setKeyword(event.target.value)} prefix={<SearchOutlined />} placeholder="搜索账号 / 路径 / IP" style={{ width: 240 }} />
          <Select allowClear value={method} onChange={setMethod} placeholder="全部方法" style={{ width: 130 }} options={['POST', 'PUT', 'PATCH', 'DELETE'].map((value) => ({ value, label: value }))} />
          <Button icon={<ReloadOutlined />} onClick={() => void logs.refetch()}>刷新</Button>
          <Button icon={<DownloadOutlined />} onClick={() => exportCsv('操作日志.csv', ['时间', '账号', '方法', '路径', '状态码', 'IP'], rows.map((row) => [formatBusinessTime(row.created_at), row.username, row.method, row.path, row.status_code, row.ip]))}>导出 CSV</Button>
        </Space>}
      />
      {logs.isError && <Alert className="section-row" type="error" showIcon message="操作日志加载失败" description={logs.error instanceof Error ? logs.error.message : '请稍后重试'} />}
      <Card title={`最近 ${rows.length} 条写操作`} extra={<Typography.Text type="secondary">仅保留最近 500 条，长期归档请配置数据保留策略</Typography.Text>}>
        <Table<AuditRow>
          rowKey="id"
          loading={logs.isLoading}
          dataSource={rows}
          scroll={{ x: 880 }}
          pagination={{ pageSize: 20, showSizeChanger: true }}
          columns={[
            { title: '时间', dataIndex: 'created_at', width: 160, render: (value: string) => formatBusinessTime(value) },
            { title: '账号', dataIndex: 'username', width: 140, render: (value: string) => value || '匿名' },
            { title: '方法', dataIndex: 'method', width: 90, render: (value: string) => <Tag color={value === 'DELETE' ? 'red' : value === 'POST' ? 'blue' : 'default'}>{value}</Tag> },
            { title: '路径', dataIndex: 'path' },
            { title: '状态码', dataIndex: 'status_code', width: 90, render: (value: number) => <Tag color={value < 400 ? 'success' : value < 500 ? 'warning' : 'error'}>{value}</Tag> },
            { title: '来源 IP', dataIndex: 'ip', width: 140, render: (value: string) => value || '—' },
          ]}
          locale={{ emptyText: '暂无操作日志' }}
        />
      </Card>
    </div>
  );
}
