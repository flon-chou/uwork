package com.uwork.server.modelgateway.adapter.model;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.uwork.server.common.BillingProfile;
import com.uwork.server.common.ModelPurpose;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

class ModelDecisionMetadataTest {

    private final ObjectMapper json = new ObjectMapper();

    @Test
    void decisionPurposeAndProfileArePaired() {
        assertThat(ModelPurpose.ofCode("decision")).isEqualTo(ModelPurpose.DECISION);
        assertThat(BillingProfile.ofCode("decision_input")).isEqualTo(BillingProfile.DECISION_INPUT);
        assertThat(BillingProfile.DECISION_INPUT.inputOnly()).isTrue();
        assertThat(BillingProfile.DECISION_INPUT.appliesTo("input_uncached")).isTrue();
        assertThat(BillingProfile.DECISION_INPUT.appliesTo("output")).isFalse();
        assertThat(BillingProfile.DECISION_INPUT.appliesTo("cache_read")).isFalse();
        assertThat(BillingProfile.DECISION_INPUT.appliesTo("cache_write")).isFalse();
        assertThat(BillingProfile.DECISION_INPUT.appliesTo("thinking_output")).isFalse();
        assertThat(ModelMetadataRegistry.profileFor(ModelPurpose.DECISION)).isEqualTo(BillingProfile.DECISION_INPUT);
        assertThat(ModelMetadataRegistry.purposeFor(BillingProfile.DECISION_INPUT)).isEqualTo(ModelPurpose.DECISION);
    }

    @Test
    void dashscopeDecisionModelRegisteredAsDecisionInput() {
        ModelMetadataRegistry registry = new ModelMetadataRegistry(json);
        ModelMetadataRegistry.Entry entry = registry.find("dashscope", "decision-model").orElseThrow();
        assertThat(entry.purpose()).isEqualTo(ModelPurpose.DECISION);
        assertThat(entry.billingProfile()).isEqualTo(BillingProfile.DECISION_INPUT);
        assertThat(entry.capabilities()).isEmpty();
        assertThat(entry.dimensionOptions()).isEmpty();
        assertThat(entry.dimensionDefault()).isNull();
        assertThat(entry.priceTypeBindings()).isNotEmpty();
        assertThat(entry.priceTypeBindings().values()).allSatisfy(binding -> {
            assertThat(binding.mode()).isEqualTo(PriceCallMode.REALTIME);
            assertThat(binding.platformDimension()).isEqualTo("input_uncached");
        });
    }

    @Test
    void unregisteredDecisionCandidateRemainsUnknownFailClosed() {
        ModelMetadataRegistry registry = new ModelMetadataRegistry(json);
        assertThat(registry.find("dashscope", "decision-model-unknown")).isEmpty();
        assertThat(ModelPurpose.ofCode("not-a-purpose")).isNull();
        assertThat(BillingProfile.ofCode("not-a-profile")).isNull();
    }

    @Test
    void mismatchedPurposeAndProfileRejectedOnLoad() throws Exception {
        JsonNode root = json.readTree("""
                {"providers":{"dashscope":{"models":{"bad-model":{
                  "purpose":"decision","billing_profile":"chat_token"
                }}}}}
                """);
        assertThatThrownBy(() -> new ModelMetadataRegistry(root))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("不一致");
    }
}
