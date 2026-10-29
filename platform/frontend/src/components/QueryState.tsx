import { Alert, Button, Space, Typography } from 'antd';

type QueryLike = {
  isError: boolean;
  isFetching?: boolean;
  error: unknown;
  data?: unknown;
  refetch: () => unknown;
};

function reason(query: QueryLike) {
  return query.error instanceof Error ? query.error.message : '请求失败，请稍后重试';
}

/** 请求失败：明确区分“请求失败”和“没有数据”，避免失败被显示成空表。 */
export function QueryFailure({ label, query }: { label: string; query: QueryLike }) {
  if (!query.isError) return null;
  return (
    <Alert
      type="error"
      showIcon
      message={`${label}加载失败`}
      description={<Space><Typography.Text>{reason(query)}</Typography.Text><Button size="small" onClick={() => void query.refetch()}>重试</Button></Space>}
    />
  );
}

/** 请求失败时的行内提示，用于卡片标题旁的小字，不占整块版面。 */
export function QueryFailureText({ label, query }: { label: string; query: QueryLike }) {
  if (!query.isError) return null;
  return (
    <Typography.Text type="danger">
      {label}加载失败：{reason(query)}{' '}
      <Button type="link" size="small" onClick={() => void query.refetch()}>重试</Button>
    </Typography.Text>
  );
}
