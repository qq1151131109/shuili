import { Alert, Form, Input, Modal, message } from 'antd';
import { useState } from 'react';
import { api, jsonBody } from '../api/client';

export function ChangePasswordModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);

  async function submit(values: { old_password: string; new_password: string }) {
    setLoading(true);
    try {
      await api('/api/auth/change-password', { method: 'POST', body: jsonBody(values) });
      message.success('密码已修改，其他会话需要重新登录');
      form.resetFields();
      onClose();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '修改失败');
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal title="修改密码" open={open} onCancel={onClose} onOk={() => void form.submit()} okText="确认修改" confirmLoading={loading} destroyOnClose>
      <Alert type="info" showIcon message="新密码至少 10 位，需同时包含字母和数字；修改后旧令牌立即失效。" />
      <Form form={form} layout="vertical" onFinish={submit} style={{ marginTop: 16 }}>
        <Form.Item name="old_password" label="原密码" rules={[{ required: true, message: '请输入原密码' }]}><Input.Password autoComplete="current-password" /></Form.Item>
        <Form.Item name="new_password" label="新密码" rules={[{ required: true, message: '请输入新密码' }, { min: 10, message: '至少 10 位' }]}><Input.Password autoComplete="new-password" /></Form.Item>
      </Form>
    </Modal>
  );
}
