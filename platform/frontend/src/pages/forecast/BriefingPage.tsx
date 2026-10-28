import { DownloadOutlined, FileWordOutlined, PrinterOutlined, ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Segmented, Space, Spin, Typography } from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { apiText, download } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useSite } from '../../sites/SiteProvider';

const RANGES = [{ value: 24, label: '24 小时预见期' }, { value: 48, label: '48 小时预见期' }];

export function BriefingPage() {
  const { siteId } = useSite();
  const [hours, setHours] = useState(24);
  const qc = useQueryClient();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const html = useQuery({
    queryKey: ['briefing', siteId, hours],
    enabled: Boolean(siteId),
    queryFn: () => apiText(`/api/reports/briefing.html?site_id=${siteId}&hours=${hours}`),
    staleTime: 60_000,
  });

  return (
    <div className="page-wrap">
      <PageHeader
        title="值班一页纸"
        description="一页纸值班材料：水情、雨情、预报、值班叫应、调度指令、应急响应与预警；可打印或归档"
        extra={
          <Space wrap>
            <Segmented value={hours} onChange={(value) => setHours(Number(value))} options={RANGES} />
            <Button icon={<ReloadOutlined />} onClick={() => void qc.invalidateQueries({ queryKey: ['briefing', siteId, hours] })}>刷新</Button>
            <Button icon={<PrinterOutlined />} disabled={!html.data} onClick={() => frameRef.current?.contentWindow?.print()}>打印 / 另存 PDF</Button>
            <Button icon={<DownloadOutlined />} disabled={!siteId} onClick={() => void download(`/api/reports/briefing.html?site_id=${siteId}&hours=${hours}`, `值班一页纸_${hours}h.html`)}>下载 HTML</Button>
            <Button icon={<FileWordOutlined />} disabled={!siteId} onClick={() => void download(`/api/reports/briefing.docx?site_id=${siteId}&hours=${hours}`, `值班一页纸_${hours}h.docx`)}>下载 Word</Button>
          </Space>
        }
      />
      <Alert
        className="section-row"
        type="warning"
        showIcon
        message="非专业洪水预报，不得作为调度依据"
        description="简报中的预报结论由简化水量平衡模型计算；对外发布须按《水文条例》由防汛抗旱指挥机构、水行政主管部门或水文机构统一发布。"
      />
      {html.isError ? (
        <Alert type="error" showIcon message="值班一页纸生成失败" description={html.error instanceof Error ? html.error.message : '请稍后重试。'} />
      ) : html.isLoading ? (
        <Spin tip="正在生成值班一页纸…" />
      ) : (
        <div className="section-row" style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: 8, padding: 8 }}>
          <iframe
            ref={frameRef}
            title="值班一页纸"
            srcDoc={html.data}
            style={{ width: '100%', height: 'calc(100vh - 300px)', minHeight: 720, border: 'none' }}
          />
        </div>
      )}
      <Typography.Paragraph type="secondary" className="boundary-note">
        打印时请在浏览器打印设置中关闭“页眉和页脚”，纸张选择 A4；下载的 HTML 可直接归档或在浏览器中打开打印。
      </Typography.Paragraph>
    </div>
  );
}
