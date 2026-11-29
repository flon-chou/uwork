# 模型能力真源收敛 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: 使用 `superpowers:executing-plans` 按任务串行执行。用户已明确实施不使用子代理；步骤采用复选框语法跟踪。

**Goal:** 删除服务端人工模型能力种子，使客户端 AgentScope `ModelCard` 成为模型能力唯一真源，新增模型不再要求同步维护代码清单。

**Architecture:** 服务端只维护渠道目录、业务覆盖层、价格与就绪状态；客户端从钉版 AgentScope `ModelCard` 推导上下文、思考能力、档位与请求参数；运营端不再展示模型能力字段。服务端 `ModelAdapterService` 收敛为 `ModelCatalogService`，删除 `missing_metadata` 状态及能力 DTO 字段。

**Tech Stack:** Java 25、Spring Boot、Maven、Python 3.12、uv、AgentScope 2.0.12、TypeScript、React、Vite、Ant Design、Vitest。

**Spec:** 本次对话已批准的目标设计；当前设计真源为 `docs/design/software-design.md` §2.7.1.1、§6.5.4、§9.2、§9.9，本计划 Task 1 先将其回写为删除能力种子后的口径。

## Global Constraints

- AgentScope 严格钉版 `2.0.12`，不升级；能力信息只从官方 `ModelCard` 与官方模型类读取。
- 服务端禁止引用 `uwork-client` 资产；跨端只通过现有 HTTP 接口交换部署与商业配置。
- 不保留旧名、旧字段或双读兼容；删除即从接口、DTO、测试与文档同步消失。
- 不为能力元数据新增数据库表或字段；`business_model_overlay.display_name` 沿用 T2 已批准实现，不重复造命名逻辑。
- 文档与代码注释一律中文；新增术语先登记 `docs/design/glossary.md`。
- 前端不新增自动化测试文件；只更新既有夹具/断言以保持编译与既有测试通过，页面交互由用户手动验收。
- 实施不使用子代理；当前会话按任务串行执行。
- 提交仅在用户明确授权后执行；每个任务完成先验证，再按授权提交。
- 工作树已有大量无关改动；执行前必须新建隔离 worktree，禁止在当前主工作树直接改代码。

---

## 执行前置门

- [ ] 确认 T2 已合入：`business_model_overlay.display_name`、`OverlayDO.display_name`、`OverlayRepository` 读写和运营端显示名入口均已存在。
- [ ] 若 T2 未合入，先完成或合入 T2；本计划不重复实现显示名，也不在缺少 `display_name` 的旧基线上删种子。
- [ ] 从最新 `main` 新建隔离 worktree；记录分支名与基线 commit。
- [ ] 执行 `git status --short`，确认 worktree 干净后再开始 Task 1。

检查命令：

```bash
git grep -n 'display_name' -- \
  uwork-server/src/main/java/com/uwork/server/modelgateway/channel/model/OverlayDO.java \
  uwork-server/src/main/java/com/uwork/server/modelgateway/channel/dao/OverlayRepository.java \
  uwork-server/src/main/resources/db/migration
```

预期：三项均能命中 T2 的显示名实现；否则停止执行。

---

### Task 1: 回写设计真源与关闭 G-08

**Files:**
- Modify: `docs/design/software-design.md`
- Modify: `docs/design/client.md`
- Modify: `docs/design/platform.md`
- Modify: `docs/design/console-ui.md`
- Modify: `docs/design/glossary.md`
- Modify: `docs/design/model-commercial-domain-redesign-2026-11.md`
- Modify: `docs/design/model-pricing-display-simplification-2026-11.md`
- Modify: `docs/design/model-gateway-relay-redesign-2026-11.md`

**Interfaces:**
- Consumes: 无。
- Produces: 后续任务唯一设计口径；`model_adapter_seeds.json` 与“模型适配元数据”不再作为当前能力真源。

- [ ] **Step 1: 更新软件设计**

在 `docs/design/software-design.md` 的 §2.7.1.1、§6.5.4、§9.2、§9.9 中删除或改写以下旧口径：

- 删除“模型族显示信息、上下文窗口、思考档位映射与已知风险由代码拥有的模型适配元数据提供”。
- 改为“平台模型能力由客户端钉版 AgentScope `ModelCard` 提供；服务端只拥有渠道目录、业务覆盖层、价格与就绪状态”。
- 删除 `db/model_adapter_seeds.json` 与 `ModelAdapterService` 作为能力真源的描述。
- 模型状态删除 `missing_metadata`，保留 `disabled/pending_config/missing_channel/missing_price/ready`。
- 默认窗口由客户端按官方卡 `context_size` 计算；服务端不下发 `default_window_tokens`。
- `level_map` 由客户端按官方卡 `parameter_schema` 与现有协议默认表推导；云端不再下发。

- [ ] **Step 2: 更新需求与界面设计**

在 `docs/design/platform.md` US-PLT-06 与 `docs/design/console-ui.md` §7.3.2 中：

- 运营端只维护上架、默认档、显示名与价格。
- 删除上下文窗口、思考能力、默认窗口、系统默认档等只读展示。
- 默认档选择使用平台枚举 `off/low/medium/high/max`；实际支持档位由客户端官方卡裁决。
- 删除 `level_map`、`thinking_ineffective_risk` 等技术字段契约。

- [ ] **Step 3: 更新术语与历史设计**

在 `docs/design/glossary.md` 删除或改写“模型适配元数据”为历史术语，不再作为当前架构概念。

在 `docs/design/model-commercial-domain-redesign-2026-11.md`、`docs/design/model-pricing-display-simplification-2026-11.md` 与 `docs/design/model-gateway-relay-redesign-2026-11.md` 中：

- 将 G-08 从“登记未处置”改为“已处置：服务端能力种子删除，官方 ModelCard 成为唯一能力真源”。
- 删除要求新增或维护 `model_adapter_seeds.json` 的段落。
- 将 T2 文档中“种子删除 label、保留能力元数据”改为“能力种子整体删除；显示名继续由运营覆盖层管理”。

- [ ] **Step 4: 跑文档门**

```bash
make terms doc-links
```

预期：两项均通过；失败先修文档链接或禁用词，不绕过。

- [ ] **Step 5: 按授权提交文档**

```bash
git add docs/design/software-design.md docs/design/client.md docs/design/platform.md docs/design/console-ui.md \
  docs/design/glossary.md docs/design/model-commercial-domain-redesign-2026-11.md \
  docs/design/model-pricing-display-simplification-2026-11.md \
  docs/design/model-gateway-relay-redesign-2026-11.md
git commit -m "docs(server): 模型能力真源收敛到客户端官方卡"
```

---

### Task 2: 服务端目录服务删除能力元数据

> **执行批次说明：** Task 2 与 Task 3 必须在同一变更批次完成。删除 `ModelSnapshot.metadata` 后，`ModelsController`、`AdminModelController` 与 DTO 已无字段可读；只做 Task 2 会产生不可编译的中间态。

**Files:**
- Delete: `uwork-server/src/main/resources/db/model_adapter_seeds.json`
- Delete: `uwork-server/src/main/resources/db/model_adapter_seeds.json` 对应的测试资源 `uwork-server/src/test/resources/db/model_adapter_seeds.json`
- Delete: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/model/ModelAdapterMetadata.java`
- Delete: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/service/ModelWindowPolicy.java`
- Delete: `uwork-server/src/test/java/com/uwork/server/modelgateway/adapter/service/ModelWindowPolicyTest.java`
- Rename/Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/service/ModelAdapterService.java` → `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/service/ModelCatalogService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/relay/service/AdmissionService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/relay/controller/GatewayController.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/channel/service/OverlayAdminService.java`
- Rename/Modify: `uwork-server/src/test/java/com/uwork/server/modelgateway/adapter/service/ModelAdapterServiceTest.java` → `uwork-server/src/test/java/com/uwork/server/modelgateway/adapter/service/ModelCatalogServiceTest.java`

**Interfaces:**
- Consumes: `OverlayRepository`、`ChannelRepository`、`PriceRepository`、`ClockHolder`、`ObjectMapper`。
- Produces:
  - `ModelCatalogService.snapshots(): List<ModelSnapshot>`
  - `ModelCatalogService.snapshot(String modelId): ModelSnapshot`
  - `ModelCatalogService.requireReady(String modelId): void`
  - `ModelCatalogService.requireGatewayReady(String modelId): void`
  - `ModelCatalogService.ModelSnapshot(String modelId, OverlayDO overlay, String state, String reason, String provider, List<String> channelIds, int sortOrder)`

- [ ] **Step 1: 写失败测试**

将 `ModelAdapterServiceTest.java` 替换为不依赖种子的目录测试：

```java
package adapter.service;

import com.uwork.server.commerce.pricing.dao.PriceRepository;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.modelgateway.adapter.service.ModelCatalogService;
import com.uwork.server.modelgateway.channel.dao.ChannelRepository;
import com.uwork.server.modelgateway.channel.dao.OverlayRepository;
import com.uwork.server.modelgateway.channel.model.ChannelDO;
import com.uwork.server.modelgateway.channel.model.OverlayDO;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

class ModelCatalogServiceTest {

    @Test
    void deployedModelDoesNotRequireAdapterMetadata() {
        ObjectMapper mapper = new ObjectMapper();
        OverlayRepository overlays = mock(OverlayRepository.class);
        ChannelRepository channels = mock(ChannelRepository.class);
        PriceRepository prices = mock(PriceRepository.class);
        ChannelDO channel = new ChannelDO(
                "ch1", "测试渠道", "deepseek", null, null, "cipher",
                "[{\"model_id\":\"model-a\",\"upstream_model_id\":\"model-a\"}]",
                "active", null, null, null, null);
        when(overlays.list()).thenReturn(List.of(new OverlayDO("model-a", true, "medium", null, null)));
        when(channels.list()).thenReturn(List.of(channel));
        when(prices.listModelIds()).thenReturn(List.of("model-a"));

        ModelCatalogService service = new ModelCatalogService(
                mapper, overlays, channels, prices, ClockHolder.system());

        assertThat(service.snapshots())
                .extracting(ModelCatalogService.ModelSnapshot::modelId)
                .containsExactly("model-a");
    }
}
```

- [ ] **Step 2: 跑测试确认失败**

```bash
cd uwork-server && mvn -q -am -Dtest=ModelCatalogServiceTest \
  -Dsurefire.failIfNoSpecifiedTests=false test
```

预期：编译失败，`ModelCatalogService` 尚不存在。

- [ ] **Step 3: 实现目录服务**

新建 `ModelCatalogService`，保留原 `snapshots/snapshot/requireReady/requireGatewayReady` 行为，但删除：

- `SEEDS` 资源加载。
- `metadata`、`metadataOrder`、`list()`、`metadata()`、`parse()`。
- `ModelSnapshot` 中的 `ModelAdapterMetadata metadata`。
- `snapshot()` 中的 `adapter == null → missing_metadata` 分支。
- `requireReady()` 对未知模型错误属性中的 `missing_metadata`，改为 `not_deployed`。
- `ModelWindowPolicy` 依赖。

状态判定顺序固定为：

```java
if (overlay != null && !overlay.isAvailable()) {
    state = "disabled";
} else if (overlay == null) {
    state = "pending_config";
} else if (channelIds.isEmpty()) {
    state = "missing_channel";
} else if (prices.findEffective(modelId, now).isEmpty()) {
    state = "missing_price";
} else if (activeChannels.stream()
        .filter(channel -> containsModel(channel, modelId))
        .noneMatch(channel -> prices.findEffectiveProvider(channel.provider(), modelId, now).isPresent())) {
    state = "missing_price";
} else {
    state = "ready";
}
```

供应商从命中模型的渠道推导；无渠道时从生效价格推导。排序改为 `model_id` 稳定顺序，不再读取种子顺序。

- [ ] **Step 4: 更新引用并删除旧资产**

将 `AdmissionService`、`GatewayController`、`OverlayAdminService` 对 `ModelAdapterService` 的导入和类型改为 `ModelCatalogService`。删除两个种子资源、`ModelAdapterMetadata`、`ModelWindowPolicy`。

- [ ] **Step 5: 跑定向测试**

```bash
cd uwork-server && mvn -q -am -Dtest=ModelCatalogServiceTest \
  -Dsurefire.failIfNoSpecifiedTests=false test
```

预期：通过。

- [ ] **Step 6: 按授权提交**

```bash
git add uwork-server/src/main/java/com/uwork/server/modelgateway \
  uwork-server/src/main/resources/db/model_adapter_seeds.json \
  uwork-server/src/test/java/com/uwork/server/modelgateway/adapter/service/ModelCatalogServiceTest.java \
  uwork-server/src/test/resources/db/model_adapter_seeds.json
git commit -m "refactor(server): 删除模型能力种子并收敛目录服务"
```

---

### Task 3: 收缩服务端模型接口与运营默认值契约

**Files:**
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/dto/ModelView.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/dto/AdminModelView.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/controller/ModelsController.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/adapter/controller/AdminModelController.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/modelgateway/channel/service/OverlayAdminService.java`
- Test: `uwork-server/src/test/java/com/uwork/server/modelgateway/adapter/controller/AdminModelControllerTest.java`
- Test: `uwork-server/src/test/java/com/uwork/server/modelgateway/channel/service/OverlayAdminServiceTest.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/ModelAdminIT.java`

**Interfaces:**
- Consumes: Task 2 的 `ModelCatalogService.ModelSnapshot`。
- Produces:
  - `ModelView` 仅含部署/商业字段。
  - `AdminModelView` 仅含运营配置/价格/渠道字段。
  - `OverlayAdminService.publish(String modelId, Boolean isAvailable, String defaultLevel, String displayName, boolean displayNamePresent)` 只校验平台枚举，不再依赖模型能力元数据；显示名读写沿用 T2。

- [ ] **Step 1: 写失败测试**

更新 `AdminModelControllerTest`，断言能力字段不再出现：

```java
@Test
void viewNoLongerExposesCapabilityMetadata() {
    JsonNode view = mapper.valueToTree(controller.list().getFirst());

    assertThat(view.has("context_size")).isFalse();
    assertThat(view.has("supported_levels")).isFalse();
    assertThat(view.has("default_window_tokens")).isFalse();
    assertThat(view.has("system_default_level")).isFalse();
    assertThat(view.has("level_map")).isFalse();
    assertThat(view.has("thinking_ineffective_risk")).isFalse();
}
```

更新 `OverlayAdminServiceTest`：删除 `ModelAdapterService` mock，所有 `new OverlayAdminService(overlays, models, audit)` 改为 `new OverlayAdminService(overlays, audit)`；合法平台枚举 `low` 不再因无种子元数据被拒绝。

更新 `ModelAdminIT`：

- 删除 `missing_metadata` 状态断言。
- `custom-model` 配置覆盖层、启用渠道、用户价与供应商成本价后直接断言 `ready`。
- 默认档请求使用合法平台枚举 `low` 时返回 200，不再要求该档位在种子里存在。
- 模型列表响应断言 `context_size/supported_levels/default_window_tokens/system_default_level` 均不存在。
- 所有直接构造 `OverlayAdminService` 的并发测试移除 `models` 参数。

- [ ] **Step 2: 跑测试确认失败**

```bash
cd uwork-server && mvn -q -am \
  -Dtest=AdminModelControllerTest,OverlayAdminServiceTest,ModelAdminIT \
  -Dsurefire.failIfNoSpecifiedTests=false test
```

预期：旧 DTO 仍返回能力字段，或旧测试仍引用 `missing_metadata`，测试失败。

- [ ] **Step 3: 修改 DTO 与控制器**

`ModelView` 删除：

- `context_size`
- `supported_levels`
- `default_window_tokens`
- `level_map`
- `thinking_ineffective_risk`

`AdminModelView` 删除：

- `context_size`
- `supported_levels`
- `default_window_tokens`
- `system_default_level`

保留 `model_id/label/display_name/provider/state/is_available/default_level/reference_price_credits_per_ktok/price/channel_ids` 等部署与商业字段。显示名直接复用 T2 已合入的 `ModelDisplayName.of`；空值回退模型 ID，不新增第二套自动命名。

`ModelsController.toView` 中：

```java
String defaultLevel = overlay == null ? "medium" : overlay.defaultLevel();
```

删除 `ModelWindowPolicy` 计算与 `metadata.levelMap()` 等分支。

- [ ] **Step 4: 简化运营默认值服务**

`OverlayAdminService` 构造函数改为只依赖 `OverlayRepository` 与 `AuditPort`，删除 `ModelAdapterService` 和 `metadata.supportedLevels()` 校验；`publish` 保留 T2 的 `displayName/displayNamePresent` 参数与事务写入，只保留平台枚举校验：

```java
private static final Set<String> LEVELS = Set.of("off", "low", "medium", "high", "max");
```

- [ ] **Step 5: 跑定向测试**

```bash
cd uwork-server && mvn -q -am \
  -Dtest=AdminModelControllerTest,OverlayAdminServiceTest,ModelAdminIT \
  -Dsurefire.failIfNoSpecifiedTests=false test
```

预期：通过；无种子的部署模型可以进入 `ready`。

- [ ] **Step 6: 按授权提交**

```bash
git add uwork-server/src/main/java/com/uwork/server/modelgateway \
  uwork-server/src/test/java/com/uwork/server/modelgateway/adapter/controller/AdminModelControllerTest.java \
  uwork-server/src/test/java/com/uwork/server/modelgateway/channel/service/OverlayAdminServiceTest.java \
  uwork-server/src/test/java/com/uwork/server/it/ModelAdminIT.java
git commit -m "refactor(server): 模型接口移除能力元数据字段"
```

---

### Task 4: 客户端内核从官方卡推导能力与参数

**Files:**
- Modify: `uwork-client/backend/uwork_kernel/capability_registry.py`
- Modify: `uwork-client/backend/uwork_kernel/custom_models.py`
- Modify: `uwork-client/backend/uwork_kernel/app.py`
- Modify: `uwork-client/backend/uwork_kernel/model_guard.py`
- Modify: `uwork-client/backend/tests/test_capability_registry.py`
- Modify: `uwork-client/backend/tests/test_model_guard.py`

**Interfaces:**
- Consumes: AgentScope `ModelCard`、云端 `/api/v1/models` 的部署/商业字段。
- Produces:
  - `level_map_for_card(card: ModelCard) -> dict[str, dict[str, Any]]`
  - `effective_default_level(card: ModelCard, requested: str | None) -> str`
  - `MergedModelView.level_map` 只来自官方卡，不再读取云端同名字段。
  - 删除 `MergedModelView.thinking_ineffective_risk` 与 `overlay_meta_of()`。

- [ ] **Step 1: 写失败测试**

在 `test_capability_registry.py` 增加：

```python
def test_overlay_cannot_override_official_level_map():
    views = merged_models([
        _overlay(level_map={"high": {"top_k": 5}}),
    ])
    view = next(v for v in views if v.model_id == "qwen3.5-plus")

    assert "top_k" not in view.level_map["high"]


def test_unsupported_default_level_falls_back_to_official_default():
    card = ModelCard(
        name="effort-model",
        label="Effort Model",
        status="active",
        context_size=131072,
        output_size=8192,
        parameter_schema={
            "properties": {
                "reasoning_effort": {
                    "type": "string",
                    "enum": ["low", "max"],
                    "default": "max",
                },
            },
        },
        parameters_overrides={},
    )

    views = merged_models([
        _overlay(model_id="effort-model", default_level="medium"),
    ], [card])

    assert views[0].default_level == "max"


def test_level_map_uses_official_effort_compatibility_and_budget_cap():
    deepseek = next(c for c in official_cards() if c.name == "deepseek-chat")
    deepseek_view = merged_models([_overlay(model_id="deepseek-chat")], [deepseek])[0]
    assert "off" not in deepseek_view.level_map
    assert deepseek_view.level_map["low"]["reasoning_effort"] == "high"
    assert deepseek_view.level_map["medium"]["reasoning_effort"] == "high"
    assert deepseek_view.level_map["max"]["reasoning_effort"] == "max"

    budget_card = ModelCard(
        name="budget-model",
        label="Budget Model",
        status="active",
        context_size=131072,
        output_size=8192,
        output_types=["text/plain", "application/x-thinking"],
        parameter_schema={
            "properties": {
                "thinking_enable": {"type": "boolean"},
                "thinking_budget": {"type": "integer", "maximum": 8192},
            },
        },
        parameters_overrides={},
    )
    budget_view = merged_models([_overlay(model_id="budget-model")], [budget_card])[0]
    assert budget_view.level_map["max"]["thinking_budget"] == 8192
```

删除 `test_models_endpoint_forwards_authorization_and_merges` 中关于云端 `thinking_ineffective_risk=True` 的断言，改为断言响应不再包含该字段。

- [ ] **Step 2: 跑测试确认失败**

```bash
cd uwork-client/backend && uv run pytest \
  tests/test_capability_registry.py::test_overlay_cannot_override_official_level_map \
  tests/test_capability_registry.py::test_unsupported_default_level_falls_back_to_official_default \
  tests/test_capability_registry.py::test_level_map_uses_official_effort_compatibility_and_budget_cap -q
```

预期：失败；当前实现仍读取云端 `level_map/default_level`。

- [ ] **Step 3: 实现官方卡映射**

在 `capability_registry.py` 从 `model_preference.LEVEL_PARAM_DEFAULT` 导入默认表，新增：

```python
def _card_supports_thinking(card: ModelCard) -> bool:
    props = card.parameter_schema.get("properties", {})
    return THINKING_OUTPUT_TYPE in card.output_types or any(
        name in props
        for name in ("reasoning_effort", "thinking_enable", "thinking_budget", "thinking")
    )


def _enum_values(schema: dict[str, Any]) -> set[str]:
    values = set(schema.get("enum") or [])
    for branch in schema.get("anyOf") or []:
        if isinstance(branch, dict):
            values.update(_enum_values(branch))
    return values


def level_map_for_card(card: ModelCard) -> dict[str, dict[str, Any]]:
    props = card.parameter_schema.get("properties", {})
    supports_thinking = _card_supports_thinking(card)
    table: dict[str, dict[str, Any]] = {}
    for level, defaults in LEVEL_PARAM_DEFAULT.items():
        if level != "off" and not supports_thinking:
            continue
        params = {key: value for key, value in defaults.items() if key in props}
        effort_schema = props.get("reasoning_effort")
        if "reasoning_effort" in params and effort_schema:
            allowed = _enum_values(effort_schema)
            desired = params["reasoning_effort"]
            if desired not in allowed:
                if desired in {"low", "medium"} and "high" in allowed:
                    desired = "high"
                elif desired == "xhigh" and "max" in allowed:
                    desired = "max"
            if desired in allowed:
                params["reasoning_effort"] = desired
            else:
                params.pop("reasoning_effort", None)
        budget_schema = props.get("thinking_budget")
        if "thinking_budget" in params and budget_schema:
            maximum = budget_schema.get("maximum")
            if isinstance(maximum, int):
                params["thinking_budget"] = min(params["thinking_budget"], maximum)
        if params or (level == "off" and not supports_thinking):
            table[level] = params
    if _card_thinking_forced(card):
        table.pop("off", None)
    return table


def effective_default_level(card: ModelCard, requested: str | None) -> str:
    table = level_map_for_card(card)
    if requested in table:
        return requested
    effort_schema = card.parameter_schema.get("properties", {}).get("reasoning_effort", {})
    official_default = effort_schema.get("default")
    if isinstance(official_default, str):
        for level, params in table.items():
            if params.get("reasoning_effort") == official_default:
                return level
    for preferred in ("medium", "high", "low", "max"):
        if preferred in table:
            return preferred
    return "off"
```

`merged_models` 中：

- `level_map=level_map_for_card(card)`。
- `default_level=effective_default_level(card, overlay.get("default_level") if overlay else None)`。
- `default_window_tokens` 只按官方卡 `context_size` 计算，不再读取云端值。
- 删除 `thinking_ineffective_risk` 字段与赋值。

- [ ] **Step 4: 删除无来源的风险位传播**

删除 `_OVERLAY_CACHE`、`overlay_meta_of()` 及 `_view_json` 中的风险字段。`app.py` 删除 `overlay_meta_of` 导入和 `guard_meta` 中的展开。

`model_guard.py` 删除 `risk_flag` 参数与“防线四”分支；该分支当前唯一来源是被删除的云端风险位，不保留永远为 `false` 的死配置。同步更新 `test_model_guard.py`，删除风险位夹具与对应断言。

- [ ] **Step 5: 跑内核定向测试**

```bash
cd uwork-client/backend && uv run pytest \
  tests/test_capability_registry.py tests/test_model_preference.py tests/test_model_guard.py \
  tests/test_custom_models.py -q
```

预期：通过。

- [ ] **Step 6: 按授权提交**

```bash
git add uwork-client/backend/uwork_kernel/capability_registry.py \
  uwork-client/backend/uwork_kernel/custom_models.py \
  uwork-client/backend/uwork_kernel/app.py \
  uwork-client/backend/uwork_kernel/model_guard.py \
  uwork-client/backend/tests/test_capability_registry.py \
  uwork-client/backend/tests/test_model_guard.py
git commit -m "refactor(kernel): 模型能力与思考映射改取官方卡"
```

---

### Task 5: 客户端渲染层清理云端风险字段

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/api.ts`
- Modify: `uwork-client/frontend/src/main/chat-smoke.ts`
- Modify: `uwork-client/frontend/preview/main.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/models/ModelManagementModal.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/__tests__/Settings.test.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/__tests__/Chat.test.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/__tests__/ChatComposer.test.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/__tests__/ModelPicker.test.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/models/__tests__/ModelManagementModal.test.tsx`

**Interfaces:**
- Consumes: Task 4 的本地 `GET /v1/models` 响应。
- Produces: 渲染层 `ModelView` 不再包含 `thinking_ineffective_risk`；`context_size/default_window_tokens/level_map` 仍由本地官方卡合并结果提供。

- [ ] **Step 1: 更新类型与既有夹具**

从 `api.ts` 的 `ModelView` 删除：

```ts
thinking_ineffective_risk: boolean;
```

从上述既有测试夹具删除 `thinking_ineffective_risk` 字段；不新增测试文件。

- [ ] **Step 2: 跑类型检查与既有测试**

```bash
cd uwork-client/frontend && pnpm typecheck && pnpm test
```

预期：通过。

- [ ] **Step 3: 按授权提交**

```bash
git add uwork-client/frontend/src/renderer/src/api.ts \
  uwork-client/frontend/src/main/chat-smoke.ts \
  uwork-client/frontend/preview/main.tsx \
  uwork-client/frontend/src/renderer/src/components/models/ModelManagementModal.tsx \
  uwork-client/frontend/src/renderer/src/pages/__tests__/Settings.test.tsx \
  uwork-client/frontend/src/renderer/src/pages/__tests__/Chat.test.tsx \
  uwork-client/frontend/src/renderer/src/components/__tests__/ChatComposer.test.tsx \
  uwork-client/frontend/src/renderer/src/components/__tests__/ModelPicker.test.tsx \
  uwork-client/frontend/src/renderer/src/components/models/__tests__/ModelManagementModal.test.tsx
git commit -m "refactor(client): 模型视图移除云端思考风险位"
```

---

### Task 6: 运营端删除能力展示并简化默认档

**Files:**
- Modify: `uwork-console/src/api/model.ts`
- Test: `uwork-console/src/api/__tests__/http.test.ts`
- Modify: `uwork-console/src/domains/platform/model/ModelsPage.tsx`
- Modify: `uwork-console/src/domains/platform/model/ModelConfigDrawer.tsx`
- Modify: `uwork-console/src/domains/platform/model/__tests__/ModelPages.test.tsx`

**Interfaces:**
- Consumes: Task 3 的 `/api/v1/admin/models` 响应。
- Produces: `AdminModel` 不再包含能力字段；默认档下拉使用固定平台枚举。

- [ ] **Step 1: 更新类型与既有夹具**

从 `AdminModel` 删除：

```ts
context_size: number | null;
supported_levels: string[];
default_window_tokens: number | null;
system_default_level: string | null;
```

更新 `ModelPages.test.tsx` 的既有 fixture 与断言，不新增测试文件。

- [ ] **Step 2: 删除列表与抽屉能力字段**

`ModelsPage.tsx` 删除“默认窗口”列。

`ModelConfigDrawer.tsx`：

- 删除“上下文窗口”“思考能力”两个 `Descriptions` 项。
- 删除“恢复系统默认”按钮。
- 删除“平台默认窗口 tokens 由系统按上下文计算”的说明文字。
- 默认档下拉改为固定选项：

```tsx
const DEFAULT_LEVEL_OPTIONS = [
  { value: 'off', label: 'off' },
  { value: 'low', label: 'low' },
  { value: 'medium', label: 'medium' },
  { value: 'high', label: 'high' },
  { value: 'max', label: 'max' },
];
```

不再根据 `supported_levels` 禁用或收窄选项。

- [ ] **Step 3: 跑类型检查与既有测试**

```bash
cd uwork-console && pnpm typecheck && pnpm test
```

预期：通过。

- [ ] **Step 4: 按授权提交**

```bash
git add uwork-console/src/api/model.ts \
  uwork-console/src/api/__tests__/http.test.ts \
  uwork-console/src/domains/platform/model/ModelsPage.tsx \
  uwork-console/src/domains/platform/model/ModelConfigDrawer.tsx \
  uwork-console/src/domains/platform/model/__tests__/ModelPages.test.tsx
git commit -m "refactor(console): 模型配置移除能力元数据展示"
```

---

### Task 7: 全量验证与交付收口

**Files:**
- Modify: 仅修正确认由本批次引入的红项；不捆绑无关清理。

**Interfaces:**
- Consumes: Task 1–6 的全部变更。
- Produces: 可交付的单一能力真源实现与验证证据。

- [ ] **Step 1: 确认旧概念零残留**

```bash
git grep -n 'model_adapter_seeds\|ModelAdapterMetadata\|ModelAdapterService\|missing_metadata' -- \
  uwork-server uwork-client uwork-console docs/design || true
```

预期：无生产代码、当前设计或有效测试残留；历史报告中保留当时结论不算残留，但当前设计必须已更新。

- [ ] **Step 2: 跑全量门**

```bash
make check
```

预期：`guardrails/paths-check/kernel-test/kernel-lint/client-check/console-check/cloud-test` 全部通过。

- [ ] **Step 3: 跑模型相关集成测试**

```bash
cd uwork-server && mvn -q test -Dtest=ModelAdminIT \
  -Dgroups=it -Dsurefire.exclude.it=
```

预期：无种子的部署模型可 `ready`，接口不含能力字段。

- [ ] **Step 4: 记录真实验证结果**

在提交说明或交付回复中记录：

- 实际执行的命令与真实退出码。
- 服务端模型状态断言结果。
- 客户端官方卡能力合并结果。
- 运营端类型检查与既有测试结果。
- 未执行的浏览器/真机项明确标为“待用户手动验收”，不得宣称已完成。

- [ ] **Step 5: 用户手动验收入口**

运营端：

1. 打开模型配置页，确认列表无“默认窗口”列。
2. 打开模型配置抽屉，确认无“上下文窗口”“思考能力”“恢复系统默认”和窗口说明。
3. 默认档可选择 `off/low/medium/high/max`，保存成功后接口正常。

客户端：

1. 打开模型设置/对话模型选择，确认上下文窗口、思考开关与档位仍来自官方卡。
2. 选择支持思考的模型，确认请求参数只包含官方卡声明的字段。
3. 选择不支持思考的模型，确认思考控件置灰且不会注入思考参数。

- [ ] **Step 6: 按授权提交收口修复**

```bash
git status --short
git diff --check
```

仅提交本任务实际修改的文件；提交前复核并行会话写入，禁止 `checkout/reset/clean` 绕过问题。

---

## Self-Review

- [x] 能力真源、部署目录、商业覆盖、就绪状态、接口字段、客户端映射、运营端展示均有对应任务。
- [x] T2 显示名改动作为前置依赖，未重复设计或实现。
- [x] 删除 `model_adapter_seeds.json`、`ModelAdapterMetadata`、`ModelWindowPolicy`、`missing_metadata` 与无来源风险位。
- [x] 客户端保留本地能力视图所需字段，但不再读取云端能力覆盖。
- [x] 前端不新增测试文件，只更新既有夹具与断言。
- [x] 所有测试命令均来自仓库现有 `package.json`/`Makefile`；Maven 定向测试带 `-am` 与 `-Dsurefire.failIfNoSpecifiedTests=false`。
- [x] 未安排子代理实施；未授权推送、合并或数据库重建。
