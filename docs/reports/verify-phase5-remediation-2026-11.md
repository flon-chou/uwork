# 阶段 5 修复轮验证报告（复审发现处置）

> **类型**：验证报告（修复轮·随修随录）
> **日期**：2026-11-23
> **范围**：[audit-phase5-client-core-2026-11.md](audit-phase5-client-core-2026-11.md) 所列 **4 项高危＋8 项中危**全部修复；13 项低危按裁定留后续轮（§5）。真源：审核报告＋[verify-phase5-client-core-2026-11.md](verify-phase5-client-core-2026-11.md)＋[software-design.md](../design/software-design.md)（本轮登记回写 4 处，见 §3）。
> **口径**：M-8 计价时点经裁定＝「一切未完成付款的，都不做数」（下单仅预览、回调时点复算）；M-2 经裁定＝真接安装链（退出拉起已验签安装器，打包态真机验收随阶段 6 BL-1）。

## 1. 修复台账

### 内核域（uwork_kernel；backend pytest 296 例＝原 280＋16 例新增 tests/test_remediation_phase5.py）

| # | 修复 | 落点 | 验证载体 |
|---|---|---|---|
| H-1 | filename 净化函数（拒 `/`、`\`、`..`、控制字符、>255B）统一 kb_import.py 两处落盘；物化后移至云嵌入告知确认之后 | kb_import.py:54/:133/:262、kb_service.py:67/:369 | 红例：绝对路径/穿越名零落盘拒收 |
| H-2 | marketplace 源强制验签 fail-closed：缺签名/缺公钥拒 `CAPABILITY_SIGNATURE_REQUIRED`（§3.17 新码）；公钥经 env `UWORK_PLATFORM_PUBLIC_KEY` 注入；安装载荷增 `signature?`；专家补装随制品回签名（`x-uwork-signature` 头） | installer_guard.py:40/:188、installer_core.py:243、installer_api.py:55/:176、app.py:87/:297、expert_sync.py:50/:340、expert_api.py:78 | 7 例红绿（缺签/缺钥拒、带签过、非市场源不受影响、env 注入） |
| M-5 | 中断恢复对账扩账号库（install.db＋platform.db 双库清点，按 scope/base_dir 参数化） | installer_recover.py:216/:263、installer_api.py:140 | 账号域滞留恢复正反例 2 例 |
| M-6 | L1 黑名单补 `/private/var`、`/tmp`、`/private/tmp`（resolve 双形态） | spaces_folders.py:71-73 | 绑定 /tmp、/var 拒绝红例 |
| M-7 | 迁移导入 `os.walk(followlinks=False)`，软链一律拒收记 `skipped_symlinks` 明细 | migration_import.py:228/:85/:200/:304 | 软链不入包红例 |

### 跨域接缝（主审亲修；两侧测试共锚防再失配）

| # | 事项 | 落点 |
|---|---|---|
| V-1 | **验签覆盖面对齐**：云端 ArtifactSigner 签的是制品 sha256 摘要字节，内核原对全文件字节验签——真链签名必败。内核改对 `bytes.fromhex(digest)` 验签；三处测试面同约定改签摘要（test_remediation_phase5/test_installer_core/test_expert_sync） | installer_guard.py 验签块＋三测试文件 |
| V-2 | **签名透传接缝**：客户端下载编排捕获响应头 `X-UWork-Signature` 传入内核安装载荷（此前零传参即 fail-closed 拒装） | frontend/src/main/capabilities.ts:64-69 |

### 前端域（frontend；vitest 23 文件/125 例＝原 109＋16、tsc 0 错、SMOKE_PASS；已随并行会话 c57a28e 入库）

| # | 修复 | 落点 |
|---|---|---|
| H-4 | 会话工作台接线：main `chat:enter`（创建/复用会话＋可选空间绑定→SSE `/sessions/{id}/stream`）；Home/Workspace 入口进参数路由；Chat 挂载 `open`/卸载 `close` | main/chat.ts、renderer Home/Workspace/Chat.tsx、preload chat.enter、useEnterChat.ts |
| H-5 | 消耗尾部改读 `type`（服务端真形），测试桩对齐 | Chat.tsx:99-104 |
| M-1 | feed Ed25519 平台签名验签（内置公钥＋规范化串）、URL https 白名单（`UWORK_UPDATER_ALLOW_INSECURE_URL` 显式放行 Fake 源）、二次拉取 60s 超时；篡改 feed/篡改包/挂死源三红例 | updater.ts:78/:136 |
| M-2 | 真接安装链：确认→detached 拉起已验签安装器（darwin `open`/win32/linux 分派）→优雅停内核→退出；electron-updater 依赖移除；设置页文案对齐 | installer-launch.ts、updater-ipc.ts:75-86 |
| M-3 | 升级下单复用 PaymentQrModal 支付闭环（code_url 不再丢弃），失败如实提示可重试 | MySubscriptionCard.tsx |
| M-4 | 「留统筹」桥收口：kb 七 handler（/v1/kb）＋settings models/preferences/savePreferences（断网回退快照）＋preload 白名单；Knowledge/Settings 消费真实桥并保留缺桥显式提示 | main/kb.ts、settings-ipc.ts、preload/index.ts |

### 云端域（uwork-server；mvn 全量 BUILD SUCCESS、PersonalSubscriptionIT 9 例＋PersonalOrderIT 6 例 0 失败）

| # | 修复 | 落点 |
|---|---|---|
| M-8 | 计价时点：upgrade 单以回调时点 clock 复算差价（`payableAtCallback`）；实付＝复算则按复算值入账＋`order.amount_reconciled` 审计；实付≠复算置 payment_conflict（conflict_reason 含双方金额）；下单预览与回调复算共享 `proratedUpgradeDiff` 算式（§5.3 公式不变） | OrderService.java:278-313/:537-640 |
| H-2 云端半边 | 市场消费面下发签名：下载响应头 `X-UWork-Signature`＋版本 DTO `signature` 字段（与发布侧同源） | CapabilityMarketController.java:92/:123 |

## 2. 门禁矩阵（修复轮收官复跑，2026-11-23）

| 门 | 结果 | 证据 |
|---|---|---|
| make guardrails（含 GUARDRAIL-16 预算） | ✅ | 产品层 9,575/9,600、单文件最大 400/400 |
| backend pytest/ruff/mypy | ✅ | 296 passed；ruff 零错；mypy 39 文件零问题 |
| client typecheck/vitest/smoke:kernel | ✅ | 0 错；23 文件/125 例全过；SMOKE_PASS agentscope=2.0.12 |
| console-check | ✅（零改动基线） | 本轮无 console 写入，沿 [audit 报告](audit-phase5-client-core-2026-11.md) §2 全绿基线 |
| cloud mvn 全量 | ✅ | BUILD SUCCESS（51 例；IT 组默认排除）＋受影响 IT 11 类 71 例 0 失败 |
| e2e-l1/l2/l4/l5/l6/l10 | ✅ | 六门退出码全 0（l2 内核侧 23 例含签名强制后的市场安装链） |

## 3. 设计登记回写（本轮）

1. §3.17 错误码块：**签名强制口径**（marketplace 必签＋公钥 env 注入＋`CAPABILITY_SIGNATURE_REQUIRED`＋签名覆盖面＝sha256 摘要字节＋载荷 `signature?`＋下载头透传）；
2. §3.17 端点表：制品下载端点补 `X-UWork-Signature` 下发登记；
3. §5.3：**计价时点**（M-8 裁定登记，payment_conflict 处置）；
4. §11.3：**签名形态**（feed Ed25519、公钥内置常量、https 白名单、超时）与**安装形态**（退出拉起已验签安装器）。

## 4. 与并行会话的边界记录

- 同日并行会话独立产出：TC-1 预算审计与裁定落地（d8567c9/ba7e000/5fd7a10/d5b24af，上限 9,600＋GUARDRAIL-16 脚本化）、客户端 UI 重设计与内核启动端口预检（c57a28e/f69768c，**含本修复轮前端半边一并入库**）；本报告不对其范围做验收，仅记录其与修复轮的合流。
- 复审报告 [audit-phase5-client-core-2026-11.md](audit-phase5-client-core-2026-11.md) 为处置前快照；本报告为其 §9 建议的执行凭证。

## 5. 遗留清单（移交后续）

| # | 项 | 去向 |
|---|---|---|
| L-01~L-13 | audit §6 低危 13 项（print 残留、假分页、one_time 误写、Instant.parse 500、诊断批量无上限、auto-renew 无锁、serverTimezone 注释矛盾等） | 后续维护轮随修 |
| BL-1~BL-4 | Q-6 真机类与真实渠道阻断 | 沿 verify-phase5 §5 移交阶段 6 |
| — | dompurify@3.5.0 供应链冷却窗（audit §7-E1） | 2026-11-23 22:32 后自解；建议窗口过后冷装 `make check` 复验存档 |
