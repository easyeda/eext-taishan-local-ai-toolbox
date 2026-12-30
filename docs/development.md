# 开发说明

[项目首页](../README.md) · [使用指南](usage.md) · [嘉立创 EDA 扩展 API](https://prodocs.lceda.cn/cn/api/guide/)

## 代码布局

| 路径 | 用途 |
| --- | --- |
| `extension.json`、`src/index.ts` | 扩展标识、正式版本和首页、原理图、PCB 菜单。三个入口共用 `openConsole` |
| `iframe/src/core/` | 控制台、SSH 与 WebSocket 连接、设备状态、模型管理和 API 设置 |
| `iframe/src/ai/` | 模型依赖、推理、问答、PDF 阅读与翻译 |
| `iframe/src/device/`、`library/`、`enclosure/`、`silkscreen/` | 器件、建库、外壳与丝印面板，公共样式放在 `shared/` |
| `bridge/` | Windows SSH 助手、板端 WebSocket 服务、模型执行器、OpenAI 兼容接口与模型清单 |
| `tools/` | 面板集成、连接端构建、扩展校验、源码导出和 Windows 发行包 |
| `build/*.ts`、`config/*.ts`、`.sdk-manifest.json` | 官方 SDK 构建框架和版本校验记录 |

请直接修改源码。构建时会重新生成 `iframe/index.html`、`iframe/modules/` 和 `dist/`。清理构建产物时保留 `build/*.ts` 和 `build/dist/.gitignore`。

## 构建流程

完整构建环境为 Windows x64、Git、Node.js 24、npm 11 和 Python 3.11 x64。在项目根目录用 PowerShell 运行以下命令。

```powershell
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
npm ci
npm run build
```

脚本优先使用环境变量 `PYTHON` 指定的解释器，其次使用项目内的 `.venv`。首次构建需联网下载上游代码、依赖与 CAD 资源。

1. `npm run panels` 根据 `tools/upstreams.json` 获取六个固定版本的面板，在 `.research/` 缓存源码与依赖。面板使用 `tools/panel-build/` 下的独立依赖锁。
2. `tools/integrate.mjs` 应用顶层丝印补丁并收集面板、资源和许可。接着 `tools/assemble.py` 构建两个连接端并组装控制台。
3. `npm run compile` 自动执行前两步并编译 SDK 入口。`npm run build` 还会打包扩展，校验菜单、资源和连接端，导出独立源码 ZIP。产物位于 `build/dist/`。

更换上游版本前，先备份对应缓存目录中的本地改动，再更新固定提交和适配补丁。普通构建只读取 `bridge/catalog.json`，无需下载模型。

## 调试与发布

| 命令 | 用途 |
| --- | --- |
| `npm run lint` | 检查 SDK 入口、脚本启动器和打包校验脚本，运行 TypeScript 类型检查 |
| `npm run debug` | 启动 SDK 本地联调服务，使用 TCP 59394。仅在可信网络下使用，更改面板后需重启 |
| `npm run build:dev` | 在 `build/dist/` 生成临时版本，与正式版共用扩展 UUID。发布前重新执行正式构建 |
| `npm run build:exe` | 使用 PyInstaller 单独构建 Windows x64 SSH 助手 `TaiShanBridge.exe` |
| `npm run build:deb` | 单独构建 ARM64 板端安装包 `tsp-eda_<版本>_arm64.deb` |
| `npm run release` | 执行完整构建，在 `release/<版本>/` 生成扩展、两个连接端和 `TaiShanAI-Windows.zip` |

两个连接端内置于扩展，打包时会与独立产物逐字节核对。更新版本时请同步 `extension.json`、`package.json`、根依赖锁和 `CHANGELOG.md`，保留原 UUID。发行命令仅生成本地文件。
