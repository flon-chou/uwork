# 底座整改与真实链路复验·独立复审报告（T16）

> 类型=验证-主题-YYYY-MM｜日期=2026-11-21｜执行载体=[phase-0-3-foundation-remediation-2026-11.md](../plans/phase-0-3-foundation-remediation-2026-11.md)（T01～T17）
> 审查基线：工作树 `uwork-fix-foundation-remediation`，分支 `fix/foundation-remediation`，审查区间 `9217679..HEAD`（22 提交＋203 文件，+12743/−2303；HEAD=7b2ac95。勘误 2026-11-21：实测 23 提交，文件数与行数无误——见 [audit-foundation-quality-2026-11.md](audit-foundation-quality-2026-11.md) §2）
> 本文为 T16 产出：独立复审记录＋阶段 4 解禁申请证据汇编。未获用户确认前，总纲阶段 4 保持暂停。

## 1. 复审方法与覆盖

- 逐提交审查实际 diff（`git log 9217679..HEAD` 22 提交；勘误 2026-11-21：实测 23 提交）；不使用只读搜索代理代替人工代码审查。
- F01～F40 逐项回查（§2）；执行期新发现缺陷全部归入既有任务闭环（§3），无平行遗忘清单。
- 横切扫描：monkeypatch/私有模块导入 0 命中；TODO/FIXME 残留 0；静态 `message.*`/`Modal.confirm` 0（36 处调用全经 `App.useApp`）；`STATUS_TAG` 重复映射 0；业务代码硬编码色值 0；内核预算 541 行（≤3500）、单文件最大 137 行（≤400）。
- 门禁实证：`make foundation-check` 全绿（§4）；六链浏览器证据绑 T17 提交（§5）；供应商门阻断登记（§6）。

## 2. F01～F40 回查结论

| 编号 | 状态 | 主责任务 | 验证载体 |
|---|---|---|---|
| F01～F03（会话/轮换/错误计数） | 关闭 | T02 | 身份-1～4 专项用例＋全量 IT（AuthConfigIT、AuthConfigAdminIT）；计数守恒化断言 |
| F04～F07（Electron 凭据/运行时/退出） | 关闭 | T03 | 组件测试＋真实链身份冒烟 SMOKE_PASS（§5.3）；本轮复审新发现 logout 先清后取缺陷一并修复（§3.3） |
| F08（人机验证无执行） | 关闭 | T12 | HumanVerificationIT＋受控页 UNAVAILABLE 拒绝启用实测 |
| F09～F12（计量域正文/审计链） | 关闭 | T04 | F11 匿名 schema 摘要化红验＋审计链字节协议测试（AuditIngestionIT、CloudSchemaIT） |
| F13～F14（价格快照未绑定/分时变价） | 关闭 | T05 | L7PricingIT（快照冻结、旧轮不回写——本轮修复其自等断言，§3.1） |
| F15～F18（流末观测/守卫分事务/求和无月份） | 关闭 | T06 | 守卫-1～6 用例（GuardIT、ConcurrencyIT）；顶层准入计数经 poc5 并发上限实测（§3.4） |
| F19～F21（死锁/陈旧累计/frozen 错阻） | 关闭 | T07 | 账务-1～5（LedgerIT 单跑＋并发 IT） |
| F22～F25（恢复扫描/closing/重试边界） | 关闭 | T08 | 恢复-1～6（GatewayRecoveryIT、FailoverIT）；本轮复审在 poc 实测中发现并修复收尾终结缺口（§3.4） |
| F26～F28（误冻结/对账不闭合/串账） | 关闭 | T09 | 对账-1～5（ReconcileQueryService 关联键＋结果持久化） |
| F29～F30（发布残留/非原子转换） | 关闭 | T10 | 发布-1～4（CAS 状态机＋PUBLISH_STATE_CONFLICT 红验） |
| F31～F33（制品内存分配/半文件/密钥配置） | 关闭 | T11 | 制品-1～3（原子写入＋分块扫描＋dev 密钥收敛 dev profile＋prod 防回填断言） |
| F34～F35（开发投递器强依赖/易失配置） | 关闭 | T12 | 配置-1～4（mail/公告可生效配置＋expected_version） |
| F36（console 六条接线缺陷） | 关闭 | T13 | 11 条组件用例先红后绿＋六链浏览器证据（§5.2） |
| F37（自等断言/全局豁免） | 关闭 | T14 | L7 断言修复（红探针验证有效）＋豁免/吞回调补丁拆除（3 连跑 exit=0 零未处理错误） |
| F38（PoC 采样/比较器缺口） | 部分关闭 | T15 | 仿真轮缺陷修复（§3.4）；六家真实功能判据＝阻断（待密钥，§6）；七天窗口按 2026-11-21 用户裁定移出解禁门（§9.4），不做 |
| F39（转发头信任边界） | 关闭 | T02 | 身份-5 用例（可信代理边界） |
| F40（console IA/视觉） | 关闭 | T17 | console-ui.md UI-1～13 全过（§5.1） |

## 3. 复审期新发现与闭环（全部归入既有任务）

1. **L7 自等断言**（T14 复核 F37）：`assertThat(snapshot1).isEqualTo(snapshot1)` 恒真，无法检出快照改写。修复＝分时发布前取样对比；红探针（临时错期望）验证断言有效后复绿 3/3。
2. **邮件摘要请求错路径**（T12/T13 接棒）：console 请求 `GET /api/v1/admin/email-config`（405 被静默吞掉），登记端点为 `/mail-config/summary`。浏览器复验暴露后修复＋测试桩反红（错路径返回 405 使摘要用例必红）。
3. **Electron logout 先清会话再取令牌**（T03/T14）：`logoutCurrent` 先 `clearSession` 再 `ensureAccessToken`（loadSession 恒 null→无凭据调用→服务端 500→`remote_confirmed` 恒 false）。真实链冒烟（SMOKE_FAIL 复现）后修复＝先捕获撤销令牌（内存有效用之/否则以在手 refresh 换新）再清会话；复跑 SMOKE_PASS。
4. **failed/interrupted 尝试永不结算**（T08/T15）：closing 终结前置「全部尝试 accounted」永不满足→轮卡 closing→顶层并发名额泄漏（poc 窗口库 DB 实证：closing 轮 unaccounted=1..3，跨运行累积触发 429 BILLING_CONCURRENCY_LIMIT）。修复＝`RoundService.tryFinalizeClosing` 对终态未结算行先汇入 `settleCall` 同一收尾（failed `is_billable=0`、unknown 明确终结不扣用户——与 §5.5.2-6/T08 登记口径一致，非口径变更）。修复后 poc5/poc6 仿真轮全绿（含「失败尝试不计费」防倒退断言）。
5. **poc 夹具滞后**（T15）：缺 `business_provider_price` 供应商成本价种子（T05 准入 409）、用例不关轮、`_mysql_query` 别名缺失——均属执行载体修复，不涉产品口径。
6. **console 拆豁免暴露的真实缺陷**（T14）：ConfirmChange 失败重抛成未处理拒绝（改为反馈后不重抛，open 受控保持可重试）；EmailConfigPage 测试 PUT 桩误包 Response 序列化为空对象（保存后摘要清空）。拆除吞错机制后红验有效暴露 2 处，均已修复并稳定 3 连跑。

## 4. 门禁结果（make foundation-check，2026-11-21 最终轮）

| 组成门 | 结果 |
|---|---|
| `make check`（guardrails 三项＋paths＋kernel pytest 76 例＋kernel-lint＋client-check＋console-check 87 例＋cloud unit） | 全绿 |
| 全量 IT（`-Dtest='*IT' -Dgroups=it`） | surefire 55 类 **282 例，0 失败 0 错误 0 跳过**（0 选中假绿防护：过滤必带 -Dtest） |
| LedgerIT 单跑 | 通过（含于汇总） |
| e2e-l1 / e2e-l5 / e2e-l7 | 通过 |
| e2e-foundation（真实官方执行链＋重启再读＋停止轮不复活） | 1/1 通过 |
| console build | 通过 |
| smoke:kernel | SMOKE_PASS agentscope=2.0.12 |
| smoke:identity（真实 Electron→preload→IPC→main→内核→server） | SMOKE_PASS |

复验-1（门会真失败）三注入全红：console 未处理 Promise 注入→exit 1；foundation 门断归属头注入→exit 2；e2e-l7 错价快照注入→exit 2；复原后全绿。复验-2：L7 单跑 3/3×2、全量 IT 组合 282 例、IT 库每轮 DROP/CREATE（空库重跑为本轮常态）。内核耗时量测：76 例 18.16s（目标 ≤60s）。

## 5. 真实页面与进程证据

- **六链浏览器证据（T17 重构后重采，绑提交 faaf3c7）**：隔离库 `uwork_e2e_console`＋真实 server:8080＋console:5180，agent-browser 实操作（页面行为/实际网络请求/库结果三记录；截图存 `/tmp/uwork-evidence/`；2026-11-21 已归档至 [assets/foundation-2026-11/](assets/foundation-2026-11/)——文件名映射与排除说明见其 README）：
  1. 制品目录：创建→上传→发布→市场读取→上传 1.1.0→发布→退役→回滚→下架→市场 0（审计链 uploaded→published×3→retired→retired→created 全查）；
  2. 模型渠道＋覆盖：编辑密钥留空→PATCH 同一 subject_id（无新增同名）；覆盖 PUT 落 `business_model_overlay`（非 undefined）；
  3. 专家：详情 GET（no-store 实测）读首版→编辑器预填→存 v2→版本历史 Drawer→发布 v2 落库→刷新持久；
  4. 套餐：建版本→发布→退役（版本级入口接线验证）；trial 发布→新注册发放一次（`business_credit_lot` source=trial 1000 积分 30 天，水位 1/1000/1）；
  5. 登录配置（影响预览服务端实算＋发布＋持久化）＋邮件服务（摘要条挂载＋凭证留空不变更语义）；
  6. 旧定义导入：预览摘要截断不外显全文→导入二次确认→人设全文尾标记 `LEGACY-TAIL-MARK-9f3q` 原样落库＋绑定 3 条＋团队配置承接。
  - T13 前置证据（重构前）按计划作废，以本次重采为准。
- **三态**：operator 全链；普通账号登录即 403 拒（令牌已清）；失效令牌→401→清令牌跳登录。
- **进程证据**：身份冒烟（真实 preload/IPC/main→内核→server）注册/切号/登出/restore 不复活全过；官方执行链经真实 agentscope `create_app` HTTP 端点驱动（非直调钩子）。
- **登记项**：diff 下拉选择为 rc-select 自动化已知限制——diff 渲染由组件测试（ExpertsPage.test）＋T13 期浏览器证据（p3-2-diff.png，同一代码路径）覆盖；antd 提交按钮对 agent-browser 合成点击不触发（经 JS click 驱动真实 React 事件，环境怪癖非产品缺陷，人工路径不受影响）。页面-1 曾现一次发布确认残留弹层（取消无效、刷新消失；显式复验取消路径正常，判一次性竞态，T17 浮层重构后随 UI-6/UI-7 复验未再现）。

## 6. 供应商门与七天窗口

- **2026-11-21 二轮（dashscope/minimax 密钥经环境注入后实测；登记与处置详见计划 §9.5）**：
  - **dashscope 六判据闭环**：`make poc-gateway` 两次连续全绿（13 passed/30 skipped/0 failed，EXIT=0）——供应商-1 思考参数态（官方 DashScopeChatModel 经网关，off/on_budget/budget/unset 真调＋`status='ended'` 防假绿断言）、供应商-3 流保真、供应商-5 真实轮切换、供应商-6 归因；供应商-4 延迟实测 samples=10：直连 P50 246.8ms/P99 420.8ms，经网关 P50 334.9ms/P99 645.6ms，新增 P50 +88.1ms/P99 +224.8ms（示例阈值按 Q-5 裁定＝实测后定值，数据如实呈报待复核）。
  - **minimax 阻断（账户配额，非密钥）**：密钥有效、现役模型族经 /v1/models 核证（M3.1-Flash/M3/M2.7/M2.5 系），但全模型 Token Plan 用量上限（429/2056）——待升级套餐或购积分；经 `UWORK_POC_MINIMAX_UNAVAILABLE` 显式 skip 登记，不以假绿或失败污染门。
  - **其余四家（deepseek/zhipu/moonshot/openai）**：维持待密钥 skip。
  - **本轮新发现并修复（主责任务 T05）**：网关请求 DTO 缺 `stream_options` 登记——官方 OpenAI SDK 流式调用必附该字段，被 §6.5.3-③ 显式拒参拦截（400 GATEWAY_PARAM_REJECTED），官方链路流式全灭（此前无钥全 skip 从未暴露）。修复＝GatewayChatRequest/GatewayCodec 登记该字段面（白名单外未知字段仍显式拒绝，语义不变）；L5CloudIT 红验→绿（含负例），网关域 FailoverIT/GatewayRecoveryIT/MeteringIT/GuardIT 回归 32/32。
  - **上游模型更换（实测核证，POC 内映射为测试数据非设计登记）**：qwen3-turbo 对该密钥 model_not_found→qwen-flash（思考控制行为实测：关思考无 reasoning_content、开思考自适应）；MiniMax-Text-01 全端点下线（2069）→MiniMax-M2.5。
  - **§9.9 偏差登记**：MiniMax 官方类 MiniMaxChatModel 为 Anthropic 协议（/v1/messages），在 §6.9 OpenAI 编解码网关上不可达——经网关走 OpenAIChatModel＋OpenAI 兼容上游（实测）；布尔思考开关无 OpenAI 字段面；Anthropic 官方类路径待网关协议扩展（§6.9/§9.9 正文不动，回写待用户裁定）。
  - **T15 测试代码修复**：poc1/3/4/5 官方模型调用改 await 形态、思考状态矩阵对齐钉版官方 Parameters 字段面、每态独立轮＋finally 尽力关轮（修崩溃级联 429）、poc1 断言补 `status='ended'` 防假绿、poc4 采样并入单事件循环＋request_id 补账号后缀。
- **七天账单窗口**：按 2026-11-21 用户裁定完全移出解禁门（§9.4），本轮不做、不核算；供应商成本逐尝试落库机制（T05/T08）保留并已实测。
- **2026-11-22 用户裁定（计划 §9.6）**：六家供应商功能实测门禁整体移出阶段 4 解禁门，供应商实测不得阻断阶段 4——六家功能判据转为运营按需任务（密钥/配额齐备后按运营节奏执行 `make poc-gateway`）；同裁定确认恢复阶段 4。
- **同裁定网关 Anthropic 协议实现（§6.9 登记）**：新增 `/api/v1/model-gateway/anthropic/v1/messages` 出口（鉴权双头 x-api-key 优先/回落 Authorization Bearer——钉版 anthropic SDK 的 api_key 实发 Bearer，实测核证）；渠道 `param_mapping.protocol` 路由上游（anthropic→`{base_url}/v1/messages`＋x-api-key＋anthropic-version）；Anthropic DTO 白名单（model/messages/system/max_tokens/stream/thinking/temperature/top_p）严格解码；用量分帧归并（message_start 持 input、message_delta 持 output、缓存读/写字段吸收）→计量域 OpenAI 形态零改动复用结算链。AnthropicGatewayIT 4/4（转发/thinking 透传/模型名替换/用量归并/白名单外拒绝/双头鉴权/协议不匹配拒绝）；官方 MiniMaxChatModel→网关→仿真上游全链 poc 1/1（§9.9 MiniMax 行网关路径落地；真实上游待账户配额）；云端全量 IT 238/238。
- **结论**：六家功能判据＝运营按需（dashscope 已实测闭环、minimax 待账户配额、四家待密钥）；**阶段 4 已解禁（2026-11-22 用户裁定），本门不再是阶段 4 前置**。

## 7. 后置责任与残余风险

| 项 | 状态 | 责任 |
|---|---|---|
| 供应商密钥注入与六家实测 | 部分闭环：dashscope 实测闭环；minimax 待账户配额（Token Plan 上限 2056）；四家待密钥 | 用户注入其余四家密钥、升级 minimax 套餐/购积分后重跑 `make poc-gateway`；阶段 4 解禁前置 |
| §9.9↔§6.9 MiniMax 协议交汇偏差 | **已裁定并实现**（2026-11-22 用户裁定网关兼容 Anthropic 协议；§6.9 新出口落地，§9.9 MiniMax 行网关路径回写；AnthropicGatewayIT 4/4＋官方类全链 poc 1/1） | 无遗留——真实 MiniMax 上游实测随运营按需（待账户配额） |
| 幂等 replay 标记形态两口共用（观察项，2026-11-22 复审登记） | 同 requestId 重发时两口均返回 OpenAI 风格自定义 JSON（`{request_id,status,replayed}`）——官方 SDK 按各自协议解析会失败抛错；安全语义（拒绝重复、不重复计费）不受影响，两口行为一致（既有设计，非 Anthropic 口新引入） | 后续协议适配轮统一幂等标记形态（如按出口协议回原生 message 骨架） |
| 七天账单核算 | 移出解禁门（运营按需） | 用户提出时以对账工具执行（§9.4） |
| 差异处旧形态数据 | 已获授权处置（fe340a5 迁本机 MySQL；agentcore/uwork_cloud dev 库未动） | 无遗留 |
| ItDatabase 孤儿目录竞态 | 建议纳入后续：被杀 IT 遗留孤儿 uv 内核要清；InnoDB 孤儿目录竞态复发时修复序列＝stop 容器→rm/mv data/uwork_cloud_it→start→CREATE→mysql.sh reset；根治方向＝ItDatabase truncate 化（替代 DROP/CREATE，消除孤儿目录竞态面） | 后续基建轮 |
| poc 窗口库历史残留 closing 轮 | 修复后新轮正常终结；历史残留行不占用新账号名额（占用按账号主体），无功能影响 | 无遗留动作 |

## 8. 阶段 4 解禁申请（可恢复 ≠ 已达到 GA）

**申请内容**：底座整改 T01～T17 全部闭环（供应商实测项按 2026-11-22 用户裁定移出解禁门、转运营按需，见 §6/计划 §9.6），阶段 0～3 已实现机制的安全、资金、隔离、恢复、隐私与界面缺陷以真实链路证据修复并复验；申请**恢复阶段 4 组织域开发**。

**裁定结果（2026-11-22 用户确认，计划 §9.6）**：解禁获批——移除供应商门禁（供应商实测不得阻断阶段 4），阶段 4 恢复；总纲四处已一次性更新（当前准入/阶段表行 4/并行说明/阶段 4 当前状态）。同裁定网关兼容 Anthropic 协议（§6.9 新出口），实现证据见本报告 §6。

**如实声明（保留原始口径）**：
1. 「可恢复阶段 4」不等于「已达到 GA」——供应商真实功能判据与账单核算（按需）尚不具备，GA 判据另行评审。
2. 六家供应商功能判据转为运营按需：dashscope 已实测闭环（§6）、minimax 待账户配额（Token Plan 上限 2056）、四家待密钥；阶段 4 开发与验收不因此阻塞。
3. 本报告保留申请时点的原始证据与声明，不重写历史结论；解禁后的状态以总纲与计划 §9.6 为准。
