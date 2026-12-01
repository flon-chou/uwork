# 聊天窗口第五轮反馈实施计划（2026-12-01）

仓库 `/Users/flonchou/Code/GitCode/uwork`，基线 main=`ee456f3`。分支 `feat/chat-window-feedback-round5-2026-12`，worktree `uwork-chat-feedback-round5-2026-12`。文档与代码注释一律中文；Conventional Commits（首行 ≤100 字符）。本副本为 worktree 基线副本（2026-12-01 单代理无人值守执行），主区后续修订不追改本副本。

## 实施前审核（2026-12-01，单代理统筹轮执行前复核）

对 ee456f3 树逐项复核计划锚点、裁定一致性与红测落点，结论如下：

**锚点核实（全部与代码事实一致）**：
- 内核：`official_client.py:306` `attref_` 文本投影、`attachment_store.py:143` `secrets.token_hex(12)` 裸 hex 主键、`attachment_tool.py:121` `service.get` 精确等值、`chat_send.py:225-236` 文本键 blocks 映射＋add_ref、`chat_edit_recover.py:141/199` 两处 `attref_` 查找、`kb_import.py:213-221` LOCAL_PARSERS 按 `supported_media_types` 路由、`path_policy.py:59/64` BASH_SUBSTRING_DENY/data_root_deny_patterns、`db.py` ensure_chat_schema 单事务迁移门（`_CHAT_SCHEMA_VERSION`）、`schema/local_schema.sql:127` business_pending_reply 表、`pending_reply_store.py:22/38` _PENDING_COLUMNS/PendingReplyRecord、`chat_round_read.py` 三形状（_local/_syncing/_cloud）、`chat_hitl.py` `_confirm_event`/`_classify_after_failure`/`_acquire_running`/`HitlResumeResult`、`chat_router.py:259` resume 路由、`app.py:193` extra_agent_middlewares（billing→附件→空间→偏好→守卫→RAG）。
- 前端：`ChatView.tsx:53` attachmentActions 形参、`Blocks.tsx:83` 附件分支 `attachmentActions !== undefined` 门（否则落 UnsupportedBlockView）、`AttachmentList.tsx:34` 官方 Attachments 硬编码 `disabled`、`chat.css:393` `.uw-step-rows` 无限高、`chat.css:321` `.uw-attachment-composer-actions`（见漂移 2）、`ChatComposer.tsx:94/108` Sender 无 header 槽＋外置 ComposerAttachments、main 投影 `chat-event-projection.ts:314` REQUIRE_EXTERNAL_EXECUTION 白名单（现仅 USER_CONFIRM_RESULT 有载荷挑选先例）、`chat-snapshot.ts:143` callStateOf（asking→pending）、preload `chat:*` 桥、`Chat.tsx:77` resumeOutcomeOf／`:273` applyRoundSummary／`:550` revertSubmittedToPending、`model.ts:76` RoundSummary/`:124` CHAIN_KINDS（thinking/tool/permission）。
- 官方符号面（钉版 2.0.12 实测）：`ChatRequest.client_builtin_tools`（`app/_router/_schema/_chat.py:40`，max_length=1，类型 `ClientBuiltinToolName`）、`AskUser`（`tool/_builtin/_ask_user.py`：`AskUserParams.questions{question,header≤12,context,options{label,description,preview},multi_select}`、`AskUserAnswer{question,selected,other}`、`AskUserMetadata{answers}`、`is_external_tool=True`、`check_permissions` 恒 ALLOW）、`ExternalExecutionResultEvent.execution_results: List[ToolResultBlock]`、`on_system_prompt`/`on_reply` middleware 面。

**锚点漂移（非阻断，就地按实际处置）**：
1. 计划 T0.2「software-design.md §4 路由表」——swd §4 实为专家团域；聊天域端点唯一登记处＝§8.14（其头部自述＋聊天窗口设计 §4 表）。answer 路由登记落 **swd §8.14 ＋ chat-window 设计 §4** 两处，口径同 resume 体态六态。
2. 计划 T4 Step 4「删 `.uw-attachment-composer-actions`」——该类在 `chat.css:321`（非 chat-composer.css）；T4 文件域本含 chat.css，落点按实际位置。
3. 计划 T3 Step 1「哨兵增 N03」——N03 已被占用（`test_n03_chat_queue_endpoints`）；新增项改用下一个空号 **N09**（ChatRequest.client_builtin_tools 字段＋AskUser 装配分支源码断言），`test_sentinel_registry_count` 计数同步 41→42。

**其余审核结论**：
- 红测落点完备（T1~T5 各域测试文件均存在，红测可先行）；`attachments.test.tsx`/`ChatView.test.tsx`/`ChatPage.test.tsx`/`rounds.test.ts`/`chat-event-projection.test.ts`/`chat-snapshot.test.ts`/`provider.test.ts` 均在 `src/**/__tests__/`。
- T2 Step 5 真机迁移安全项与 §5 剔除口径一致：本轮仅 tmp 库测试迁移，`~/.uwork-dev` 不触碰，备份＋SHA-256 列入待验收清单。
- 裁定与设计真源无矛盾；官方能力全部有现成机制（AskUser/解析器/Sender header/FileCard.List/on_system_prompt/on_reply），无自研平行实现需求。
- 阻断发现：无。全部任务照常执行。

## 背景与七项反馈

1. 每轮执行链要有限高，超出则滚动。
2. 聊天窗口滚动不要滚动条，滚动效果要丝滑。
3. 上传文档要显示在聊天记录用户气泡里（卡行在正文上方）；用户消息正文限高、超出隐藏、点击弹窗看详情。
4. 发送框附件样式：文件卡在输入框上方、紧凑、移除按钮＝卡右上角 icon。
5. LLM 读附件一开始失败（「附件不存在或对当前账号不可见」），内置工具装配与文档读取能力要修。
6. 执行链组头补「已工作 N 分钟」（净执行时长，挂起等待不计——用户 2026-12-01 裁定）。
7. 落地官方 AskUser 问答能力（产品当前未启用）。

另立安全项：模型经 Bash `sqlite3 platform.db` dump 附件表＋Read 直读原文件，完整旁路附件可见性门（engine.db 实证）；账号 DB 不在 hard deny 清单。

## 根因结论（取证在案，实施勿重复调研）

- 项 1：`chat.css` `.uw-step-rows` 无 max-height/overflow；官方 Bubble 无限高 prop（2.10.0 实测）。
- 项 2：全局 `recipes.css` 无层规则按 cascade layers 恒胜官方 `@layer antdx` thin 滚动条，聊天区理论已隐藏；截图深色滚动条与取证矛盾，先完全重启 dev 应用实测归因。官方内容增长贴底＝`instant`（`useCompatibleScroll.js`），手动滚动＝浏览器默认；可疑跳变源＝`uw-chat-list-top` 条件类切换与触顶分页锚定。
- 项 3：`attachmentActions` 在 `ChatView.tsx:53` 是死 prop；`Blocks.tsx:83` 附件分支未传 actions 落空到 UnsupportedBlockView（hint undefined）→空白占位；`MessageAttachmentList` 生产渲染树不可达。
- 项 4：`AttachmentList.tsx:34` 给官方 `Attachments` 硬编码 `disabled` → 官方 `removable:false`（`FileList/index.js:142`）→外置「移除」文字按钮；卡片行在 textarea 下方撑壳。
- 项 5：投影只把 `attref_<id>` 字符串写进模型上下文（`official_client.py:306`），附件表主键裸 hex（`attachment_store.py:143`），`attachment_tool.py:121` 精确等值匹配 → 必然落空；engine.db 历史 3/3 调用带前缀零成功；工具说明/系统提示零 bridging。账号/owner 作用域已排除。docx 走官方 `Read` 返 U+FFFD 乱码、走 `read_attachment text` 报 UTF-8 错；官方解析能力在 `agentscope.rag`（python-docx/pypdf 已装，`kb_import.py` 已用同款）。
- 项 6：官方 Msg/block/event 仅 naive 墙钟 `created_at/finished_at`，无单调时钟/duration；parked 轮不发 REPLY_END。净执行时长＝Σ 每次 reply invocation 时长（挂起间隔天然在 invocation 之外），内核 `on_reply` middleware monotonic 自记。
- 项 7：官方 `AskUser` 内置 external tool＋中断/恢复闭环完整；app 层开关 `client_builtin_tools=["AskUser"]`（`ChatRequest` max_length=1）；内核 `send_chat` 未传该字段。权限回投与 external 回投官方共用 `POST /chat/`（input 多态），内核差异仅在构造的事件类型。

## 已裁定口径（真源＝设计登记，冲突先改登记再实现）

- 附件投影单口径：模型侧文本＝`[附件] {name}（attachment_id={裸id}，{mime}，{size} 字节）`；块 ID 保留 `attref_<id>`（UI 真源＝ref 表按块 ID 关联，不受文本变化影响）；**工具不做前缀剥离兼容**，带前缀入参＝边界错误＋指引文案。
- `read_attachment` text 视图：office/文本 mime 桥接官方解析器（Text/PDF/Word/Excel/PPT 全量——用户 2026-12-01 裁定）；`range` 作用于**文本视图** UTF-8 字节（office＝解析后文本，纯文本＝原文）；`metadata` 增 `text_size`；`data` 动作 range 仍作用于原始文件字节；1 MiB 单次上限不变；OCR 维持延后裁定。
- 计时＝净执行时长；`business_pending_reply` 增 `worked_ms`/`segment_started_at` 两列（`user_version=2` 迁移段）。
- 账号 DB hard deny：`accounts/*/platform.db*`、`accounts/*/engine.db*`（含 -wal/-shm）＋Bash 子串 deny `platform.db`/`engine.db`；`policy_version` 随之变化、既有 grant 失效属设计内。
- AskUser 全量启用（send/resume/answer 统一带 `client_builtin_tools=["AskUser"]`）；问答卡入链＋发送框位置卡面（同权限卡形制）；整包一次回投。
- 限高校准值：执行链行区 320px（与围栏代码同档）、用户正文 160px；实施走查后可校准，常量登记设计 §17。

## T0 设计登记（先登记再实现，统筹轮）

1. `docs/design/chat-window-redesign-2026-11.md`：
   - §5.1/§8.1：附件投影契约（裸 id 结构行；send 期 ref 关联改显式 block_id 映射，废文本键）。
   - §13.3：hard deny 增账号 DB 两条＋Bash 子串；§13.5：text 视图语义/解析器桥接/`text_size`/工具说明与系统提示 bridging。
   - §5.3/§17：执行链行区限高 320px；组头「已工作 N 分钟」净执行口径与显示规则（<60s＝「已工作不足 1 分钟」，≥60s 向下取整分钟；运行中本地 1s tick＝内核基线＋当前段起点，终态定格）。
   - §7.2：`business_pending_reply` 增列登记；§5.4：`chat_awaiting_external` 增 AskUser 安全载荷（tool_call_id＋questions 结构，显式白名单挑选）；§10：answer 回投编排（复用锁/准入/失败分类）；§17：问答卡入链形态（四轮预留登记位兑现）＋用户气泡附件卡行/正文限高弹窗＋发送框 header 化。
2. `docs/design/software-design.md`：§2.7 表增列与 `user_version=2` 迁移登记；§4 路由表 `POST /v1/chat/{session_id}/answer`；§8.14 附件投影契约/text 视图/hard deny；§11.6 `read_attachment` 口径同步。
3. `docs/design/glossary.md`：新术语「文本视图」「净执行时长」登记（先查 A.5 禁用词零命中）。

## T1 内核附件域（泳道 K1：契约＋提取＋安全）

文件域：`official_client.py`、`chat_send.py`、`chat_edit_recover.py`、`attachment_tool.py`、`attachment_policy.py`、`path_policy.py`、新 `attachment_extract.py`；测试 `test_chat_send.py`、`test_attachment_tool.py`、`test_attachment_api.py`、`test_space_policy.py`、`test_sentinel.py`。

Step 1 红测先行：
- `test_chat_send.py`：投影文本含裸 id、不含 `attref_` 前缀；ref `source_block_id` 与消息附件块 ID 一致（编辑重发同口径）。
- `test_attachment_tool.py`：裸 id metadata/text 成功；带 `attref_` 前缀入参＝ERROR＋「传消息附件行给出的裸 ID」指引；docx/pdf 样本 `action=text` 返回解析文本（样本测试内用 python-docx/pypdf 现造，不入库二进制）；`metadata` 含 `text_size`；text 视图 range 分页与 1 MiB 上限守护。
- `test_attachment_api.py`/`test_space_policy.py`：Read/Bash 读账号 `platform.db`/`engine.db` 必 hard deny（allow 规则不可覆盖）。

Step 2 投影契约：
- `official_client.user_message` 改收附件元数据列表、返回 `(message, attachment_block_ids)` 二元组（attachment_id→block_id 显式映射）；文本行格式见裁定口径。`chat_send.py:225-236` 与 `chat_edit_recover.py:141/199` 两调用点同步改，`add_ref` 用显式映射（删 `blocks[f"attref_{id}"]` 文本键）。
- `attachment_tool.py` description/schema：写明裸 id 契约、text 视图语义、先 metadata 后分页。
- `attachment_policy.py` `AttachmentPolicyMiddleware` 增官方 `on_system_prompt`（transformer 签名 `(agent, current_prompt) -> str`）：追加指令式附件用法段（附件行形态/裸 id/先 metadata 后 text 分页/office 直接给解析文本/仅在必要时向用户提问）。

Step 3 解析器桥接：新 `attachment_extract.py`——照 `kb_import.py:213-221` 形制按 `supported_media_types` 路由官方 `LOCAL_PARSERS` 同款实例（工具路径 `WordParser(include_image=False)` 避 base64 噪音）；`Section.content` 为 TextBlock 取 `text` 拼接（`\n\n`），DataBlock 跳过；`attachment_tool.py` `action=text`：可解析 mime→文本视图字节上做 range；纯文本→原文 UTF-8（现行为）；其余二进制→现 UTF-8 报错指引 data。全量解析每次调用执行，不建缓存（小文件成本校准项登记）。

Step 4 安全：`path_policy.py` `data_root_deny_patterns` 增 `str(accounts_root / "*/platform.db*")`、`str(accounts_root / "*/engine.db*")`；`BASH_SUBSTRING_DENY` 增 `"platform.db"`、`"engine.db"`。

门：`cd uwork-client/backend && uv run pytest -q`（隔离根）＋`uv run ruff check .`＋`uv run mypy`；哨兵必跑。

## T2 内核计时（泳道 K2）

文件域：`schema/local_schema.sql`、`db.py`、`pending_reply_store.py`、新 `round_timing.py`、`chat_round_read.py`、`chat_snapshot.py`；测试 `test_db_compat.py`、`test_local_schema.py`、`test_chat_round.py`、新 `test_round_timing.py`、`test_chat_snapshot.py`。**app.py 装配由统筹轮 T6 接线**（泳道交付工厂＋单测）。

Step 1 红测：旧库（`user_version=1`）升级后两列在且默认值正确、新库直建含列；两段 invocation 累加、park 间隔不计、terminal 收口、异常/取消路径累加；轮读/快照形状含 `worked_ms`。

Step 2 迁移：`local_schema.sql` `business_pending_reply` 增 `worked_ms INTEGER NOT NULL DEFAULT 0`、`segment_started_at TEXT`；`db.py` `ensure_chat_schema` 增 `user_version=2` 段（`ALTER TABLE … ADD COLUMN` 两条，单事务；`user_version>=2` 直接返回）。`PendingReplyRecord`/`_PENDING_COLUMNS` 同步。

Step 3 `round_timing.py`：`RoundTimingMiddleware(MiddlewareBase)` `on_reply` 洋葱——流经事件捕 REPLY_START 取 reply_id（与 billing 同源）；入口 `t0=time.monotonic()`＋`begin_segment`（写 `segment_started_at` 墙钟供 live 投影）；`try/finally` 出口 `worked_ms += int((monotonic()-t0)*1000)` 落 store。parked＝generator 结束无 REPLY_END，同样累加；恢复＝新 invocation 同 reply_id 续累加（净执行语义自动成立）。工厂三参形制照 `billing_gate`。

Step 4 投影：`chat_round_read.py` 三形状增 `worked_ms`（running 时附 `segment_started_at`）；`chat_snapshot.py` `_current_round` 增 `worked_ms`/`segment_started_at`。main 白名单与 renderer 组头消费由 F2 接线（同文件域，见 T5 Step 5）。

Step 5 真机迁移安全：对 `~/.uwork-dev` 账号库执行自动迁移前，整目录备份＋SHA-256 登记（迁移非重建，仍按备份纪律）；失败从备份恢复，禁删库。

## T3 AskUser 内核（泳道 K3，official_client 与 K1 同文件→K1 后串行）

文件域：`official_client.py`（send_chat）、`chat_hitl.py`、`chat_router.py`；测试 `test_chat_hitl.py`、`test_sentinel.py`。

Step 1 红测：answer 正常回投（metadata 满足 `AskUserMetadata`）；ID 集合不符整包 conflict；question 文本与官方 input 错位拒；非 AskUser 的 submitted 拒；云端 waiting_admission/unknown 分支；失败重读 applied 分类；哨兵增 N03（`ChatRequest.client_builtin_tools` 字段＋官方 AskUser 装配分支源码断言）。

Step 2 `send_chat` 增 `client_builtin_tools` 字段，产品常量 `["AskUser"]` 统一带（send/resume/answer 三入口一致；官方 resume 唤醒路径同样消费该字段）。

Step 3 `chat_hitl.py`：
- `AskUserAnswerInput(extra="forbid")`：`tool_call_id`、`answers: list[{question, selected: list[str], other: str|None}]`；`AnswerCommand{agent_id, reply_id, answers}`。
- `ChatHitlService.answer()`：per-session 锁→status/history 全量→收集尾部 `state=submitted` 且 `name=="AskUser"` 的 tool_calls→整包校验 ID 集合＋question 集合与官方 `AskUserParams` 一致→云端准入（复用 `_acquire_running`）→构造事件→`send_chat`→`transition(RESUMED)`；失败分类复用 `_classify_after_failure` 形制（applied 证据＝call finished＋同 id 终态 result）。
- 事件构造骨架（官方字段已核：`execution_results`，非 external_execution_results）：

```python
results = [
    ToolResultBlock(
        id=call_id,
        name="AskUser",
        output=_answer_text(answers),
        state=ToolResultState.SUCCESS,
        metadata={"answers": [a.model_dump() for a in answers]},
    )
    for call_id, answers in decided.items()
]
event = ExternalExecutionResultEvent(
    reply_id=reply_id, execution_results=results
).model_dump(mode="json")
```

Step 4 `chat_router.py`：`POST /v1/chat/{session_id}/answer`（`_parse` 422；HTTP 恒 200 体态六态同 resume）。

## T4 前端展示（泳道 F1，renderer）

文件域：`ChatComposer.tsx`、`AttachmentList.tsx`、`blocks/Blocks.tsx`、`ChatView.tsx`、`chat.css`、`chat-composer.css`；测试 `attachments.test.tsx`、`ChatView.test.tsx`、`ChatPage.test.tsx`、`rounds.test.ts`。

Step 1 红测：用户气泡附件卡生产渲染树可达＋点击触发 preview 桥；AI flat 附件块同可达；超长用户消息截断容器在＋点击开 Modal 含全文；发送框文件卡在 textarea 上方（DOM 顺序）＋卡内移除触发 onRemove＋无外置移除按钮。

Step 2 附件接线：`ChatView` 把已组装的 `attachmentActions` 传 `UserMessageView`/`AssistantMessageView`→`ItemBlocks`/flat `BlockView`；`UserMessageView` 附件卡行置正文上方（`MessageAttachmentList`，attached/ready/checking 态纯卡＋FileCard 官方 `onClick`→`onPreview`）。

Step 3 用户正文限高＋弹窗：正文容器 max-height 160px/overflow hidden＋弱化「查看详情」入口＋受控 antd Modal（全文走 `markdownConfig` 安全配置＋附件卡行；footer 关闭）。

Step 4 发送框 header 化：`Sender header={attachments.length > 0 ? <ComposerAttachments …/> : undefined}`（官方 header 槽＝root 内 textarea 上方）；`ComposerAttachments` 改官方 `FileCard.List`（`size="small"`、`overflow="scrollX"`、`removable={!busy}`、`onRemove`），stale/denied 警示走 FileCard `description`；删 `Attachments`＋`disabled` 误用＋外置移除行＋`.uw-attachment-composer-actions`。

Step 5 执行链限高：`.uw-step-rows` 增 `max-height: 320px; overflow-y: auto;`（组头常驻；滚动条全局已隐）。运行中吸底＝走查校准项，默认不做。

Step 6 滚动归因实测（项 2）：Cmd+Q 完全重启 dev→浏览器走查：DevTools 核 `.ant-bubble-list-scroll-box` computed `scrollbar-width` 与深色条归属；复现跳变（流式贴底/触顶分页/topAligned 切换）。归因后最小修：分页/程序化滚动用官方 `ref.scrollTo({behavior:"smooth"})`；topAligned 切换跳变修切换时机；证实旧码则零改动登记。**不魔改官方贴底 hook。**

门：`cd uwork-client/frontend && pnpm typecheck && pnpm test`（定向先红后绿→全量）；preview 走查（限高滚动/附件卡/弹窗/header 移除/滚动条）。

## T5 AskUser 全链＋计时组头消费（泳道 F2，Chat.tsx/UWorkChatProvider 与 F1 同文件→F1 后串行；契约依赖 T3/T2）

文件域：main `chat-event-projection.ts`、`chat-snapshot.ts`、`chat.ts`；`preload/index.ts`；renderer `model.ts`、`UWorkChatProvider.ts`、`fromHistory.ts`、`useActiveChat.ts`、`api.ts`、`Chat.tsx`、新 `AskUserCard.tsx`、`blocks/StepGroup.tsx`（ask 行）；测试 `chat-event-projection.test.ts`、`chat-snapshot.test.ts`、`provider.test.ts`、新 `askuser.test.tsx`。

Step 1 红测：投影载荷白名单（questions 结构进、路径/凭证/原始报文不进）；快照 SUBMITTED AskUser→待答 ask 块、finished→已答行；卡选项整包一次提交＋Other 自由文本＋失败回退 pending。

Step 2 main 投影：`REQUIRE_EXTERNAL_EXECUTION` 对 `name=="AskUser"` 的 tool_call 增安全载荷（tool_call_id＋input.questions 的 question/header/context/options{label,description}/multi_select，显式挑选）；非 AskUser external 维持仅 reply_id。快照 `callStateOf` 增 AskUser submitted 分支→ask 块。

Step 3 renderer：`model.ts` 增 AskBlock（pending/answered）；`mergeEnvelope`/`fromHistory` 接线；`deriveRounds` CHAIN_KINDS 增 `"ask"`；`StepGroup` 增问答行（「问答 · 首问 header · 等待回答/已回答」，已答凭 tool_result 证据收口）；待答卡面在发送框位置 hitl slot（同权限卡形制：选项按钮组＋Other 输入＋multi_select 勾选＋整包提交＋submitting 防重）。

Step 4 回投链：`api.ts` `chat.answer`→preload `chat:answer`→main `ipcMain.handle`→`kernelFetch POST /v1/chat/{session_id}/answer`；`useActiveChat` answer face；`Chat.tsx submitAnswers` 体态分支复用 `resumeOutcomeOf`、失败回退同 `revertSubmittedToPending` 形制。

Step 5 计时组头消费（项 6 renderer 半边）：main `chat-snapshot.ts` SafeSnapshot 白名单＋`chat.ts` getRound 代理透传 `worked_ms`/`segment_started_at`；`model.ts` `RoundSummary` 增字段；`Chat.tsx` `applyRoundSummary` 存 workedMs 基线（现仅回填 expires_at）经 `assistantExtras` 下传；`AssistantMessageView`→`StepGroup` props 增计时字段，组头标题追加「· 已工作 N 分钟」（显示规则见裁定口径；运行中本地 1s tick＝基线＋当前段起点，终态定格；快照恢复同消费）。红测：组头时长渲染/终态定格/不足 1 分钟文案。

门：client-check；`pnpm smoke:chat` 真实内核问答闭环（统筹轮执行；模型渠道不可达时归因登记，不阻塞代码门）。

## T6 统筹接线＋回写＋全量门（统筹轮）

1. `app.py` `extra_agent_middlewares`：首位插 `round_timing` 工厂（outermost 包住全链）；K1 的 `on_system_prompt` 在既有附件 middleware 类内，无需新增装配行。
2. 设计回写核对（T0 登记 vs 实现逐条一致）；ledger 续记 R-30 起（含项 2 归因记录、校准值、安全项裁定）。
3. 全量门：`make guardrails`＋`make kernel-test`＋`make kernel-lint`＋`make client-check`；console/cloud 本轮零改动沿用基线。基线红：doc-links 63 条既有断链（docs/reports）归因不修。
4. 报告 `docs/reports/`（类型-主题-YYYY-MM.md）；真机走查清单交用户（完全重启 dev 应用）。

## 执行模型与提交切片

- 泳道载体＝Qoder 新会话（`create_chat_session`），单 worktree 内按文件域白名单并行；同文件串行序：K1→K3（official_client）、F1→F2（Chat.tsx/UWorkChatProvider/StepGroup）。K2 与 K1/K3 文件域零重叠可全程并行。统筹轮（本会话）负责 T0/T6 与跨泳道复核。
- 每泳道 brief 首条＝路径纪律＋worktree git status 快照比对；监督回调先核实旧回合再派发。
- 分阶段提交切片（**待授权**）：`docs(design)` T0／`feat(kernel)` 附件契约＋提取／`fix(kernel)` 账号 DB hard deny／`feat(kernel)` 轮次计时／`feat(kernel)` AskUser 回投／`feat(client)` main＋preload／`feat(client)` renderer 展示／`feat(client)` AskUser 卡；测试随域同提交。

## 铁律

- 先登记再实现；表/接口/错误码唯一真源＝设计文档。
- 官方能力优先：AskUser/解析器/`Sender.header`/`FileCard.List`/`on_system_prompt`/`on_reply` 均官方机制；产品代码禁导入 `agentscope.*._*`、禁 monkeypatch。
- 单口径：不做前缀剥离双读、不做旧投影兼容（开发期未发布）。
- fail-closed 只限执行边界；renderer 不收路径/文件正文/凭证；问答载荷显式白名单。
- 测试命令以 Makefile 为真源（`uv run pytest -q`／`pnpm typecheck && pnpm test`）；gate 红先归因再修；禁 `--no-verify`。
- 真机账号库迁移前整目录备份＋SHA-256；失败从备份恢复。