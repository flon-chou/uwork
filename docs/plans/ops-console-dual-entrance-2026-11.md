# 运营端双入口与运营账号管理整改计划（2026-11）

> 状态=待批准 ｜ 裁定=2026-11-23 用户拍板（前后端双入口＋脚本直建超管运营账号＋管理端改密/增账号）｜ 关联=[software-design.md §7.8/§7.10](../design/software-design.md)、[console-ui.md §2/§5.1/§5.2](../design/console-ui.md)

## 0. 背景与问题

1. **入口合并**：控制台唯一入口 `/login` 直接调公开端点 `POST /api/v1/auth/login/email`（[App.tsx](../../uwork-console/src/App.tsx)、[session.ts](../../uwork-console/src/api/session.ts)），运营登录暴露在公共登录面，可被绕过页面直接爆破 operator 凭据。现有防线仅 LoginRateLimiter（IP 限流＋账号锁定）。
2. **运营账号上手断裂**：§7.10 P-1 裁 bootstrap=「先网页注册→operator.sh 提升」，无开箱可用运营账号；`/accounts` 运营账号管理页为占位；`POST/DELETE /api/v1/admin/accounts/{id}/platform-role` 与 `disable/restore` 端点已登记（§7.8）未实现。
3. **会话无域标识**：`business_auth_session` 无 channel 列，公共端点签发的令牌可直接调 `/api/v1/admin/**`——即使拆前端入口，API 侧爆破面仍在。

## 1. 裁定与边界

- **双入口＝前端两登录 URL＋后端独立运营会话域**：企业入口 `/login`（公共端点，落企业域）；运营入口 `/ops/login`（新端点，落运营域），互不链接。共用 uwork-console 包的既有裁定不变（AGENTS.md）。
- **bootstrap 改判**：部署脚本直建首个超管运营账号（邮箱+初始密码，`email_verified_at` 直写），不再要求先注册；初始密码 `--password` 可指定、缺省随机生成仅打印一次，不落硬编码常量。管理端补齐改密与授权/回收，接管后续账号管理。
- **建号边界（D-04 定案不动）**：账号仍只能经注册产生，管理端「新增运营账号」＝对已注册账号授予 `platform_role`；脚本直建仅限 bootstrap 首账号（部署层例外，写 `actor='bootstrap'` 审计）。
- **公共端点行为不变**：operator 兼任普通用户/组织成员，客户端登录不受影响；变更仅是管理端不再消费公共会话。
- **部署项（不在代码内）**：运营入口与 `/api/v1/admin/**` 建议仅政务网/内网可达（公网 SaaS 部署面按需放行 IP 白名单）；登记至部署说明，不构成本计划验收项。

## 2. 设计回写（T0，先行）

| 文档 | 变更 |
|---|---|
| software-design.md §7.10 | bootstrap 口径改判（脚本直建首账号）；「不设人工提升入口」更新为「后续授权/回收走管理端 /accounts（US-PLT-18 端点收口）」 |
| software-design.md §7.8 | 登记 `POST /api/v1/admin/auth/login`（运营登录；非 operator 拒 `ADMIN_FORBIDDEN`；签发 `channel='admin'` 会话）、`PUT /api/v1/admin/me/password`（运营改密）；补注 admin 会话域口径（AdminAuthInterceptor 校验 channel） |
| software-design.md §2.7.1 | `business_auth_session` 增 `channel VARCHAR(16) NOT NULL DEFAULT 'user'`（`user`/`admin`） |
| console-ui.md §2/§5.1/§5.2 | 双入口 IA（`/login` 企业→`/ent`；`/ops/login` 运营→`/overview`，无互链）；`/accounts` 由占位转实现（P1 位提前收口）；登录页两份形态 |

## 3. 服务端任务（uwork-server）

- **T1 会话域分列**：DDL 增 `channel`；`SessionService` 签发带 channel；存量行迁移默认 `'user'`（未发布无兼容包袱，直接改净）。`AdminAuthInterceptor` 增校验：channel≠admin 拒 401（错误码沿用 `AUTH_INVALID_CREDENTIALS` 语义，§7.8 注记）。
- **T2 运营登录端点**：`POST /api/v1/admin/auth/login`——复用 LoginService 凭据校验/锁定口径与 LoginRateLimiter；登录成功后校验 `platform_role='operator'`，非 operator 拒 403 `ADMIN_FORBIDDEN`（不泄露账号存在性差异口径见实施）；签发 `channel='admin'` 会话；审计 `auth.admin_login`。
- **T3 运营账号管理端点收口**（§7.8 已登记）：`POST/DELETE /api/v1/admin/accounts/{id}/platform-role`（负例：回收自身拒 `OPERATOR_SELF_REVOCATION_FORBIDDEN`；最后一名在任 operator 拒 `LAST_OPERATOR_PROTECTED`——按 §7.10 校验顺序①→④）；`POST .../disable` · `/restore`；全部写审计。
- **T4 运营改密**：`PUT /api/v1/admin/me/password`（旧密码校验＋PasswordHasher 重哈希＋写审计；不改会话策略版本语义之外的口径）。
- **T5 operator.sh 升级**：增 `init <email> [--password <pw>]` 子命令（直建账号＋platform_role＋bootstrap 审计；缺省随机密码打印一次）；保留 `promote`。

## 4. 控制台任务（uwork-console）

- **T6 双入口路由与令牌域**：`/login`＝企业入口（公共端点令牌，成功落 `/ent`，无组织走开通向导）；`/ops/login`＝运营入口（新端点令牌，成功落 `/overview`）；两域令牌分储、互不串用；AdminLayout 菜单门控（F-24 探测）按入口域收敛——运营域仅运营组、企业域仅企业组；运营域页面持公共令牌访问时按 401 引导至 `/ops/login`。
- **T7 `/accounts` 运营账号管理页**：账号列表（邮箱/状态/platform_role）＋授权/回收/停用/恢复（二次确认，ConfirmChange；自我保护负例错误展示）；对接 T3 端点。
- **T8 运营改密入口**：右上角用户菜单增「修改密码」（Modal 表单，对接 T4）。

## 5. 测试与验收

| # | 判据 |
|---|---|
| V1 | IT：运营登录正/负（非 operator 403；密码错走锁定限流）；公共端点令牌调 `/api/v1/admin/**` 拒 401；运营令牌调企业/公共接口不受影响 |
| V2 | IT：platform-role 授权/回收/停用/恢复全正负例（自我回收、最后一名保护）＋审计行断言；改密后旧密码拒、新密码可登 |
| V3 | `operator.sh init` 直建账号可经 `/ops/login` 登录；随机密码仅 stdout 一次 |
| V4 | console 组件测试：双入口路由分流、令牌域隔离、/accounts 操作流、改密 Modal；`make console-check` 绿 |
| V5 | `make check` 全绿（guardrails＋cloud-test＋kernel/client 按触及面） |

## 6. 风险

| 风险 | 缓解 |
|---|---|
| 存量管理端会话在 T1 后失效 | 未发布阶段接受；重新经 `/ops/login` 登录即可 |
| 运营端点自身仍公网可达（部署未隔离前） | LoginRateLimiter＋锁定沿用；部署面隔离为登记项（§1） |
| 企业域与运营域路由/菜单耦合残留 | T6 收敛 AdminLayout 门控按入口域判定，组件测试覆盖串域访问 |
