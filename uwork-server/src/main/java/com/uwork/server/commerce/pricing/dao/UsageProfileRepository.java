package com.uwork.server.commerce.pricing.dao;

import com.uwork.server.commerce.pricing.model.UsageProfile;
import com.uwork.server.commerce.pricing.model.UsageProfileView;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.Optional;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.web.server.ResponseStatusException;

/** system_usage_profile 读写（表 DDL 真源=软件设计 §2.7.1；版本化新行，最新行即当前生效画像）。 */
@Repository
public class UsageProfileRepository {

    private final JdbcTemplate jdbc;

    public UsageProfileRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** 最新版本行；查不到行返回空（不抛异常，公共面与管理面分别处置）。 */
    public Optional<UsageProfileView> latest() {
        return jdbc.query(
                        "SELECT version, input_weight, output_weight, cache_read_weight,"
                                + " cache_write_weight, updated_by, created_at"
                                + " FROM system_usage_profile ORDER BY version DESC LIMIT 1",
                        (rs, i) -> new UsageProfileView(
                                UsageProfile.of(
                                        rs.getBigDecimal(2),
                                        rs.getBigDecimal(3),
                                        rs.getBigDecimal(4),
                                        rs.getBigDecimal(5)),
                                rs.getInt(1),
                                rs.getString(6),
                                toInstant(rs.getTimestamp(7))))
                .stream()
                .findFirst();
    }

    /** 插入当前版本 +1 新行；expectedVersion 不符或并发主键冲突统一转 409。 */
    public int insertNext(UsageProfile profile, String updatedBy, Integer expectedVersion) {
        int current = latest().map(UsageProfileView::version).orElse(0);
        if (expectedVersion != null && expectedVersion != current) {
            throw conflict();
        }
        try {
            jdbc.update(
                    "INSERT INTO system_usage_profile (version, input_weight, output_weight,"
                            + " cache_read_weight, cache_write_weight, updated_by)"
                            + " VALUES (?, ?, ?, ?, ?, ?)",
                    current + 1,
                    profile.inputWeight(),
                    profile.outputWeight(),
                    profile.cacheReadWeight(),
                    profile.cacheWriteWeight(),
                    updatedBy);
        } catch (DuplicateKeyException e) {
            throw conflict();
        }
        return current + 1;
    }

    private static ResponseStatusException conflict() {
        return new ResponseStatusException(
                HttpStatus.CONFLICT, "用量画像版本冲突（他人已更新，请刷新后重试）");
    }

    private static Instant toInstant(Timestamp timestamp) {
        return timestamp == null ? null : timestamp.toInstant();
    }
}
