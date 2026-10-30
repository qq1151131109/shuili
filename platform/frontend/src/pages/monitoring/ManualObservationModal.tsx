import React from 'react';
import { Alert, Button, DatePicker, Form, Input, InputNumber, Modal, Select, Space, Table, Tag, Typography, message } from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { api } from '../../api/client';
import type { Station } from '../../types/api';
import { formatBusinessTime } from '../../utils/display';

type MetricOption = { metric: string; label: string; unit: string };

type ManualObservation = {
  id: number;
  station_id: number;
  station_name: string;
  metric: string;
  metric_label: string;
  unit: string;
  ts: string;
  value: number;
  observer: string;
  weather: string;
  note: string;
};

type FormValues = {
  station_id: number;
  metric: string;
  value: number;
  ts: dayjs.Dayjs;
  weather?: string;
  note?: string;
};

/**
 * 人工观测录入。
 *
 * 用于设备覆盖不到的观测项（浸润线、渗流量、表面变形、人工水尺读数等）：
 * 数据进监测主链参与过程线与预警，但计入「人工观测」来源，
 * 不计入设备到报率，也不会把离线测站标成在线。
 */
export function ManualObservationModal({
  open,
  siteId,
  stations,
  defaultStationId,
  onClose,
}: {
  open: boolean;
  siteId: number | null;
  stations: Station[];
  defaultStationId?: number;
  onClose: () => void;
}) {
  const [form] = Form.useForm<FormValues>();
  const [submitting, setSubmitting] = React.useState(false);
  const queryClient = useQueryClient();
  const selectedMetric = Form.useWatch('metric', form);

  const options = useQuery({
    queryKey: ['manual-observation-options'],
    enabled: open,
    queryFn: ({ signal }) => api<{ metrics: MetricOption[]; note: string }>('/api/manual-observations/options', { signal }),
  });
  const recent = useQuery({
    queryKey: ['manual-observations', siteId],
    enabled: open && Boolean(siteId),
    queryFn: ({ signal }) => api<ManualObservation[]>(`/api/manual-observations?site_id=${siteId}&limit=8`, { signal }),
  });

  const initializedRef = React.useRef(false);
  React.useEffect(() => {
    // 只在弹窗「关闭→打开」的跳变时初始化一次：父页 60 秒轮询与窗口聚焦都会重渲染并更换
    // stations 引用，若每次重跑会清空正在填写的观测时间、天气与说明。
    if (!open) {
      initializedRef.current = false;
      return;
    }
    if (initializedRef.current) return;
    initializedRef.current = true;
    const station = stations.find((item) => item.id === defaultStationId) || stations[0];
    form.setFieldsValue({
      station_id: station?.id,
      ts: dayjs(),
      weather: '',
      note: '',
    });
  }, [open, defaultStationId, stations, form]);

  // 指标选项异步到位后，若用户尚未选择，补默认指标（优先测站绑定指标）
  React.useEffect(() => {
    if (!open || !options.data?.metrics.length) return;
    if (form.getFieldValue('metric')) return;
    const station = stations.find((item) => item.id === defaultStationId) || stations[0];
    const preferred = station?.metric && options.data.metrics.some((item) => item.metric === station.metric)
      ? station.metric
      : options.data.metrics[0].metric;
    form.setFieldsValue({ metric: preferred });
  }, [open, defaultStationId, stations, form, options.data]);

  async function submit() {
    if (!siteId) return;
    let values: FormValues;
    try {
      values = await form.validateFields();
    } catch {
      return; // 校验失败由表单红字提示即可，不产生未处理的 Promise 拒绝
    }
    setSubmitting(true);
    try {
      const result = await api<ManualObservation & { alarms?: { id: number; level: number; message: string }[] }>('/api/manual-observations', {
        method: 'POST',
        body: JSON.stringify({
          site_id: siteId,
          station_id: values.station_id,
          metric: values.metric,
          value: values.value,
          ts: values.ts.toISOString(),
          weather: values.weather || '',
          note: values.note || '',
        }),
      });
      message.success(`已录入 ${result.station_name} ${result.metric_label} ${result.value} ${result.unit}`);
      if (result.alarms?.length) {
        message.warning(`该观测触发 ${result.alarms.length} 条预警：${result.alarms.map((item) => item.message).join('；')}`);
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['series', siteId] }),
        queryClient.invalidateQueries({ queryKey: ['manual-observations', siteId] }),
        queryClient.invalidateQueries({ queryKey: ['monitoring-quality', siteId] }),
        queryClient.invalidateQueries({ queryKey: ['monitoring-quality-scan', siteId] }),
        queryClient.invalidateQueries({ queryKey: ['monitoring-completeness', siteId] }),
      ]);
      form.setFieldsValue({ value: undefined as unknown as number, ts: dayjs(), note: '' });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '录入失败');
    } finally {
      setSubmitting(false);
    }
  }

  const metricOptions = options.data?.metrics || [];
  const unit = metricOptions.find((item) => item.metric === selectedMetric)?.unit;

  return (
    <Modal
      open={open}
      title="人工观测录入"
      onCancel={onClose}
      width={720}
      footer={
        <Space>
          <Button onClick={onClose}>关闭</Button>
          <Button type="primary" loading={submitting} onClick={() => void submit()}>
            提交观测
          </Button>
        </Space>
      }
    >
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 12 }}
        message="人工观测进监测主链，但不计入设备到报率"
        description="数据会参与过程线与预警判断，来源标记为「人工观测」，不会把离线测站标成在线。闸门开度、荷重、电池电压等设备状态量不允许人工录入。"
      />
      <Form form={form} layout="vertical" requiredMark={false}>
        <Space size={12} wrap style={{ width: '100%' }}>
          <Form.Item name="station_id" label="测站" rules={[{ required: true, message: '请选择测站' }]} style={{ minWidth: 220 }}>
            <Select
              showSearch
              optionFilterProp="label"
              options={stations.map((item) => ({ value: item.id, label: item.name }))}
              placeholder="选择测站"
            />
          </Form.Item>
          <Form.Item name="metric" label="指标" rules={[{ required: true, message: '请选择指标' }]} style={{ minWidth: 180 }}>
            <Select
              options={metricOptions.map((item) => ({ value: item.metric, label: `${item.label}（${item.unit}）` }))}
              placeholder="选择指标"
              loading={options.isLoading}
            />
          </Form.Item>
          <Form.Item
            name="value"
            label={unit ? `观测值（${unit}）` : '观测值'}
            rules={[{ required: true, message: '请填写观测值' }]}
            style={{ minWidth: 160 }}
          >
            <InputNumber style={{ width: '100%' }} step={0.01} placeholder="实测值" />
          </Form.Item>
          <Form.Item name="ts" label="观测时间" rules={[{ required: true, message: '请选择观测时间' }]} style={{ minWidth: 200 }}>
            <DatePicker showTime style={{ width: '100%' }} disabledDate={(date) => date.isAfter(dayjs(), 'day')} />
          </Form.Item>
        </Space>
        <Form.Item name="weather" label="天气 / 工况" style={{ marginBottom: 8 }}>
          <Input placeholder="如：晴、雨后、高水位，可留空" maxLength={64} />
        </Form.Item>
        <Form.Item name="note" label="观测说明" style={{ marginBottom: 8 }}>
          <Input.TextArea rows={2} maxLength={500} showCount placeholder="观测部位、方法、异常情况等（考核与督查时会看这条说明）" />
        </Form.Item>
      </Form>

      <Typography.Text type="secondary">最近人工观测</Typography.Text>
      <Table<ManualObservation>
        style={{ marginTop: 8 }}
        size="small"
        rowKey="id"
        loading={recent.isLoading}
        dataSource={recent.data || []}
        pagination={false}
        locale={{ emptyText: '本库还没有人工观测记录' }}
        columns={[
          { title: '时间', dataIndex: 'ts', width: 150, render: (value: string) => formatBusinessTime(value) },
          { title: '测站', dataIndex: 'station_name' },
          {
            title: '观测',
            dataIndex: 'value',
            width: 160,
            render: (value: number, row) => <Space size={4}>{`${row.metric_label} ${value} ${row.unit}`}<Tag>人工</Tag></Space>,
          },
          { title: '记录人', dataIndex: 'observer', width: 100 },
          { title: '说明', dataIndex: 'note', ellipsis: true },
        ]}
      />
    </Modal>
  );
}
