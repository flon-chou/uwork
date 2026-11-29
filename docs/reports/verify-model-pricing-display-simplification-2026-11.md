# 模型价格展示与显示名简化验证报告

> 日期：2026-11-30
> 范围：T0～T6 全部完成；分支 `feat/pricing-display-full-2026-11` 基于 main `3051f5a`。
> 设计：[model-pricing-display-simplification-2026-11.md](../design/model-pricing-display-simplification-2026-11.md)
> 计划：[model-pricing-display-simplification-2026-11.md](../plans/model-pricing-display-simplification-2026-11.md)

## 1. 交付内容

- 删除 `pricing.base_model_id`、相对倍率 `ratio` 与 `RatioMaterializer`。
- 公开定价与管理端模型视图统一返回 `reference_price_credits_per_ktok=(3×输入价+输出价)÷4`。
- `business_model_overlay.display_name` 成为平台模型显示名唯一运营覆盖；空值按 ASCII 分段首字母大写自动生成。
- 生产/测试模型种子删除 `label`；平台模型最终显示名由覆盖层或自动规则产出。
- 显示名保存支持缺省保持、空串清空、trim、96 字符与控制字符校验；并发发布使用原子建行取锁、锁内前后快照与同事务审计。
- 控制台支持显示名编辑、参考价展示与可选分时价；客户端支持加载/失败/刷新失败/缺价状态、BYOK 隔离与键盘可达价格详情。
- 自定义模型创建与编辑均允许空显示名恢复自动名，超长自动名返回 422。

## 2. 自动门禁结果

| 门禁 | 结果 |
|---|---|
| `make guardrails` | 通过：GUARDRAIL-06/12/14/16 与客户端零双轨门 |
| `make paths-check` | 通过 |
| `make kernel-lint` | 通过：ruff、mypy |
| `make client-check` | 通过：TypeScript＋95 文件/533 测试 |
| `make console-check` | 通过：TypeScript＋27 文件/247 测试 |
| `make cloud-test` | 通过：204 例单测/架构测试 |
| 定向内核测试 | 通过：15 例 |
| 定价/模型 IT | 通过：23 例（ModelAdminIT 10、PricingPublicIT 6、PriceAdminIT 4、L7PricingIT 3） |
| `git diff --check` | 通过 |

## 3. 内核全量基线对比

- 标准 `make kernel-test`：`340 passed / 6 failed / 4 errors`。
- 失败集合与 main 既有基线一致：
  - `test_e2e_l1b` 1 项；
  - `test_e2e_l5_client` 2 项；
  - `test_official_skeleton` 1 项；
  - `test_runtime_auth` 2 项；
  - `test_sentinel` 4 项 error。
- 使用隔离 `UWORK_DATA_ROOT` 并排除 3 项既有 `qwen-flash` 种子失配 E2E 后：`347 passed / 3 deselected`。
- 本轮未修改上述既有失败用例或种子清理提交。

## 4. 复审结论

- T0/T3/T4/T5 非服务端合流：通过。
- T1 参考价：Spec ✅ / Quality Approved。
- T2 显示名与并发：四轮修复后通过；真实 MySQL 双事务覆盖已有行、缺行、显式/缺省发布与审计前后值。
- 完整分支最终修复：五项原问题全部 ADDRESSED。
- 唯一新增“确认框未 trim”Important 经源码复核为误报：`defaults.display_name` 来自 `nextDisplay = values.display_name.trim()`，确认框与持久化值同源。

## 5. 提交清单

| 提交 | 内容 |
|---|---|
| `90d603f` | 回写模型参考价与显示名简化口径 |
| `8fd7fdd` | 内核模型显示名云端优先与自动命名 |
| `05beb5e` | 控制台显示名编辑与参考价展示 |
| `3982216` | 客户端参考价悬浮与显示名消费 |
| `8a41bea` | 保留有效定价并修复价格详情键盘可达性 |
| `e0dfc3c` | 删除相对倍率改为绝对参考结构单价 |
| `1ba4b75` | 模型显示名统一覆盖与自动命名 |
| `95498a8` | 标注包结构合入后的服务端任务路径 |
| `2a56c8b` | 防止并发缺省更新覆盖模型显示名 |
| `cd353c8` | 先建覆盖行避免并发发布死锁（中间修复，后续被原子方案取代） |
| `a693a90` | 以原子 upsert 消除覆盖行锁升级死锁（中间修复） |
| `b2406ca` | 锁内读取覆盖行确保审计快照实际一致 |
| `ba76706` | 完善参考价异常态与显示名恢复规则 |
| `0aef2d0` | 统一显示名边界并完成参考价展示终审 |

## 6. 待人工验收

1. 重启 dev 云端服务应用 V9，确认 `GET /api/v1/pricing` 无 `base_model_id/ratio`，`qwen3.8-flash` 参考价为 `0.0875`。
2. 控制台模型配置：显示名 `Qwen3.8-Flash`、参考价、分时价默认收起、清空覆盖名恢复自动名。
3. 客户端模型选择器与偏好页：参考价悬浮、缺价/刷新失败状态、键盘展开分时规则。
4. V9 已被本轮占用；后续模型能力真源收敛与聊天窗口重设计计划须顺延 V10。
