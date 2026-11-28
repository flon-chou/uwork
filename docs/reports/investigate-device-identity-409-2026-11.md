# 设备身份 HTTP 409 根因调查

> 日期：2026-11-27
> 性质：只读调查；未修改产品代码、云端数据库、设备、账号、权限、密钥或令牌。
> 目标：解释真实 Electron 中 `ensureDeviceRegistered` 的 409，以及随后网关令牌签发“设备不存在”的完整因果链。

## 1. 结论

真实 409 不是云端 `DEVICE_REVOKED`，也不是数据库唯一键冲突，而是**内核本地 `device.json` 的全局公钥指纹与本次 Electron 使用的设备密钥不一致**。

本次通过 `pnpm exec electron out/main/index.js` 启动，使用了默认 `Electron` userData，其中的设备密钥指纹为 `6439…`；共享数据根 `/Users/flonchou/.uwork-dev/device.json` 仍记录另一套 `uwork-client` userData 的指纹 `2b8f…`。云端按账号+新指纹成功新建设备 `bky3z223zxic` 并绑定登录会话；客户端随后把新指纹写入本地 `device.json` 时被 409 拒绝。

客户端捕获该 409 后没有短路，继续以账号 ID `t35mr2rnnqxc` 作为 `device_id` 签发网关令牌。云端设备 ID 是随机短 ID，账号 ID 不是设备 ID，因此查询返回 404“设备不存在”。

此外，日志栈显示 409 发生在 `auth:login` 的 `establishSession`，不是 `auth:restore`。恢复路径不调用 `ensureDeviceRegistered`，而是读取本地旧设备映射 `mkayrz6qu4vl`；云端网关令牌签发只校验设备属于当前账号且 active，不校验登录会话绑定设备，因此曾为旧设备签发令牌，形成第二层身份不一致。

### 1.1 用户裁定（2026-11-27）

- canonical userData 固定为 `uwork-client`；开发、直接运行构建产物与打包形态均不得使用默认 `Electron` 身份。
- 错误启动产生的 `bky3z223zxic` 暂保留 active，不吊销、不删除、不迁移；现有会话与令牌不改。
- 实施 T1b P0＋P1：固定应用身份、云端注册前本地指纹预检、设备失败短路、结构化本地错误、网关令牌会话设备绑定校验、按账号+指纹查询。
- 本阶段只改代码与测试，不修改 `uwork`/`uwork_cloud` 现有业务数据，不重建账号库，不重启客户端；真实 Electron 重试与数据库重建另行确认。

## 2. 关键证据

### 2.1 本地身份与 userData

| 证据 | 值 |
|---|---|
| 共享 `device.json` 全局指纹 | `2b8f2628be1a3e64316f0702f7ddb563a319c34aea523fa209d0743d29cb244c` |
| `device.json` 中 `t35mr2rnnqxc` 映射 | `mkayrz6qu4vl` |
| `Electron` userData 私钥密文对应公钥指纹 | `64393ad5c1d9bd5a9ea25ffedff0bdf6e51d2a97acd34d5d6896df9cc0c87eee` |
| `uwork-client` userData 私钥密文对应公钥指纹 | `2b8f2628be1a3e64316f0702f7ddb563a319c34aea523fa209d0743d29cb244c` |
| `Electron/device.key` 修改时间 | 2026-11-21 14:44:44 |
| `uwork-client/device.key` 修改时间 | 2026-11-23 12:46:07 |
| 本地 `t35mr2rnnqxc` 映射登记时间 | 2026-11-23 21:44:12 |

两个私钥密文均只在内存中解密并计算公钥指纹；未输出私钥、会话令牌、网关令牌或 API Key。

### 2.2 云端设备元数据（运行库 `uwork`）

| device_id | account_id | fingerprint | status | created_at |
|---|---|---|---|---|
| `mkayrz6qu4vl` | `t35mr2rnnqxc` | `2b8f…` | active | 2026-11-23 21:44:12 |
| `bky3z223zxic` | `t35mr2rnnqxc` | `6439…` | active | 2026-11-27 15:31:44 |

- 两行均为 active，没有 revoked 设备。
- `bky3z223zxic` 的创建时间与本次 Electron 启动后的设备登记时间吻合。
- 实际唯一约束为 `(account_id, public_key_fingerprint)`；状态约束为 `active/revoked`。
- `uwork_cloud` 库另有一条其他账号 `rz5smlrf7xcn` 使用 `2b8f…` 的记录，说明同一物理密钥曾跨账号/数据库环境使用；它不是本次运行库 `uwork` 的目标行。

### 2.3 登录会话与网关令牌元数据

| 证据 | 值 |
|---|---|
| 15:31:44 登录会话 `w6cvnwfydu2e` | 绑定 `bky3z223zxic`，active |
| 15:32:29 登录会话 `q7etzf2bnwdi` | 绑定 `bky3z223zxic`，active |
| 15:32:51 网关令牌 `6476m6vtkfay` | 绑定旧设备 `mkayrz6qu4vl`，active |
| `Electron` userData 令牌密文 | 2026-11-27 15:32:51 生成，可解密且结构有效 |
| `uwork-client` userData 令牌密文 | 2026-11-27 12:48:02 生成，可解密且结构有效 |

15:32:51 的令牌绑定旧设备 `mkayrz6qu4vl`，而当前登录会话绑定新设备 `bky3z223zxic`，证明恢复/签发路径没有校验“会话绑定设备＝令牌设备”。

## 3. 409 响应体性质

修复前客户端日志只保存了通用错误：

```text
[device] 设备身份注册未完成（下次登录重试）：
Error: device.json 登记失败：HTTP 409
```

原始响应 body 未被客户端保留。按内核实现，该 409 来自：

- `uwork-client/backend/uwork_kernel/device.py:62-65`：全局指纹不一致，抛出 `ValueError("device.json 已登记其他公钥指纹（设备密钥只初始化一次，§3.2）")`。
- `uwork-client/backend/uwork_kernel/device.py:97-104`：转为 `HTTPException(status_code=409, detail=str(exc))`。
- 内核没有该端点的 RFC 9457 异常处理器。

因此实际本地响应为 FastAPI 默认形态：

```json
{
  "detail": "device.json 已登记其他公钥指纹（设备密钥只初始化一次，§3.2）"
}
```

**没有 `code`、`title`、`trace_id`。**

云端 `DEVICE_REVOKED` 409 才会走 `GlobalExceptionHandler`，生成 RFC 9457 的 `code/title/detail/trace_id`；本次设备均 active，且云端第一步已成功，故不是该分支。

随后“设备不存在”来自云端网关令牌 404：

- `code`: `GATEWAY_TOKEN_INVALID`
- `title`: `Not Found`
- `detail`: `设备不存在`
- `trace_id`: 服务端生成，但客户端只读取 `detail`，日志未保存实际 `trace_id`。

## 4. 完整因果链

1. 本次启动命令直接运行 Electron，应用身份为默认 `Electron`，userData 为 `/Users/flonchou/Library/Application Support/Electron`。
2. `auth.ts:313-344` 的 `establishSession` 调用 `ensureDeviceRegistered`。
3. `device.ts:62-76` 从当前 userData 的 `device.key` 重导出公钥，得到指纹 `6439…`。
4. `device.ts:108-129` 经内核 `POST /v1/devices` 携带 Bearer、公钥 DER Base64 和指纹。
5. 内核 `proxy.py:33-69` 将请求透传到云端 `/api/v1/devices`；移除内核票据，保留 Bearer。
6. 云端 `DeviceController.java:56-76` 按指纹查询并过滤账号；当前账号没有 `6439…` 行，于是插入 `bky3z223zxic`，状态 active，并把登录会话绑定到该设备。
7. 客户端继续 `POST /v1/device/identity`，提交 `account_id=t35mr2rnnqxc`、`device_id=bky3z223zxic`、指纹 `6439…`。
8. 内核 `register_locally` 读取共享 `device.json`，发现全局指纹为 `2b8f…`，在检查账号映射前即抛出指纹冲突，返回本地 409。
9. `device.ts:127-140` 把响应压缩成通用 `Error`，丢弃 body；`auth.ts:325-332` 捕获后仅告警，不终止流程。
10. `deviceId` 仍保持初始值 `accountId`，即 `t35mr2rnnqxc`。
11. 当时 `Electron` userData 尚无可用网关令牌缓存，`auth.ts:277-295` 调用 `issueGatewayToken`。
12. `gateway-token.ts:45-62` 直连云端 `POST /api/v1/gateway-tokens`，请求体为 `{"device_id":"t35mr2rnnqxc"}`。
13. `GatewayTokenService.java:33-38` 按该 ID 查 `business_device`；账号 ID 不是设备短 ID，返回 404“设备不存在”。
14. 客户端把 `detail` 拼入错误，形成日志中的“网关令牌签发失败：设备不存在”。

## 5. 恢复路径与登录路径的差异

### 登录/注册路径

- `establishSession` 每次调用 `ensureDeviceRegistered`。
- 设备登记失败后继续，以账号 ID 作为设备 ID。
- 若缓存令牌不存在，会用错误设备 ID 签发令牌。

### 重启恢复路径

- `auth.ts:397-420` 的 `restoreSession` 不调用 `ensureDeviceRegistered`。
- `auth.ts:260-267` 从共享 `device.json` 读取账号映射；本次得到旧设备 `mkayrz6qu4vl`。
- `establishAccountRuntime` 优先复用缓存令牌；没有缓存时按旧设备 ID 签发。
- `GatewayTokenService.issue` 只校验设备存在、属于当前账号、active，**没有校验 `principal.deviceId()` 是否等于请求设备 ID**。
- `AuthSessionRepository.bindDevice` 只在 `device_id IS NULL` 时写入，已绑定会话不会改成旧设备。
- `AdmissionService.java:140-152` 在后续准入时才校验令牌设备与登录会话设备一致，不一致返回 401。

因此恢复路径可能短暂启动成功，但会话绑定新设备、令牌绑定旧设备，后续模型调用会被准入层拒绝。该问题与 409 后缺少短路叠加存在。

**未验证假设**：最终截图“登录状态暂时无法恢复”对应 `auth.restore` 的 `unavailable`，不是 409 本身。第二次启动主进程日志未记录具体抛错点，现有证据不能确定它失败于令牌签发、账号运行时启动还是网关凭证初始化；需要后续带结构化错误日志的复现，不能凭 409 日志推断。

## 6. 测试与提交覆盖

### 已有覆盖

- `frontend/src/main/__tests__/device.test.ts`：私钥加密、重启复用、并发单飞、安全存储不可用。
- `frontend/src/main/__tests__/gateway-token.test.ts`：令牌密文、重签顺序、吊销失败。
- `frontend/src/main/__tests__/auth-restore.test.ts`：刷新、恢复、登出、旧恢复结果失效。
- `backend/tests/test_device_identity.py`：本地幂等、账号映射冲突、全局指纹冲突、代理 Bearer 透传、票据账号绑定。
- `server/src/test/java/com/uwork/server/it/DeviceIT.java`：公钥指纹校验、会话绑定、重复注册幂等、revoked 409。
- `server/src/test/java/com/uwork/server/it/GatewayTokenIT.java`：令牌一次性回显、仅存哈希、多设备、跨账号 403、吊销。

### 缺口

1. 没有覆盖同一数据根下不同 Electron userData/应用身份产生不同设备指纹。
2. 没有覆盖 `ensureDeviceRegistered` 409/失败后必须禁止调用网关令牌签发。
3. 没有覆盖登录会话绑定设备 A、令牌签发设备 B 必须拒绝。
4. 没有覆盖跨账号同指纹时 `findByFingerprint` 的 `findFirst` 选择歧义。
5. 本地 409 未保留结构化 code/detail/trace_id，客户端又丢弃 body，线上无法定位具体冲突分支。
6. 现有测试均使用单一临时 userData 或 mock supervisor，未验证直接 `electron out/main/index.js` 与开发/打包启动的 userData 一致性。

### 近期提交

- `2ecb248`：设备私钥、会话与网关令牌迁移到异步 safeStorage，并增加设备密钥单飞；未改变 userData 选择，也未增加设备失败短路。
- `8c7a342`：引入 `device.json` 按账号映射、全局指纹冲突 409、云端 revoked 不复活；确立了当前冲突语义。
- `93fc1e8`：引入登录态鉴权、设备身份协议和网关令牌。

## 7. 最小修复方案（仅建议，未实施）

### P0：先消除多 userData 分裂

- 为开发、构建、打包启动固定同一应用身份/userData；当前最小验证方案是显式使用 `/Users/flonchou/Library/Application Support/uwork-client` 启动实施构建。
- 建议文件：`uwork-client/frontend/package.json`、Electron/Vite 启动配置、`src/main/index.ts` 或统一启动脚本。
- 建议测试：三种启动方式断言 `app.getPath("userData")` 与设备指纹一致。

### P0：设备登记失败必须短路

- `auth.ts`：`ensureDeviceRegistered` 失败时不得以账号 ID 继续签发令牌；无有效设备身份时终止账号运行时建立，返回结构化错误。
- `device.ts`：保留本地/云端 `code/detail/trace_id`，不要只抛 `HTTP n`。
- 建议测试：本地 409、云端 409、网络失败均不得调用 `/api/v1/gateway-tokens`。

### P0：在云端副作用前发现本地指纹冲突

- 在 `POST /v1/devices` 前增加本地身份预检，避免云端已新建设备后才发现 `device.json` 指纹不匹配。
- 预检失败返回登记过的本地设备身份错误码；错误码需先回写软件设计。
- 建议测试：共享数据根指纹冲突时，云端设备注册调用次数为 0。

### P1：网关令牌绑定会话设备

- `GatewayTokenService.issue` 校验 `principal.deviceId() != null && principal.deviceId().equals(request.device_id())`。
- 建议测试：会话绑定设备 A、请求设备 B 返回 403/409，且不写令牌行。

### P1：按账号查指纹

- `DeviceRepository` 增加 `findByAccountAndFingerprint(accountId, fingerprint)`，避免跨账号同指纹时 `findFirst` 歧义。
- 建议测试：两账号使用同一公钥指纹时各返回自己的设备行。

### P2：统一本地错误体

- 内核 `/v1/device/identity` 的 409 改为登记过的 RFC 9457/本地错误码，保留 detail 与 trace_id，便于定位指纹冲突或账号映射冲突。

## 8. 风险与需用户确认的动作

- `bky3z223zxic` 是本次错误启动产生的 active 云端设备；`mkayrz6qu4vl` 是本地仍映射的 active 旧设备。两者都关联有效登录会话/令牌，不能直接删除或吊销。
- 若固定使用 `uwork-client` userData，可复用现有 `2b8f…` 密钥、`mkayrz6qu4vl` 映射和令牌缓存；但仍需处理当前已绑定 `bky3z223zxic` 的登录会话。
- 若坚持使用 `Electron` userData，需要单独批准密钥/会话/令牌迁移、本地映射调整和旧设备处置；不能静默覆盖 `device.json`。
- 吊销 `bky3z223zxic` 会使绑定它的登录会话失效；吊销 `mkayrz6qu4vl` 会令旧网关令牌失效。必须由用户选择保留、吊销或迁移。
- 首次失败后账号库曾回滚为旧结构；2026-11-27 使用 T1b canonical 构建重新授权重建并完成真实 Electron 核心验收，详见 `verify-client-console-systematic-remediation-2026-11.md`。

## 9. T1b 实施结果（2026-11-27）

### 已实施

- Electron 主进程新增 `configureAppIdentity`，通过官方 `app.setName/app.setPath` 固定 `uwork-client` 与 `<appData>/uwork-client`；直接构建产物真实冒烟确认 `name=uwork-client`、`userData=/Users/flonchou/Library/Application Support/uwork-client`。
- 内核复用 `GET /v1/device/identity` 增加云端注册前预检；有全局记录时返回 `registered/device_id/public_key_fingerprint`。
- 本地指纹冲突与账号映射冲突改为 `LOCAL_DEVICE_IDENTITY_MISMATCH`、`LOCAL_DEVICE_ACCOUNT_CONFLICT`，`detail` 含 `code/message/trace_id`。
- 客户端新增 `DeviceIdentityError`，保留 `code/detail/traceId/status`；指纹预检失败时 `/v1/devices` 调用次数为 0。
- `establishSession` 移除设备失败 catch；本地 409、云端 409、网络失败均终止账号运行时建立，不调用网关令牌签发。
- 云端令牌签发增加登录会话绑定设备一致性校验；不一致 403 且不写令牌行。
- 云端设备查询改为 `account_id + public_key_fingerprint`，删除跨账号 `findByFingerprint`。
- 新增只读 `smoke:app-identity`，不读取真实会话、不启动内核；完整 `smoke:identity` 本阶段不运行。

### 红绿与全量证据

| 验证 | 结果 |
|---|---|
| 应用身份单测红灯/绿灯 | 退出码 1 / 0；1 passed |
| 内核预检与结构化错误红灯/绿灯 | 退出码 1 / 0；10 passed |
| 客户端预检/短路红灯/绿灯 | 退出码 1 / 0；10 passed |
| `DeviceIT` 仓库方法缺失红灯 | 退出码 1；testCompile 找不到方法 |
| `GatewayTokenIT` 会话设备不一致红灯 | 退出码 1；期望 403 实际 200 |
| 隔离库 `DeviceIT,GatewayTokenIT` 绿灯 | 退出码 0；使用 `-Dsurefire.exclude.it=` 与 `uwork_cloud_it` |
| `make client-check` | 退出码 0；433 passed |
| 临时 `UWORK_DATA_ROOT` 下 `make kernel-test` | 退出码 0；325 passed |
| `make kernel-lint` | 退出码 0 |
| `make cloud-test` | 退出码 0 |
| `pnpm build` | 退出码 0 |
| `pnpm smoke:app-identity` | 退出码 0；`SMOKE_PASS app_identity` |
| `make guardrails` | 退出码 0；产品层 `9645/9650`，`device.py` 107 行 |

首次 Maven 命令覆盖了错误的 `excludedGroups` 参数，实际 0 tests；已改为覆盖 pom 自定义属性 `surefire.exclude.it`，并以 surefire 失败/通过输出复核真实执行。

### canonical 真实验收结果

- 2026-11-27 已按用户授权使用 canonical `uwork-client` 构建完成完整备份→重建→真实 Electron 验收。
- 备份目录：`/Users/flonchou/.uwork-dev/backups/20261127-232232-954141-t35mr2rnnqxc-canonical`；备份前后主库 SHA-256 均为 `6f9af0df965b0f6c4ea8c187303d2e3772c96c0fcf36d10ea00d73af1e14c3af`。
- 新库 `business_space` 含 `icon/color`，`install.db` 完整，`PRAGMA integrity_check` 均为 `ok`；真实会话恢复与三项内核接口 200 通过。
- 模型不可达、Enter/发送零调用、侧栏坐标三轮、亮暗主题与渲染控制台零错误通过。
- canonical 会话 `vwiebponazmf` 与令牌 `ew2wkwhxzu57` 均绑定 `mkayrz6qu4vl`；`bky3z223zxic` 及错误 Electron 路径会话/令牌保持不动且未参与验收。
- 键盘 Tab 焦点顺序未覆盖侧栏折叠按钮，保留 T10 风险。

### 未执行与边界

- 未修改 `uwork`/`uwork_cloud` 现有业务数据，未吊销、删除或迁移 `bky3z223zxic`，未改错误 Electron 路径的会话/令牌。
- 未恢复旧账号业务数据；旧数据仅保留在本次完整备份中。
- dev 与 packaged 形态未分别启动；直接构建产物元数据已由真实 Electron 冒烟验证。
- 完整 `smoke:identity` 会读取真实 `uwork-client` userData，本阶段明确不运行。

## 10. 只读验证记录

- 前端现有相关测试：22 passed，退出码 0。
- 内核 `tests/test_device_identity.py`（临时 `UWORK_DATA_ROOT`）：8 passed，退出码 0。
- 云端只读查询：`uwork.business_device`、`uwork.business_auth_session`、`uwork.business_gateway_token` 非密文字段与 `SHOW CREATE TABLE`。
- 调查阶段未运行会清空测试库的 `DeviceIT`/`GatewayTokenIT`，未重启 UWork 客户端，未实施修复；T1b 实施后的隔离 IT 见 §9。
