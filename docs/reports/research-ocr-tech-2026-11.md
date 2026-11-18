# OCR/扫描件结构化抽取技术调研（research-ocr-tech-2026-11）

> 日期：2026-11-13 ｜ 类型：技术调研（一次性体裁）｜ 状态：**调研收敛并已裁定**（Q-OCR-1/3/4 见 §5.3；许可已核至官方仓库原文，非 AGPL）；落需求版本位另走评审。
> 触发：[research-scenario-focus-2026-11.md](research-scenario-focus-2026-11.md) v2.1 §6.2 #2；用户点题：**OCR 技术实现方案——不走 LLM，还是私有化部署的大模型有 OCR 模型？**
> 证据等级：**S**=公开来源二手证据（§7）；**I**=分析师推断；**U**=用户口径；**D**=仓内文档直证。

---

## 1. 结论先行

1. 用户二选一的两条路线**都成立且互补**，不是二选一：非 LLM 轻量引擎（PaddleOCR PP-OCRv5）与私有化可部署的 OCR 大模型（DeepSeek-OCR / Qwen-VL 系）各有最优工况。
2. **私有化部署的大模型确实有 OCR 能力，且分专用与通用两类**（S）：DeepSeek-OCR（3B 专用，消费级 8G 显存可跑）、Qwen-VL-OCR / Qwen3-VL（通用多模态，识别+语义理解一体）；均支持私有部署，Qwen3-VL 支持昇腾国产算力（S）。
3. 对 UWork 有**两条天然通道，均不动架构**（§4）：①端侧技能包内嵌轻量引擎（数据不出端、CPU 可跑、信创硬件适配最成熟）；②网关侧模型渠道（政务网 GPU 跑 OCR 模型，专家经模型网关调用——「模型统一经网关」控制点不变）。
4. 推荐**分层组合**（§5）：端侧 PP-OCRv5 打底交互式识别；批量档案数字化走网关侧 OCR 模型+文档解析管线；以场景包形态统一封装。政务语境禁用公网第三方 OCR API（I，承接政务数据不出政务网口径）。

## 2. 用户问题直答：私有化部署的大模型有 OCR 模型吗？

**有，三类**（S）：

| 类别 | 代表 | 规模/门槛 | 特点 |
|---|---|---|---|
| OCR 专用小模型 | DeepSeek-OCR | 3B；RTX 4060 8G 显存本地推理，一页 PDF 数秒 | 上下文光学压缩+双路径编码+自适应分辨率；文字/图表/CAD/手写公式；Markdown 结构化输出 |
| 通用多模态大模型 | Qwen3-VL 系 / Qwen-VL-OCR | 30B-A3B MoE（FP8 量化 24GB 显存可跑）；vLLM 部署、支持昇腾 | 识别+语义理解一体（字段抽取、比对、问答可同轮完成）；阿里云有 qwen-vl-ocr 专型 |
| 文档解析管线（OCR+版面） | MinerU 4.x / PaddleOCR-VL 1.5 | 服务端 GPU；MinerU 云端 API 与本地部署双形态 | PDF/Word/PPT/Excel/图片/URL → Markdown/JSON/LaTeX/DOCX；表格/公式/版面还原是主卖点；面向 RAG/Agent |

## 3. 路线对比

| 维度 | 非 LLM 轻量引擎（PP-OCRv5） | OCR 专用模型（DeepSeek-OCR） | 多模态大模型（Qwen3-VL） | 文档解析平台（MinerU 类） |
|---|---|---|---|---|
| 中文公文/表格识别 | 简中/繁中达标，复杂版面一般 | 高 | 最高档，且能直接语义抽取 | 高（版面/表格/公式还原能力是主卖点） |
| 部署门槛 | **最低**：CPU 即可（3.2.0 CPU/GPU 自适应） | 低：8G 显存级 | 高：24GB 显存级/量化 | 中高：服务端 GPU（另有云端 API） |
| 信创/国产算力 | **最成熟**：鲲鹏+统信 UOS 离线部署实战；支持昆仑芯/昇腾/CPU | 依赖 GPU，国产卡适配待核证（I） | vLLM-Ascend 支持昇腾 | 待核证（I） |
| 输出形态 | 文本+坐标（结构化需上层管线） | Markdown 结构化 | 文本/JSON（提示词可控） | Markdown/JSON/LaTeX/DOCX |
| 端侧可行性 | **可**（技能包内嵌 CPU 推理） | 勉强（需独显用户机） | 否（算力在服务端） | 否（服务端组件） |
| 许可证 | Apache-2.0 | 开源（以仓库 LICENSE 为准，商用核证） | 模型权重 Apache-2.0 系（商用核证） | 开源（商用集成前须核证，AGPL 风险自查） |

> 以上均为 S 级来源支撑+I 级标注；最终选型以 §6 基准测试为准，不凭厂商宣传定案。

### 3.1 深度对比：PaddleOCR × MinerU（2026-11-13 追加，源码/官方基准级核证）

**先分层——两者不是单一维度的竞品，混比会得出错误结论（I）**：

| 关系层 | 内容 | 性质 |
|---|---|---|
| 引擎层 | MinerU pipeline 后端的 OCR 引擎**可配置 PaddleOCR/EasyOCR 等主流引擎**（S） | **包含/依赖关系**——MinerU 内部就用 PaddleOCR 系组件，不互斥 |
| 模型层 | PaddleOCR-VL（0.9B，迭代至 1.5/1.6）vs MinerU2.5（-Pro）——同类文档解析 VLM | **直接竞争**，2026 年榜单攻防激烈（见下） |
| 平台层 | PaddleOCR 工具链（pip 库+服务化+官方 MCP 服务）vs MinerU 平台（后端矩阵+Docker+官方 MCP Server） | **我们消费的层**，裁定对象 |

**模型层榜单事实（S，截至 2026-11-13）**：PaddleOCR-VL-1.5（2026-01）0.9B 于 OmniDocBench v1.5 达 94.5% 宣称 SOTA；MinerU2.5-Pro（2026-04 论文）应战；第三方新玩家 OXR（1.3B，2026-10）宣称三榜第一且更快（OmniDocBench 100 页实测：OXR≈101s / PaddleOCR-VL-1.6≈145s / MinerU2.5-Pro≈255s）。**含义（I）：模型层迭代节奏以月计、排名月月翻新——押注单一模型有风险；我们裁定押的是 MinerU 平台层（后端可切换+hybrid），该抽象层级天然抗模型迭代，裁定无需改**。

| 维度 | PaddleOCR（工具链，v3.7.0，2026-07） | MinerU（平台，4.x+MinerU2.5-Pro） |
|---|---|---|
| 定位 | 文字识别+文档解析**库/工具链**，可服务化 | 文档解析**平台**：管线/服务优先，多格式→Markdown/JSON |
| 路线 | PP-OCRv5 引擎线＋PP-StructureV3 管线＋PaddleOCR-VL 模型线＋HPD-Parsing（S） | pipeline（传统管线，可配 PaddleOCR/EasyOCR 引擎，无幻觉）＋VLM（MinerU2.5-Pro）＋hybrid（S） |
| 服务化/MCP | **官方 MCP 服务已提供**（S）——此前「平替需自研封装」的代价评估**下修** | 官方开源 MCP Server（专供自建环境，S） |
| 部署硬件 | CPU/GPU/昆仑 XPU/NPU（S）；鲲鹏+统信信创实战（S） | CPU pipeline＋≥8G VLM；昇腾 910B4 实测先例（S） |
| 许可证 | **Apache 2.0，无附加条款**（S） | MinerU 开源许可证（Apache 2.0 基底＋MAU/营收阈值＋在线署名义务，D=仓库原文） |
| 幻觉风险 | pipeline 无幻觉；VL 模型有 | pipeline 无幻觉；VLM 有；hybrid 融合两者（S） |
| 端侧能力 | PP-OCRv5 CPU 端侧成熟——**我方已裁定端侧不做，此优势不消费**（D） | 端侧不适用（服务定位） |

**对既有裁定的影响（I，诚实评估）**：
1. **MinerU 主路径裁定维持**——平台层抽象（后端矩阵）抗模型层月度迭代，是我们选它的核心理由，本轮证据反而强化了这一点；
2. **PaddleOCR 角色升级**：从「许可平替」升为「技术对等备选」（官方 MCP 已有+Apache 2.0 无附加义务）——切换成本比我此前评估的低；
3. **切换触发器显式化**：HO-2 验收基线中 MinerU 政务样本精度/吞吐显著落后于对照，或署名义务过不了法务 → 切换 PaddleOCR-VL（自建服务化+官方 MCP 接入），不恐慌、按触发器走；
4. OXR 类新玩家持续出现 → 进一步印证「不自研解析模型、只在平台层集成」的裁定方向。

## 4. 与 UWork 架构的契合（D+I）

- **通道一·端侧技能包**：技能包制品内嵌 PP-OCRv5（CPU 推理），文件不出端、无网关依赖——契合本地安装制卖点；适合交互式单文档、轻量识别。能力位：技能包安装/自定义能力体系（REQ-CAPABILITY-02/06，P0·M2）。
- **通道二·网关侧模型渠道**：政务网私有栈内以模型渠道接入 OCR 模型（DeepSeek-OCR 或 Qwen-VL 系），专家经模型网关调用——密钥不下端、计量留痕控制点不变（[overview.md](../requirements/overview.md) §1/§5）；批量档案数字化的主路径，算力集中、吞吐高。私有化=同栈双部署口径下（U），此通道即「政务网栈内多一路模型渠道」。
- **结构化抽取层**：档案著录/台账抽取需要「版面→结构」，文档解析平台（MinerU 类）作为场景包服务端组件部署在政务网，输出 Markdown/JSON 喂给本地知识库（US-CLI-75/76，P0·M2）建库——与 RAG 检索链路天然衔接。
- 边界：公网第三方 OCR API 在政务语境禁用（I）；两条通道均满足数据不出政务网。

## 5. 推荐方案与待裁定项

**推荐（I）——分层组合**：

1. **端侧**：技能包内嵌 PP-OCRv5（CPU/信创最成熟）做即时识别打底；
2. **政务网侧**：网关模型渠道接 OCR 模型（首选 DeepSeek-OCR 3B 起步，吞吐或语义抽取不足时升 Qwen-VL 系）+ MinerU 类解析管线做批量档案数字化结构化；
3. **封装**：以「档案数字化整理」场景包统一分发，用户无感选择通道。

| # | 待裁定问题 | 裁定结果（2026-11-13 用户逐项拍板，记录见 §5.3） |
|---|---|---|
| Q-OCR-1 | 端侧引擎版本位 | **已裁定：完全不做**——所有 OCR 一律走栈内 MinerU，端侧永不 |
| Q-OCR-2 | 网关侧首选 OCR 渠道模型 | **撤销**（§5.1，网关不单设 OCR 渠道） |
| Q-OCR-3 | 文档解析主路径 | **已裁定：MinerU** |
| Q-OCR-4 | 能力模型挂载方案 | **已裁定：连接器（官方 MCP Server 打包）+场景包插件组件+栈内工具容器** |

### 5.1 收敛案：主路径=MinerU（用户提议「只用 MinerU 好了」，2026-11-13）

用户提议后核证（S，来源见 §7 追补）：**功能上成立**——MinerU 后端矩阵覆盖全部档位：pipeline 后端**无需 GPU、CPU 可跑**；VLM 后端（自研 MinerU2.5 小模型）≥8GB 显存；2.7.0+ hybrid 后端融合两者；官方提供 Docker 服务化部署；昇腾 910B4 有 pipeline 加速与 VLM 引擎承载实测先例。MinerU VLM 后端本身即「私有化部署小 VLM」，两条路线在 MinerU 内合流，故 **Q-OCR-2 撤销**（网关不再单设 OCR 模型渠道——一能力一机制）。

**两道前置核证**：
1. **许可证（已按用户要求核至官方仓库原文，2026-11-13）**：仓库 LICENSE.md = **MinerU 开源许可证**（Apache 2.0 基底＋三条附加条款）：①商用免费，除非 MAU>1 亿或营收>2000 万美元（本产品远低于阈值）；②在线服务须显著署名 MinerU；③违规自动终止授权。**更正本节旧判断**：此前「AGPL-3.0」结论源自 2025-02 issue #1794 旧口径，仓库许可证此后已变更——AGPL 障碍解除，无需切换平替。法务剩余事项仅一件：核 Sec 2「显著署名」在产品面的落地形态（如能力详情页/文档标注）。PaddleOCR-VL 降为纯技术备选（基准测试对照项），不再因许可触发。
2. **算力档位**：VLM/hybrid 需 ≥8GB 显存；政务网 GPU/NPU 实配以演示环境实测为准（HO-3 不变）。

**端侧取舍（已裁定）**：端侧轻量引擎（PP-OCRv5）**完全不做**（Q-OCR-1）——所有 OCR 一律走栈内 MinerU，端侧永不；即时单文档响应与 dogfood 依赖由栈内服务承担。

### 5.2 挂载点裁定：MinerU=连接器（官方 MCP Server 打包）+场景包插件组件+栈内工具容器（2026-11-13，从能力模型推演）

用户提问「MinerU 作为插件或连接器？」后，按 glossary.md A.2 正式定义与业务场景从头推演（D）：

**能力模型口径（glossary.md A.2 原文）**：技能=SKILL.md 工作流包（指令、脚本、资源，端侧就地执行）；**连接器=以 MCP 形态接入外部工具或服务的封装**（独立运行时/服务端点，授权三态入钥匙串）；插件=组合技能+连接器+资源的分发包（组件补装，US-CLI-41）；工具=技能脚本与连接器的运行时统一形态。→ 修正本报告 §4 与场景报告 v2.1 中「连接器仅对接外部系统」的表述：连接器射程含**外部工具或服务**，MinerU 在内（docx 产出判技能层的结论不变——脚本就地执行、无外部服务）。

**挂载结论**：
| 层 | 落点 | 说明 |
|---|---|---|
| 能力身份 | **连接器（打包 MinerU 官方开源 MCP Server，非自研）**——官方生态明确「专供开发者自建 MinerU 环境使用」，源码 2025-07 已发布（S，mineru.net/ecosystem 与 OpenDataLab 博客）；打包前核证该 MCP Server 许可证 | 治理机制现成：安装/启用（US-CLI-36/37）、授权三态（US-CLI-30/31）、组织白名单（US-ENT-09）；端点+令牌入钥匙串 |
| 知识与模板 | 技能（著录规则/DA/T/GB/T 9704 知识包）+插件资源（输出模板） | 场景包其余组件 |
| 分发 | **插件（=场景包制品）**，US-CLI-41 组件补装机制复用 | 插件是分发包不是第四类能力 |
| 服务本体 | **栈内工具容器**（非中间件平台件：无状态、无库、无多租户治理，与模型网关同进部署清单）：政务网栈+SaaS 栈各一套 Docker（双栈部署口径 U）；VLM 后端模型 1.2B 级可共享已有 GPU，pipeline 后端纯 CPU 可跑 | mineru.net 云 API 政务禁用、SaaS 不建议（数据出端到第三方） |

**入口与部署位的关系（澄清「有 CLI 为何还要 MCP」，2026-11-13 追问）**：CLI/SDK/HTTP API/MCP 是同一 MinerU 的不同入口，**入口跟着部署位走**——端侧跑则 CLI 就地调；批量档案数字化需要算力，部署位定栈内（政务办公电脑无独显/信创 CPU/每台装 Python+GB 级模型不现实），端上只是远程调用，入口即 HTTP API（官方 MCP Server 即其上的标准封装）。不做成「技能脚本直接调 API」的原因：技能=端侧就地执行的工作流；**远端服务调用+凭证治理**（钥匙串/授权三态/显式报错）是连接器的机制面——一能力一机制。（端侧 OCR 已裁定不做，Q-OCR-1；技能形态与本能力无关。）

**新增设计议题（登记待定，不过度设计）**：①栈内服务组件的部署/升级/观测登记口径（是否需平台端观测故事，待定）；②OCR 工具调用的计费口径——现按轮计费、栈内算力成本 SaaS 栈由平台承担（待定）；③AGPL 法务核证（§5.1）与端侧取舍（Q-OCR-1）不变。

### 5.3 裁定记录（2026-11-13，用户经选择题逐项拍板）

| # | 裁定 | 附注 |
|---|---|---|
| Q-OCR-1 | **端侧 OCR 完全不做** | 所有 OCR 一律走栈内 MinerU；端侧轻量引擎（PP-OCRv5）弃用，HO-1 随之撤销；即时单文档与 dogfood 由栈内服务承担 |
| Q-OCR-3 | **文档解析主路径=MinerU** | 许可核实通过（§5.1#1：MinerU 开源许可证，Apache 2.0 基底+附加条款，非 AGPL）；PaddleOCR-VL 留作基准对照 |
| Q-OCR-4 | **挂载=连接器（官方 MCP Server 打包）+场景包插件组件+栈内工具容器** | §5.2 推演结论经确认；治理机制全现成 |
| 许可处置 | **按官方仓库原文核实（非法务流程触发切换）** | AGPL 旧口径已更正；法务仅核 Sec 2 署名落地形态 |

**后续动作**：①基准测试（HO-2 重定位：从选型对比改为 MinerU 验收基线+PaddleOCR-VL 对照数据）；②OCR 能力随首个政务场景包落需求版本位（另走评审）；③栈内工具容器进双栈部署清单（架构文档登记）。

## 6. 假设与验证（无访谈，全技术核查）

| # | 假设 | 验证事件 |
|---|---|---|
| HO-1 | ~~PP-OCRv5 端侧吞吐~~ | **撤销**（Q-OCR-1 裁定端侧不做） |
| HO-2 | MinerU 在政务样本上精度达标 | 基准测试（**重定位：MinerU 验收基线**；PaddleOCR-VL/DeepSeek-OCR/Qwen-VL 留作对照数据） |
| HO-3 | 政务网 GPU 算力可承载批量数字化吞吐 | 演示环境压测（政务网模拟栈） |

基准样本集构成（I）：红头文件扫描件、多级表格台账、盖章干扰页、手写批注页、低分辨率传真件——覆盖政务档案主要形态；**样本自采**（公开格式规范+自造样本），不依赖用户单位提供，与「不做访谈、自打磨场景」打法一致。

## 7. 参考来源（S，检索日 2026-11-13）

- [消费级 DeepSeek-OCR 本地部署实战（知乎，8G 显存实测）](https://zhuanlan.zhihu.com/p/1964721853709943031)
- [快速部署 DeepSeek-OCR（阿里云 PAI 技术方案）](https://www.aliyun.com/solution/tech-solution/deepseek-ocr/)
- [DeepSeek-OCR 简介、安装和使用方法（CSDN）](https://blog.csdn.net/qq_41185868/article/details/153863877)
- [qwen-vl-ocr 模型信息（阿里云百炼文档）](https://help.aliyun.com/zh/model-studio/qwenvl-ocr)
- [Qwen3-VL-30B-A3B-Instruct（vLLM Ascend 中文文档，昇腾支持）](https://docs.vllm.ai/projects/ascend/zh-cn/latest/tutorials/models/Qwen3-VL-30B-A3B-Instruct.html)
- [使用 vLLM 部署 Qwen3-VL（FP8/24GB 显存实践）](https://blog.bitipcman.com/post/vllm-qwen3-vl-on-aws-ec2-gpu/)
- [MinerU 官网（OpenDataLab，文档解析平台）](https://mineru.net/)
- [MinerU GitHub README（OpenDataLab）](https://github.com/opendatalab/MinerU/blob/master/README_zh-CN.md)
- [PDF 转 Markdown 主力方案怎么选：PaddleOCR-VL-1.5（知乎）](https://zhuanlan.zhihu.com/p/2039437484266886832)
- [PP-OCRv5 简介（百度 AI Studio：简中/繁中、昆仑芯/昇腾支持）](https://aistudio.baidu.com/modelsdetail/28601)
- [PaddleOCR 在信创系统+鲲鹏/飞腾硬件的高性能部署（博客园实战）](https://www.cnblogs.com/raoyutian/p/18745956)
- [PaddleOCR V5 3.2.0 CPU/GPU 自适应（CSDN）](https://blog.csdn.net/qq_41057894/article/details/152054935)

§5.1 追补（2026-11-13 同日）：
- [模型 license 问题 · MinerU Issue #2122（YOLO 组件 AGPL、PDF-Extract-Kit Apache-2.0）](https://github.com/opendatalab/MinerU/issues/2122)
- [授权能否商用 · MinerU Issue #1794（官方口径：AGPL3.0 可商用需源码同协议开源）](https://github.com/opendatalab/MinerU/issues/1794)
- [MinerU 深度研究报告（知乎：昇腾 910B4 pipeline 加速与 VLM 引擎承载实测）](https://zhuanlan.zhihu.com/p/2064384122404058089)
- [MinerU 安装部署完全指南（博客园：pipeline 无需 GPU、后端一览）](https://www.cnblogs.com/yejinxing/p/19888832)
- [MinerU 2.7.0 hybrid 后端（火山引擎开发者社区 Docker 部署实践）](https://developer.volcengine.com/articles/7589490411115118598)
- [MinerU 更新日志（官方文档：vlm-mlx-engine、ONNX 跨平台加速）](https://opendatalab.github.io/MinerU/zh/reference/changelog/)

§5.2 追补（2026-11-13 同日）：
- [MinerU 生态（官方：MCP Server 开源版「专供开发者自建 MinerU 环境」）](https://mineru.net/ecosystem)
- [MinerU MCP Server 源码发布（OpenDataLab 官方博客，2025-07）](https://blog.csdn.net/OpenDataLab/article/details/149172782)
- [linxule/mineru-mcp（社区实现，备选）](https://github.com/linxule/mineru-mcp)

§5.1#1 许可核实（2026-11-13，官方仓库原文）：
- [MinerU LICENSE.md（仓库根目录：MinerU 开源许可证，Apache 2.0 基底+附加条款）](https://github.com/opendatalab/MinerU/blob/master/LICENSE.md)
- [MinerU README_zh-CN.md（仓库：许可证章节）](https://github.com/opendatalab/MinerU/blob/master/README_zh-CN.md)
- [授权商用 Issue #1794（2025-02 旧口径，已被现行 LICENSE.md 取代，留作沿革）](https://github.com/opendatalab/MinerU/issues/1794)

§3.1 深度对比追补（2026-11-13）：
- [PaddleOCR-VL-1.5 首发：OmniDocBench v1.5 94.5%（百度 AI Studio 官方博客，2026-01）](https://aistudio.baidu.com/blog/detail/768483814934981)
- [PaddleOCR-VL-1.5 论文（arXiv，2026-01）](https://arxiv.org/html/2601.21957v1)
- [MinerU2.5-Pro 论文（alphaXiv，2026-04）](https://www.alphaxiv.org/zh/abs/2604.04771)
- [OXR 1.3B 三榜第一与三方耗时实测（量子位，2026-10）](https://www.qbitai.com/2026/10/505635.html)
- [Real5-OmniDocBench 基准页（PaddleOCR 官方，含「API 调用与 MCP 服务」表述）](https://aistudio.baidu.com/paddleocr/benchmark)
- [PaddleOCR 仓库 README（v3.7.0、PP-OCRv5/PP-StructureV3/PaddleOCR-VL、硬件后端、Apache 2.0、MCP）](https://github.com/PaddlePaddle/PaddleOCR)
- [MinerU 私有化部署全攻略（百度智能云：微服务架构、OCR 引擎可配 PaddleOCR/EasyOCR）](https://cloud.baidu.com/article/4213498)
