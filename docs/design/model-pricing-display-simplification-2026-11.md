# 模型价格展示与显示名简化设计

> 元信息：角色＝模型价格展示口径与模型显示名真源简化｜状态＝已实施并合入 main｜日期＝2026-11-29（合入日期 2026-11-30）
> 上游真源：[software-design.md](software-design.md)、[client.md](client.md)、[platform.md](platform.md)、[console-ui.md](console-ui.md)、[glossary.md](glossary.md)
> 关联故事：US-CLI-45、US-PLT-06、US-PLT-07、US-PLT-08；关联需求：REQ-BILLING-09、REQ-BILLING-11、REQ-MODEL-01
> 交付边界：本文件是本轮简化设计真源；实施时按 §9 回写当前设计正文，不保留旧倍率兼容。

## 1. 问题与裁定

### 1.1 现场证据

2026-11-29 用户截图显示：控制台模型配置中“用户倍率（服务端计算）：未配置”，客户端同一模型显示“定价暂不可用”。实时核对结果：

- `qwen3.8-flash` 已有生效用户价格：输入 `0.1`、输出 `0.05`、缓存读/写 `0`、最低计费 `0`。
- 供应商成本价已配置，模型已上架。
- 分时价规则为 0 条；分时价不是模型就绪条件。
- `GET /api/v1/pricing` 返回 `base_model_id=null`、`ratio=null`。
- 根因：相对倍率依赖隐藏启动配置 `pricing.base_model_id`；模型配置完成不会自动产生基准模型。

### 1.2 用户裁定

1. 不打补丁，系统性移除相对倍率对隐藏基准模型的依赖。
2. 价格展示改为**绝对参考价**：固定 `输入:输出=3:1` 结构下的积分/千 token 单价。
3. 模型显示名由系统自动生成，允许运营修改；示例：`qwen3.8-flash → Qwen3.8-Flash`。
4. 自动命名采用纯分段首字母大写，不维护品牌词典；特殊名称由运营手动改。
5. 显示名真源统一落业务覆盖层，不新建独立展示表，不保留代码种子与覆盖层双来源。

## 2. 目标与非目标

### 2.1 目标

- 删除 `pricing.base_model_id`、相对倍率字段与基准模型选择。
- 价格接口返回可直接理解的绝对参考价。
- 模型显示名单一真源：运营覆盖优先，空值按模型 ID 自动生成。
- 控制台、客户端、内核降级视图使用同一命名规则与价格口径。
- 分时价明确可选，默认不展开新增表单。

### 2.2 非目标

- 不改实际扣费公式、四维单价、最低计费、分时计价匹配。
- 不改供应商成本价与路由就绪条件。
- 不改 BYOK 密钥存储、独立通道与不扣积分口径。
- 不新增基准模型配置面、独立展示表或品牌词典。
- 不保留旧 `ratio`、`base_model_id` 字段兼容。

## 3. 价格口径

### 3.1 参考结构单价

```text
reference_price_credits_per_ktok = (3 × input_credits_per_ktok + output_credits_per_ktok) ÷ 4
```

含义：固定 `输入:输出=3:1`、无缓存命中、无分时规则时的积分/千 token 单价。缓存读/写价格不参与该参考结构，但在详情中完整展示。

示例：当前 `qwen3.8-flash` 输入 `0.1`、输出 `0.05`，参考价为 `0.0875` 积分/千 token。

### 3.2 展示规则

- 控制台模型配置与列表展示“参考结构单价”，不再展示“用户倍率”。
- 客户端模型选择器悬浮与模型偏好页展示参考价，不再展示 `x.x×`。
- 悬浮/展开详情继续展示四维单价、最低计费与已有分时规则。
- 无分时规则不显示时段区块。
- 参考价最多保留 4 位小数，末尾零可省略；四维价全为 0 时显示 `0`，不伪造非零值。
- 无生效用户价格时显示“价格未配置”，不再使用“定价暂不可用”。

### 3.3 计费边界

参考价只是展示辅助。预检、守卫、结算仍使用当轮冻结的四维单价、最低计费与分时规则；参考价不落库、不进入账本。

## 4. 模型显示名

### 4.1 自动命名规则

输入为平台模型 ID 或自定义模型上游标识。规则：

1. 去除首尾 ASCII 空白（ASCII 空格、制表符、换行、回车、换页、垂直制表符）。
2. 按 `-`、`_`、ASCII 空格分段；其他空白与点号、数字不是分段符，也不开启新段。
3. 仅将每段 ASCII 字母的首字母大写、其余 ASCII 字母小写；非 ASCII 字符原样保留。
4. 保留原分隔符与段内点号、数字。
5. 空输入回退为原标识；不维护品牌词典。

示例：

| 输入 | 输出 |
|---|---|
| `qwen3.8-flash` | `Qwen3.8-Flash` |
| `deepseek-chat` | `Deepseek-Chat` |
| `gpt-4o-mini` | `Gpt-4o-Mini` |
| `custom_model` | `Custom_Model` |

### 4.2 真源与优先级

平台模型：

```text
overlay.display_name 非空 → 使用运营覆盖
overlay.display_name 为空 → autoDisplayName(model_id)
```

- `business_model_overlay.display_name` 是唯一运营覆盖载体。
- 代码种子 `model_adapter_seeds.json` 删除 `label`，只保留能力适配元数据。
- 云端 `GET /api/v1/models` 与 `GET /api/v1/admin/models` 返回最终显示名。
- 客户端平台模型只读消费云端显示名，不本地改写。
- 云端不可达时，内核降级视图按同一规则从模型 ID 生成显示名。

自定义模型：

- 继续由客户端本地存储与编辑显示名。
- 添加/编辑时显示名为空，按同一规则从上游模型标识生成默认名。
- 自定义模型不进入平台运营覆盖层。

### 4.3 编辑与校验

- 控制台模型配置抽屉增加“显示名称”输入框：值＝运营覆盖 `display_name`，空值时以最终自动名作为占位提示。
- 保存时 trim；空字符串保存为 `null`，表示恢复自动命名。
- 非空长度不超过 96，拒绝控制字符。
- 修改显示名写审计，保存前后值同事务。
- 显示名修改不影响模型 ID、渠道目录、价格版本与计费快照。

## 5. 数据模型与接口

### 5.1 迁移

新增 Flyway `V9__model_display_name.sql`：

```sql
ALTER TABLE business_model_overlay
  ADD COLUMN display_name VARCHAR(96) NULL;
```

不做旧数据回填。现有行 `display_name=null`，自动命名后当前 Qwen 仍显示 `Qwen3.8-Flash`。

### 5.2 删除项

- 删除配置键 `pricing.base_model_id`。
- 删除 `PricingView.base_model_id` 与 `ModelPriceEntry.ratio`。
- 删除 `AdminModelView.ratio`。
- 删除相对倍率计算与相关测试夹具。
- 删除模型适配元数据中的 `label` 字段。

### 5.3 新增/替换字段

| 载体 | 字段 | 语义 |
|---|---|---|
| `business_model_overlay` | `display_name` | 可空运营覆盖显示名；空＝自动 |
| `GET /api/v1/pricing` 模型行 | `reference_price_credits_per_ktok` | 绝对参考结构单价 |
| `GET /api/v1/admin/models` | `reference_price_credits_per_ktok` | 控制台同口径参考价 |
| `GET /api/v1/models` / `GET /api/v1/admin/models` | `label` | 最终显示名，语义不变 |
| `GET /api/v1/admin/models` | `display_name` | 可空运营覆盖值；`null` 表示当前使用自动命名，供控制台编辑回显 |

### 5.4 管理端写入

`PUT /api/v1/admin/models/{model_id}/defaults` 扩展接收可选 `display_name`：

- 缺省字段：不修改现有覆盖。
- 空字符串：清空覆盖，恢复自动命名。
- 非空字符串：trim 后校验并保存。
- 与 `is_available`、`default_level` 同次保存，写同一条审计。

## 6. 组件改造

### 6.1 云端

- `ModelAdapterMetadata` 去掉 `label`。
- `OverlayRepository` / `OverlayAdminService` 增加 `display_name` 读写。
- `ModelsController` / `AdminModelController` 统一输出最终显示名。
- `PricingController` 基于生效四维价计算参考价，不再注入基准模型。
- 保留 `structurePrice` 纯函数，删除相对 `ratio` 函数。

### 6.2 控制台

- 模型配置抽屉增加显示名称编辑。
- “用户倍率（服务端计算）”改为“参考结构单价（服务端计算）”。
- 模型列表价格摘要同步参考价口径。
- 高级区保留已有分时价列表；“新增分时价”默认收起，点击后展开。
- 起始/结束时刻占位示例只在展开后出现；未展开不展示可被误读为已配置的数值。

### 6.3 客户端与内核

- 倍率悬浮组件改名为价格悬浮组件，展示参考价。
- `formatRatio` 替换为参考价格式化。
- 模型选择器与偏好页继续消费云端 `label`。
- 内核合并视图：云端可达时平台模型显示名以云端为准；不可达时按同一规则生成。
- 自定义模型默认名与编辑沿用本地链路。
- 定价查询进入相关页面时重新校验，避免管理端改价后长时间复用旧结果。

## 7. 异常态

| 场景 | 处置 |
|---|---|
| 模型无生效用户价格 | 模型状态 `missing_price`；客户端显示“价格未配置” |
| 有生效用户价格 | 参考价必然可计算；零价显示 `0` |
| 云端不可达 | 模型目录显式不可达；降级显示名按自动规则生成 |
| 显示名为空 | 保存为 `null`，恢复自动命名 |
| 显示名超长/控制字符 | 拒绝保存，返回参数错误 |
| 分时价未填写 | 不发布分时规则 |
| 分时价只填起始或结束 | 拒绝保存 |

## 8. 验证

### 8.1 自动化

- 云端单测：自动命名规则、参考价公式、零价边界。
- 云端 IT：显示名修改/清空/审计；价格接口无 `base_model_id/ratio`；参考价正确。
- 内核 pytest：云端显示名优先、降级自动命名、自定义模型默认名。
- 控制台测试：显示名编辑、参考价展示、分时价默认收起与可选提交。
- 客户端测试：价格悬浮、缺价文案、模型名消费、进入页面重新校验定价。
- 护栏：文档链接、禁用词、依赖方向。

### 8.2 当前数据验收

- `qwen3.8-flash` 显示 `Qwen3.8-Flash`。
- 参考价显示 `0.0875 积分/千 token`。
- 无分时价规则时不显示时段区块，模型仍可正常展示。
- 控制台与客户端不再出现“基准模型未配置”或“定价暂不可用”。

## 9. 实施登记回写清单（已完成）

当前真源已按本轮裁定回写，不叠加平行修订稿：

- [x] 1. `software-design.md` §5.2.2：相对倍率改为参考结构单价；删除基准模型指定。
- [x] 2. `software-design.md` §5.7：价格展示与数据缺失口径改为参考价；删除 `base_model_id`。
- [x] 3. `software-design.md` §2.7.1：登记 `business_model_overlay.display_name` 与 V9。
- [x] 4. `software-design.md` §6.9：删除 `pricing.base_model_id` 配置键；管理端模型写入增加 `display_name`。
- [x] 5. `client.md` US-CLI-22/45：倍率展示改为参考价展示；缺价文案改为“价格未配置”。
- [x] 6. `platform.md` US-PLT-06/07：模型配置增加显示名编辑；倍率只读改为参考价只读。
- [x] 7. `console-ui.md` 模型配置页：显示名输入、参考价、分时价默认收起。
- [x] 8. `client-ui.md` 模型选择器/偏好页：参考价悬浮与详情。
- [x] 9. `glossary.md`：登记“参考结构单价”“模型显示名”；旧“倍率”归一为历史口径；“模型适配元数据”定义去掉展示信息。
- [x] 10. `docs/design/README.md`：登记本设计文件。

## 10. 开放项

无。价格口径、命名规则、数据真源、迁移与异常态均已裁定。