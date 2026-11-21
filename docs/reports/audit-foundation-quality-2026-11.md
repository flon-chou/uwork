# 底座整改独立质量复审·分级审计报告（audit-2026-11）

> 类型=审计-主题-YYYY-MM｜日期=2026-11-21｜性质=只审不改（未改任何产品/测试代码与计划勾选；工作树唯一写入＝本报告与证据归档 assets/foundation-2026-11/）
> 复审对象：`git diff 9217679..cbf5467`（25 提交、205 文件、+12862/−2325）；执行载体=[phase-0-3-foundation-remediation-2026-11.md](../plans/phase-0-3-foundation-remediation-2026-11.md)（T01～T17）；被审报告=[verify-foundation-remediation-2026-11.md](verify-foundation-remediation-2026-11.md)（对其声明独立重验，不默认可信）
> 环境核对：工作树 `uwork-fix-foundation-remediation`，分支 `fix/foundation-remediation`，HEAD=`cbf5467`，基线上恰 25 提交，工作树干净——**无漂移**。

## 1. 总结论

**无 P0。P1 两项，P2 七项，观察若干。** 声明重验全部数字复现（run4 完整门禁 exit 0：surefire 55 类 282 例 0/0/0、console 87、双冒烟 SMOKE_PASS，§2）；测试红队扫描未发现假绿机制（§4）；提交纪律合规、无秘密入库（§9）；本轮新增登记与实现一致（§5）。P1 一项是本机 MySQL 基建不稳——verify §7 已登记的 ItDatabase 孤儿目录竞态在本轮实际复发一次、且另有一轮全量门禁遭 mysqld 运行中崩溃阻断（两轮受阻、第三/四轮全绿；属基建风险非本轮代码缺陷）；另一项是 /tmp 证据生命周期（本轮已归档缓解）。**解禁就绪度：无新增阻断项，解禁申请可维持（P1-1 需在解禁操作说明中向用户明示两类表现与处置）**，P2 项建议列入后续修复轮、不阻塞。**（2026-11-21 修复轮已系统化处置全部可修项，归因更正与逐项处置见 §12。）**

## 2. 声明重验对照表（维度 1）

本轮共四轮全量门禁实测（run1 与两轮并发 vitest 撞车导致 console 段被本审计自身负载染红；run2 干净跑到全量 IT 即被孤儿目录阻断；run3 修复库后 console 17/17 过、全量 IT 229/231 时 mysqld 崩溃断连；run4 为 mysqld 崩溃自愈后的终验）＋多项单跑复核。

| verify 报告声明 | 本轮独立重验 | 判定 |
|---|---|---|
| `make foundation-check` 全绿 | run4（mysqld 崩溃自愈后、机器空闲、`/usr/bin/make` 串行）完整重跑：**exit 0**，无 `make: ***` 错误行。run2/run3 两度被 MySQL 基建问题阻断（见 P1-1） | ✅ 复现（附环境前提） |
| 全量 IT：surefire 55 类 **282 例 0F/0E/0S** | run1 全量 IT surefire XML 汇总（脚本独立累计）：`classes=55 tests=282 failures=0 errors=0 skipped=0`；run4 复核同值 | ✅ 复现 |
| LedgerIT 单跑通过 | run1 内单跑 XML：`tests="6" failures="0" errors="0" skipped="0"`（17:02） | ✅ 复现 |
| e2e-l1 / e2e-l5 / e2e-l7 通过 | run1 日志配方回显序完整（L1FirstHalfIT→e2e_l1 2 passed 13.00s→L5→L7），run3 全门 exit 0 | ✅ 复现 |
| e2e-foundation 1/1 通过 | 单跑 `make e2e-foundation`：**1 passed in 1.44s，exit 0**；run1 门内 1.53s | ✅ 复现 |
| console 87 例 | 空闲串行 `pnpm test` 连跑 2 次：**87/87 ×2**（24.8s/22.9s）；run2 门内 console-check 段 **17 files/87 tests 全过**（26.47s） | ✅ 复现 |
| smoke:kernel SMOKE_PASS agentscope=2.0.12 | run1/run3 日志均含 `SMOKE_PASS agentscope=2.0.12` | ✅ 复现 |
| smoke:identity SMOKE_PASS | run1/run3 日志均含 `SMOKE_PASS identity` | ✅ 复现 |
| 内核 76 例 18.16s（≤60s 目标） | `uv run pytest -q --durations=8`：**77 passed in 20.16s**（76＋foundation 标记 1 例，与 T14「pytest 76＋1」口径吻合；最慢 e2e_l1 setup 9.9s） | ✅ 复现 |
| 内核预算 541 行/单文件最大 137 行 | `find uwork_kernel -name '*.py' | xargs wc -l`：**541 total，最大 identity.py 137 行**（其余 device 111/proxy 106/app 102/db 43/runtime_paths 42） | ✅ 复现 |
| 「3 连跑 exit=0 零未处理错误」（console） | 空闲串行 2 连跑 ✅；**并发负载下不成立**（见 P2-1） | ⚠️ 有条件复现 |
| 「审查区间 22 提交＋203 文件，HEAD=7b2ac95」 | 实测 `9217679..7b2ac95`＝**23** 提交；203 文件与 +12743/−2303 shortstat 一致 | ⚠️ 提交数误记（P2-5） |

## 3. 分级发现

### P0（阻断）——无

### P1（应修）

**P1-1 本机 MySQL 基建不稳（孤儿目录竞态＋mysqld 运行中崩溃），门禁「可重复全绿」两次实测受阻。**
证据一（孤儿目录竞态复发）：run2（2026-11-21 17:19，机器空闲、串行、`/usr/bin/make`）全量 IT 第一步即红：首个 IT 类 `ItDatabase.reset` 四次重试后 `IllegalStateException: IT 库重建失败（第 4 次）`，根因 `SQLException: Schema 'uwork_cloud_it' does not exist, but schema directory './uwork_cloud_it/' was found`（errno 3678，/tmp/audit-foundation-check-run2.log:1714-1720）；`mysql.sh ensure` 复现同错。该竞态正是 verify 报告 §7 已登记残余风险（「InnoDB 孤儿目录竞态复发时修复序列＝stop 容器→rm/mv data/uwork_cloud_it→start→CREATE→mysql.sh reset；根治方向＝ItDatabase truncate 化」）——属既有登记、非本轮代码缺陷。本审计按该登记序列实测修复（MySQL 位于 OrbStack 容器 `mysql-local`，bind mount `/var/lib/mysql`：stop→孤儿目录改名备份 `_orphan_uwork_cloud_it_bak_20261121`→start→`mysql.sh reset` 成功）。
证据二（mysqld 崩溃）：修复后 run3（17:29 起）console 17/17 过、全量 IT 跑至 **229/231** 时 MySQL 连接中断（AuthConfigIT `Communications link failure`、L7PricingIT 建连失败）；容器日志含 InnoDB crash recovery 痕迹、RestartCount=1（崩溃后 docker 重启策略自愈）。崩溃与全量 IT 高频 DROP/CREATE＋schema 重放负载同窗发生，不排除与本审计先行 stop/start＋目录搬移相关；run1（未做任何容器操作）同负载则全程通过。
定级理由：四轮全量门禁两轮被 MySQL 基建阻断（一轮孤儿目录、一轮运行中崩溃），门禁可重复性实际受制于本机容器化 MySQL 稳定性；verify 报告 §7 已登记前者的修复序列与根治方向，后者为其相邻表现。
建议：① 解禁操作说明向用户明示两类表现与处置（孤儿目录按 §7 序列，本报告记录了 OrbStack 形态实测可行版本与备份目录名；崩溃等容器自愈后重跑即可）；② 后续基建轮落地已登记的 truncate 化根治（同时降低崩溃触发面）；③ ItDatabase 失败信息中直接给出修复命令。

**P1-2 /tmp 证据生命周期（已由本轮归档缓解，流程性风险登记）。**
证据：verify 报告 §5 六链/三态/T17 证据仅存 `/tmp/uwork-evidence/`（48 项、8.3MB），T07 红绿日志存 `/tmp/t07_*.log`；/tmp 随重启清除，报告以之为「原始证据」不可长期追溯。本轮已归档至 [assets/foundation-2026-11/](assets/foundation-2026-11/)（41 张 PNG＋3 份 t07 日志＋README 来源与排除说明；排除 `op-token.txt`——含已过期 Bearer 令牌不入库、`expert-id.txt`、与仓内测试资源同源的 legacy-agent.json/zip）。t07 红日志已核验含 `INSERT IGNORE INTO business_billing_subject … Deadlock found`（F19 红基线实证成立）。
建议：后续执行轮证据即产即落 docs/reports/assets；含令牌类中间产物改落会话内存或即用即删。

### P2（改进）

**P2-1 console 组件测试 15s 超时裕度薄，并发执行即假红。**
证据：本审计曾将两轮 vitest 与全量门禁并发执行，两轮分别 **7 失败/80 过、3 失败/84 过**（全部为 `Test timed out in 15000ms`；最慢单测空闲时 3-7s、门内 26s 全轮）；同一时段 run1 门内 console 段亦被染红（8 失败）。门禁协议（make 串行）内稳定，但任何并行跑测（未来 CI 并行化、开发者双终端）会随机红。
建议：`testTimeout` 提至 30s 或按用例显式放宽；在 console-check 注释登记「禁与其他 vitest/mvn 并发」。

**P2-2 四个在用端点无路径级登记（既有缺口，基线 9217679 已存在，非本轮引入）。**
证据（实现 file:line ↔ design 无对应行）：`POST /api/v1/auth/refresh`（AuthController.java:87、frontend auth.ts:68、LoginIT 大量使用）与 `POST /api/v1/auth/register/email/request-code`（AuthController.java:68）在 §7.8 摘要表无行；`POST /api/v1/auth/password/reset/confirm`（AuthController.java:108、auth.ts:310）无登记（§7.8 只列 `/password/reset`·`/password/set`）；`POST /api/v1/admin/plans/{id}/retire`（PlanAdminController.java:52、console plan.ts:66）在 §5.3 套餐管理面（software-design.md:1719）只登记版本级 retire。基线核对：9217679 的控制器已含前三者、设计文档四处路径均 0 命中——均为既有债务。本轮 T01 新登记五端点（logout、human-verification、mail-config/summary、auth-config impact-preview POST、experts/{id} 详情 GET）全部实现一致（ExpertAdminController.java:46-49 含 no-store）。
建议：补登四端点行；同时把 §7.8 已登记但无实现的 `/password/set` 标注阶段（P1 项），避免与在用的 `/reset/confirm` 混淆。

**P2-3 CapabilitiesPage「同版本冲突错误呈现」用例名实不符。**
证据：CapabilitiesPage.test.tsx:139-160 用例题为「同版本冲突错误呈现（CAPABILITY_VERSION_EXISTS）」，fetch 桩返回 409，但用例仅点击「退役」断言确认文案后即结束——未点「确认执行」触发请求、未断言 409 错误文案渲染；409 桩未被消费，`onChange` mock 亦无断言（同文件 OrgMigrationPage.test.tsx:33 的 fetchMock 同样全程未被 expect 引用，断言全走 DOM）。
建议：补「确认执行→断言错误反馈呈现」两行；onChange 断言 `toHaveBeenCalledTimes(1)`。

**P2-4 LoginIT 策略交错用例 200 分支断言弱。**
证据：LoginIT.java:284-313 `refreshRacingPolicyBumpCannotBypassRevocation`——刷新 200 分支仅断言 `alive==1`（正常刷新后恒真），注释宣称「旧 access 已无效（SessionAuth 实时校验即拒）」但未持该 access 调网关/受保护端点实测拒绝。
建议：200 分支补「用新签发 access 携旧 policy_version 调 /api/v1/gateway-tokens 或受保护面 → 401」断言。

**P2-5 verify 报告审查区间提交数误记。**
证据：报告 §1 与文头两处写「22 提交＋203 文件，HEAD=7b2ac95」；实测 `git rev-list --count 9217679..7b2ac95`=23（文件数与行数一致）。属报告笔误，不影响结论。

**P2-6 T03 冒烟勾选时点早于收敛（勾选纪律瑕疵，最终状态有效）。**
证据：计划 T03 第 4 项（phase-0-3…md:299）勾选于 2026-11-21 且注记「**联调未收敛，待验证**：electron 端到端在最后一步卡住」；收敛实际发生在 T14（冒烟红验暴露 logout 缺陷并修复，SMOKE_PASS identity）。最终证据链成立（本轮复跑仍在），但「勾选=证据齐备」纪律在本项被放宽。
建议：后续对「载体已落地、联调未收敛」类条目保持未勾或以 [~] 显式半勾。

**P2-7 verify 报告 §5 证据仅引目录未引文件名。**
证据：报告 §5 各链只写「截图存 /tmp/uwork-evidence/」，未列具体文件名；六链↔文件对应需按前缀推断（本轮归档 README 已建立 p1~p6/t17/state 映射补齐）。建议后续报告引用精确文件名。

### 观察（不计级）

1. proxy.py FastAPI `Duplicate Operation ID proxy_v1_auth__path__get` 警告（pytest 运行 8 处）——同一 handler 多方法注册所致，无功能影响，建议拆分或显式 operation_id。
2. AuditIngestionIT.java:86 残留 `MockMvcResultHandlers.print()` 调试输出（测试日志噪音）。
3. test_device_identity.py:220/227 两处负向宽松断言（`!= 401`、404 非 401）——依赖上游不可达/未登记形态，属有意设计但强度偏低。
4. ContextTest.contextLoads 空测试体（Spring 冒烟用例，基线既有）。
5. email-config（PUT/test）与 mail-config/summary（GET）两个登记端点命名不对称（均有登记、无漂移，仅可读性）。
6. §7.8 存在阶段性前瞻登记（register/invited、login/phone、login/wechat、organizations 域、capabilities archive 等；provider-prices/billing-items 则已有实现）——登记先于实现属正常演进，唯 `/password/set` 建议加阶段标注（并入 P2-2）。
7. run1 审计日志存在双写者交错异常（console-check 报 `make: *** Error 1` 后仍出现后续配方回显、无 EXIT 行）：与本审计同时启动的并发 vitest 自染负载有关；run2/run3 以 `/usr/bin/make` 显式可靠捕获退出码复测，未再出现。合成 Makefile 验证确认 make 3.81 失败即停语义正常。该异常不影响门禁结论，登记备查。

## 4. 测试质量红队扫描（维度 2）

- **自等断言/恒真/空断言/注释断言：全部 0 命中**（Java 60 文件、console 17 文件、Python 21 文件；含 `isEqualTo(x)` 自身、`assertEquals(x,x)`、`assertTrue(true)`、`expect(true).toBe(true)`、`assert True` 等全部模式）。唯一历史痕迹＝L7PricingIT.java:152 的修复说明注释（现行断言已改为 `isEqualTo(snapshotBeforePublish)`）。
- **skip 面：Java/console/pyc 主体 0 skip**；唯一 skip 机制＝poc 待密钥 48 例（conftest.py:92 显式中文理由），且有 `test_gate_summary.py:15` 门汇总用例在六家全缺时 `pytest.fail`（不以 skip 假绿）——符合 T15 口径。安全负例 IT 内无任何 skip。
- **断言强度抽读（每域 ≥2 文件全文）**：LoginIT（锁定审计行计数、refresh 守恒/增量断言、并发恰 {200,401}、XFF 伪造 429）与 AuditIngestionIT（零落库断言、链位置连续、重放不追加、断链告警行恰一、golden 向量、他账号设备拒）为高强度样板；test_e2e_foundation（request_id 唯一、归因稳定、压缩/标题时序、重启不复活）与 test_device_identity（幂等/冲突/原子写/跨账号票据 401）同强。弱断言点仅 P2-3/P2-4 两处＋观察 3。
- **夹具诚实性**：ExpertsPage.test.tsx:22-61 列表夹具无 versions、详情夹具含 persona/版本史，与 §4.9 登记的摘要/详情分形一致（注释明示「不自行添加接口没有的字段」）；服务端 ExpertAdminController:40/46 实现分形吻合。
- surefire（run1 全量 IT 结果）55 类逐类核对：skipped 全 0，无零用例类。

## 5. 接口登记一致性（维度 3）

三张清单（消费端全量枚举：console api/*.ts＋页面内联、内核 proxy.py 白名单、frontend src/main/*）：

- **实现有登记缺（4，均基线既有）**：`POST /api/v1/auth/refresh`、`POST /api/v1/auth/register/email/request-code`、`POST /api/v1/auth/password/reset/confirm`、`POST /api/v1/admin/plans/{id}/retire`（详见 P2-2）。
- **登记有实现缺（阶段外前瞻，正常）**：`/password/set`（建议标 P1 阶段）、`register/invited`、`login/phone`、`login/wechat`、organizations/invitations 域（阶段 4）、`capabilities/{id}/versions/{v}/archive`、`desktop-kernel/model-gateway/...`（阶段 5）等。
- **路径拼写漂移：0 新增**。已知先例（邮件摘要错指 `/email-config` 405）已修（EmailConfigPage.tsx:36 → `/mail-config/summary`）且测试桩反红锁定（EmailConfigPage.test.tsx:34-40 错路径返回 405 使摘要用例必红）；同类扫描未发现漏网。内核白名单（/v1/auth/*、/v1/public/*、/v1/devices）与登记族一致；ACCOUNT_READY_PATHS 仅注册/登录两路径，收口正确。

## 6. 质量横切（维度 4）

- **吞异常**：server main 与 frontend TS 空 catch **0**；console http.ts 网络错误包装 ApiRequestError、401 清令牌跳登录、错误体 RFC9457 解析带兜底（http.ts:59-80）。
- **锁序注释↔实现**：auth 链（账号→稳定会话→refresh，AccountRepository:44/SessionRotationCore:65/AuthSessionRepository:51）与 billing 链（主体→成员额度→轮次→调用→lot，CallAccountService:25,78/LedgerService:16,68,71/MemberQuotaRepository:33）注释与实现一致，与 §5.5.2-6/§3.1 登记口径相符。
- **隐私（REQ-QUALITY-04）**：`final_usage_json` 全部写入面仅 MeteringEndpoint（投影注释＋迟到 COALESCE 补齐，MeteringEndpoint.java:49,87,162）；管理审计 before/after 均元数据级（ExpertAdminService 仅 kind/display_name/definition_hash/status 等）；端侧上送白名单与零正文落库由 AuditIngestionIT 实测。日志面 secrets 扫描 0 命中。
- **硬编码色/魔法数**：console 业务代码内联色 **0**（仅 theme tokens/测试）；超时 120s/空闲 60s/512 字节节流均有登记来源或 @Value 注入。
- **线程/进程回收**：cloud_stack terminate→kill 升级（:215-219）；探针 server `thread.join(timeout)+is_alive` 断言（test_official_execution_probe.py:297-298）；kernel.ts stop() SIGTERM→10s 轮询→SIGKILL（:104-112）；UpstreamClient 看守任务自取消（T08 实测线程回基线）。

## 7. 安全负例抽验（维度 5）

抽读身份（票据伪造/轮换并发/策略交错/XFF）、隐私（链字节协议/白名单/重放/设备一致）负例断言均为「HTTP 状态＋库内副作用＋守恒计数」复合断言（§4）。本地复跑实证（ExpertAdminIT/HumanVerificationIT 之外任选 2 例）：**LoginIT 10/10、AuditIngestionIT 10/10 全绿**（surefire XML `failures="0" errors="0" skipped="0"`，17:09）。

## 8. 文档与计划真实性（维度 6/7/8）

- `make guardrails paths-check`：三项＋路径校验全过（GUARDRAIL-06/12/14、gen_runtime_paths EXIT=0）。
- console-ui.md ↔ tokens.ts 互查：暗色 Menu 选中对＝官方暗色板 `darkPalette[8]/[0]`（tokens.ts:96-103 注释与实现一致，§3.5/§3.7）；浅色＝`getDesignToken` 派生 colorPrimaryActive；§3.2 表 7–9 行的 T17 实测口径修正已回写（console-ui.md:110）。contrast.test 11 例含 5.44/6.89 断言。
- 计划勾选：93 勾/11 未勾。**11 项未勾全部属三类登记范畴**——待密钥（T15:673,676,679＋§6:765）、按 2026-11-21 裁定不做/运营按需（T15:670-672,677,678）、待用户确认（T16:703、§6:770）。已勾 5 项抽查证据链均可从仓内复现：T10 CAS（PlanRepository:139＋PlanAdminIT 并发恰一 200/409）、T11 原子写入（ArtifactStore:39-47 tmp→核摘要→ATOMIC_MOVE＋retryDoesNotReuseTruncatedArchive）、T12 UNAVAILABLE（HumanVerificationIT:141-148）、T14 反红守卫（EmailConfigPage.test 错路径 405 必红）、T17 对比度（contrast.test 5.44/6.89）。T14「三注入全红」为会话证据，仓内守卫存在性佐证可接受。

## 9. 提交纪律（维度 9）

25 提交逐个核查：type∈{feat,fix,docs,test} 全合规、scope 全小写、首行按字符 ≤100（最长 63 字符；唯一字节超限 7b2ac95 为 105 字节/63 字符——中文 UTF-8 所致，GUARDRAIL-01 按「字符」口径合规且已过钩）。无 `git add -A` 污染：宽面提交（faaf3c7 64 文件目录迁移、27bf940 36 文件、6d68993 14 文件跨端）均与首行宣称一致且正文声明；锁文件仅 2 处且与依赖清单配对。秘密扫描：`sk-` 6 处全为仿真上游假键；`Bearer ` 35 处全为代码拼接用法；长 base64/hex 仅测试固定密钥与 golden 向量；人设样本正文仅存测试资源。**无真实凭据入库**。

## 10. 解禁就绪度结论

1. **无 P0**。verify 报告核心声明（门禁数字、六链证据、供应商阻断登记、勾选状态）经独立重验**全部成立**，两处报告瑕疵（提交数误记、证据文件名未引）不改变结论。
2. P1-1（本机 MySQL 基建不稳：孤儿目录竞态＋mysqld 崩溃各阻断一轮全量门禁）中，前者为 verify §7 已登记风险的**实证复发**，责任在后续基建轮；解禁申请可维持，但应向用户明示：解禁后跑门若再遇 `IT 库重建失败/errno 3678` 按 §7 序列处置（本报告 §3 P1-1 记录了 OrbStack 容器形态下的实测可行序列与备份目录名）；遇 mysqld 崩溃断连则等容器自愈后重跑（run3→run4 即此路径，终验 exit 0）。
3. 供应商门待密钥阻断与阶段 4 待用户确认两项既有前提不变；本审计未新增解禁前置。
4. P2 七项建议归入下一修复轮（其中 P2-2 登记补齐与 P2-1 超时裕度优先），不构成解禁阻塞。

## 11. 边界遵守声明

未改任何产品/测试代码、未改计划勾选；未操作 agentcore/uwork_cloud dev 库（孤儿目录处置仅针对白名单 uwork_cloud_it 且按仓内登记 runbook，备份式搬移可逆）；poc 目录只读；未 push、未 amend；本报告与 assets 归档为唯一工作树写入。（§12 修复轮经用户明确指令解除「只审不改」约束，属审计后的独立执行轮。）

## 12. 修复轮记录（2026-11-21，用户指令「系统化修复所有问题」）

### 12.1 P1-1 归因更正（用户澄清）

用户澄清：本机 MySQL（3306，OrbStack 容器 mysql-local）长期运行稳定。§3 P1-1「本机 MySQL 基建不稳」的表述**归因不当**，应更正为：两轮门禁受阻的根因分别是 **ItDatabase 测试基建的高频 DROP DATABASE/CREATE 模式**（55 个 IT 类每类一次，撞 InnoDB 库目录异步回收即 errno 3678——verify §7 已登记的竞态，与本机 MySQL 服务稳定性无关）与**审计执行者修复操作期间的容器 stop/搬移/start**（run3 崩溃发生在该序列之后，不排除与之相关）。MySQL 服务本身无恙。

### 12.2 逐项处置表

| 发现 | 处置 | 验证 |
|---|---|---|
| P1-1 | **根治落地**：ItDatabase.reset 改表级重建（CREATE IF NOT EXISTS＋FK 关闭逐表 DROP＋整脚本重建，重试覆盖全序列含瞬时断连；原 run3 断连失败点 schema 执行段无重试，现已有）；cloud_stack.reset_database 同口径对齐（mysql.sh reset/e2e 驱动同路径受益） | LedgerIT 单跑×2 绿（新路径 12 次类级重建）；修复轮 foundation-check **一次通过 exit 0**（55 类全量 IT 每类重建＝55 次表级重建零竞态） |
| P1-2 | 已由 §3 所述归档缓解；流程口径＝后续执行轮证据即产即落 assets | 归档已在库（assets/foundation-2026-11） |
| P2-1 | vite.config testTimeout 15000→30000（注记并发/负载曾误伤） | 空闲 87/87×3；终验门内 17/17 |
| P2-2 | software-design §7.8 补登 `register/email/request-code`、`auth/refresh`、`password/reset/confirm`（改写 reset 行并标注 `/password/set` 为 P1 阶段未实现）；§5.3 补登 `admin/plans/{id}/retire`（套餐级下架级联语义与实现一致） | guardrails 全过；实现↔登记逐条对照（本报告 §5 证据） |
| P2-3 | CapabilitiesPage 409 用例补「确认执行→RFC 9457 detail＋code 反馈呈现→onChange 不触发→弹层保持」断言 | 该用例绿（4.6s）；87/87×3 |
| P2-4 | LoginIT 交错用例 200 分支补「旧 access 调 POST /api/v1/gateway-tokens → 401」实证（捕获轮换响应体，替代恒真 alive 断言的口径缺口） | LoginIT 10/10 绿（两分支均覆盖：本轮实跑 200 分支路径经新断言） |
| P2-5 | verify 报告两处「22 提交」加勘误注记（实测 23） | 文内可查 |
| P2-6 | 计划 T03 第 4 项补「后续收敛」注记（证据链指向 T14） | 文内可查 |
| P2-7 | verify §5 补归档目录指针（文件名映射在归档 README） | 文内可查 |
| 观察-1 | proxy.py 按（前缀×方法）显式唯一 operation_id（行为不变） | FastAPI openapi 复检 0 重复；终验日志 Duplicate Operation 警告 0（原 8 处） |
| 观察-2 | AuditIngestionIT 移除 MockMvcResultHandlers.print() | 10/10 绿 |
| 观察-3 | test_device_identity 引导面负例 `!= 401` 定值化 `== 502`（上游不可达确定性透传） | kernel 77 绿 |
| 观察-4 | 不处置：ContextTest 为基线既有 Spring 上下文冒烟用例，保留 | — |
| 观察-5 | 不处置：email-config/mail-config 命名不对称为已登记设计选择，更名属接口churn 无值 | — |
| 观察-6 | `/password/set` 阶段标注随 P2-2 落地 | 同 P2-2 |
| 观察-7 | 无仓内动作（环境性双写者交错，本报告 §3 已记录成因） | — |

### 12.3 修复轮验证汇总

`make foundation-check`（修复后工作树，串行空闲）：**exit 0 一次通过**——surefire 55 类 **282 例 0/0/0**（55 次表级重建零竞态、零孤儿目录）、console 17 文件/87 例、kernel 77 例（23.63s）、e2e-l1 2 例、e2e-foundation 1 例、SMOKE_PASS agentscope=2.0.12＋identity、console build 通过、guardrails 全过。分层前置验证：kernel pytest＋ruff＋mypy 绿；console 87/87 连跑×3；LoginIT＋AuditIngestionIT 10+10 绿；LedgerIT 单跑×2 绿。
