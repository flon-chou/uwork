<div align="center">

# UWork

**通用「专家工作台」桌面 Agent 平台**

把可安装、可计费、可治理的专家能力装进本地工作空间。

</div>

UWork 由桌面客户端、本地内核、云端服务与管理控制台组成。会话、记忆与用户文件保存在本机，云端不存储会话正文；模型调用统一经云端模型网关，厂商密钥不下端。同一云端栈支持公网 SaaS 与政务网独立部署，不是版本分叉。项目处于开发阶段，尚未发布安装包。

![UWork 客户端新会话界面](docs/assets/screenshots/client-home.png)

## 客户端界面

以下截图取自客户端预览环境（内置种子数据），展示当前客户端的真实界面。

| 会话工作台 | 工具调用确认 |
| --- | --- |
| ![会话工作台](docs/assets/screenshots/client-chat.png) | ![工具调用确认](docs/assets/screenshots/client-permission.png) |
| 思考、工具调用与权限回执折叠为可展开的过程链路，失败步骤行内标出；回复支持 Markdown 表格与代码块。 | 写入工作区等敏感操作逐项确认，确认卡展示风险等级与作用范围。 |

| 子 Agent 协作 | 知识库与文档阅读 |
| --- | --- |
| ![子 Agent 协作](docs/assets/screenshots/client-team.png) | ![知识库与文档阅读](docs/assets/screenshots/client-knowledge.png) |
| 主 Agent 委派子 Agent 分工执行，成员状态、执行清单与当前任务监控同屏可见。 | 文档列表与阅读区并排，支持预览 / 原文切换、复制与下载；处理失败显式呈现原因与下一步。 |

| 记忆 | 个人偏好 |
| --- | --- |
| ![记忆](docs/assets/screenshots/client-memory.png) | ![个人偏好](docs/assets/screenshots/client-personal-preference.png) |
| 默认对话与各工作空间分别管理长期记忆，按约定、操作流程、知识摘录与会话记录分类查看、编辑、删除与清空。 | 账号级本机偏好（上限 2000 字），显式保存后下一轮对话生效，不写入记忆库、不上云。 |

| 能力市场 | 专家市场 |
| --- | --- |
| ![能力市场](docs/assets/screenshots/client-capabilities.png) | ![专家市场](docs/assets/screenshots/client-experts.png) |
| 插件、技能、连接器三类能力统一浏览、安装与本机启停，支持导入与自定义能力。 | 专家由云端定义实时同步，安装后在会话中按专家能力边界使用。 |

| 自定义模型 | 计费与套餐 |
| --- | --- |
| ![自定义模型](docs/assets/screenshots/client-models.png) | ![计费与套餐](docs/assets/screenshots/client-billing.png) |
| 登记对话 / 向量用途的自定义模型（含本地档向量模型）；密钥只在本机，经独立 BYOK 通道调用，不消耗积分。 | 当前套餐、积分余额与批次、用量明细与积分记录；支持套餐升级、自动续费与退订。 |

| 外观主题 | 我的组织 |
| --- | --- |
| ![外观主题](docs/assets/screenshots/client-appearance.png) | ![我的组织](docs/assets/screenshots/client-organization.png) |
| 浅色 / 深色 / 跟随系统三档明暗与四套壁纸（仅新会话空态展示）。 | 查看组织席位、个人额度、授权模型与组织空间。 |

## 核心能力

| | |
| --- | --- |
| **会话工作台** | 本地执行会话与流式输出；思考、工具调用与权限回执折叠为可展开的过程链路，失败步骤显式标出；支持执行清单、子 Agent 委派与团队协作、右侧「当前任务」监控；高风险操作逐项确认，信息缺失时以问答卡片澄清；可打断当前轮、对失败轮重试或编辑后重发，会话内切换模型与权限档（每次询问 / 自动审批 / 完全访问）。 |
| **工作空间与记忆** | 工作空间绑定本地文件夹作为执行根，可放 `AGENTS.md` 空间约定并在每轮自动生效；默认对话共享账号级记忆域，自定义空间各自隔离；记忆页按对话约定 / 空间约定、操作流程、知识摘录、会话记录分类查看、新建、编辑、删除、清空默认对话记忆与手动整理。 |
| **个人偏好** | 账号级、仅本机保存的显式偏好：单一文本框（上限 2000 字）加启用开关，显式保存后下一轮对所有对话生效（含专家会话与子 Agent）；不写入记忆库、不上云、不跨设备，清空需二次确认。 |
| **本地知识库** | 创建知识库并添加文档，文档「处理中 / 可用 / 处理失败」三态显式呈现；阅读区支持预览与原文切换、复制、下载（PDF 可用系统应用打开）；文档摘要与库简介自动维护；知识库可绑定自定义工作空间并在会话中挂接。本地解析阶段零外发，经云嵌入或云重排时分别告知外发内容与费用。 |
| **专家与能力** | 专家由云端定义实时同步，人设仅在鉴权后驻内存；能力分插件、技能、连接器三类，经市场安装、更新、导入与卸载，本机独立启停、下一轮装配生效；支持自定义能力。 |
| **模型与自定义模型** | 会话模型选择器按用途筛选对话模型，每行展示相对消耗参考（仅供比较，实际按用量计费）；模型管理按模型设置思考开关、思考强度、显示状态与上下文窗口，下一轮生效；设置中心「模型」页登记对话 / 向量用途的自定义模型（含本地档向量模型），密钥只在本机、经独立 BYOK 通道且不消耗积分，组织空间不展示自定义模型。 |
| **计费与套餐** | 注册发放体验套餐；调用实时计量、按轮聚合结算，任一硬额度耗尽即停止后续模型与工具调用。套餐页展示当前套餐、积分余额与批次、用量明细与积分记录，支持升级、自动续费与退订（积分不可兑换法定货币、不支持退款）。平台运营在管理端配置模型渠道、平台价（积分 / 百万 token）与忙闲时段等计费形态。 |
| **组织** | 组织、成员与角色（所有者 / 管理员 / 成员）、席位与额度分配、模型与能力策略；策略在模型网关、内核预检与界面三层生效。组织空间云端仅登记元数据，成员设备各自维护文件夹绑定、会话与记忆。 |
| **账号与登录** | 邮箱注册与验证码、密码登录、找回密码、组织邀请一步注册加入；登录页按平台公开登录配置渲染；登录态本地记忆与冷启动恢复。 |
| **设置中心** | 通用（启动 / 关闭行为）、套餐与积分、外观（浅色 / 深色 / 跟随系统与壁纸）、快捷键（按平台显示键位、改键与冲突检查、Enter 或 ⌘/Ctrl+Enter 发送）、通知（按事件类型开关、免打扰时段与测试通知）、模型、我的能力、专家、个人偏好、记忆、存储、本地数据、归档、关于与更新。 |
| **管理控制台** | 运营入口与企业入口相互独立：运营侧负责能力上架、专家发布、模型渠道与价格、套餐与登录方式配置、审计对账；企业侧管理成员、额度、策略与用量。 |
| **数据边界与双栈部署** | 会话、记忆与用户文件本地保存；云端不存储会话正文，审计与运营报表为元数据级；模型调用统一经模型网关，厂商密钥不下端。同一云端栈支持公网 SaaS 与政务网独立部署，账号、账本与数据不互通。 |

## 架构概览

```text
桌面客户端（Electron + React 19 / Vite / antd 6 + AntD X）
  渲染层：会话、专家、能力市场、知识库、组织与设置中心
  主进程：窗口、托盘、更新、通知、文件入口、预览、内核监管、诊断
       │ 本机 HTTP + SSE
本地内核（Python 3.12 + AgentScope 2.0.12 · create_app 单进程）
  身份桥 / 工作空间与记忆 / 本地知识库 / 模型偏好 / 专家同步 / 能力安装与装配
       ├─ HTTPS → 云端控制面：身份、组织、目录、专家、设置、消费与审计
       ├─ HTTPS → 云端模型网关：消费鉴权、实时计量、模型转发、调用记录
       └─ MCP → 已授权工具服务：连接器
云端（Java 25 / Spring Boot 4.1 / MySQL 8.0+）
  uwork-server：身份、组织、计费与定价、能力目录、专家、模型网关、审计
  uwork-console：平台运营与企业管理的统一管理控制台
```

详见 [架构总览](docs/design/architecture.md)。

## 项目结构

| 目录 | 技术栈 | 职责 |
| --- | --- | --- |
| [uwork-client/frontend/](uwork-client/frontend/) | TypeScript · Electron · electron-vite | 客户端前端：主进程、preload 桥接与渲染层 |
| [uwork-client/backend/](uwork-client/backend/) | Python 3.12 · uv · AgentScope 2.0.12 | 客户端后端·本地内核：会话执行、能力装配、记忆、本地知识库、计费预检 |
| [uwork-server/](uwork-server/) | Java 25 · Spring Boot · Maven | 云端后台服务：账号、组织、计费与定价、能力市场、专家、模型网关、审计 |
| [uwork-console/](uwork-console/) | TypeScript · React · Vite · Ant Design | 管理控制台：平台运营与企业管理共用的单一前端包 |
| [docs/](docs/README.md) | Markdown | 需求、设计、规约与运营手册文档；`docs/assets/screenshots/` 为客户端界面截图 |
| [scripts/](scripts/) | Python · Bash | 护栏脚本与 git 钩子 |
| [tools/](tools/) | Python | 运行时路径生成器 |

## 快速开始

### 环境要求

- Node.js 与 pnpm（客户端、控制台）
- Python 3.12 与 uv（本地内核，依赖由 uv 按需创建环境）
- JDK 25 与 Maven（云端服务，可用仓库自带 `./mvnw`）
- MySQL 8.0+（云端服务与集成测试）

### 初始化

```bash
make bootstrap                                    # 启用 git 钩子
cd uwork-client/frontend && pnpm install          # 客户端前端依赖
cd uwork-console && pnpm install                  # 控制台依赖
```

### 运行

```bash
# 1. 云端服务：dev profile 默认连接本机 MySQL 的 uwork 库（root/123456，
#    可用 MYSQL_HOST、MYSQL_PORT、MYSQL_DATABASE、MYSQL_USER、MYSQL_PASSWORD 覆盖），
#    启动时自动执行 Flyway 迁移（需先建空库）
cd uwork-server && ./mvnw spring-boot:run

# 2. 客户端：Electron 主进程以 uv 拉起本地内核，
#    默认云端地址 http://127.0.0.1:8080（可用 UWORK_SERVER_URL 覆盖）
cd uwork-client/frontend && pnpm dev

# 3. 管理控制台：默认 5180，/api 与 /model-icons 代理到本机 8080
cd uwork-console && pnpm dev
```

命令的完整定义以 [Makefile](Makefile) 为真源，工程纪律见 [AGENTS.md](AGENTS.md)。

## 验证与测试

| 命令 | 作用 |
| --- | --- |
| `make guardrails` | 护栏八项：禁用词、文档链接、文档入库边界、依赖方向、内核预算、测试映射、客户端零双轨、日志安全静态门 |
| `make check` | 护栏＋paths-check＋内核 pytest 与 lint＋客户端＋控制台＋云端单测 |
| `make kernel-test` / `make kernel-lint` | 本地内核 pytest / ruff + mypy |
| `make client-check` / `make console-check` | 客户端、控制台类型检查与组件测试 |
| `make cloud-test` | 云端单测（Maven） |
| `make full-it` | 全量集成测试（需 MySQL；前置重置测试库 `uwork_cloud_it`） |
| `make e2e-python` | 跨端 Python E2E 全量（需 MySQL＋Maven＋JDK） |
| `make client-ui-audit` / `make console-ui-audit` | 浏览器界面审计（对比度、几何与状态）；客户端自动拉起预览环境，控制台需先启动服务并提供 `CONSOLE_OPS_TOKEN` |

## 文档

| 入口 | 内容 |
| --- | --- |
| [AGENTS.md](AGENTS.md) | 项目规约唯一入口：红线、架构、技术、编码与验证提交纪律 |
| [docs/README.md](docs/README.md) | 文档集导航 |
| [docs/specs/](docs/specs/README.md) | 需求正典：需求总纲、术语表、三端用户故事与裁定记录 |
| [docs/design/](docs/design/README.md) | 设计正典：架构与 ADR、软件设计登记、客户端与控制台界面规格 |
| [docs/conventions/](docs/conventions/) | 规约细则：编码（Python / TypeScript / Java）、测试、Git 工作流 |
| [docs/runbooks/dual-product-line.md](docs/runbooks/dual-product-line.md) | 运营手册：双产品线边界 |
| [uwork-architecture.html](docs/design/uwork-architecture.html) / [uwork-panorama.html](docs/design/uwork-panorama.html) | 架构与产品能力的派生 HTML 视图，不作独立边界定义 |

## 许可证

本项目基于 [Apache License 2.0](LICENSE) 开源。
