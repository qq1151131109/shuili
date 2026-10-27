import { Alert, Card, Col, Descriptions, Image, Row, Space, Statistic, Tag, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';

interface GaugeSample {
  sample_id: string;
  source: string;
  original_image: string;
  annotated_image: string;
  captured_at: string | null;
  sample_location?: string;
  sample_time_note?: string;
  status: string;
  level_m: number;
  threshold_m: number;
  threshold_state: string;
  elapsed_s: number;
  method: string;
  scale_fit_error_m: number;
  image_size: [number, number];
  reason: string;
  unit_note: string;
  note: string;
}

const chainItems = [
  { label: 'GB28181 / WVP 视频网关', value: '未接入', color: 'error' },
  { label: '实时视频流', value: '未接入', color: 'error' },
  { label: '连续帧水尺确认', value: '未实现', color: 'warning' },
  { label: '现场真值与标定', value: '未提供', color: 'warning' },
  { label: '观测时间 / 摄像机编号', value: '样例无此元数据', color: 'default' },
];

export function VideoGaugePage() {
  const sample = useQuery({
    queryKey: ['video-gauge-sample'],
    queryFn: () => api<GaugeSample>('/video-gauge/sample.json'),
  });
  const data = sample.data;

  return (
    <div className="page-wrap">
      <PageHeader
        title="视频水尺（离线样例）"
        description="仓库内样图的单帧识别结果，用于说明接入后的页面形态"
        extra={<Tag color="orange">离线样例</Tag>}
      />
      <Alert
        type="warning"
        showIcon
        message="离线样例，非实时，不是 GB28181 直播"
        description="本页只展示仓库内水尺样图和一次单帧识别结果。平台没有接入实时视频流，本页读数不代表现场当前水位，也不能用于预警、调度或验收。"
      />

      {sample.isError && <Alert className="section-row" type="error" showIcon message="样例数据加载失败" description={sample.error instanceof Error ? sample.error.message : '请检查静态资源是否随离线包交付'} />}

      <Row gutter={[16, 16]} className="section-row">
        <Col xs={24} lg={12}>
          <Card title="样例原图">
            <Image src="/video-gauge/camera-original.jpg" alt="水尺离线样例原图" style={{ width: '100%', borderRadius: 8 }} />
            <Typography.Paragraph type="secondary" className="boundary-note">来源：仓库 <Typography.Text code>gauge/摄像头图1.jpg</Typography.Text>。样例水印显示曹家河水位站与 2021-05-07，<strong>与当前选择的水库无关</strong>；不是平台摄像头实时抓拍。</Typography.Paragraph>
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card title="算法标注图">
            <Image src="/video-gauge/camera-annotated.jpg" alt="水尺离线样例识别标注图" style={{ width: '100%', borderRadius: 8 }} />
            <Typography.Paragraph type="secondary" className="boundary-note">标注了刻度锚点与候选水线；标注结果来自 gauge Demo，不是现场复核结论。</Typography.Paragraph>
          </Card>
        </Col>
      </Row>

      <Row gutter={[16, 16]} className="section-row">
        <Col xs={24} lg={14}>
          <Card title="单帧识别结果" loading={sample.isLoading}>
            {data ? (
              <>
                <Row gutter={[16, 16]} align="middle">
                  <Col xs={12} sm={8}><Statistic title="候选尺面读数" value={data.level_m} precision={2} suffix="m" /></Col>
                  <Col xs={12} sm={8}><Statistic title="演示阈值" value={data.threshold_m} precision={2} suffix="m" /></Col>
                  <Col xs={12} sm={8}><Statistic title="识别耗时" value={data.elapsed_s} precision={2} suffix="s" /></Col>
                </Row>
                <Space wrap className="section-row">
                  <Tag color={data.status === 'estimated' ? 'processing' : 'default'}>{data.status === 'estimated' ? '单帧估算（estimated）' : data.status}</Tag>
                  <Tag color={data.threshold_state === 'exceeded' ? 'error' : 'default'}>{data.threshold_state === 'exceeded' ? '超过演示阈值' : '未超演示阈值'}</Tag>
                  <Tag>刻度拟合误差 {data.scale_fit_error_m} m</Tag>
                  <Tag>图像 {data.image_size[0]}×{data.image_size[1]}</Tag>
                </Space>
                <Descriptions column={1} size="small" bordered className="section-row">
                  <Descriptions.Item label="识别方法">{data.method}</Descriptions.Item>
                  <Descriptions.Item label="结果说明">{data.reason}</Descriptions.Item>
                  <Descriptions.Item label="单位说明">{data.unit_note}</Descriptions.Item>
                  <Descriptions.Item label="样例地点">{data.sample_location || '样例水印地点未登记'}</Descriptions.Item>
                  <Descriptions.Item label="观测时间">{data.captured_at || data.sample_time_note || '样例无拍摄时间元数据'}</Descriptions.Item>
                </Descriptions>
                <Alert className="section-row" type="info" showIcon message="这是算法候选值，不是水位真值" description="样图没有现场真值；读数随水线候选、脏污、阴影和透视变化，未做连续帧确认，不能据此承诺厘米级精度。" />
              </>
            ) : !sample.isError && <Typography.Text type="secondary">正在读取样例结果…</Typography.Text>}
          </Card>
        </Col>
        <Col xs={24} lg={10}>
          <Card title="真实链路接入状态">
            <Descriptions column={1} size="small" bordered>
              {chainItems.map((item) => (
                <Descriptions.Item key={item.label} label={item.label}><Tag color={item.color}>{item.value}</Tag></Descriptions.Item>
              ))}
            </Descriptions>
            <Typography.Paragraph type="secondary" className="boundary-note">
              接入 GB28181/WVP 后，页面应显示真实摄像机编号、观测时间、视频来源和连续帧确认结果；在完成现场标定和真值比对前，不展示“准确率”或“实时水位”。
            </Typography.Paragraph>
            <Typography.Paragraph type="secondary">
              本机算法 Demo 仍需单独启动：<Typography.Text code>make gauge</Typography.Text>（默认 8765）。平台不会自动拉起该服务，也不把它当作实时视频。
            </Typography.Paragraph>
          </Card>
        </Col>
      </Row>

      <Card title="样例边界" className="section-row">
        <Typography.Paragraph>{data?.note || '仓库内离线样图与单帧识别结果，不是实时视频，不代表现场当前水位。'}</Typography.Paragraph>
        <Typography.Paragraph type="secondary">样例图片与 JSON 随平台离线包交付；不请求外部 AI、视频平台或地图服务。真实视频链路未接入时，不伪造视频画面、观测时间或连续读数。</Typography.Paragraph>
      </Card>
    </div>
  );
}
