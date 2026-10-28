import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Input, Modal, Space, Typography } from 'antd';
import { api, ApiError } from '../../api/client';
import { resolveCachedPoint } from './qr';
import type { InspectionPoint } from '../../types/api';

type BarcodeDetectorLike = {
  detect(source: HTMLVideoElement): Promise<Array<{ rawValue: string }>>;
};

type BarcodeDetectorConstructor = new (options: { formats: string[] }) => BarcodeDetectorLike;

interface Props {
  open: boolean;
  siteCode?: string;
  routePoints: InspectionPoint[];
  onClose: () => void;
  onResolved: (point: InspectionPoint) => void;
}

export function QrScannerModal({ open, siteCode, routePoints, onClose, onResolved }: Props) {
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const [hint, setHint] = useState('将巡检点二维码放入画面，或手动输入二维码内容 / 点位编码。');
  const [resolving, setResolving] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const routeIdsRef = useRef(new Set(routePoints.map((point) => point.id)));
  const siteCodeRef = useRef(siteCode);
  const callbacksRef = useRef({ onResolved, onClose });

  useEffect(() => {
    routeIdsRef.current = new Set(routePoints.map((point) => point.id));
  }, [routePoints]);
  useEffect(() => {
    siteCodeRef.current = siteCode;
  }, [siteCode]);
  useEffect(() => {
    callbacksRef.current = { onResolved, onClose };
  }, [onResolved, onClose]);

  const stopCamera = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  const resolve = useCallback(async (raw: string) => {
    const value = raw.trim();
    if (!value) {
      setError('请输入二维码内容或点位编码');
      return;
    }
    setResolving(true);
    setError('');
    try {
      let point: InspectionPoint;
      const cached = resolveCachedPoint(value, routePoints, siteCodeRef.current);
      if (cached) {
        point = cached;
      } else {
        try {
          point = await api<InspectionPoint>(`/api/inspection/points/qr/${encodeURIComponent(value)}`);
        } catch (firstError) {
          const prefix = siteCodeRef.current;
          if (firstError instanceof ApiError && firstError.status === 404 && prefix && !value.startsWith(`${prefix}-`)) {
            point = await api<InspectionPoint>(`/api/inspection/points/qr/${encodeURIComponent(`${prefix}-${value}`)}`);
          } else {
            throw firstError;
          }
        }
      }
      if (!routeIdsRef.current.has(point.id)) throw new Error('该巡检点不在当前任务路线内');
      stopCamera();
      callbacksRef.current.onResolved(point);
      callbacksRef.current.onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '二维码解析失败');
    } finally {
      setResolving(false);
    }
  }, [routePoints, stopCamera]);

  useEffect(() => {
    if (!open) {
      stopCamera();
      return undefined;
    }
    setToken('');
    setError('');
    setHint('正在启动摄像头…');
    let cancelled = false;
    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setHint('当前环境不支持摄像头，请手动输入二维码内容或点位编码。');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
        });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        const Detector = (window as unknown as { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector;
        if (!Detector) {
          setHint('浏览器不支持自动识别，请手动输入二维码内容或点位编码。');
          return;
        }
        const detector = new Detector({ formats: ['qr_code'] });
        setHint('将二维码放入画面，识别后自动定位；也可手动输入。');
        timerRef.current = window.setInterval(async () => {
          const video = videoRef.current;
          if (!video || video.readyState < 2) return;
          try {
            const codes = await detector.detect(video);
            if (codes.length && codes[0].rawValue) {
              stopCamera();
              await resolve(codes[0].rawValue);
            }
          } catch {
            // 单帧识别失败继续下一帧
          }
        }, 650);
      } catch (err) {
        setHint(`摄像头不可用：${err instanceof Error ? err.message : '未知原因'}，可手动输入`);
      }
    };
    void start();
    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [open, resolve, stopCamera]);

  return (
    <Modal
      title="扫码定位巡检点"
      open={open}
      onCancel={() => { stopCamera(); onClose(); }}
      footer={null}
      destroyOnClose
    >
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        <video ref={videoRef} className="qr-video" playsInline muted />
        <Typography.Text type="secondary">{hint}</Typography.Text>
        <Input
          value={token}
          onChange={(event) => setToken(event.target.value)}
          onPressEnter={() => void resolve(token)}
          placeholder="二维码内容或点位编码，例如 P-07"
          aria-label="二维码内容或点位编码"
        />
        {error && <Alert type="error" showIcon message={error} />}
        <Space>
          <Button type="primary" loading={resolving} onClick={() => void resolve(token)}>定位</Button>
          <Button onClick={() => { stopCamera(); onClose(); }}>关闭</Button>
        </Space>
      </Space>
    </Modal>
  );
}
