# 客户端界面系统化整改验证报告（2026-11-27）

## 结论

计划 T0～T23 已在独立工作树 `feat/client-ui-systematic-remediation-2026-11` 实施收口。客户端类型检查、81 个测试文件／410 个用例、仓库护栏、21 条路由亮暗界面审计、真实内核帧看守、真实 Electron 内核冒烟和隔离账号聊天冒烟均通过。

既有账号库的七步真机走查仍未执行：该库缺工作空间元数据列，用户尚未确认已备份并重建。本报告不把隔离账号运行时证据冒充既有账号库证据，也不声明 Windows 端已验收。

## 证据分级

| 等级 | 本报告含义 |
|---|---|
| 单测 | Vitest／pytest／类型检查／静态守护 |
| 预览桩 Chromium | 真实页面代码、真实浏览器布局与交互，数据由预览桩提供 |
| 真实 Electron＋真实内核 | 真实窗口、preload、IPC、内核和官方事件流；模型上游为本地仿真 OpenAI 兼容服务 |
| 未验证 | 前置条件不满足或需要外部环境，未执行 |

## 自动门禁

| 命令 | 结果 |
|---|---|
| `pnpm typecheck`（客户端） | 通过 |
| `pnpm test`（客户端） | 81 个文件、410 个用例全部通过 |
| `uv run --offline pytest tests/test_official_stream_frames.py -q` | 1 个真实内核帧看守通过 |
| `make guardrails` | 禁用词、文档链接、依赖方向、内核预算、客户端退役门全部通过 |
| `git diff --check` | 通过 |
| `make client-ui-audit` | 21 条路由亮暗审计通过 |
| `pnpm smoke:kernel` | `SMOKE_PASS agentscope=2.0.12` |
| `pnpm smoke:chat` | `SMOKE_PASS chat tool=true final=true`，窗口无控制台错误 |

内核产品层保持 9,649／9,650 行，本轮未修改内核产品代码。

## 任务收口

| 任务 | 主要交付 | 最高证据 |
|---|---|---|
| T0 | 设计与需求正文回写；US-CLI-87／88／89；软件契约与术语登记 | 单测＋文档门 |
| T1 | 官方能力核实；XMarkdown／Conversations／Listy／AgentScope 事件与块类型核对 | 真实内核＋真实 Electron |
| T2 | 共享归一事件、扁平 IPC、真实帧夹具、两级错误边界 | 真实 Electron＋真实内核 |
| T3 | 草稿发送状态机、顶层会话标识、绑定失败只补绑 | 真实 Electron＋真实内核 |
| T4 | 三级查询键、账号缓存清理、查询三态组件 | 单测 |
| T5 | 枚举／错误码／日期／密码规则文案单源 | 单测＋退役门 |
| T6 | 状态文字色、字号圆角阶梯、实色头像、滚动条与死样式清理 | 预览桩 Chromium＋单测 |
| T7 | DangerButton／DataList／CardGrid／PageHeader／DetailDrawer | 单测＋组件守护 |
| T8 | 外壳在位判定、迁移条删除、404 与恢复失败页 | 单测＋预览桩 Chromium |
| T9 | 32px 会话行、12px 左内边距、状态点、会话详情浮窗 | 预览桩 Chromium 实测＋单测 |
| T10 | 历史／流共用块模型、工具块合并、提示块、旧归约器退役 | 真实 Electron＋真实内核＋单测 |
| T11 | 标题栏真实空间、输入区、模型 pill、自动滚动与上翻保持 | 真实 Electron＋预览桩 Chromium＋单测 |
| T12 | 用量／套餐双页签、真实余额与批次、分页、价格与精算器 | 预览桩 Chromium＋单测 |
| T13 | 单表模型偏好、AntD Select／Slider、预设与保存条 | 预览桩 Chromium＋单测 |
| T14 | 工作空间默认项、脏态确认、文件夹与记忆维护 | 预览桩 Chromium＋单测 |
| T15 | 更新状态、数据与迁移入口、统一窄容器 | 预览桩 Chromium＋单测 |
| T16 | 能力市场搜索、逐卡状态、详情抽屉、危险确认 | 预览桩 Chromium＋单测 |
| T17 | 知识库状态、文档抽屉、拖入导入、重建费用确认 | 预览桩 Chromium＋单测 |
| T18 | 组织模型交集、角色状态文案、额度与退出确认 | 预览桩 Chromium＋单测 |
| T19 | 单一登录方式、找回两步、邀请注册、密码规则共用 | 预览桩 Chromium＋单测 |
| T20 | 组件／文案／样式／查询零基线守护与退役门 | 单测＋`make guardrails` |
| T21 | 预览桩、路由对账、亮暗截图、几何／滚动／浮层／控制台审计 | 预览桩 Chromium |
| T22 | 真实内核冒烟与隔离账号 Electron 聊天冒烟 | 真实 Electron＋真实内核 |
| T23 | 验证报告、文档导航、计划收口与最终门禁 | 文档门＋`make check` |

## 关键修复证据

### 工具调用帧不再白屏

- `src/shared/chat-events.ts` 是事件类型与归一函数唯一声明，归一结果不带 `raw`。
- 主进程只发送 `{ sessionKey, event }`，工具帧使用官方字段 `tool_call_id`、`tool_call_name`、`state`。
- `test_official_stream_frames.py` 用真实内核＋仿真上游产出 17 帧，包括工具调用、工具结果、思考与第二轮模型调用。
- 隔离 Electron 冒烟中，窗口真实显示 `Read` 工具块和最终文本，未触发根级或主卡级错误边界。

### 草稿首发建立真实会话

- `chat:send` 顶层返回 `session_id`、`agent_id`、`bind_status`，渲染层不再依赖官方响应中不存在的 `agent_id`。
- 同一 `draftId` 只创建一次会话；绑定失败重试只补绑定。
- `pnpm smoke:chat` 从新会话输入框发送，经真实 preload／IPC 建会话、开轮、绑定默认空间并渲染回复。

### 查询与缓存隔离

- 生产源码直取 `useQuery` 计数为 0，远程资源统一在 `queries/`。
- 查询键分为 account／device／public 三级；登出或换号取消并移除账号级缓存。
- 侧栏接口 503 进入失败态，不伪装空列表；知识库未选库时不发文档查询。

### 界面质量

- 未标注静态内联样式为 0；组件弃用属性、直接危险按钮、原生模型控件、旧查询键与旧页面引用均为 0。
- 对比度审计覆盖全部可见文本、标签、浮层与弹窗；修复了 AntD 半透明派生次要文字、状态标签预设色和认证页暗轴渐变。
- 会话行实测高 32、左内边距 12；按钮 24／32／36 三档均有实测样本。
- `Bubble.List` 承接会话滚动，初始停在最新消息底部，上翻后保持位置。

## 归档证据

- 亮暗路由截图与 DOM 审计：[assets/client-ui-systematic-remediation-2026-11/dom-audit.json](assets/client-ui-systematic-remediation-2026-11/dom-audit.json)
- 真实 Electron 聊天截图：[assets/client-ui-systematic-remediation-2026-11/electron-chat-smoke.png](assets/client-ui-systematic-remediation-2026-11/electron-chat-smoke.png)
- 真实 Electron 聊天判定：[assets/client-ui-systematic-remediation-2026-11/electron-chat-smoke.json](assets/client-ui-systematic-remediation-2026-11/electron-chat-smoke.json)

## 未验证与阻断

| 项目 | 状态 | 原因 |
|---|---|---|
| 既有账号库登录→草稿→回复→打断→切模型→登出换号七步 | 未验证 | 既有账号库缺工作空间元数据列，未获备份／重建确认 |
| 既有账号库历史消息原文样本导出 | 未验证 | 同上；本轮使用真实内核帧与隔离账号运行时验证 |
| Windows 端真机走查 | 未验证 | 本轮环境为 macOS，按计划保留既有阻断 |
| 工具确认允许／拒绝与计费轮生命周期 | 移交 | 官方内核有确认事件，但产品恢复链与轮次生命周期需独立设计 |
| 轮次消耗归因 | 移交 | 当前界面只展示真实账本明细，不伪造模型聚合 |
| 知识库导入／删文档／重建重复建档 | 移交 | 需内核管线整改；本轮仅修界面并如实提示运行时嵌入不可用 |
| 专家会话装配与授权引导 | 移交 | 内核没有专家会话装配，客户端没有完整授权引导界面 |
| 服务端市场搜索 | 移交 | 当前搜索为已返回列表的本地过滤 |
| 更新下载百分比 | 移交 | 官方更新接口未提供进度字段 |

## 复跑

```bash
make guardrails
make client-ui-audit
cd uwork-client/frontend
pnpm typecheck
pnpm test
pnpm smoke:kernel
pnpm smoke:chat
cd ../backend
uv run --offline pytest tests/test_official_stream_frames.py -q
```

最终全仓门禁以 `make check` 的输出为准。
