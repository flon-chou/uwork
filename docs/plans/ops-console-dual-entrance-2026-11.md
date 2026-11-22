# 运营端双入口与运营账号管理整改计划 v2（2026-11）

> 状态=待批准 ｜ v1=双入口＋脚本 bootstrap（已废）；v2 按用户细化要求重写：**数据库 Flyway 迁移化、去「体验套餐」种子、种子化超管运营账号、任务细化到文件级**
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
