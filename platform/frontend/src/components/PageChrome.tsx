import { Card, Empty, Space, Typography } from 'antd';

/** 页面名称由顶栏面包屑承担，内容区只保留说明和操作，避免同一标题重复出现。 */
export function PageHeader({ title, description, extra }: { title: string; description?: string; extra?: React.ReactNode }) {
  return <div className="page-header" data-page={title}><h2 className="page-header-title">{title}</h2>{description && <Typography.Paragraph type="secondary" className="page-header-note">{description}</Typography.Paragraph>}{extra && <Space className="page-header-extra">{extra}</Space>}</div>;
}

export function PageError({ message }: { message: string }) { return <Card><Empty description={message} /></Card>; }
