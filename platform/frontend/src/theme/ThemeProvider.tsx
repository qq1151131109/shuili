import { App, ConfigProvider, theme } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import dayjs from 'dayjs';
import 'dayjs/locale/zh-cn';
import type { ReactNode } from 'react';

dayjs.locale('zh-cn');

export function ThemeProvider({ children }: { children: ReactNode }) {
  return <ConfigProvider
    locale={zhCN}
    // 中文两字按钮不插空格：「关 闭」在密集表格里显松散，统一成「关闭」
    button={{ autoInsertSpace: false }}
    theme={{
      algorithm: theme.defaultAlgorithm,
      token: {
        colorPrimary: '#0f6b87',
        colorInfo: '#0f6b87',
        colorBgLayout: '#eef3f7',
        colorText: '#172b3a',
        colorTextSecondary: '#6d7f8d',
        borderRadius: 10,
        fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif',
      },
      components: {
        Layout: { siderBg: '#102f41', headerBg: '#ffffff', bodyBg: '#eef3f7' },
        Menu: { itemBg: '#102f41', itemColor: '#b9d0dd', itemSelectedBg: '#176f88', itemSelectedColor: '#ffffff', darkItemBg: '#102f41', darkItemColor: '#b9d0dd', darkItemSelectedBg: '#176f88', darkItemSelectedColor: '#ffffff' },
        Card: { borderRadiusLG: 14 },
        Table: { headerBg: '#f5f8fa', headerColor: '#496170' },
      },
    }}
  >
    <App>{children}</App>
  </ConfigProvider>;
}
