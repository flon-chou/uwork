# 模型商业化域重构 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将模型渠道、模型配置、套餐与购买链路重构为“运营只维护业务配置、技术适配由代码拥有、已购权益由不可变快照保证”的形态。

**Architecture:** 保留现有 Spring Boot、React/AntD 控制台与 Electron 客户端，不新增服务。供应商适配器和模型适配元数据成为代码资产；套餐当前配置可编辑，订单、订阅与积分批次在购买时生成不可变快照；商业化域通过带显式守卫的 V5 迁移清空并重建，账号、组织、成员、专家、制品和审计链保留。

**Tech Stack:** Java 25、Spring Boot 4.1、Spring JDBC、MySQL 8、Flyway、Maven/Surefire；TypeScript、React 19、AntD 6、Vite 8、Vitest；Electron IPC。

**Spec:** `docs/design/model-commercial-domain-redesign-2026-11.md`

## Global Constraints

- 文档与代码注释一律中文；新增术语先登记 `docs/design/glossary.md`。
- 表、字段、接口、错误码只登记在 `docs/design/software-design.md`；改表新增 Flyway 迁移，不修改 V1–V4。
- 不保留旧字段兼容、旧接口回放、双写或历史迁移逻辑。
- API 密钥只写不回显，不进入日志、审计 metadata、异常响应或前端持久化。
- 管理端不平行手搓后端 mock 契约；集成测试直调真实接口。
- 渲染层禁止导入 `electron`，跨层只走 preload 白名单 IPC。
- 套餐取消运营侧版本号与限额键值；内部 `plan_snapshot` 不是运营版本概念。
- 组织席位固定为套餐要素；下单不接受 `seats`，不同席位做成不同套餐。
- V5 普通启动与普通迁移必须拒绝执行；只有专用重置命令在停机窗口内允许应用。
- 每阶段先红后绿；提交与推送仅在用户明确授权后执行，本计划不授权提交。
- IT 必须带 `-Dtest` 与 `-Dgroups=it`；单元测试不得与 IT 混跑。
- 门禁命令：`make guardrails`、`make client-check`、`make console-check`、`make cloud-test`、`make full-it`。

---

## File Structure

| 单元 | 文件 | 职责 |
|---|---|---|
| 设计真源 | `docs/design/software-design.md`、`platform.md`、`console-ui.md`、`client.md`、`enterprise.md`、`glossary.md` | 表、接口、错误码、故事与界面口径 |
| 错误码 | `uwork-server/src/main/java/com/uwork/server/api/ApiError.java` | 新错误码唯一登记 |
| 迁移守卫 | `uwork-server/src/main/resources/application.yml` | Flyway placeholder 默认关闭破坏性重置 |
| 商业化迁移 | `uwork-server/src/main/resources/db/migration/V5__rebuild_commercial_domain.sql` | 守卫、清空商业化数据并落地新结构 |
| 重置命令 | `Makefile`、`scripts/dev/mysql.sh`、`uwork-client/backend/tests/cloud_stack.py` | 显式商业化域重置与迁移验证 |
| 渠道适配器 | `gateway/ChannelAdapterService.java`、`ChannelAdapterDefinition.java`、`ChannelRuntimeConfig.java` | 代码拥有供应商连接、协议、重试与映射 |
| 渠道存储 | `gateway/ChannelRepository.java`、`gateway/ChannelAdminService.java` | 新渠道表读写与运行时配置解析 |
| 渠道接口 | `gateway/AdminControllers.java`、`gateway/ChannelModelController.java`、`gateway/dto/ChannelCreateRequest.java`、`ChannelPatchRequest.java`、`ChannelResponse.java`、`ChannelPreflightRequest.java`、`ChannelModelPatchRequest.java` | 简化渠道契约、预检、模型编辑 |
| 网关运行时 | `gateway/GatewayController.java`、`gateway/GatewayCodec.java`、`gateway/ChannelRouter.java`、`gateway/AdmissionService.java`、`gateway/ChannelProbeService.java`、`gateway/ChannelModelSyncService.java` | 单请求候选快照、等权路由、探活持久化 |
| 模型适配 | `gateway/ModelAdapterService.java`、`gateway/ModelAdapterMetadata.java`、`model_adapter_seeds.json`、`gateway/dto/AdminModelView.java`、`ModelDefaultsRequest.java`、`gateway/AdminModelController.java` | 模型只读元数据、状态推导与默认值维护 |
| 模型覆盖 | `gateway/OverlayRepository.java`、`gateway/OverlayAdminService.java`、`gateway/ModelsController.java` | 收敛覆盖字段并计算展示元数据 |
| 套餐当前配置 | `plan/PlanRepository.java`、`plan/PlanAdminService.java`、`plan/PlanAdminController.java`、`plan/PublicPlansController.java` | 当前商品配置、上下架、公开套餐 |
| 套餐快照 | `plan/PlanSnapshotService.java`、`plan/PlanRepository.java` | 下单、续费、体验发放时生成不可变快照 |
| 订单履约 | `billing/OrderController.java`、`billing/OrderService.java`、`billing/FulfillmentService.java`、`billing/RenewalRetryJob.java`、`billing/MeBillingController.java`、`billing/RulesResolver.java`、`billing/RoundService.java` | 全链路改用 `plan_id + config_version` 与快照 |
| 组织权益 | `organization/OrganizationService.java`、`organization/OrganizationProvisioning.java`、`organization/OrgAccess.java`、`admin/OrgMigrationService.java`、`admin/OrganizationAdminController.java` | 固定席位、代开、迁入看板读取快照 |
| 控制台 API | `uwork-console/src/api/model.ts`、`api/plan.ts`、`api/organization.ts` | 新前端类型与接口 |
| 控制台路由 | `uwork-console/src/App.tsx`、`src/layout/AdminLayout.tsx` | 三入口与旧路由删除 |
| 渠道页面 | `uwork-console/src/domains/platform/model/ChannelsPage.tsx`、`ChannelSetupDrawer.tsx`、`ProviderCards.tsx`、`ChannelConnectionForm.tsx`、`ModelPicker.tsx` | 卡片列表与三步抽屉 |
| 模型页面 | `uwork-console/src/domains/platform/model/ModelsPage.tsx`、`ModelConfigDrawer.tsx`、`ModelPriceForm.tsx`、`ProviderCostForm.tsx` | 模型列表、默认值、用户价格与成本价抽屉 |
| 套餐页面 | `uwork-console/src/domains/platform/plan/PlansPage.tsx`、`PlanDrawer.tsx`、`PlanCard.tsx` | 无版本化套餐卡片与抽屉 |
| 企业套餐页 | `uwork-console/src/domains/enterprise/workspace/WorkspacePage.tsx`、`domains/enterprise/plan/OrgPlanPage.tsx` | 固定席位套餐选择与快照展示 |
| 客户端购买 | `uwork-client/frontend/src/renderer/src/api.ts`、`components/PlansSection.tsx`、`components/PlanPurchaseFlow.tsx`、`components/MySubscriptionCard.tsx`、`billingUsage.ts`、`subscription.ts`、`pages/Billing.tsx`、`src/preload/index.ts`、`src/main/billing.ts`、`preview/main.tsx` | 当前套餐契约、冲突刷新与快照展示 |

---

## Phase 1：规格、守卫迁移与套餐基础

### Task 1：回写设计真源并登记新错误码

**Files:**
- Modify: `docs/design/glossary.md`
- Modify: `docs/design/software-design.md`
- Modify: `docs/design/platform.md`
- Modify: `docs/design/console-ui.md`
- Modify: `docs/design/client.md`
- Modify: `docs/design/enterprise.md`
- Modify: `uwork-server/src/main/java/com/uwork/server/api/ApiError.java`

**Interfaces:**
- Produces: 术语“模型适配器”“模型适配元数据”“套餐快照”。
- Produces: `ApiError.PLAN_CONFIG_CHANGED`、`ApiError.MODEL_NOT_READY`。
- Produces: US-PLT-05～10 的新 Given/When/Then；US-CLI-42～45、US-CLI-73、US-ENT-07/15/16 的快照契约。
- Removes: `CHANNEL_MODEL_ID_LOCKED`，平台模型 ID 不在编辑请求中受理。

- [ ] **Step 1: 在 glossary 登记三个新术语**

```markdown
| 模型适配器 | `model_adapter` | 代码拥有的供应商连接、协议、重试默认值与参数映射定义 | 渠道模板、参数配置 |
| 模型适配元数据 | `model_adapter_metadata` | 代码拥有的模型族显示信息、上下文窗口、思考映射与已知风险 | 模型能力配置 |
| 套餐快照 | `plan_snapshot` | 下单、续费或体验发放时从当前套餐配置生成的不可变商品权益快照 | 套餐版本 |
```

- [ ] **Step 2: 回写 software-design**

写入以下唯一口径：

- `business_model_channel` 新字段与删除字段。
- `business_model_overlay` 新字段与 `0.30～0.90` 窗口约束。
- `business_plan` 当前配置字段、固定席位与唯一在售体验套餐规则。
- `business_plan_snapshot` 字段与不可变触发器。
- `business_order`、`business_subscription`、`business_credit_lot` 使用 `plan_snapshot_id`。
- 删除 `business_plan_version`、`business_plan_version_limit`。
- 用户价格与供应商成本价双轨管理。
- 新管理接口、公开套餐接口、下单接口与两个错误码。
- V5 placeholder 守卫、清空范围、保留范围与未知回调 ack 语义。

- [ ] **Step 3: 回写三端故事**

`platform.md` 将 US-PLT-05～10 改为抽屉与业务配置口径；`client.md` 将公开套餐和下单改为 `plan_id + config_version`；`enterprise.md` 将组织套餐、固定席位与续费改为快照口径；`console-ui.md` 写入三个页面的卡片、抽屉与状态规格。

- [ ] **Step 4: 登记错误码常量**

```java
public static final String PLAN_CONFIG_CHANGED = "PLAN_CONFIG_CHANGED";
public static final String MODEL_NOT_READY = "MODEL_NOT_READY";
```

- [ ] **Step 5: 跑文档与编译门**

Run: `make terms doc-links && cd uwork-server && mvn -q -DskipTests compile`
Expected: 术语零禁用词、链接可解析、Java 编译通过。

- [ ] **Step 6: 提交（用户授权后）**

`git commit -m "docs(server): 回写模型商业化域重构口径"`

---

### Task 2：新增带守卫的 V5 迁移与显式重置命令

**Files:**
- Modify: `uwork-server/src/main/resources/application.yml`
- Create: `uwork-server/src/main/resources/db/migration/V5__rebuild_commercial_domain.sql`
- Modify: `Makefile`
- Modify: `scripts/dev/mysql.sh`
- Modify: `uwork-client/backend/tests/cloud_stack.py`
- Test: `uwork-client/backend/tests/test_commercial_domain_reset.py`
- Test: `uwork-server/src/test/java/com/uwork/server/it/CloudSchemaIT.java`

**Interfaces:**
- Produces: Flyway placeholder `commercial_reset_authorized`，普通启动默认 `false`。
- Produces: `make cloud-commercial-reset CLOUD_DB=<库名>`，确认值必须由调用者预先提供。
- Produces: `cloud_stack.run_schema(name, target=None, commercial_reset_authorized=False, repair_failed=False)`。
- Migration: V5 在未授权时必须失败且不清数据；授权后清空商业化域并保留身份/组织/内容数据。

- [ ] **Step 1: 写失败守卫测试**

```python
def test_v5_requires_explicit_authorization():
    name = "uwork_e2e_commercial_reset"
    reset_database(name, target="4")
    seed_identity_and_commercial_rows(name)

    with pytest.raises(RuntimeError, match="commercial_reset_authorized"):
        run_schema(name, commercial_reset_authorized=False)

    assert mysql_query(name, "SELECT COUNT(*) FROM business_order") == 1
    assert mysql_query(name, "SELECT COUNT(*) FROM business_credit_ledger_entry") == 1

    run_schema(name, commercial_reset_authorized=True, repair_failed=True)
    assert mysql_query(name, "SELECT COUNT(*) FROM business_order") == 0
    assert mysql_query(name, "SELECT COUNT(*) FROM business_credit_ledger_entry") == 0
```

`seed_identity_and_commercial_rows` 插入一个测试账号、一个组织、一条组织策略、一个旧套餐版本、一个订单和一条账本；V3 引导管理员仍存在，因此账号断言必须按指定邮箱查询，不能断言总数等于 1。

- [ ] **Step 2: 跑红**

Run: `cd uwork-client/backend && uv run pytest tests/test_commercial_domain_reset.py -q`
Expected: `run_schema` 不支持授权参数，或 V5 不存在。

- [ ] **Step 3: 配置 Flyway 守卫**

`application.yml`：

```yaml
spring:
  flyway:
    locations: classpath:db/migration
    baseline-on-migrate: false
    placeholders:
      commercial_reset_authorized: ${COMMERCIAL_RESET_AUTHORIZED:false}
```

`cloud_stack.run_schema` 默认传 `-Dflyway.placeholders.commercial_reset_authorized=false`；`reset_database` 对隔离测试库传 `true`，对 dev 库在任何 DROP 前拒绝并引导 `cloud-commercial-reset`；`commercial-reset` 命令在确认后传 `true` 与 `repair_failed=True`。`repair_failed=True` 先调用 Flyway `repair` 清理未授权守卫留下的失败记录，再执行 `migrate`。

- [ ] **Step 4: 写 V5 守卫与清场 SQL**

迁移开头：

```sql
DROP PROCEDURE IF EXISTS uwork_require_commercial_reset;
DELIMITER //
CREATE PROCEDURE uwork_require_commercial_reset()
BEGIN
  IF ${commercial_reset_authorized} = 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'commercial_reset_authorized=false';
  END IF;
END//
DELIMITER ;
CALL uwork_require_commercial_reset();
DROP PROCEDURE uwork_require_commercial_reset;

SET FOREIGN_KEY_CHECKS = 0;
```

清空：

```sql
DELETE FROM system_reconcile_run;
DELETE FROM business_gateway_call_record;
DELETE FROM business_diagnostic_event;
DELETE FROM business_usage_record;
DELETE FROM business_settle_batch;
DELETE FROM business_refund;
DELETE FROM business_invoice;
DELETE FROM business_order;
DELETE FROM business_subscription;
DELETE FROM business_credit_lot;
DELETE FROM business_billing_subject;
DELETE FROM business_model_time_band;
DELETE FROM business_model_price;
DELETE FROM business_provider_price;
DELETE FROM business_model_preference;
DELETE FROM business_billing_item;
DELETE FROM business_discount_rule;
DELETE FROM business_exchange_rate;

DROP TABLE IF EXISTS business_credit_ledger_entry;
DROP TABLE IF EXISTS business_plan_version_limit;
DROP TABLE IF EXISTS business_plan_version;
DROP TABLE IF EXISTS business_plan_snapshot;
DROP TABLE IF EXISTS business_plan;
DROP TABLE IF EXISTS business_model_overlay;
DROP TABLE IF EXISTS business_model_channel;

ALTER TABLE business_order
    CHANGE COLUMN plan_version_id plan_snapshot_id VARCHAR(12) NOT NULL;
ALTER TABLE business_subscription
    CHANGE COLUMN plan_version_id plan_snapshot_id VARCHAR(12) NOT NULL;
ALTER TABLE business_credit_lot
    ADD COLUMN plan_snapshot_id VARCHAR(12),
    ADD INDEX ix_credit_lot_plan_snapshot (plan_snapshot_id);

UPDATE business_organization_member_quota SET used_credits = 0;
UPDATE business_organization_policy SET allowed_model_ids = NULL;
```

- [ ] **Step 5: 重建账本、快照与目标表**

完整重建账本：

```sql
CREATE TABLE business_credit_ledger_entry (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  lot_id VARCHAR(12),
  owner_type VARCHAR(16) NOT NULL CHECK (owner_type IN ('account','organization')),
  owner_id VARCHAR(12) NOT NULL,
  entry_type VARCHAR(16) NOT NULL CHECK (entry_type IN ('grant','consume','refund','expire','adjust','transfer','reverse')),
  delta DECIMAL(20,4) NOT NULL,
  balance_after DECIMAL(20,4) NOT NULL,
  ref_type VARCHAR(32) NOT NULL, ref_id VARCHAR(64) NOT NULL,
  rate_version INT NOT NULL CHECK (rate_version >= 1),
  transfer_group_id VARCHAR(12), merge_group_id VARCHAR(12),
  idempotency_key VARCHAR(128) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_ledger_idempotency (idempotency_key)
) ENGINE=InnoDB;

CREATE TRIGGER ledger_no_update BEFORE UPDATE ON business_credit_ledger_entry
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'business_credit_ledger_entry is append-only';
CREATE TRIGGER ledger_no_delete BEFORE DELETE ON business_credit_ledger_entry
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'business_credit_ledger_entry is append-only';
```

创建 `business_model_channel`、`business_model_overlay`、`business_plan`、`business_plan_snapshot`，字段以设计文档 §7 为准。`business_model_overlay.default_window_ratio` 使用 `CHECK (default_window_ratio BETWEEN 0.30 AND 0.90)`；`business_plan.currency` 固定 `CNY`，并增加约束：个人/体验套餐 `seat_count IS NULL`，组织套餐 `seat_count > 0`。快照触发器：

```sql
CREATE TRIGGER plan_snapshot_no_update BEFORE UPDATE ON business_plan_snapshot
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'business_plan_snapshot is immutable';
CREATE TRIGGER plan_snapshot_no_delete BEFORE DELETE ON business_plan_snapshot
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'business_plan_snapshot is immutable';
```

不插入体验套餐。追加重置审计：

```sql
INSERT INTO system_audit_event
  (id, actor_type, actor_id, action, subject_type, subject_id, outcome, metadata)
VALUES
  ('auditrst0001', 'system', 'commercial-reset', 'commercial.domain.reset',
   'system', 'commercial-domain', 'success', JSON_OBJECT('migration', 5));
```

- [ ] **Step 6: 增加显式重置命令**

`Makefile` 加入 `.PHONY`，命令只校验、不自动生成确认值：

```makefile
cloud-commercial-reset:
	@test "$(UWORK_COMMERCIAL_RESET_CONFIRM)" = "$(CLOUD_DB)" || { echo "须由调用者设置 UWORK_COMMERCIAL_RESET_CONFIRM=$(CLOUD_DB)"; exit 2; }
	UWORK_COMMERCIAL_RESET_CONFIRM=$(CLOUD_DB) scripts/dev/mysql.sh commercial-reset $(CLOUD_DB)
```

`mysql.sh` 增加 `commercial-reset` 用法与分支：拒绝 `uwork_poc_*`，dev 库同时要求 `UWORK_DEV_DB_CONFIRM=uwork`，再调用 `repair_failed=True` 的授权迁移。

- [ ] **Step 7: 更新 CloudSchemaIT**

断言迁移版本 1..6、旧版本表不存在、快照表含非空 `code`、订单/订阅/积分批次含 `plan_snapshot_id`、触发器总数为 4、唯一 active trial 索引与行为、净库无体验套餐、表集以 V1＋V5 合并结果计算。

- [ ] **Step 8: 跑绿**

Run: `cd uwork-client/backend && uv run pytest tests/test_commercial_domain_reset.py -q`
Run: `make cloud-db-reset && cd uwork-server && mvn -q test -Dtest=CloudSchemaIT -Dgroups=it -Dsurefire.exclude.it=`
Expected: 未授权不清数据、授权后结构正确、触发器与净库口径通过。

- [ ] **Step 9: 提交（用户授权后）**

`git commit -m "feat(server): 增加显式守卫的商业化域重建迁移"`

---

### Task 3：套餐当前配置、快照核心与体验发放

**Files:**
- Modify: `uwork-server/src/main/java/com/uwork/server/plan/PlanRepository.java`
- Create: `uwork-server/src/main/java/com/uwork/server/plan/PlanSnapshotService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/plan/PlanAdminService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/plan/PlanAdminController.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/plan/PublicPlansController.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/plan/TrialGrantService.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/PlanAdminIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/PublicPlansIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/TrialGrantIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/plan/PlanSnapshotServiceTest.java`

**Interfaces:**
- Produces: `PlanRow` 当前商品配置。
- Produces: `PlanSnapshotService.snapshotForOrder(String planId, Integer expectedConfigVersion)`。
- Produces: `PlanSnapshotService.snapshotCurrent(String planId)`。
- Produces: `PlanAdminService.create(JsonNode body)`、`update(String planId, JsonNode body)`。
- Produces: `TrialGrantService.grantForAccount` 使用当前 active 体验套餐并生成快照。
- Consumes: Task 2 的 V5 结构。

- [ ] **Step 1: 重写套餐 IT 的失败用例**

```java
@Test
void createPlanStoresCommercialFieldsWithoutVersionOrLimits() throws Exception {
    mvc.perform(post("/api/v1/admin/plans")
            .header("Authorization", ItAccounts.bearer(operatorToken))
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"name\":\"个人月付\",\"audience\":\"personal\","
                + "\"price\":29.9,\"billing_cycle\":\"monthly\","
                + "\"credits_included\":3000,\"bonus_credits\":300,"
                + "\"validity_days\":365,\"status\":\"disabled\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.config_version").value(1))
        .andExpect(jsonPath("$.versions").doesNotExist())
        .andExpect(jsonPath("$.limits").doesNotExist());
}

@Test
void staleConfigVersionReturnsConflict() throws Exception {
    String planId = createPlan("personal");
    mvc.perform(patch("/api/v1/admin/plans/" + planId)
            .header("Authorization", ItAccounts.bearer(operatorToken))
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"expected_config_version\":0,\"price\":39.9}"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.code").value("PLAN_CONFIG_CHANGED"));
}
```

- [ ] **Step 2: 跑红**

Run: `make cloud-db-reset && cd uwork-server && mvn -q test -Dtest='PlanAdminIT,PublicPlansIT,TrialGrantIT' -Dgroups=it -Dsurefire.exclude.it=`
Expected: 新字段不存在、旧 versions 仍出现、体验发放仍查询旧表。

- [ ] **Step 3: 实现当前套餐仓储**

`PlanRow`：

```java
public record PlanRow(
        String id,
        String code,
        String name,
        String audience,
        String status,
        java.math.BigDecimal price,
        String currency,
        String billingCycle,
        java.math.BigDecimal creditsIncluded,
        java.math.BigDecimal bonusCredits,
        Integer validityDays,
        Integer seatCount,
        int configVersion,
        java.sql.Timestamp createdAt,
        java.sql.Timestamp updatedAt) {}
```

`PlanRepository.update` 使用 `WHERE id = ? AND config_version = ?`；成功时递增 `config_version`。`seat_count` 仅组织套餐允许非空，币种固定 `CNY`。

- [ ] **Step 4: 实现快照服务**

```java
public PlanSnapshotRow snapshotForOrder(String planId, Integer expectedConfigVersion) {
    return tx.execute(status -> {
        PlanRow plan = plans.lockById(planId)
            .orElseThrow(() -> new ApiException(
                ApiError.ORDER_INVALID_STATE, HttpStatus.NOT_FOUND, "套餐不存在"));
        if (!"active".equals(plan.status())) {
            throw new ApiException(
                ApiError.ORDER_INVALID_STATE, HttpStatus.CONFLICT, "套餐已下架");
        }
        if (expectedConfigVersion == null
                || expectedConfigVersion != plan.configVersion()) {
            throw new ApiException(
                ApiError.PLAN_CONFIG_CHANGED, HttpStatus.CONFLICT, "套餐配置已变更");
        }
        return plans.insertSnapshot(ShortId.next(), plan);
    });
}
```

`snapshotCurrent` 不校验客户端版本，但仍锁定当前 active 套餐并生成快照。

- [ ] **Step 5: 改管理接口与公开套餐**

`POST /plans` 接收名称、受众与商品要素；`code` 自动生成。`PATCH /plans/{id}` 接收 `expected_config_version`。删除 versions/publish/retire 路由。激活体验套餐时若已有 active 体验套餐，返回 `ORDER_INVALID_STATE` 409。

`PublicPlansController` 返回当前 active 套餐平铺字段与 `config_version`，不再返回 `versions`。

- [ ] **Step 6: 改体验发放**

`TrialGrantService` 调用 `snapshotCurrent`，积分批次与订阅写 `plan_snapshot_id`；无 active 体验套餐时不发放、不报错。净库无种子。

- [ ] **Step 7: 跑绿**

Run: `cd uwork-server && mvn -q test -Dtest=PlanSnapshotServiceTest`
Run: `cd uwork-server && mvn -q test -Dtest='PlanAdminIT,PublicPlansIT,TrialGrantIT' -Dgroups=it -Dsurefire.exclude.it=`
Expected: 当前配置、冲突、公开套餐、体验快照通过。

- [ ] **Step 8: 提交（用户授权后）**

`git commit -m "feat(server): 套餐改为当前配置与订单快照"`

---

### Task 4：订单、履约、续费、组织与规则链路切换快照

**Files:**
- Modify: `uwork-server/src/main/java/com/uwork/server/billing/OrderController.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/billing/OrderService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/billing/FulfillmentService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/billing/RenewalRetryJob.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/billing/MeBillingController.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/billing/RulesResolver.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/billing/RoundService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/AdmissionService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/organization/OrganizationService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/organization/OrganizationProvisioning.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/organization/OrgAccess.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/admin/OrgMigrationService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/admin/OrganizationAdminController.java`
- Modify: `uwork-client/backend/tests/test_e2e_l1b.py`
- Test: `uwork-server/src/test/java/com/uwork/server/it/OrderIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/FulfillmentIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/RenewalRetryIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/PaymentCallbackIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/PersonalOrderIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/PersonalSubscriptionIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/TrialConversionIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/OrgProvisioningIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/AdminOrgIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/L8PolicyChainIT.java`

**Interfaces:**
- Produces: `OrderService.createOrder(SessionPrincipal principal, String planId, Integer expectedConfigVersion, String organizationName, String creditCode)`。
- Produces: `FulfillmentService` 读取快照并在续费成功后更新订阅快照。
- Produces: `MeBillingController.subscription` 返回 `plan_snapshot_id`，余额批次返回 `plan_snapshot_id`。
- Produces: `RulesResolver` 删除套餐限额；个人并发固定平台默认，组织并发以快照席位为基础、组织策略只可收窄。
- Consumes: Task 3 的 `PlanSnapshotService`。

- [ ] **Step 1: 写失败订单 IT**

```java
@Test
void orderUsesCurrentPlanSnapshotAndRejectsStaleConfig() throws Exception {
    String planId = createActivePlan(29.9, 3000);
    mvc.perform(post("/api/v1/orders")
            .header("Authorization", ItAccounts.bearer(accountToken))
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"plan_id\":\"" + planId + "\","
                + "\"config_version\":1}"))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.plan_snapshot_id").isNotEmpty());

    updatePlanPrice(planId, 39.9);
    mvc.perform(post("/api/v1/orders")
            .header("Authorization", ItAccounts.bearer(accountToken))
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"plan_id\":\"" + planId + "\","
                + "\"config_version\":1}"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.code").value("PLAN_CONFIG_CHANGED"));
}
```

- [ ] **Step 2: 跑红**

Run: `make cloud-db-reset && cd uwork-server && mvn -q test -Dtest=OrderIT -Dgroups=it -Dsurefire.exclude.it=`
Expected: 请求仍读取 `plan_version_id`，新字段被忽略。

- [ ] **Step 3: 改下单入口与事务**

`OrderController` 读取 `plan_id/config_version/organization_name/credit_code`，不读取 `seats/channel`。`OrderService.createOrder` 在订单事务内调用 `snapshotForOrder`，订单金额、币种、快照和 `purchase_context` 来自同一配置。业务键加入 `plan_id + config_version`。

- [ ] **Step 4: 改履约与批次**

`FulfillmentService` 查询 `business_plan_snapshot`；积分批次写 `plan_snapshot_id`。续费成功时同时更新订阅 `plan_snapshot_id`、周期和 revision；升级切换快照；旧批次不回收。

- [ ] **Step 5: 改续费与升级计价**

`RenewalRetryJob` 锁订阅后读取当前套餐；disabled 时不建单，标记 `past_due` 并通知手动选择在售套餐；active 时生成新快照。升级差价使用新订单快照价格与当前订阅快照价格，剩余天数按既有 M-8 在回调时点复算。

- [ ] **Step 6: 改组织代开与席位**

`OrganizationAdminController` 代开请求改为 `plan_id`；`OrganizationService.grantTransitionPlan` 生成快照。`OrgAccess.effectiveSeats`、`OrgMigrationService.dashboard`、`OrganizationService.subscriptionDetail` 改读快照席位并返回 `plan_snapshot_id`。

- [ ] **Step 7: 改规则解析与模型许可**

删除 `RulesResolver.requirePlanModelAllowed`、`planLimitsForAccount`、`allowedModelsJson` 与套餐限额 SQL；删除 `RoundService`、`AdmissionService` 的调用。个人并发返回平台默认 2；组织并发从快照席位读取，再由组织策略收窄。模型上架强制留到 Task 6。

- [ ] **Step 8: 处理未知合法支付回调**

`OrderService.handlePaymentCallback` 查不到订单时写入 `payment.callback_unknown` 审计并正常返回，不触发履约；`PaymentCallbackController` 返回渠道 ack。验签失败仍拒绝。

- [ ] **Step 9: 更新全部旧套餐测试夹具**

将 `business_plan_version/plan_version_id/limits` 的清理、插入、查询与断言改为当前套餐/快照；删除 `seats` 下单参数，组织不同席位改用不同套餐。覆盖 `ItAccounts`、`InvitationIT`、`GatewayProxyIT`、`PolicyIT`、`PreferenceIT`、`QuotaIT`、`OrgMigrationIT`、`OrganizationIT`、`OrgMigrationFlowIT`、`OrgSpaceIT`、`MonthlyReportIT`、`MemberQuotaGuardIT`、`MemberIT`、`InvitedRegisterIT`、`RoundIT`、`L5CloudIT`、`GuardIT`、`BillingAcceptanceIT`、`AnthropicGatewayIT`。

`test_e2e_l1b.py` 删除版本创建/发布，直接创建或使用当前 active 体验套餐。

- [ ] **Step 10: 跑绿**

Run: `cd uwork-server && mvn -q test -Dtest='OrderIT,FulfillmentIT,RenewalRetryIT,PaymentCallbackIT,PersonalOrderIT,PersonalSubscriptionIT,TrialConversionIT,OrgProvisioningIT,AdminOrgIT,L8PolicyChainIT' -Dgroups=it -Dsurefire.exclude.it=`
Expected: 首购、续费、升级、体验、代开、固定席位、规则链、未知回调通过。

- [ ] **Step 11: 提交（用户授权后）**

`git commit -m "refactor(server): 购买与权益链路全面改用套餐快照"`

---

## Phase 2：模型渠道与模型配置后端

### Task 5：供应商适配器、单请求候选快照与简化渠道接口

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/ChannelAdapterDefinition.java`
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/ChannelRuntimeConfig.java`
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/ChannelAdapterService.java`
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/ChannelPreflightService.java`
- Modify: `uwork-server/src/main/resources/db/channel_param_mapping_seeds.json`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/ChannelPresetService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/dto/ChannelPresetView.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/ChannelRepository.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/ChannelAdminService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/dto/ChannelCreateRequest.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/dto/ChannelPatchRequest.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/dto/ChannelResponse.java`
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/dto/ChannelPreflightRequest.java`
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/dto/ChannelModelPatchRequest.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/AdminControllers.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/ChannelModelController.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/ChannelModelSyncService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/ChannelProbeService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/ChannelRouter.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/GatewayCodec.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/GatewayController.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/AdmissionService.java`
- Test: `uwork-server/src/test/java/com/uwork/server/gateway/ChannelAdapterServiceTest.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/ChannelAdminIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/ChannelModelSyncIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/support/GatewayProvision.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/GatewayProxyIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/MeteringIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/GatewayRecoveryIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/FailoverIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/AnthropicGatewayIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/AdminGuardIT.java`

**Interfaces:**
- Produces: `ChannelAdapterService.find/list/resolve/resolveCustom`。
- Produces: `ChannelRuntimeConfig(String baseUrl, String protocol, int maxRetries, int timeoutMs, ParamMapping paramMapping)`。
- Produces: `ChannelResponse` 含 `id/name/provider/provider_label/status/api_key_configured/model_count/custom_base_url/custom_protocol/model_catalog/last_probe_*/updated_at`。
- Produces: `ChannelRouter.route(String modelId, String requiredProtocol)` 过滤启用、协议一致且有供应商成本价的渠道，随机一次。
- Produces: `AdmissionService.admit(String token, String replyId, String requestId, String model, String digest, boolean stream, List<ChannelRouter.Candidate> candidates)` 使用同一候选快照。
- Produces: `GatewayCodec.encodeUpstream(GatewayChatRequest request, ParamMapping paramMapping, String upstreamModelId)` 与 `encodeAnthropicUpstream(AnthropicMessagesRequest request, ParamMapping paramMapping, String upstreamModelId)`。

- [ ] **Step 1: 写失败单元测试**

```java
@Test
void sixPresetsResolveWithoutDatabaseTechnicalFields() {
    assertThat(adapters.find("deepseek").orElseThrow().baseUrl())
        .isEqualTo("https://api.deepseek.com/v1");
    assertThat(adapters.find("minimax").orElseThrow().protocol()).isEqualTo("openai");
    assertThat(adapters.list()).hasSize(6);
}

@Test
void customChannelUsesUniformDefaults() {
    ChannelRuntimeConfig config = adapters.resolveCustom(
        "https://upstream.invalid/v1", ParamMapping.ANTHROPIC);
    assertThat(config.protocol()).isEqualTo("anthropic");
    assertThat(config.maxRetries()).isEqualTo(1);
    assertThat(config.timeoutMs()).isEqualTo(120_000);
}
```

- [ ] **Step 2: 跑红**

Run: `cd uwork-server && mvn -q test -Dtest=ChannelAdapterServiceTest`
Expected: 类不存在，编译失败。

- [ ] **Step 3: 实现适配器与运行时解析**

`channel_param_mapping_seeds.json` 每家增加 `protocol/max_retries/timeout_ms`。`ChannelPresetView` 收敛为 `provider/label/thinking`。`ChannelRow` 使用 V5 新字段。`ChannelAdminService.runtimeConfig` 对预设取适配器，对自定义取 `custom_base_url/custom_protocol` 并补默认值。

- [ ] **Step 4: 改网关编解码与单请求候选**

`GatewayCodec` 直接接收 `ParamMapping`，不再在 `GatewayController` 转 Map。`GatewayController` 只调用一次 `router.route(model, requiredProtocol)`，同一列表传给 `admission.admit` 和 `sendWithFailover`。`AdmissionService` 删除独立路由，首项与发送首项一致。

`ChannelRouter` 注入 `PriceRepository` 与 `ClockHolder`，排除缺生效供应商成本价的渠道；无候选抛 `GATEWAY_CHANNEL_UNAVAILABLE`。

- [ ] **Step 5: 简化渠道 DTO 与响应**

```java
public record ChannelCreateRequest(
        @NotBlank String name,
        @NotBlank String provider,
        @NotBlank String api_key,
        String custom_base_url,
        String custom_protocol) {}

public record ChannelPatchRequest(
        String name,
        String api_key,
        String custom_base_url,
        String custom_protocol,
        String status) {}
```

`ChannelResponse` 保留非敏感模型目录和自定义连接信息；`base_url/priority/weight/retry_policy/param_mapping` 不再返回。

- [ ] **Step 6: 实现预检、模型编辑与探活持久化**

`ChannelPreflightService` 复用安全请求构造；`create` 落库前再次预检。`PATCH /channels/{id}/models/{model_id}` 只接收 `upstream_model_id`；平台 ID 不在请求中出现。探活写 `last_probe_*`。

- [ ] **Step 7: 重写渠道 IT**

覆盖：预设创建只含名称/供应商/密钥；直接创建无效连接不落库；自定义地址/协议；响应含模型目录但不含技术字段；上游 ID 编辑；平台 ID 不可修改；探活持久化；多渠道单请求候选一致；混合协议与成本价过滤。

- [ ] **Step 8: 跑绿**

Run: `cd uwork-server && mvn -q test -Dtest=ChannelAdapterServiceTest`
Run: `cd uwork-server && mvn -q test -Dtest='ChannelAdminIT,ChannelModelSyncIT,GatewayProxyIT,MeteringIT,GatewayRecoveryIT,FailoverIT,AnthropicGatewayIT,AdminGuardIT' -Dgroups=it -Dsurefire.exclude.it=`
Expected: 渠道、网关、成本价过滤与候选一致性通过。

- [ ] **Step 9: 提交（用户授权后）**

`git commit -m "refactor(server): 供应商适配器与单请求候选快照"`

---

### Task 6：模型适配元数据、状态推导、成本价与运行时可用性

**Files:**
- Create: `uwork-server/src/main/resources/db/model_adapter_seeds.json`
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/ModelAdapterMetadata.java`
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/ModelAdapterService.java`
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/dto/AdminModelView.java`
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/dto/ModelDefaultsRequest.java`
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/AdminModelController.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/OverlayRepository.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/OverlayAdminService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/ModelsController.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/AdminControllers.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/billing/RoundService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/AdmissionService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/GatewayController.java`
- Test: `uwork-server/src/test/java/com/uwork/server/gateway/ModelAdapterServiceTest.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/ModelAdminIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/PricingPublicIT.java`
- Delete: `uwork-server/src/test/java/com/uwork/server/it/OverlayAdminIT.java`

**Interfaces:**
- Produces: `ModelAdapterMetadata(String modelId, String label, String provider, long contextSize, List<String> supportedLevels, String defaultLevel, BigDecimal defaultWindowRatio, Map<String,Object> levelMap, boolean thinkingIneffectiveRisk)`。
- Produces: `GET /api/v1/admin/models` 返回状态、用户价格、最低费、分时价、倍率与供应商成本价。
- Produces: `PUT /api/v1/admin/models/{model_id}/defaults` 只受理三个业务字段。
- Produces: 预检 `MODEL_NOT_READY`，网关 `GATEWAY_MODEL_NOT_FOUND`。

- [ ] **Step 1: 写失败单元测试**

```java
@Test
void knownModelMetadataIsCodeOwned() {
    ModelAdapterMetadata metadata = models.metadata("deepseek-chat").orElseThrow();
    assertThat(metadata.supportedLevels()).containsExactly("off", "high", "max");
    assertThat(metadata.contextSize()).isPositive();
    assertThat(metadata.levelMap()).isNotEmpty();
}
```

- [ ] **Step 2: 写失败 IT**

```java
@Test
void listDerivesPendingAndMissingPriceStates() throws Exception {
    createChannelWithModel("deepseek", "deepseek-chat");
    mvc.perform(get("/api/v1/admin/models")
            .header("Authorization", ItAccounts.bearer(operatorToken)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].state").value("pending_config"));
}

@Test
void defaultsRejectTechnicalFields() throws Exception {
    mvc.perform(put("/api/v1/admin/models/deepseek-chat/defaults")
            .header("Authorization", ItAccounts.bearer(operatorToken))
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"is_available\":true,\"default_level\":\"high\","
                + "\"default_window_ratio\":0.7,\"level_map\":{}}"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.code").value("GATEWAY_PARAM_REJECTED"));
}
```

- [ ] **Step 3: 跑红**

Run: `make cloud-db-reset && cd uwork-server && mvn -q test -Dtest=ModelAdapterServiceTest`
Run: `cd uwork-server && mvn -q test -Dtest=ModelAdminIT -Dgroups=it -Dsurefire.exclude.it=`
Expected: 类/路由不存在，状态字段缺失。

- [ ] **Step 4: 实现模型适配元数据**

`model_adapter_seeds.json` 每家模型族包含显示名、供应商、上下文窗口、支持档位、默认档位、窗口比例、`level_map` 与已知风险。启动时校验模型 ID 唯一、档位合法、窗口比例 `0.30～0.90`。

- [ ] **Step 5: 收敛覆盖层与状态**

`OverlayRow` 只保留三个业务字段与更新时间。`AdminModelController` 用 `JsonNode` 严格拒绝额外字段。状态顺序：`disabled → pending_config → missing_metadata → missing_channel → missing_price → ready`。`missing_price` 同时覆盖用户价格和候选渠道成本价缺失。

- [ ] **Step 6: 补管理模型视图**

`AdminModelView` 增加：

- `min_charge_credits`、`rate_version`、`ratio`、`time_bands`、`upcoming_effective_from`。
- `provider_costs`：供应商、四维成本价、生效时间。
- `channel_ids`。

`ModelsController.defaultView` 对无覆盖行模型返回 `is_available=false` 与 `pending_config` 所需默认值；客户端展示分组、排序、`level_map`、风险由适配器计算。

- [ ] **Step 7: 强制模型可用性**

`RoundService.precheck` 在价格检查前调用 `ModelAdapterService.requireReady(modelId)`；`AdmissionService` 与 `GatewayController` 在新调用准入重复检查。已发出请求不中断，下一次新调用拒绝。

- [ ] **Step 8: 跑绿**

Run: `cd uwork-server && mvn -q test -Dtest=ModelAdapterServiceTest`
Run: `cd uwork-server && mvn -q test -Dtest='ModelAdminIT,PricingPublicIT' -Dgroups=it -Dsurefire.exclude.it=`
Expected: 元数据、状态、成本价、默认值、下架拒绝通过。

- [ ] **Step 9: 提交（用户授权后）**

`git commit -m "feat(server): 模型配置收敛并强制运行时可用性"`

---

## Phase 3：管理端

### Task 7：控制台 API 新增阶段，不删除旧导出

**Files:**
- Modify: `uwork-console/src/api/model.ts`
- Modify: `uwork-console/src/api/plan.ts`
- Modify: `uwork-console/src/api/organization.ts`
- Test: `uwork-console/src/api/__tests__/http.test.ts`

**Interfaces:**
- Produces: 新 `Channel/AdminModel/Plan/PublicPlan/CreateOrderInput` 类型与 API 函数。
- Keeps: 旧类型与函数暂时保留，待 Task 9/10 消费者迁移后删除。
- Produces: `Channel` 含 `model_catalog/custom_base_url/custom_protocol/last_probe_latency_ms`。

- [ ] **Step 1: 写失败 API 类型测试**

```ts
it('渠道编辑响应包含非敏感模型目录', () => {
  const channel: Channel = {
    id: 'ch1', name: 'DeepSeek', provider: 'deepseek', provider_label: 'DeepSeek',
    status: 'active', api_key_configured: true, model_count: 1,
    custom_base_url: null, custom_protocol: null,
    model_catalog: [{model_id: 'deepseek-chat', upstream_model_id: 'deepseek-chat'}],
    last_probe_at: null, last_probe_ok: null, last_probe_http_status: null,
    last_probe_latency_ms: null, updated_at: null,
  };
  expect(channel.model_catalog).toHaveLength(1);
});
```

- [ ] **Step 2: 跑红**

Run: `cd uwork-console && pnpm exec vitest run src/api/__tests__/http.test.ts`
Expected: `Channel` 缺字段，新函数不存在。

- [ ] **Step 3: 新增类型与函数**

```ts
export interface AdminModel {
  model_id: string;
  label: string;
  provider: string;
  context_size: number | null;
  supported_levels: string[];
  state: 'ready' | 'pending_config' | 'missing_metadata' | 'missing_channel' | 'missing_price' | 'disabled';
  is_available: boolean;
  default_level: string;
  default_window_ratio: number;
  min_charge_credits: number | null;
  rate_version: number | null;
  ratio: number | null;
  input_credits_per_ktok: number | null;
  output_credits_per_ktok: number | null;
  cache_read_credits_per_ktok: number | null;
  cache_write_credits_per_ktok: number | null;
  upcoming_effective_from: string | null;
  time_bands: TimeBand[];
  provider_costs: ProviderCost[];
  channel_ids: string[];
}
```

```ts
export interface Plan {
  plan_id: string;
  name: string;
  audience: 'personal' | 'organization' | 'trial';
  status: 'active' | 'disabled';
  price: number;
  currency: 'CNY';
  billing_cycle: 'one_time' | 'monthly' | 'yearly';
  credits_included: number;
  bonus_credits: number;
  validity_days: number | null;
  seat_count: number | null;
  config_version: number;
}
```

新增 `preflightChannel/listAdminModels/updateModelDefaults/createPlan/updatePlan` 等函数；旧函数保留。

- [ ] **Step 4: 跑绿**

Run: `cd uwork-console && pnpm typecheck && pnpm exec vitest run src/api/__tests__/http.test.ts`
Expected: 新旧消费者共存，类型检查通过。

- [ ] **Step 5: 提交（用户授权后）**

`git commit -m "feat(console): 新增商业化域 API 类型"`

---

### Task 8：模型渠道卡片页与三步抽屉

**Files:**
- Modify: `uwork-console/src/domains/platform/model/ChannelsPage.tsx`
- Create: `uwork-console/src/domains/platform/model/ChannelSetupDrawer.tsx`
- Create: `uwork-console/src/domains/platform/model/ProviderCards.tsx`
- Create: `uwork-console/src/domains/platform/model/ChannelConnectionForm.tsx`
- Modify: `uwork-console/src/domains/platform/model/ModelPicker.tsx`
- Delete: `uwork-console/src/domains/platform/model/ChannelDrawer.tsx`
- Delete: `uwork-console/src/domains/platform/model/ParamMappingFields.tsx`
- Test: `uwork-console/src/domains/platform/model/__tests__/ModelPages.test.tsx`

**Interfaces:**
- Produces: `ChannelSetupDrawer({open, channel, onClose, onSaved})`。
- Produces: `ProviderCards({value, onChange})`、`ChannelConnectionForm({provider, onPreflight, onCreate})`。
- Produces: `ModelPicker` 支持“新增平台模型/关联已有平台模型”。

- [ ] **Step 1: 写失败组件测试**

```tsx
it('预设渠道新建只填名称和密钥，提交体不含技术字段', async () => {
  const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
    if (String(url).includes('/channel-presets')) {
      return jsonResponse(200, [{provider: 'deepseek', label: 'DeepSeek', thinking: '按模型适配'}]);
    }
    if (String(url).includes('/preflight')) {
      return jsonResponse(200, {ok: true, http_status: 200, latency_ms: 20, checked_at: 'now'});
    }
    if (init?.method === 'POST') {
      createBody = JSON.parse(String(init.body));
      return jsonResponse(200, channelFixture({model_catalog: []}));
    }
    return jsonResponse(200, []);
  });
  vi.stubGlobal('fetch', fetchMock);
  renderPage(<ChannelsPage />);
  await userEvent.click(screen.getByRole('button', {name: '新建模型渠道'}));
  await userEvent.click(await screen.findByText('DeepSeek'));
  await userEvent.click(screen.getByRole('button', {name: '下一步'}));
  await userEvent.type(screen.getByLabelText('渠道名称'), 'DeepSeek 生产');
  await userEvent.type(screen.getByLabelText('API 密钥'), 'sk-create-only');
  await userEvent.click(screen.getByRole('button', {name: '测试连接'}));
  await userEvent.click(screen.getByRole('button', {name: '创建并添加模型'}));
  expect(createBody).toEqual({name: 'DeepSeek 生产', provider: 'deepseek', api_key: 'sk-create-only'});
  expect(document.querySelector('textarea')).toBeNull();
});
```

- [ ] **Step 2: 跑红**

Run: `cd uwork-console && pnpm exec vitest run src/domains/platform/model/__tests__/ModelPages.test.tsx`
Expected: 仍是 Modal 创建，存在技术字段或策略 Tab。

- [ ] **Step 3: 实现卡片与三步抽屉**

`ChannelsPage` 用 `Card` 网格。`ChannelSetupDrawer` 使用 `Steps`：`provider → connection → models`。`ProviderCards` 只显示供应商卡片；`ChannelConnectionForm` 对预设只显示名称/密钥，对自定义增加供应商标识、地址与协议。供应商标识用于成本价归属，占位示例 `company-private`。

- [ ] **Step 4: 实现模型关联与编辑**

`ModelPicker` 每个候选提供“新增平台模型”或“关联已有平台模型”；新增时允许创建前修改平台 ID，创建后只读。编辑抽屉顶部显示 `custom_base_url/custom_protocol` 摘要与模型目录，支持密钥轮换、探活、启停、上游 ID 编辑和移除。

- [ ] **Step 5: 重写测试块**

删除旧 `ChannelDrawer/ParamMappingFields` 用例，新增自定义渠道、预检失败、直接创建复检、中途关闭保留渠道、模型关联、上游 ID 编辑、密钥不回显和响应模型目录测试。

- [ ] **Step 6: 跑绿与构建**

Run: `cd uwork-console && pnpm typecheck && pnpm exec vitest run src/domains/platform/model/__tests__/ModelPages.test.tsx && pnpm build`
Expected: 卡片、三步流程、编辑数据、无技术字段通过。

- [ ] **Step 7: 提交（用户授权后）**

`git commit -m "feat(console): 模型渠道改为卡片与三步抽屉"`

---

### Task 9：模型配置列表与单抽屉

**Files:**
- Create: `uwork-console/src/domains/platform/model/ModelsPage.tsx`
- Create: `uwork-console/src/domains/platform/model/ModelConfigDrawer.tsx`
- Create: `uwork-console/src/domains/platform/model/ModelPriceForm.tsx`
- Create: `uwork-console/src/domains/platform/model/ProviderCostForm.tsx`
- Modify: `uwork-console/src/App.tsx`
- Modify: `uwork-console/src/api/model.ts`
- Delete: `uwork-console/src/domains/platform/model/OverlayPage.tsx`
- Delete: `uwork-console/src/domains/platform/model/PricesPage.tsx`
- Delete: `uwork-console/src/domains/platform/model/TimeBandsPage.tsx`
- Test: `uwork-console/src/domains/platform/model/__tests__/ModelPages.test.tsx`
- Test: `uwork-console/src/__tests__/routing.test.tsx`

**Interfaces:**
- Produces: `/ops/models` 路由。
- Produces: `ModelsPage`、`ModelConfigDrawer`、`ModelPriceForm`、`ProviderCostForm`。
- Removes: 旧模型路由与旧 API 导出。

- [ ] **Step 1: 写失败组件与路由测试**

```tsx
it('模型列表显示推导状态，抽屉只暴露业务默认值', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, [adminModelFixture({state: 'pending_config'})])));
  renderPage(<ModelsPage />);
  expect(await screen.findByText('待配置')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', {name: '配置'}));
  expect(screen.getByLabelText('上架状态')).toBeInTheDocument();
  expect(screen.getByLabelText('默认思考档')).toBeInTheDocument();
  expect(screen.getByLabelText('默认窗口比例')).toBeInTheDocument();
  expect(screen.queryByLabelText('level_map')).not.toBeInTheDocument();
});
```

路由测试复用现有 `renderApp` helper，写入 ops 令牌与 QueryClient，断言旧路径不再注册。

- [ ] **Step 2: 跑红**

Run: `cd uwork-console && pnpm exec vitest run src/domains/platform/model/__tests__/ModelPages.test.tsx src/__tests__/routing.test.tsx`
Expected: `ModelsPage` 不存在，旧路由仍存在。

- [ ] **Step 3: 实现模型列表**

列固定为模型、状态、默认思考、默认窗口、当前价格摘要、可路由渠道、操作。状态使用文字＋颜色。

- [ ] **Step 4: 实现配置抽屉**

`ModelConfigDrawer` 包含只读适配元数据、上架开关、默认思考档、`30～90` 窗口滑杆、用户价格、最低计费、分时价和默认收起的供应商成本价。倍率只读；下架、用户价格和成本价变更走影响确认。

- [ ] **Step 5: 切换路由并清理旧页面**

`App.tsx` 懒加载 `ModelsPage`，删除三个旧路由；`model.ts` 删除 `publishOverlay/getPricingConfig/putPricingConfig` 等旧管理函数；删除旧页面与测试 import。

- [ ] **Step 6: 跑绿与构建**

Run: `cd uwork-console && pnpm typecheck && pnpm exec vitest run src/domains/platform/model/__tests__/ModelPages.test.tsx src/__tests__/routing.test.tsx && pnpm build`
Expected: 模型状态、默认值、用户价格、成本价、路由通过。

- [ ] **Step 7: 提交（用户授权后）**

`git commit -m "feat(console): 模型配置收敛为单抽屉"`

---

### Task 10：无版本化套餐、固定席位与企业购买适配

**Files:**
- Modify: `uwork-console/src/domains/platform/plan/PlansPage.tsx`
- Create: `uwork-console/src/domains/platform/plan/PlanDrawer.tsx`
- Create: `uwork-console/src/domains/platform/plan/PlanCard.tsx`
- Modify: `uwork-console/src/domains/enterprise/workspace/WorkspacePage.tsx`
- Modify: `uwork-console/src/domains/enterprise/plan/OrgPlanPage.tsx`
- Modify: `uwork-console/src/api/plan.ts`
- Modify: `uwork-console/src/api/organization.ts`
- Delete: `uwork-console/src/domains/platform/plan/PlanVersionDiff.tsx`
- Delete: `uwork-console/src/domains/platform/plan/TrialPlanPage.tsx`
- Test: `uwork-console/src/domains/platform/plan/__tests__/PlansPage.test.tsx`
- Test: `uwork-console/src/domains/enterprise/__tests__/EnterprisePages.test.tsx`
- Test: `uwork-console/src/__tests__/routing.test.tsx`

**Interfaces:**
- Produces: `PlanDrawer({plan, audience, open, onClose, onSaved})`。
- Produces: `WorkspacePage` 使用当前套餐 `plan_id/config_version`，保留组织名称与信用代码，不提交 `seats`。
- Produces: `OrgPlanPage` 使用固定席位套餐与快照订阅展示。
- Removes: 版本号、限额键值、独立体验套餐页。

- [ ] **Step 1: 写失败组件测试**

```tsx
it('套餐编辑不出现版本号与限额键值', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, [planFixture()])));
  renderPage(<PlansPage />);
  await userEvent.click(await screen.findByRole('button', {name: '编辑'}));
  expect(screen.getByLabelText('套餐名称')).toBeInTheDocument();
  expect(screen.getByLabelText('价格')).toBeInTheDocument();
  expect(screen.getByLabelText('包含积分')).toBeInTheDocument();
  expect(screen.queryByLabelText('版本号')).not.toBeInTheDocument();
  expect(screen.queryByText(/limit_key/)).not.toBeInTheDocument();
});
```

- [ ] **Step 2: 跑红**

Run: `cd uwork-console && pnpm exec vitest run src/domains/platform/plan/__tests__/PlansPage.test.tsx`
Expected: 仍显示版本、限额和独立体验页入口。

- [ ] **Step 3: 实现套餐卡片与抽屉**

`PlansPage` 使用卡片与个人/组织/体验筛选。`PlanDrawer` 只配置商品要素；仅组织套餐显示固定席位；体验套餐隐藏价格、周期、赠送、席位。保存携带 `expected_config_version`，409 时刷新。

- [ ] **Step 4: 适配 WorkspacePage**

删除 `versions/planVersionId/seats` 状态，改为当前套餐 `planId/configVersion`。步骤文案改为“选择组织套餐”。下单载荷：

```ts
createOrder({
  plan_id: planId,
  config_version: configVersion,
  organization_name: orgName.trim(),
  credit_code: creditCode.trim() || undefined,
});
```

不同席位通过不同套餐卡片选择。

- [ ] **Step 5: 适配 OrgPlanPage 并清理旧页面**

`OrgPlanPage` 当前订阅显示 `plan_snapshot_id`，续费/升级使用当前在售套餐的 `plan_id/config_version`。删除 `PlanVersionDiff/TrialPlanPage` 与旧 API 函数，路由删除 `/ops/plan/trial`。

- [ ] **Step 6: 跑绿与构建**

Run: `cd uwork-console && pnpm typecheck && pnpm exec vitest run src/domains/platform/plan/__tests__/PlansPage.test.tsx src/domains/enterprise/__tests__/EnterprisePages.test.tsx src/__tests__/routing.test.tsx && pnpm build`
Expected: 套餐、固定席位、组织首购、续费、路由通过。

- [ ] **Step 7: 提交（用户授权后）**

`git commit -m "feat(console): 套餐改为无版本化固定席位卡片"`

---

## Phase 4：客户端购买链路

### Task 11：客户端公开套餐、下单、订阅与积分归因切换

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/api.ts`
- Modify: `uwork-client/frontend/src/preload/index.ts`
- Modify: `uwork-client/frontend/src/main/billing.ts`
- Modify: `uwork-client/frontend/src/renderer/src/components/PlansSection.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/PlanPurchaseFlow.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/MySubscriptionCard.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/billingUsage.ts`
- Modify: `uwork-client/frontend/src/renderer/src/subscription.ts`
- Modify: `uwork-client/frontend/src/renderer/src/pages/Billing.tsx`
- Modify: `uwork-client/frontend/preview/main.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/PlansSection.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/PlanPurchaseFlow.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/MySubscriptionCard.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/PlansPurchase.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/UsagePopover.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/pages/__tests__/MySubscription.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/billingUsage.test.ts`

**Interfaces:**
- Produces: `PublicPlanView` 当前套餐平铺类型，`price: number`。
- Produces: `CreateOrderInput {plan_id: string; config_version: number}`。
- Produces: `PlanPurchaseFlowProps {planId: string; configVersion: number; label: string; title?: string; description?: ReactNode; disabled?: boolean; block?: boolean}`。
- Produces: 409 `PLAN_CONFIG_CHANGED` 刷新套餐并提示重新确认。
- Produces: `billingUsage` 统计所有 `plan_snapshot_id` 非空的有效批次，不只当前订阅快照。

- [ ] **Step 1: 改失败购买测试**

```tsx
it('下单提交当前套餐与配置版本', async () => {
  const createOrder = vi.fn().mockResolvedValue({status: 201, body: order});
  renderFlow(createOrder, vi.fn(), {planId: 'pln1', configVersion: 3});
  await userEvent.click(screen.getByRole('button', {name: '购买套餐'}));
  await userEvent.click(screen.getByRole('button', {name: /确\s*认\s*下\s*单/}));
  await waitFor(() => expect(createOrder).toHaveBeenCalledWith({
    plan_id: 'pln1', config_version: 3,
  }));
});
```

- [ ] **Step 2: 跑红**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/__tests__/PlanPurchaseFlow.test.tsx`
Expected: 仍提交 `plan_version_id/channel`，无 409 分支。

- [ ] **Step 3: 改 API 与 IPC 类型**

```ts
export interface PublicPlanView {
  plan_id: string;
  name: string;
  audience: 'personal' | 'organization' | 'trial' | string;
  status: 'active' | 'disabled';
  price: number;
  currency: string;
  billing_cycle: 'one_time' | 'monthly' | 'yearly' | string;
  credits_included: number;
  bonus_credits: number;
  validity_days: number | null;
  seat_count: number | null;
  config_version: number;
}
```

`preload/index.ts`、`main/billing.ts` 同步移除 `channel/seats`。

- [ ] **Step 4: 改套餐卡与购买流程**

`PlansSection` 直接过滤当前个人套餐，不再展开 versions。`PlanPurchaseFlow` 提交 `{plan_id, config_version}`；409 时显示“套餐配置已变更，请刷新后重试”并失效化 `billing-plans`。

- [ ] **Step 5: 改订阅与积分归因**

`MySubscriptionCard` 使用当前公开套餐做升级/续订/重购，当前订阅自身读 `plan_snapshot_id`。`billingUsage`：

```ts
const planLots = lots.filter((lot) => lot.plan_snapshot_id != null);
```

`Billing.tsx` 购买须知删除“确认套餐版本”，改为“确认套餐与价格”。

- [ ] **Step 6: 补 preview 夹具**

preview 提供当前个人/组织套餐、含 `plan_snapshot_id` 的余额批次、当前订阅和可轮询订单，确保浏览器购买走查可复现。

- [ ] **Step 7: 跑绿**

Run: `cd uwork-client/frontend && pnpm typecheck && pnpm exec vitest run src/renderer/src/components/__tests__/PlansSection.test.tsx src/renderer/src/components/__tests__/PlanPurchaseFlow.test.tsx src/renderer/src/components/__tests__/MySubscriptionCard.test.tsx src/renderer/src/components/__tests__/PlansPurchase.test.tsx src/renderer/src/components/__tests__/UsagePopover.test.tsx src/renderer/src/pages/__tests__/MySubscription.test.tsx src/renderer/src/billingUsage.test.ts`
Expected: 当前套餐下单、冲突刷新、旧快照积分归因通过。

- [ ] **Step 8: 提交（用户授权后）**

`git commit -m "refactor(client): 购买链路改用当前套餐与快照"`

---

## Phase 5：清理与验证

### Task 12：旧契约、旧夹具与旧文案全量清理

**Files:**
- Modify: `uwork-console/src/api/model.ts`
- Modify: `uwork-console/src/api/plan.ts`
- Modify: `uwork-console/src/api/organization.ts`
- Modify: `uwork-console/src/App.tsx`
- Modify: `uwork-console/src/layout/AdminLayout.tsx`
- Modify: `uwork-console/src/__tests__/routing.test.tsx`
- Modify: `uwork-server/src/test/java/com/uwork/server/it/CloudSchemaIT.java`
- Modify: `docs/design/glossary.md`
- Modify: `docs/design/software-design.md`

**Interfaces:**
- Removes: `RetryPolicy/ParamMapping/PlanVersion/PlanLimit/PublicPlanVersion` 等旧前端导出。
- Removes: `/ops/model/overlays`、`/ops/model/prices`、`/ops/model/time-bands`、`/ops/plan/trial`。
- Removes: 旧端点权限白名单、旧套餐版本/限额/overlay 技术字段夹具。

- [ ] **Step 1: 全仓生成旧契约清单**

Run:

```bash
grep -R "plan_version_id\|business_plan_version\|limit_key\|param_mapping\|retry_policy\|level_map\|/model-overlays\|/versions/.*/publish" \
  uwork-server/src uwork-console/src uwork-client/frontend/src uwork-client/backend/tests docs/design
```

预期只保留 V1 历史迁移、设计演进说明和明确的删除记录；生产代码、当前设计、测试夹具和预览数据不得继续消费旧契约。

- [ ] **Step 2: 清理控制台旧导出与菜单**

`AdminLayout` 只保留“模型渠道、模型配置、套餐管理”。删除旧 API 函数、旧路由、旧测试 import。`routing.test.tsx` 使用现有 `renderApp` helper与 ops 令牌，断言旧路由未注册。

- [ ] **Step 3: 清理服务端旧夹具**

更新 `DualProductLineIT`、`AdminPermissionIT`、`L5CloudIT`、`BillingAcceptanceIT`、`PricingPublicIT`、`L8PolicyChainIT` 等仍发送旧渠道字段或插入旧 overlay 列的测试；端点权限采样删除旧 overlay/版本接口。

- [ ] **Step 4: 清理文档旧口径**

glossary 的“订阅”定义改为“套餐快照”；software-design 删除当前套餐版本、限额键值和 `plan_version_id` 镜像，只保留 V1 历史迁移说明。

- [ ] **Step 5: 跑清理门**

Run: `make guardrails && make client-check && make console-check && make cloud-test`
Expected: 全仓无旧契约消费，单元与组件测试通过。

- [ ] **Step 6: 提交（用户授权后）**

`git commit -m "refactor: 清理模型商业化域旧契约"`

---

### Task 13：全量 IT、浏览器走查与文档实施状态

**Files:**
- Modify: `docs/design/model-commercial-domain-redesign-2026-11.md`
- Modify: `docs/plans/model-commercial-domain-redesign-2026-11.md`
- Verify: `uwork-server`、`uwork-console`、`uwork-client/frontend`

**Interfaces:**
- Produces: 全量门禁证据。
- Produces: 三个管理页面与客户端购买链路浏览器走查记录。
- Produces: 文档状态区分为“代码已实施”和“破坏性重建已执行”。

- [x] **Step 1: 跑全量 IT**

Run: `make full-it CLOUD_DB=uwork_e2e_final`
Result: 退出码 0；最终 Surefire 累计 97 个套件、642 例，失败/错误/跳过均为 0。预修复阶段的 72 个套件、479 例基线已被最终复验替代。

- [x] **Step 2: 跑关键跨端门**

```bash
make e2e-l1
make e2e-l7
make e2e-l9
make e2e-l10
```

Result: 四项在同一 `uwork_e2e_final` 泳道执行，退出码均为 0；不再沿用预修复基线。

- [ ] **Step 3: 浏览器走查管理端**

使用隔离测试库、fake 支付渠道和本地仿真上游：

- 模型渠道：预设三步创建、自定义渠道、预检失败不落库、模型同步/关联、编辑上游 ID、探活、启停。
- 模型配置：六种状态、默认档位、`30～90` 窗口、用户价格、成本价、分时价、下架后预检/网关拒绝。
- 套餐管理：个人/组织/体验筛选、固定席位、编辑冲突、上下架、体验指标。
- 检查控制台无错误、抽屉焦点可达、状态不只靠颜色、密钥无明文。

Result: 管理 API 夹具与安全断言通过；三个认证管理页面受浏览器凭据输入边界限制仍未完成浏览器走查，保持待人工验证。

- [x] **Step 4: 浏览器走查客户端购买**

Result: 最终复验通过。真实 Electron 客户端完成登录、19.90 元下单、二维码、fake 回调、支付成功、订阅卡、`PLAN_CONFIG_CHANGED` 刷新、升级、续费与旧快照积分归因。走查发现的积分流水 React key 重复已修复并复验；剩余 AntD/Electron 开发态弃用与 CSP 提示已记录。

- [x] **Step 5: 回写实施状态**

Result: 设计文档已记录最终自动门禁、审查闭环、真实 Electron 客户端购买链路与三个认证管理页面待人工走查；明确预修复基线已被最终复验替代、破坏性重建未执行，Task 14 保持待办。

- [x] **Step 6: 提交（用户授权后）**

`git commit -m "docs(commercial): 记录模型商业化域最终验证结果"`

---

### Task 14：破坏性商业化域重建 runbook

**Files:**
- Modify: `docs/plans/model-commercial-domain-redesign-2026-11.md`
- Verify: `Makefile`、`scripts/dev/mysql.sh`、`uwork-server/src/main/resources/db/migration/V5__rebuild_commercial_domain.sql`

**Interfaces:**
- Produces: 经用户明确确认后的商业化域重建记录。
- Produces: 备份、停写、执行、验证、失败恢复的完整证据。

- [x] **Step 1: 目标库与环境双确认**

用户确认保留本机 dev 库 `uwork` 并清空整改商业化域。禁止操作 `mysql`、`information_schema`、`agentcore`、`uwork_poc_*` 和非白名单库。

- [x] **Step 2: 备份与恢复准备**

执行前生成逻辑备份 `~/.qoder/tmp/uwork-before-commercial-reset-20261126-210048.sql`，SHA-256 为 `848a7341b917f21a8af7481c0dce51a8ab063c9751c55bd8c8421090cd1c6e48`；恢复时经本机 MySQL 容器导入该文件。

- [x] **Step 3: 停写与关闭未决支付**

执行前确认本机 8080 无监听；未决订单随 V5 商业化域全量清空，不单独逐单关闭。

- [x] **Step 4: 执行授权迁移**

dev 库示例：

```bash
UWORK_DEV_DB_CONFIRM=uwork \
UWORK_COMMERCIAL_RESET_CONFIRM=uwork \
make cloud-commercial-reset CLOUD_DB=uwork
```

普通 `make cloud-migrate` 不得用于该破坏性步骤。

- [x] **Step 5: 自动断言**

执行后验证：

- V5、V6 成功且 `flyway_schema_history` 为 `1,2,3,4,5,6`，无失败记录。
- 账号、组织、成员、专家、制品、设备、网关令牌、审计链保留。
- 订单、订阅、积分批次、账本、用量、对账游标、模型诊断清空。
- 账号余额 0、组织席位 0、成员 `used_credits=0`。
- 模型渠道、价格、成本价、体验套餐为空。
- 账本与快照 append-only 触发器存在。
- 未授权普通迁移仍被拒绝。

- [x] **Step 6: 失败恢复**

本次未触发；若迁移部分失败，保持应用停机，从 Flyway 历史与表集判断失败点，使用备份恢复到 V4 后修复重跑，或按已验证的 repair 步骤继续。禁止在部分删除状态下启动应用。

- [ ] **Step 7: 恢复服务与人工验证**

服务于 2026-11-26 21:02 恢复，Tomcat 监听 8080，启动日志无 ERROR；登录、组织成员、专家/制品访问、运营后台空态仍待人工走查。配置模型渠道、适配元数据、用户价格、成本价和体验套餐后再开放模型调用与注册发放。

- [x] **Step 8: 记录结果**

目标库 `uwork`，执行时间 2026-11-26 21:01；授权迁移成功，商业化表均为 0，账号保留 2 条，重置审计 1 条，触发器 4 个；人工走查未完成，代码未提交。

---

## Execution Handoff

计划已完成并保存到 `docs/plans/model-commercial-domain-redesign-2026-11.md`。执行方式二选一：

1. **Subagent-Driven（推荐）**：每个任务派发独立子代理，任务间进行两阶段审查，适合这种跨三端的长计划。
2. **Inline Execution**：在当前会话按任务批量执行，并在阶段边界停下来检查。

破坏性数据库重建不包含在普通任务自动执行中，必须到了 Task 14 再由用户确认目标库、环境与备份方案。
