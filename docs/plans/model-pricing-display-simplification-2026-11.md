# 模型价格展示与显示名简化实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 删除隐藏基准模型与相对倍率，改为绝对参考结构单价；模型显示名统一由业务覆盖层承载并支持自动命名与运营修改。

**Architecture:** 云端 `business_model_overlay.display_name` 是平台模型显示名唯一运营覆盖；空值按模型 ID 分段首字母大写自动生成。价格接口基于生效四维价计算 `reference_price_credits_per_ktok`，不再读取 `pricing.base_model_id`。控制台编辑显示名与价格，客户端/内核只读消费同一口径。

**Tech Stack:** Java 25 / Spring Boot / Flyway / Maven；Python 3.12 / uv / AgentScope 2.0.12；TypeScript / React / Vite / Ant Design / Vitest。

**Spec:** [docs/design/model-pricing-display-simplification-2026-11.md](../design/model-pricing-display-simplification-2026-11.md)

## Global Constraints

- 文档与代码注释一律中文。
- 表、字段、接口、错误码唯一登记在 `docs/design/software-design.md`；新增先登记再实现。
- Flyway 迁移链是库结构唯一真源；已应用迁移不修改；本轮新增 `V9__model_display_name.sql`。
- 接口无契约层；后端实现为真源，客户端/内核自持类型，不手搓平行 mock 契约夹具。
- 错误体统一 RFC 9457；成功响应直接返回资源 JSON。
- Java 通用字符串操作优先 Hutool；禁止引用 uwork-client 资产。
- 内核禁止导入 `agentscope.*._*` 私有模块、禁止 monkeypatch；渲染层禁止导入 electron。
- 开发期未发布，不保留旧 `ratio`、`base_model_id`、种子 `label` 兼容。
- 云端单测命令：`cd uwork-server && mvn -q -am -Dtest=<TestClass> -Dsurefire.failIfNoSpecifiedTests=false test`。
- 云端 IT 命令：`cd uwork-server && mvn -q -am -Dtest=<TestClass> -Dgroups=it -Dsurefire.exclude.it= -Dsurefire.failIfNoSpecifiedTests=false test`。
- 内核测试：`cd uwork-client/backend && uv run pytest -q`； lint：`uv run ruff check . && uv run mypy`。
- 控制台/客户端门禁：`pnpm typecheck && pnpm test`。
- 提交信息 Conventional Commits，首行 ≤100 字符；提交前跑 `make guardrails` 与所改子项目测试。
- 未获用户显式提交授权时，执行到“待提交”停下询问；本计划中的 commit 步骤不自动视为授权。

## File Structure

| 文件 | 职责 |
|---|---|
| `docs/design/software-design.md` | 回写参考价、显示名字段、接口与配置键删除 |
| `docs/design/client.md` / `platform.md` / `console-ui.md` / `client-ui.md` | 回写三端故事与 UI 口径 |
| `uwork-server/src/main/resources/db/migration/V9__model_display_name.sql` | 新增 overlay 显示名覆盖列 |
| `uwork-server/src/main/java/com/uwork/server/pricing/ReferencePriceMaterializer.java` | 绝对参考结构单价纯函数 |
| `uwork-server/src/main/java/com/uwork/server/gateway/ModelDisplayName.java` | 模型 ID 自动显示名纯函数 |
| `uwork-server/src/main/java/com/uwork/server/gateway/OverlayRepository.java` | overlay 显示名读写 |
| `uwork-server/src/main/java/com/uwork/server/gateway/OverlayAdminService.java` | 显示名覆盖校验、保存、审计 |
| `uwork-server/src/main/java/com/uwork/server/gateway/ModelAdapterMetadata.java` | 去掉展示 label，仅保留能力适配 |
| `uwork-server/src/main/java/com/uwork/server/pricing/PricingController.java` | 公开价格接口返回参考价 |
| `uwork-server/src/main/java/com/uwork/server/gateway/AdminModelController.java` | 管理端模型聚合返回参考价与显示名覆盖 |
| `uwork-server/src/main/java/com/uwork/server/gateway/ModelsController.java` | 客户端模型目录返回最终显示名 |
| `uwork-console/src/api/model.ts` | 控制台模型/价格类型 |
| `uwork-console/src/domains/platform/model/ModelConfigDrawer.tsx` | 显示名编辑与保存 |
| `uwork-console/src/domains/platform/model/ModelPriceForm.tsx` | 参考价展示、分时价可选表单 |
| `uwork-client/backend/uwork_kernel/model_display.py` | 内核侧同一自动命名规则 |
| `uwork-client/backend/uwork_kernel/capability_registry.py` | 平台模型显示名合并与降级 |
| `uwork-client/backend/uwork_kernel/custom_model_store.py` | 自定义模型空显示名默认生成 |
| `uwork-client/frontend/src/renderer/src/pricing.ts` | 参考价格式化 |
| `uwork-client/frontend/src/renderer/src/components/ModelPriceHover.tsx` | 价格悬浮组件，替换倍率悬浮 |
| `uwork-client/frontend/src/renderer/src/queries/billing.ts` | 定价查询进入页面重新校验 |

---

### Task 0: 设计真源回写

**Files:**
- Modify: `docs/design/software-design.md`
- Modify: `docs/design/client.md`
- Modify: `docs/design/platform.md`
- Modify: `docs/design/console-ui.md`
- Modify: `docs/design/client-ui.md`
- Modify: `docs/design/glossary.md`
- Modify: `docs/design/README.md`

**Interfaces:**
- Consumes: 已批准设计 §9 回写清单。
- Produces: 后续代码任务可引用的当前真源口径。

- [ ] **Step 1: 回写 software-design 价格口径**

在 `software-design.md` §5.2.2 将相对倍率定义替换为：

```markdown
### 5.2.2 用户口径「参考结构单价」（全平台唯一口径）

**定义**：用户可见的参考结构单价是一个**绝对展示价**——

```text
基准结构：输入:输出 = 3:1（按千 token），缓存命中 0%，思考关闭
参考结构单价 = (3 × input_credits_per_ktok + output_credits_per_ktok) ÷ 4
```

- 参考结构单价由 `business_model_price` 当轮生效四维价计算，单位积分/千 token。
- 不指定基准模型，不计算相对倍率；`pricing.base_model_id` 配置键删除。
- 缓存读/写价格不参与参考结构，但在详情中完整展示。
- 套餐/组织差异不进参考价；差异走套餐规则。
```

在 §5.7 将“倍率”展示改为“参考结构单价”，数据缺失文案改为“价格未配置”；删除 `base_model_id` 响应字段描述。

- [ ] **Step 2: 回写表与接口登记**

在 `software-design.md` §2.7.1 `business_model_overlay` 登记：

```sql
display_name VARCHAR(96) NULL  -- 运营覆盖显示名；NULL＝按 model_id 自动命名（V9）
```

在 §6.9 删除 `pricing.base_model_id`；`PUT /api/v1/admin/models/{model_id}/defaults` 增加可选 `display_name`：缺省不修改，空字符串清空覆盖，非空 trim 后 ≤96 且拒绝控制字符。`GET /api/v1/admin/models` 增加 `display_name` 可空覆盖值与 `reference_price_credits_per_ktok`；`GET /api/v1/pricing` 模型行删除 `ratio`，增加 `reference_price_credits_per_ktok`，顶层删除 `base_model_id`。

- [ ] **Step 3: 回写三端故事与 UI**

- `client.md` US-CLI-45：标题与判据从“模型倍率”改为“模型参考价”；`x.x×` 改为积分/千 token；缺价文案“价格未配置”。
- `platform.md` US-PLT-06/07：模型配置增加显示名编辑；倍率只读改为参考价只读。
- `console-ui.md` 模型配置页：显示名输入、参考价、分时价新增表单默认收起。
- `client-ui.md` 模型选择器/偏好页：参考价悬浮与详情。
- `glossary.md`：确认“参考结构单价”“模型显示名”已登记；“模型适配元数据”定义去掉“显示信息”。

- [ ] **Step 4: 运行文档护栏**

Run: `make doc-links terms`
Expected: GUARDRAIL-12 与 GUARDRAIL-06 通过。

- [ ] **Step 5: 提交（需用户授权）**

```bash
git add docs/design/software-design.md docs/design/client.md docs/design/platform.md docs/design/console-ui.md docs/design/client-ui.md docs/design/glossary.md docs/design/README.md docs/design/model-pricing-display-simplification-2026-11.md
git commit -m "docs(design): 回写模型参考价与显示名简化口径"
```

---

> 包结构整改已于 2026-11-29 合入 main（`3051f5a`）。T1/T2 的旧包路径由执行简报 `task-1-server-brief.md` / `task-2-server-brief.md` 覆盖：`pricing` 归 `commerce/pricing`，`gateway` 归 `modelgateway/adapter|channel`，`PriceRow/BandRow/OverlayRow` 已改为 `PriceDO/PriceBandDO/OverlayDO`，控制器只走 `PriceQueryService`。

### Task 1: 云端删除相对倍率并返回参考价

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/pricing/ReferencePriceMaterializer.java`
- Create: `uwork-server/src/test/java/com/uwork/server/pricing/ReferencePriceMaterializerTest.java`
- Delete: `uwork-server/src/main/java/com/uwork/server/pricing/RatioMaterializer.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/pricing/dto/PricingView.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/pricing/PricingController.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/dto/AdminModelView.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/AdminModelController.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/PricingPublicIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/ModelAdminIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/PriceAdminIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/L7PricingIT.java`

**Interfaces:**
- Consumes: `PriceRepository.PriceRow`、`DimensionPrices`、`PricingCalculator.rawCredits`。
- Produces: `ReferencePriceMaterializer.referencePrice(DimensionPrices): BigDecimal`；`PricingView.ModelPriceEntry.reference_price_credits_per_ktok`；`AdminModelView.reference_price_credits_per_ktok`。

- [ ] **Step 1: 写失败单测**

Create `ReferencePriceMaterializerTest.java`:

```java
package com.uwork.server.pricing;

import static org.assertj.core.api.Assertions.assertThat;

import com.uwork.server.pricing.dto.DimensionPrices;
import java.math.BigDecimal;
import org.junit.jupiter.api.Test;

class ReferencePriceMaterializerTest {

    @Test
    void 参考结构单价为3比1结构每千token均价() {
        DimensionPrices prices = new DimensionPrices(
                new BigDecimal("0.1"), new BigDecimal("0.05"),
                BigDecimal.ZERO, BigDecimal.ZERO);
        assertThat(ReferencePriceMaterializer.referencePrice(prices))
                .isEqualByComparingTo("0.0875");
    }

    @Test
    void 四维价全零时参考价为零不伪造() {
        DimensionPrices prices = new DimensionPrices(
                BigDecimal.ZERO, BigDecimal.ZERO, BigDecimal.ZERO, BigDecimal.ZERO);
        assertThat(ReferencePriceMaterializer.referencePrice(prices))
                .isEqualByComparingTo("0");
    }
}
```

- [ ] **Step 2: 运行单测确认失败**

Run: `cd uwork-server && mvn -q -am -Dtest=ReferencePriceMaterializerTest -Dsurefire.failIfNoSpecifiedTests=false test`
Expected: FAIL，`ReferencePriceMaterializer` 不存在。

- [ ] **Step 3: 实现参考价纯函数**

Create `ReferencePriceMaterializer.java`:

```java
package com.uwork.server.pricing;

import com.uwork.server.pricing.dto.DimensionPrices;
import com.uwork.server.pricing.dto.TokenUsage;
import java.math.BigDecimal;
import java.math.MathContext;
import java.math.RoundingMode;
import java.util.List;

/** 参考结构单价（设计 §3.1：输入:输出=3:1，积分/千 token；仅展示，不入账）。 */
public final class ReferencePriceMaterializer {

    private static final TokenUsage BASE_STRUCTURE = new TokenUsage(3000L, 1000L, null, null);
    private static final BigDecimal FOUR = BigDecimal.valueOf(4);

    private ReferencePriceMaterializer() {}

    public static BigDecimal referencePrice(DimensionPrices prices) {
        BigDecimal structureCredits = PricingCalculator.rawCredits(BASE_STRUCTURE, prices, List.of(), false);
        return structureCredits.divide(FOUR, MathContext.DECIMAL64).setScale(4, RoundingMode.HALF_UP);
    }
}
```

Delete `RatioMaterializer.java`。

- [ ] **Step 4: 替换 DTO 与控制器**

`PricingView`：删除顶层 `base_model_id`；`ModelPriceEntry` 删除 `BigDecimal ratio`，改为 `BigDecimal reference_price_credits_per_ktok`。

`PricingController`：删除 `@Value("${pricing.base_model_id:}")` 构造参数与 `baseModelId` 字段；`buildView()` 删除 base 查找；模型行使用：

```java
ReferencePriceMaterializer.referencePrice(toDimension(row))
```

`AdminModelView`：删除 `BigDecimal ratio`，改为 `BigDecimal reference_price_credits_per_ktok`。

`AdminModelController`：删除 `baseModelId` 注入与 base 价格查找；`toView` 中：

```java
price == null ? null : ReferencePriceMaterializer.referencePrice(dimensions(price))
```

- [ ] **Step 5: 更新云端 IT**

删除上述 IT 的 `@SpringBootTest(properties = "pricing.base_model_id=...")` 属性。断言改为：

```java
.andExpect(jsonPath("$.base_model_id").doesNotExist())
.andExpect(jsonPath("$.models[?(@.model_id=='model-a')].ratio").doesNotExist())
.andExpect(jsonPath("$.models[?(@.model_id=='model-a')].reference_price_credits_per_ktok").value(2.55))
```

`ModelAdminIT` 中 `ratio` 断言改为 `reference_price_credits_per_ktok`；`model-a` 输入 1.7/输出 5.1 的参考价为 2.55。

- [ ] **Step 6: 运行单测与 IT**

Run: `cd uwork-server && mvn -q -am -Dtest=ReferencePriceMaterializerTest -Dsurefire.failIfNoSpecifiedTests=false test`
Expected: PASS。

Run: `cd uwork-server && mvn -q -am -Dtest='PricingPublicIT,ModelAdminIT,PriceAdminIT,L7PricingIT' -Dgroups=it -Dsurefire.exclude.it= -Dsurefire.failIfNoSpecifiedTests=false test`
Expected: PASS。

- [ ] **Step 7: 提交（需用户授权）**

```bash
git add uwork-server/src/main/java/com/uwork/server/pricing uwork-server/src/main/java/com/uwork/server/gateway/dto/AdminModelView.java uwork-server/src/main/java/com/uwork/server/gateway/AdminModelController.java uwork-server/src/test/java/com/uwork/server/pricing/ReferencePriceMaterializerTest.java uwork-server/src/test/java/com/uwork/server/it/PricingPublicIT.java uwork-server/src/test/java/com/uwork/server/it/ModelAdminIT.java uwork-server/src/test/java/com/uwork/server/it/PriceAdminIT.java uwork-server/src/test/java/com/uwork/server/it/L7PricingIT.java
git commit -m "feat(pricing): 删除相对倍率改为绝对参考结构单价"
```

---
### Task 2: 云端显示名覆盖与自动命名

**Files:**
- Create: `uwork-server/src/main/resources/db/migration/V9__model_display_name.sql`
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/ModelDisplayName.java`
- Create: `uwork-server/src/test/java/com/uwork/server/gateway/ModelDisplayNameTest.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/OverlayRepository.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/OverlayAdminService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/dto/ModelDefaultsRequest.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/dto/AdminModelView.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/AdminModelController.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/ModelsController.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/ModelAdapterMetadata.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/ModelAdapterService.java`
- Modify: `uwork-server/src/main/resources/db/model_adapter_seeds.json`
- Modify: `uwork-server/src/test/resources/db/model_adapter_seeds.json`
- Test: `uwork-server/src/test/java/com/uwork/server/it/ModelAdminIT.java`

**Interfaces:**
- Consumes: Task 1 的 `AdminModelView.reference_price_credits_per_ktok`。
- Produces: `ModelDisplayName.of(String): String`；`OverlayRow.displayName(): String`；`AdminModelView.display_name(): String`；`PUT /api/v1/admin/models/{model_id}/defaults` 可选 `display_name`。

- [ ] **Step 1: 写失败命名规则单测**

Create `ModelDisplayNameTest.java`:

```java
package com.uwork.server.gateway;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class ModelDisplayNameTest {

    @Test
    void 分段首字母大写并保留分隔符() {
        assertThat(ModelDisplayName.of("qwen3.8-flash")).isEqualTo("Qwen3.8-Flash");
        assertThat(ModelDisplayName.of("deepseek-chat")).isEqualTo("Deepseek-Chat");
        assertThat(ModelDisplayName.of("gpt-4o-mini")).isEqualTo("Gpt-4o-Mini");
        assertThat(ModelDisplayName.of("custom_model")).isEqualTo("Custom_Model");
    }

    @Test
    void 空输入回退原标识() {
        assertThat(ModelDisplayName.of("")).isEmpty();
        assertThat(ModelDisplayName.of(null)).isNull();
    }
}
```

- [ ] **Step 2: 运行单测确认失败**

Run: `cd uwork-server && mvn -q -am -Dtest=ModelDisplayNameTest -Dsurefire.failIfNoSpecifiedTests=false test`
Expected: FAIL，`ModelDisplayName` 不存在。

- [ ] **Step 3: 实现自动命名纯函数**

Create `ModelDisplayName.java`:

```java
package com.uwork.server.gateway;

import cn.hutool.core.util.StrUtil;

/** 模型显示名自动规则（设计 §4.1：分段首字母大写，保留分隔符，不维护品牌词典）。 */
public final class ModelDisplayName {

    private ModelDisplayName() {}

    public static String of(String modelId) {
        if (modelId == null) {
            return null;
        }
        String value = StrUtil.trim(modelId);
        if (value.isEmpty()) {
            return modelId;
        }
        StringBuilder out = new StringBuilder(value.length());
        boolean segmentStart = true;
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (c == '-' || c == '_' || Character.isWhitespace(c)) {
                out.append(c);
                segmentStart = true;
            } else if (segmentStart) {
                out.append(Character.toUpperCase(c));
                segmentStart = false;
            } else {
                out.append(Character.toLowerCase(c));
            }
        }
        return out.toString();
    }
}
```

- [ ] **Step 4: 新增 Flyway V9**

Create `V9__model_display_name.sql`:

```sql
ALTER TABLE business_model_overlay
  ADD COLUMN display_name VARCHAR(96) NULL;
```

- [ ] **Step 5: overlay 读写显示名**

`OverlayRepository.OverlayRow` 改为：

```java
public record OverlayRow(
        String modelId,
        boolean isAvailable,
        String defaultLevel,
        String displayName,
        Timestamp updatedAt) {}
```

`upsert` SQL 增加 `display_name`：

```java
"INSERT INTO business_model_overlay (model_id, is_available, default_level, display_name)"
        + " VALUES (?, ?, ?, ?)"
        + " ON DUPLICATE KEY UPDATE is_available = VALUES(is_available),"
        + " default_level = VALUES(default_level), display_name = VALUES(display_name)"
```

`list()` / `find()` SELECT 增加 `display_name`，映射到 `displayName`。

- [ ] **Step 6: 管理端保存显示名覆盖**

`ModelDefaultsRequest` 改为：

```java
public record ModelDefaultsRequest(
        boolean isAvailable,
        String defaultLevel,
        String displayName,
        boolean displayNamePresent) {}
```

`AdminModelController.DEFAULT_FIELDS` 增加 `"display_name"`；`parse` 增加：

```java
boolean displayPresent = body.has("display_name");
String displayName = null;
if (displayPresent) {
    JsonNode display = body.get("display_name");
    if (!display.isTextual()) {
        throw rejected("display_name 必须是字符串");
    }
    displayName = display.asText();
}
return new ModelDefaultsRequest(available.asBoolean(), level.asText(), displayName, displayPresent);
```

`OverlayAdminService.publish` 签名改为：

```java
public OverlayRepository.OverlayRow publish(
        String modelId,
        Boolean isAvailable,
        String defaultLevel,
        String displayName,
        boolean displayNamePresent)
```

保存前计算覆盖值：

```java
OverlayRepository.OverlayRow existing = overlays.find(modelId).orElse(null);
String nextDisplay = existing == null ? null : existing.displayName();
if (displayNamePresent) {
    String trimmed = StrUtil.trimToEmpty(displayName);
    if (trimmed.isEmpty()) {
        nextDisplay = null;
    } else if (trimmed.length() > 96 || trimmed.chars().anyMatch(Character::isISOControl)) {
        throw rejected("display_name 须为 1–96 字符且不含控制字符");
    } else {
        nextDisplay = trimmed;
    }
}
```

审计 before/after 使用 `LinkedHashMap` 携带 `display_name`（允许 null）。

- [ ] **Step 7: 模型目录输出最终显示名**

`ModelAdapterMetadata` 删除 `String label`；`ModelAdapterService.parse` 删除 `label` 读取与构造参数。生产/测试 `model_adapter_seeds.json` 删除每个模型的 `label` 字段。

`ModelsController.toView`：

```java
String label = overlay != null && overlay.displayName() != null
        ? overlay.displayName()
        : ModelDisplayName.of(snapshot.modelId());
```

`AdminModelView` 在 `label` 后增加 `String display_name`。`AdminModelController.toView` 输出：

```java
String label = overlay != null && overlay.displayName() != null
        ? overlay.displayName()
        : ModelDisplayName.of(snapshot.modelId());
String displayNameOverride = overlay == null ? null : overlay.displayName();
```

构造参数顺序：`model_id, label, display_name, provider, ...`。

- [ ] **Step 8: 更新 ModelAdminIT**

删除旧 `label` 来自种子的断言，改为自动名：

```java
assertThat(ready.path("label").asText()).isEqualTo("Deepseek-Chat");
assertThat(ready.path("display_name").isNull()).isTrue();
```

新增覆盖与清空用例：

```java
mvc.perform(put("/api/v1/admin/models/deepseek-chat/defaults")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"is_available\":true,\"default_level\":\"high\",\"display_name\":\"运营名称\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.label").value("运营名称"))
        .andExpect(jsonPath("$.display_name").value("运营名称"));

mvc.perform(put("/api/v1/admin/models/deepseek-chat/defaults")
                .header("Authorization", ItAccounts.bearer(operatorToken))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"is_available\":true,\"default_level\":\"high\",\"display_name\":\"\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.label").value("Deepseek-Chat"))
        .andExpect(jsonPath("$.display_name").isNull());
```

- [ ] **Step 9: 运行单测与 IT**

Run: `cd uwork-server && mvn -q -am -Dtest=ModelDisplayNameTest -Dsurefire.failIfNoSpecifiedTests=false test`
Expected: PASS。

Run: `cd uwork-server && mvn -q -am -Dtest=ModelAdminIT -Dgroups=it -Dsurefire.exclude.it= -Dsurefire.failIfNoSpecifiedTests=false test`
Expected: PASS。

- [ ] **Step 10: 提交（需用户授权）**

```bash
git add uwork-server/src/main/resources/db/migration/V9__model_display_name.sql uwork-server/src/main/java/com/uwork/server/gateway uwork-server/src/main/resources/db/model_adapter_seeds.json uwork-server/src/test/resources/db/model_adapter_seeds.json uwork-server/src/test/java/com/uwork/server/gateway/ModelDisplayNameTest.java uwork-server/src/test/java/com/uwork/server/it/ModelAdminIT.java
git commit -m "feat(gateway): 模型显示名统一覆盖与自动命名"
```

---
### Task 3: 控制台显示名编辑、参考价与可选分时价

**Files:**
- Modify: `uwork-console/src/api/model.ts`
- Modify: `uwork-console/src/domains/platform/model/pricingMath.ts`
- Modify: `uwork-console/src/domains/platform/model/ModelPriceForm.tsx`
- Modify: `uwork-console/src/domains/platform/model/ModelConfigDrawer.tsx`
- Modify: `uwork-console/src/domains/platform/model/ModelsPage.tsx`
- Test: `uwork-console/src/domains/platform/model/__tests__/ModelPages.test.tsx`

**Interfaces:**
- Consumes: Task 1/2 的 `reference_price_credits_per_ktok`、`display_name`、`label`。
- Produces: 控制台 `ModelDefaultsRequest.display_name` 写入；`referencePriceDisplay(number): string`。

- [ ] **Step 1: 写失败组件测试**

在 `ModelPages.test.tsx` 更新 fixture：

```ts
reference_price_credits_per_ktok: 1.25,
display_name: null,
```

删除 `ratio: 1`。新增用例：

```ts
it('显示名称可保存覆盖并清空恢复自动名', async () => {
  const model = adminModelFixture({label: 'Existing-Model', display_name: null});
  const fetchMock = await openModel(model);
  const input = screen.getByLabelText('显示名称');
  await userEvent.type(input, '运营名称');
  await userEvent.click(screen.getByRole('button', {name: '保存'}));
  await waitFor(() => expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(1));
  expect(requestBody(callsWithMethod(fetchMock, 'PUT')[0])).toMatchObject({display_name: '运营名称'});
});

it('参考价替代倍率展示', async () => {
  await openModel(adminModelFixture({reference_price_credits_per_ktok: 0.0875}));
  expect(screen.getByText('参考结构单价（服务端计算）')).toBeInTheDocument();
  expect(screen.getByText('0.0875 积分/千 token')).toBeInTheDocument();
});

it('新增分时价默认收起且展开后可提交', async () => {
  const fetchMock = await openModel();
  await expandAdvanced();
  expect(screen.queryByLabelText('起始时刻')).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', {name: '新增分时价'}));
  await userEvent.type(screen.getByLabelText('起始时刻'), '23:30');
  await userEvent.type(screen.getByLabelText('结束时刻'), '00:10');
  await userEvent.click(screen.getByRole('button', {name: '保存'}));
  await userEvent.click(await screen.findByRole('button', {name: '确认执行'}));
  await waitFor(() => expect(callsWithMethod(fetchMock, 'POST').length).toBeGreaterThanOrEqual(1));
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd uwork-console && pnpm vitest run src/domains/platform/model/__tests__/ModelPages.test.tsx`
Expected: FAIL，缺少显示名称输入、参考价文案或分时价按钮。

- [ ] **Step 3: 更新类型与价格展示函数**

`api/model.ts`：`AdminModel` 删除 `ratio`，增加：

```ts
reference_price_credits_per_ktok: number | null;
display_name: string | null;
```

`ModelDefaultsRequest` 增加：

```ts
display_name?: string | null;
```

`PricingModel` 删除 `ratio`，增加 `reference_price_credits_per_ktok?: number | null`；`PricingView` 删除 `base_model_id`。

`pricingMath.ts` 删除 `ratio`、`ratioDisplay`、`BASE_STRUCTURE_PRICE`，保留 `structurePrice`、`ceil4`、`estimateRound`，新增：

```ts
export function referencePriceDisplay(value: number): string {
  return `${Number(value.toFixed(4))} 积分/千 token`;
}
```

- [ ] **Step 4: 模型价格表单改参考价**

`ModelPriceForm.tsx` 导入 `referencePriceDisplay`，替换倍率 Descriptions：

```tsx
{
  key: 'reference_price',
  label: '参考结构单价（服务端计算）',
  children: model.reference_price_credits_per_ktok == null
    ? '价格未配置'
    : referencePriceDisplay(model.reference_price_credits_per_ktok),
}
```

- [ ] **Step 5: 抽屉增加显示名编辑**

`DrawerValues` 增加 `display_name: string`；`initialValues` 增加：

```ts
display_name: model.display_name ?? '',
```

基础配置区增加：

```tsx
<Form.Item name="display_name" label="显示名称">
  <Input placeholder={model.label} maxLength={96} allowClear />
</Form.Item>
```

`submit` 中：

```ts
const nextDisplay = values.display_name.trim();
const displayChanged = nextDisplay !== (model.display_name ?? '');
const defaults: ModelDefaultsRequest = {
  is_available: values.is_available,
  default_level: values.default_level,
  ...(displayChanged ? {display_name: nextDisplay} : {}),
};
const defaultsChanged =
  defaults.is_available !== model.is_available ||
  defaults.default_level !== model.default_level ||
  displayChanged;
```

- [ ] **Step 6: 分时价新增表单默认收起**

`ModelAdvancedPriceForm` 增加本地状态：

```tsx
const [bandDraftOpen, setBandDraftOpen] = useState(false);
```

将“新增分时价”标题后的表单包在条件渲染中：

```tsx
{!bandDraftOpen ? (
  <Button type="link" onClick={() => setBandDraftOpen(true)}>新增分时价</Button>
) : (
  <>
    {/* 原有起始/结束/星期/计价模式/生效方式表单 */}
    <Button
      type="link"
      onClick={() => {
        form.setFieldsValue(advancedPriceInitialValues(model));
        setBandDraftOpen(false);
      }}>
      收起新增分时价
    </Button>
  </>
)}
```

已有分时价列表仍常显；无规则不显示列表。

- [ ] **Step 7: 更新旧测试并运行门禁**

删除旧 `ratioDisplay`/`BASE_STRUCTURE_PRICE` 测试；旧分时价用例在 `expandAdvanced()` 后先点击“新增分时价”。

Run: `cd uwork-console && pnpm typecheck && pnpm test`
Expected: PASS。

- [ ] **Step 8: 提交（需用户授权）**

```bash
git add uwork-console/src/api/model.ts uwork-console/src/domains/platform/model
git commit -m "feat(console): 模型显示名编辑与参考价展示"
```

---
### Task 4: 内核显示名合并与自定义模型默认名

**Files:**
- Create: `uwork-client/backend/uwork_kernel/model_display.py`
- Create: `uwork-client/backend/tests/test_model_display.py`
- Modify: `uwork-client/backend/uwork_kernel/capability_registry.py`
- Modify: `uwork-client/backend/uwork_kernel/custom_model_store.py`
- Test: `uwork-client/backend/tests/test_capability_registry.py`
- Test: `uwork-client/backend/tests/test_custom_models.py`

**Interfaces:**
- Consumes: 云端 `GET /api/v1/models` 的 `label`。
- Produces: `display_name_of(model_id: str | None) -> str | None`；内核 `GET /v1/models` 平台/自定义模型最终 `label`。

- [ ] **Step 1: 写失败命名规则测试**

Create `tests/test_model_display.py`:

```python
from uwork_kernel.model_display import display_name_of


def test_display_name_of_segments() -> None:
    assert display_name_of("qwen3.8-flash") == "Qwen3.8-Flash"
    assert display_name_of("deepseek-chat") == "Deepseek-Chat"
    assert display_name_of("gpt-4o-mini") == "Gpt-4o-Mini"
    assert display_name_of("custom_model") == "Custom_Model"


def test_display_name_of_empty() -> None:
    assert display_name_of("") == ""
    assert display_name_of(None) is None
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd uwork-client/backend && uv run pytest tests/test_model_display.py -q`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现内核命名规则**

Create `uwork_kernel/model_display.py`:

```python
"""模型显示名自动规则（设计 §4.1：分段首字母大写，保留分隔符）。"""

from __future__ import annotations


def display_name_of(model_id: str | None) -> str | None:
    if model_id is None:
        return None
    value = model_id.strip()
    if not value:
        return model_id
    out: list[str] = []
    segment_start = True
    for ch in value:
        if ch in "-_" or ch.isspace():
            out.append(ch)
            segment_start = True
        elif segment_start:
            out.append(ch.upper())
            segment_start = False
        else:
            out.append(ch.lower())
    return "".join(out)
```

- [ ] **Step 4: 平台模型显示名以云端为准**

`capability_registry.py` 导入 `display_name_of`。官方卡合并行：

```python
label=str((overlay or {}).get("label") or display_name_of(card.name)),
```

覆盖层独有行：

```python
label=str(overlay.get("label") or display_name_of(model_id)),
```

在 `test_capability_registry.py` 新增：

```python
def test_cloud_label_wins_and_offline_auto_names() -> None:
    views = merged_models([_overlay(label="运营名称")])
    assert next(v for v in views if v.model_id == "qwen3.5-plus").label == "运营名称"
    offline = merged_models(None)
    assert next(v for v in offline if v.model_id == "qwen3.5-plus").label == "Qwen3.5-Plus"
```

- [ ] **Step 5: 自定义模型空显示名自动生成**

`custom_model_store.py`：

```python
class CustomModelCreate(BaseModel):
    label: str = Field(default="", max_length=60)
```

`CustomModelPatch.label` 去掉 `min_length=1`，允许空字符串重置。创建路由：

```python
label=payload.label.strip() or display_name_of(payload.upstream_model),
```

更新路由在 `payload.label is not None` 时：

```python
row = store.get(model_id)
label = payload.label.strip() or display_name_of(row.upstream_model)
```

在 `test_custom_models.py` 新增空 label 创建断言：创建 `upstream_model="m-a"`、`label=""` 后，列表 `label == "M-A"`。

- [ ] **Step 6: 运行内核门禁**

Run: `cd uwork-client/backend && uv run pytest tests/test_model_display.py tests/test_capability_registry.py tests/test_custom_models.py -q`
Expected: PASS。

Run: `cd uwork-client/backend && uv run ruff check . && uv run mypy`
Expected: PASS。

- [ ] **Step 7: 提交（需用户授权）**

```bash
git add uwork-client/backend/uwork_kernel/model_display.py uwork-client/backend/uwork_kernel/capability_registry.py uwork-client/backend/uwork_kernel/custom_model_store.py uwork-client/backend/tests/test_model_display.py uwork-client/backend/tests/test_capability_registry.py uwork-client/backend/tests/test_custom_models.py
git commit -m "feat(kernel): 模型显示名云端优先与自动命名"
```

---

### Task 5: 客户端参考价消费与价格悬浮

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/api.ts`
- Modify: `uwork-client/frontend/src/renderer/src/pricing.ts`
- Rename: `uwork-client/frontend/src/renderer/src/components/ModelRatioHover.tsx` → `ModelPriceHover.tsx`
- Rename: `uwork-client/frontend/src/renderer/src/components/__tests__/ModelRatio.test.tsx` → `ModelPrice.test.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/ChatComposer.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/settings/ModelsPage.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/queries/billing.ts`
- Modify: `uwork-client/frontend/src/renderer/src/components/models/AddCustomModelModal.tsx`
- Test: `uwork-client/frontend/src/renderer/src/App.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/pages/__tests__/A11yWalk.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/pages/__tests__/Billing.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/pages/__tests__/BillingTabs.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/pages/__tests__/Settings.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/PlansPurchase.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/pages/__tests__/MySubscription.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/LedgerTable.test.tsx`

**Interfaces:**
- Consumes: Task 1 的 `reference_price_credits_per_ktok`；Task 4 的内核 `label`。
- Produces: `formatReferencePrice(value: number | string | null | undefined): string`；`ModelPriceHover`、`PriceValue`、`PriceDetail`。

- [ ] **Step 1: 写失败价格组件测试**

在重命名后的 `ModelPrice.test.tsx` 中，将 fixture 的 `ratio` 改为 `reference_price_credits_per_ktok`，删除 `base_model_id`。断言：

```tsx
expect(await within(screen.getByTestId("price-composer")).findByText("0.0875")).toBeInTheDocument();
expect(screen.getByText(/参考结构单价/)).toBeInTheDocument();
```

缺价用例：

```tsx
stubPricing({rate_version: 1, generated_at: "2026-11-01T00:00:00Z", models: []});
expect(await screen.findByText("价格未配置")).toBeInTheDocument();
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd uwork-client/frontend && pnpm vitest run src/renderer/src/components/__tests__/ModelPrice.test.tsx`
Expected: FAIL，组件或字段不存在。

- [ ] **Step 3: 更新类型与格式化**

`api.ts`：`ModelPriceView` 删除 `ratio`，增加：

```ts
reference_price_credits_per_ktok: number | null;
```

`PricingView` 删除 `base_model_id`。

`pricing.ts`：

```ts
export function formatReferencePrice(value: number | string | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "价格未配置";
  return String(Number(Number(value).toFixed(4)));
}
```

保留 `findModelPrice`。

- [ ] **Step 4: 重命名并改造悬浮组件**

`ModelPriceHover.tsx` 导出 `PriceValue`、`PriceDetail`、`ModelPriceHover`。`PriceValue`：

```tsx
<span className="price-value">
  {entry === null ? "价格未配置" : formatReferencePrice(entry.reference_price_credits_per_ktok)}
</span>
```

`PriceDetail` 首段：

```tsx
<Typography.Paragraph>
  参考结构单价 <strong>{formatReferencePrice(entry.reference_price_credits_per_ktok)}</strong> 积分/千 token
</Typography.Paragraph>
```

四维单价、最低费、分时折叠保留。`ChatComposer.tsx` 与 `pages/settings/ModelsPage.tsx` 改用 `ModelPriceHover`。

- [ ] **Step 5: 定价查询进入页面重新校验**

`queries/billing.ts`：

```ts
return useQuery({
  queryKey: publicKey("pricing"),
  queryFn: async (): Promise<PricingView | null> => {
    const result = await window.uwork.billing.pricing();
    return result.status === 200 ? (result.body as unknown as PricingView) : null;
  },
  staleTime: 60_000,
  refetchOnMount: "always",
});
```

- [ ] **Step 6: 自定义模型添加允许空显示名**

`AddCustomModelModal.tsx` 提交 label 改为：

```ts
label: selected.length > 1 ? "" : advanced.label.trim(),
```

不再把上游模型原始标识直接作为显示名提交；空值由内核生成默认名。

- [ ] **Step 7: 更新全部定价夹具并运行门禁**

在列出的测试文件中删除 `base_model_id`，将模型价格行 `ratio` 改为 `reference_price_credits_per_ktok`；倍率文案断言改为参考价或“价格未配置”。

Run: `cd uwork-client/frontend && pnpm typecheck && pnpm test`
Expected: PASS。

- [ ] **Step 8: 提交（需用户授权）**

```bash
git add uwork-client/frontend/src/renderer/src
git commit -m "feat(client): 模型参考价悬浮与显示名消费"
```

---

### Task 6: 全量门禁与当前数据验收

**Files:**
- Verify: 全仓。

**Interfaces:**
- Consumes: Task 0–5 全部产物。
- Produces: 可合并的验证证据。

- [ ] **Step 1: 全量门禁**

Run: `make guardrails`
Expected: PASS。

Run: `make kernel-test kernel-lint client-check console-check cloud-test`
Expected: PASS。

- [ ] **Step 2: 定向 IT 复核**

Run: `cd uwork-server && mvn -q -am -Dtest='PricingPublicIT,ModelAdminIT,PriceAdminIT,L7PricingIT' -Dgroups=it -Dsurefire.exclude.it= -Dsurefire.failIfNoSpecifiedTests=false test`
Expected: PASS。

- [ ] **Step 3: 当前数据接口验收**

启动/重启 dev 云端服务后：

Run: `curl -fsS http://127.0.0.1:8080/api/v1/pricing | python3 -m json.tool`
Expected: 顶层无 `base_model_id`；`qwen3.8-flash` 行无 `ratio`，`reference_price_credits_per_ktok=0.0875`，`time_bands=[]`。

- [ ] **Step 4: 界面验收**

控制台模型配置：显示名 `Qwen3.8-Flash`，参考价 `0.0875 积分/千 token`，新增分时价默认收起。客户端模型选择器悬浮显示同一参考价；无“定价暂不可用”。

- [ ] **Step 5: 提交验证证据（需用户授权）**

如产生报告，放 `docs/reports/verify-model-pricing-display-simplification-2026-11.md`，命名与链接遵守文档纪律。

```bash
git add docs/reports/verify-model-pricing-display-simplification-2026-11.md
git commit -m "docs(reports): 模型参考价与显示名简化验证证据"
```

## Self-Review

- Spec coverage：§3 价格口径→Task 1/3/5；§4 显示名→Task 2/3/4/5；§5 迁移与接口→Task 0/1/2；§6 组件→Task 2/3/4/5；§7 异常态→Task 1/2/3/5；§8 验证→Task 6；§9 回写→Task 0。
- Placeholder scan：无 TBD/TODO；所有代码步骤给出代码块或精确替换内容。
- Type consistency：`reference_price_credits_per_ktok`、`display_name`、`ModelDisplayName.of`、`display_name_of`、`formatReferencePrice`、`ModelPriceHover` 在各任务间一致。