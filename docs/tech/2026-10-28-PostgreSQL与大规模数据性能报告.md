# PostgreSQL 与大规模数据性能报告（2026-10-28）

- **测试目的**：补齐原清单第 22–24 项：PostgreSQL 4 worker × 50 并发接入、1 年 × 100 站报表整编、10 万要素一张图容量。
- **测试性质**：开发机 + Docker PostgreSQL + 合成数据；不是生产容量承诺，也不替代 72h 浸泡、真实 RTU 或现场网络测试。
- **代码版本**：提交 `9f1c4da` 之后的本地改动；测试脚本与原始 JSON 随本报告提交。

---

## 1. 环境

| 项 | 值 |
|---|---|
| 机器 | Apple M4，24 GB 内存 |
| 系统 | macOS 25.1.0（arm64） |
| 数据库 | PostgreSQL 16.13（postgres:16-alpine，Docker/Colima） |
| DB 参数 | `max_connections=100`，`shared_buffers=128MB`（默认） |
| 服务 | uvicorn `--workers 4`，无反向代理、无 TLS |
| 客户端 | 同机 `httpx` 异步，50 并发 |
| 接入密钥 | 独立测试 key，仅测试实例 |
| 数据 | 合成数据；测试实例结束后清理 |

启动方式：

```bash
# 仅启动 PostgreSQL，并临时映射到 55432（override 文件不提交）
docker-compose -p rosperf -f docker-compose.yml -f /tmp/ros-pg-override.yml up -d db
DATABASE_URL=postgresql+psycopg://rosperf:perf-db-password@127.0.0.1:55432/rosperf \
  python -m alembic upgrade head

DATABASE_URL=... SEED_DEMO=0 USE_ALEMBIC=1 ... \
  python -m uvicorn app.main:app --host 127.0.0.1 --port 8798 --workers 4
```

4 个 worker 启动日志已确认 4 次 `Started server process`。

---

## 2. 接入压测：4 worker × 50 并发

### 2.1 100,000 点，批量 500，并发 50

| 指标 | 结果 |
|---|---:|
| 总点数 / 请求数 | 100,000 / 200 |
| 成功 / 重复 / 错误 | 100,000 / 0 / 0 |
| 墙钟时间 | 5.122 s |
| 吞吐 | **19,523.9 点/秒**（39.0 请求/秒） |
| 客户端延迟 p50 / p95 / p99 | 1,166.0 / 1,746.2 / 1,891.2 ms |
| 服务端处理 p50 / p95 / p99 | 1,017.5 / 1,725.2 / 1,820.6 ms |

### 2.2 60 秒持续写入，每轮 5,000 点，批量 500，并发 50

| 指标 | 结果 |
|---|---:|
| 轮次 / 请求数 | 212 / 2,120 |
| 总点数 | 1,060,000 |
| 成功 / 重复 / 错误 | 1,060,000 / 0 / 0 |
| 墙钟时间 | 60.108 s |
| 吞吐 | **17,634.9 点/秒** |
| 客户端延迟 p50 / p95 / p99 | 220.6 / 326.1 / 367.6 ms |
| 服务端处理 p50 / p95 / p99 | 214.4 / 319.7 / 359.5 ms |

原始数据：[100k JSON](evidence/performance/postgres-4x50-100k.json)、[60s JSON](evidence/performance/postgres-4x50-soak60.json)。

**解释**：100k 单轮把 200 个请求同时压入 4 个 worker，p95 接近 1.7 s 是排队时间；60 秒持续段请求分摊更均匀，p95 降到 326 ms。两种口径都无错误、无重复入库。不能把 1.7 万–1.9 万点/秒直接当成生产 SLA，真实设备通常远低于此，且没有叠加报表/GIS/巡检查询。

---

## 3. 1 年 × 100 站数据与报表整编

### 3.1 数据生成

- 100 个年度基准站：40 水位 + 40 雨量 + 20 渗压；
- 每小时 1 点，连续 365 天；
- 每站 8,761 点，共 **876,100 条**；
- 写入 PostgreSQL 耗时 **112.876 s**，约 **7,761.6 行/秒**；
- 每站行数最小值/最大值均为 8,761，和预期一致。

原始数据：[annual-dataset.json](evidence/performance/annual-dataset.json)。

### 3.2 报表整编

对 2025-11 至 2026-10 共 12 个月生成：

- 12 份整编 HTML；
- 12 份整编 DOCX；
- 12 份水位月报 XLSX；
- 12 份雨量月报 XLSX；
- 1 份全年安全监测汇总 XLSX；
- 合计 **49 份、2,832,656 字节（约 2.7 MiB）**，总耗时 **79.778 s**，无 0 字节产物。

最慢的 5 项：

| 产物 | 耗时 | 大小 |
|---|---:|---:|
| safety.xlsx 全年 | 5.697 s | 6,508 B |
| integrity.docx 2026-09 | 4.630 s | 114,816 B |
| integrity.docx 2026-08 | 4.369 s | 115,464 B |
| integrity.docx 2026-10 | 4.144 s | 99,715 B |
| integrity.docx 2025-11 | 3.991 s | 114,288 B |

原始数据：[annual-reports.json](evidence/performance/annual-reports.json)。产物在 `/tmp/ros-annual-reports`，未提交大文件。

**解释**：49 份报表 80 秒左右适合月度批处理，不适合在用户点击时同步生成全部 12 个月；接口应按单月/单报表拆分或异步任务化。安全汇总文件较小是因为年度基准站只有水位/雨量/渗压，没有位移和坝下水位测点；不是报表失败。

### 3.3 数据库规模

- `measurements` 总计 **2,037,284 行**（含 1.16M 压测点、876.1k 年度点、种子数据）；
- 数据库大小 **686 MB**（含删除/重插后的膨胀，未执行 `VACUUM FULL`）；
- 该规模下月度报表仍可在 1–6 秒/份生成。

---

## 4. 10 万要素地图容量

合成 100,000 个点要素，使用与平台相同的 Leaflet + Canvas renderer（`circleMarker`，半径 2），1440×900 Headless Chrome 打开本地页面，不请求在线瓦片。

| 指标 | 结果 |
|---|---:|
| 要素数 / 图层数 | 100,000 / 100,000 |
| GeoJSON 原始大小 | 12,044,199 B（11.49 MiB） |
| gzip 后大小 | 559,528 B（0.53 MiB） |
| JSON 解析 | 59 ms |
| Leaflet 渲染 | 180 ms |
| 解析 + 渲染 | **239 ms** |
| JS Heap | 122,483,983 B（约 116.8 MiB） |

原始数据：[gis-100k.json](evidence/performance/gis-100k.json)。

**边界**：

- 这是 Leaflet 渲染容量测试，**不是当前“一张图”页面的真实数据量**；平台当前没有 10 万要素图层，也没有服务端聚合。
- 只测桌面 1440×900，未测手机/低端 GPU；100k 图层对象带来约 117MB JS 堆，移动端风险明显。
- 没有做空间索引、按视野裁剪、聚合或矢量瓦片；真实部署 10 万要素应优先做服务端简化/聚合，而不是把 11.5MB GeoJSON 全量发给浏览器。
- 结论仅说明“Leaflet Canvas 在当前机器能画 10 万点”，不等于“一张图页面在 10 万要素下可用”。

---

## 5. 复现命令

```bash
cd platform

# PostgreSQL 实例按 §1 启动并迁移后
DATABASE_URL=... python scripts/load_test.py \
  --base-url http://127.0.0.1:8798 --api-key perf-ingest-key \
  --station-code QS-WL-DOWN --metric water_level_down \
  --points 100000 --batch-size 500 --concurrency 50 \
  --json-out ../docs/tech/evidence/performance/postgres-4x50-100k.json

DATABASE_URL=... python scripts/generate_annual_dataset.py \
  --stations 100 --days 365 --interval-minutes 60 \
  --output ../docs/tech/evidence/performance/annual-dataset.json

DATABASE_URL=... python scripts/benchmark_annual_reports.py \
  --site-code QS001 --start-year 2025 --start-month 11 --months 12 \
  --output ../docs/tech/evidence/performance/annual-reports.json

python scripts/benchmark_gis_features.py --features 100000 \
  --output ../docs/tech/evidence/performance/gis-100k.json
```

---

## 6. 结论与未覆盖

**已证明**：

- PostgreSQL 4 worker、50 并发下，100k 点单轮与 60 秒持续写入均 0 错误、0 重复；
- 1 年 × 100 站 876,100 点可写入并完成 49 份月度/年度报表；
- Leaflet Canvas 在当前机器可渲染 10 万点，但内存开销高。

**仍未证明**：

- 72 小时浸泡、真实 RTU/专线/4G/北斗链路；
- 混合负载（压测同时跑报表、GIS、巡检提交、大屏查询）；
- 数据库故障注入、主从切换、磁盘写满；
- 手机/低端设备 10 万要素可用性；
- 真实年度数据的一致性与业务口径（本报告使用合成正弦数据）。

**行动建议**：

1. 报表接口按单月异步生成，避免一次请求生成 12 个月；
2. 10 万要素上线前必须做服务端聚合/矢量瓦片/视野裁剪，并设置移动端要素上限；
3. PostgreSQL 生产参数按并发和内存重新评估，本报告使用默认 `max_connections=100`、`shared_buffers=128MB`；
4. 72h 浸泡与真实 RTU 仍需单独窗口，不能用本报告替代。
