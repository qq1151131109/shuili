import { Card, Empty, Space, Typography } from 'antd';

export function PageHeader({ title, description, extra }: { title: string; description?: string; extra?: React.ReactNode }) {
  return <div className="page-header"><div><Typography.Title level={2}>{title}</Typography.Title>{description && <Typography.Paragraph type="secondary">{description}</Typography.Paragraph>}</div>{extra && <Space>{extra}</Space>}</div>;
}

export function PageError({ message }: { message: string }) { return <Card><Empty description={message} /></Card>; }
