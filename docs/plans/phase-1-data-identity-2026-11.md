# 阶段 1：数据与身份底座 任务级实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 数据真源（目录树＋双库 schema）与账号体系就位，闭合第一条纵向链路 L1 前半：注册→邮箱验证→登录→进入客户端壳→账号目录就位（US-CLI-01/02/03/05 四条 P0）。

**Architecture:** 云端 uwork-server/（Spring Boot 4.1.2，schema-first JDBC）；客户端后端 uwork-client/backend/（AgentScope 2.0.12 正式装配替换空跑载体，身份桥＋控制面代理）；客户端前端 uwork-client/frontend/（React 19＋AntD 5 登录壳）。控制面单通道：renderer → preload → main → 内核 → uwork-server（架构 §2「产品控制面请求由内核集中访问」）；接口直接对接、消费方自持类型（ADR-022）。

**Tech Stack:** Java 25（release 编译）/ Spring Boot 4.1.2 / spring-boot-starter-jdbc + HikariCP / spring-security-crypto（Argon2id，BouncyCastle）/ jjwt（HMAC JWT）；Python 3.12（uv）/ FastAPI 官方装配；React 19 + AntD 5 + TanStack Query + electron-vite；MySQL 8（Docker 开发容器）+ SQLite。

**Spec:** [implementation-plan-2026-11.md](implementation-plan-2026-11.md) 阶段 1；[software-design/](../design/software-design/README.md) §1（目录树）/§2.3（short_id）/§2.6/§2.7（DDL 唯一真源）/§5.3（主体差异，仅读边界）/§7.1-7.3、§7.5、§7.8、§7.13；[client/](../specs/client/README.md) US-CLI-01/02/03/05 GWT；[architecture.md](../design/architecture.md) §2/§4/ADR-022；[AGENTS.md](../../AGENTS.md)。

## 已定工程决策（本计划拍板，依据注明；与真源冲突以真源为准并回报）

| # | 决策 | 依据 |
|---|---|---|
| P-1 | server 数据访问用 `spring-boot-starter-jdbc`（JdbcTemplate + record 映射），不用 JPA/Hibernate——`cloud_schema.sql` 是表结构唯一真源，禁任何 DDL 自动生成 | 软件设计 §2.7「初始化脚本唯一」、A-6 |
| P-2 | Argon2id 用 `spring-security-crypto` 的 `Argon2PasswordEncoder(65536, 3, 4, 16, 32)` + `bcprov-jdk18on` | 软件设计 §7.5 参数定值 |
| P-3 | access=JWT（jjwt，HMAC-SHA256，15 分钟，claims：`sub`=account_id、`aud`、`pv`=policy_version）；refresh=不透明 256bit 随机串，SHA-256 哈希落 `business_auth_session`，30 天滚动轮换＋复用检测（复用即吊销该链） | 软件设计 §7.5「会话」行 |
| P-4 | short_id 生成：加密安全随机 60bit → base32 小写 12 字符（Java `SecureRandom`/Python `secrets` 各实现一份，同一正则 `^[a-z2-7]{12}$` 断言）；冲突靠 UNIQUE 兜底重生成 | 软件设计 §2.3.1 |
| P-5 | 邮件管道：`MailSender` 接口＋两实现——`DevLogMailSender`（dev/it 默认，验证码写日志与内存测试信箱，供集成测试取码）与 `SmtpMailSender`（读 §7.13 配置，管理面阶段 3 收口）；全部邮件类事件走此单管道 | 软件设计 §7.13 |
| P-6 | 内核票据：主进程启动时生成 32 字节随机密钥经 spawn 环境变量传内核；票据=`base64(account_id).expiry.hmac_sha256(...)`；内核中间件验签后**内部**注入官方 `x-user-id`，入站明文 `x-user-id` 一律剥离并 401 | glossary「内核票据」、SELFBUILD-09、HAZARD-18、OFFICIAL-26 |
| P-7 | 体验套餐自动发放（US-CLI-44，DECISION-29）**不属本阶段**（总纲归阶段 3 套餐面）；本阶段注册事务完成后仅写审计，发放挂点留待阶段 3 以域事件接入 | 总纲阶段 3 |
| P-8 | server 测试双层：纯逻辑单测（密码强度/限流窗口/short_id/JWT，不起容器）＋集成测试（`-Dgroups=it`，直调真实接口打 dev MySQL 容器，ADR-022 口径）；不建 mock 契约夹具 | 架构 §13.4、HAZARD-06 |

## 环境事实（2026-11-18 实测）

- Docker CLI 在 `/usr/local/bin/docker`，守护进程需**用户先启动 Docker Desktop**（MySQL 提供方式已裁定 Docker 容器）；本机无 mysql client，一切 mysql 命令走 `docker exec`。
- JDK 26.0.2.1（release 25 编译）、Maven 3.9.16、uv 0.12.15、pnpm 12.4.2、node v25.5.0。
- 阶段 0 遗产：`uwork-client/backend/uwork_kernel/emptyrun.py`（本阶段 Task 10 删除）、`KernelSupervisor`（uwork-client/frontend/src/main/kernel.ts，Task 10 扩展）、Makefile 五门禁、四护栏。

---

### Task 1: 开发 MySQL 容器就绪

**Files:**
- Create: `scripts/dev/mysql.sh`、`uwork-server/src/main/resources/application-dev.properties`

**Interfaces:** Produces: `make dev-mysql`（拉起 mysql:8 容器 `uwork-dev-mysql`，端口 13306，库 `uwork_cloud`，用户 `uwork`/`uwork`，utf8mb4_0900_ai_ci，time_zone UTC）；`make dev-mysql-clean`（销毁）。

- [x] **Step 1: 写脚本**（容器参数：`-e MYSQL_ROOT_PASSWORD=uwork -e MYSQL_DATABASE=uwork_cloud -e MYSQL_USER=uwork -e MYSQL_PASSWORD=uwork --character-set-server=utf8mb4 --collation-server=utf8mb4_0900_ai_ci`；健康检查 `mysqladmin ping` 就绪后输出连接串）
- [x] **Step 2: 用户启动 Docker Desktop 后拉起并验证**

```bash
make dev-mysql
docker exec uwork-dev-mysql mysql -uuwork -puwork -e "SELECT VERSION(), @@character_set_server, @@time_zone;"
```

Expected: `8.4.x/8.0.x`、`utf8mb4`、`0`（UTC，容器加 `--default-time-zone=+00:00`）。

- [x] **Step 3: 提交** `build(server): 开发 MySQL 容器脚本与 dev 配置`

### Task 2: 云端 schema 落地与真库验证（GUARDRAIL-10）

**Files:**
- Create: `uwork-server/src/main/resources/db/cloud_schema.sql`、`uwork-server/src/test/java/com/uwork/server/it/CloudSchemaIT.java`

**Interfaces:**
- Produces: `cloud_schema.sql`＝软件设计 §2.7.1 全部 44 表的**逐字转录**（含前置注释两行与约定注释；不改任何列名/约束/注释）；集成测试从空库执行整脚本并跑探针。

- [x] **Step 1: 转录 DDL**——打开 software-design §2.7.1 代码块，逐表复制进 `uwork-server/src/main/resources/db/cloud_schema.sql`（44 表计数以 §2.6.1 域清单核对：系统 2＋身份 7＋组织 6＋计费 12＋定价 8＋模型网关 4＋目录专家 5）
- [x] **Step 2: 写失败测试**——`CloudSchemaIT`（`@Tag("it")`）：新容器库（每次 DROP/CREATE `uwork_cloud_it`）→ `ScriptUtils.executeSqlScript` 执行整脚本 → 断言 `information_schema.tables` 计数=44、全部 `business_/system_` 前缀（§2.10 判据）、`business_credit_lot` 存在
- [x] **Step 3: 跑红** `cd uwork-server && mvn -q test -Dgroups=it -Dtest=CloudSchemaIT`（Expected: FAIL——脚本尚空/表缺失）
- [x] **Step 4: 跑绿**（Expected: PASS；`make cloud-test` 保持全绿）
- [x] **Step 5: 提交** `build(server): 云端 44 表 schema 与空库验证`

### Task 3: 本地 schema 落地（SQLite 双库）

**Files:**
- Create: `uwork-client/backend/uwork_kernel/schema/local_schema.sql`、`uwork-client/backend/tests/test_local_schema.py`

**Interfaces:**
- Produces: `local_schema.sql`＝§2.7.2 全部 13 张逻辑表转录（SQLite 方言；platform.db 全量）；`init_databases(account_dir: Path) -> None`（uwork_kernel/db.py：建 platform.db＋install.db 裁剪表，幂等）。install.db 只含 `business_capability_install`、`business_capability_install_operation`（按 §2.7.2 裁剪规则；若该节定义不同以其为准）。

- [x] **Step 1: 转录 §2.7.2 DDL** → `uwork_kernel/schema/local_schema.sql`（13 表计数核对 §2.6.2；P1 位表 `business_automation_task_*` 与 `business_space_member` 照建不删）
- [x] **Step 2: 写失败测试**——`test_local_schema.py`：`init_databases(tmp)` 后断言两库表集合与 §2.6.2 一致、全部 `business_/system_` 前缀、`business_audit_outbox` 存在；重复调用幂等
- [x] **Step 3: 跑红** `cd uwork-client/backend && uv run pytest tests/test_local_schema.py -q`
- [x] **Step 4: 实现 `uwork_kernel/db.py`（aiosqlite 执行脚本、`PRAGMA foreign_keys=ON`）→ 跑绿**
- [x] **Step 5: 提交** `feat(kernel): 本地 13 表 schema 与双库初始化`

### Task 4: runtime_paths 生成器与一致性护栏（GUARDRAIL-05）

**Files:**
- Create: `tools/gen_runtime_paths.py`、`uwork-client/backend/uwork_kernel/runtime_paths.py`（生成物）、`uwork-client/frontend/src/main/paths.ts`（生成物）
- Modify: `Makefile`（`paths-check`：重生成＋`git diff --exit-code`，并入 `check`）

**Interfaces:**
- Produces: 内核 `runtime_paths.py` 导出 `DATA_ROOT`、`ACCOUNTS_ROOT`、`account_dir(account_id: str) -> Path`、`capabilities_dir(kind: str) -> Path` 等；前端 `paths.ts` 同构常量。数据根：生产 `~/.uwork`、开发 `~/.uwork-dev`（env `UWORK_DATA_ROOT` 覆盖，测试用）。

- [x] **Step 1: 写生成器**——`tools/gen_runtime_paths.py` 内含规范路径清单（结构化数据，源自 §1.3/§1.4），并**解析 software-design/ §1.3 代码块**做一致性比对（树中路径 ⊆ 清单；新增目录先改设计再生成，§1.6 规则 4）；双端生成 Python/TS 两产物
- [x] **Step 2: 写失败测试**——`uwork-client/backend/tests/test_runtime_paths.py`：常量与 §1.3 抽样断言（`accounts/<key>/platform.db`、`capabilities/skills/<id>/`、`quarantine/`）；`account_dir` 拒绝非 `^[a-z2-7]{12}$` 键（§2.3.4 目录名规则）
- [x] **Step 3: 跑红 → 生成 → 跑绿**；`make paths-check` 入 `make check`
- [x] **Step 4: 红验**——手改生成物一行 → `make paths-check` exit=1 → 还原
- [x] **Step 5: 提交** `feat(build): runtime_paths 生成器与一致性护栏`

### Task 5: server 基建（short_id/Argon2/JWT/JWT/JDBC/错误码）

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/shared/`（`ShortId.java`、`PasswordHasher.java`、`Tokens.java`、`ClockHolder.java`）、`uwork-server/src/main/java/com/uwork/server/api/ApiError.java`（错误码常量登记处）、`uwork-server/src/test/java/com/uwork/server/shared/*Test.java`
- Modify: `uwork-server/pom.xml`（+jjwt api/impl/jackson、spring-security-crypto、bcprov-jdk18on、spring-boot-starter-jdbc、`com.mysql:mysql-connector-j`）；`GlobalExceptionHandler` 挪包至 `com.uwork.server.api` 并扩展 `ApiException`（携带 code/status/detail）

**Interfaces:**
- Produces: `ShortId.next()` → `^[a-z2-7]{12}$`；`PasswordHasher.encode/raw/verify`（Argon2id 65536/3/4/16/32）；`Tokens.issueAccess(accountId, policyVersion)` → JWT、`parse(token)` → claims、`newRefresh()` → 44 字符随机；`ApiException(code, status, detail)` → RFC 9457 体（`type/title/status/code/detail/trace_id`，`trace_id`=short_id）。
- 错误码登记＝软件设计 §7.8（2026-11-18 审核轮已补登 6 项：`VERIFICATION_CODE_INVALID`、`VERIFICATION_CODE_RATE_LIMITED`、`WEAK_PASSWORD`、`AUTH_INVALID_CREDENTIALS`、`AUTH_LOCKED`、`AUTH_RESET_TOKEN_INVALID`；`EMAIL_SEND_FAILED` 登记于 §7.13）。`ApiError` 只实现已登记者，不得新增未登记码。

- [x] **Step 0: 包迁移**——存量阶段 0 代码自 `com.uwork.cloud` 整包迁至 `com.uwork.server`（git mv 目录 + package/import 声明 + `ContextTest`/`HealthTest` 引用），`mvn -q test` 全绿后继续；此后全部新代码落 `com.uwork.server.**`。
- [x] **Step 1: 单测先行**（纯逻辑，不起容器）：short_id 正则/唯一性（万次）、密码哈希往返/强度规则（≥10 字符、禁纯数字纯字母、弱口令表）、JWT 往返与过期、refresh 格式
- [x] **Step 2: 跑红 → 实现 → 跑绿** `cd uwork-server && mvn -q test`
- [x] **Step 3: 提交** `feat(server): 基建组件与错误码登记`

### Task 6: 公开配置接口（US-CLI-05 服务半边）

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/auth/AuthConfigController.java`、`AuthConfigRepository.java`、`AuthConfigService.java`、`uwork-server/src/test/java/com/uwork/server/it/AuthConfigIT.java`

**Interfaces:**
- Produces: `GET /api/v1/public/auth-config` → `200 {version, login_methods, registration, login_page}`（`Cache-Control: max-age=60`＋`ETag`，`If-None-Match` → 304）；`login_methods.email_password` 与 `registration.email` **恒开常量**（§7.2.3）；配置存 `system_auth_config`（版本行 JSON，读 §2.7.1 该表 DDL 定列；无行时按 §7.2.1 默认合成）。

- [x] **Step 1: 写失败 IT**——GET 返回默认配置；email_password/registration.email 恒开（篡改库行仍恒开，红负例）；304 分支
- [x] **Step 2: 跑红 → 实现（JdbcTemplate 读 system_auth_config，默认合成）→ 跑绿**
- [x] **Step 3: 提交** `feat(server): 公开登录配置接口（恒开常量与缓存口径）`

### Task 7: 邮箱注册（US-CLI-01）

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/auth/`（`RegistrationService.java`、`VerificationCodeService.java`、`AuthController.java`、`AccountRepository.java`、`RegistrationTicketRepository.java`、`dto/*.java`）、`uwork-server/src/test/java/com/uwork/server/it/RegistrationIT.java`

**Interfaces:**
- Produces（端点对齐 §7.8）：`POST /api/v1/auth/register/email/request-code {email}`（6 位/5 分钟/60s 冷却/单邮箱 10 次每日；码哈希落 `business_registration_ticket`，TTL 30 分钟不入账号表）；`POST /api/v1/auth/register/email {email, code, password}` → 同事务建 `business_account`（`email_verified_at=now`、`display_name` 默认）＋写审计＋签发 access+refresh（响应 `{account_id, access_token, refresh_token, expires_in}`）。
- 语义细节（GWT 逐条落测试）：邮箱归一（去空格、小写）后唯一比对 → `ACCOUNT_EMAIL_TAKEN`；仅验证未设密 → 无账号行无令牌（断言查库）；开放注册关 → `REGISTRATION_CLOSED`（直调同拒）；白名单 → `REGISTRATION_DOMAIN_BLOCKED`；弱密码 → 400 `WEAK_PASSWORD`（§7.8 已登记）。

- [x] **Step 1: 写失败 IT**——US-CLI-01 验收标准 7 条＋分场景表 5 条逐条成用例（DevLogMailSender 取码）
- [x] **Step 2: 跑红 → 实现（事务：JdbcTemplate + `@Transactional`；Argon2id；审计行）→ 跑绿**
- [x] **Step 3: 提交** `feat(server): 邮箱注册主路径（US-CLI-01）`

### Task 8: 密码登录与找回（US-CLI-02/03）

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/auth/`（`LoginService.java`、`PasswordResetService.java`、`AuthSessionRepository.java`、`LoginRateLimiter.java`）、`uwork-server/src/test/java/com/uwork/server/it/LoginIT.java`、`PasswordResetIT.java`

**Interfaces:**
- Produces: `POST /api/v1/auth/login/email {email, password}` → 会话签发（refresh 落 `business_auth_session`：哈希、`policy_version`、30 天、轮换）；连续 5 次/15 分钟锁定并审计（单账号）＋单 IP 20 次/小时；防枚举文案（`AUTH_INVALID_CREDENTIALS` 不区分账号/密码错）；方式关 → `AUTH_METHOD_DISABLED`。找回：`POST /api/v1/auth/password/reset {email}`（恒回 202 防枚举；在册则发一次性链接 token 哈希 30 分钟）；`POST /api/v1/auth/password/reset/confirm {token, new_password}` → Argon2id 更新＋`policy_version+1`＋该账号全部旧 refresh 失效（复用检测同置失效）。
- 边界登记：无密码账号登录（US-CLI-02 验收第 3 条）——本阶段仅邮箱注册、必设密码，无密码账号态不存在；登录服务对「无密码身份」返回 `AUTH_INVALID_CREDENTIALS`＋响应附引导标记，微信通道（P1）启用后语义生效。

- [x] **Step 1: 写失败 IT**——US-CLI-02 验收 6 条＋US-CLI-03 验收 3 条（含「重置后旧 refresh 全失效」负例：旧 token 调 `/auth/refresh` → 401）
- [x] **Step 2: 跑红 → 实现 → 跑绿**（刷新端点 `POST /api/v1/auth/refresh` 本任务一并落：轮换＋复用检测）
- [x] **Step 3: 提交** `feat(server): 密码登录、锁定与找回（US-CLI-02/03）`

### Task 9: 邮件管道与审计最小面

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/mail/`（`MailSender.java`、`DevLogMailSender.java`、`SmtpMailSender.java`、`MailMessage.java`）、`uwork-server/src/main/java/com/uwork/server/audit/AuditService.java`、`uwork-server/src/test/java/com/uwork/server/it/AuditIT.java`

**Interfaces:**
- Produces: `MailSender.send(to, subject, body)`（异步、失败 `EMAIL_SEND_FAILED` 审计；`DevLogMailSender` 内存信箱供测试）；`AuditService.append(event_type, account_id?, ip, detail_json)` → `system_audit_event` 只追加（INSERT only）。若 §2.7.1 `system_audit_event` DDL 含链校验列，按列写入初值（链校验完整实现属阶段 3 对账面，本阶段登记）。

- [x] **Step 1: 写失败 IT**——注册/登录成功失败/锁定/重置各写审计行；`UPDATE/DELETE system_audit_event` 被 DB 层拒绝或无代码路径（探针按 §2.10「账本只追加」同型思路，SQLite 侧无 SIGNAL 则以「服务仅暴露 append」＋代码扫描断言）
- [x] **Step 2: 跑红 → 实现 → 跑绿；提交** `feat(server): 统一邮件管道与审计最小面`

### Task 10: 内核身份桥与正式装配（替换 emptyrun）

**Files:**
- Create: `uwork-client/backend/uwork_kernel/app.py`（正式装配入口）、`uwork-client/backend/uwork_kernel/identity.py`（票据校验）、`uwork-client/backend/uwork_kernel/proxy.py`（控制面代理）、`uwork-client/backend/tests/test_identity_bridge.py`
- Delete: `uwork-client/backend/uwork_kernel/emptyrun.py`
- Modify: `uwork-client/frontend/src/main/kernel.ts`（spawn 传票据密钥 env `UWORK_KERNEL_SECRET`、健康检查走 `/health` 带票据）、`uwork-client/frontend/src/main/index.ts`

**Interfaces:**
- Produces: `python -m uwork_kernel.app --port N`（读 `UWORK_DATA_ROOT`/`UWORK_KERNEL_SECRET` env）；ASGI 中间件链＝官方 `create_app(...)` 外裹 `TicketMiddleware`（验 `X-UWork-Kernel-Ticket` → 注入 `x-user-id`；无票据/明文 `x-user-id` → 401）＋产品路由 `/v1/**`（FastAPI 子应用挂载；**先核证 create_app 官方挂载参数（OFFICIAL-01/EVIDENCE-01），无公开挂载位则回报裁定，不自研平行 HTTP 层**）。控制面代理：`/v1/auth/**`、`/v1/public/**` → server `/api/v1/**`（httpx `trust_env=False`，透传 RFC 9457 错误体）。登录成功回调：`account_dir` 创建＋`init_databases`（Task 3）。内核预算台账：本任务产品层行数登记进验证报告。

- [x] **Step 1: 写失败测试**——无票据请求 `/health` → 401；伪造票据 → 401；持票（测试内 HMAC 造票）→ 200；明文 `x-user-id` 直调业务端点 → 401（HAZARD-18 负例）；代理转发注册请求到起在本地的 server 测试桩（`uvicorn` 起真 server？不——内核测试用 `httpx.MockTransport` 会违反 HAZARD-06？此处桩是内核单测的**被代理方替身**，仅验证转发逻辑；server 真实对接在 Task 12 链路集成）
- [x] **Step 2: 跑红 → 实现 → 跑绿**；删除 emptyrun.py 前先迁移依赖面：`tests/conftest.py` 与 `tests/test_official_skeleton.py` 改用 `uwork_kernel.app` 的装配工厂（空跑判据保留）；`kernel.ts` spawn 目标显式改 `python -m uwork_kernel.app` 并附 `UWORK_KERNEL_SECRET`/`UWORK_DATA_ROOT` env；`make kernel-test kernel-lint client-check` 全绿
- [x] **Step 3: 红验**——`pnpm smoke:kernel` 改造后仍 `SMOKE_PASS`（KernelSupervisor 改用正式装配＋票据）
- [x] **Step 4: 提交** `feat(kernel): 身份桥、控制面代理与正式装配`

### Task 11: 客户端登录壳（US-CLI-05 渲染＋US-CLI-01/02/03 页面）

**Files:**
- Create: `uwork-client/frontend/src/renderer/`（`App.tsx`、`pages/Login.tsx`、`Register.tsx`、`Forgot.tsx`、`api.ts`、`authStore.ts`）、`uwork-client/frontend/src/preload/index.ts`（auth IPC 面）、`uwork-client/frontend/src/main/auth.ts`（票据签发＋refresh 存 `safeStorage`）
- Modify: `uwork-client/frontend/package.json`（+react、react-dom、antd、@tanstack/react-query、react-router；devDeps +@types/react(-dom)）、`tsconfig`（jsx）、`index.html` 挂 React 根

**Interfaces:**
- preload 暴露 `window.uwork.auth.requestCode/email`、`register`、`login`、`reset`、`resetConfirm`、`getAuthConfig`（ipc → main → 内核 `/v1/**`；renderer 零 electron 导入，GUARDRAIL-14）。
- 页面判据（GWT 落 UI）：登录/注册页经 `getAuthConfig` 渲染（关的方式不展示或置灰＋说明；登录页默认方式与顺序按 `login_page.default_method`/`method_order`）；auth-config 客户端缓存 ≤60s（TanStack Query staleTime 60，过期刷新即生效）；验证码按钮 60s 倒计时；密码强度即时提示；错误在字段下方（标签在上）；登录/找回失败文案不区分账号/密码错；注册页非法邮箱即时报错不发请求。登录成功 → 主壳页（显示账号邮箱＋数据根路径）。「仅微信未设密引导设密」属通道 P1 场景，本阶段无该账号态、不适用。

- [x] **Step 1: 装依赖＋搭栈**（electron-vite renderer React 模板接线）
- [x] **Step 2: 页面与 IPC 实现**（按上述判据逐条；AntD Form 规则化校验）
- [x] **Step 3: `pnpm typecheck`＋`pnpm build`＋`pnpm dev` 人工金路径走查（注册→登录→找回→锁定文案）**
- [x] **Step 4: 提交** `feat(client): 登录壳（按平台配置渲染，US-CLI-01/02/03/05）`

### Task 12: L1 前半链路集成与验收门

**Files:**
- Create: `uwork-server/src/test/java/com/uwork/server/it/L1FirstHalfIT.java`、`uwork-client/backend/tests/test_e2e_l1.py`、`docs/reports/verify-phase1-data-identity-2026-11.md（历史件，已清理）`
- Modify: `Makefile`（`e2e-l1`：起 dev-mysql＋server（dev profile）＋内核 → 跑两侧链路测试）

**Interfaces:** 验收门=总纲阶段 1 行：L1 前半 E2E＋GUARDRAIL-19 红验＋HAZARD-18 负例。

- [x] **Step 1: server 侧链路 IT**——request-code（DevLogMailSender 取码）→ register → login → refresh 轮换 → reset → 旧 refresh 401，全程审计行断言
- [x] **Step 2: 内核侧链路测试**——真起 server（`dev` profile 进程，测试内 spawn `mvn spring-boot:run` 或 jar）→ 内核代理全流程（票据签发→注册→登录→账号目录与 platform.db 就位断言）
- [x] **Step 3: 红验两枚**——①GUARDRAIL-19：链路后对 `~/.uwork-dev/**` 全树扫描断言无密码哈希外泄/凭证明文/票据密钥落盘（密钥仅进程内存与 env）；②HAZARD-18：无票据直调内核业务端点 401（Task 10 已单测，此处链路级复验）
- [x] **Step 4: `make check && make e2e-l1 && cd uwork-client/frontend && pnpm smoke:kernel` 全绿；内核产品层行数台账登记**
- [x] **Step 5: 写验证报告**（结构对齐阶段 0 报告：工具版本/逐任务状态/链路证据/红验证据/偏离登记/已知局限——UI 金路径人工走查记录列入）
- [x] **Step 6: 提交** `test: L1 前半链路集成与阶段 1 验证报告`

---

## 自检结论（编写时已核）

1. **需求对齐**：US-CLI-01（Task 7 七条验收逐条）、US-CLI-02（Task 8 六条）、US-CLI-03（Task 8 三条）、US-CLI-05（Task 6 服务半边＋Task 11 渲染半边）全部有承载；判据原文不复制、以故事文件为准。
2. **设计对齐**：DDL 不转录进本计划（Task 2/3 以软件设计 §2.7 为唯一真源逐字转录成文件）；§7.2.3 恒开常量、§7.5 全表（Argon2id 参数/限流/会话/防枚举/审计）、§7.8 端点与错误码、§7.13 单管道、§1.3 目录树、§2.3 short_id 均有落点。
3. **范围纪律**：体验套餐发放（P-7）、组织邀请注册（§7.4，阶段 4）、管理端配置界面（阶段 3）、邮件真实投递（dev 用 LogMailSender）均明确不属本阶段。
4. **类型一致**：`ShortId`/`PasswordHasher`/`Tokens`/`MailSender`/`init_databases`/`account_dir`/preload auth 面签名在 Interfaces 固定，跨任务一致。
