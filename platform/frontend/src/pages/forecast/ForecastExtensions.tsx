import { ModulePlaceholder } from '../../components/ModulePlaceholder';

export function RainCapacityPage() {
  return (
    <ModulePlaceholder
      spec={{
        title: '纳雨能力',
        summary: '按汛限水位与库容曲线计算还能承接多少面雨量；曲线和面雨量预报未接入时不计算数值。',
        status: '未接入',
        items: [
          { name: '水位—面积—库容曲线', source: '库容曲线', status: '未录入' },
          { name: '当前蓄水量', source: '库容曲线 + 实时水位', status: '未录入' },
          { name: '流域面雨量预报', source: '气象部门接口', status: '未接入' },
          { name: '纳雨能力计算', source: '预报模型', status: '待建设' },
        ],
        related: [{ label: '库容曲线', path: '/capacity' }, { label: '水情预报', path: '/forecast' }],
      }}
    />
  );
}

export function ForecastWatchPage() {
  return (
    <ModulePlaceholder
      spec={{
        title: '监测预报预警',
        summary: '把实时监测、预报结果和预警叫应串成一条线；当前只有实时预警和预报，未做联合研判。',
        status: '未配置',
        items: [
          { name: '实时监测越限', source: '预警', status: '未接入' },
          { name: '预报结果越限', source: '水情预报', status: '未接入' },
          { name: '联合研判与叫应', source: '预警规则 / 通知渠道', status: '未配置' },
        ],
        related: [{ label: '预警', path: '/alarms' }, { label: '水情预报', path: '/forecast' }],
      }}
    />
  );
}

export function InversionPage() {
  return (
    <ModulePlaceholder
      spec={{
        title: '正反演分析',
        summary: '由水位反推入库流量、由放水过程正演出库与水位；当前没有可用率定参数。',
        status: '未接入',
        items: [
          { name: '水位—库容曲线', source: '库容曲线', status: '未录入' },
          { name: '入库流量反演', source: '水量平衡 + 库容曲线', status: '待建设' },
          { name: '出库流量正演', source: '泄流曲线 + 闸门开度', status: '未配置' },
        ],
        related: [{ label: '库容曲线', path: '/capacity' }, { label: '工情监测', path: '/monitoring/gate' }],
      }}
    />
  );
}

export function DamBreakPage() {
  return (
    <ModulePlaceholder
      spec={{
        title: '溃坝影响分析',
        summary: '溃坝洪水演进与下游影响范围；需要溃坝模型和下游影响区数据，当前未接入。',
        status: '未接入',
        items: [
          { name: '溃坝洪水演进模型', source: '专业模型', status: '未接入' },
          { name: '下游影响区（村庄、道路、人口）', source: '一张图 / 外部数据', status: '未录入' },
          { name: '溃坝影响范围与到达时间', source: '模型计算', status: '待建设' },
        ],
        related: [{ label: '一张图', path: '/gis' }, { label: '水情预报', path: '/forecast' }],
      }}
    />
  );
}
