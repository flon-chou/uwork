package com.uwork.server.modelgateway.adapter.service;

import com.uwork.server.commerce.model.ModelKind;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.AuditPort;
import com.uwork.server.modelgateway.adapter.dao.ModelDefaultsRepository;
import com.uwork.server.modelgateway.adapter.model.ModelDefaultsDO;
import java.time.Instant;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import tools.jackson.databind.ObjectMapper;

/** 默认模型配置并发写入版本冲突经 ApiException 带码返回（§6.9）。 */
class ModelDefaultsServiceTest {

    private final ObjectMapper mapper = new ObjectMapper();

    @Test
    void versionConflictThrowsApiExceptionWithCode() {
        ModelDefaultsRepository repository = mock(ModelDefaultsRepository.class);
        ModelCatalogService models = mock(ModelCatalogService.class);
        AuditPort audit = mock(AuditPort.class);
        when(repository.findLatest()).thenReturn(java.util.Optional.empty());
        doThrow(new DuplicateKeyException("duplicate version"))
                .when(repository).insert(anyInt(), any(), any(), any(), anyString());
        ModelDefaultsService service = new ModelDefaultsService(repository, models, audit);

        assertThatThrownBy(() -> service.update(mapper.createObjectNode(), "op-1"))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.code()).isEqualTo(ApiError.MODEL_DEFAULTS_VERSION_CONFLICT);
                    assertThat(e.status()).isEqualTo(HttpStatus.CONFLICT);
                });
    }

    @Test
    void updateChecksExpectedModelKindForEachDefaultField() {
        ModelDefaultsRepository repository = mock(ModelDefaultsRepository.class);
        ModelCatalogService models = mock(ModelCatalogService.class);
        AuditPort audit = mock(AuditPort.class);
        ModelDefaultsDO stored = new ModelDefaultsDO(1, "chat/m", "dashscope/emb", "dashscope/rerank",
                "op-1", Instant.parse("2026-12-24T00:00:00Z"));
        when(repository.findLatest()).thenReturn(Optional.empty(), Optional.of(stored));
        ModelDefaultsService service = new ModelDefaultsService(repository, models, audit);

        var view = service.update(mapper.readTree("{\"memory_model_id\":\"chat/m\","
                + "\"embedding_model_id\":\"dashscope/emb\","
                + "\"rerank_model_id\":\"dashscope/rerank\"}"), "op-1");

        verify(models).requireDefaultReady("chat/m", ModelKind.CHAT);
        verify(models).requireDefaultReady("dashscope/emb", ModelKind.EMBEDDING);
        verify(models).requireDefaultReady("dashscope/rerank", ModelKind.RERANK);
        verify(repository).insert(1, "chat/m", "dashscope/emb", "dashscope/rerank", "op-1");
        assertThat(view.get("rerank_model_id")).isEqualTo("dashscope/rerank");
        assertThat(view).containsKeys("version", "memory_model_id", "embedding_model_id",
                "rerank_model_id", "updated_at");
    }

    @Test
    void viewWithoutRowExposesRerankModelIdAsNull() {
        ModelDefaultsRepository repository = mock(ModelDefaultsRepository.class);
        when(repository.findLatest()).thenReturn(Optional.empty());
        ModelDefaultsService service = new ModelDefaultsService(
                repository, mock(ModelCatalogService.class), mock(AuditPort.class));
        var view = service.view();
        assertThat(view).containsKey("rerank_model_id");
        assertThat(view.get("rerank_model_id")).isNull();
    }
}
