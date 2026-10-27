import { LockOutlined, UserOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Form, Input, Typography } from 'antd';
import { useState } from 'react';
import { useAuth } from '../auth/AuthProvider';

export function LoginPage() {
  const { login } = useAuth();
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  return <div className="login-shell">
    <Card className="login-card" bordered={false}>
      <div className="brand-mark">水</div>
      <Typography.Title level={2}>水库运行安全平台</Typography.Title>
      <Typography.Paragraph type="secondary">Reservoir OS · 运行态势与安全管理</Typography.Paragraph>
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 18 }} />}
      <Form layout="vertical" initialValues={{ username: 'admin' }} onFinish={async (values) => {
        setError(''); setSubmitting(true);
        try { await login(values.username, values.password); } catch (e) { setError(e instanceof Error ? e.message : '登录失败'); } finally { setSubmitting(false); }
      }}>
        <Form.Item label="用户名" name="username" rules={[{ required: true, message: '请输入用户名' }]}><Input prefix={<UserOutlined />} size="large" /></Form.Item>
        <Form.Item label="密码" name="password" rules={[{ required: true, message: '请输入密码' }]}><Input.Password prefix={<LockOutlined />} size="large" /></Form.Item>
        <Button type="primary" htmlType="submit" size="large" block loading={submitting}>登录</Button>
      </Form>
      <Typography.Text type="secondary" className="login-hint">演示账号：admin / manager / inspector</Typography.Text>
    </Card>
  </div>;
}
