import { Button, Card, Space, Table, Tag } from 'antd';
import { useNavigate } from 'react-router-dom';
import { PageHeader } from './PageChrome';

export type ModuleItemStatus = '未接入' | '未配置' | '未录入' | '待建设';

export type ModuleSpec = {
  title: string;
  summary: string;
  status: ModuleItemStatus;
  items: Array<{ name: string; source: string; status: ModuleItemStatus }>;
  related?: Array<{ label: string; path: string }>;
};

const STATUS_COLOR: Record<ModuleItemStatus, string> = {
  未接入: 'default',
  未配置: 'orange',
  未录入: 'gold',
  待建设: 'default',
};

/** 还没有后端数据的模块：只登记栏目结构与接入清单，不展示任何示例数据。 */
export function ModulePlaceholder({ spec }: { spec: ModuleSpec }) {
  const navigate = useNavigate();
  return (
    <div className="page-wrap">
      <PageHeader title={spec.title} description={spec.summary} extra={<Tag color={STATUS_COLOR[spec.status]}>{spec.status}</Tag>} />
      <Card size="small" title="接入清单">
        <Table
          rowKey="name"
          size="small"
          pagination={false}
          dataSource={spec.items}
          columns={[
            { title: '数据项', dataIndex: 'name' },
            { title: '来源 / 依赖', dataIndex: 'source' },
            { title: '状态', dataIndex: 'status', width: 110, render: (value: ModuleItemStatus) => <Tag color={STATUS_COLOR[value]}>{value}</Tag> },
          ]}
        />
      </Card>
      {spec.related?.length ? (
        <Card size="small" title="相关模块" className="section-row">
          <Space wrap>
            {spec.related.map((item) => (
              <Button key={item.path} type="link" onClick={() => navigate(item.path)}>{item.label}</Button>
            ))}
          </Space>
        </Card>
      ) : null}
    </div>
  );
}
