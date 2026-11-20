# 阶段 2 消费基础设施验证报告（2026-11）

> 对象：[阶段 2 实施计划](../plans/phase-2-consumption-infra-2026-11.md) Task 1~13 全量执行结果｜执行方式：无人值守单会话顺序执行（TDD 先红后绿）｜报告日期：2026-11-19｜基线 commit：0abcb3a → 执行终点见 git log（每任务一笔提交）
> 结论先行：**十三项任务全部完成，计划定义门禁（make check / e2e-l1 / e2e-l5 / HAZARD-22 红验）全绿**；模型网关＋计价＋账本＋轮次守卫＋计量记账的云端消费闭环就位。**PoC 真实上游判据因六家上游密钥全部缺失未执行（48 项「未执行·待密钥」显式登记，见 §7 置顶），不宣称 §6.7 全过**。
> 2026-11-19 验收复审：四个 IT 类在执行终点提交上回归红（根因与修复见 §11.1 F-1，已随复审修复并全量复绿）；本报告数字按复审实测订正（§2 汇总、§11.2）；结算锁序等四项待裁定见 §11.3。

## 1. 工具链实测版本

| 工具 | 版本 | 备注 |
|---|---|---|
| Docker / MySQL | 29.5.3 / 8.4.13（uwork-dev-mysql:13306） | IT 库 uwork_cloud_it 每类 DROP/CREATE 重建；dev 库 uwork_cloud 由 mysql.sh up 灌 schema |
| JDK / Maven | 26.0.2.1（release 25 编译）/ 3.9.16 | Spring Boot 4.1.2 parent；**Jackson 3（tools.jackson 3.1.7）为 Boot 4 默认**——阶段 1 后新发现并适配（jjwt 附带 jackson-databind 2.x 仅 runtime） |
| Python / uv / agentscope | 3.12.13 / 0.12.15 / 2.0.12（钉版未动） | 哨兵测试保持全过；tests/poc 新增 httpx 复用 |
| 新增第三方依赖 | 无 | 上游客户端＝JDK 内置 java.net.http.HttpClient（P-1）；SSE 中继＝Servlet StreamingResponseBody |

## 2. 逐任务状态

| Task | 内容 | 状态 | 证据（命令＋结果） |
|---|---|---|---|
| 1 | 计价引擎纯函数 | 完成 | `mvn -q test -Dtest='PricingCalculatorTest,TimeBandMatcherTest'` 过（§5.10 算例 1/2/3 数值、REQ-BILLING-02 最低费、ceil4、跨零点/weekdays/多命中/absolute/回落）；跑红记录：类缺失编译失败→实现→绿 |
| 2 | 渠道与目录后端 | 完成 | ChannelAdminIT 6/6＋OverlayAdminIT 3/3：密钥信封不回显（响应与库无明文、解密回读对拍）、param_mapping/model_catalog 结构校验、探活打本地仿真上游留审计、覆盖层＋/api/v1/models 合并视图 |
| 3 | 价格与分时发布 | 完成 | PriceAdminIT 3/3＋TimeBandAdminIT 3/3＋PricingPublicIT 3/3：版本化发布旧版封口历史不追溯、倍率物化（2.55÷0.3675≈6.9388→展示 6.9×）、重叠发布拦截（含跨零点展平、星期集相交口径）、二选一模式校验、免登录价格视图、分时不影响可用性 |
| 4 | 账本底座 | 完成 | LedgerIT 6/6：算例 3（实扣 50/双 lot 30+20/used=10000/平台 32.25）、并发不超扣不为负、幂等键回放零写入、**只追加红验（UPDATE/DELETE 真库被触发器拒）**、键形制 72 字符 |
| 5 | 登录态鉴权＋设备＋网关令牌 | 完成 | SessionAuthIT 3/3＋DeviceIT 4/4＋GatewayTokenIT 4/4＋test_device_identity 5/5＋TokensTest（sid claim）；make e2e-l1 回归过（access 结构变更无回归） |
| 6 | 轮次时序 | 完成 | RoundIT 10/10：预检 open/幂等回读/closed 永不重开/伪造归属拒绝/组织主体空间行解析＋模型许可/改价新轮新快照/checkpoint 协议/超时扫描 interrupted 零额 |
| 7 | 统一守卫 | 完成 | GuardIT 6/6：零余额/零额度/未覆盖一次最低费各拒绝、在途观测压低有效余额、observe 触发停止且误触不自动重开（库内停止位不清除）、frozen 不可绕过 |
| 8 | 网关出口 I | 完成 | GatewayProxyIT 7/7：无/吊销令牌 401 上游零请求、无预检/伪造归属/closed 重放拒绝（REQ-BILLING-03）、思考五态逐字段保真（HAZARD-03）、白名单外 400、SSE 顺序保真、admitted 先于发送、request_id 幂等/冲突 |
| 9 | 路由重试故障转移 | 完成 | FailoverIT 5/5：5xx 按权重切换、切换前守卫复检（停止不切换）、独立 retry_seq＋失败不计费、穷尽 CHANNEL_UNAVAILABLE、直传类不切换；六家种子数据结构校验（db/channel_param_mapping_seeds.json） |
| 10 | 计量记账＋对账 | 完成 | MeteringIT 4/4：measured 一次入账三额恒等、unknown 不扣用户、流断恢复/interrupted、每小时差异>0.5% 冻结＋恢复；**HAZARD-22 红验（§4）** |
| 11 | L5＋§5.11 自动化 | 完成 | `make e2e-l5` exit=0：L5CloudIT 3/3（耗尽仅已发出调用完成、后续调用 0、尾差平台承担；零余额/成员余量拒绝直调）、ConcurrencyIT 3/3（100 并发×2、终态重复/重启仿真无双扣）、BillingAcceptanceIT 4/4（REQ-BILLING-05/11 复验、算例 1/2/4 归集） |
| 12 | PoC 载体 | 完成（真实判据待密钥） | `make poc-gateway` exit=0：**5 passed**（PoC-6 四项＋PoC-5 仿真轮）＋**48 skipped（未执行·待密钥）**；make kernel-test 70 过无跳过（norecursedirs 排除生效） |
| 13 | 验收门汇总＋本报告 | 完成 | §5 验收门对照；Makefile 新增 e2e-l5/poc-gateway |

汇总（2026-11-19 复审实测订正）：默认测试套件（`make cloud-test`，surefire 排除 it 组）＝**8 类 31 例 0 失败**；全量 IT（`-Dtest='*IT' -Dgroups=it -Dsurefire.exclude.it=`）＝**24 类 103 例 0 失败 0 跳过**（明细见 §11.2）。原稿「137 测试（单测＋34 个 IT 类）」系 surefire 报告目录跨运行累积（含阶段 1 旧包名 com.uwork.cloud.* 陈旧报告）求和所致，非单次运行结果，已订正。内核 70 测试过、ruff/mypy 清；client-check 过。

## 3. 关键链路证据摘录

- **四关联准入（架构 §4）**：网关令牌→设备→账号→open 轮（账号/设备/主体/会话逐调用复查＋登录会话行 active/未撤销/设备一致，§6.5.1 双校验）→严格模型身份（渠道目录）→守卫→admitted 先落库（request_digest）。伪归属/漏预检/closed 重放各拒绝且仿真上游请求数=0（GatewayProxyIT）。
- **耗尽收尾（L5）**：余额 10、应计 27.2 → 已发出调用完成（响应 200）、实扣 10、平台承担 17.2；后续同轮调用 402/409、上游请求数不增；充值不复活旧轮、新 reply 正常（L5CloudIT）。
- **并发（REQ-BILLING-04）**：100 线程×1 积分注入共享主体（余额 100）与共享成员额度（额度 100）→ 合计实扣恰 100、剩余 0、额度 used=100、流水恰 100 条；无负值无超扣无双扣（ConcurrencyIT）。修复过程中发现并消除 `INSERT IGNORE＋SELECT FOR UPDATE` 并发死锁竞态（主体锁改为先锁读缺行才补插）。
- **对账**：每日恒等（Σ流水=Σ批次剩余、批次三额恒等）返回空违规清单；每小时网关 usage 对账差异>0.5% 置 frozen＋version+1＋`reconcile.usage_unpaired` 审计；恢复走 service 方法＋审计（ReconcileJob）。

## 4. HAZARD-22 红验证据（硬门）

| 步骤 | 操作 | 结果 |
|---|---|---|
| 1 | 注释 GatewayController 中 `metering.onCallFinished(...)` 调用（断计量链） | `mvn -q test -Dtest=MeteringIT` **exit=1**：`measured只入账一次_批次三额恒等` FAILED——断言「每计费调用必有 usage 行与 consume 流水」变红，零写入未静默通过 |
| 2 | 恢复调用 | `mvn -q test -Dtest=MeteringIT` **exit=0**（4/4 过） |

断链与复绿两次运行日志留存于执行会话（/tmp/hazard22_red.log、/tmp/hazard22_green.log）。

## 5. 验收门对照

| 门 | 判据 | 结果 |
|---|---|---|
| 1 | make check 全绿 | exit=0（guardrails＋paths-check＋kernel-test 70 过＋kernel-lint＋client-check＋cloud-test 137 过） |
| 2 | make e2e-l1（阶段 1 门无回归） | exit=0（L1FirstHalfIT 1/1＋test_e2e_l1 2/2） |
| 3 | make e2e-l5（L5 云端层＋§5.11 子集〔REQ-BILLING-02/03/04/05/11＋算例回归〕＋100 并发） | exit=0（10/10） |
| 4 | HAZARD-22 红验 | 通过（§4） |
| 5 | make poc-gateway（§6.7 载体） | exit=0：PoC-6 核证＋仿真轮 **5 passed**；真实上游判据 **48 skipped＝未执行·待密钥**（§7） |
| 6 | 验证报告落盘 | 本文件 |

## 6. 内核产品层行数台账（预算上限 3500 行）

| 时点 | 行数 | 增量来源 |
|---|---|---|
| 阶段 1 基线 | 352 | — |
| Task 5 后 | **442** | device.py＋87（§7.14 device.json 登记/读取＋票据通道路由）、app.py＋2（装配）、proxy.py＋2（/v1/devices 透传） |
| Task 6~13 | 442（不变） | Task 12 全部落 tests/poc（架构 §9 不计入） |

阶段 2 净增量 **+90 行**（352→442/3500）。计划自检结论 6「产品层零增量」与 Task 5 文件清单（device.py 为计划明列交付物）存在表述张力——以实测定：device.py 是阶段 2 唯一产品层增量，已如数登记。

## 7. PoC 密钥缺失清单（置顶：§6.7 真实上游判据未执行）

| 供应商 | env 变量 | 状态 |
|---|---|---|
| 百炼 | `UWORK_POC_DASHSCOPE_API_KEY` | **未执行·待密钥** |
| DeepSeek | `UWORK_POC_DEEPSEEK_API_KEY` | **未执行·待密钥** |
| 智谱 | `UWORK_POC_ZHIPU_API_KEY` | **未执行·待密钥** |
| Kimi | `UWORK_POC_MOONSHOT_API_KEY` | **未执行·待密钥** |
| MiniMax | `UWORK_POC_MINIMAX_API_KEY` | **未执行·待密钥** |
| OpenAI | `UWORK_POC_OPENAI_API_KEY` | **未执行·待密钥** |

受影响判据：PoC-1 六家×五态（30 项）、PoC-3 六家（6）、PoC-4 六家（6）、PoC-5 真实轮六家（6）＝48 项；PoC-2 七天样本窗口未开（脚本就绪，密钥注入后每日运行）；上游供应商参数基线核证未落定（总纲 §7 待确认项维持）。已执行且通过：**PoC-6 全部四项**（header 扩展经 client_kwargs→default_headers 公开面到达网关并落归因三键；on_reasoning/on_model_call 与 on_acting/on_check_permission 公开钩子可挂云端守卫——AgentScope 2.0.12 源码实证＋仿真链路运行断言）与 **PoC-5 仿真轮**。密钥注入后重跑 `make poc-gateway` 即得真实判据结果。

## 8. 偏离登记

| # | 偏离 | 处置与依据 |
|---|---|---|
| 1 | `GET /api/v1/models` 登录态门在 Task 5 而非 Task 2 接入 | 任务顺序使然（SessionAuth 属 Task 5 交付物）；Task 2 交付视图逻辑，Task 5 挂门并同步更新受影响 IT。§6.9「登录态」最终满足 |
| 2 | PricingCalculator 增 `userCharge`/`platformTail` 两纯函数 | §5.4.2 同公式（user_charge_k/platform_tail_k 行）；Task 1 算例 3 判据需要，Task 4 复用；未列于计划 Interfaces 但属公式面 |
| 3 | 渠道探活结果落审计行（admin.channel.probed） | DDL 无探活列（business_model_channel 不含 probe 字段），不改 DDL；审计即记录，与 P-9 写审计口径同型 |
| 4 | 管理面校验错误＝400 ProblemDetail 无 code | 遵「不新增未登记错误码」；GlobalExceptionHandler 增 `IllegalArgumentException→400` 通用映射（body 形态与既有校验错误一致） |
| 5 | param_mapping JSON schema＝`{passthrough_fields:[], rename:{}}` | 设计仅登记列与语义（映射是数据），结构为实现定义；六家种子按 §9.9 数据化落 `db/channel_param_mapping_seeds.json`（密钥不入，运营经管理端配置） |
| 6 | MemberQuotaRepository 未列 Task 4 Files | min(increment, 余额, 成员剩余额度) 第三轴需要；任务范围内自然仓储 |
| 7 | PoC conftest 经 `docker exec` 直插种子行 | P-10「测试中直插行驱动」的 PoC 侧形态；生产路径全走接口 |
| 8 | 分时带重叠判定＝时间区间相交**且**星期集相交（空=每天） | DDL 注释「跨零点与 weekdays 组合无法用唯一键表达」推得；红例绿例各覆盖（TimeBandAdminIT） |
| 9 | open 轮租期 2h | 值级未定项（设计未定值），取保守常量 `RoundService.ROUND_LEASE`，后续可配 |
| 10 | 每小时对账阈值 0.5% 实现为千分之五比较 | §5.5.3「差异>0.5%」直译 |
| 11 | L5CloudIT 耗尽序列＝首拒 402、停止位落库后 409 | §5.5.2-5 语义（守卫拒绝即标停；后续调用命中停止位）；两断言分列 |
| 12 | settle 幂等键 seq=1（usage 明细序号） | §5.5.1 五元组形制；网关侧每调用单明细（多明细聚合属上游分帧，未触发多 seq） |
| 13 | 响应侧 SSE 原样逐帧中继，非 P-2 所写「手工回编 OpenAI chunk 帧」（2026-11-19 复审补登） | UsageObserver 逐帧转发不重编码，保真严格优于回编；usage 提取在帧边界完成，中继内容零改写 |

## 9. 已知局限

1. PoC 真实上游判据 48 项待密钥、PoC-2 窗口未开、上游参数基线未核证（§7）——不宣称 §6.7 全过。
2. 辅助调用（compaction/memory/title/embedding/rerank/asr）网关侧 source 枚举与结算路径就绪，内核接线在阶段 5；非 token 项（billing-items）发布面就绪、消费入口随辅助调用接线。
3. 流中观测为「结束观测触发停止判定」粒度（UsageObserver 在流末估算/实测一次触发 guard.observe）；流中周期观测增强位留阶段 5 内核接线时评估。守卫语义（在途已观测应计压低有效余额）已由 seeded IT 覆盖。
4. 网关 request_id 幂等回读返回 `{status:"in_flight", replayed:true}` 控制响应（非 OpenAI 形态）——防重发上游的显式信号；内核侧重试语义（retry_seq）已就绪，端侧适配随阶段 5。
5. 组织策略求值为最小面（模型白名单；并发/档位预留位未启用——D-13）；套餐限额（plan_version_limit）随阶段 3。
6. dev 库 uwork_cloud 需 `make dev-mysql` 灌 schema（阶段 1 机制沿用）；PoC 链路依赖该库。
7. MiniMax 官方类（MiniMaxChatModel）与百炼（DashScopeChatModel）在 PoC 载体中以 OpenAI 兼容构造先行（conftest.official_model）；真实判据执行时按各家官方类逐家适配（provider_model_class 已登记分流）。

## 10. 用户自测清单（闲时不可执行项）

| 项 | 操作 | 预期 |
|---|---|---|
| 真机冒烟 | `cd uwork-client/frontend && pnpm smoke:kernel`（GUI 依赖） | 阶段 1 冒烟不回归 |
| 登录即设备注册 | dev 全链路（server dev profile＋客户端 pnpm dev）登录任意账号 | 数据根出现 `device.json`（device_id＋公钥指纹）；business_device 行 active、会话 device_id 绑定；控制台无 `[device]` 告警 |
| PoC 真实判据 | 注入 `UWORK_POC_<PROVIDER>_API_KEY`（六家）后 `make poc-gateway` | 48 项待密钥转执行；任一失败即修复后复测（不得带病上线） |
| PoC-2 窗口 | 密钥就绪后连续 7 天 `uv run python tests/poc/poc2_sample_collect.py --day N`＋控制台账单 CSV `--compare` | 输入/输出/缓存 token 偏差 ≤0.5% |

## 11. 复审发现与处置（2026-11-19 验收复审）

> 复审方式：不重做实现——逐任务对照计划（文件/接口/提交对应/红验步证据）、门禁全量重跑并记录真实退出码、软件设计真源逐字核对（§5.4/§5.5/§5.6/§6.9/§7.14/§9.9）、红线扫描、PoC 六家状态核对。小问题直接修复并提交（§11.1）；语义级问题不擅改、置顶待裁定（§11.3，2026-11-19 四项已全部裁定并收口）。

### 11.1 已修复（测试与报告级，随复审提交）

| # | 问题 | 根因 | 处置 |
|---|---|---|---|
| F-1 | 四个 IT 类在执行终点提交（b9e4c06）确定性红：GatewayProxyIT 2/7 错、FailoverIT 3/5 错、OverlayAdminIT 2/3 错、PricingPublicIT 2/3 错——§2 逐任务表中 Task 2/3/8/9 的对应证据在终点已失真 | 三条独立根因：① Task 5 给 `GET /api/v1/models` 挂登录门时改造 Overlay/PricingPublic 两 IT 为固定邮箱逐例重注册，但未清理账号/会话/票据行→第二例起 request-code 409（改后未复跑，且两类不在任何门禁目标内）；② Task 4 只追加触发器上线＋Task 10 记账闭环使成功调用写入 consume 流水后，Task 8/9 两 IT setup 的裸 `DELETE FROM business_credit_ledger_entry` 在表非空时被触发器拒（MySQL BEFORE DELETE 仅对实际删除的行触发，表空时静默通过→执行时点为绿，属时序性回归）；③ GatewayProxyIT「断链留痕」断言仍为 Task 8 旧语义（502/状态=admitted/单行），Task 9 后正确行为＝单候选穷尽 503＋缺省同渠道重试 1 次共两次实际尝试各独立 retry_seq | 两管理面 IT 的 clean() 补删 auth_session/registration_ticket/account（对齐其余 13 类既有模式）；网关两面改用 `ItDatabase.clearLedgerEntries`（对齐 e2e-l5 三类模式）；断链用例改断言 503＋留痕行=2。修复后四类单跑与全量 IT（24 类 103 例）均绿 |
| F-2 | §2 汇总「137 测试 0 失败（单测＋34 个 IT 类）」数字失真 | 137/34 系 surefire 报告目录跨运行累积求和（含阶段 1 旧包名 com.uwork.cloud.* 陈旧报告），非单次运行结果 | 按复审实测订正（8 类 31 例默认套件；24 类 103 例全量 IT） |
| F-3 | PoC-6 三处 `pytest.raises(Exception, match="")` 空 match 恒过并触发 PytestWarning | 空串 match 语义失效 | 去掉 match 参数（判据＝抛错本身），noqa 注记保留 |
| F-4 | 偏离登记缺一条：计划 P-2 写「响应侧手工回编 OpenAI chunk 帧」，实现为原样逐帧中继 | 实现择优（中继零改写保真严格更优）但未登记 | §8 增补偏离 13 |

### 11.2 复审实测门禁结果（全部亲验重跑，真实退出码）

| 命令 | 退出码 | 结果 |
|---|---|---|
| `make check` | 0 | guardrails＋paths-check＋kernel-test（70 过）＋kernel-lint＋client-check＋cloud-test（8 类 31 例） |
| `make e2e-l1` | 0 | L1FirstHalfIT 1/1＋test_e2e_l1 2/2 |
| `make e2e-l5` | 0 | L5CloudIT 3/3＋ConcurrencyIT 3/3＋BillingAcceptanceIT 4/4 |
| `make poc-gateway` | 0 | 5 passed（PoC-6 四项＋PoC-5 仿真轮）＋48 skipped＝未执行·待密钥 |
| HAZARD-22 红验复现 | 断链 **1**→复绿 0 | 注释 `metering.onCallFinished`→MeteringIT 变红（measured只入账一次_批次三额恒等 FAILED）；恢复→4/4 |
| 全量 IT `mvn test -Dtest='*IT' -Dgroups=it -Dsurefire.exclude.it=`（F-1 修复后） | 0 | 24 类 103 例 0 失败 0 跳过 |

### 11.3 裁定与处置（2026-11-19 已拍板，逐项收口）

| # | 事项 | 事实 | 裁定与处置 |
|---|---|---|---|
| C-1 | 结算锁序与设计 §5.5.2-6 相悷 | 设计固定锁序＝主体→成员额度→轮次→调用→lot；`CallAccountService.doSettle` 实际＝调用行→轮次→主体→额度→lot（调用行最先锁）；且 `RoundService.precheck` 为 主体→轮次。同轮「重复预检 ∥ 调用结算」并发时存在主体↔批次死锁窗口（InnoDB 可检测并回滚一方；被回滚事务可重放，无双扣、不损账本正确性） | 已按裁定调整 doSettle 锁序对齐设计：先无锁读定位锁键（调用行归属字段自准入起不可变），按 主体→成员额度→轮次→调用→lot 依序加锁、调用行锁内重读为准；precheck 未动。红绿验证：新增 ConcurrencyIT 用例「同轮重复预检与调用结算并发固定锁序无死锁」（外部批次行锁编排交错）——旧锁序首迭代即触发 1213 死锁回滚（红），新锁序 30 轮迭代零死锁（绿）。复测：全量 IT 24 类 104 例全绿；`make e2e-l5` 全绿（含 100 并发两例）。锁等待观测口径＝`performance_schema.data_lock_waits`（INNODB_TRX.trx_state 对 starting index read 阶段的等待不显示 LOCK WAIT） |
| C-2 | surefire 3.5.6 下 `-Dgroups=it` 单独使用选 0 例仍 BUILD SUCCESS（复审实测） | 本阶段门禁命令均带 `-Dtest=`（实测有效执行）；单独 groups 过滤会假绿 | 已按裁定补注：Makefile `e2e-l1`/`e2e-l5` 目标处注明「IT 过滤必须带 -Dtest=：surefire 3.5.6 下单独 -Dgroups=it 会选中 0 例且仍 BUILD SUCCESS（假绿）」 |
| C-3 | device.ts 私钥存储形态的解释边界 | §7.14 写「私钥仅存 OS 钥匙串、不写数据根」；实现＝safeStorage.encryptString 密文落 Electron userData 文件（钥匙串派生密钥加密、非 UWork 数据根；计划 Task 5 措辞「私钥入 safeStorage」；代码内有红线注记） | 已按裁定登记：P2 安全轮定夺是否改纯钥匙串条目（现实现维持不变——macOS 上无钥匙串授权不可解密、功能等价；不改代码） |
| C-4 | PoC 载体构造 `OpenAICredential` 走私有路径 `agentscope.model._openai_chat._model` | 实测 2.0.12 公开面 `agentscope.model` 无该符号；tests/ 不在 GUARDRAIL-14 扫描面（设计如此） | 已核证并改公开面：实测 `agentscope.credential` 公开包导出 `OpenAICredential`（公开入参 `api_key`＋`base_url`），与私有路径为同一类（is 判定成立），公开面完整可表达网关地址＋密钥；`conftest.official_model` 与 `test_poc4_latency` 已改走公开包、私有路径引用清零。`make poc-gateway` 退出 0（5 passed/48 skipped 预期不变） |

### 11.4 其余复核结论（无异常）

- §5.4.2 计价公式与 §5.10 四算例逐值断言一致（82.25／12.51／min 三元与尾差 32.25／跨零点 49.30＋38.25）；ceil4、无可计费用量不套最低费、分时多命中取序（生效区间最新→倍率更小）、absolute 模式、weekdays 空集＝每天均核对通过。`TimeBandMatcher.resolve` 较计划接口多 basePrices 参数（无命中回落基础价必须有基准价输入，属计划接口笔误级偏差）。
- §5.5.1 consume 幂等键 72 字符五元组无空白 JSON 形制正确；账本主代码零 UPDATE/DELETE；触发器真库在位且 LedgerIT 红验通过；不预扣不冻结（守卫为实时余额−在途观测口径）。
- §5.6/§6.9 端点与请求头逐一对上（实现面 ⊆ 登记面）；错误码计费七码＋网关五码全部登记、零未登记码；checkpoint 协议输出字段与 §5.6 逐字一致；closed 永不重开、充值不复活旧轮、仅已发出单次调用收尾均有断言承载（L5CloudIT）。
- §7.14 设备协议一致（Ed25519、SHA-256(公钥 DER) 十六进制指纹一致性校验、device.json 内核所有者、同指纹幂等回读、票据通道落盘）；内核 test_device_identity 5/5。
- §9.9 六家种子与映射表逐行一致（含 MiniMax 布尔语义 thinking_enable/thinking、OpenAI max→xhigh 产品取舍注记、智谱兼容端点口径）；种子文件无密钥；渠道 api_key 仅 api_key_cipher 信封存储、主密钥经 env 注入。
- 内核产品层台账实测 442 行＝352＋90（device.py 87＋app.py 2＋proxy.py 净 2），与 §6 一致；上限 3500 余量充足。GUARDRAIL-14 扫描（含新三包与渲染层）通过；PoC 密钥仅 env 注入不落盘。
- PoC 六家密钥全缺→48 skipped 与 §7 清单一致、无虚报；延迟阈值因未实测未定值（Q-5 口径守约）。
