<div align="center">

# UWork

**通用「专家工作台」桌面 Agent 平台**

把可安装、可计费、可治理的专家能力装进本地工作空间。

</div>

UWork 由桌面客户端、本地内核、云端服务与管理控制台组成。会话、记忆与用户文件保存在本机，云端不存储会话正文；模型调用统一经云端模型网关，厂商密钥不下端。同一云端栈支持公网 SaaS 与政务网独立部署，不是版本分叉。项目处于开发阶段，尚未发布安装包。

## 核心能力

| | |
| --- | --- |
| **会话工作台** | 本地执行会话与流式输出；工具调用确认、澄清式追问、子 Agent 与执行清单；失败轮保留，可重试或编辑后重发。 |
| **工作空间与记忆** | 按工作空间绑定本地文件夹，隔离会话与记忆；空间内共享记忆，记忆可在应用内查看与删除。 |
| **本地知识库** | 原文件与索引保存在本机，本地解析零外发；授权云嵌入或云重排时分别告知外发内容与费用。 |
| **专家与能力** | 专家由云端定义实时同步，人设仅在鉴权后驻内存；能力（技能、连接器、插件）经市场安装、本机启停，下一轮装配生效；支持自定义能力。 |
| **模型偏好** | 思考开关、思考强度、显示、窗口四控件按模型覆盖，下一轮生效；会话中可切换模型；个人空间可按设备添加自定义模型（密钥只在本机，经独立 BYOK 通道，不消耗积分）。 |
| **计费与套餐** | 注册发放体验套餐；调用实时计量、按轮聚合结算，任一硬额度耗尽即停止后续模型与工具调用；平台运营配置模型平台价与忙闲时段价，客户端只展示平台价。 |
| **组织治理** | 组织、成员与角色（所有者 / 管理员 / 成员）、席位与额度分配、模型与能力策略；策略在模型网关、内核预检与界面三层生效。 |
| **管理控制台** | 运营入口与企业入口相互独立：运营侧负责能力上架、专家发布、模型渠道与价格、套餐与登录配置、审计对账；企业侧管理成员、额度、策略与用量。 |
| **双栈部署与数据边界** | 同一云端栈支持公网 SaaS 与政务网独立部署，账号、账本与数据不互通；会话、记忆与用户文件本地保存，云端不存会话正文，审计与运营报表为元数据级。 |

## 架构概览

```text
桌面客户端（Electron + React 19 / Vite / antd 6 + AntD X）
  渲染层：会话、空间、知识库、专家、能力、计费、组织管理与设置
  主进程：窗口、托盘、更新、文件入口、通知、预览、内核监管、诊断
       │ 本机 HTTP + SSE
本地内核（Python 3.12 + AgentScope 2.0.12 · create_app 单进程）
  身份桥 / 空间与记忆 / 知识库 / 模型偏好 / 专家同步 / 安装与能力装配
       ├─ HTTPS → 云端控制面：身份、组织、目录、专家、设置、消费与审计
       ├─ HTTPS → 云端模型网关：消费鉴权、实时计量、模型转发、调用记录
       └─ MCP → 已授权工具服务：连接器
云端（Java 25 / Spring Boot 4.1 / MySQL 8.0+）
  uwork-server 平台域与企业域接口 ＋ uwork-console 管理控制台
```

详见 [架构总览](docs/design/architecture.md)。

## 项目结构

| 目录 | 技术栈 | 职责 |
| --- | --- | --- |
| [uwork-client/frontend/](uwork-client/frontend/) | TypeScript · Electron · electron-vite | 客户端前端：主进程、preload 桥接与渲染层 |
| [uwork-client/backend/](uwork-client/backend/) | Python 3.12 · uv · AgentScope 2.0.12 | 客户端后端·本地内核：会话执行、能力装配、记忆、知识库、计费预检 |
| [uwork-server/](uwork-server/) | Java 25 · Spring Boot · Maven | 云端后台服务：账号、组织、计费与定价、能力市场、专家、模型网关、审计 |
| [uwork-console/](uwork-console/) | TypeScript · React · Vite · Ant Design | 管理控制台：平台运营与企业管理共用的单一前端包 |
| [docs/](docs/README.md) | Markdown | 需求、设计、规约、计划与调研文档 |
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

# 3. 管理控制台
cd uwork-console && pnpm dev
```

命令的完整定义以 [Makefile](Makefile) 为真源，工程纪律见 [AGENTS.md](AGENTS.md)。

## 验证与测试

| 命令 | 作用 |
| --- | --- |
| `make guardrails` | 护栏七项：禁用词、文档链接、文档入库边界、依赖方向、内核预算、测试映射、客户端零双轨 |
| `make check` | 护栏＋paths-check＋内核 pytest 与 lint＋客户端＋控制台＋云端单测 |
| `make kernel-test` / `make kernel-lint` | 本地内核 pytest / ruff + mypy |
| `make client-check` / `make console-check` | 客户端、控制台类型检查与组件测试 |
| `make cloud-test` | 云端单测（Maven） |
| `make full-it` | 全量集成测试（需 MySQL；前置重置测试库 uwork_cloud_it） |
| `make e2e-python` | 跨端 Python E2E 全量（需 MySQL＋Maven＋JDK） |

## 文档

| 入口 | 内容 |
| --- | --- |
| [AGENTS.md](AGENTS.md) | 项目规约唯一入口：红线、架构、技术、编码与验证提交纪律 |
| [docs/README.md](docs/README.md) | 文档集导航 |
| [docs/specs/](docs/specs/README.md) | 需求正典：需求总纲、术语表、三端用户故事与裁定记录 |
| [docs/design/](docs/design/README.md) | 设计正典：架构与 ADR、软件设计登记、客户端与控制台界面规格 |
| [docs/conventions/](docs/conventions/) | 规约细则：编码（Python / TypeScript / Java）、测试、Git 工作流 |
| [docs/plans/](docs/plans/) | 实施计划总纲与阶段/战役计划 |
| [docs/reports/](docs/reports/) | 长期基线类调研报告 |
| [uwork-architecture.html](docs/design/uwork-architecture.html) / [uwork-panorama.html](docs/design/uwork-panorama.html) | 架构与产品能力的派生 HTML 视图，不作独立边界定义 |

## 许可证

本项目基于 [Apache License 2.0](LICENSE) 开源。
