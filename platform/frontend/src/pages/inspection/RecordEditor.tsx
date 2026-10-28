import { CloudUploadOutlined, EnvironmentOutlined, QrcodeOutlined } from '@ant-design/icons';
import { Alert, Button, Checkbox, Descriptions, Form, Image, Input, Modal, Radio, Select, Space, Tag, Typography, Upload } from 'antd';
import { useEffect, useRef, useState } from 'react';
import type { InspectionPoint } from '../../types/api';
import { enumLabel, formatBusinessTime } from '../../utils/display';
import { getCurrentLocation, readFileAsDataUrl, uuid } from './offline';
import type { GeoPoint } from './offline';

export interface RecordDraft {
  task_id: number;
  client_uuid: string;
  point_id?: number;
  status?: 'normal' | 'abnormal';
  note?: string;
  create_hazard?: boolean;
  photo_data?: string;
  photo_name?: string;
  location?: GeoPoint | null;
  savedAt?: string;
  step?: number;
}

export interface RecordEditorHandle {
  selectPoint: (pointId: number) => void;
  retain: () => boolean;
}

interface Props {
  taskId: number;
  points: InspectionPoint[];
  initial: RecordDraft | null;
  initialPointId?: number;
  controller: React.MutableRefObject<RecordEditorHandle | null>;
  persist: (draft: RecordDraft) => boolean;
  onSubmit: (draft: RecordDraft) => Promise<boolean>;
  onClose: () => void;
  onScan: () => void;
  signal: AbortSignal;
}

export function RecordEditor({ taskId, points, initial, initialPointId, controller, persist, onSubmit, onClose, onScan, signal }: Props) {
  const [form] = Form.useForm<RecordDraft>();
  const [draft, setDraft] = useState<RecordDraft>(() => initial ?? { task_id: taskId, client_uuid: uuid(), point_id: initialPointId });
  const draftRef = useRef(draft);
  const [step, setStep] = useState(() => Math.min(2, Math.max(0, initial?.step || 0)));
  const [storageError, setStorageError] = useState('');
  const [photoError, setPhotoError] = useState('');
  const [locationError, setLocationError] = useState('');
  const [busy, setBusy] = useState(false);
  const [locating, setLocating] = useState(false);
  const [readingPhoto, setReadingPhoto] = useState(false);
  const lock = useRef(false);
  const photoVersion = useRef(0);
  const point = points.find((item) => item.id === draft.point_id);

  function save(next: RecordDraft) {
    const updated = { ...next, savedAt: new Date().toISOString() };
    draftRef.current = updated;
    setDraft(updated);
    const saved = persist(updated);
    setStorageError(saved ? '' : '本地写入失败，草稿尚未保存。请保留本页，导出或释放存储空间后重试。');
    return saved;
  }

  function patch(values: Partial<RecordDraft>) {
    return save({ ...draftRef.current, ...values });
  }

  // 扫码只改点位；在切任务之前由工作台调用 retain，写入失败时阻止离开。
  // effect 重放时也重新注册句柄，避免 StrictMode 清理后扫码失去当前表单。
  useEffect(() => {
    controller.current = {
      selectPoint(pointId) {
        form.setFieldValue('point_id', pointId);
        patch({ point_id: pointId });
      },
      retain: () => !readingPhoto && !lock.current && save(draftRef.current),
    };
    return () => { controller.current = null; };
  });
  useEffect(() => () => { photoVersion.current += 1; }, []);

  useEffect(() => {
    // 首次打开尝试一次；浏览器权限失败仍可继续，摘要始终显示实际结果。
    if (initial?.location || signal.aborted) return;
    let active = true;
    setLocating(true);
    void getCurrentLocation().then((location) => {
      if (!active || signal.aborted) return;
      const next = { ...draftRef.current, location, savedAt: new Date().toISOString() };
      draftRef.current = next;
      setDraft(next);
      if (!persist(next)) setStorageError('定位后的草稿本地写入失败，请保留本页并重试保存。');
      setLocating(false);
      if (!location) setLocationError('未取得定位，可继续填报；记录将不含坐标。');
    });
    return () => { active = false; };
  // 编辑器按任务/草稿 keyed，仅首次打开申请定位。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signal]);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (readingPhoto || storageError || lock.current) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [readingPhoto, storageError]);

  function close() {
    if (lock.current || readingPhoto) return;
    if (save(draftRef.current)) onClose();
  }

  async function locate() {
    setLocating(true);
    setLocationError('');
    const location = await getCurrentLocation();
    if (signal.aborted) return;
    patch({ location });
    setLocating(false);
    if (!location) setLocationError('未取得定位，可继续填报；记录将明确不含坐标。');
  }

  async function next() {
    try {
      await form.validateFields(step === 0 ? ['point_id'] : ['status', 'note']);
      const nextStep = Math.min(2, step + 1);
      patch({ step: nextStep });
      setStep(nextStep);
    } catch { /* 表单展示校验错误 */ }
  }

  async function submit() {
    if (lock.current || readingPhoto || signal.aborted) return;
    lock.current = true;
    setBusy(true);
    try {
      await form.validateFields();
      if (!save(draftRef.current)) return;
      await onSubmit({ ...draftRef.current, note: draftRef.current.note?.trim() });
    } catch (error) {
      if (!signal.aborted && error instanceof Error) setStorageError(error.message);
    } finally {
      lock.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <Modal title={`填报 · 任务 #${taskId}`} open onCancel={close} maskClosable={false} keyboard={!busy && !readingPhoto}
      className="inspection-record-modal" width={640}
      footer={<div className="inspection-editor-footer">
        <Button disabled={busy || readingPhoto} onClick={close}>保留草稿并关闭</Button>
        <Space>
          {step > 0 && <Button disabled={busy} onClick={() => { patch({ step: step - 1 }); setStep((value) => value - 1); }}>上一步</Button>}
          {step < 2 ? <Button type="primary" onClick={() => void next()}>下一步</Button>
            : <Button type="primary" loading={busy} disabled={readingPhoto || Boolean(photoError)} onClick={() => void submit()}>保存记录</Button>}
        </Space>
      </div>}>
      <div className="inspection-steps" aria-label="填报步骤">
        {['点位与定位', '结果与说明', '照片与确认'].map((label, index) => <span key={label} aria-current={step === index ? 'step' : undefined} className={step === index ? 'is-current' : ''}>{index + 1}. {label}</span>)}
      </div>
      {storageError ? <Alert type="error" showIcon message={storageError} action={<Button size="small" onClick={() => save(draftRef.current)}>重试保存</Button>} />
        : draft.savedAt && <Typography.Paragraph type="secondary">本机草稿已保存 · {formatBusinessTime(draft.savedAt)}；关闭或切换任务后可恢复。</Typography.Paragraph>}
      <Form form={form} layout="vertical" initialValues={draft} disabled={busy}
        onValuesChange={(changed: Partial<RecordDraft>, values: RecordDraft) => {
          if (changed.status) {
            values.create_hazard = changed.status === 'abnormal';
            form.setFieldValue('create_hazard', values.create_hazard);
          }
          patch(values);
        }}>
        <div hidden={step !== 0}>
          <Form.Item name="point_id" label="巡查点" rules={[{ required: true, message: '请选择巡查点' }]}>
            <Select showSearch optionFilterProp="label" options={points.map((item) => ({ value: item.id, label: `${item.code} · ${item.name}` }))} />
          </Form.Item>
          {point && <div className="inspection-config">
            <Typography.Text>分类：{point.category ? enumLabel(point.category) : '未配置'}</Typography.Text>
            <div>关注项：{point.hazard_types?.length ? point.hazard_types.map((value) => <Tag key={value}>{enumLabel(value)}</Tag>) : '未配置'}</div>
          </div>}
          <Space wrap className="section-row">
            <Button icon={<QrcodeOutlined />} onClick={onScan}>扫码更新点位</Button>
            <Button icon={<EnvironmentOutlined />} loading={locating} onClick={() => void locate()}>获取定位</Button>
          </Space>
          <Typography.Paragraph type="secondary">{draft.location ? `${draft.location.lon.toFixed(6)}, ${draft.location.lat.toFixed(6)}${draft.location.accuracy ? ` · 精度约 ${Math.round(draft.location.accuracy)} 米` : ''}` : '暂无定位，可主动获取；当前定位状态将在提交摘要中明确展示。'}</Typography.Paragraph>
          {locationError && <Alert type="warning" showIcon message={locationError} />}
        </div>
        <div hidden={step !== 1}>
          <Form.Item name="status" label="巡检结果" rules={[{ required: true, message: '请主动选择正常或异常' }]}>
            <Radio.Group optionType="button" buttonStyle="solid" options={[{ value: 'normal', label: '正常' }, { value: 'abnormal', label: '异常' }]} />
          </Form.Item>
          <Form.Item name="note" label={draft.status === 'abnormal' ? '异常说明（必填）' : '现场说明（选填）'} dependencies={['status']}
            rules={[{ validator: (_, value: string | undefined) => draftRef.current.status === 'abnormal' && !value?.trim() ? Promise.reject(new Error('异常必须填写真实现场说明，不能只有空格')) : Promise.resolve() }]}>
            <Input.TextArea rows={4} placeholder="现场发现、影响范围及已采取的措施" />
          </Form.Item>
          <Form.Item name="create_hazard" valuePropName="checked"><Checkbox disabled={draft.status !== 'abnormal'}>同时登记隐患</Checkbox></Form.Item>
        </div>
        <div hidden={step !== 2}>
          <Descriptions size="small" column={1} title="提交前确认">
            <Descriptions.Item label="任务 / 点位">#{taskId} / {point?.name || '未选择'}</Descriptions.Item>
            <Descriptions.Item label="结果">{draft.status === 'abnormal' ? '异常' : draft.status === 'normal' ? '正常' : '未选择'}</Descriptions.Item>
            <Descriptions.Item label="说明">{draft.note?.trim() || '未填写'}</Descriptions.Item>
            <Descriptions.Item label="照片">{draft.photo_data ? '有照片，随记录保留在本机队列' : '无照片'}</Descriptions.Item>
            <Descriptions.Item label="定位">{draft.location ? `有定位 ${draft.location.lon.toFixed(6)}, ${draft.location.lat.toFixed(6)}` : '无定位'}</Descriptions.Item>
            <Descriptions.Item label="隐患登记">{draft.status === 'abnormal' && draft.create_hazard ? '是' : '否'}</Descriptions.Item>
          </Descriptions>
          <Form.Item label="现场照片（选填）">
            <Upload accept="image/*" capture="environment" showUploadList={false} disabled={busy || readingPhoto}
              beforeUpload={(file) => {
                const version = ++photoVersion.current;
                setReadingPhoto(true);
                setPhotoError('');
                void readFileAsDataUrl(file).then((data) => {
                  if (!signal.aborted && photoVersion.current === version) patch({ photo_data: data, photo_name: file.name });
                }).catch(() => {
                  if (!signal.aborted && photoVersion.current === version) setPhotoError('照片读取失败，原有照片已保留；请重新选择该照片后提交。');
                }).finally(() => { if (!signal.aborted && photoVersion.current === version) setReadingPhoto(false); });
                return false;
              }}><Button icon={<CloudUploadOutlined />} loading={readingPhoto}>拍照或选择照片</Button></Upload>
            {draft.photo_data && <div className="inspection-photo-preview"><Image src={draft.photo_data} width={120} alt="已保存到草稿的巡检照片" /><Typography.Text>{draft.photo_name || '草稿照片'}</Typography.Text><Button type="link" danger disabled={busy || readingPhoto} onClick={() => { photoVersion.current += 1; patch({ photo_data: undefined, photo_name: undefined }); setPhotoError(''); }}>移除照片</Button></div>}
            {photoError && <Alert type="error" message={photoError} />}
          </Form.Item>
          <Alert type="info" showIcon message="先持久保存至本机队列，再尝试提交；待同步不计入已完成进度。失败记录与照片均保留，可逐条重试。" />
        </div>
      </Form>
    </Modal>
  );
}
