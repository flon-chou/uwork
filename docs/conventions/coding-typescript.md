# TypeScript 编码规约（uwork-client/frontend · uwork-console）

> 铁律入口见根 AGENTS.md；界面规格真源＝design/client-ui.md 与 design/console-ui.md（两包 token 不共用）。

## 语言与构建

- TypeScript strict＋`tsc --noEmit`；target ES2023、moduleResolution bundler。
- 两包各自 pnpm 依赖与构建，不共享包；客户端 electron-vite 三层（src/main 主进程／src/preload 桥接／src/renderer 渲染层），控制台 Vite＋React＋Ant Design。
- 渲染层禁导入 electron，一切系统能力经 preload 白名单 API（GUARDRAIL-14 扫描）；main 不直读本地库、不直调云端计费，内核产品面是唯一数据入口。

## 组件与主题

- 官方组件优先：AntD v6／Ant Design X（Bubble/Sender/XMarkdown 等）直接装配，不自研平行渲染路径；XCard 仅探针。
- 组件零色值字面量、零 isDark 分支，一律语义 token；材质差异只留给 blur/投影，底色与边框同源实色。
- 反馈走 `App.useApp()` hook 吃主题 context；禁静态 `message`/`Modal.confirm`（不吃主题）。
- 交互态取色：面级品牌淡染、控件级中性染；侧栏导航加彩不压灰。

## 状态与数据

- 每类持久状态一个命名所有者、一个明显写入方；不建第二 store／第二 Provider／第二 SSE parser（聊天单活动槽先例）。
- 接口类型自持（ADR-022 无契约层），直调真实后端；不手搓平行 mock 契约夹具。
- 截断披露＝视觉边界＋全文可达：限高/line-clamp 必须配全文入口，禁字节级丢数据。

## 运行日志

（口径真源＝software-design/observability.md §12，本节只写执行细则）

- 主进程经自建单文件 logger 模块（不引第三方日志库）写唯一文件 `logsDir()/main.log`（5MB×3 轮转，路径取 `src/main/paths.ts` 生成物，**禁自拼 `logs` 子路径**，GUARDRAIL-05）；行格式同内核端侧行（§12.5/§12.8/§12.10）；`formatScalar` 只接受 string/number/boolean，其余回落 `null`（不 `String()`）。
- 装配在 `app.whenReady` 之前；挂 `uncaughtException`/`unhandledRejection`/`render-process-gone`/`child-process-gone`；崩溃转储经 `crashReporter` 落数据根 `crash/`（`uploadToServer: false`）；`console-message` 仅开发态转 stderr，不落 `main.log`（§12.5）。内核异常退出写单文件 `logs/kernel-exit.log`（覆盖单份：时间、`account_key`、退出码/信号、stderr 字节数与 SHA-256 摘要，不落原文）；主进程不做日志/崩溃目录清理，`crash/` 7 天/100MB 清理由内核后台线程执行（§12.10）。
- 渲染层不写文件、不持 `trace_id`：`AppErrorBoundary.componentDidCatch`、`window error`、`unhandledrejection` 经 preload `diagnostics` 单方法 IPC 上报，字段白名单＝错误名、栈首帧、路由模板；不记 `error.message`、整段栈或 console 文本（§12.5/§12.9）。
- 主进程为出站调用入口边界：对内核与云端的每次调用生成 `trace_id` 并带 `X-UWork-Trace-Id`（下游沿用，内核/云端入口采信校验）；级别开关 `UWORK_LOG_LEVEL` 由主进程解析并透传内核（§12.3.2/§12.7）。
- 控制台包不产运行日志：无采集、无上报，错误展示以响应体 `trace_id` 为锚点（§12.5 末）。

## 测试

- vitest＋Testing Library；断言消费者行为与真实构建/运行时契约，不镜像源码字面量。
- 默认不新增页面级测试；显式 TDD 任务写定向测试，小 UI 迭代不反复跑全量。