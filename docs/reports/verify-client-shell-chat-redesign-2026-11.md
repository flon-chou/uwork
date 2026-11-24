# 客户端外壳与对话工作台整改验证报告（2026-11）

- 范围：`docs/plans/client-shell-chat-redesign-2026-11.md` v1.6 的 T0～T13。
- 分支：`feat/client-shell-chat-redesign-2026-11`；基线 `d5f45ef`；worktree `uwork-wt-client-shell-chat-redesign`。
- 结论：T0～T13 计划项已实施；产品链路后端真链路、Electron 身份链、预览桩页面审计通过。**Electron 真实窗口的逐键 UI 冒烟未执行**，属未验证项，不作为通过证据。

## 1. 交付与提交链

| 任务 | 关键提交 |
|---|---|
| 计划 v1.6 入分支 | `13e731a` |
| T0 设计与术语回写 | `7fd7346` |
| T1～T2 运行时认证、网关令牌、草稿会话 | `45cf45e`、`0b5641f` |
| T3 官方流帧、开轮发送、历史游标 | `18c7635` |
| T3 后续修复：认证状态隔离 | `23ff100` |
| T4 输入区与模型选择 | `fe496eb` |
| T5 概览退役、默认页、迁移引导 | `8ce3482` |
| T5 后续修复：草稿单飞并发 | `d20a79c` |
| T6 外壳导航与 0 宽侧栏 | `2e74b3b` |
| T7 官方会话列表 | `3d74104` |
| T8 明度单轴与皮肤退役 | `4954df5` |
| T10 冷启动恢复与邮箱记忆 | `3ccf5a3` |
| T11 用量摘要与套餐购买编排 | `8a8db92` |
| T12 路由清单与操作审计 | `12ae3ad` |
| T13 预览桩、DOM 审计与报告 | 见本次收尾提交 |

## 2. 自动化验证

| 门 | 结果 |
|---|---|
| `make check` | 通过：内核 313 passed；客户端 50 files / 252 tests passed；console 22 files / 132 tests passed；云端 `mvn -q test` 无失败退出 |
| `make kernel-lint` | 通过：ruff、mypy；40 个源文件无问题 |
| `make guardrails` | 通过：GUARDRAIL-06/12/14/16；内核 9599/9600、单文件 400/400 |
| `node scripts/client-retirement-check.mjs` | 通过：生产源码旧引用为零；`routes.ts` 外无字面路由；购买调用点唯一 |
| `pnpm smoke:kernel` | 通过：`SMOKE_PASS agentscope=2.0.12` |
| Electron 身份冒烟驱动器 | 通过：隔离库＋真实 server＋真实 Electron/preload/IPC；注册、网关令牌密文、占位凭证、组织直连、登出、不复活旧会话；`SMOKE_PASS identity` |
| 经网关聊天 E2E | 通过：`uv run pytest tests/test_e2e_l1b.py -q`，1 passed；体验套餐→开轮→经模型网关→回复→尾部消耗→账本恒等 |
| DOM/页面审计 | 通过：`node scripts/dom-audit.js`，9 条路由 × 亮暗 18 张截图；0 对比度违规、0 非预期控制台错误 |
| 预览桩构建 | 通过：`vite build --config preview/vite.config.ts` |

## 3. 走查证据

- 截图：`docs/reports/assets/client-shell-chat-redesign-2026-11/*.png`。
- 审计结果：`docs/reports/assets/client-shell-chat-redesign-2026-11/dom-audit.json`。
- 复跑方式：
  1. `pnpm exec vite --config preview/vite.config.ts --port 5297 --strictPort --force`。
  2. 另起 Chromium remote debugging：`CHROME_DEVTOOLS_HTTP_URL=http://127.0.0.1:9333 node scripts/dom-audit.js --url http://localhost:5297`。

覆盖点：新会话空态、侧栏两组、0 宽折叠态入口、亮暗画廊种子、工作空间、计费/价格/套餐、设置、知识库、能力市场与已装管理、专家、迁移向导、组织页；导航从 `routes.ts` 派生；截图均无对比度违规。

## 4. 未验证项与风险

| 项 | 状态 | 处置建议 |
|---|---|---|
| Electron 真实窗口逐键点击聊天（点新会话→输入→开轮→SSE→自动标题→打断/模型切换） | 未执行 | 需用户在有桌面会话的机器上按 T13 冒烟脚本人工或 Electron driver 补做；本报告不关闭该项 |
| access token 刷新后仍开轮、空闲期网关重签后下一轮可用 | 仅单元/身份链覆盖，未做 Electron UI 连击 | 建议后续在真实 server＋Electron driver 中补场景 |
| 真实支付渠道 | 未执行 | 沿既有裁定：待密钥注入 |
| Windows/全平台视觉 | 未执行 | 审计与截图仅 macOS headless Chromium；Windows 双端按 Q-6 另测 |
| AntD 6 deprecation warnings（Space/Alert/List 等） | 仍存在 | 不影响本验收退出码；建议独立技术债清理，不与本计划混批 |

## 5. 最终口径

- 已完成：计划中 T0～T13 的静态与自动化可验证部分；旧双轨退役门、预算门、明度轴、购买唯一编排、路由唯一清单均已脚本化。
- 不能声明：Electron 真实窗口聊天全链路已通过；该项在 `docs/plans/client-shell-chat-redesign-2026-11.md` 仍是冒烟要求的必要证据，应按阻断项移交后续执行。
- 分支状态：未 push、未合并 main；`preview/dist/` 为本地构建产物，不纳入提交。
