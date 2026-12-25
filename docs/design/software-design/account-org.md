# 7. 账号与登录

> 元信息：角色=域设计·账号、注册与登录｜状态=基线 v2 起草（重写自基线 `06` 并落实补充裁定 2/3）｜更新=2026-11-18
> 上游：design README §2（REQ-ACCOUNT/REQ-ADMIN-08↔US 索引）｜关联：§5.3（计费主体）、§2.7（DDL）
> 已定案（用户确认 2026-11-03，不再列为待拍板）：账号只能通过注册产生，管理员不在后台直接建号；旧账号不迁入，无旧哈希兼容；「平台端」= 平台运营在管理端配置、全平台生效，企业单点登录不在本次范围；手机号、微信登录不删除、转为可配置通道（实现优先级 DECISION-25）。

---

## 7.1 身份模型（D-04 定案）

- 主键：`business_account.id`（short_id）；邮箱与手机号是唯一登录标识，不是主键。
- **邮箱 = 强制主标识**（必填、必验证、全局唯一；D-04 已定案）；手机号 = 可选辅助标识（填了必须唯一且验证）；微信 = 仅登录方式之一（unionid 识别，不作对外标识）。
- 实体：`business_account` / `business_account_identity`（登录方式凭证）/ `business_organization` / `business_membership` / `business_organization_invitation`（DDL 见 §2.7.1）。
- 不变式：`business_account` 行恒有已验证邮箱；手机号/微信注册在邮箱验证前只存在 `business_registration_ticket` 临时凭证（TTL 30 分钟，不入账号表）。
- 个人/组织是「账号 + 归属」两个维度；不存在「个人账号转组织账号」的操作。

### 7.1.1 内核运行时认证状态（Q12，2026-11-24）

`RuntimeAuthState` 是登录令牌与网关令牌的唯一来源：启动从 `UWORK_KERNEL_BEARER`、`UWORK_GATEWAY_TOKEN` 取初值；`snapshot()` 提供登录授权头与网关令牌；`update(login_token?, gateway_token?)` 在锁内原子更新并递增 `revision`。计费、诊断上送、网关模型构造均消费该状态，不再各自读环境变量。

本地端点 `PUT /v1/kernel/auth` 只注册到账号运行时，位于全局票据中间件之后、官方代理之前；引导运行时不可达。请求必须显式带 `x-uwork-kernel-ticket`，无票据或他账号票据返回 401。请求体 `{login_token?: string, gateway_token?: string}` 至少一个非空字段；省略表示不更新；空串、`null`、非法类型返回 422 `KERNEL_AUTH_INVALID`；双字段锁内原子更新。响应只返回 `{revision}`，不返回令牌、不写日志。

`RoundBilling.authorization()` 与诊断上送授权回调从同一状态取。网关模型只在构造时读取真实令牌；缺失返回 503 `KERNEL_AUTH_UNAVAILABLE`，绝不把占位串发往网关。已构造模型实例固定使用构造时令牌，不热更换；重签只在会话空闲期执行，在途旧令牌失败时本轮显式失败，下一轮前完成重签、吊销与状态推送。

**网关请求格式化（2026-12-01 补登记）**：DashScope OpenAI 兼容接口要求含 `tool_calls` 的 assistant 历史消息必须携带 `content`（空串亦可）；官方 `OpenAIChatFormatter` 在「仅思考＋工具调用、无正文」时输出 `content: null`，导致工具调用后的下一轮模型请求固定返回 `invalid_request`（AgentScope 官方同类 issue：agentscope-ai/agentscope-java#1270）。内核网关模型经官方扩展点注入 `GatewayChatFormatter`（继承官方格式化器，仅把 assistant 的 null content 补为空串），零 monkeypatch；行为由 `tests/test_gateway_formatter.py` 锁定。

### 7.1.2 登录恢复编排（US-CLI-84）

`auth.restore()` 返回 `{account, restore_status:"restored"|"logged_out"|"unavailable", detail?, code?}`；`code` 为设备身份等域失败码，渲染层按同一「错误码→文案」呈现并保留重试入口。App 是唯一启动恢复调用点，结果写 `authStore.restoreStatus`；邀请注册页只读统一状态，重试复用单飞 `restoreSession()`。顺序＝`ensureKernel()` 启动引导运行时→刷新 access→切换账号运行时。明确 401、refresh 复用、会话撤销才清 `auth-session.enc`；网络、5xx、内核启动、安全存储故障保留密文会话并返回 `unavailable`。

刷新开始记录 generation，响应落盘前复核账号与 generation；退出/切号使旧刷新失效。`saveSession=false` 时继续本次内存登录并返回 `session_persistence:"memory_only"`，渲染层提示「仅本次登录有效」，绝不降明文。access 有效期采用服务端 `expires_in`。认证 401 统一清内存登录态并通知渲染层跳登录一次；网络错误不登出。

**会话所有权与恢复边界（2026-12-18 复审补登记）**：恢复尊重当前退出所有权——退出进行中（清盘/清内存与远端撤销等待）建立同步屏障，不读取退出持有的内存或密文会话、不推进恢复代际，旧账号不得被恢复回登录态；本地已清返回 `logged_out`，清盘中返回 `unavailable`；较新显式登录仍可顶替旧退出，旧退出/旧恢复不得清盘、清内存或覆盖新账号，退出本地完成与远端撤销等待预算边界不变。恢复以当前内存会话所有者为先（有效内存会话不读密文盘，磁盘旧账号不得顶替当前所有者）；显式切换账号时本地持久边界按写代际退役旧 `auth-session.enc`——加密不可用时新账号仍按 `memory_only` 完成登录，但在返回 false 前必须退役旧文件，退役失败显式报错不当作新登录成功，绝不降明文；确保下一次恢复不会回到旧账号、真正冷启动无持久凭据仍要求登录，同账号刷新与明确 401 清理约束不变。

## 7.2 登录与注册方式：平台可配置

### 7.2.1 配置项（唯一登记处；管理端界面见 REQ-ADMIN-08）

| 配置键 | 取值 | 默认 | 说明 |
|---|---|---|---|
| `login_methods.email_password` | 开/关 | **开（常量，不可关，见 §7.2.3）** | 邮箱+密码登录 |
| `login_methods.phone_password` | 开/关 | 关 | 手机号+密码登录（通道本体 P1，DECISION-25） |
| `login_methods.wechat` | 开/关 | 关 | 微信登录（通道本体 P1，DECISION-25） |
| `registration.email` | 开/关 | **开（常量，不可关）** | 邮箱注册 |
| `registration.open_registration` | 开/关 | 开 | 开放注册总开关（关闭时仅邀请注册路径可建号） |
| `registration.email_domain_allowlist` | 域名列表 | 空 | 非空时仅白名单域名可注册 |
| `registration.human_verification` | 关/Turnstile 形态 | 关 | 注册与找回的人机验证 |
| `login_page.default_method` | 方式枚举 | `email_password` | 登录页默认方式 |
| `login_page.method_order` | 方式列表 | `[email_password]` | 展示顺序 |

配置形态参照业界网关组件「注册设置/OAuth 设置」的开关式设计（仅形态参照；账号体系唯一真源在本平台，§6.3.2 注）。

### 7.2.2 配置的获取、生效与强制

- **公开配置接口**：`GET /api/v1/public/auth-config`（无需登录）→ `{version, login_methods, registration, login_page}`；带 `Cache-Control: max-age=60` 与 `ETag`；客户端登录/注册页按此渲染（被关闭的方式不渲染或置灰并说明）。
- **服务端强制**：每个登录/注册端点先校验对应开关，关闭即拒绝 `AUTH_METHOD_DISABLED` / `REGISTRATION_CLOSED`——**不能只靠界面隐藏**；开放注册关闭不影响邀请注册端点（§7.4）。
- **管理端配置写入**（2026-11-20 阶段 3 Q-1 裁定登记）：`GET/PUT /api/v1/admin/auth-config`（九项全量；版本化写入 `version+1`、`updated_by=操作人`，写审计）＋`GET /api/v1/admin/auth-config/impact-preview`（按待发布配置计算受影响存量账号数，场景见 §7.2.4）；常量项（§7.2.3）配置为关被拒——`AUTH_CONSTANT_REQUIRED`（§7.8 登记）。
- 生效延迟 ≤60s（缓存过期）；变更写审计并在管理端预览受影响存量账号数（如「仅用微信登录且未设密码的账号 N 个」）。

### 7.2.3 「邮箱/密码登录不可关闭」的结论（经用户授权的执行者结论）

**结论：不可关闭（实现为常量，配置接口恒返回开）。** 理由：所有账号强制绑定已验证邮箱，邮箱/密码是**人人可用**的登录与找回路径；若允许关闭，任何账号都可能落入「所有登录方式均不可用」的死角（换机、微信不可用、手机号回收等场景）。手机号、微信作为可配置通道关闭时，受影响账号始终保有邮箱/密码兜底。

### 7.2.4 配置变更对存量账号的影响

| 场景 | 处理 |
|---|---|
| 关闭微信登录，存量账号只用微信登录且未设密码 | 登录页引导「通过已验证邮箱设置密码」（邮箱验证码+新密码）；设置成功后即可密码登录 |
| 关闭手机号登录 | 该方式登录请求被服务端拒绝；已验证邮箱的账号不受影响 |
| 关闭开放注册 | 自助注册被拒（`REGISTRATION_CLOSED`）；**邀请注册仍然有效**（§7.4.2） |
| 已登录会话 | 不因方式关闭强制失效，保留至自然过期（refresh 按现行策略校验账号状态与 `policy_version`）；管理端可选「同时强制下线受影响会话」 |

## 7.3 注册流程

### 7.3.1 邮箱注册（主路径，P0）

```
输入邮箱 → 发验证码（6 位/5 分钟/60s 冷却/单邮箱 10 次每天）→ 校验
  → 设置密码（强度校验，Argon2id）→ 创建 business_account（email_verified_at=now）
  → 签发 access + refresh → 进入客户端
```

**票据计数与人机验证语义（2026-11-20 底座整改 T01/T02/T12 登记）**：验证码错误次数（`attempt_count`）在独立短事务内提交——注册事务被拒后失败计数不回滚；达到阈值后正确验证码亦不能建号，失败不产生账号/试用/会话。`registration.human_verification` 开启时（Turnstile，沿用 §7.2.1 已登记形态，不另选服务商）：注册请求码与找回入口由服务端按官方 Siteverify 验证（有效性、单次使用、hostname/action），验证证明绑定业务动作与目标请求；验证码票据携带已验证事实，原始证明 token 不落库不入日志，仅 `business_registration_ticket.human_verification_digest` 存摘要防并发重复使用（§2.7.1 唯一键兜底）；未获准联网或缺部署标识的环境拒绝启用该方式（`HUMAN_VERIFICATION_UNAVAILABLE`），不静默降级为 off。Electron file 页面不承载验证页，走所属栈托管的受控 HTTPS 验证页与独立验证窗口（`GET /api/v1/auth/human-verification`，§7.8）。

- 域名白名单与人机验证按 §7.2.1 配置生效；未验证邮箱不产生 `business_account` 行。
- 开放注册关闭且无有效邀请：注册入口提交即被服务端拒绝。

### 7.3.2 手机号注册（可配置通道，P1）

流程：输入手机号 → 短信验证码校验 → 若手机号已存在返回「已注册，去登录/找回」→ 创建临时凭证（30 分钟有效，不产生账号行）→ **强制进入「绑定邮箱」页（不可跳过、不可关闭）** → 邮箱验证通过 → 同事务创建账号（手机号与邮箱均已验证）→ 签发会话。用临时凭证而非先建账号，避免「有手机号没邮箱」的半账号状态与中途放弃的垃圾账号。默认关闭；开启后强制绑邮箱规则不变。

### 7.3.3 微信登录（可配置通道，P1）

流程：拉起微信授权 → 后端换取访问令牌并取 `unionid/openid/头像昵称` → 查身份表（provider=wechat，external_id=unionid）：命中→直接登录；未命中→「绑定」分支——全新用户=强制绑邮箱后建号并写微信身份；已有账号且用户已登录（在设置里发起）=校验后写入微信身份（unionid 已被他人绑定则拒绝）；已有账号但未登录且邮箱已注册=**双证要求**（向该邮箱发验证码 + 当前微信授权同时通过才绑定，禁止仅凭邮箱验证码接管）。unionid 缺失（应用未绑开放平台）：允许登录但身份用 openid 并标记「仅限本应用」，界面明示「换设备/换应用需重新绑定」，不得声称「微信账号已打通」。头像昵称仅作展示默认值（头像地址会失效，登录时转存）；unionid 冲突拒绝自动合并走人工申诉。默认关闭。

## 7.4 组织邀请注册（一步流程）

### 7.4.1 谁能邀请、邀请什么

- 邀请人：该组织 `owner/admin`；按**邮箱**邀请（不做手机号邀请——号码回收越权风险，基线复审已删）；邀请时指定角色 `admin/member`。
- 批量邀请：管理端上传 CSV（邮箱+角色）逐行生成邀请——**MVP 必须**（旧企业客户迁入依赖，REQ-MIGRATION-01）。

### 7.4.2 被邀者未注册：一步完成「建账号 + 加入组织」

```
邮件链接（一次性 token，哈希存储，72h）
  → 注册页：邮箱已预填且锁定（= 被邀邮箱）
  → 设置密码 → 同一事务：创建账号（email_verified_at=now）+ 创建 membership(active)
  → 签发会话进入客户端（默认进入组织工作区引导）
```

**免邮箱验证码的结论：免。** 理由：邀请链接一次性、短时效、只存哈希、且**点击发生在被邀邮箱的收件箱内**——邮箱可达性与控制权已被证明，再发验证码是重复验证；注册后平台补发欢迎邮件（不阻塞流程）。该路径在开放注册关闭时**仍然有效**（建号授权来自组织邀请，不来自开放注册开关）。

**邀请链接载体（2026-11-22 阶段 4 Q-1/P-7 裁定登记）**：邮件链接指向 server 托管受控 HTTPS 落地页 `GET /invite/{token}`（human-verification.html 先例；公开无登录态），落地页经自定义协议 `uwork://` 唤起客户端——**唤起参数仅携 token、不携任何凭证**；建号/设密/会话签发全部在客户端完成，会话不落浏览器。无客户端环境（协议唤起失败）时落地页降级为下载引导。已注册账号点链接同样经落地页唤起→客户端内完成接受（§7.4.3）。

### 7.4.3 被邀者已注册

登录（任意已启用方式）→ 打开邀请 → 校验当前账号已验证邮箱 == 被邀邮箱（不一致 `INVITATION_EMAIL_MISMATCH`，提示用被邀邮箱登录）→ 接受 → 新增 `membership`，保留个人身份。

### 7.4.4 邀请生命周期与操作

| 状态 | 迁移 | 操作 |
|---|---|---|
| pending → accepted | 被邀者完成流程 | — |
| pending → expired | 72h 到期 | 定时任务＝每日 `InvitationExpiryJob`（`status='pending' AND expires_at<now` 置 expired；读取时惰性兜底保留；调度白名单显式四任务清单：ReconcileJob/RenewalRetryJob/SubscriptionExpiryJob/InvitationExpiryJob，不放宽任意任务——2026-11-22 整改登记补实现口径） |
| pending → revoked | 邀请人撤销 | 立即失效 |
| 重发 | 复用 pending 记录重置过期时间并重发邮件（同组织同邮箱仅一条 pending，部分唯一索引） | 幂等 |

### 7.4.5 边界

| 场景 | 行为 |
|---|---|
| 席位已满 | `ORG_SEAT_FULL`，提示管理员扩容（升级组织套餐） |
| 邮箱不一致 | `INVITATION_EMAIL_MISMATCH`，提示切换账号 |
| 重复邀请 | 幂等：复用未过期邀请重新发信 |
| 已是成员 | 幂等返回（提示已是成员） |
| 邀请角色非法 | 仅 admin/member（owner 只能转让，不能邀请产生） |
| 邀请不存在 | `INVITATION_NOT_FOUND`（token/ID 寻址无命中；2026-11-22 阶段 4 Q-2 登记） |

### 7.4.6 旧企业客户迁入流程（REQ-MIGRATION-01，运营操作手册级）

```
1. 运营在新平台管理端创建组织（名称对齐旧组织体；统一社会信用代码可选）
2. （可选）为组织开通过渡期组织套餐与席位
3. 上传成员清单 CSV（旧成员邮箱 + 目标角色；来源=旧 agentcore 组织成员导出）
4. 批量生成邀请并逐个发送邮件（走 §7.4.2 一步流程）
5. 成员陆续注册/接受；运营看板核验「名单 vs 已加入 vs 席位」差异
6. 对未响应者重发（≤3 次）；逾期未响应名单回告客户方负责人。**重发语义（2026-11-22 整改登记）**：与组织侧重发同源——复用 InvitationService.resend（轮换 token、重置 72h、邮件正文含 `/invite/{token}` 链接）；≤3 计数口径保留在迁入侧
7. 全员或约定截止后标记「迁入完成」，全程审计留痕
```

**迁入工具端点（2026-11-20 阶段 3 Q-1 裁定登记；operator 鉴权＋写审计）**：`GET /api/v1/admin/org-migrations/{org_id}`（核验看板：名单 vs 已加入 vs 席位差异＋各邀请重发计数）、`POST .../resend-pending`（对未响应者重发，单邀请 ≤3 次、超限拒绝并提示回告客户方负责人）、`POST .../complete`（标记迁入完成）。**迁入 CSV 建邀请（2026-11-22 阶段 4 T04 登记，§7.4.6 步骤 3~4 的 HTTP 化）**：`POST /api/v1/admin/org-migrations/{org_id}/invitations`（multipart CSV，邮箱＋角色逐行；与组织侧 `POST /api/v1/organizations/{id}/invitations` 同源——同一 InvitationService 校验/发信/失败清单，运营侧无第二套规则；重发 ≤3 计数沿用审计行口径不变）。不迁移旧组织体与用户数据（红线：全程无旧数据写入路径）。

**运营建组织与过渡套餐代开端点（2026-11-22 阶段 4 Q-1 裁定登记；operator＋写审计）**：`POST /api/v1/admin/organizations`（迁入步骤 1 的 HTTP 化：运营建组织，名称对齐旧组织体、credit_code 可选；**与建团首购（§7.4.7）为仅有的两个组织创建路径**，无免费空组织入口；可指定 owner 账号，已被占用账号拒 `ACCOUNT_ALREADY_IN_ORGANIZATION`；同名组织允许开通，见 §7.4.7）、`POST /api/v1/admin/organizations/{id}/subscriptions/grant`（迁入步骤 2：过渡套餐代开=直接建 active 订阅＋席位＋审计，**线下收款、无订单链、不入月度订单收入**（Q-5）；履约写入与建团首购收敛为同一函数，§5.12）。

### 7.4.7 自助开通组织（US-ENT-15，P0；2026-11-07 源文档同步增补；2026-11-07 调研轮改判=付费前置建团）

- **入口与前置（2026-11-07 调研轮改判，用户裁定：参考 Qoder/WorkBuddy 付费建团口径）**：已登录且邮箱已验证、**当前无组织归属**的个人账号在 uwork-console 企业管理入口「开通组织」发起**建团首购**：选择固定席位的 organization 套餐→支付（下单/回调链同 US-CLI-42 与 US-ENT-16）；**不再提供免费空组织路径**。组织名称必填，统一社会信用代码 `credit_code` 可选登记（字段已登记于 DDL）。**认证口径（P-4 已裁，不变）**：MVP 仅登记，不做唯一性/真实性校验、不阻塞任何功能、不引入审核流与外部集成；正式认证=P2 演进位。**数量/频率限制不引入**（Qoder/WorkBuddy 均未查得公开数量上限与频率限制；付费即门槛与留痕；调研与裁定记录见 research-org-onboarding-2026-11.md）。
- **下单资料快照**：发起支付前，订单、business_key 与 `business_order.purchase_context` 必须同事务持久化。purchase_context 为购买资料快照，purchaser_account_id 由已验证登录身份写入；建团与续购仍按既有订单主体、order_type 和套餐 audience 判定。组织订单保存现有 organization_id 或建团所需 organization_name、可选 credit_code；席位来自所选套餐快照，请求不接收 `seats`。个人订单的组织字段为空。名称/信用代码/席位按既有约束校验，不存凭证。快照创建后不可修改；同 business_key 参数不同拒绝，参数相同回读原订单。异步回调只读取订单快照，不依赖进程内存、客户端再次提交或支付渠道回传组织资料；重启、重试和重复回调均使用同一快照。
- **回调建团（单事务）**：支付回调验签+幂等通过后同事务创建 `business_organization`（`status='active'`）+ 发起者 `business_membership`（`role='owner', status='active'`）+ 组织订阅（`active`）+ 首购批次入账，**席位即时生效**；写审计（建团+订阅两事件，actor=发起账号）。**订单承载**：建团首购订单以下单账号为主体（`business_order.owner_type='account'`、`owner_id`=下单账号），仅在 `business_plan.audience='organization'`（由套餐快照受众判定）、`order_type='first'` 且订单主体为 account 三项同时满足时进入建团首购分支；订阅与计费主体在回调事务内落到新组织（`owner_type='organization'`）。与 §7.4.2 一步流程同库同约束。
- **现有组织续购**：由本组织 active 的 owner/admin 发起，订单主体为 `organization`、owner_id 为原组织 ID；不套用建团首购的“无组织归属”前提。订阅到期后的 first 订单在组织主体锁内校验无 active/past_due 占位，再创建新订阅与积分批次、恢复席位；组织 ID、所有者与成员关系原样保留，不再次创建组织。有效期内续费走 renewal，配置版本和支付幂等同 §5.12。
- **归属校验（P-3 已裁，不变）**：MVP 一账号同一时刻至多归属一个组织——`uq_membership_one_org_per_account` 账号级唯一约束兜底（DDL 见 §2.7.1；占用态=active/suspended/leaving，invited/left 不占用）；**下单时与回调时双重校验**，已有归属拒绝 `ACCOUNT_ALREADY_IN_ORGANIZATION`（既有码，接受第二个组织邀请同拒）；多组织归属=P2 演进位。回调时校验失败（极小概率：支付窗口内账号经邀请归属了他组织）→ 订单置 payment_conflict（保留 paid_at/金额/原因），不发积分不建团、转人工处置（US-PLT-15 可查），不自动原路退回。
- **存续态（订阅到期未续 `canceled`，P-7 到期即停）**：组织回到**无套餐 0 席位**——既有「未购套餐」机制原样保留为到期后存续态：新邀请被 `ORG_SEAT_FULL` 拦截并引导续费/重新购买；已购积分批次按自身有效期独立计算（D-03）；组织空间消耗按预检拦截口径照旧（US-CLI-46）；重新购买按彼时在售套餐首购恢复（同 US-CLI-73「降级=到期重购」口径精神）。席位/暂停/解散机制（§7.11）不变。
- **组织名称（P-10 已裁，不变）**：仅长度/字符集校验（失败拒 `ORG_NAME_INVALID`，2026-11-22 阶段 4 Q-2 登记），不做内容审核；**同名组织允许开通**（schema 无唯一约束，US-ENT-15 分场景边界行）；命名滥用走举报与运营处置（审计可查、账号停用）。改名/补充信用代码=owner/admin 操作，写审计（前后值）。
- **双路径（P-2 已裁：US-ENT-15 升 P0，GA 出口必须，不变）**：新客自助**付费开通**（本节）与旧企业客户运营迁入（4.6）为并行双路径；两侧创建的组织同构（同一实体与约束），迁入专用流程不复用自助开通入口。
- **协议条款（2026-11-07 调研轮配套）**：用户协议须包含禁止恶意注册、批量注册与滥用开通组织的条款（业界惯例，钉钉/飞书/企业微信/扣子/Trae 等均有对应条款；条款文本随法务，不在本文展开）。
- **平台暂停组织**（`status='suspended'`，运营支持场景执行）：成员的组织空间访问预检拒绝（下次请求即时拒绝，§7.11 方案 A），个人面不受影响；恢复置回 `active` 并写审计。

## 7.5 密码与凭证安全（无旧哈希升级）

| 项 | 规则 |
|---|---|
| 哈希 | **Argon2id（memory 64MB / iterations 3 / parallelism 4）唯一算法**；新平台账号全部新哈希，**无旧 BCrypt 兼容升级路径**（旧账号不迁入） |
| 强度 | ≥10 字符、禁纯数字/纯字母、弱口令表校验；不强制定期改密 |
| 限流 | 单账号 5 次/15 分钟、单 IP 20 次/小时；超限锁定并邮件通知。运营登录入口（§7.10）同口径：IP 计数按入口分别统计（公共 `auth.login`／运营 `auth.admin_login`），账号失败锁定按两入口合计（同一密码面，换入口不清零） |
| 会话 | access 15 分钟（含账号 id/受众/`policy_version`）；refresh 30 天轮换+复用检测；客户端 refresh 由桌面主进程经 OS 保护密钥加密存 `auth-session.enc`（§3.2 整改计划，2026-11-20 登记；renderer 不可得）。**稳定会话与轮换历史分离（2026-11-20 底座整改 T02）**：`business_auth_session.id` 为一次登录生命周期的稳定标识，正常刷新不撤销会话、不使在途轮失效；轮换历史独立于 `business_auth_refresh_token`（`token_hash` 唯一、`parent_id` 链、`consumed_at` 原子消费）；会话与 refresh 均 30 天滚动推进；写锁序统一为账号→稳定会话→refresh 历史；网关新准入同时复核会话撤销/到期与账号当前 `policy_version`/状态，不能只修刷新接口。**会话域（2026-11-23 运营端双入口计划 T2 登记）**：稳定会话行记 `channel`（`user`=公共登录方式签发，`admin`=运营登录端点签发）；refresh 轮换沿稳定会话行续签，域不漂移；管理端接口仅接受 `admin` 域（§7.10） |
| 失效 | 改密/重置/被移除组织/策略版本变更 → `policy_version+1`，旧 refresh 立即失效（按新会话结构撤销稳定会话整体；复用已消费 token 的撤销先提交再返回 401，不随异常回滚）。例外：运营入口改密为最小闭环，当前会话不强制失效（§7.10） |
| 防枚举 | 注册/找回/登录错误文案不区分「不存在」与「密码错」 |
| 审计 | 登录成功/失败/锁定/改密/邀请接受全量记录（IP/方式/结果） |
| 登录态改密 | 旧密码验证+新密码强度规则同注册+须异于当前密码；成功后 `policy_version+1` 全部会话失效（含其他设备）；无密码账号走「设置密码」流程（`/password/set`，邮箱验证码确认，免旧密）——US-CLI-74（2026-11-10 同步轮增补；尝试与登录同量级限流） |

## 7.6 找回、合并、换绑、注销（P1 项）

- 找回密码（P0）：仅已验证邮箱；重置链接一次性 30 分钟；重置使全部旧 refresh 失效；不泄露邮箱存在性。
- 账号合并（P1）：四前提（双标识已验证、双通道可控、已登录方发起二次确认、无在途订单与组织管理员身份）；主账号吸收；`merged` 终态+墓碑邮箱；30 天人工回滚；禁止仅凭同手机号/同昵称自动合并。
- 换绑（P1）：换邮箱双验、换手机三证、解绑微信前须已设密码；旧会话失效；全程审计。
- 注销（P1）：30 天冷静期、owner 先转让、在途订单阻止、邮箱 90 天不可重用、流水去标识化保留。
- **注销前置增补（2026-11-10 同步轮，US-CLI-10 与 US-CLI-73/US-PLT-18 同口径收口）**：注销前置校验追加 ① 存在活跃个人订阅（`active`/`past_due`）→ 阻止并引导先退订或等待到期；② 最后一名在任 operator → 阻止（复用 `LAST_OPERATOR_PROTECTED`）；冷静期内账号可登录、消费照常、可撤销。
- 修改密码（P1，US-CLI-74；2026-11-10 同步轮增补）：规则见 §7.5「登录态改密」行；端点见 §7.8。

## 7.7 场景期望结果表（配置组合 × 场景）

| # | 场景 | 配置 | 期望结果 |
|---|---|---|---|
| SCENARIO-01 | 默认配置邮箱注册+登录 | 全默认 | 注册成功建号；邮箱/密码登录成功；登录页只展示邮箱方式 |
| SCENARIO-02 | 关闭开放注册后的自助注册 | `open_registration=off` | 自助注册提交被服务端拒（`REGISTRATION_CLOSED`）；界面无注册入口或置灰 |
| SCENARIO-03 | 关闭开放注册后的邀请注册 | `open_registration=off` + 有效邀请 | 链接打开→设密码→一步建号+加入组织成功（免验证码） |
| SCENARIO-04 | 关闭微信登录后的存量无密码账号 | `wechat=off`（曾开） | 该账号微信登录被拒；登录页引导「邮箱验证码设置密码」；设置后密码登录成功；此前已登录会话不受影响 |
| SCENARIO-05 | 邀请邮箱不一致 | 任意 | 接受时 `INVITATION_EMAIL_MISMATCH`，提示用被邀邮箱登录 |
| SCENARIO-06 | 席位已满时的邀请接受 | 组织套餐席位用尽 | `ORG_SEAT_FULL`，不建 membership；提示管理员扩容；已注册者邀请保留 pending 可重试 |
| SCENARIO-07 | 邮箱域名白名单 | `allowlist=[corp.example]` | 白名单外邮箱注册被拒（`REGISTRATION_DOMAIN_BLOCKED`），界面即时提示 |

## 7.8 接口契约（摘要；字段级契约登记在所属模块节，不设 contracts 资产）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/v1/public/auth-config` | 免登录；登录/注册方式配置+版本（§7.2.2） |
| POST | `/api/v1/auth/register/email` | 邮箱注册（验证码+密码；受开放注册与白名单约束） |
| POST | `/api/v1/auth/register/email/request-code` | 请求注册验证码（按来源限流＋验证码票据；语义见 §7.5 正文。2026-11-21 审计补登——实现先行未登记路径行） |
| POST | `/api/v1/auth/register/invited` | 邀请注册（邀请 token+密码；一步建号+加入；不受开放注册开关限制） |
| POST | `/api/v1/auth/login/email` / `/login/phone` / `/login/wechat` | 各方式登录；关闭的方式返回 `AUTH_METHOD_DISABLED` |
| POST | `/api/v1/auth/refresh` | 稳定会话刷新轮换：消费 refresh 历史、签发新对、复用检测撤销稳定会话（语义唯一登记在 §7.5，本行为路径补登；2026-11-21 审计补登） |
| POST | `/api/v1/auth/password/reset` · `/password/reset/confirm` | 找回：请求重置链接（202 受理）→ 一次性令牌＋新密码确认；成功 `policy_version+1` 全会话失效。`/password/set`（无密码账号设密，邮箱验证码）为 P1 阶段登记、当前未实现（2026-11-21 审计核对标注） |
| POST | `/api/v1/auth/password/change` | 登录态修改密码（US-CLI-74，2026-11-10 同步轮增补；旧密验证+强度规则 §7.5；成功 `policy_version+1` 全会话失效） |
| PATCH | `/api/v1/organizations/{id}/members/{account_id}/role` | 成员角色变更（US-ENT-17，2026-11-10 同步轮增补；owner/admin 操作；目标为 owner 拒 `ORG_OWNER_TRANSFER_REQUIRED`（复用，owner 仅可经转让变更）、变更自身拒 `ORG_ROLE_SELF_CHANGE_FORBIDDEN`、降级致组织无 active admin/owner 拒 `ORG_LAST_ADMIN_REQUIRED`；`membership_version+1` 下次请求即校验；行锁串行化+审计） |
| GET/POST | `/api/v1/organizations/{id}/invitations` | 邀请列表（四态）/创建（单个＋CSV 批量 multipart，逐行校验、失败行清单不静默丢弃，US-ENT-03；owner/admin；GET 合并登记=2026-11-22 阶段 4 Q-1） |
| POST | `/api/v1/invitations/{token}/accept` | 接受邀请（已注册账号路径） |
| POST | `/api/v1/invitations/{token}/resend` · DELETE（撤销） | 邀请管理（重发重置过期幂等；**组织管理侧重发无次数限制**——≤3 次上限仅迁入工具 resend-pending（§7.4.6），两侧口径不混用） |
| GET | `/api/v1/organizations/{id}` | 组织详情：名称/信用代码/状态＋席位三数（总量/active 已用/pending 邀请数，§7.11 口径）（2026-11-22 阶段 4 Q-1 登记） |
| GET | `/api/v1/me/organization` | 当前会话组织归属与角色（无归属空响应）；返回体含**成员可见授权模型集摘要 `allowed_model_ids`**（member 不可读 policy 端点，授权集经本端点下发——console 企业域门控与客户端组织页/授权模型置灰视图共用数据源，US-ENT-09 界面层）（2026-11-22 阶段 4 Q-1 登记）；**另含本人当期额度行 `quota{period,quota_credits,used_credits,remaining_credits}`**（member 不可读管理面 quota 端点，客户端组织页额度展示数据源——实现既有字段回写登记，2026-11-22 整改登记）；**另含成员可见授权能力集摘要 `allowed_capability_ids`**（与 allowed_model_ids 同型下发——客户端市场页「组织未授权」置灰与安装禁用视图数据源，US-CLI-35/US-ENT-09 界面层；2026-11-23 阶段 5 Q-1 登记）；**另含成员可见策略摘要 `custom_capability_disabled`**（§3.12.3 内核双层强制之内核层数据源——内核经控制面以调用方令牌核验后拒绝三方式创建，T-b06 绕界面直调内核负例的判定字段；2026-11-23 阶段 5 T-b06 登记） |
| GET | `/api/v1/me/environment` | 当前会话所在地的粗定位（登录态；按调用方 `remoteAddr` 离线解析 ip2region，返回 `{"location":{"country","province","city"}}` 或 `{"location":null}`；私网/链路本地/ULA/CGNAT 地址与查不到一律 `null`，回环地址按同机回退（云端取自身公网出口 IP，外部回显缓存 30 分钟，ADR-043）；不落库、不写日志与审计；2026-12-25 登记，US-PLT-23；数据来源 lionsoul2014/ip2region `data/`：v4 11124956 字节 sha256=6521281ff8f6a9c03559cf8b140fc7d7e884e1d56fb439cc3e32dc533c8aea4e，v6 37283723 字节 sha256=ff19d609aed160428dc1070af2a9bcd1ddefbb2e74704086f6da701e4ef586f4） |
| GET | `/api/v1/organizations/{id}/members` | 成员列表（owner/admin）（2026-11-22 阶段 4 Q-1 登记） |
| DELETE | `/api/v1/organizations/{id}/members/{account_id}` | 移除成员（US-ENT-05；owner/admin；目标 owner 拒 `ORG_OWNER_TRANSFER_REQUIRED`；active→leaving→left＋membership_version+1、席位即时释放；锁序 §7.12）（2026-11-22 阶段 4 Q-1 登记） |
| POST | `/api/v1/organizations/{id}/leave` | 自助退出（US-ENT-06；owner 退出拒 `ORG_OWNER_TRANSFER_REQUIRED`；即时失效同 §7.12）（2026-11-22 阶段 4 Q-1 登记） |
| GET | `/invite/{token}` | 邀请受控落地页（公开无登录态；`uwork://` 唤起客户端**仅携 token 不携凭证**；无客户端环境降级为下载引导——语义 §7.4.2，P-7）（2026-11-22 阶段 4 Q-1 登记） |
| POST | `/api/v1/admin/organizations` | 运营建组织（operator＋审计；§7.4.6 迁入步骤 1；可指定 owner 账号，被占用拒 `ACCOUNT_ALREADY_IN_ORGANIZATION`）（2026-11-22 阶段 4 Q-1 登记） |
| POST | `/api/v1/admin/organizations/{id}/subscriptions/grant` | 过渡套餐代开（operator＋审计；直接建 active 订阅＋席位，无订单链、不入月度订单收入——§7.4.6/Q-5）（2026-11-22 阶段 4 Q-1 登记） |
| POST | `/api/v1/admin/organizations/{id}/suspend` · `/restore` | 平台暂停/恢复（operator＋审计；§7.11 方案 A）（2026-11-22 阶段 4 Q-1 登记） |
| POST | `/api/v1/admin/orders/{id}/conflict-resolution` | payment_conflict 人工处置（Q-1b：仅线下处置确认——运营线下完成退款/客户协商后标记已处置（终态 closed）＋审计；平台侧零资金操作、无手动履约分支；语义 §5.12）（2026-11-22 阶段 4 Q-1 登记） |
| POST | `/api/v1/organizations` | 组织开通-建团首购（US-ENT-15；2026-11-07 调研轮改判=付费前置）：不再作为免费直调端点——由 organization 套餐下单/支付回调链触发，回调事务内同事务建组织+owner 成员关系+订阅（幂等，同 `out_trade_no` 仅一次建团）；单归属校验（P-3，下单+回调双重）失败返回 `ACCOUNT_ALREADY_IN_ORGANIZATION`（2026-11-07 设计轮增补，2026-11-07 调研轮改写语义） |
| PATCH | `/api/v1/organizations/{id}` | 组织信息维护（改名/补 `credit_code`；owner/admin；审计前后值；credit_code 仅登记不校验，P-4）（2026-11-07 设计轮增补） |
| POST | `/api/v1/admin/auth/login` | 运营登录端点（2026-11-23 运营端双入口计划 T2 登记；console 运营入口 `/ops/login` 的唯一会话来源，管理端不再消费公共登录会话）：body `{email,password}`；复用公共登录的凭据校验、账号锁定与限流口径（§7.5）；凭据有效但非 operator → 403 `ADMIN_FORBIDDEN`；成功签发**会话域 `admin`** 的稳定会话（access/refresh 语义同公共会话，刷新沿会话行续签、域不漂移）并写审计 `auth.admin_login`；**管理端鉴权拦截器对本路径豁免**（登录前无 admin 域令牌），爆破面凭限流与账号锁定收敛 |
| GET | `/api/v1/admin/accounts?query=<邮箱前缀>` | 运营账号列表（US-PLT-18；2026-11-23 运营端双入口计划 T3 登记）：`{items:[{id,primary_email,display_name,status,platform_role,created_at}]}`（元数据级，不含凭据），邮箱前缀检索（与邮箱同口径归一、大小写不敏感，`%`/`_` 按字面量匹配；已注销账号不列，与寻址 404 同口径），创建时间倒序至多 200 行；console `/ops/accounts` 数据源 |
| POST / DELETE | `/api/v1/admin/accounts/{id}/platform-role` | 运营角色授权 / 回收（US-PLT-18；仅 operator；回收自身拒 `OPERATOR_SELF_REVOCATION_FORBIDDEN`）（2026-11-07 设计轮增补；2026-11-23 运营端双入口计划 T3 实现收口）：授权=对**已注册账号**置 `platform_role='operator'`（不建号，D-04 不动），已是 operator 幂等；回收=置回 `none`；目标不存在或已注销 → 404 `ACCOUNT_NOT_FOUND`；回收将致无在任 operator → `LAST_OPERATOR_PROTECTED`；校验顺序见 §7.10；写审计 `operator.role.granted` / `operator.role.revoked`（before/after） |
| POST | `/api/v1/admin/accounts/{id}/disable` · `/restore` | 运营账号停用 / 恢复（两个独立动作；最后一名在任 operator 拒 `LAST_OPERATOR_PROTECTED`）（2026-11-07 设计轮增补；2026-11-23 运营端双入口计划 T3 实现收口）：停用=`status` 置 `disabled` 并撤销该账号全部稳定会话（残留 access 即时失效），恢复=置回 `active`（会话不复活，须重新登录）；目标不存在或已注销 → 404 `ACCOUNT_NOT_FOUND`；停用后平台须仍有在任 operator，否则 `LAST_OPERATOR_PROTECTED`；写审计 `operator.disabled` / `operator.restored`（before/after） |
| PUT | `/api/v1/admin/me/password` | 运营改密（US-PLT-18；2026-11-23 运营端双入口计划 T4 登记）：body `{old_password,new_password}`；旧密码错 → 401 `AUTH_INVALID_CREDENTIALS`；强度规则同注册（§7.5，违规 400 `WEAK_PASSWORD`）；**最小闭环——不递增 `policy_version`，当前会话不强制失效**（区别于公共 `/api/v1/auth/password/change` 的全会话失效）；写审计 `operator.password_change`（不记新旧密码）。**console 侧口径（T7 实现收口）**：本端点的 401 表达「旧密码错误」这一业务否定，HTTP 封装不按会话失效处理（问题体原样呈现、不清令牌不跳转），区别于其余端点「带令牌 401＝会话失效」；成功后前端引导重新登录 |
| GET/PUT | `/api/v1/admin/auth-config` · `POST /api/v1/admin/auth-config/impact-preview` | 登录配置管理端（2026-11-20 阶段 3 Q-1 裁定登记；§7.2.1 唯一登记处为键名真源；常量项置关拒 `AUTH_CONSTANT_REQUIRED`；impact-preview=按待发布配置统计受影响存量账号数。**2026-11-20 底座整改 T01 改登记：预览改 POST**（原 GET body 违反方法语义，F36-5）；后端、消费方与测试同步切换，不留双协议） |
| GET | `/api/v1/admin/org-migrations/{org_id}` · `POST .../resend-pending` · `POST .../complete` · `POST .../invitations` | 组织迁入工具端点（2026-11-20 阶段 3 Q-1 裁定登记；operator 鉴权＋写审计；语义见 §7.4.6：核验看板/重发 ≤3 次/标记完成，全程无旧数据写入路径；`POST .../invitations`＝迁入 CSV 建邀请，2026-11-22 阶段 4 T04 登记，与组织侧邀请端点同源） |
| POST | `/api/v1/auth/logout` | 当前会话登出（2026-11-20 底座整改 T01 登记）：仅撤销当前 Bearer 对应稳定会话；本地退出先使客户端不可再执行并清除本地凭据，网络不可达时明确提示服务端撤销未确认 |
| GET | `/api/v1/auth/human-verification` | 人机验证受控页面入口（2026-11-20 底座整改 T12 登记；所属栈托管 HTTPS 验证页，公开配置仅暴露站点标识/模式，不下发验证私钥；Electron file 页面不承载，走独立验证窗口） |
| GET | `/api/v1/admin/mail-config/summary` | 邮件配置只读摘要（2026-11-20 底座整改 T12 登记；凭据仅返回「已配置」，永不回显） |

**会话响应字段（2026-11-28 补登）**：公共登录、注册、运营登录与刷新共用 `AuthSessionResponse`，字段为 `account_id`、`display_name`、`access_token`、`refresh_token`、`expires_in`；`display_name` 取自 `business_account.display_name`，刷新时按锁定账号行返回最新值，供客户端账户浮窗与侧栏显示用户名。

错误码：`AUTH_METHOD_DISABLED`、`REGISTRATION_CLOSED`、`REGISTRATION_DOMAIN_BLOCKED`、`ACCOUNT_EMAIL_TAKEN`、`INVITATION_EMAIL_MISMATCH`、`INVITATION_EXPIRED`、`ORG_SEAT_FULL`（`AUTH_EMAIL_NOT_VERIFIED` 已于 2026-11-10 删除——现流程不存在未验证邮箱账号态，无产生路径）；新增（2026-11-07 设计轮增补，本节登记）：`ACCOUNT_ALREADY_IN_ORGANIZATION`（已归属其他组织时建团首购开通组织/接受第二个组织邀请，P-3 落地拒绝码）、`OPERATOR_SELF_REVOCATION_FORBIDDEN`、`LAST_OPERATOR_PROTECTED`（US-PLT-18 自我保护负例）；新增（2026-11-10 同步轮增补，US-ENT-17/US-CLI-74/US-CLI-10 承载，见 audit-us-2026-11 §3 裁定）：`ORG_ROLE_SELF_CHANGE_FORBIDDEN`（成员角色变更操作者=目标）、`ORG_LAST_ADMIN_REQUIRED`（降级将致组织无 admin 且无 owner 在任）；`ORG_OWNER_TRANSFER_REQUIRED` 复用扩展语义=owner 角色不可直接变更、须先经转让（US-ENT-17）；新增（2026-11-18 阶段 1 计划审核轮登记，承载 US-CLI-01/02/03）：`VERIFICATION_CODE_INVALID`（验证码错误/过期）、`VERIFICATION_CODE_RATE_LIMITED`（60s 冷却与每日上限）、`WEAK_PASSWORD`（注册与重置的强度规则拒绝）、`AUTH_INVALID_CREDENTIALS`（登录失败统一文案，防枚举）、`AUTH_LOCKED`（连续失败锁定，含剩余时间）、`AUTH_RESET_TOKEN_INVALID`（重置链接过期/已用）；新增（2026-11-20 阶段 3 裁定登记，Q-2）：`ADMIN_FORBIDDEN`（非 operator 访问 `/api/v1/admin/**` 全端点一律 403，拦截器口径），`AUTH_CONSTANT_REQUIRED`（登录配置常量项〔§7.2.3〕配置为关被拒）；新增（2026-11-22 阶段 4 Q-2 裁定登记，本节）：`ORG_ACCESS_DENIED`（组织端点鉴权统一拒绝——非本组织成员/成员非 active/无所需 owner/admin 管理角色；P-2=服务层逐请求实时校验 membership 当前 status＋role，不引角色缓存、不做网关旁路）、`ORG_NOT_FOUND`（组织寻址无命中）、`ORG_MEMBER_NOT_FOUND`（目标成员不存在或不属本组织）。其余阶段 4 新增码分域落节：`INVITATION_NOT_FOUND`（§7.4.5）、`ORG_NAME_INVALID`（§7.4.7）、`ORG_POLICY_INVALID`（§5.3）、`ORG_QUOTA_INVALID`（§5.9）、`ORG_SEAT_REDUCE_BLOCKED`（§7.11）、`ORG_SPACE_NAME_TAKEN`（§8.8）、`ORDER_INVALID_STATE`/`PAYMENT_CALLBACK_INVALID`/`PAYMENT_CHANNEL_UNAVAILABLE`（§5.12）。

新增（2026-11-23 运营端双入口计划 T3 登记，本节）：`ACCOUNT_NOT_FOUND`（运营账号管理寻址无命中或目标已注销，404；与 `ORG_NOT_FOUND` 等寻址码并列，不暴露已注销账号的存在性）。**管理端会话域口径（同轮 T2 登记）**：`/api/v1/admin/**`（运营登录端点除外）统一校验 `platform_role='operator'`＋会话域 `admin`——非 operator 一律 403 `ADMIN_FORBIDDEN`（既有口径不变）；operator 的公共会话（会话域 `user`）→ 401 `AUTH_INVALID_CREDENTIALS`（公共令牌打管理端即被拒，见 §7.10）。

**新增（2026-11-20 底座整改 T01 登记；优先复用已有同义码，无同义码才具名）**：`BILLING_CONCURRENCY_LIMIT`（顶层执行并发准入超限，429；detail 含当前占用与上限——§3.3 整改计划）、`ORG_ENTITLEMENT_NOT_READY`（组织新执行时缺有效组织订阅/席位或策略缺省不可继承，409——§3.3）、`AUDIT_PAYLOAD_INVALID`（审计批次载荷白名单/结构校验失败，400；与断链 `AUDIT_CHAIN_BROKEN` 互补——§3.5）、`HUMAN_VERIFICATION_REQUIRED`（人机验证缺失或验证失败，400——§3.6）、`HUMAN_VERIFICATION_UNAVAILABLE`（人机验证服务不可达/未就绪，503——§3.6；离线或未获准公网部署拒绝启用验证，不静默降级为 off）、`PUBLISH_STATE_CONFLICT`（发布/退役的预期状态 CAS 转换失败，409；复用于 catalog/expert/plan 及价格/登录/邮件发布——§3.6）。非法并发配置（`max_concurrent_runs` 为 0/负数）复用 `GATEWAY_PARAM_REJECTED` 不另立码。

## 7.9 验收判据（对应 REQ-ACCOUNT）

| 需求 | 判据 |
|---|---|
| REQ-ACCOUNT-01 | SCENARIO-01/02/07 全过；未验证邮箱零 `business_account` 行 |
| REQ-ACCOUNT-02 | 手机号/邮箱 loginId 解析正确；无密码账号引导设密；被关方式服务端拒绝（绕过界面直调接口验证） |
| REQ-ACCOUNT-04 | SCENARIO-03/05/06 全过；重发幂等；membership_version 递增即时生效 |
| REQ-ACCOUNT-08 | 公开配置接口免登录可取且 ≤60s 生效；邮箱/密码恒开（尝试配置为关被拒绝）；变更审计存在 |
| DECISION-25 落点 | 手机号/微信通道开关默认关；开启后 §7.3.2/§7.3.3 流程可用（P1 验收） |
| US-CLI-74（2026-11-10 增补） | 改密端点旧密错误拒绝；新密码弱口令拒绝；改密后旧 refresh 失效（`policy_version+1`）；无密码账号走 `/password/set`（免旧密）；新密码异于当前校验 |

## 7.10 运营账号生命周期（US-PLT-18，P1；2026-11-07 源文档同步增补）

- **bootstrap（P-1 已裁；2026-11-23 运营端双入口计划 T1 改判）**：首个运营账号由**Flyway 种子迁移 `V3__seed_bootstrap_admin.sql` 写入**（替代原「部署初始化脚本」方案；`scripts/dev/operator.sh` 随之退役删除），确定性/可重复/可审计；开箱可经运营入口登录。人工提升入口仍不设——**后续运营账号的产生与收回走管理端 `/ops/accounts`**（对已注册账号授权/回收 `platform_role`，端点见 §7.8）；bootstrap 审计记 `actor_type='system'`、`actor_id='bootstrap'`、`action='operator.bootstrap'`。凭证与部署事项见本节末「部署与初始化」。
- **运营登录与管理端访问（2026-11-23 运营端双入口计划 T2 登记）**：运营入口（console `/ops/login`）调独立运营登录端点 `POST /api/v1/admin/auth/login`——凭据校验、账号锁定、限流同公共登录（§7.5），凭据有效后校验 `platform_role='operator'`（非 operator 拒 403 `ADMIN_FORBIDDEN`），成功签发**会话域 `admin`** 的稳定会话并写审计 `auth.admin_login`。管理端接口（`/api/v1/admin/**`，登录端点除外）统一校验「operator＋会话域 `admin`」：operator 经公共登录方式取得的会话（域 `user`）打管理端一律 401 `AUTH_INVALID_CREDENTIALS`——公共端点行为不变、客户端登录不受影响，operator 兼任普通账号/组织成员不冲突。
- **运营改密（2026-11-23 运营端双入口计划 T4 登记）**：运营入口用户菜单「修改密码」→ `PUT /api/v1/admin/me/password`（旧密验证＋强度规则同注册）；最小闭环——不递增 `policy_version`、当前会话不强制失效（console 成功后主动引导重新登录）；写审计 `operator.password_change`。
- **授权/回收**：在任 operator 将已注册账号 `platform_role` 置 `operator`/`none`，二次确认+写审计（操作人/对象/前后值，US-PLT-01 口径；审计 `operator.role.granted` / `operator.role.revoked`）；被授权者经运营入口重新登录后方可进入管理端（登录端点签发 admin 会话域）；回收后管理端访问即时拒绝——拦截器逐请求校验 `platform_role`（§7.8 会话域口径），已登录管理端会话在下次请求被拒。
- **停用/恢复**：`business_account.status` 置 `disabled` → 该账号全端登录与令牌刷新被拒（复用登录路径 status 校验），**并撤销该账号全部稳定会话**（已签发 access 即时失效；2026-11-23 运营端双入口计划 T3 登记——否则残留管理端会话在 access 有效期内仍可操作）；恢复=置回 `active` 并写审计（会话不复活，须重新登录）。**停用（影响全端）与角色回收（仅影响管理端）为两个独立动作**。
- **自我保护负例**：① 不能回收自身 operator 角色（须由其他在任 operator 操作）；② 不能停用或回收**最后一名在任 operator**（拒绝并说明，防管理端失管）。
- **权限模型**：MVP 单一 `operator` 角色（DDL 仅 `none/operator` 两态）；细分运营角色（只读运营/审计员）=P2 演进位（源未登记，不引入）。`platform_role` 与组织 `membership` 正交（operator 兼任组织成员不冲突）。
- **审计查询**：全部变更（授权/回收/停用/恢复）入 `system_audit_event`，可按时间/操作人筛选（US-PLT-01 管道复用）；被停用账号的历史审计记录保留。
- **服务端校验顺序（自我保护负例；2026-11-07 设计轮增补 US-PLT-18）**：全部运营账号操作按「① 操作者为在任 operator（`platform_role` 校验，US-PLT-01）→ ② 目标账号存在且未注销 → ③ 自我保护负例（回收类：目标 ≠ 操作者；停用/回收类：在任 operator 计数 > 1，按 `platform_role='operator' AND status='active'` 统计）→ ④ 执行+写审计」顺序；负例在写库前拒绝（错误码见 §7.8），不产生半执行状态。
- **「最后一名在任 operator」判定口径（2026-11-23 运营端双入口计划 T3 实现收口）**：仅当操作会减少在任 operator 集合（目标本身为在任 operator）时触发——回收或停用在任 operator 后，按 `platform_role='operator' AND status='active'` 统计的在任计数须 ≥ 1，否则拒 `LAST_OPERATOR_PROTECTED`；对非 operator 账号或非 active 的 operator 账号操作不减少在任集合、不触发该负例（仍受目标存在且未注销校验）。并发互相回收/停用经 operator 行锁串行化，后到事务按已提交状态重新计数。
- **部署与初始化（2026-11-23 运营端双入口计划，D-1 裁定）**：
  - 首个运营账号（`V3` 种子）：账号 `ops000000001`、邮箱 `super@uwork.io`、初始密码 `UWork@2026`（哈希沿 §7.5 Argon2id 唯一算法，由 `PasswordHasher` 同款参数生成后落迁移；明文仅登记于本节，属未发布期初始化值）。**首登后立即经运营入口「修改密码」**。
  - 运营入口（console `/ops/login`）与 `/api/v1/admin/**` 建议仅政务网/内网可达（网络层访问控制，属部署事项，不作本计划验收项）。
  - 建库：服务启动自动迁移（§2.7.1）。测试库重建 `make cloud-db-reset`；开发库 `uwork` 禁止普通 reset，在任何 DROP 前直接拒绝。仅专用商业化域重置可在双要素确认后执行：`UWORK_DEV_DB_CONFIRM=uwork UWORK_COMMERCIAL_RESET_CONFIRM=uwork make cloud-commercial-reset CLOUD_DB=uwork`。

---

## 7.11 组织生命周期：席位、转让、解散与暂停实现位（US-ENT-07/13/14/15；2026-11-07 设计轮增补）

**席位口径（US-ENT-07）**：占用=该组织 `status='active'` 的成员数；邀请接受时校验 `active 成员数 + 1 ≤ 当前订阅快照.seat_count`，满则 `ORG_SEAT_FULL` 且邀请保留 pending 可重试；成员移除/退出即时释放。扩容或缩减通过选择不同固定席位的在售组织套餐升级实现，不接受任意 `seats` 输入；组织下单、过渡代开与履约主体锁内均复查目标快照席位不低于 active 成员数与有效 pending 邀请数之和，不足返回 `ORG_SEAT_REDUCE_BLOCKED`，已付款订单转 `payment_conflict` 且不发权益。未购套餐或订阅已取消的组织席位为 0，一切接受被拦截并引导购买在售套餐（§7.4.7）。

**组织转让（US-ENT-13）**：owner 发起、目标为同组织 active 成员，双方确认（有效期 72h，既有裁定）。完成时锁组织对应计费主体→组织行→双方成员行，重验当前 owner 与目标资格；同一事务内**先降旧 owner 为 member，再升新 owner**，更新 organization.owner_account_id、双方 membership_version 并写审计，避免即时唯一索引撞双 owner。转让事务对外不可见无 owner 的中间态。并发转让在同组织锁下串行，第二笔重验发起者已非 owner 后拒绝；唯一索引仅兜底，不代替业务锁。验收并发转让/移除/降级交错，提交后恰好一个 owner 且 owner_account_id 一致。

**组织解散（US-ENT-14）**：先校验无进行中订单（created）、无未处置 payment_conflict；退款结构保留未启用，不构造新退款流程；已提供账务导出并留审计。不存在欠款结清/抵偿前置。锁组织主体→组织→相关订阅/成员后，云端同事务：组织 dissolved、全部 membership left 且版本递增、`business_organization_space` 归档且 version+1、所有组织订阅 auto_renew=0 且 revision+1、写审计。此事务**只操作云端**，绝不声称能修改离线设备 platform.db；本地 `business_space` 在下次同步或预检失败时归档、撤销装配与访问。已发送单次模型按原收费快照收尾，新调用/工具立即拒绝；终态后迟到支付转 payment_conflict 人工处置。个人账号/空间/积分与本地私人内容不被云事务删除。

**平台暂停组织的预检实现位（US-ENT-15 `suspended`；取舍，2026-11-07 设计轮增补）**：

| 方案 | 描述 | 评价 |
|---|---|---|
| **A（选定）** | 预检「计费主体解析」步骤（§5.5.2①）**新增校验点**：`owner_type='organization'` 时读 `business_organization.status`，非 `active` 即拒绝 | 单行读取（该行本就在主体解析路径上）、零写放大、语义直指组织状态；恢复=置回 `active`+审计，预检自动放行 |
| B（否决） | 暂停时对该组织全部成员 `membership_version+1`，复用成员移除失效机制 | N 行写放大；版本语义被挪用（成员关系并未变更）；恢复需再次全员 bump |

选 A：当前请求即读组织状态，所有新管理请求/工具/模型拒绝，不等待下一用户轮。仅已经发出的单次模型调用沿原计费快照完成；个人面不受组织暂停影响。恢复后新轮重新预检，不能重开已停止轮。

**暂停/恢复端点（2026-11-22 阶段 4 Q-1 裁定登记）**：`POST /api/v1/admin/organizations/{id}/suspend`·`/restore`（operator＋写审计；恢复=置回 `active` 并审计，预检自动放行、已停止轮不复活；见 §7.8 表）。

## 7.12 成员角色变更（US-ENT-17，P0；2026-11-10 同步轮增补）

- **操作面**：owner/admin 对成员执行 admin↔member 切换（端点见 §7.8 PATCH role）；角色枚举仅 `admin/member` 两值，owner 不可由本端点产生或变更（owner 仅可经 §7.11 转让流程变更，拒绝复用 `ORG_OWNER_TRANSFER_REQUIRED`）。
- **自我保护**：操作者=目标拒绝（`ORG_ROLE_SELF_CHANGE_FORBIDDEN`）；降级将致组织内无 admin 且无 owner 在任时拒绝（`ORG_LAST_ADMIN_REQUIRED`——owner 具备全部管理权，故仅当目标为唯一 admin 且无其他 admin/owner 时拦截）。
- **生效机制**：变更即 membership_version+1；下一次管理请求、工具守卫或模型请求读取当前角色/成员状态，即时拒绝被撤销权限，不允许沿轮快照继续工具循环。运行配置快照只保证已发出的单次模型参数/价格稳定，不是继续行使被撤销权限的许可。
- **并发与最后管理者**：角色变更/移除/退出/转让均锁组织主体→组织行→目标成员，统计 active 的 owner 或 admin **集合**；变更不得使集合为空（`ORG_LAST_ADMIN_REQUIRED`）。不能只锁各自目标行，否则同时移除不同管理员可绕过计数。owner 在任时不因无 admin 错拒；全程审计。验收同时降级两个管理员、owner 单独管理、暂停/移除后直调端点及在途调用收尾。
- **落点关联**：OQ-06（原 owner 降 member 后「由新 owner 单独授 admin」）的操作落点即本节；需求判据=US-ENT-17（client/enterprise 侧均为已裁决口径，零改判）。

## 7.13 邮件发送服务：平台级配置（US-PLT-19，P0；2026-11-24 配置域整改）

配置形态同 §7.2.1 配置键模式（**平台级单配置**：整个平台一份、不按企业分设，OQ-08 用户裁定 2026-11-10——管理端可配置便于维护）：

| 配置键 | 取值 | 默认 | 说明 |
|---|---|---|---|
| `email.provider_type` | `smtp` | smtp | 当前只开放已实现的 SMTP；API 邮件适配器验收前直接从可选面移除 |
| `email.connection.provider` | `qq` / `163` / `outlook` / `custom` | custom | 服务商预设标识；预设只含非密钥默认值 |
| `email.connection` | host/port/security_mode/username | 空 | `security_mode`＝`starttls` / `ssl` / `none`；明文须显式风险确认 |
| `email.credential_cipher` | 加密凭证 | 空 | **信封加密存储，界面永不回显明文**（先例 `api_key_cipher`，US-PLT-05） |
| `email.from_email` | 完整发件邮箱 | 空 | 严格解析真实发件地址并提取域名；不再用固定 `noreply@域名` 拼装 |
| `email.from_display` | 发件人显示名 | UWork | 展示名 |

- **服务商预设**：QQ 邮箱、163、Outlook 与自定义 SMTP 进入同一预设注册表；选择预设只自动回填 host/port/security_mode，实际用户名、发件邮箱与凭证仍由运营填写。预设值以服务商官方文档为准并登记版本。
- **配置校验**：`from_email` 必须是严格地址，`security_mode` 与端口组合必须合法；`none` 仅允许自定义服务商并二次确认。非法值返回 400 且不落库。存量行缺少用户名等必要非密钥字段时，摘要返回 `configured=false` 与 `missing_fields`，发送在联网前以 `stage=config` 失败，提示重新保存。
- **存储与迁移**：配置落 `system_email_config` 版本化行；`V4__email_from_address.sql` 将旧 `from_domain` 改为 `from_email`，旧域名迁移为 `noreply@域名`，旧完整邮箱原样保留。开发/测试库经既有重建流程重放迁移链。
- **非开发装配边界**：生产装配不得强依赖开发投递器；非开发环境未配置邮件时显式失败（`EMAIL_SEND_FAILED`/配置未就绪），不静默降级、不冒充发送成功。
- **统一管道**：验证码/邀请/重置/到期提醒/催缴/测试全部经本服务发送（US-CLI-57 通知事件登记表「邮件」列），不另建第二发送通道；配置变更对后续邮件立即生效（在途重试按旧配置完成）。
- **连接测试与发送分离**：`POST /api/v1/admin/email-config/connection-test` 不发送业务邮件，按 DNS→TCP→TLS→认证→SMTP 会话阶段返回 `ok/stage/latency_ms/trace_id/retryable/detail`；`POST /api/v1/admin/email-config/test` 才实际发送测试邮件。
- **发送语义**：SMTP/API 返回成功只表示「服务商已受理」，不得写成“已送达”；退信、投诉与最终送达须由回执或 webhook 证明，未实现前不宣称。
- **失败与观测**：统一 `EMAIL_SEND_FAILED`，ProblemDetail 附加 `stage/retryable/trace_id`；用户侧展示阶段化脱敏摘要，服务端写 WARN（含 trace_id、阶段、异常类型，不含凭证/正文/完整邮件地址）。运营侧保留失败审计与告警。
- **端点**：`GET /api/v1/admin/email-presets`（预设只读列表）、`PUT /api/v1/admin/email-config`（保存，版本冲突保护，审计 US-PLT-01 口径）、`GET /api/v1/admin/mail-config/summary`（白名单回显非密钥连接字段与完整发件邮箱；凭据仅返回「已配置」）、`POST /api/v1/admin/email-config/connection-test`、`POST /api/v1/admin/email-config/test`。
- **凭证不变量**：凭证不明文回显、不进入日志/审计/导出；留空编辑沿用既有密文不误清空，凭证轮换以再次保存完成（本阶段不设独立移除凭证端点）。

## 7.14 设备身份与注册协议（2026-11-19 阶段 2 裁定 Q-6：完整协议本阶段落地；US-CLI-67 用户面仍 P2）

- **密钥对**：客户端主进程在首次设备注册时生成 Ed25519 密钥对；私钥仅存 OS 钥匙串（§1.4 凭证红线），永不离开设备、不写数据根；`device.json`（§1.3）登记设备 ID 与公钥指纹。
- **应用身份（2026-11-27 T1b 裁定）**：Electron 主进程在 ready 前通过官方 `app.setName("uwork-client")` 与 `app.setPath("userData", <appData>/uwork-client)` 固定 canonical userData；开发、直接运行构建产物与打包形态共用该身份，禁止依赖默认 `Electron` 目录或用户绝对路径。
- **指纹**：`public_key_fingerprint = SHA-256(公钥 DER)` 十六进制；注册时连同公钥本体上送，云端校验指纹与公钥一致性后落 `business_device`（§2.7.1）。**唯一性与幂等绑定（2026-11-20 底座整改 T01/T03 登记）**：唯一键 `(account_id, public_key_fingerprint)`（§2.7.1 `uq_device_account_key`）；每次建立登录会话仍调用云端幂等登记/绑定，不以本地映射存在跳过云端绑定；吊销记录不自动复活（同账号同指纹吊销后不得注册新建设备行）。
- **本地预检**：云端 `POST /api/v1/devices` 前先经票据通道 `GET /v1/device/identity?account_id=...` 读取 `device.json`。无记录返回 404；有记录时返回全局 `public_key_fingerprint`、按账号 `device_id`（未登记账号为 null）与 `registered`。当前密钥指纹与全局指纹不一致时立即拒绝，云端注册调用次数必须为 0。
- **注册**：流程固定为本地密钥读取/生成 → `GET /v1/device/identity` 预检 → `POST /api/v1/devices` → 本地 `POST /v1/device/identity` 登记；预检失败不得调用云端。云端登记返回 short_id device_id，同账号多设备各自独立注册。客户端侧设备密钥只初始化一次：仅以「明确不存在」为初始化条件，网络/读取失败不生成新私钥；并发登记收敛为一组密钥。云端成功后本地写失败可安全重试，但本次账号运行时建立立即终止，不保存会话、不签发网关令牌。
- **本地冲突错误**：`LOCAL_DEVICE_IDENTITY_MISMATCH`（409，全局公钥指纹不一致）、`LOCAL_DEVICE_ACCOUNT_CONFLICT`（409，同账号已绑定其他云端设备）；响应 `detail` 为 `{code,message,trace_id}`，不再只返回裸文本或 `HTTP n`。客户端对未携带结构化 code 的注册/预检失败统一聚合为 `DEVICE_REGISTRATION_FAILED`，保留原始 `detail/status/trace_id`，不得静默降级。
- **吊销与生命周期**：网关令牌吊销（§6.9）即失效该设备调用面；设备查看/下线用户面属 US-CLI-67（P2），云端本阶段提供内部吊销接口位、不做用户界面。**吊销不复活（2026-11-20 底座整改 T03 登记）**：同账号同指纹的吊销（revoked）设备行不得被注册回读、也不得新建同指纹行——注册请求拒绝（`DEVICE_REVOKED`，409）；须换新密钥对重新登记新指纹。
- **恢复与登录唯一链路（2026-12 会话运行时整改阶段 7）**：`auth.restore()` 刷新 access 后与登录路径共用同一设备登记链路（本地密钥读取/生成 → 本地预检 → 云端幂等注册 → `device.json` 登记），不以本地映射存在跳过云端绑定。设备登记失败在账号运行时建立前终止：登录返回结构化失败码（`DEVICE_REGISTRATION_FAILED`/`LOCAL_DEVICE_*`/`DEVICE_REVOKED`），恢复返回 `restore_status=unavailable`＋同码 `code/detail`；两路径渲染同一错误码文案并保留重试入口。
- **禁止账号 ID 冒充设备 ID**：`device.json` 缺失/损坏时严格读取结果为「未登记」，只能经本协议重新登记；任何读写路径不得回落 `account_id` 作为 device_id，也不得据此签发网关令牌或读写设备隔离凭证。
- **令牌设备绑定**：网关令牌签发要求登录会话已绑定设备，且 `principal.device_id` 与请求 `device_id` 完全一致；不一致返回 `GATEWAY_TOKEN_INVALID` 403，且不得写令牌行。设备指纹查询按 `account_id + public_key_fingerprint` 联合条件执行，禁止跨账号 `findFirst`。
- **调用关联**：网关四关联校验（架构 §4）取 device_id＋网关令牌；指纹用于注册时防伪造与后续安全轮升级位，不做逐调用验签（性能边界，如实披露）。
- **设备环境推送（2026-12-25，US-CLI-209）**：主进程在账号运行时就绪后与系统唤醒（`powerMonitor` resume）后各推送一次 `PUT /v1/device/environment`，请求体 `{timezone}`（Electron `Intl.DateTimeFormat().resolvedOptions().timeZone`）；票据门与设备通道同口径；未知时区名、非法类型或空串返回 422 `KERNEL_ENVIRONMENT_INVALID`；内核只接受经 `zoneinfo` 校验的 IANA 时区，时区未知期间不注入任何环境事实（见 §4.12 环境事实）。

---

