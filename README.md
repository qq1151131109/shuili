# 水利 AI 与数字孪生演示

水利方向的开源技术调研、Web 三维演示和 Unreal Engine 视觉验证工程。

> 当前处于原型验证阶段。UE 新场景尚未通过视觉质量与性能验收；监测与推演数据为模拟值，不代表真实测量或经过校准的工程计算。

## 目录

| 路径 | 内容 |
|---|---|
| `demo/` | Three.js + Spark 的独立网页演示，包含本地运行所需的库与示例场景 |
| `reference/README.md` | 开源参考项目清单、来源与许可注意事项；各仓库副本不纳入版本库 |
| `ue-project/ReservoirDemo/` | UE 5.8 C++ 项目描述、配置和相机交互源码 |
| `ue-project/scripts/` | 初始 UE 资产导入与关卡调整脚本 |
| `ue-assets/scripts/` | 旧演示模型生成脚本，作为技术底稿保留 |
| `visual-pilot/` | 独立视觉样片的资产来源清单、生成/导入/验证脚本及验收记录 |
| `docs/` | 实施计划 |

## 运行网页原型

```bash
python3 -m http.server 8795 --bind 127.0.0.1 --directory demo
```

浏览器访问 <http://127.0.0.1:8795/>。详细说明见 [demo/README.md](demo/README.md)。

## UE 与视觉验证

UE 引擎需自行按 Epic 的许可取得，仓库不包含引擎源码或二进制。UE 项目生成的 `Content`、构建缓存及打包程序也不在本次源码快照中；通过资产脚本重建的部分与剩余限制见 [视觉样片设计](visual-pilot/VISUAL-BRIEF.md)、[资产研究](visual-pilot/ASSET-RESEARCH.md)和[执行记录](visual-pilot/PROGRESS.md)。

现有自动化脚本有本机绝对路径 `/home/shenglin/Desktop/wave`，迁移到其他机器时需相应修改；本仓库暂不承诺新机器上一键复现完整 UE 场景。

可重新下载基础 CC0 评估素材：

```bash
python3 visual-pilot/scripts/fetch_evaluation_assets.py
```

来源、许可和逐文件校验信息见 `visual-pilot/manifest.json`。树木、外部模型等额外下载资产不随本次提交上传。

## 版本管理范围

保留源码、项目配置、文档与基础 Web 演示。排除下载工具、UE 引擎、参考仓库副本、大体积原始素材、构建/打包产物、日志及凭证。

项目包含第三方组件和样例资产，它们仍受各自许可约束。参见参考清单和素材来源记录；本仓库未为第三方内容另行授予许可。
