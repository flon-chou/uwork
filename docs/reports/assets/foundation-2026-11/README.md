# 底座整改浏览器证据归档（foundation-2026-11）

来源：`/tmp/uwork-evidence/`（2026-11-21 T13 六链＋T17 浅/深走查浏览器证据原件，agent-browser 实操作产生），由质量复审轮（audit-foundation-quality-2026-11.md，维度 7）复制归档——`/tmp` 随重启清除，原件不可作为长期证据。

- `p1-*.png`～`p6-*.png`：T13 页面-1～6 六链证据（制品目录/渠道与覆盖/专家版本/套餐与试用/登录与邮件配置/旧定义导入）。
- `state-*.png`：三态证据（operator/普通账号 403/会话过期 401）。
- `t17-*.png`：T17 浅/深走查（概览、暗色持久化、焦点环、六链重采、UI-9 反馈）。
- `*debug*.png`：执行期排障截图（保留备查，非验收判据）。

排除项（不归档）：`op-token.txt`（含已过期 Bearer 令牌，令牌不入库）、`expert-id.txt`（无独立证据价值）、`legacy-agent.json` 与 `gongwen-skill-1.0.0.zip`/`skillzip/`（与 `uwork-server/src/test/resources/legacy/` 仓内测试资源同源，不重复入库）。

报告 §5 引用对照：`p1-1-created`→链 1 创建；`p3-2-diff`→链 3 版本 diff；`t17-3-overview-dark`→深色概览；`t17-ui9-*`→UI-9 失败反馈；其余按文件名前缀对应。
