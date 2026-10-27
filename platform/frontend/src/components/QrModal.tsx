import { Modal, Space, Typography } from 'antd';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';

export function QrImage({ value, size = 180 }: { value: string; size?: number }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let active = true;
    QRCode.toDataURL(value, { width: size, margin: 1, errorCorrectionLevel: 'M' })
      .then((url) => { if (active) setSrc(url); })
      .catch(() => { if (active) setSrc(''); });
    return () => { active = false; };
  }, [size, value]);
  return src ? <img src={src} width={size} height={size} alt={`二维码 ${value}`} /> : <div style={{ width: size, height: size, background: '#f5f8fa', borderRadius: 8 }} />;
}

export function QrModal({ open, title, value, description, onClose }: { open: boolean; title: string; value: string; description?: string; onClose: () => void }) {
  return (
    <Modal open={open} title={title} footer={null} onCancel={onClose} width={340} destroyOnClose>
      <Space direction="vertical" align="center" style={{ width: '100%', padding: '8px 0' }}>
        <QrImage value={value} />
        <Typography.Text code copyable={{ text: value }}>{value}</Typography.Text>
        {description && <Typography.Text type="secondary" style={{ textAlign: 'center' }}>{description}</Typography.Text>}
      </Space>
    </Modal>
  );
}
