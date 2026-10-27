# 项目协作约定

## 平台后台前端

- 新后台使用 React + TypeScript + Vite + Ant Design ProComponents + ECharts + React Leaflet，源码位于 `platform/frontend/`。
- 迁移期构建产物发布到 `platform/app/static/console/`，通过 `/console/` 与旧 `/` 原生 SPA 并行运行。旧入口、巡检离线队列、GIS、三维孪生和 PWA 在全部迁移并验收前不得删除。
- 页面组件按 `layouts/`、`pages/`、`components/`、`api/`、`auth/`、`sites/`、`types/` 和 `theme/` 分层；业务页面不得直接拼接全局 HTML 或复用旧 SPA 的 `innerHTML` 渲染器。
- 所有业务数据必须通过 FastAPI API 获取；不得在 React 页面伪造实时水情、预警或监测数据。未接入、示意、无数据和请求失败必须分别表达。
- 保留现有 JWT Bearer、`ros_upload` HttpOnly 附件 Cookie、水库可见范围、RBAC、Asia/Shanghai 业务时间和 `/api` 错误语义。401 清理 React 会话，站点切换必须清理站点级查询缓存。
- 三维孪生继续使用 scoped token 和 `ros:twin-ready`/`ros:auth` postMessage 协议，不能把完整登录 token 放进 iframe URL 或存入 iframe 存储。
- 巡检照片、扫码、定位、离线队列和 `client_uuid` 幂等必须保留；迁移时兼容 `ros_inspection_queue_v1` 与 `ros_inspection_cache_v1`，不得丢弃未同步记录。
- 预报页面必须明确标注“非专业洪水预报、不得作为调度依据”；省市上报、短信和企微未配置时只能显示未配置/未发送，不能伪造成功。
- 不引入 CDN、远程字体、远程图标或运行时外链；静态资源必须能随离线包交付并符合 CSP。API 和附件使用同源绝对路径。
- Vite 使用 `/console/` base 和 HashRouter，避免当前 FastAPI 静态服务没有 history fallback 的问题。构建必须经过类型检查；浏览器验收需覆盖桌面和 `390×844` 移动视口。

回复保持中文；Docker 使用 Colima，socket 为 `~/.colima/default/docker.sock`。