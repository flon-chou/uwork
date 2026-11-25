# 客户端工作空间与设置中心修订验证

日期：2026-11-25

## 结论

T0～T12 已实施，T13 自动化门全部通过；真实 Electron 七步走查未执行。阻断原因是既有账号库 `platform.db` 的 `business_space` 表仍为 14 列，缺少本次新增的 `icon`、`color` 两列。按计划未删除、未重建、未改写任何既有账号库，因此不声明真实应用验收通过。

分支：`feat/client-workspace-settings-center-2026-11`。未推送、未合并。

阶段提交：

- `150f9b2` 修复输入卡模型空态与会话列表并完成阶段 A 验收。
- `f3a0754` 接通工作空间元数据与原子创建契约。
- `78f49a9` 完成输入卡工作空间选择与新建。
- `4d64f70` 交付设置中心四页与左栏导航。
- `a7a4f68` 完成记忆与工作空间设置页并退役旧页。

## 已执行验证

| 门 | 命令 | 实际结果 |
|---|---|---|
| 仓库护栏 | `make guardrails` | 四项通过；产品层 9,649/9,650，单文件最大 400/400。 |
| 内核测试 | `make kernel-test` | 319 项通过。 |
| 内核静态检查 | `make kernel-lint` | ruff 通过；mypy 40 个源文件无问题。 |
| 客户端 | `make client-check` | `tsc --noEmit` 通过；60 文件 318 项通过。 |
| 控制台 | `make console-check` | 23 文件 182 项通过。 |
| 云端 | `make cloud-test` | `mvn -q test` 退出码 0。 |
| 全量门 | `make check` | 退出码 0。 |
| 客户端零双轨 | `node scripts/client-retirement-check.mjs` | 通过；生产源码旧引用为零。 |
| 内核冒烟 | `cd uwork-client/frontend && pnpm smoke:kernel` | `SMOKE_PASS agentscope=2.0.12`。 |
| T12 目标测试 | MemoryPage、WorkspacesPage、SessionList、RouteAudit、routes、SettingsNav | 6 文件 28 项通过。 |

非阻断告警：Vite 原生配置加载提示、AntD `List`/`Space.direction` 弃用提示、Electron 构建动态导入提示、Maven Mockito/JDK agent 提示。上述告警未导致命令失败。

## 阶段 A 既有截图

以下截图在阶段 A 真实 Electron 走查中已生成并做视觉核对，可作为阶段 A 证据，不代替最终七步走查。

- [无模型时输入卡禁用态（亮色）](assets/client-workspace-settings-center-2026-11/stage-a-composer-no-model-light.png)
- [回复态单一停止按钮（暗色）](assets/client-workspace-settings-center-2026-11/stage-a-reply-stop-dark.png)
- [会话聚焦显示相对时间（亮色）](assets/client-workspace-settings-center-2026-11/stage-a-session-focus-time-light.png)

## 真实 Electron 七步状态

| 步骤 | 状态 | 说明 |
|---|---|---|
| 1. 无渠道账号模型禁用与 Enter 拦截 | 未执行 | 阶段 A 有组件测试与亮色截图；最终构建未重跑。 |
| 2. 有模型圆角、柔光、单一发送/停止、空间锁定 | 未执行 | 阶段 A 已验证回复态单一停止钮；最终构建未重跑。 |
| 3. 工作空间弹层搜索、不指定、失效、重命名、管理 | 未执行 | 依赖空间元数据新列。 |
| 4. 新建空间系统目录、名称回填、图标颜色、确认与重名 | 未执行 | 依赖空间元数据新列；确认与重名分支已有组件测试。 |
| 5. 设置中心返回、三组六页、记忆与工作空间维护 | 未执行 | 页面交互已有组件测试；真实窗口未走查。 |
| 6. 会话列表左线、hover/focus 时间与状态 | 未执行 | 阶段 A 有亮色截图；最终构建未重跑。 |
| 7. 全路由与关键按钮控制台、IPC、Promise 检查 | 未执行 | 需完成前六步后统一记录。 |

## 账号库阻断证据

只读检查 `/Users/flonchou/.uwork-dev/accounts/*/platform.db`，6 个账号库的 `business_space` 表均为 14 列，`icon`、`color` 均不存在。查询使用 SQLite `mode=ro&immutable=1`，未写入数据库。

`db.py` 对既有库跳过初始化，DDL 不会自动补列。下一步须由用户确认已备份并重建对应账号库，再执行真实 Electron 七步并补亮暗截图；在确认前保持阻断，不自动删库或改库。

## 本轮裁定与边界

- 新设置中心继续使用 `pages/settings.css`；退役门禁止旧皮肤模块与旧状态机，不再按文件名禁止当前设置样式。
- 旧 `pages/Workspace.tsx`、`pages/workspace.css`、`Workspace.test.tsx` 已删除；生产 `/workspace`、`workspace:rename`、手输文件夹路径均为零。
- 工作空间维护唯一落点为设置中心；侧栏空间行只准备草稿或跳设置中心管理。
- 未触碰 `connector_directory.py`，其既有未接线问题不在本轮范围。
- 未提交凭证、未改账号密码、未删除既有数据、未推送或合并分支。
