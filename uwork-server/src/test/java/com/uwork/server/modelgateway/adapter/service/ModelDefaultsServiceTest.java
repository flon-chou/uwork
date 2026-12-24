package com.uwork.server.modelgateway.adapter.service;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.AuditPort;
import com.uwork.server.modelgateway.adapter.dao.ModelDefaultsRepository;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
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
                .when(repository).insert(anyInt(), any(), any(), anyString());
        ModelDefaultsService service = new ModelDefaultsService(repository, models, audit);

        assertThatThrownBy(() -> service.update(mapper.createObjectNode(), "op-1"))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.code()).isEqualTo(ApiError.MODEL_DEFAULTS_VERSION_CONFLICT);
                    assertThat(e.status()).isEqualTo(HttpStatus.CONFLICT);
                });
    }
}
