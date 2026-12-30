# 泰山派AI工具箱

借助 立创开发板 的 泰山派3M RK3576、泰山派4M RK3588 的 RKNPU 硬件加速，你可以在嘉立创 EDA 专业版中用 RKLLM模型 识别器件图纸、创建符号与封装。实现完全本地推理的AI支持。

## EasyEDA专项微调模型

经过 EDA 专项训练，**2B 小模型**也能在泰山派上读懂器件图纸、比较 PCB 走线方案。**4B 图像模型**配合构图工具，能把一句中文描述变成适配板框的彩色丝印。

| [🤗 Qwen3.5-2B-EasyEDA](https://huggingface.co/JasonYANG170/Qwen3.5-2B-EasyEDA) | [🤗 FLUX.2-klein-4B-EDA-Silkscreen](https://huggingface.co/JasonYANG170/FLUX.2-klein-4B-EDA-Silkscreen) |
| :--- | :--- |
| 基于 [Qwen3.5-2B](https://huggingface.co/Qwen/Qwen3.5-2B) 进行 LoRA 微调，支持引脚识别、焊盘尺寸提取、机械图读数和 PCB 方案比较。 | 用中文描述生成插画，工具箱按 PCB 板框取景，为顶层器件留白，生成彩色丝印。 |
| ![Qwen 识别引脚、提取焊盘与机械尺寸、比较走线方案](docs/screenshots/qwen-examples.png) | ![翡翠小兽装配示意，两颗螺钉作眼睛，焊点作牙齿](docs/screenshots/flux-jade.png) |
| BF16 评测中，引脚识别准确率从 **12.1% 提升到 87.9%**（33 题），PCB 方案选择准确率从 **33.9% 提升到 67.7%**（2,000 题）。 | 同一块板，两种构图。上图「翡翠小兽」用螺钉作眼睛，下图「星际漫游」让行星光环穿过两排焊盘之间的空隙。 |
| ![四项 EDA 任务微调前后的准确率](docs/screenshots/qwen-accuracy.png) | ![星际漫游裸板预览，行星位于板面右侧](docs/screenshots/flux-orbit.png) |

## 实机演示

以下测试在泰山派4M RK3588 中完成

| ✅ 从数据手册生成原理图符号 | ✅ 从 PDF 标注创建直插封装 |
| :--- | :--- |
| 框选 NE555 引脚图，识别引脚名称与编号（4B 版）。 | 对照 PDF 标注，核对孔径、焊盘直径和脚距。 |
| ![框选 NE555 引脚图，右侧列出 8 个引脚](docs/screenshots/symbol.png) | ![JG0008A 推荐孔径为 1.00 mm，焊盘直径为 1.60 mm](docs/screenshots/dip.png) |
| 在 EDA 符号编辑器中查看生成的符号。 | 在 EDA 封装编辑器中查看通孔焊盘布局。 |
| ![符号编辑器中的 NE555，1 脚为 GND，8 脚为 VCC](docs/screenshots/symbol-eda.png) | ![直插封装的脚距为 2.54 mm，排距为 7.62 mm](docs/screenshots/dip-eda.png) |

| ✅ 器件 3D 建模与 PCB 外壳设计 | ✅ 导入插画与彩虹电路 |
| :--- | :--- |
| 核对机械尺寸，生成 NE555D 的 STEP 模型。 | 导入 PNG 或 JPEG 自动构图，RK3588 实测约 12 秒。 |
| ![校对机械尺寸后生成的 NE555D 八脚 STEP 模型](docs/screenshots/component.png) | ![海浪插画避开 U1](docs/screenshots/artwork.png) |
| 在分解视图中查看上盖、PCB 与底壳。 | 「彩虹电路」按器件分布绘制彩色走线，无需模型。 |
| ![根据测试板 STEP 生成的卡扣式外壳](docs/screenshots/enclosure.png) | ![彩色装饰走线](docs/screenshots/rainbow.png) |

写入 PCB 前，请核对焊盘、孔槽和原有丝印。

| ✅ 数据手册问答、文本提取与翻译 | ✅ 本地知识库与连续问答 |
| :--- | :--- |
| 查询引脚功能，查看答案引用的手册原文。 | 检索内置 EDA 文档，查询添加板框的步骤。 |
| ![从 NE555 手册查询 TRIG 和 THRES 引脚的作用](docs/screenshots/datasheet.png) | ![从内置文档检索如何给 PCB 添加板框](docs/screenshots/knowledge.png) |
| 对照阅读 PDF 原文与简体中文译文。 | 通过连续问答，将 NE555 引脚功能整理成表格。 |
| ![左侧保留原始焊盘图，右侧显示简体中文译文](docs/screenshots/translation.png) | ![用 Markdown 表格整理 NE555 的引脚功能](docs/screenshots/chat.png) |

## 快速开始

### 安装

1. 在嘉立创 EDA 专业版 4.1 的扩展管理器中导入 `.eext` 文件，启用扩展并开启「允许外部交互」。
2. 在首页、原理图或 PCB 编辑器的顶部菜单中选择「泰山派AI工具箱 → 打开控制台」。
3. 准备一块运行 ARM64 Linux 的泰山派，任选下方一种方式连接。暂时没有开发板时，可以点击「预览仪表盘」浏览界面。

### 连接泰山派

| SSH · Windows x64 电脑 | WSS 加密直连 · ARM64 Debian / Ubuntu |
| :---: | :---: |
| ![电脑端下载 SSH 助手并填写配对码和登录信息](docs/screenshots/connection.png) | ![板端安装 DEB 后粘贴 WebSocket 连接信息](docs/screenshots/websocket.png) |

- **SSH**　确认开发板已开启 SSH。点击「下载 EXE」，在电脑上运行 `TaiShanBridge.exe`，输入窗口中的 16 位配对码、开发板地址、用户名和登录凭据。首次连接时核对主机指纹。
- **WSS 加密直连**　点击「下载 DEB」，复制到开发板，安装并[配置板端证书](docs/usage.md#板端证书)。运行 `tsp-eda`，粘贴终端输出的完整 `wss://` 连接信息，保持终端开启。

「记住连接」默认关闭。需要下次自动连接时，请在自己的电脑上主动开启。

连接成功后，「设备概览」会显示 CPU、GPU、NPU 负载、内存、磁盘和网络状态。部署前可以先确认芯片型号、NPU 驱动和剩余空间。

![泰山派 4M 的设备概览，显示 RK3588 的 8 个 CPU 核心和 3 个 NPU 核心](docs/screenshots/dashboard.png)

### 模型部署

在「AI 增强」中找到要用的工具，点击「模型依赖」。首次部署需要开发板联网，按需安装即可。

![AI 增强页的九项工具及各自的模型依赖入口](docs/screenshots/features.png)



## 致谢

- [Qwen3.5-2B](https://huggingface.co/Qwen/Qwen3.5-2B)
- [FLUX.2-klein-4B](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B)
- [RKLLM](https://github.com/airockchip/rknn-llm)
- [RKNN-Toolkit2](https://github.com/airockchip/rknn-toolkit2)
- [🤗 Hugging Face](https://huggingface.co/) 
