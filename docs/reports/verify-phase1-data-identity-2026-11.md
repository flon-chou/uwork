# 阶段 1 数据与身份底座验证报告（2026-11）

> 对象：[阶段 1 实施计划](../plans/phase-1-data-identity-2026-11.md) Task 1~12 全量执行结果｜执行方式：单会话顺序执行（executing-plans 口径，TDD 先红后绿）｜报告日期：2026-11-19（执行跨 2026-11-18/19）
> 结论先行：**十二项任务全部完成，六项验收门全绿**。L1 前半链路（注册→邮箱验证→登录→进入客户端壳→账号目录就位，US-CLI-01/02/03/05）已闭环。

## 1. 工具链实测版本

| 工具 | 版本 | 备注 |
|---|---|---|
| Docker / Server | 29.5.3 | mysql:8 镜像实测 8.4.13，utf8mb4，时区 +00:00（语义=UTC 0，显示形态与计划「0」不同） |
| JDK / Maven | 26.0.2.1（release 25）/ 3.9.16 | Spring Boot 4.1.2 parent |
| 新增依赖 | jjwt 0.12.6、spring-security-crypto（Boot BOM）、bcprov-jdk18on 1.80、hutool-all 5.8.38、mysql-connector-j 9.7.0、starter-validation/mail/jdbc | |
| Python / uv | 3.12.13 / 0.12.15 | 新增 httpx>=0.27、pytest-asyncio>=0.24 |
| Node / pnpm / Electron | v24（dev 实测）/ 12.4.2 / 45.3.3 | 新增 react/react-dom 19、antd 6.7.1、@tanstack/react-query、react-router 8.5.1 |
| agentscope | 2.0.12（钉版未动） | 哨兵 37 项保持全过 |

## 2. 逐任务状态

| Task | 内容 | 状态 | 证据 |
|---|---|---|---|
| 1 | 开发 MySQL 容器 | 完成 | `make dev-mysql`；SELECT 实测 8.4.13/utf8mb4/+00:00；dev profile 数据源 |
| 2 | 云端 44 表 schema | 完成 | CloudSchemaIT 空库整脚本→44 表/前缀/credit_lot 探针全过 |
| 3 | 本地 13 表 schema | 完成 | test_local_schema：platform.db 13 表全集＋install.db 裁剪两表两索引＋幂等 |
| 4 | runtime_paths 生成器 | 完成 | 树⊆清单比对（GUARDRAIL-05）；paths-check 入 make check；手改生成物红验 exit=1 |
| 5 | server 基建 | 完成 | Step 0 包迁移 com.uwork.server；ShortId/PasswordHasher/Tokens/ApiError/ApiException 单测 18/18 |
| 6 | 公开配置接口 | 完成 | AuthConfigIT 3/3：默认合成、恒开红负例（篡改库行仍开）、ETag 304 |
| 7 | 邮箱注册 | 完成 | RegistrationIT 9/9（US-CLI-01 验收 7 条＋分场景；归一/限流/白名单/无半账号态） |
| 8 | 登录与找回 | 完成 | LoginIT 7/7＋PasswordResetIT 3/3（锁定/防枚举/IP 限流/轮换复用/恒开负例/旧 refresh 全失效） |
| 9 | 邮件管道与审计 | 完成 | AuditIT 2/2：全旅程审计行＋只追加探针（无 UPDATE/DELETE 路径、id 全 short_id） |
| 10 | 内核身份桥 | 完成 | test_identity_bridge 9/9；emptyrun 删除；SMOKE_PASS（§5） |
| 11 | 客户端登录壳 | 完成 | typecheck/build 过＋金路径人工走查（§4） |
| 12 | 链路集成与验收门 | 完成 | make check / make e2e-l1 / smoke 全绿；本报告 |

## 3. L1 前半链路证据

**server 侧（L1FirstHalfIT，直调真库）**：request-code→register（会话#1）→login（会话#2）→refresh 轮换→复用旧 refresh 401→password/reset→confirm（policy_version+1）→轮换后与注册会话 refresh 全部 401→新密码登录 200；审计行 account.registered×1、auth.login×2、auth.password_reset_requested×1、auth.password_reset×1。`Tests run: 1, Failures: 0`。

**内核侧（test_e2e_l1.py，真起 server:18080＋内核:18999）**：无票据直调 /sessions/ 401（HAZARD-18 链路级）→免票据代理面发码→注册（account_id 12 位）→**accounts/<id>/platform.db＋install.db 就位断言**（business_audit_outbox 在表）→登录→轮换→复用 401→重置→旧 refresh 401→新密码登录。`2 passed`（链路＋GUARDRAIL-19）。

## 4. UI 金路径人工走查记录（computer-use 实操，dev 全链路：Electron dev server＋内核 spawn＋server dev profile＋MySQL 容器）

| 步骤 | 操作 | 结果 |
|---|---|---|
| 1 | 打开登录页 | 按	auth-config 渲染：唯一启用 Tab「邮箱密码登录」、未开放方式不展示、标签在上 |
| 2 | 注册页输入 `bad-email` 后点获取验证码 | 字段下方「邮箱格式不正确」，请求未发出（US-CLI-01） |
| 3 | 合法邮箱点获取验证码 | 按钮变「58s 后重发」（60s 倒计时）；server DevLog 收到 6 位码 |
| 4 | 密码填 `12345678901` | 即时提示「不能是纯数字」（US-CLI-01 强度） |
| 5 | 合法密码提交 | 注册成功→主壳页：邮箱、账号 ID `jatx7zrlkkdf`（12 位 short_id）、数据根 `/Users/flonchou/.uwork-dev`；账号目录 platform.db 落盘核实 |
| 6 | 退出→错误密码登录 | 「邮箱或密码错误」（防枚举统一文案） |
| 7 | 找回页提交任意未注册邮箱 | 统一文案「若该邮箱已注册，将收到…」（不泄露存在性）＋令牌粘贴输入区 |

走查中发现并当场修复：package.json 缺 `main` 入口、dev 模式未接 `ELECTRON_RENDERER_URL`、react-router 8 需显式 `<BrowserRouter>`、vite deps 陈旧缓存致 Router 上下文报错、**dev 库 `uwork_cloud` 无 schema**（mysql.sh `up` 补幂等灌 schema，44 表）。

## 5. 验收门对照

| 门 | 判据 | 结果 |
|---|---|---|
| 1 | `make check` 全绿（含 paths-check） | exit=0（guardrails＋paths-check＋kernel-test 63 过＋kernel-lint＋client-check＋cloud-test） |
| 2 | L1 前半 E2E（server IT＋内核代理链路） | `make e2e-l1` exit=0（L1FirstHalfIT 1/1＋test_e2e_l1 2/2） |
| 3 | GUARDRAIL-19 红验 | `test_guardrail_19_data_root_clean`：E2E 数据根全树扫描无 `$argon2id$`/refresh_token 字样/票据密钥（base64 与原始字节）落盘 |
| 4 | HAZARD-18 负例 | 内核单测 4 例（无票/伪造/过期/篡改 401、明文 x-user-id 剥离）＋E2E 链路级复验 401 |
| 5 | `pnpm smoke:kernel` | `SMOKE_PASS agentscope=2.0.12`（正式装配＋票据后） |
| 6 | 验证报告 | 本文件 |

## 6. 内核产品层行数台账（预算上限 3500 行）

| 模块 | 行数 |
|---|---|
| app.py（正式装配） | 72 |
| db.py（双库初始化） | 43 |
| identity.py（票据与中间件） | 105 |
| proxy.py（控制面代理） | 90 |
| runtime_paths.py（生成物） | 42 |
| **合计** | **352** |

## 7. 偏离登记

1. **§2.7.1 `business_usage_record.precision` 为 MySQL 8 保留字**，真库不可执行。转录产物对列名与 CHECK 引用加反引号转义（语义不变）；设计正文已于 2026-11-19 修正（提交 5d40b9f，与转录产物一致）。
2. **`@@time_zone` 显示形态为 `+00:00`** 而计划 Expected 写「0」，语义同为 UTC，容器参数按计划 `--default-time-zone=+00:00`。
3. **Task 7/9 计划内前置**：邮件单管道（MailSender/DevLogMailSender）与 AuditService 随 Task 7 落地（Task 7 IT 取码依赖），Task 9 补 SmtpMailSender、profile 装配边界与 AuditIT；文件落点与 Interfaces 签名不变。
4. **Argon2PasswordEncoder 实参顺序**为 `(saltLength=16, hashLength=32, parallelism=4, memory=65536, iterations=3)`，数值集合与 P-2/§7.5 一致（构造器顺序不同）。
5. **登录成功审计为 2 次**的链路断言：注册会话签发不写 auth.login（语义=登录动作），非缺失。
6. **每日验证码窗口按 UTC 日界**（`truncatedTo(DAYS)`）实现；§7.3.1 未规定时区口径，与全库 UTC 存储一致。
7. **邮件正文令牌格式**：找回邮件以一次性令牌（base64url 43 字符）交付，未交付可点击 URL——客户端找回页路由属后续阶段，令牌粘贴输入已满足 US-CLI-03 语义（一次性、30 分钟、哈希存储）。

## 8. 已知局限

1. refresh 会话凭证仅存主进程内存（safeStorage 可用性检测就绪）；持久化须先在软件设计 §1.3 登记凭证文件位（§1.6 规则 4），归阶段 2 账号面。当前重启客户端需重新登录。
2. 官方 engine.db 随 create_app 单实例落于数据根（阶段 0 同款），多账号 per-account engine.db 切换属账号切换面（阶段 2）；账号目录内 platform.db/install.db 边界已按 §2.7.2 落位。
3. 注册/登录签发的 `business_auth_session.device_id` 为 NULL（设备注册链路阶段 2 接入；DDL 注释的「网关拒绝无设备绑定」属模型网关调用面，非登录面）。
4. `system_audit_event` 链校验列（chain_index/entry_hash/prev_hash）本阶段写 NULL 初值，完整哈希链与对账面属阶段 3；只追加性当前以「服务面无 UPDATE/DELETE 路径」保证（DDL 无触发器）。
5. E2E（test_e2e_l1）直连 dev 真库，邮箱以时间戳后缀保证幂等；`make e2e-l1` 依赖 Docker 容器与本机 mvn/uv。
6. SmtpMailSender 为条件装配骨架（`uwork.mail.provider=smtp` 激活），真实投递与凭证信封加密属阶段 3 管理面。

## 9. 验收后修正

无（本报告落盘前未发现需回写设计或需求的修正项；§7-1 的设计正文修正建议移交设计侧排期）。
