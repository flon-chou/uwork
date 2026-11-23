# 运营端双入口与运营账号管理整改计划 v2（2026-11）

> 状态=已实施并并入 main（2026-11-23；分支 `feat/ops-dual-entrance` 经不快进合并为 `b925445`，合并后 main 的树与已验证的分支 HEAD `aede22d` 一致；dev 库重建、真机浏览器走查仍待执行。执行审核与计划—代码偏差处置见 §10，验证证据见 [verify-ops-console-dual-entrance-2026-11.md](../reports/verify-ops-console-dual-entrance-2026-11.md)） ｜ v1=双入口＋脚本 bootstrap（已废）；v2 按用户细化要求重写：**数据库 Flyway 迁移化、去「体验套餐」种子、种子化超管运营账号、任务细化到文件级**
> 裁定链=2026-11-23 ①前后端双入口＋管理端改密/授权能力 ②DB 去脏种子＋Flyway＋超管初始化数据
> 关联=[software-design.md §2.7.1/§7.8/§7.10](../design/software-design.md)、[console-ui.md §2/§5.1/§5.2](../design/console-ui.md)

## 0. 裁定与边界

| # | 内容 |
|---|---|
| 裁定-1 | 前后端双入口：企业 `/login`（公共端点）＋运营 `/ops/login`（独立运营登录端点）；管理端不再消费公共登录会话 |
| 裁定-2 | 数据库迁移化（Flyway）；`cloud_schema.sql` 的体验套餐两行种子删除；新增**种子化超管运营账号**（首个 operator 开箱可登） |
| 边界-1 | D-04 不动：账号只能经注册产生，管理端「新增运营账号」＝对已注册账号授予 `platform_role`；直接建号仅限 Flyway 种子首账号 |
| 边界-2 | operator 兼任普通用户/组织成员不冲突：公共端点行为不变，客户端登录不受影响 |
| 边界-3 | `scripts/dev/operator.sh` 退役删除（bootstrap 职责移交 Flyway 种子；后续授权走管理端 /accounts） |
| 部署项 | 运营入口与 `/api/v1/admin/**` 建议仅政务网/内网可达（登记部署说明，不属本计划验收） |

## 1. T1 数据库 Flyway 迁移化

**依赖**：`uwork-server/pom.xml` 增 `flyway-core`＋`flyway-mysql`（版本随 Spring Boot BOM）。

**迁移目录** `uwork-server/src/main/resources/db/migration/`：

| 文件 | 内容 |
|---|---|
| `V1__init_schema.sql` | 现 `cloud_schema.sql` 全量迁入（表/视图/触发器），**删除 L661-664 体验套餐两行 INSERT**（`business_plan`/`business_plan_version`） |
| `V2__admin_session_channel.sql` | `ALTER TABLE business_auth_session ADD COLUMN channel VARCHAR(16) NOT NULL DEFAULT 'user' CHECK (channel IN ('user','admin'))` |
| `V3__seed_bootstrap_admin.sql` | 超管运营账号 INSERT（`business_account`：`id='ops000000001'`、`primary_email='super@uwork.io'`、`email_verified_at=NOW(6)`、`password_hash`=BCrypt(`UWork@2026`)、`display_name='平台运营'`、`platform_role='operator'`）＋`system_audit_event` bootstrap 审计行（`actor_type='system'`、`actor_id='bootstrap'`、`action='operator.bootstrap'`） |

**配置**：`application.yml` 增 `spring.flyway.locations=classpath:db/migration`；**不开 baseline-on-migrate**（未发布，全环境净库起，存量 dev/test 库一次性重建）。

**`cloud_schema.sql` 删除＋引用方改造**：

| 引用方 | 改造 |
|---|---|
| `ItDatabase.rebuildTables()` | 表级 DROP 保留（含 `flyway_schema_history`）；`ScriptUtils` 执行改为 Flyway API：`Flyway.configure().dataSource(DB_URL,"uwork","uwork").load().migrate()` |
| `uwork-client/backend/tests/cloud_stack.py` | `run_schema()` 改调 `./mvnw -f uwork-server/pom.xml org.flywaydb:flyway-maven-plugin:migrate -Dflyway.url=...`（连接参数复用 `_mysql_params` 口径）；`reset_database()` 保留 drop＋recreate，建结构交 migrate |
| `CloudSchemaIT` | 改造为迁移冒烟：断言迁移后关键表存在＋`business_auth_session.channel` 列存在＋种子超管行存在（替代原 schema 脚本一致性断言） |
| `scripts/dev/mysql.sh` | `schema` 子命令保留、底层走 cloud_stack 新实现；`reset` 语义不变 |

**Makefile**：增 `cloud-migrate`（mvnw flyway:migrate）与 `cloud-db-reset`（drop＋recreate＋migrate，白名单限测试库）目标；dev 库 `uwork_cloud` 一次性重建走此目标。

## 2. T2 会话域与运营登录端点

- `SessionService` 签发链路增 `channel` 参数；公共登录（`LoginService`）固定传 `'user'`；refresh 轮换保持原 channel 不漂移（核对 `RefreshTokenRepository` 轮换路径）。
- 新端点（§7.8 登记）：`POST /api/v1/admin/auth/login`，body `{email,password}`：
  1. 复用 `LoginService` 凭据校验/账号锁定/`LoginRateLimiter` IP 限流口径；
  2. 凭据有效后校验 `platform_role`，非 operator → 403 `ADMIN_FORBIDDEN`；
  3. 签发 `channel='admin'` 会话（access/refresh 语义同公共会话）；
  4. 审计 `auth.admin_login`（对齐现行 `auth.login` 审计样式）。
- `AdminAuthInterceptor`：校验 `platform_role='operator'` **＋`channel='admin'`**；channel 不符 → 401 `AUTH_INVALID_CREDENTIALS`（公共令牌打 `/admin/**` 即被拒，爆破面收敛到本端点）。

## 3. T3 运营账号管理端点收口（§7.8 已登记项的实现＋列表端点补登记）

| 端点 | 行为 |
|---|---|
| `GET /api/v1/admin/accounts?query=<邮箱前缀>` | 列表：`{items:[{id,primary_email,display_name,status,platform_role,created_at}]}`（T0 补登记；/accounts 页数据源） |
| `POST /api/v1/admin/accounts/{id}/platform-role` | 授权＝置 `platform_role='operator'`（目标须已注册且未注销） |
| `DELETE /api/v1/admin/accounts/{id}/platform-role` | 回收；负例：回收自身 → `OPERATOR_SELF_REVOCATION_FORBIDDEN`；最后一名在任 operator → `LAST_OPERATOR_PROTECTED` |
| `POST /api/v1/admin/accounts/{id}/disable` · `/restore` | 停用/恢复；负例：最后一名在任 operator 停用 → `LAST_OPERATOR_PROTECTED` |

全部按 §7.10 校验顺序①→④（operator 校验→目标存在未注销→自我保护负例→执行＋审计 before/after）；目标不存在错误码 T0 核对 §7.8，缺则补登记。

## 4. T4 运营改密端点

`PUT /api/v1/admin/me/password`，body `{old_password,new_password}`：旧密码校验（错 → 401 `AUTH_INVALID_CREDENTIALS`）→ `PasswordHasher` 重哈希 → 审计 `operator.password_change`；密码强度沿用注册口径；当前会话不强制失效（最小闭环）。

## 5. 控制台（uwork-console）

**T5 双入口路由与令牌域**：

| 项 | 内容 |
|---|---|
| `/login` 企业入口 | 调 `POST /api/v1/auth/login/email`；成功落 `/ent`（无组织→开通向导） |
| `/ops/login` 运营入口 | 调 `POST /api/v1/admin/auth/login`；成功落 `/ops/overview` |
| 运营域路由前缀 | 全部运营页挂 `/ops` 前缀（`/ops/overview`、`/ops/catalog`、`/ops/plan`、`/ops/accounts`…）；旧无前缀运营路由删除（未发布不留兼容）；企业域维持 `/ent*`；两域无互链 |
| 令牌分储 | `session.ts` 拆 `loginUser`/`loginOps`，localStorage key 分离，`http.ts` 按域携带 |
| 门控收敛 | AdminLayout（F-24 探测）按入口域渲染菜单组：运营入口只渲染运营组（含 /accounts、改密入口）；企业入口只渲染企业组；持错域令牌访问 → 守卫引导对应登录页 |

**T6 `/ops/accounts` 运营账号管理页**：`DataTable` 列表（邮箱/姓名/状态/platform_role/创建时间）＋邮箱前缀检索；行操作授权/回收/停用/恢复（`ConfirmChange` 二次确认，负例错误码透传展示）。

**T7 改密入口**：运营入口右上角用户菜单增「修改密码」Modal（旧/新/确认三字段）→ T4 端点；成功提示＋引导重新登录（可选）。

## 6. T0 设计文档回写（先行）

| 文档 | 变更 |
|---|---|
| software-design.md §7.10 | bootstrap 改判：Flyway V3 种子首账号（替代部署脚本）；「不设人工提升入口」→「后续授权/回收走管理端 /accounts」；operator.sh 退役注记 |
| software-design.md §7.8 | 登记 `POST /api/v1/admin/auth/login`、`PUT /api/v1/admin/me/password`、`GET /api/v1/admin/accounts`；admin 会话域口径（channel 校验）与错误码注记 |
| software-design.md §2.7.1 | `business_auth_session` 增 `channel` 列；建库方式改 Flyway（迁移目录为唯一真源，`cloud_schema.sql` 删除） |
| software-design.md §5.3 | 体验套餐初始化来源改判：种子行删除，trial 版本经运营端配置发布（US-PLT-10 对齐；DECISION-29 发放口径不变） |
| console-ui.md §2/§5.1/§5.2 | 双入口 IA（`/login`、`/ops/login`、`/ops` 前缀路由表）；`/accounts` 占位转实现；两份登录页形态 |

## 7. 测试矩阵与验收

**服务端 IT**（新建/改造，均真库直调）：

| 用例 | 判据 |
|---|---|
| `AdminLoginIT` | 种子超登登录成功（session 行 `channel='admin'` 断言）；非 operator 403；密码错走锁定限流；**公共端点令牌调 `/api/v1/admin/accounts` → 401** |
| `AdminAccountsIT` | 授权/回收/停用/恢复全正负例（自我回收/最后一名保护）＋审计 before/after 断言；列表检索 |
| `AdminPasswordIT` | 改密正负例；改密后旧密码登录拒、新密码可登 |
| `CloudSchemaIT`（改造） | 迁移冒烟：表结构＋channel 列＋种子超管行 |
| `TrialGrantIT` | 自建夹具不受影响，原样跑绿 |
| 既有 IT 全量 | `make cloud-test` 绿（trial 相关断言排查：无 published trial 时注册不发放——除 TrialGrantIT 外无断言依赖，跑通即证） |

**e2e**：`make e2e-l1` 链路在无种子下先经运营端点发布体验套餐再注册发放（D-3）。

**console**：组件测试——双入口路由分流、令牌域隔离（企业令牌访问运营路由被引导）、/accounts 操作流（含负例错误展示）、改密 Modal；`make console-check` 绿。

**门禁**：`make check` 全绿；`make guardrails` 零命中。

**V-终验**：净库 `make cloud-db-reset` → 服务启动 Flyway 建库 → 种子超管经 `/ops/login` 登录 → 改密 → 授权一个新注册账号为 operator → 新 operator 登录可管 → 回收其角色后 admin API 403。

## 8. D 项待拍板

| # | 项 | 结论 |
|---|---|---|
| D-1 | 种子超管凭证 | **已裁定（2026-11-23）**：`super@uwork.io` / `UWork@2026`（BCrypt 哈希落 V3，明文登记 docs 部署节；首登后改密） |
| D-2 | `application.yml` 默认库名 `agentcore` → `uwork_cloud`（历史残留） | 顺带清掉 |
| D-3 | e2e-l1 无种子前置 | e2e 脚本先经运营端点发布体验套餐（对齐 US-PLT-10 真实流程） |

## 9. 风险与缓解

| 风险 | 缓解 |
|---|---|
| Flyway 迁移含触发器/视图，MySQL DDL 隐式提交致失败半执行 | dev 期失败即 `cloud-db-reset` 重建；迁移文件评审＋冒烟 IT 把关 |
| IT 并行泳道多库名与 Flyway | `ItDatabase` 已按注入 URL 解析库名，Flyway API 同 URL，无冲突 |
| refresh 轮换 channel 漂移 | T2 显式核对轮换路径＋AdminLoginIT 断言刷新后仍 admin 域 |
| 存量 dev/test 库无 flyway_schema_history | 未发布无兼容包袱：一次性重建（边界已裁定） |
| e2e/其它用例隐性依赖 trial 种子 | 测试矩阵全量跑绿即证；排查项已列 |

## 10. 执行审核（实施代理逐批登记，2026-11-23）

> 本节为执行期审核记录，不改写 §0～§9 裁定正文。落点复核发现的计划—代码事实偏差逐项登记（证据＋候选处置＋所选项与理由）；批次执行记录按批追加，提交哈希汇总见收尾报告 `docs/reports/verify-ops-console-dual-entrance-2026-11.md`。

### 10.1 落点复核结论

**矛盾项（计划判据与代码事实不一致）**

| # | 项 | 证据 | 候选处置 | 所选与理由 |
|---|---|---|---|---|
| X-1 | V3 种子哈希算法 | 计划 §1 V3 与 D-1 写 `BCrypt(UWork@2026)`；代码事实 `PasswordHasher`=`Argon2PasswordEncoder(16,32,4,65536,3)`（`uwork-server/src/main/java/com/uwork/server/shared/PasswordHasher.java`），software-design §7.5 登记「Argon2id 唯一算法、无旧 BCrypt 兼容升级路径」；`Argon2PasswordEncoder.matches` 对非 `$argon2` 前缀的哈希恒为假 | ① 字面落 BCrypt 哈希；② 落 Argon2id 同款哈希（`PasswordHasher.encode` 生成）；③ 给校验加 BCrypt 兼容分支 | **选 ②**。① 使首个运营账号无法登录（§7 `AdminLoginIT`「种子超登登录成功」与 V-终验首步即败）；③ 直接违反 §7.5 既有设计。任务书 §5 的指令为条件式（「先读 `PasswordHasher` 配置，用同款生成」），读后同款即 Argon2id。② 保持 D-1 裁定值（凭证 `super@uwork.io`/`UWork@2026`＋开箱可登＋首登后改密）不变，仅把计划对算法的误述对齐设计真源；§7.10「部署与初始化」如实登记。**回退成本**：V3 一行哈希＋重建库 |

**偏差项（事实性偏差，不涉裁定值）**

| # | 项 | 事实 | 处置 |
|---|---|---|---|
| X-2 | 批次 0「计划入库」 | 计划文件已随 `d2b20b0` 新增、`9a71b75` 升 v2 入库（已跟踪） | 无内容可提交，不建空提交；`make guardrails` 基线 EXIT=0 作为批次 0 验证 |
| X-3 | 体验套餐种子行号 | 实际 `cloud_schema.sql` L675-680（注释 2 行＋INSERT 4 物理行），非 L661-664 | 按内容定位迁出 V1（V1 主体 673 行与设计文档 §2.7.1 镜像逐行一致，唯一差异为 V2 的 channel 行） |
| X-4 | 「表/视图/触发器」 | 现脚本无视图；触发器 2 个（`ledger_no_update`/`ledger_no_delete`，单语句、无 DELIMITER） | V1 原样迁入 |
| X-5 | `make cloud-test` 覆盖面 | `cloud-test`=`mvn -q test`，pom `surefire.exclude.it=it` 默认排除 `it` 组，不执行任何 `*IT` | 服务端批次收口＝`make cloud-test`＋全量 IT（`mvn -q test -Dtest='*IT' -Dgroups=it -Dsurefire.exclude.it=`）双绿，计数取 surefire 报告 |
| X-6 | `flyway:migrate` 可用性 | 仅加 `flyway-core`/`flyway-mysql` 依赖时，命令行直调 `org.flywaydb:flyway-maven-plugin:migrate` 缺数据库支持与驱动；且 Maven 对插件依赖不套用依赖管理，缺版本即 POM 解析失败 | pom 声明 `flyway-maven-plugin`（版本随 Boot BOM），插件依赖 `flyway-mysql`＋`mysql-connector-j` 显式取 BOM 属性 `${flyway.version}`/`${mysql.version}` |
| X-7 | Flyway 依赖落法 | Spring Boot 4 的 Flyway 自动配置在独立模块 `spring-boot-flyway`，仅加 `flyway-core` 不触发启动迁移 | 依赖落 `spring-boot-starter-flyway`（含自动配置模块与 flyway-core）＋`flyway-mysql`，版本均随 Boot BOM（12.4.0） |

**未覆盖项的落地选择**

| # | 项 | 所选与理由 |
|---|---|---|
| Y-1 | 拦截器与运营登录端点 | 拦截器挂 `/api/v1/admin/**`，不排除登录端点则自锁：`excludePathPatterns("/api/v1/admin/auth/login")` |
| Y-2 | 拦截器校验顺序 | role 先（非 operator → 403 `ADMIN_FORBIDDEN`，§7.8 既有登记与既有 IT 断言不变）、channel 后（operator＋非 `admin` 域 → 401） |
| Y-3 | 既有 IT 的 operator 令牌 | 35 个 IT 经 `ItAccounts.registerOperator` 取公共令牌调管理端，T2 后必 401：改共享助手经运营登录端点换 `admin` 域令牌，既有 IT 断言与用例零改动 |
| Y-4 | 限流计数口径 | IP 限流按入口分别计（合并会把既有 IT 推过 20 次/小时阈值）；账号失败锁定按两入口合计（更严、零波及） |
| Y-5 | 运营改密的会话语义 | 既有 `updatePasswordAndBumpPolicy` 必递增 `policy_version`（会话即失效），与 T4「当前会话不强制失效」冲突：新增不递增的 `updatePassword` |
| Y-6 | 目标账号不存在的错误码 | §7.8 无账号寻址码：T0 补登记 `ACCOUNT_NOT_FOUND`（404；已注销并入，不暴露存在性） |
| Y-7 | 停用后的残留会话 | `SessionAuth` 不校验账号 status，停用不撤会话则残留管理端 access 最长 15 分钟可用：停用同事务撤销该账号全部稳定会话 |
| Y-8 | 「最后一名在任 operator」判定 | 仅当操作减少在任集合时判定（操作后在任计数须 ≥ 1）；operator 行锁串行化 |
| Y-9 | `cloud-db-reset` 白名单与 dev 库 | 计划并写「白名单限测试库」与「dev 库走此目标」：测试库默认放行，dev 库须 `CLOUD_DB=uwork_cloud`＋`UWORK_DEV_DB_CONFIRM=uwork_cloud` 双要素；「drop＋recreate」按既有表级 DROP 口径（不 DROP DATABASE，errno 3678 竞态） |
| Y-10 | T3 审计 action 命名 | `operator.role.granted`/`operator.role.revoked`/`operator.disabled`/`operator.restored` |
| Y-11 | console 令牌 key | 企业域沿用 `console_access_token`（企业入口即原公共登录路径），运营域 `console_ops_access_token` |
| Y-12 | 公共端点对 `admin` 域会话 | 不校验 channel（最小闭环；边界-2 公共端点行为不变） |
| Y-13 | 种子凭证明文落点 | software-design 无独立「部署说明节」：落 §7.10「部署与初始化」 |
| Y-14 | 运营入口登录方式 | 运营登录端点 body 固定 `{email,password}`：`/ops/login` 仅邮箱密码，不按 auth-config 渲染其他方式 |
| Y-15 | platform.md §1.2 IA 示意 | 引用 `/overview` 与旧登录口径，为直接受影响的需求侧示意：同步两行（T0 清单外） |
| Y-16 | 运营账号写操作的并发串行化 | `business_account.platform_role` 无索引（V1 结构不改），operator 行锁读为短事务内的全表行锁（毫秒级）；账号量大时须加索引迁移（演进位，不在本计划） |
| Y-17 | 运营改密的旧密尝试限流 | 计划 T4 未列（最小闭环）：未加限流，仅 denied 留痕；与公共改密「同量级限流」（§7.5）的对齐登记移交 |
| Y-18 | 运营账号列表的规模与可见范围 | 计划只定 `{items:[…]}`：已注销不列（与寻址 404 同口径）、创建时间倒序至多 200 行、前缀归一大小写不敏感——已回写 §7.8 |
| Y-19 | 改密 401 与前端会话失效语义冲突 | T4 裁定「旧密码错 → 401 AUTH_INVALID_CREDENTIALS」，而 console HTTP 封装既有口径为「带令牌 401＝会话失效（清令牌＋跳登录）」——输错旧密码会被登出且看不到文案。处置：封装增显式选项 `rawUnauthorized`（该 401 原样抛出问题体，不清令牌不跳转），仅改密调用使用；已回写 §7.8。候选①改服务端状态码（违裁定，未选）、②前端特判（所选） |
| Y-20 | StatusTag 注册表登记 | 账号状态 `locked` 归入「待处理」语义（时钟形/警示色，文案「已锁定」）；账号页对 `active` 以 label 覆盖为「正常」——console-ui §6.1 适用列同步 |

### 10.2 批次执行记录

| 批次 | 验证证据 | 备注 |
|---|---|---|
| 0 | `make guardrails` EXIT=0（06/12/14/16 四项通过） | 计划已入库（X-2），无提交 |
| 1 | `make guardrails` EXIT=0（含 GUARDRAIL-12 链接检查）；三份设计文档与术语表改动逐 hunk 目检 | 回写 software-design §2.7.1/§2.8/§2.9/§5.3/§7.5/§7.8/§7.10、console-ui §2/§5.1/§5.2/§5.3/§7/§11、platform §1.2；glossary 先登记「运营账号/会话域/首个运营账号/运营入口·企业入口」。提交 `f6e67d4` |
| 2 | `make cloud-test` EXIT=0（surefire 11 类 51 例，0 失败 0 错误）；全量 IT EXIT=0（surefire 67 类 365 例，0 失败 0 错误 0 跳过）；`CloudSchemaIT` 4 例含服务启动自动迁移直证；`make cloud-migrate`、`make cloud-db-reset` 实测 EXIT=0；白名单红验（`agentcore_prod` 与未确认的 `uwork_cloud` 被拒）；`pytest tests/test_e2e_l1.py` 2 passed（dev 服务启动迁移路径）；`make guardrails`、`make kernel-lint` EXIT=0 | 依赖落法见 X-6/X-7。**批次间中间态**：L1 后半 `test_e2e_l1b.py` 依赖已迁出的 trial 种子与 operator 公共令牌，批次 7 D-3 收口前为红（`make e2e-l1` 该段）。提交 `19d2ffb` |
| 3 | `make cloud-test` EXIT=0（surefire 11 类 51 例）；全量 IT EXIT=0（surefire 68 类 373 例，0 失败 0 错误 0 跳过）；新增 `AdminLoginIT` 8 例；`make guardrails` EXIT=0 | 既有 35 个经 `ItAccounts.registerOperator` 取令牌的 IT 断言与用例零改动通过（Y-3）；`DualProductLineIT` 端点登记清单补 `POST /api/v1/admin/auth/login`。**判据落点说明**：「公共端点令牌调管理端 → 401」本批以既有端点 `/api/v1/admin/audit-events` 为采样（`/api/v1/admin/accounts` 于批次 4 实现，届时补该路径断言）。提交 `2dd9cc1` |
| 4 | `make cloud-test` EXIT=0（surefire 11 类 51 例）；全量 IT EXIT=0（surefire 70 类 385 例，0 失败 0 错误 0 跳过）；新增 `AdminAccountsIT` 8 例（含并发互回收红验）、`AdminPasswordIT` 4 例；`AdminLoginIT` 补 `/api/v1/admin/accounts` 的 401 断言；`AdminPermissionIT` 全端点采样纳入 6 个新端点；`make guardrails` EXIT=0 | 自我保护两码 `OPERATOR_SELF_REVOCATION_FORBIDDEN`/`LAST_OPERATOR_PROTECTED` 为 §7.8 既有登记，本批落码；`ACCOUNT_NOT_FOUND` 按 T0 登记落码。提交 `33e59c3` |
| 5 | `make console-check` EXIT=0（typecheck 通过；vitest 119 例全过，基线 101＋新增 18）；`pnpm build` EXIT=0（构建产物不入库）；`make guardrails` EXIT=0 | 令牌 key 取舍见 Y-11。既有 `Login.test`／`http.test` 中直接断言被改行为的用例随行为同步改写（旧「统一登录走公共端点」语义已被裁定替换）；`AdminLayout` 的 F-24 operator 探测与域切换器由入口域门控替代。Header 用户区名随入口域显示（企业入口不再误显「平台运营」）。console-ui §5.2 顺带补登既有遗漏的 `/ops/ineffectiveness`。**既有现象**：vitest 日志 107 条 jsdom `getComputedStyle(elt, pseudoElt)` 未实现报错来自既有渲染表格的测试（基线提交 `c0144ee` 同数），非本批引入。提交 `9e817b4` |
| 6 | `make console-check` EXIT=0（typecheck 通过；vitest 22 文件 130 例全过）；`pnpm build` EXIT=0；`make guardrails` EXIT=0（含 GUARDRAIL-14：改密弹层置共享层、布局壳挂入口，未反向导入业务域） | `/ops/accounts` 由占位转实现；运营入口用户菜单增「修改密码」。Y-19 的 401 语义冲突由组件测试暴露后处置；账号页加载失败只呈现错误与重试，不误显空态。提交 `238202d` |
| 7 | `make check` EXIT=0（护栏四项、paths-check、kernel-test 296 例、kernel-lint、client-check 125 例、console-check 130 例、cloud-test）；`make e2e-l1` EXIT=0（L1 前半 IT 1 例＋跨端链 3 例）；清空报告目录后复取纯净计数：cloud-test 11 类 51 例、全量 IT 71 类 386 例（0 失败 0 跳过）；`make guardrails` EXIT=0 | D-3：`test_e2e_l1b.py` 改为首个运营账号经运营登录端点登录、经管理端建体验套餐与版本并发布。**全量门禁暴露的隐性依赖**：`make check` 首跑 kernel-test 红 2 例——`test_e2e_l5_client.py` 以 operator 公共令牌调管理端（被会话域校验拒），同样改经运营登录端点取令牌（共享助手 `cloud_stack.ops_login`）后复跑通过。V-终验整链落 `OpsConsoleFlowIT`（真机浏览器走查剔除，移交） |
| 合并 | 2026-11-23 用户裁定后以不快进方式并入 main：合并提交 `b925445`（父 `c0144ee`＋`aede22d`），无冲突；`git diff --quiet aede22d main` 退出码 0（树一致，分支 HEAD 上的验证证据直接适用，未重跑）。仓库未配置远端，无推送动作 | 首个运营账号哈希算法的处置（X-1）用户尚未单独表态 |
