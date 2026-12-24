# 模型描述、计价形态与重排接入纠正版实施计划（2026-12）

> 本文件是计划体裁：只承载目标态、文件边界、接口契约、测试步骤与验证门；不替代设计正典。
> 本计划**取代**此前基于能力标签派生模型类型、以 `input_token` 映射向量/重排价目、以 `declared_free` 表示不适用的实施计划。
> 用户已确认：从实现前基线整批重做，不在 `4d6d1e54` / `f3a70753` 上打补丁；实施前基线为 `4d6d1e54^`，保留其之前与本主题无关的 settings 提交。

**Goal:** 以供应商模型元数据登记和运营覆盖建立模型用途、计价 profile、向量维度规格与价格 type 映射，并从实现前基线重做向量/重排计价与重排调用链路。

**Architecture:** 模型描述解析器按「运营覆盖 > provider 元数据登记 > unknown」生成规范化 descriptor；价格 profile 决定适用维度与 `not_applicable` 状态；provider price adapter 按机器可读 `type` 映射；默认模型、网关、控制台与内核只消费 descriptor。

**Tech Stack:** Java 25、Spring Boot 4.1、Flyway、MySQL 8.4、Jackson、React/TypeScript、Ant Design、Python 3.12、AgentScope 2.0.12、pytest、Vitest。

**Spec:** 本计划 §2 目标态；设计真源为 `docs/design/software-design/model-gateway.md`、`billing.md`、`model-preference.md`、`data-model.md`，需求真源为 `docs/specs/platform.md` 与 `docs/specs/client/`。

## Global Constraints

- AgentScope 严格钉版 2.0.12；不得导入私有模块或 monkeypatch。
- 迁移链只增不改；V32/V33 执行前重新核最大编号，已应用迁移不修改。
- 未知模型、未知价格 type、未知维度规格一律 fail-closed；不得回退 chat、不得静默跳过。
- 能力标签只用于展示/筛选，不参与用途、计价、就绪或路由判定。
- 未经用户授权不 commit、不 push；共享工作树只提交显式路径，禁止 `git add -A`。
- 文档与代码注释使用中文；日志、诊断与审计不含会话正文、提示词、文件正文或凭证。

## 1. 目标与边界

- **目标**：建立供应商模型元数据登记与运营覆盖，统一生成模型描述；模型用途、计价 profile、向量维度规格和供应商价格 type 各自有明确真源；向量/重排按实时输入 token 计价；重排网关、计费与内核检索链路按新描述接入。
- **不改变**：对话模型四维价格（输入/缓存读/缓存写/输出）、思考模式输出价、阶梯/忙闲时段、模型系数/兑换比例/最低计费；历史账务、调用记录与已封账价格快照不回溯。
- **不采用**：从 `capabilities` 推导模型用途；把 `TR` 映射为重排；把 `embedding_token` 静默当成 `input_token`；把不适用的价格维度写成 `declared_free`；未知模型回退为对话模型。
- **重排启用口径**：平台默认重排模型驱动检索；未配置时关闭；配置后不可用或调用失败时保留向量序并显式记录 `rerank_failed`。

## 2. 目标架构

### 2.1 规范化模型描述

```text
ModelDescriptor
├── model_id / upstream_model_id
├── purpose: chat | embedding | rerank | unknown
├── billing_profile: chat_token | embedding_input | rerank_input | unknown
├── capabilities: 仅展示/筛选
├── dimension_options / dimension_default / effective_dimension
├── price_type_bindings: 供应商 type → 平台价格维度/调用模式
└── source: registry | operator | unknown
```

解析优先级固定为：**运营覆盖 > 供应商模型元数据登记 > unknown**。上游 `capabilities` 与 `prices_raw` 只作为原始证据和登记输入，不直接决定用途或计价 profile。

### 2.2 供应商模型元数据登记

新增代码资产 `uwork-server/src/main/resources/db/model_metadata_registry.json`，按 `provider + upstream_model_id` 登记已知模型。DashScope 首批登记：

| 上游模型 ID | purpose | billing_profile | 维度允许值 | 默认维度 | 实时价格 type | Batch 价格 type |
|---|---|---|---|---|---|---|
| `qwen3.7-text-embedding` | embedding | embedding_input | 256/512/768/1024/1536/2048/2560 | 1024 | `embedding_token` | `embedding_token_batch` |
| `qwen3.7-text-embedding-flash` | embedding | embedding_input | 256/512/768/1024 | 1024 | `embedding_token` | `embedding_token_batch` |
| `text-embedding-v4` | embedding | embedding_input | 64/128/256/512/768/1024/1536/2048 | 1024 | `embedding_token` | `embedding_token_batch` |
| `qwen3.7-text-rerank` | rerank | rerank_input | — | — | `embedding_token` | — |
| `qwen3-rerank` | rerank | rerank_input | — | — | `embedding_token` | — |
| `gte-rerank-v2` | rerank | rerank_input | — | — | `embedding_token` | — |

当前 dev 目录中的对话模型也必须显式登记 `purpose=chat`、`billing_profile=chat_token`：`qwen4-max`、`deepseek-v4.1-flash-1214`、`kimi-k3.1-pro`、`MiniMax/MiniMax-M4`、`MiniMax/MiniMax-M3.1-Flash`。对话 profile 的实时价格绑定沿用 `input_token`、`output_token`、`input_token_cache`、`input_token_cache_read`、`input_token_cache_creation_5m`、`input_token_cache_creation_1h`、`thinking_output_token`；未登记模型为 `unknown`，禁止回退为 chat。运营覆盖写入快照 `operator_overrides`：

```json
{
  "model_purpose": "embedding",
  "billing_profile": "embedding_input",
  "embedding_dimension_options": [256, 512, 768, 1024],
  "embedding_dimension_default": 1024,
  "embedding_dimensions": 768
}
```

覆盖值必须通过枚举、数组和正整数校验；重新同步不得冲掉覆盖值。

### 2.3 向量维度

- 不再读取未登记的 `model_info.embedding_dimensions`。
- 已知模型自动带出 `dimension_default`；运营从 `dimension_options` 选择 `effective_dimension`。
- `embedding_dimensions` 只表示当前有效维度，PATCH 时必须属于 `dimension_options`；空值回落到登记默认维度。
- 未知模型没有维度规格时保持不可用，直到运营补齐 `embedding_dimension_options` 与 `embedding_dimension_default`。
- 知识库建库锁定有效维度；切换模型或维度仍须新建库/重建索引。

### 2.4 价格 profile 与不适用状态

新增 `PriceDimensionState.NOT_APPLICABLE`，与 `priced`、`missing`、`declared_free` 语义分离：

- `chat_token`：四维均适用；思考输出价、阶梯、忙闲按既有规则。
- `embedding_input` / `rerank_input`：仅 `input_uncached` 适用；缓存读/缓存写/输出为 `not_applicable`；思考输出价、阶梯、忙闲不适用。
- `NOT_APPLICABLE` 的 price 必须为 null；平台价推导为 null；就绪判定忽略该维度。
- 价格版本新增 `billing_profile`，使历史版本可独立回放；新发布版本必须非空。
- `PriceModelCalculator.isComplete` 改为按 profile 判断适用维度，不再要求四维全部非 missing。
- 不把 `NOT_APPLICABLE` 转成 `declared_free`，不把未知价格 type 静默跳过。

### 2.5 供应商价格 type 映射

价格映射由 provider adapter/登记的 `price_type_bindings` 决定，不再使用全局 `input_token` 假设：

- DashScope `embedding_token` → 实时输入 token。
- DashScope `embedding_token_batch` → Batch 输入；保留原始快照并标记 `batch_unsupported`，不进入当前平台价。
- DashScope 对话 `input_token` / `output_token` / cache / thinking → 既有四维映射。
- 未登记 type → 同步显式失败，错误中列出未知 type；不得 `continue` 后返回成功。
- 非 `Default` 单一价目段、未知 time band、无法承载的阶梯/思考差价继续显式失败。

### 2.6 重排链路

- 云端 `POST /api/v1/model-gateway/v1/reranks`：白名单 `model/query/documents/top_n`；Bearer＋四关联准入＋重放＋访问日志＋指标＋结算。
- 渠道适配：DashScope 预设走原生重排端点；自定义地址走 `{custom_base_url}/reranks`；响应统一为 `results[{index,relevance_score}]` 与 `usage`。
- 用量：`prompt_tokens` 缺则 `total_tokens`；输出/缓存/思考明确 0；结算 `source=rerank`。
- 内核 `GatewayRerankModel` 适配官方 `RAGMiddleware.rerank_model` 公开契约，解析官方 `<user-query>` 与 `<candidate id="cN">` 消息，经网关返回有序 id。
- 平台默认重排模型只接受 `purpose=rerank`；目录不可达/模型不可用时记录 `rerank_failed` 或审计原因，不静默关闭。

## 3. 任务分解

### Task 1：建立纠正分支、正典回写与迁移编号

**Files:**
- Create: `docs/plans/model-pricing-profiles-rerank-2026-12.md`（本文件）
- Modify: `docs/design/software-design/model-gateway.md`
- Modify: `docs/design/software-design/billing.md`
- Modify: `docs/design/software-design/model-preference.md`
- Modify: `docs/design/software-design/data-model.md`
- Modify: `docs/design/console-ui.md`
- Modify: `docs/design/client-ui.md`
- Modify: `docs/specs/platform.md`
- Modify: `docs/specs/client/model.md`
- Modify: `docs/specs/client/workspace.md`
- Modify: `docs/specs/client/billing.md`
- Create: `uwork-server/src/main/resources/db/migration/V32__default_rerank_model.sql`
- Create: `uwork-server/src/main/resources/db/migration/V33__billing_profile_and_not_applicable.sql`

**Interfaces:**
- V32：`system_model_defaults.rerank_model_id VARCHAR(96) NOT NULL DEFAULT ''`。
- V33：价格表新增 `billing_profile`；provider price 四维 check 约束允许 `not_applicable`；不重写历史价格、账务或调用记录。
- V33 SQL 固定为：
  ```sql
  ALTER TABLE business_provider_price_version
    ADD COLUMN billing_profile VARCHAR(32) NULL AFTER price_unit;
  ALTER TABLE business_provider_price_version
    DROP CHECK business_provider_price_version_chk_1,
    DROP CHECK business_provider_price_version_chk_2,
    DROP CHECK business_provider_price_version_chk_3,
    DROP CHECK business_provider_price_version_chk_4;
  ALTER TABLE business_provider_price_version
    ADD CONSTRAINT business_provider_price_version_chk_1
      CHECK (input_uncached_state IN ('priced','missing','declared_free','not_applicable')),
    ADD CONSTRAINT business_provider_price_version_chk_2
      CHECK (cache_read_state IN ('priced','missing','declared_free','not_applicable')),
    ADD CONSTRAINT business_provider_price_version_chk_3
      CHECK (cache_write_state IN ('priced','missing','declared_free','not_applicable')),
    ADD CONSTRAINT business_provider_price_version_chk_4
      CHECK (output_state IN ('priced','missing','declared_free','not_applicable'));
  ALTER TABLE business_model_price_version
    ADD COLUMN billing_profile VARCHAR(32) NULL AFTER rate_version;
  ```
  既有 null profile 版本不得用于新调用；由运营按 descriptor 重新发布，历史版本只保留回放。
- 正典登记：模型元数据登记、运营覆盖、维度规格、价格 type 映射、`not_applicable`、默认重排模型与重排失败语义。

- [ ] **Step 1：建立隔离基线**

  Run:
  ```bash
  cd /Users/flonchou/Code/GitCode/uwork
  git rev-parse 4d6d1e54^
  git worktree add .worktrees/model-pricing-rerank-corrective-2026-12 \
    -b fix/model-pricing-rerank-corrective-2026-12 4d6d1e54^
  cp docs/plans/model-pricing-profiles-rerank-2026-12.md \
    .worktrees/model-pricing-rerank-corrective-2026-12/docs/plans/
  ```
  Expected: worktree HEAD 为 `4d6d1e54^`；不复制 `4d6d1e54` / `f3a70753` 的实现文件。

- [ ] **Step 2：复核迁移编号与价格表约束**

  Run:
  ```bash
  cd .worktrees/model-pricing-rerank-corrective-2026-12
  ls uwork-server/src/main/resources/db/migration | sort -V | tail -5
  ```
  Expected: 最大 V31；V32/V33 未被其他分支占用。若已占用，顺延编号并同步本计划与 data-model 登记。

- [ ] **Step 3：回写正典**
  - `model-gateway.md` 登记模型描述、purpose/profile、维度规格、provider price type 映射、`not_applicable`、重排出口与失败语义。
  - `billing.md` 登记 profile 化就绪与结算；删除“向量其余三维用 declared_free 表示不适用”的旧口径。
  - `data-model.md` 登记 V32/V33、`billing_profile` 与 `not_applicable` 约束。
  - `model-preference.md`、`console-ui.md`、`client-ui.md` 与三端 specs 登记新描述驱动的默认模型、维度下拉、价格表单与重排口径。
- [ ] **Step 4：运行护栏**

  Run: `make guardrails paths-check`
  Expected: 全部通过。

### Task 2：模型元数据登记、运营覆盖与规范化描述

**Files:**
- Create: `uwork-server/src/main/resources/db/model_metadata_registry.json`
- Create: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/model/ModelPurpose.java`
- Create: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/model/BillingProfile.java`
- Create: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/model/ModelDescriptor.java`
- Create: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/model/DescriptorSource.java`
- Create: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/model/PriceCallMode.java`
- Create: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/model/PriceTypeBinding.java`
- Create: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/model/ModelMetadataRegistry.java`
- Create: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/service/ModelDescriptorResolver.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/channel/service/ModelSyncSnapshotService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/channel/dto/ChannelModelPatchRequest.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/channel/service/ChannelModelSyncService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/channel/service/NativeModelCatalogService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/model/CatalogEntry.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/service/ChannelJson.java`
- Create: `uwork-server/src/test/java/com/uwork/server/modelgateway/adapter/service/ModelDescriptorResolverTest.java`
- Modify: `uwork-server/src/test/java/com/uwork/server/modelgateway/channel/service/NativeModelSnapshotTest.java`
- Modify: `uwork-server/src/test/java/com/uwork/server/it/ModelSyncSnapshotIT.java`

**Interfaces:**
- `ModelPurpose`：`CHAT, EMBEDDING, RERANK, UNKNOWN`。
- `BillingProfile`：`CHAT_TOKEN, EMBEDDING_INPUT, RERANK_INPUT, UNKNOWN`。
- `DescriptorSource`：`REGISTRY, OPERATOR, UNKNOWN`。
- `PriceCallMode`：`REALTIME, BATCH`。
- `ModelDescriptor`：
  ```java
  public record ModelDescriptor(
          String modelId,
          String upstreamModelId,
          ModelPurpose purpose,
          BillingProfile billingProfile,
          List<String> capabilities,
          List<Integer> dimensionOptions,
          Integer dimensionDefault,
          Integer effectiveDimension,
          Map<String, PriceTypeBinding> priceTypeBindings,
          DescriptorSource source) {}
  ```
- `PriceTypeBinding`：`record PriceTypeBinding(PriceCallMode mode, String platformDimension)`；`PriceCallMode`：`REALTIME, BATCH`。
- `ModelMetadataRegistry` 从 JSON 读取 provider/upstream ID；未知返回 empty。
- `ModelDescriptorResolver.resolve(modelId)` 读取渠道目录、快照 `operator_overrides`、登记；覆盖优先，未知不猜。
- `ChannelModelPatchRequest` 新增 `model_purpose`、`billing_profile`、`embedding_dimension_options`、`embedding_dimension_default`；这些字段进入快照 `operator_overrides`，不属于 `capabilities`。
- `NativeModelCatalogService`：`TR`/`ME` 只映射为展示能力 `embedding`；不产生 `rerank`；登记的 rerank 模型由 registry 补展示能力 `rerank`。

- [ ] **Step 1：写失败测试**

  `ModelDescriptorResolverTest` 至少覆盖：
  ```java
  @Test void sameTrCapabilityCanResolveDifferentPurposesByRegistry() {
      assertThat(resolver.resolve("dashscope/text-embedding-v4").purpose())
              .isEqualTo(ModelPurpose.EMBEDDING);
      assertThat(resolver.resolve("dashscope/qwen3-rerank").purpose())
              .isEqualTo(ModelPurpose.RERANK);
  }

  @Test void unknownModelDoesNotFallbackToChat() {
      ModelDescriptor descriptor = resolver.resolve("dashscope/new-unknown");
      assertThat(descriptor.purpose()).isEqualTo(ModelPurpose.UNKNOWN);
      assertThat(descriptor.billingProfile()).isEqualTo(BillingProfile.UNKNOWN);
  }

  @Test void operatorOverrideWinsOverRegistryAndSurvivesResync() {
      // patch operator_overrides.model_purpose/billing_profile/dimension options,
      // then resolve after a snapshot refresh and assert the override remains.
  }
  ```

  `NativeModelSnapshotTest` 断言 `TR` 原始能力归一为 `embedding`，不出现 `rerank`；`ModelSyncSnapshotIT` 使用真实形态 `["TR"]` 与空 `embedding_dimensions`，不再使用 `ME`/固定 1024 作为唯一夹具。

- [ ] **Step 2：跑测试确认失败**

  Run:
  ```bash
  cd uwork-server
  mvn -q -Dtest=ModelDescriptorResolverTest,NativeModelSnapshotTest -Dsurefire.failIfNoSpecifiedTests=false test
  ```
  Expected: 新类型/登记不存在或断言失败。

- [ ] **Step 3：实现登记与解析**

  - JSON 首批条目按 §2.2 登记；对话模型显式登记 `chat/chat_token`。
  - `ModelDescriptorResolver` 不读取 `capabilities` 推导 purpose/profile；只把 raw capabilities 规范化后作为展示字段。
  - `operator_overrides` 校验：
    ```java
    if (purpose == null) throw rejected("model_purpose 必须是 chat/embedding/rerank");
    if (profile == null) throw rejected("billing_profile 必须是已登记 profile");
    if (options != null && options.isEmpty()) throw rejected("embedding_dimension_options 不能为空");
    ```
  - `embedding_dimensions` 有效值必须属于 options；无 override 时取 registry default。
  - `NativeModelCatalogService` 移除 `model_info.embedding_dimensions` 读取；保留原始字段仅用于诊断，不进入目录下发。

- [ ] **Step 4：验证**

  Run:
  ```bash
  mvn -q -Dtest=ModelDescriptorResolverTest,NativeModelSnapshotTest -Dsurefire.failIfNoSpecifiedTests=false test
  mvn -q test -Dtest=ModelSyncSnapshotIT -Dgroups=it -Dsurefire.exclude.it=
  ```
  Expected: 通过；真实 `TR` 不再把向量判为重排，未知模型保持 unknown。

### Task 3：价格 profile、`not_applicable` 与供应商 type 映射

**Files:**
- Modify: `uwork-server/src/main/java/com/uwork/server/commerce/pricing/model/PriceDimensionState.java`
- Reuse: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/model/BillingProfile.java`（Task 2 单一真源）
- Modify: `uwork-server/src/main/java/com/uwork/server/commerce/pricing/dto/ProviderPriceInput.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/commerce/pricing/service/PriceModelCalculator.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/commerce/pricing/service/ProviderPriceAdminService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/commerce/pricing/service/ModelPriceAdminService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/commerce/pricing/service/PriceModelQueryService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/commerce/pricing/model/ProviderPriceVersionDO.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/commerce/pricing/model/ModelPriceVersionDO.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/commerce/billing/service/PricingSnapshot.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/commerce/pricing/service/PricingCalculator.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/channel/service/UpstreamPriceMapper.java`
- Create: `uwork-server/src/main/java/com/uwork/server/modelgateway/channel/service/ProviderPriceAdapter.java`
- Create: `uwork-server/src/main/java/com/uwork/server/modelgateway/channel/service/DashScopePriceAdapter.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/channel/service/UpstreamPriceSyncService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/commerce/pricing/controller/PricingController.java`
- Modify: `uwork-server/src/test/java/com/uwork/server/modelgateway/channel/service/UpstreamPriceMapperTest.java`
- Create: `uwork-server/src/test/java/com/uwork/server/modelgateway/channel/service/DashScopePriceAdapterTest.java`
- Create: `uwork-server/src/test/java/com/uwork/server/commerce/pricing/service/ProviderPriceProfileTest.java`
- Modify: `uwork-server/src/test/java/com/uwork/server/it/EmbeddingsGatewayIT.java`
- Modify: `uwork-server/src/test/java/com/uwork/server/it/RerankGatewayIT.java`

**Interfaces:**
- `PriceDimensionState` 新增 `NOT_APPLICABLE`；`providerPrice()` 对该状态返回 null；`platformUnitPrice()` 返回 null。
- `PriceModelCalculator.isComplete(provider, billingProfile)` 只检查 profile 适用维度；`NOT_APPLICABLE` 不参与。
- 价格版本 DTO/表新增 `billing_profile`；`ModelPriceAdminService` 发布时从 descriptor 写入并拒绝 `UNKNOWN`。
- `ProviderPriceAdapter`：
  ```java
  public interface ProviderPriceAdapter {
      Optional<ProviderPriceInput> map(JsonNode pricesRaw, BillingProfile profile);
      List<String> unsupportedTypes(JsonNode pricesRaw, BillingProfile profile);
  }
  ```
- `DashScopePriceAdapter` 按 registry `price_type_bindings` 映射；未知 type 返回失败；`embedding_token_batch` 返回 `batch_unsupported` 列表，不进入 realtime `ProviderPriceInput`。
- `UpstreamPriceSyncService` 保存同步报告中的 `unsupported_price_types`，不静默丢弃；存在未知 type 时不发布价格版本。

- [ ] **Step 1：写失败测试**

  `DashScopePriceAdapterTest` 使用真实形状：
  ```java
  @Test void embeddingTokenMapsRealtimeInputAndBatchIsReportedUnsupported() {
      JsonNode raw = json.readTree("""
        [{"range_name":"Default","prices":[
          {"type":"embedding_token","price":"0.5","price_unit":"每百万tokens",
           "price_name":"文本输入","time_band":"standard"},
          {"type":"embedding_token_batch","price":"0.25","price_unit":"每百万tokens",
           "price_name":"向量输入（Batch File）","time_band":"standard"}
        ]}]
      """);
      var result = adapter.map(raw, BillingProfile.EMBEDDING_INPUT);
      assertThat(result.inputUncached().price()).isEqualByComparingTo("0.5");
      assertThat(result.cacheRead().state()).isEqualTo(PriceDimensionState.NOT_APPLICABLE);
      assertThat(result.output().state()).isEqualTo(PriceDimensionState.NOT_APPLICABLE);
      assertThat(adapter.unsupportedTypes(raw, BillingProfile.EMBEDDING_INPUT))
              .containsExactly("embedding_token_batch");
  }
  ```

  `ProviderPriceProfileTest`：embedding/rerank 发布只要求 input；`NOT_APPLICABLE` 维度不被改写为 `declared_free`；未知 type 不发布。

- [ ] **Step 2：跑测试确认失败**

  Run: `mvn -q -Dtest=DashScopePriceAdapterTest,ProviderPriceProfileTest -Dsurefire.failIfNoSpecifiedTests=false test`
  Expected: 新状态/适配器不存在。

- [ ] **Step 3：实现 profile 化价格**

  - `ProviderPriceAdminService.publish` 从 `ModelDescriptorResolver` 取 `billingProfile`；`UNKNOWN` 直接 `MODEL_NOT_READY`。
  - `normalize` 不再把非适用维度写成 `declared_free`，而是写 `NOT_APPLICABLE`。
  - `PriceModelCalculator` 增加 profile-aware completeness；`PricingSnapshot` 携带 profile。
  - `PricingController` 只下发 `purpose=CHAT` 的公开模型价格。
  - 同步报告保留 `batch_unsupported` 与未知 type，禁止静默成功。

- [ ] **Step 4：验证**

  Run:
  ```bash
  mvn -q -Dtest=DashScopePriceAdapterTest,ProviderPriceProfileTest,UpstreamPriceMapperTest -Dsurefire.failIfNoSpecifiedTests=false test
  mvn -q test -Dtest=EmbeddingsGatewayIT,RerankGatewayIT -Dgroups=it -Dsurefire.exclude.it=
  ```
  Expected: 真实 `embedding_token` 可发布；Batch 被明确报告；无 `input_token` 假设。

### Task 4：模型目录、默认模型与维度有效值按 descriptor 运行

**Files:**
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/service/ModelCatalogService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/dto/AdminModelView.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/controller/AdminModelController.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/service/ModelDefaultsService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/dao/ModelDefaultsRepository.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/model/ModelDefaultsDO.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/controller/ModelDefaultsController.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/controller/AdminModelDefaultsController.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/channel/service/ModelSyncSnapshotService.java`
- Modify: `uwork-server/src/test/java/com/uwork/server/modelgateway/adapter/service/ModelCatalogServiceTest.java`
- Modify: `uwork-server/src/test/java/com/uwork/server/modelgateway/adapter/service/ModelDefaultsServiceTest.java`
- Modify: `uwork-server/src/test/java/com/uwork/server/it/ModelDefaultsIT.java`

**Interfaces:**
- `ModelCatalogService.ModelSnapshot` 增 `ModelDescriptor descriptor`；状态/就绪按 descriptor purpose/profile/dimension。
- `AdminModelView` 增 `model_purpose`、`billing_profile`、`dimension_options`、`dimension_default`、`effective_dimension`、`descriptor_source`、`price_type_bindings`。
- `GET /api/v1/models` 增 `model_purpose`、`billing_profile`、`embedding_dimension_options`、`embedding_dimension_default`；`embedding_dimensions` 为 effective dimension。
- 默认模型校验：memory=`CHAT`、embedding=`EMBEDDING`、rerank=`RERANK`；profile 必须匹配；unknown 拒绝。
- `ModelDefaultsService` 新增 `rerank_model_id`；V32 已由 Task 1 创建。

- [ ] **Step 1：写失败测试**
  - 向量模型（真实 `TR`）状态为 `embedding_dimension_incomplete` 直到有效维度存在；维度合法后 ready。
  - rerank 模型不要求维度；chat 模型不显示维度。
  - unknown 模型不能设为任何默认模型。
  - 默认模型 PUT 传错 purpose/profile 返回 `MODEL_NOT_READY`。
- [ ] **Step 2：实现 descriptor 驱动状态**
  - 删除能力派生 `ModelKind/PricingScheme` 路径；状态使用 `descriptor.purpose()`、`descriptor.billingProfile()`、`descriptor.effectiveDimension()`。
  - `embedding_dimension_incomplete` 仅 `purpose=EMBEDDING` 且 effective dimension 缺失时出现。
  - 非 chat 模型不参与上架；显式下架仍 disabled。
- [ ] **Step 3：实现默认模型与视图**
  - 默认模型三项分别校验 purpose/profile；`rerank_model_id` 可空。
  - 管理端视图返回 descriptor 字段与来源；客户端目录返回相同语义字段。
- [ ] **Step 4：验证**
  Run:
  ```bash
  mvn -q -Dtest=ModelCatalogServiceTest,ModelDefaultsServiceTest -Dsurefire.failIfNoSpecifiedTests=false test
  mvn -q test -Dtest=ModelDefaultsIT -Dgroups=it -Dsurefire.exclude.it=
  ```

### Task 5：控制台按 descriptor 分型展示与录入

**Files:**
- Modify: `uwork-console/src/api/model.ts`
- Modify: `uwork-console/src/domains/platform/model/ModelConfigDrawer.tsx`
- Modify: `uwork-console/src/domains/platform/model/ModelPriceForm.tsx`
- Modify: `uwork-console/src/domains/platform/model/ModelsPage.tsx`
- Modify: `uwork-console/src/domains/platform/settings/modelDefaultCandidates.ts`
- Modify: `uwork-console/src/domains/platform/settings/ModelDefaultsPage.tsx`
- Modify: `uwork-console/src/domains/platform/model/__tests__/ModelPages.test.tsx`
- Modify: `uwork-console/src/domains/platform/settings/__tests__/ModelDefaultsPage.test.tsx`

**Interfaces:**
- `AdminModel` 使用 `model_purpose` / `billing_profile` / `dimension_options` / `dimension_default` / `effective_dimension`，不再用 `capabilities` 判定类型。
- 向量维度控件为 `Select`，options 来自 `dimension_options`，默认显示 `dimension_default`；无 options 时显示“未登记维度规格”，禁止自由输入。
- `billing_profile=embedding_input|rerank_input` 只显示实时输入原价；非适用维度显示为“不适用”说明，不显示可编辑四维控件；Batch 价格显示“Batch 未接入”只读说明。
- `chat_token` 保持现有四维/思考/阶梯/忙闲表单。
- 默认模型候选按 `model_purpose`；向量候选必须有 dimension spec；重排候选只来自 `rerank`；unknown 不进入任何候选。

- [ ] **Step 1：写失败测试**
  - 向量模型显示维度下拉与默认 1024，不出现任意 InputNumber。
  - rerank 模型不显示向量维度。
  - embedding/rerank 价格表单只显示实时输入原价，Batch 说明可见且不可编辑。
  - unknown 模型不出现在默认候选。
- [ ] **Step 2：实现 UI**
  - 删除 `isEmbeddingModel`/`isChatModel` 基于 capabilities 的判断；统一使用 descriptor 字段。
  - `ModelPriceForm` 按 `billing_profile` 分支；`buildProviderPriceInput` 对非适用维度写 `not_applicable`，不写 `declared_free`。
  - `ModelsPage` 价格摘要按 profile 显示；向量/重排只显示实时输入价与 Batch 未接入提示。
- [ ] **Step 3：验证**
  Run:
  ```bash
  cd uwork-console
  pnpm typecheck
  pnpm vitest run src/domains/platform/model/__tests__/ModelPages.test.tsx
  pnpm vitest run src/domains/platform/settings/__tests__/ModelDefaultsPage.test.tsx
  pnpm build
  ```

### Task 6：重排网关、渠道适配与计费

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/modelgateway/relay/model/GatewayRerankRequest.java`
- Create: `uwork-server/src/main/java/com/uwork/server/modelgateway/relay/model/GatewayCallKind.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/service/GatewayCodec.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/model/ChannelAdapterDefinition.java`
- Modify: `uwork-server/src/main/resources/db/channel_param_mapping_seeds.json`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/service/ChannelAdapterService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/relay/model/ChannelUpstreamRequest.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/relay/manager/UpstreamClient.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/relay/service/AttemptRunner.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/relay/controller/GatewayController.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/relay/service/UsageNormalizer.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/relay/service/MeteringEndpoint.java`
- Create: `uwork-server/src/test/java/com/uwork/server/it/RerankGatewayIT.java`
- Modify: `uwork-server/src/test/java/com/uwork/server/modelgateway/relay/service/UsageNormalizerTest.java`
- Modify: `uwork-server/src/test/java/com/uwork/server/modelgateway/relay/service/AttemptRunnerTest.java`

**Interfaces:**
- 请求白名单：`model/query/documents/top_n`；`top_n` 可选正整数且不大于 documents 数量。
- `GatewayCallKind`：`CHAT/EMBEDDING/RERANK`；AttemptRunner 按 kind 选择上游发送。
- DashScope 预设 `rerank_url` 使用原生端点；自定义渠道使用 `{custom_base_url}/reranks`。
- `UsageNormalizer.normalizeRerank` 输入取 `prompt_tokens` 缺则 `total_tokens`，其余四类用量明确 0。
- `MeteringEndpoint` 以 `source=rerank` 结算；访问日志/指标 protocol=`rerank`。
- gateway 入口按 descriptor 校验 `purpose=RERANK`、`billing_profile=RERANK_INPUT`；类型不符 `GATEWAY_MODEL_NOT_FOUND`/`model_state=kind_mismatch`。

- [ ] **Step 1：写失败测试**
  - `UsageNormalizerTest`：真实 `usage.total_tokens` 归一为 input-only。
  - `RerankGatewayIT`：真实 `TR` 的 rerank 模型经 registry 分类后可调用；向量模型被拒绝；Batch 不参与价格；`source=rerank`、访问日志和扣费正确。
- [ ] **Step 2：实现网关链**
  - `GatewayCodec.decodeRerank` 严格白名单；`encodeRerankUpstream` 按 `dashscope/openai` 目标编码。
  - `AttemptRunner` 不用布尔 `embeddings`；按 `GatewayCallKind` 发送。
  - `GatewayController.serveRerank` 读取完整响应、归一 `output.results`/`results`、计量、访问日志、指标并返回统一 JSON。
  - `rerankTarget` 不支持时抛 `GATEWAY_CHANNEL_UNAVAILABLE`，不得被 AttemptRunner 当成网络错误重试。
- [ ] **Step 3：验证**
  Run:
  ```bash
  mvn -q -Dtest=UsageNormalizerTest,AttemptRunnerTest -Dsurefire.failIfNoSpecifiedTests=false test
  mvn -q test -Dtest=RerankGatewayIT -Dgroups=it -Dsurefire.exclude.it=
  ```

### Task 7：内核默认模型、维度与重排适配

**Files:**
- Modify: `uwork-client/backend/uwork_kernel/model/catalog.py`
- Modify: `uwork-client/backend/uwork_kernel/model/config.py`
- Modify: `uwork-client/backend/uwork_kernel/model/gateway.py`
- Modify: `uwork-client/backend/uwork_kernel/api/model_defaults.py`
- Modify: `uwork-client/backend/uwork_kernel/knowledge/base.py`
- Modify: `uwork-client/backend/uwork_kernel/knowledge/rag.py`
- Modify: `uwork-client/backend/uwork_kernel/knowledge/service.py`
- Modify: `uwork-client/backend/tests/api/test_model_defaults.py`
- Modify: `uwork-client/backend/tests/model/test_memory_models.py`
- Create: `uwork-client/backend/tests/model/test_rerank_model.py`
- Modify: `uwork-client/backend/tests/knowledge/test_rag_hooks.py`

**Interfaces:**
- `ModelRow`/catalog 解析 `model_purpose`、`billing_profile`、`embedding_dimension_options`、`embedding_dimension_default`；`embedding_dimensions` 为 effective dimension。
- `AccountModelDefaults` 增 `rerank_model_id`；`/v1/model-defaults` 增 `rerank_model`。
- `GatewayRerankModel` 继续实现官方 `ChatModelBase.generate_structured_output` 契约；解析官方消息，调用 `/reranks`，返回 `StructuredResponse(content={"ids":[...]})`。
- `KbAttributionMiddleware` 同时种入嵌入模型与重排模型 `reply_hint`。
- 平台默认重排模型不可用/目录不可达时写 `rerank_failed`/审计，不静默返回 None。

- [ ] **Step 1：写失败测试**
  - `test_rerank_model.py`：官方消息解析、请求 JSON、reply/request headers、结果 index→candidate id 映射。
  - `test_rag_hooks.py`：默认重排模型可用时装配；不可用时产生 `rerank_failed`；非文本候选跳过且向量序补尾。
  - `test_model_defaults.py`：rerank 默认项与维度规格读取。
- [ ] **Step 2：实现内核**
  - 删除能力标签推导用途的代码；按云端 descriptor 字段筛选。
  - `GatewayRerankModel` 使用 descriptor 的 model id，不读取 capabilities 判定类型。
  - `resolve_platform_rerank_model` 对 unavailable/unreachable 记录失败事件；未配置才返回 None。
- [ ] **Step 3：验证**
  Run:
  ```bash
  cd uwork-client/backend
  uv run pytest tests/model/test_rerank_model.py tests/knowledge/test_rag_hooks.py tests/api/test_model_defaults.py -q
  uv run ruff check uwork_kernel tests
  uv run mypy uwork_kernel
  ```

### Task 8：客户端过滤、公开面与全量收口

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/api.ts`
- Modify: `uwork-client/frontend/src/renderer/src/components/ModelPicker.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/models/ModelManagementModal.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/settings/ModelsPage.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/Organization.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/__tests__/ModelPicker.test.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/__tests__/Knowledge.test.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/__tests__/MemoryPage.test.tsx`
- Modify: `uwork-console/src/api/model.ts`
- Modify: `uwork-console/src/domains/platform/model/__tests__/ModelPages.test.tsx`
- Modify: `uwork-console/src/domains/platform/settings/__tests__/ModelDefaultsPage.test.tsx`

**Interfaces:**
- 客户端非对话过滤依据 `model_purpose`；`unknown` 不进入用户模型选择器、偏好表、设置模型列表与组织授权展示。
- `ModelDefaultsResult` 增 `rerank_model`；向量建库弹窗继续只读展示有效维度与来源。
- 公开价格面只下发 `purpose=chat`；向量/重排不作为用户可售模型。

- [ ] **Step 1：写/改测试**
  - `model_purpose=embedding/rerank/unknown` 均不进入聊天选择器；chat 可进入。
  - 向量维度下拉与默认值在控制台可见；unknown 不显示假选项。
  - `rerank_model` 字段在客户端类型与测试夹具中一致。
- [ ] **Step 2：实现过滤与类型**
  - 删除 `isEmbeddingModel` 基于 capabilities 的聊天过滤；统一使用 `model_purpose`。
  - `ModelDefaultsReadOnly` 只读展示 descriptor 的来源、维度、profile，不提供设置控件。
- [ ] **Step 3：全量验证**
  Run:
  ```bash
  cd /Users/flonchou/Code/GitCode/uwork
  make guardrails paths-check
  make kernel-lint
  make kernel-test
  make cloud-test
  cd uwork-server && mvn -q test -Dtest=ModelDefaultsIT,RerankGatewayIT,EmbeddingsGatewayIT -Dgroups=it -Dsurefire.exclude.it=
  cd /Users/flonchou/Code/GitCode/uwork
  make client-check
  cd uwork-console && pnpm typecheck
  pnpm vitest run src/domains/platform/settings/__tests__/ModelDefaultsPage.test.tsx
  pnpm vitest run src/domains/platform/model/__tests__/ModelPages.test.tsx
  pnpm build
  ```
  Expected: 全部通过；云端以 surefire XML 为权威，IT 过滤必须带 `-Dtest=`。

## 4. 数据迁移与历史边界

- V32 只新增 `system_model_defaults.rerank_model_id`，空串表示未配置。
- V33 只新增价格 profile 与 `not_applicable` 约束；不重写历史价格、账务、调用记录或已封账快照。
- 新价格版本必须带 `billing_profile`；历史版本若 profile 为空，不得用于新调用，需由运营按新 descriptor 重新发布；历史回放仍按原版本事实。
- 不执行 `reset`、不改写已应用迁移、不触碰非白名单数据库；测试使用 `uwork_cloud_it`。

## 5. 纠正版验收判据

- 真实 `TR` 快照下，向量模型仍为 embedding，重排模型仍为 rerank；未知模型为 unknown。
- 向量模型同步后自动带出官方默认维度 1024，运营只能从允许值选择；错误维度在管理端即被拒绝。
- 真实 `embedding_token` 能发布实时输入价；`embedding_token_batch` 被明确报告为 Batch 未接入；未知 type 不静默成功。
- 非适用维度显示/存储为 `not_applicable`，不再伪装 `declared_free`。
- 默认模型三类按 purpose/profile 校验；重排默认模型可驱动检索，失败显式记录。
- 真实快照黄金夹具、单元测试、集成测试、客户端/控制台测试与全量门全部通过。

## 6. 执行边界

- 实施从 `4d6d1e54^` 隔离 worktree 开始；不继承 `4d6d1e54` / `f3a70753` 的实现，不在当前两笔提交上打补丁。
- 未经用户明确授权不执行 `git commit`、不 push；阶段提交仅在用户授权后按显式文件清单执行。
- 发现计划与真实供应商字段冲突时停止并报告，不自行增加字符串猜测或兼容双轨。
