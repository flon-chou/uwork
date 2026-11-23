# 阶段 5 全面复审报告（客户端核心能力）

> **类型**：审核报告（独立复审·只审不改）
> **日期**：2026-11-23
> **范围**：`f40010a..8b4a850` 共 77 提交（167 文件、+30,286/−217）；其后并行预算审核会话落地 TC-1 瘦身轮（5fd7a10）与裁定 B（d5b24af，上限 9,600＋GUARDRAIL-16 脚本化）——本报告全部高危/中危项已在瘦身轮后的 HEAD 逐条复核，结论以 §4/§5 各行「HEAD 复核」为准（未复核条目默认以 8b4a850 行号引用）
> **方法**：全量门禁本机独立重跑（非引用报告结论）＋三域并行代码评审（内核/云端/前端；高危项主审亲验源码坐实）＋验证报告声明逐项核对＋预算台账独立复算
> **真源对照**：[phase-5-client-core-2026-11.md](../plans/phase-5-client-core-2026-11.md)、[verify-phase5-client-core-2026-11.md](verify-phase5-client-core-2026-11.md)、[software-design.md](../design/software-design.md)

## 1. 结论摘要

- **门禁可复现**：全部十门独立重跑通过（§2），含 e2e-l1/l2/l4/l5/l6/l10 与双冒烟；两处环境事件已归因关闭（冷装供应链冷却窗、负载假红）。
- **发现 4 项高危待修＋8 中危＋13 低危**（§4~§6；原 5 高中 H-3 计费双挂接已由并行瘦身轮顺手修复）。高危集中在：安全特性未接线（制品验签）、KB 导入路径劫持、会话工作台生产链未接通、消耗显示字段错配。
- **验证报告口径修正两处**（§3）：预算总数 9,540（勘误已由并行会话入库）；「43＋1 全闭合」在测试承载层成立，但存在 3 类生产接线缺口未列入遗留清单。
- **云端域质量最好**（1 中 4 低，无高危）；内核与前端域各有一组必须修复后才能视为收口的问题。

## 2. 门禁独立复现（2026-11-23 本机）

| 门 | 结果 | 注记 |
|---|---|---|
| make guardrails 三项＋paths-check | ✅ | GUARDRAIL-06/12/14 全绿 |
| kernel-test | ✅ | 280 passed（123s） |
| kernel-lint | ✅ | ruff 零错＋mypy 38 文件零问题 |
| client-check | ✅* | tsc 0 错＋vitest 22 文件/109 用例全过；*冷装需供应链策略放行（见 §7-E1） |
| console-check＋build | ✅* | typecheck 0 错＋101/101＋build exit 0；*首跑 5 例超时假红（见 §7-E2），静机复跑全绿 |
| cloud-test | ✅ | mvn 全量，输出无失败标记 |
| e2e-l1/l2/l4/l5/l6/l10 | ✅ | 六门全绿（链式推进至 console build 佐证各门退出码 0） |
| smoke:kernel / smoke:identity | ✅ | SMOKE_PASS agentscope=2.0.12；identity 经 T03 驱动器（隔离库＋真实 server 18085） |

## 3. 验证报告声明核对

**通过项**：43＋1 核对表行数与全部所指测试载体存在；设计登记抽查 6 处全命中（§2.7.1 business_diagnostic_event、§5.9 me/balance·me/ledger、§8.2 空间错误码、§9.10 偏好端点、SUBSCRIPTION_NOT_FOUND、DIAGNOSTIC_EVENT_INVALID）；总纲 P-7 补验收口注记落位；计划复选框 59/60（预算项如实未勾）；runtime_paths.py 42 行生成物口径成立；仓库无远程（「未 push」成立）。

**修正项**：

| # | 声明 | 复核结果 |
|---|---|---|
| C-1 | 报告 §4/§8 预算 9,003 | 实测 9,540（`wc -l` 全包 9,582−生成物 42；漏计 billing 530＋db 增量 7）。**已由并行预算审核会话勘误入库**（ba7e000，含 [audit-kernel-budget-2026-11.md](audit-kernel-budget-2026-11.md) 裁定支撑），本审核独立复算确认其数字正确 |
| C-2 | 报告 §8「make check 退出码 0」 | 暖装环境成立；**冷装在冷却窗内不可复现**（§7-E1）。属可复现性缺口而非虚报 |
| C-3 | 报告 §7「43＋1 全闭合」 | 测试承载层成立；但 US-CLI-53（会话工作台生产入口未接，§4-H4）、US-CLI-75/22~24 部分（kb/偏好桥缺失，§5-M4）、US-CLI-43⑨ Chat 尾部（字段错配，§4-H5）属生产接线缺口，**建议验证报告 §5 遗留清单补登** |

## 4. 高危（5 项，全部主审亲验源码坐实）

| # | 位置 | 问题与影响 | 建议 |
|---|---|---|---|
| H-1 | [kb_import.py:236](../../uwork-client/backend/uwork_kernel/kb_import.py)、[:118](../../uwork-client/backend/uwork_kernel/kb_import.py) | `materialize_b64` 以 `temp_dir / filename` 落盘：filename 为绝对路径（如 `/etc/…`）时直接替换前缀、`..` 可穿越——IPC 载体 b64 内容可写任意已存在目录；`raw/{doc_id}_{filename}` 同型未净化；且物化先于云嵌入告知（disclosure）执行。**HEAD 复核：仍成立** | filename 净化函数统一两处落盘（纯 basename＋长度上限＋拒 `/`、`\`、`..`）；物化后移至告知确认之后 |
| H-2 | [installer_guard.py:187](../../uwork-client/backend/uwork_kernel/installer_guard.py)、[installer_api.py:127](../../uwork-client/backend/uwork_kernel/installer_api.py) | 签名/公钥任一缺省即**跳过验证继续放行**；生产全链（install 端点无 signature 字段、app 装配未注入 platform_public_key、自定义能力/专家补装均未传）零传参——Ed25519 验签仅单测可达。T-b01「制品安全门·Ed25519 验签」宣称与实际不符。**HEAD 复核：仍成立** | marketplace 源强制签名（缺签即拒）＋装配注入公钥；非市场源显式白名单放行并留痕 |
| H-3 | [app.py:188](../../uwork-client/backend/uwork_kernel/app.py) | （8b4a850 时）`billing_factory` 两次 extend：工厂每调新建实例→每轮双 checkpoint、双 /close、重复 billing_stopped 事件；账面正确仅靠云端幂等兜底。**HEAD 复核：已由并行瘦身轮（5fd7a10）修复**——现仅单次挂接（:188），建议随修复轮补一条「单实例」断言防回归 | 已修复；补防回归断言 |
| H-4 | [Home.tsx:78](../../uwork-client/frontend/src/renderer/src/pages/Home.tsx)、[App.tsx:91](../../uwork-client/frontend/src/renderer/src/App.tsx) | 会话工作台整链未接线：`chat.open/close` 全仓零调用，无人构造 `/chat/:sessionId/:agentId`；唯一入口按钮进裸 `/chat` 空态——生产环境 SSE 流永不开启，AntD X 消息流/打断收尾仅测试桩可达。**HEAD 复核：仍成立** | Chat 挂载按路由参数调 `open`、卸载 `close`；工作空间/首页补「进入会话」导航 |
| H-5 | [Chat.tsx:89](../../uwork-client/frontend/src/renderer/src/pages/Chat.tsx)、[MeBillingController.java:86](../../uwork-server/src/main/java/com/uwork/server/billing/MeBillingController.java) | 消耗尾部读 `item.entry_type`，服务端输出 `entry_type AS type`——匹配恒空，「本轮消耗」恒显「结算中」；Chat.test 桩用同错字段致断言恒绿（桩掩盖）。**HEAD 复核：仍成立** | 改读 `type`；测试桩对齐服务端真形（me/ledger 集成断言） |

## 5. 中危（8 项）

| # | 位置 | 问题 | 证据 |
|---|---|---|---|
| M-1 | [updater.ts:126](../../uwork-client/frontend/src/main/updater.ts) | 更新包 URL 与 sha256 出自**同一 feed JSON**——哈希仅防传输损坏、防不了篡改；§11.3 平台签名未实现；`entry.url` 无 scheme 白名单、二次 fetch 无超时 | 亲验 |
| M-2 | [updater-ipc.ts:73](../../uwork-client/frontend/src/main/updater-ipc.ts)、Settings.tsx | 「安装确认」仅返回 confirmed 不安装，设置页文案却承诺「退出并安装…保留回滚位」；electron-updater 已入依赖零使用 | 亲验 |
| M-3 | [MySubscriptionCard.tsx:149](../../uwork-client/frontend/src/renderer/src/components/MySubscriptionCard.tsx) | 升级下单 `void createOrder(...)` 丢弃 code_url，不进支付弹窗——「支付差价升级」无支付途径（PlansSection 有完整链未复用） | 亲验 |
| M-4 | preload/index.ts、[Knowledge.tsx:130](../../uwork-client/frontend/src/renderer/src/pages/Knowledge.tsx) | 「留统筹」接线债未收口：preload 未暴露 `kb` 与 `settings.models/preferences` 桥；知识库页自曝「通道未接线」提示但建库动作无效、偏好域空白。验证报告 §3 多处偏离点（T-c02/c03/c05/c07/c08）在 T-z 收官后仍开放且未列入 §5 遗留清单 | 亲验＋报告对照 |
| M-5 | [installer_core.py:99](../../uwork-client/backend/uwork_kernel/installer_core.py)、[installer_recover.py:222](../../uwork-client/backend/uwork_kernel/installer_recover.py) | 账号域安装状态落 `platform.db`，中断恢复对账只读 `install.db`——账号域安装崩溃后该能力永久滞留 `CAPABILITY_OPERATION_IN_PROGRESS`。**HEAD 复核：仍成立**（:114/:222） | 亲验 |
| M-6 | [spaces_folders.py:57](../../uwork-client/backend/uwork_kernel/spaces_folders.py) | L1 系统目录黑名单按 resolve 后路径比对（:258），表内缺 `/private/var`、`/tmp`、`/private/tmp`（macOS symlink 解析形态）——系统目录可被绑定为执行根。**HEAD 复核：仍成立** | 亲验 |
| M-7 | [migration_import.py:217](../../uwork-client/backend/uwork_kernel/migration_import.py) | 旧能力扫描 `rglob("*")`＋`is_file()` 跟随符号链接——链接目标内容（如 ~/.ssh 文件）会被打进制品装入能力目录，违背「制品是不可信输入」方向。**HEAD 复核：仍成立** | 亲验 |
| M-8 | [OrderService.java:540](../../uwork-server/src/main/java/com/uwork/server/billing/OrderService.java) | 升级差价剩余天数按**下单时刻**截断锁定，§5.3 公式锚定「变更支付日」——拖延支付按过期天数多收；`Duration.toDays()` 截断另有半日级偏差（方向向用户少算） | 代理审（云端域） |

## 6. 低危（13 项，随修不阻断）

1. [billing_round.py:209](../../uwork-client/backend/uwork_kernel/billing_round.py) 遗留 `print` 调试（含云端响应片段，违反日志纪律）；
2. billing_round.py:268-277 幂等重放返回在途轮但不 touch 云端租期，注释与实现不符；
3. custom_capability.py:137 rollback `to_version` 未校验，可路径逃逸读任意 zip；
4. installer_guard.py:212 peek 先整读 capability.json 后才三防（本地 OOM 面）；billing_gate.py:191/space_policy.py:287 ASGI 体缓冲无上限；
5. LedgerTable.tsx:100-106 `pagination={false}` 且只取第 0 页——「分页」仅前 20 条可见；
6. App.tsx:82/96 重复 `/settings` 路由（后者死代码）；
7. OrderService.java:111-114 试用占位账号购 one_time 充值包误写 `subscription_id/expected_revision`（履约侧短路，无资金影响；建议判定加 `billing_cycle != one_time`）；
8. DiagnosticsQueryService.java:36/40 `Instant.parse` 异常未映射——非法时间参数落 500 应 400；
9. 诊断上送 events 批量无上限、逐条 INSERT 未包事务（先验后写已压低风险；沿审计上送既有形态）；
10. MeBillingController.java:163-177 auto-renew 前值读→写→审计无锁无事务（既有问题，个人面沿组织面同型）；
11. application-dev.yml `serverTimezone=Asia/Shanghai` 与文件头「时间统一 UTC」注释矛盾（既有）；
12. billing.ts:79 ledger page/size 未编码拼接（沿 org.ts 既有形制）；
13. index.html 无 CSP、BrowserWindow 未显式 `contextIsolation/sandbox`（Electron 默认安全，建议显式固化）。

## 7. 环境事件与归因（非阶段 5 缺陷，留痕）

| # | 事件 | 归因 |
|---|---|---|
| E1 | 冷装 `pnpm install` 拒 `dompurify@3.5.0`（ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION）→ client-check 段红 | 0e0d074（T-a07）经 @ant-design/x→mermaid 11.17.2 引入发布当日（2026-11-22T14:32Z）的 dompurify；pnpm 12 默认 24h 供应链冷却策略对**每次** pnpm 调用校验 lockfile。T-z 验证为暖装环境未触发。窗口今晚 22:32（UTC+8）后自解；或显式 `pnpm --config.minimum-release-age=0` 放行（本审核复现即用此法，仅本地生效）。根治可考虑 pnpm overrides 钉 3.4.x |
| E2 | console-check 首跑 5 例失败（PlansPage/ExpertsPage/ModelPages/ReconcilePage/EnterprisePages，均 30s 超时形态） | 当时机上四路并行（e2e 六门＋三评审代理＋并行预算会话）；五例全为阶段 3/4 既有测试非阶段 5 改动面；静机复跑 101/101 全绿——判定负载假红 |
| E3 | smoke:identity 裸跑红（`UWORK_SMOKE_SERVER_URL 未设置`） | 该门按 T03 驱动器形态执行（自起隔离库真实 server 后注入 env）；经驱动器复现 SMOKE_PASS |

## 8. 已核实无恙面

- **内核安全边界**：zip 三防完备（绝对/穿越/盘符/深度/条目/压缩比/符号链接全拒＋safe_extract 逐条重验）；制品目录白名单＋resolve 归一；capability_id/plugin_id 全链 base32 双端核对；隐私红线达标（诊断纯白名单元数据、人设仅内存 TTL、连接器只存 key_ref、内核不持账号凭据）；SQL 全参数化。
- **工程铁律**：产品代码零私有模块导入、零 monkeypatch；单文件 ≤400 全达标（恰 400×3：spaces_folders/installer_recover/expert_sync——零余量，下次改动即触门，提请注意）；渲染层全量 grep 零 electron 导入。
- **云端域**：RFC 9457 全量无包装残留、Hutool 优先无自造轮子、无跨端资产引用；试用转化 CAS+唯一索引避冲突、迟到回调 payment_conflict 不吞款；催缴/到期个人参数化无互相误入；端点/错误码/DDL 登记完备（49 表对齐）；IT 库级强断言无弱断言。
- **测试纪律**：L1/L5 计费 E2E 真断言金额与收尾语义；BV-2/BV-5 数据源真实消费；vitest 用例普遍断言用户可见行为与负例；文案中文平实、阻断不冒称。

## 9. 处置建议

1. **修复优先序**：H-1/H-2/H-4/H-5 必修（H-2 决定「验签」宣称真伪、H-4 决定会话工作台可用性；H-3 已由瘦身轮修复）；M-3/M-4/M-5/M-6 建议随修；M-1/M-2 与 §11.3 更新安全口径合并处置；M-8 需产品拍板（限时关单 or 回调复算）。
2. **验证报告补登**：§5 遗留清单建议增「生产接线债」三条（会话入口/KB·偏好桥/Chat 尾部——对应 C-3），避免阶段 6 以「全闭合」口径漏接。
3. **TC-1 预算裁定**：不本报告重复展开，见 [audit-kernel-budget-2026-11.md](audit-kernel-budget-2026-11.md)（瘦身盘子与四选项）。
4. **dompurify 冷却窗**：按 §7-E1 两选一处置；建议在窗口过后做一次冷装 `make check` 复验存档。
