# 模型平台价单位统一与相对消耗参考计划（2026-12）

> 正典依据：`architecture.md` ADR-030（部分修订 ADR-027 展示口径）、`software-design/billing.md` §5.4/§5.7/§5.7.1/§5.10/§5.11、`software-design/data-model.md` §2.7.1（V28/V29 登记、`system_usage_profile`、`*_credits_per_mtok`）、`software-design/model-gateway.md`（端点与字段）、`console-ui.md`（模型抽屉/列表/计费设置页）、`client-ui.md`（模型选择器/设置页）、需求 `specs/client/billing.md` US-CLI-45、`specs/platform.md` US-PLT-07/20/21、`specs/glossary.md`。
> 正典已在本次设计轮回写完毕；实施只按本计划落地代码与测试，不再平行定义口径。

## 0. 裁定摘要（2026-12-22 用户裁定）

1. 平台价单位改为**积分/百万 token**：推导公式 `平台价 = 原价 × 兑换比例 × 系数`（去掉 ÷1000）；结算 `tokens ÷ 1,000,000 × 单价`；`price_unit` 收敛为受控值 `每百万tokens`（单一真源，其它值拒绝发布原价版本）。
2. 客户端两层展示：常显摘要＝**相对消耗参考**（`reference_multiplier`，形如 `0.28×`），按需详情＝四维平台价（积分/百万 token）＋思考模式输出价＋最低计费＋阶梯/忙闲时段平台价。
3. 相对消耗参考由服务端按**平台用量画像**折算并随 `GET /api/v1/pricing` 下发；权重为平台级唯一设置（`system_usage_profile`，系统设置「计费设置」维护，全模型共用、运营可调），**不在每个模型价格里再配倍率**。
4. 画像初始权重为综合评估预设（输入 0.60 / 输出 0.40 / 缓存读 0 / 缓存写 0，非实测标定）；固定绝对锚 `1.0× ≡ 800 积分/百万 token`。
5. 相对消耗参考只用于比较：不参与计费、不冻结进价格版本/快照、不触发重估、不影响模型就绪判定；接口与界面不暴露权重、锚、原价、系数与兑换比例。

## 1. 必须守住的不变量

- **扣费金额零变化**：存量平台价与单价表达同步 ×1000 后，同一用量的 `raw_i`、批次应计、实扣与平台承担完全不变（`×1000` 与 `/1000000` 相消）。现有计费 IT 的预期积分断言（如算例 73.75）不改数值，只改输入单价的表达方式（×1000）与列名。**边界**：该不变量覆盖 V28 迁移时刻的存量平台价行；改动后**重新发布**的版本按新公式取 6 位小数（`round6(p·r·c)`），与「旧值 ×1000」（等价 `round3(p·r·c)`）可有 ≤5e-4 积分/百万 token 的末位差，属精度提升而非回归。
- **零双轨**：代码、DDL 新列、DTO、快照 JSON 字段一律改 `*_credits_per_mtok`，不保留 `*_credits_per_ktok` 读取兜底（产品未发布，直接改）。已封账历史账务与调用记录不动。
- **相对消耗参考不参与任何账务与准入**：`PricingSnapshot` 不写入画像权重、锚或倍率；修改画像不改变任何 `business_model_price_version` 行数、`business_plan.credits_source` 或套餐积分。
- **库名白名单与迁移纪律**：只动 `src/main/resources/db/migration` 新增 `V28`、`V29`（当前目录最大 V27），不改已应用迁移；只读查询 dev 库 `uwork` 已完成，实施中禁止未授权重置 dev 库。
- **上线窗口前置（否则 V29 必然失败、应用起不来）**：V29 在「存在非终态旧格式快照且未授权」时失败、在「关联 `business_usage_record`/`business_gateway_call_record` 即使授权也中止」，因此任何在途轮次都会让迁移无法通过。上线前必须先确认 `SELECT COUNT(*) FROM business_settle_batch WHERE status IN ('open','closing');` 结果为 0；非 0 时先收尾旧轮次或人工处置后再授权。

## 2. 阶段与任务

### T1 数据库迁移 V28 / V29 与 placeholder 全链接线

**新增文件**
- `uwork-server/src/main/resources/db/migration/V28__platform_price_per_mtok_and_usage_profile.sql`
- `uwork-server/src/main/resources/db/migration/V29__cleanup_per_ktok_pricing_snapshots.sql`

V28 SQL 骨架（列扩到 `DECIMAL(16,6)` 防 ×1000 溢出；先改名再乘 1000，避免乘完仍写回旧列名）：

```sql
-- 平台价统一为积分/百万 token 并落平台用量画像初始权重（software-design §2.7.1、ADR-030）
ALTER TABLE business_model_price_version
  RENAME COLUMN input_uncached_credits_per_ktok TO input_uncached_credits_per_mtok,
  RENAME COLUMN cache_read_credits_per_ktok TO cache_read_credits_per_mtok,
  RENAME COLUMN cache_write_credits_per_ktok TO cache_write_credits_per_mtok,
  RENAME COLUMN output_credits_per_ktok TO output_credits_per_mtok,
  RENAME COLUMN thinking_output_credits_per_ktok TO thinking_output_credits_per_mtok;

ALTER TABLE business_model_price_version
  MODIFY COLUMN input_uncached_credits_per_mtok DECIMAL(16,6),
  MODIFY COLUMN cache_read_credits_per_mtok DECIMAL(16,6),
  MODIFY COLUMN cache_write_credits_per_mtok DECIMAL(16,6),
  MODIFY COLUMN output_credits_per_mtok DECIMAL(16,6),
  MODIFY COLUMN thinking_output_credits_per_mtok DECIMAL(16,6);

UPDATE business_model_price_version SET
  input_uncached_credits_per_mtok = input_uncached_credits_per_mtok * 1000,
  cache_read_credits_per_mtok = cache_read_credits_per_mtok * 1000,
  cache_write_credits_per_mtok = cache_write_credits_per_mtok * 1000,
  output_credits_per_mtok = output_credits_per_mtok * 1000,
  thinking_output_credits_per_mtok = thinking_output_credits_per_mtok * 1000;

UPDATE business_provider_price_version SET price_unit = '每百万tokens' WHERE TRIM(price_unit) = '每百万tokens';

-- 非受控单位必须中止：受控值校验上线后这些模型将无法再发布原价，迁移不能留下半态
DROP PROCEDURE IF EXISTS uwork_v28_require_supported_price_unit;
DELIMITER //
CREATE PROCEDURE uwork_v28_require_supported_price_unit()
BEGIN
  DECLARE unsupported INT DEFAULT 0;
  SELECT COUNT(*) INTO unsupported
  FROM business_provider_price_version WHERE price_unit <> '每百万tokens';
  IF unsupported > 0 THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'V28 存在非每百万tokens 的原价单位，须先人工归一后再迁移';
  END IF;
END//
DELIMITER ;
CALL uwork_v28_require_supported_price_unit();
DROP PROCEDURE uwork_v28_require_supported_price_unit;

CREATE TABLE system_usage_profile (
  version INT PRIMARY KEY,
  input_weight DECIMAL(9,6) NOT NULL,
  output_weight DECIMAL(9,6) NOT NULL,
  cache_read_weight DECIMAL(9,6) NOT NULL,
  cache_write_weight DECIMAL(9,6) NOT NULL,
  updated_by VARCHAR(64) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CHECK (input_weight >= 0 AND output_weight >= 0 AND cache_read_weight >= 0 AND cache_write_weight >= 0),
  CHECK (ABS(input_weight + output_weight + cache_read_weight + cache_write_weight - 1) < 0.000001)
) ENGINE=InnoDB;

INSERT INTO system_usage_profile
  (version, input_weight, output_weight, cache_read_weight, cache_write_weight, updated_by)
VALUES (1, 0.600000, 0.400000, 0.000000, 0.000000, 'system-seed');
```

V29 仿照 `V26__cleanup_legacy_pricing_snapshots.sql` 的存储过程 + placeholder 守卫结构，差异只有三点：
- 旧格式判定条件改为 `JSON_CONTAINS_PATH(pricing_snapshot, 'one', '$.models.*.input_uncached_credits_per_mtok') = 0`（作用域仍为 `business_settle_batch.status IN ('open','closing')`）；
- placeholder 名 `per_ktok_pricing_snapshot_cleanup_authorized`（默认 false）；
- 存储过程名 `uwork_v29_require_per_ktok_cleanup_authorized`，报错文案带 `V29` 与 placeholder 名（`PriceV26MigrationIT` 断言文案风格一致）。保留「关联非零账务或 `business_usage_record`/`business_gateway_call_record` 即使授权也中止」分支。

**placeholder 接线（漏一处会导致启动或 IT 直接挂掉）**
- `uwork-server/src/main/resources/application.yml` 与 `uwork-server/src/test/resources/application.yml` 的 `spring.flyway.placeholders` 下补：
  `per_ktok_pricing_snapshot_cleanup_authorized: ${PER_KTOK_PRICING_SNAPSHOT_CLEANUP_AUTHORIZED:false}`
- `uwork-client/backend/tests/support/cloud_stack.py`：`run_schema` 增加形参 `per_ktok_pricing_snapshot_cleanup_authorized: bool = False`，并在 mvn 参数列表照第 179 行范式追加 `"-Dflyway.placeholders.per_ktok_pricing_snapshot_cleanup_authorized=" + str(...).lower()`。
- `scripts/dev/mysql.sh` 第 62–72 与 76–87 两处 `run_schema(...)` 调用都传：
  `per_ktok_pricing_snapshot_cleanup_authorized=(os.environ.get("UWORK_PER_KTOK_SNAPSHOT_CLEANUP_CONFIRM") == name)`。
- 测试里自行调 `Flyway.configure()...placeholders(...)` 的 IT：执行 `grep -rn "legacy_pricing_snapshot_cleanup_authorized" uwork-server/src/test` 逐个检查其 `.target(...)`；**凡 target 未限制到 ≤27** 的调用补 `"per_ktok_pricing_snapshot_cleanup_authorized", "false"`（已知 `ItDatabase.java:210` 必改；`PriceV26MigrationIT`/`PriceV25MigrationIT` 等有 target 的按 target 判断）。同步检查 `Map.of` 超过 10 个键需改 `Map.ofEntries`（`ItDatabase` 目前 5 个键，补后 6 个，安全）。

**新增测试**
- `uwork-server/src/test/java/com/uwork/server/it/PriceV28MigrationIT.java`：参照 `PriceV26MigrationIT` 的 `rebuildToV25` 写法（drop 全表后 `Flyway.configure()...target("27").placeholders(...)`）建到 V27 → 插入旧列平台价（如输入 1.7、输出 5.1）与非标 `price_unit`（`' 每百万tokens '`）→ `target("28")` 迁移 → 断言列名变为 `_mtok`、值变为 1700/5100、`price_unit` 已规范化、`system_usage_profile` 存在 `version=1` 且权重 0.6/0.4/0/0、`system_exchange_ratio` 与原价数值未变。
- `uwork-server/src/test/java/com/uwork/server/it/PriceV29MigrationIT.java`：建到 V28 → 造四类批次（open 且新格式、open 且旧格式无关联、open 且旧格式有 usage_record、closed 旧格式）→ 未授权 `migrate()` 抛错且文案含 placeholder 名；授权后迁移成功且只删「open 旧格式无关联」行，其余不动。`@AfterAll` 清理残留存储过程（仿 `PriceV26MigrationIT:192-201`）并 `ItDatabase.reset()`。

**命令**
```bash
make cloud-db-reset
cd uwork-server && mvn -q test -Dtest='PriceV28MigrationIT,PriceV29MigrationIT,CloudSchemaIT' -Dgroups=it -Dsurefire.exclude.it=
```
以 `uwork-server/target/surefire-reports/TEST-*.xml` 为准，0 failure 0 error。

### T2 服务端计价、快照与视图切换到百万口径

**单价与结算纯函数**
- `commerce/pricing/dto/DimensionPrices.java`：字段改 `inputPerMtok / outputPerMtok / cacheReadPerMtok / cacheWritePerMtok`，类注释改「积分/百万 token」。
- `commerce/pricing/service/PriceModelCalculator.java`：删 `THOUSAND` 与 `.divide(THOUSAND)`；`platformUnitPrice` 直接 `providerPrice(state, providerPrice).multiply(exchangeRatio).multiply(coefficient).setScale(6, HALF_UP)`；`platformFromResolved` 同步；类与方法的口径注释改「平台价 = 原价 × 兑换比例 × 系数（积分/百万 token）」，注释里不出现「积分/千」。
- `commerce/pricing/service/PricingCalculator.java`：`THOUSAND` 改为 `MILLION = BigDecimal.valueOf(1_000_000)`，`rawCredits` 四项全部 `.divide(MILLION)` 并改用 `*PerMtok()` 访问器。

**DO / 仓储 / 视图 / 控制器**
- `commerce/pricing/model/ModelPriceVersionDO.java`、`commerce/pricing/dao/PriceModelRepository.java`：字段与 SQL 列名改 `_mtok`（`PROVIDER_COLUMNS` 是原价列不动；平台价列清单同步）。
- `commerce/pricing/service/ModelPriceAdminService.java`（第 107 行附近 `derivePlatformPrices`）与 `commerce/billing/service/RoundService.java`（第 398 行附近 `new DimensionPrices(...)`）：改用 `_mtok` 字段/访问器。
- `commerce/pricing/dto/PricingView.java`：`ModelPriceEntry`、`TierEntry`、`TimeBandEntry`、`PriceSnapshot` 内所有 `*_credits_per_ktok` 改 `*_credits_per_mtok`；`ModelPriceEntry` 新增 `BigDecimal reference_multiplier`（放在 `min_charge_credits` 前或末尾均可，序列化按字段名）。
- `commerce/pricing/controller/PricingController.java`（第 100–116 行附近组装 tier/band 平台价处）：字段名同步，并为顶层 `ModelPriceEntry` 传 `reference_multiplier`（见 T3）。
- `modelgateway/adapter/dto/AdminModelView.java`、`ModelView.java`（`EffectivePrice` 内 `*_credits_per_ktok`）及引用它们的 `AdminModelController.java`、`ModelsController.java`、`AdminChannelController.java`、`modelgateway/adapter/controller/` 下相关装配：全部改 `_mtok`，不留旧字段名。注意 `ModelView.EffectivePrice` 与 `AdminModelView` 是消费面与管理面两个真源，必须一起改，避免目录接口还暴露 `_ktok`。

**原价单位受控**
- `commerce/pricing/service/ProviderPriceAdminService.java`：`validate(...)` 里把 `price_unit` 非空≤32 的校验改为受控值校验：
  - 定义常量 `public static final String SUPPORTED_PRICE_UNIT = "每百万tokens";`（与 `UpstreamPriceMapper.PRICE_UNIT` 字面量一致，可直接引用 `UpstreamPriceMapper.PRICE_UNIT` 避免两处常量；`commerce.pricing` 依赖 `modelgateway.channel.service` 方向需确认不违反 `GUARDRAIL-14` 依赖方向检查——若 `dep-direction.py` 禁止该跨包依赖，则在 `commerce/pricing` 内定义常量并在 `UpstreamPriceMapper` 引用它）。
  - 非 `SUPPORTED_PRICE_UNIT.equals(input.priceUnit())` → 抛 `new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, "price_unit 当前仅支持 每百万tokens")`。**不要**用 `IllegalArgumentException`：`GlobalExceptionHandler.handleIllegalArgument`（第 42–46 行）只返回 400，且 `problem()`（第 102–109 行）不设 `code` 属性，与正典承诺的 `GATEWAY_PARAM_REJECTED` 不符；IT 断言必须校验 `code` 字段。

**价格快照格式升级（`commerce/billing/service/PricingSnapshot.java`）**
- 序列化/解析键改 `input_uncached_credits_per_mtok`、`output_credits_per_mtok`、`cache_read_credits_per_mtok`、`cache_write_credits_per_mtok`、`thinking_output_credits_per_mtok`。
- `fromJson` 在读取每个模型节点时显式检查 `m.has("input_uncached_credits_per_mtok")`，缺失即 `throw missing("旧格式价格快照（积分/千 token），运行时拒绝")`——放在读值之前，保证旧快照不会被当成缺字段的其它错误而误判，且错误信息明确。
- 不写入画像权重/锚/倍率（快照里只保留原有 `coefficient`、`exchange_ratio`、平台价等字段，`coefficient`/`exchange_ratio` 仍冻结仅供回放核对，不改其用途）。

**测试（T2 内同步改绿）**
- 单测：`commerce/pricing/service/PricingCalculatorTest.java`、`commerce/pricing/service/PriceModelCalculatorTest.java`、`commerce/billing/service/PricingSnapshotTest.java`、`modelgateway/relay/service/UsageNormalizerTest.java`（含 ktok 断言的）、`modelgateway/adapter/controller/AdminModelControllerTest.java`、`modelgateway/relay/controller/GatewayControllerStreamingLifetimeTest.java`：输入单价数值统一 ×1000 表达，**预期积分断言不变**；`PricingSnapshotTest` 新增「旧 `_ktok` 快照 `fromJson` 抛 `GATEWAY_PARAM_REJECTED`」用例。
- IT 种子与断言：
  - `it/support/PriceSeed.java`：除 SQL 列名外，**`modelSnapshotJson`（第 129–149 行）用字符串拼出的冻结快照 JSON 键也要改 `_mtok`**（`input_uncached_credits_per_ktok` 等 5 个键），否则按 T2 的 `fromJson` 改造后所有经它造快照的计费 IT 都会抛「旧格式价格快照」。同时该方法的 `coefficient=1 / exchange_ratio=1000` 在新公式下**平台价 = 原价 × 1000**（原注释「平台价＝原价」已不成立），传入的平台价数值须按 `原价 × 兑换比例` 给出，并更新第 128 行注释。另把它的 `"price_unit":"per 1M tokens"`（第 133 行）改为 `每百万tokens`。
  - `it/support/GatewayProvision.java`：第 126 行 `price_unit` 列与第 133–135 行 `_ktok` 列名同步改 `_mtok`（数值按新口径换算，保持预期积分不变）。
  - T2 命中的 IT 文件：`PriceAdminIT`、`PriceModelServiceIT`、`UpstreamPriceSyncIT`、`ModelAdminIT`、`BillingAcceptanceIT`、`AnthropicGatewayIT`、`L7PricingIT`、`PricingPublicIT`、`PriceModelStorageIT`、**`ExchangeRatioAdminIT`**（第 152–153 行 INSERT 列名、第 161–164 行行读取断言、第 350 行 `GET /api/v1/pricing` 的 JSON 路径断言，共 7 处 `_ktok`，改列名后 152–153 会直接 SQL 报错）。
  - `PriceModelV23MigrationIT`/`PriceV24MigrationIT`/`PriceV25MigrationIT`/`ModelIdBackfillMigrationIT` 等**测旧迁移版本**的 IT 若用 target 跑到 V23–V27，则其旧列名插入语句仍对应当前 target 的 schema，不要盲改列名——只在它们的 Flyway 跑到 ≥V28 时改；逐个核对其 target 再动。
  - 收尾核对：`grep -rn "credits_per_ktok\|per 1M tokens" uwork-server/src uwork-console/src uwork-client` 必须归零（测试夹具里的历史迁移 IT 若确需保留旧列名，在计划里逐个列名说明原因）。

### T3 平台用量画像与 `reference_multiplier` 下发

**新增文件**
- `commerce/pricing/model/UsageProfile.java`（record，字段 `BigDecimal inputWeight, outputWeight, cacheReadWeight, cacheWriteWeight`）：
  - 静态 `UsageProfile of(...)` 校验：四值非 null、非负、和与 `BigDecimal.ONE` 之差的绝对值 `< 0.000001`，否则抛 `IllegalArgumentException("画像权重须非负且和为 1")`。
  - 常量 `UsageProfile DEFAULT_SEED = new UsageProfile(new BigDecimal("0.60"), new BigDecimal("0.40"), BigDecimal.ZERO, BigDecimal.ZERO)`（只作种子参考与测试断言，**运行时一律读库、不用它兜底**）。库里查不到画像行时的处置分两面：公共下发面（`GET /api/v1/pricing`）对所有模型下发 `reference_multiplier = null` 且**保持 HTTP 200**（免登录公共接口不得因纯展示参数缺失整体失败，客户端按「价格未配置」展示）；管理端 `GET /api/v1/admin/usage-profile` 才按数据异常报错。
- `commerce/pricing/dao/UsageProfileRepository.java`：JdbcTemplate 读写 `system_usage_profile`：
  - `latest()`：按 `version DESC` 取首行（V28 写入 `version=1` 种子行，正常恒有值），返回 `Optional<UsageProfileView>`（含 `version, updated_by, created_at`）；查不到行返回 `Optional.empty()`，**不抛异常**，由调用方按公共面/管理面分别处置。
  - `insertNext(profile, operatorId, expectedVersion)`：完全仿照 `PricingConfigRepository.insertNextVersion`（第 35–48 行）与 `PricingAnnounceConfig.update`（第 29–41 行）的既有范式——事务内读最新版本，若 `expectedVersion != null && expectedVersion != current` 则抛 `ResponseStatusException(HttpStatus.CONFLICT, "用量画像版本冲突（他人已更新，请刷新后重试）")`，否则插入 `current + 1` 行（并发同时插入由主键冲突兜底，捕获 `DuplicateKeyException` 同样转 409）。**不要**去 `ExchangeRatioAdminService` 找 `expected_version`（它没有这套机制）。
- `commerce/pricing/service/UsageProfileAdminService.java`：`view()` 与 `update(JsonNode body, String operator)`：
  - 受理 `input_weight, output_weight, cache_read_weight, cache_write_weight`（必填四项）与可选 `expected_version`（冲突 409，见上）；缺项、负值或和≠1 抛 `new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, "画像权重须非负且和为 1")`——**不要**用 `IllegalArgumentException`（`GlobalExceptionHandler` 的 `problem()` 不设 `code`，与正典承诺的 `GATEWAY_PARAM_REJECTED` 不符）。
  - 校验通过后插入新版本行、写审计（action `admin.usage-profile.updated`，前后四值与版本）；**不调用任何模型价格发布或套餐重算方法**。
  - 返回与 `view()` 相同的结构：`{input_weight, output_weight, cache_read_weight, cache_write_weight, version, updated_by, updated_at}`（数值序列化为字符串或数字按项目既有 BigDecimal 序列化配置，与 `exchange-ratio` 保持一致）；`updated_at` 取 `created_at` 列（DDL 只有 `created_at`，与 `ExchangeRatioAdminService.view()` 里 `view.put("updated_at", latest.createdAt())` 口径一致，不要为此新增列）。
- `commerce/pricing/service/ReferenceMultiplierCalculator.java`（纯函数、无 IO）：

```java
package com.uwork.server.commerce.pricing.service;

import com.uwork.server.commerce.pricing.dto.DimensionPrices;
import com.uwork.server.commerce.pricing.model.UsageProfile;
import java.math.BigDecimal;
import java.math.RoundingMode;

public final class ReferenceMultiplierCalculator {

    public static final BigDecimal ANCHOR_CREDITS_PER_MTOK = BigDecimal.valueOf(800);

    private ReferenceMultiplierCalculator() {}

    public static BigDecimal multiplier(DimensionPrices basePrices, UsageProfile profile) {
        if (basePrices == null || profile == null) return null;
        BigDecimal composite = basePrices.inputPerMtok().multiply(profile.inputWeight())
                .add(basePrices.outputPerMtok().multiply(profile.outputWeight()))
                .add(basePrices.cacheReadPerMtok().multiply(profile.cacheReadWeight()))
                .add(basePrices.cacheWritePerMtok().multiply(profile.cacheWriteWeight()));
        return composite.divide(ANCHOR_CREDITS_PER_MTOK, 4, RoundingMode.HALF_UP).stripTrailingZeros();
    }
}
```

**`GET /api/v1/pricing` 接线（`PricingController`）**
- 一次性读取 `Optional<UsageProfileView> latest = usageProfileRepository.latest()`（公开接口免登录、不查可变规则做计费，只取展示参数）。`latest` 为 `empty()` 时对所有模型下发 `reference_multiplier = null` 并**保持 HTTP 200**（不得抛异常让整个价格接口失败）；非空时对每个生效模型用其顶层四维基础平台价（`input_uncached` 与 `output` 等基础价，非 tier/band 项）构造 `DimensionPrices` 调 `ReferenceMultiplierCalculator.multiplier(...)`；四维基础价任一为 null 时传 `null`（结果即 null）。`tiers`/`time_bands` 内条目继续用 `platformFromResolved`（现在不含 ÷1000）并改 `_mtok` 字段名。
- 注意 `DimensionPrices` 紧凑构造器会把 null 归零（`inputPerKtok == null ? ZERO : ...`）——因此倍率计算前必须自行判空，不能让 null 变成 0 后算出一个假倍率。用四维原始字段判空后再构造。

**权限与白名单接线（必改，否则 IT 红）**
- 新增端点 `GET/PUT /api/v1/admin/usage-profile` 挂到 `/api/v1/admin/**`（由既有 operator 拦截器收口，参照 `PricingAdminController` 注释「operator 鉴权由拦截器收口」；新增 controller `commerce/pricing/controller/UsageProfileAdminController.java`）。
- 同步 `uwork-server/src/test/java/com/uwork/server/it/AdminPermissionIT.java`（第 44 行附近的端点白名单表）与 `DualProductLineIT.java`（第 90 行附近列表）：加 `{"GET", "/api/v1/admin/usage-profile"}`、`{"PUT", "/api/v1/admin/usage-profile"}`。检查是否还有其它枚举管理端端点的测试（如 `RoutingErrorIT`），有则同步。

**新增测试**
- 单测 `ReferenceMultiplierCalculatorTest`：默认画像下输入 500/输出 2000 → 综合价 `0.6×500+0.4×2000=1100` → `1100/800=1.375`；非默认权重含缓存维度的加权和；负权重、和≠1（如 0.5+0.6）被 `UsageProfile.of` 拒绝；四维基础价含 0（declared_free）时正常按 0 参与。
- IT `UsageProfileAdminIT`（`@Tag("it")`，库名白名单沿用 `ItDatabase`）：
  1. 初始 `GET` 返回 0.6/0.4/0/0；`GET /api/v1/pricing` 的 `models[]` 含 `reference_multiplier` 且不含 `usage_profile`、`weights`、`anchor`、`provider_price`、`coefficient`、`exchange_ratio`。
  2. `PUT` 改为 0.5/0.5/0/0 → 版本 +1，相对消耗参考随之变化；**断言 `business_model_price_version` 行数与全部行内容不变、`business_plan` 无 `config_version` 变化、无新平台价版本**（与 `ExchangeRatioAdminIT` 的重估断言正好相反，形成对照）。
  3. 权重和 ≠1、负值、缺维度、旧 `expected_version` 分别返回 400/400/400/409，且 400 的错误体 `code` 为 `GATEWAY_PARAM_REJECTED`（不能只有 `detail`）；审计表 `system_audit_event` 出现 `admin.usage-profile.updated`。
  4. 画像行被删除（模拟数据异常）时：`GET /api/v1/pricing` 仍返回 200 且所有 `reference_multiplier` 为 `null`；`GET /api/v1/admin/usage-profile` 报错。
- `PricingPublicIT` 与 `PriceAdminIT`：平台价断言改 `*_credits_per_mtok` 字段名；断言 `reference_multiplier` 数值正确（画像缺失态断言为 `null` 且 200，不返回假倍率）。`ProviderPriceAdminServiceTest` 增加「`price_unit='每千tokens'` 被拒且 `code=GATEWAY_PARAM_REJECTED`」用例。

### T4 管理端控制台（`uwork-console`）

- `src/api/model.ts`：所有平台价接口类型里的 `*_credits_per_ktok` 改 `*_credits_per_mtok`（第 185–214、265–269、330–334 行等处，全局替换 `credits_per_ktok` → `credits_per_mtok` 后核对无遗漏）；新增 `UsageProfileView` / `UsageProfileUpdate` 类型，以及在现有计费设置 API 所在模块（定位 `exchange-ratio` 的 fetch 封装文件）加 `getUsageProfile` / `updateUsageProfile`。
- `src/domains/platform/model/ModelsPage.tsx`：第 188–222 行字段与文案改为 `input_uncached_credits_per_mtok` 等，摘要「输入 X / 输出 Y 积分/百万 token」，详情 label 改「/百万 token」。
- `src/domains/platform/model/ModelPriceForm.tsx`：
  - 平台价预览 `factor`（第 264 行附近）去掉 `/ 1000`，注释与说明文案改「平台价 = 原价 × 兑换比例 × 系数（积分/百万 token）」（第 259、507 行）。
  - 预览输出（第 574 行附近「平台价预览（积分/千 token）」）改「平台价预览（积分/百万 token）」；检查阶梯/时段预览是否复用 `factor` 或 `convert`，确保预览数值与服务端 `_mtok` 一致（不出现前端 ÷1000 残留）。
  - 原价输入区标题右侧的「币种与单位」已存在（`ModelConfigDrawer.tsx`），无需新增单位编辑框。
- `src/domains/platform/settings/BillingSettingsPage.tsx`：在兑换比例卡片下方新增「平台用量画像」卡片：
  - 四个 `InputNumber`（百分比输入 0–100 或 小数 0–1 二选一，建议小数步长 0.05、精度 0.0001，标签「输入/输出/缓存读/缓存写」），旁显实时权重和；和 ≠1（容差 0.000001）时禁用该卡保存按钮并提示「四组权重之和须为 1」。
  - 说明文案：「仅用于计算客户端的相对消耗参考（比较用），不影响模型平台价、套餐积分与历史扣费」。保存走 `PUT /api/v1/admin/usage-profile`（带 `expected_version`），成功后提示更新并重新拉取画像；独立保存、不弹兑换比例那种全量重估确认框。
- 测试（`ModelPages.test.tsx`、`ModelLevels.test.tsx`、`http.test.ts` 等 fixture 里的 `_ktok` 与预览期望数值同步 ×1000；`BillingSettingsPage.test.tsx` 增加画像用例）：
  - 画像初始 0.6/0.4/0/0 渲染；和不为 1 禁保存并提示；合法保存调用 `PUT /api/v1/admin/usage-profile` 携带四值与 `expected_version`；保存后重新拉取画像并显示新版本。
  - 平台价预览：原价输入 5、输出 20、兑换比例 100、系数 1 → 预览输入 500、输出 2000（积分/百万 token，而不是 0.5/2）。

### T5 客户端（`uwork-client/frontend`）

- `src/renderer/src/api.ts`：`credits_per_ktok` **全局替换**为 `credits_per_mtok`，覆盖五个接口——`ModelPrice`（第 617 行 `price` 子对象）、`PricingTimeBandView`（第 693–704 行）、`PricingTierView`（第 706–714 行）、`ModelPriceView`（第 716–731 行）、`PricingSnapshotView`（第 749–757 行）；`ModelPriceView` 增加 `reference_multiplier: number | string | null`。
- `src/renderer/src/pricing.ts`：`hasPlatformPrice` 改读 `_mtok` 字段；新增：

```ts
/** 相对消耗参考展示：最多两位小数、末尾零省略；非零极小值返回 "<0.01"（不显示 0 冒充免费）；无值返回 null。 */
export function formatReferenceMultiplier(value: number | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const numeric = Number(value);
  if (Number.isNaN(numeric)) return null;
  const rounded = Number(numeric.toFixed(2));
  if (numeric > 0 && rounded === 0) return "<0.01";
  return String(rounded);
}
```

- `src/renderer/src/components/ModelPriceHover.tsx`（保持单一组件两处复用，摘要与详情一起改）：
  - 摘要触发区（`PriceValueContent`）：`hasPlatformPrice(entry)` 且 `formatReferenceMultiplier(entry.reference_multiplier) !== null` 时显示 `${formatReferenceMultiplier(...)}×`；当 `entry.tiers.length > 0 || entry.time_bands.length > 0 || entry.thinking_output_credits_per_mtok != null` 时，紧邻数值后显示弱化小字「含阶梯/分时价」（同一行内不换行、不挤压名称）。无平台价或倍率为 null → 「价格未配置」。
  - 详情（`PriceDetailContent`）：顶部加一行「相对消耗参考 X×」与次级说明「仅供比较，实际按用量计费」；四维改「积分/百万 token」与 `_mtok` 字段；思考模式输出价、最低费、阶梯/时段折叠条目全部改 `_mtok` 字段与「积分/百万 token」口径。
  - 保留现有加载中、`isError` 重试与「当前为最近有效值」分支（`ModelPrice.test.tsx` 已覆盖，改断言文案即可）。
- `src/renderer/src/components/ModelPicker.tsx`：在下拉列表每一行模型名称右侧加入摘要（用 `<ModelPriceHover modelId={...} />`，与设置页同一组件）。**行容器结构必须先改**（现为 `<button role="option">`，第 185–200 行；而 `ModelPriceHover` 的触发区本身是 `<button>`，嵌在按钮内是无效 HTML）：
  - 行容器改为 `<div role="option" tabIndex={0} aria-selected={...}>`，以 `onKeyDown` 的 Enter/Space 触发 `choose(model.model_id)`，保留 `onClick` 选中；价格触发器作为行的兄弟节点或行内独立可聚焦元素（**不得作为 `button` 的后代**），焦点可见、键盘可达。
  - 价格触发器的 `onClick`/`onMouseDown` 加 `event.stopPropagation()`，避免点开详情时冒泡触发选中或关闭下拉；`aria-label` 用「模型价格与相对消耗参考」。
  - 行宽不够时名称 `ellipsis`，价格摘要 `flex-shrink: 0` 固定不缩。
  - 触发器（发送框上的模型按钮）**不加价格**，维持 `client-ui.md`「发送框不显示价格」。
- `src/renderer/src/pages/settings/ModelsPage.tsx` 已用 `<ModelPriceHover>`，自动同源，无需新增价格表。
- 测试：`components/__tests__/ModelPrice.test.tsx` 更新 fixture 为 `_mtok` + `reference_multiplier`（如 `reference_multiplier: 0.28` → 显示 `0.28×`；`0.2` → `0.2×`；`0.002` → 显示 `<0.01×` 而非 `0×`；`null` → 「价格未配置」）；保留 `formatPlatformPrice` 的四位小数去零单测并加 `formatReferenceMultiplier` 单测；断言详情出现「积分/百万 token」且不含「积分/千」；有 `tiers`/`time_bands` 时显示轻标记。给 `ModelPicker` 既有测试（`__tests__/ModelPicker.test.tsx`）补一条「下拉行显示相对消耗参考且点击详情不触发选中回调」断言（复用该文件现有 mock 渲染方式，不新建页面级测试）。

### T6 内核 E2E 种子与全量回归

- 以下 Python 文件里有硬编码 `business_model_price_version` 的 INSERT SQL 含 `_ktok` 列名：`uwork-client/backend/tests/poc/conftest.py`（第 251 行附近）、`tests/e2e/test_e2e_chat_redesign.py`（270）、`tests/e2e/test_e2e_l5_client.py`（232）、`tests/e2e/test_e2e_l1b.py`（356）、`tests/e2e/test_attachment_output_calibration.py`（457–463，含 `ON DUPLICATE KEY UPDATE`）。把这些 SQL 的列名改 `_mtok`，并把插入的四维单价数值改为**原值 ×1000**，保持预期扣费积分不变。
- `tests/capability/test_capability_registry.py:41` 的 `"price": {"rate_version": 1, "input_credits_per_ktok": "0.8"}` 是另一个接口的 fixture 字典（非 `business_model_price_version` 列），先 grep 对应读取代码确认是否消费 `input_credits_per_ktok`；若该字段已不在任何生产读取面，删除该陈旧键而不是改名双轨。
- 内核测试按「测试与源码同源」跑 `make kernel-test`（本次只改测试 SQL，不影响 `uwork_kernel` 包）。

## 3. 验证门（命令均为 Makefile 现有目标；以真实产物为准）

按阶段执行，gate 红先归因是本次改动还是既有基线，不用 `--no-verify`、不改测试凑绿：

```bash
# 1. 文档与结构护栏（正典改动后每次必跑）
make guardrails

# 2. 云端单测（默认不含 it 组）
make cloud-test

# 3. 云端定向 IT（必须带 -Dtest= 与 -Dgroups=it；以 surefire XML 为准）
cd uwork-server && mvn -q test -Dtest='PriceV28MigrationIT,PriceV29MigrationIT,PricingPublicIT,PriceAdminIT,PriceModelServiceIT,ExchangeRatioAdminIT,UsageProfileAdminIT,ModelAdminIT,L7PricingIT,BillingAcceptanceIT,AdminPermissionIT,DualProductLineIT' -Dgroups=it -Dsurefire.exclude.it=

# 4. 全量 IT（含前置 cloud-db-reset，默认测试库 uwork_cloud_it）
make full-it

# 5. 控制台与客户端
make console-check
make client-check
cd uwork-client/frontend && pnpm build

# 6. 内核 e2e 定向（需 MySQL＋Maven＋JDK；只跑受种子 SQL 影响的门）
make e2e-l1
make e2e-l5
```

**未授权不做的事**：不 `git commit` / `git push`（需用户另行授权）；不对 dev 库 `uwork` 执行 `reset` 或授权清理（dev 库若要升级迁移，V29 会默认拒绝删除旧格式运行态轮次，需用户确认窗口期后显式设置 `UWORK_PER_KTOK_SNAPSHOT_CLEANUP_CONFIRM=uwork` 并提供备份与恢复方案，步骤见 `docs/conventions/coding-java.md`）。`uwork_cloud_it` 上的 `make cloud-db-reset` 属常规测试准备，可直接执行。

## 4. 人工走查项（自动化之外，交用户验收）

1. 控制台 `/ops/settings/billing`：画像卡片显示 60/40/0/0；改权重保存后查看模型抽屉「平台价预览（积分/百万 token）」数值不变（证明不触发重估）。
2. 控制台模型抽屉：填原价 5/20、系数 1，比例 100 时预览为输入 500 / 输出 2000（积分/百万 token）。
3. 客户端输入框模型选择器：触发器只显示模型名；下拉每行右侧显示 `0.28×` 这类倍率；配了阶梯/分时的模型带「含阶梯/分时价」；点开详情看到「积分/百万 token」四维价与「仅供比较，实际按用量计费」；客户端任何页面都看不到「积分/千 token」、模型系数、原价与兑换比例。
4. 用一笔真实调用核对扣费：在**不重新发布平台价版本**的前提下，改单位前后同模型同用量的实扣积分一致（重新发布的版本按新公式取 6 位小数，允许 ≤5e-4 积分/百万 token 的末位差，见 §1）。
