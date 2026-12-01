# 修复报告：聊天窗口第五轮反馈实施（2026-12）

仓库 `uwork`；分支 `feat/chat-window-feedback-round5-2026-12`（基线 main=`ee456f3`），worktree `uwork-chat-feedback-round5-2026-12`。实施真源＝`docs/plans/chat-window-feedback-round5-2026-12.md`（基线副本含「实施前审核」节，随 T0 提交）；执行模式＝单代理无人值守（T0→T6 串行，红测先行）。

## 1. 提交清单（hash＋切片）

| 提交 | 切片 | 内容 |
|---|---|---|
| `c1fee16` | docs(design) T0 | 计划基线副本（含实施前审核节）＋三设计文档登记（chat-window §4/§5.1/§5.3/§5.4/§7.2/§8.1/§10.6/§13.3/§13.5/§17；swd §2.7/§8.14/§11.6；glossary「净执行时长」「文本视图」） |
| `25b0007` | feat(kernel) T1 | 附件投影裸 id 契约（`user_message` 显式映射）＋`attachment_extract.py` 官方解析器文本视图＋工具说明/schema/系统提示 bridging＋e2e 契约适配 |
| `7ff49ff` | fix(kernel) T1 | 账号 DB hard deny（platform/engine 含 -wal/-shm）＋Bash 子串 deny＋allow 不可覆盖红测 |
| `4a3985b` | feat(kernel) T2 | `user_version=2` 迁移（worked_ms/segment_started_at）＋`round_timing.py`（on_reply 洋葱净计时）＋pending store 计时写＋轮读/快照投影 |
| `ffec69c` | feat(kernel) T3 | AskUser 问答原子回投（`answer` 编排＋`POST /v1/chat/{session_id}/answer`）＋`client_builtin_tools=["AskUser"]` 全量启用＋哨兵 N09 |
| `1397f8e` | feat(client) T4 | 用户气泡附件卡行＋正文 160px 限高弹窗＋发送框 Sender header 化（FileCard.List）＋执行链 320px 限高＋纯卡点击预览 |
| `83d4864` | feat(client) T5 | main 投影 AskUser 安全载荷（asks 白名单）＋ask 块投影＋`chat:answer` IPC 桥 |
| `7d8d990` | feat(client) T5 | AskUserCard（发送框位置整包提交）＋问答入链行＋组头净执行时长（1s tick）＋全链接线 |
| `f07949b` | feat(kernel) T6 | `app.py` 首位装配 round_timing＋ADR-004 预算门拆分（chat_hitl_rules/official_messages/attachment_store 助手统一）＋设计回写微修 |
| `efa7cf1` | feat(client) T6 | 快照恢复计时基线消费（roundTiming 提取，轮读权威值覆盖） |
| `7af3eab` | docs(report) T6 | 实施报告（门禁/基线归因/待验收/歧义留痕） |
| `aecb8b7` | fix(kernel) 收尾 | 计时遥测写与 billing 建行时序解耦（段起点逐事件重试＋行缺失静默 no-op；全量复验抓到的真回归，见 §4.1） |

## 2. 门与真实退出码

| 门 | 结果 |
|---|---|
| 内核 `uv run pytest -q`（隔离 UWORK_DATA_ROOT tmp 库） | 拆分前全量 700 passed；装配后复验抓到计时装配回归（§4.1）→修复（aecb8b7）；修复域定向 117 过＋原 18 失败用例真栈重跑 28 passed（唯一 error＝calibration 批跑 Spring 冷启动时序，基线裸树与我树单跑均 20s 过）；最终全量隔离终值见 §2.1 |
| **§2.1 最终全量隔离（修复后终值）** | **708 passed / 1 failed**——唯一失败＝`test_official_stream_frames`（§3 基线既有红，裸树 ee456f3 同红）；计时装配回归清零，哨兵 42 项全过 |
| `uv run ruff check .` | 0（All checks passed） |
| `uv run mypy` | 0（78 文件） |
| `make kernel-test` / `make kernel-lint` | 过（含 GUARDRAIL-16 预算门：单文件最大 400/400） |
| 前端 `pnpm typecheck` | 0 |
| `pnpm test` | **113 文件 / 819 passed / 0 failed** |
| `make client-check` | 过（113/819） |
| `make guardrails` | terms 0 命中；dep-direction 0；预算门 0（单文件最大 400/400）；client-retirement 0；**doc-links 65 条红＝基线既有**（见 §3；make 在 doc-links 项即止，14/16/退役门单项复跑全绿） |
| `pnpm smoke:chat` | **跳过（§5 剔除项）**：需真实 dev 应用与模型渠道，无人值守环境不启动；已列待验收 |

## 3. 基线红归因（在案不修）

- **doc-links 65 条断链**：全部为 `docs/reports/*.md -> assets/**`（报告引用的走查产物文件按纪律不入库）。任务书计 63 条为旧计数；本轮在基线裸树 `/tmp/r5-baseline-probe`（ee456f3）实测同为 **65** 条，与工作树完全一致——非本轮引入。
- **环境性失败 9 项**（sentinel N03/N05/N06/N07、runtime_auth×2、official_skeleton、round_recovery、stream_frames、e2e interrupt_round）：conftest `official_app` 等夹具经 `runtime_paths` 触及真实 `~/.uwork-dev`，本机该库缺 `business_space.icon/color` 列触发 `LOCAL_SCHEMA_INCOMPATIBLE` 守卫。隔离 `UWORK_DATA_ROOT` 后全部通过；基线裸树无隔离复跑同样失败——既有问题，与本轮零关联。真机库迁移列入待验收（§5）。
- `test_official_stream_frames`：基线裸树同红（夹具与内核行为漂移），非本轮。

## 4. 裁定落地与实现要点

- **附件投影单口径**：模型侧文本行 `[附件] {name}（attachment_id=<裸id>，<mime>，<size> 字节）`；块 ID 保留 `attref_<id>`；ref 经构造期显式映射写入（废文本键查找，四处全改：chat_send/_fill_refs、chat_edit_recover/send_new/fill_refs）；工具带 `attref_` 前缀入参＝ERROR＋裸 ID 指引，无剥离兼容。
- **文本视图**：office 家族（PDF/Word/Excel/PPT，Word `include_image=False`）经官方 `agentscope.rag` 解析器建视图，`range` 作用于视图字节；Text 族裁定为「纯文本＝原文 UTF-8（现行为）」落原始字节路径（官方 TextParser 对纯文本原样返回已取证，两者同文），UTF-8 解码错误文案维持现行为；`metadata.text_size`；`data` 仍原始字节；全量解析每次调用执行不缓存。
- **账号 DB hard deny**：`accounts/*/platform.db*`、`engine.db*` 入 `data_root_deny_patterns`；Bash 子串 deny `platform.db`/`engine.db`；`policy_version` 随材料变化自动失效既有 grant（设计内）。Read/Grep/Write/Edit/Glob/Bash 全工具红测＋allow 不可覆盖红测。
- **净执行时长**：`business_pending_reply` 增 `worked_ms`/`segment_started_at`（v2 单事务迁移，幂等补列）；`RoundTimingMiddleware` on_reply 洋葱——REPLY_START 取 reply_id（billing 同源）＋`begin_segment` 墙钟段起点，`try/finally` 出口累加（parked/异常/取消路径同累加；无 REPLY_START 零写入）；计时写不递增 local_version（遥测量非 CAS 态）；`app.py` 首位装配（outermost 包住全链）。组头显示规则：<60s「已工作不足 1 分钟」、≥60s 向下取整；运行中本地 1s tick＝基线＋当前段；终态定格＝轮读/快照权威值。
- **AskUser 全链**：内核 `send_chat` 统一携 `client_builtin_tools=["AskUser"]`（send/resume/answer 三入口单机制；哨兵 N09 锁官方字段＋装配分支＋产品常量）；`answer` 编排复用 resume 形制（per-session 锁→官方快照→整包校验 ID＋question 集合→云端准入同源→`ExternalExecutionResultEvent`（metadata 满足官方 `AskUserMetadata`）→`transition(RESUMED)`→失败重读分类）；体态六态同 resume、HTTP 恒 200。main 投影 `chat_awaiting_external` 携显式白名单 asks（question/header/context/options{label,description}/multi_select；preview 不进 renderer）；非 AskUser external 维持仅 reply_id。renderer：AskBlock（pending/answered）＋归并/快照/历史三路接线；问答行「问答 · 首问 header · 等待回答/已回答」入执行链；AskUserCard 占发送框位置（同权限卡形制），单选/多选勾选＋Other 自由文本＋整包一次提交＋submitting 防重＋失败回退 pending。
- **T4 展示**：附件卡行在正文上方（用户/AI 两路可达，纯卡点击走 preview 桥）；用户正文 >160 字符限高截断＋「查看详情」受控 Modal（全文走 markdownConfig 安全配置，footer 关闭）；发送框附件经官方 `Sender.header` 槽（textarea 上方，DOM 序红测）＋`FileCard.List`（removable=!busy、卡右上角移除 icon、stale/denied 警示走 description）；外置「移除」按钮行与 `.uw-attachment-composer-actions`/`.uw-composer-attachments` 废除；`.uw-step-rows` 320px 限高（组头常驻）。
- **ADR-004 预算门拆分（T6）**：装配后 chat_hitl(675)/chat_send(402)/official_client(407) 超限，按单一机制拆分：`chat_hitl_rules.py`（校验/分类/事件构造纯函数＋载荷模型，chat_hitl 留编排并 re-export 保持 import 面）、`official_messages.py`（附件投影构造）、`attachment_store.attachment_meta_of`/`fill_refs_by_block_ids`（send 与 edit_resend 共用，去双副本）；拆分后单文件最大 400/400，内核 700 全绿＋ruff/mypy 0。

### 4.1 收尾复验抓到的真回归与机制层修复（aecb8b7）

T6 装配后的全量复验暴露：`RoundTimingMiddleware` 在 billing 于 REPLY_START **之后**才建 pending 行的时序下，`begin_segment` 行不存在时抛 `PendingReplyStateError` 直接炸掉整轮生成器——真栈 18 用例全红（e2e×10/interrupt×2/byok/l1b/l5×2/calibration），而单测全绿（夹具预建行掩盖了生产时序）。修复＝单一机制不打补丁：计时写定义为遥测量（行缺失/已 terminal 静默 no-op，finally 不得掩盖原异常）＋段起点逐事件重试直至行落库。修复域定向 117 过；原失败用例真栈重跑 28 passed；calibration 唯一 error 经基线裸树（20s 过）与我树单跑（20s 过）双对照归因为批跑时 Spring 冷启动时序，非代码回归。教训已入 ledger R-36。

## 5. 待验收清单（真机走查，用户执行）

1. **真机账号库迁移**（T2 v2）：完全退出 dev 应用（Cmd+Q）→ `cp -R ~/.uwork-dev ~/.uwork-dev-backup-$(date +%Y%m%d)` 并登记 SHA-256 → 重启 dev 应用（`ensure_chat_schema` 自动迁 v2）→ 核对轮读组头时长显示。迁移完成前，本机 `make kernel-test`（无数据根隔离）恒红约 10 项（夹具触真实 `~/.uwork-dev`），属 §3 环境性既有红。
2. **完全重启归因（项 2 滚动）**：Cmd+Q 后重启→DevTools 核 `.ant-bubble-list-scroll-box` computed `scrollbar-width` 与截图深色条归属；复现流式贴底/触顶分页/topAligned 切换跳变；证实旧码则零改动登记（本轮未动滚动代码，未魔改官方贴底 hook）。**代码侧静态核对已完成（无覆盖缺口）**：`recipes.css` 全局无层规则 `* { scrollbar-width: none }`＋`::-webkit-scrollbar{width/height:0}` 按 cascade 层序恒胜官方 `@layer antdx`，已覆盖新增 `.uw-step-rows` 320px 滚动区（滚动条隐藏、滚动可用），无需补选择器。
3. **附件域目检**：用户气泡附件卡行位置（正文上方）与点击预览；用户长消息 160px 截断＋查看详情弹窗；发送框文件卡在输入框上方、卡右上角移除、无外置移除按钮；执行链 320px 限高滚动。
4. **AskUser 问答闭环**（真实内核）：触发模型 AskUser→卡面占发送框位置→单选/多选/Other 作答→整包提交→执行链「问答 · … · 已回答」行→轮继续。
5. **组头计时目检**：运行中「· 已工作 N 分钟」1s 递增（挂起等待不计）；终态定格；<60s 文案。
6. `pnpm smoke:chat`（真实模型渠道可达时）。

## 6. 实施留痕与歧义处置（计划未覆盖处）

- **计划「§4 路由表」**（审核节已记）：answer 路由落 swd §8.14＋chat-window 设计 §4 两处（聊天域唯一登记处口径）。
- **哨兵 N03 已占用**：新哨兵用 N09，计数 41→42。
- **Text 族解析器路由**：裁定「Text/PDF/Word/Excel/PPT 全量桥接」与「纯文本＝原文（现行为）」并存——office 四款走解析器视图，Text 族走原文路径（官方 TextParser 对纯文本原样返回已取证，两者同文）；已在 `attachment_extract.py` 模块口径与设计 §13.5 登记一致。
- **本地 run_state 不增外部等待值**：RunState 值域未含 awaiting_external_result（登记值域不改），answer 判定以官方 status 为准（与 resume 判定同源），本地保持 running→resumed 迁移。
- **快照恢复同消费**：`useActiveChat` 新增 `roundTiming`（快照 current_round 提取），轮读权威值按 reply 覆盖——终态轮不轮询，快照是终态时长的唯一来源。
- **e2e 契约适配**：`test_e2e_chat_redesign` 附件用例随投影契约改断言（旧文本键断言基线过、本轮必红，属受影响测试非域外改动）。
- **App.test.tsx 桥桩**：preload chat 桥新增 answer 必选成员，测试桩补形（类型连带）。
- **chat:answer IPC handler 无独立薄层测试**：镜像 chat:resume 同构（载荷校验＋kernelFetch 代理），内核 answer 服务与 renderer 桥已测；登记为薄层覆盖缺口，随后续走查验证。

## 7. 工作树终态

见收尾 git status 快照（ledger 同步登记）；本报告提交后工作树应仅剩 ledger 侧（仓外）与本报告文件（已提交）。
