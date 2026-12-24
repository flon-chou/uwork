package com.uwork.server.modelgateway.adapter.dao;

import com.uwork.server.modelgateway.adapter.model.ModelDefaultsDO;
import java.sql.Timestamp;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/**
 * system_model_defaults 读写（表 DDL 真源＝软件设计 §2.7.1；版本化新行，最新行即当前生效配置，
 * 无行＝未配置、不写种子行；三列均以空串作未配置载体，读侧映射回 null）。
 */
@Repository
public class ModelDefaultsRepository {

    private final JdbcTemplate jdbc;

    public ModelDefaultsRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public Optional<ModelDefaultsDO> findLatest() {
        return jdbc.query(
                        "SELECT version, memory_model_id, embedding_model_id, rerank_model_id, updated_by, created_at"
                                + " FROM system_model_defaults ORDER BY version DESC LIMIT 1",
                        (rs, i) -> new ModelDefaultsDO(
                                rs.getInt(1),
                                configValue(rs.getString(2)),
                                configValue(rs.getString(3)),
                                configValue(rs.getString(4)),
                                rs.getString(5),
                                toInstant(rs.getTimestamp(6))))
                .stream()
                .findFirst();
    }

    public void insert(int version, String memoryModelId, String embeddingModelId,
            String rerankModelId, String updatedBy) {
        jdbc.update(
                "INSERT INTO system_model_defaults (version, memory_model_id, embedding_model_id,"
                        + " rerank_model_id, updated_by) VALUES (?, ?, ?, ?, ?)",
                version,
                storageValue(memoryModelId),
                storageValue(embeddingModelId),
                storageValue(rerankModelId),
                updatedBy);
    }

    /** 旧签名兼容：未配置重排模型。 */
    public void insert(int version, String memoryModelId, String embeddingModelId, String updatedBy) {
        insert(version, memoryModelId, embeddingModelId, null, updatedBy);
    }

    // 设计 DDL 模型列为 NOT NULL，而 wire 形状字段可空＝未配置：库内以空串作未配置载体，读侧映射回 null。
    private static String storageValue(String modelId) {
        return modelId == null ? "" : modelId;
    }

    private static String configValue(String stored) {
        return stored == null || stored.isEmpty() ? null : stored;
    }

    private static java.time.Instant toInstant(Timestamp timestamp) {
        return timestamp == null ? null : timestamp.toInstant();
    }
}
