package com.uwork.server.modelgateway.adapter.service;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.AuditPort;
import com.uwork.server.modelgateway.adapter.dao.ModelDefaultsRepository;
import com.uwork.server.common.BillingProfile;
import com.uwork.server.modelgateway.adapter.model.ModelDefaultsDO;
import com.uwork.server.common.ModelPurpose;
import java.time.Instant;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import tools.jackson.databind.ObjectMapper;

/** 默认模型配置：版本冲突、三默认项 purpose/profile 校验与重排字段（§6.9）。 */
class ModelDefaultsServiceTest {

    private final ObjectMapper mapper = new ObjectMapper();

    @Test
    void versionConflictThrowsApiExceptionWithCode() {
        ModelDefaultsRepository repository = mock(ModelDefaultsRepository.class);
        ModelCatalogService models = mock(ModelCatalogService.class);
        AuditPort audit = mock(AuditPort.class);
        when(repository.findLatest()).thenReturn(Optional.empty());
        doThrow(new DuplicateKeyException("duplicate version"))
                .when(repository).insert(anyInt(), any(), any(), any(), any(), anyString());
        ModelDefaultsService service = new ModelDefaultsService(repository, models, audit);

        assertThatThrownBy(() -> service.update(mapper.createObjectNode(), "op-1"))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.code()).isEqualTo(ApiError.MODEL_DEFAULTS_VERSION_CONFLICT);
                    assertThat(e.status()).isEqualTo(HttpStatus.CONFLICT);
                });
    }

    @Test
    void updateValidatesPurposeAndProfileForThreeDefaults() {
        ModelDefaultsRepository repository = mock(ModelDefaultsRepository.class);
        ModelCatalogService models = mock(ModelCatalogService.class);
        AuditPort audit = mock(AuditPort.class);
        when(repository.findLatest()).thenReturn(Optional.empty(),
                Optional.of(new ModelDefaultsDO(1, "dashscope/qwen4-max", "dashscope/text-embedding-v4",
                        "dashscope/qwen3-rerank", "dashscope/decision-model", "op-1", Instant.now())));
        ModelDefaultsService service = new ModelDefaultsService(repository, models, audit);
        var result = service.update(mapper.readTree("""
                {"memory_model_id":"dashscope/qwen4-max",
                 "embedding_model_id":"dashscope/text-embedding-v4",
                 "rerank_model_id":"dashscope/qwen3-rerank",
                 "decision_model_id":"dashscope/decision-model"}
                """), "op-1");

        verify(models).requireDefaultReady("dashscope/qwen4-max", ModelPurpose.CHAT, BillingProfile.CHAT_TOKEN);
        verify(models).requireDefaultReady("dashscope/text-embedding-v4",
                ModelPurpose.EMBEDDING, BillingProfile.EMBEDDING_INPUT);
        verify(models).requireDefaultReady("dashscope/qwen3-rerank",
                ModelPurpose.RERANK, BillingProfile.RERANK_INPUT);
        verify(models).requireDefaultReady("dashscope/decision-model",
                ModelPurpose.DECISION, BillingProfile.DECISION_INPUT);
        verify(repository).insert(1, "dashscope/qwen4-max", "dashscope/text-embedding-v4",
                "dashscope/qwen3-rerank", "dashscope/decision-model", "op-1");
        assertThat(result.get("rerank_model_id")).isEqualTo("dashscope/qwen3-rerank");
        assertThat(result.get("decision_model_id")).isEqualTo("dashscope/decision-model");
        assertThat(result.get("version")).isEqualTo(1);
        assertThat(((java.util.Map<?, ?>) result.get("decision_model")).get("available")).isEqualTo(false);
    }

    @Test
    void decisionModelWrongPurposeIsRejectedWithModelNotReady() {
        ModelDefaultsRepository repository = mock(ModelDefaultsRepository.class);
        ModelCatalogService models = mock(ModelCatalogService.class);
        AuditPort audit = mock(AuditPort.class);
        doThrow(new ApiException(ApiError.MODEL_NOT_READY, HttpStatus.CONFLICT, "模型未就绪：类型不匹配"))
                .when(models).requireDefaultReady(eq("dashscope/qwen4-max"),
                        eq(ModelPurpose.DECISION), eq(BillingProfile.DECISION_INPUT));
        ModelDefaultsService service = new ModelDefaultsService(repository, models, audit);
        assertThatThrownBy(() -> service.update(
                mapper.readTree("{\"decision_model_id\":\"dashscope/qwen4-max\"}"), "op-1"))
                .isInstanceOfSatisfying(ApiException.class,
                        e -> assertThat(e.code()).isEqualTo(ApiError.MODEL_NOT_READY));
    }

    @Test
    void rerankModelWrongPurposeIsRejectedWithModelNotReady() {
        ModelDefaultsRepository repository = mock(ModelDefaultsRepository.class);
        ModelCatalogService models = mock(ModelCatalogService.class);
        AuditPort audit = mock(AuditPort.class);
        doThrow(new ApiException(ApiError.MODEL_NOT_READY, HttpStatus.CONFLICT, "模型未就绪：类型不匹配"))
                .when(models).requireDefaultReady(eq("dashscope/text-embedding-v4"),
                        eq(ModelPurpose.RERANK), eq(BillingProfile.RERANK_INPUT));
        ModelDefaultsService service = new ModelDefaultsService(repository, models, audit);
        assertThatThrownBy(() -> service.update(
                mapper.readTree("{\"rerank_model_id\":\"dashscope/text-embedding-v4\"}"), "op-1"))
                .isInstanceOfSatisfying(ApiException.class,
                        e -> assertThat(e.code()).isEqualTo(ApiError.MODEL_NOT_READY));
    }
}
