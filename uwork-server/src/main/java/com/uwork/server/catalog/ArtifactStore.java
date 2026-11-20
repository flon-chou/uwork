package com.uwork.server.catalog;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.security.MessageDigest;
import java.util.HexFormat;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * 制品磁盘存储（P-4）：MVP 云端本地磁盘目录，配置键 uwork.artifacts.dir（dev 默认 uwork-server/artifacts/）；
 * archive_url 落存储内相对键（capability/version/sha256.zip），对象存储为部署演进位不引入。
 */
@Component
public class ArtifactStore {

    private final Path baseDir;

    public ArtifactStore(@Value("${uwork.artifacts.dir:artifacts}") String dir) {
        this.baseDir = Paths.get(dir).toAbsolutePath().normalize();
    }

    /** 落盘并返回（相对键，sha256）。同 sha256 幂等复用（版本内容寻址）。 */
    public String store(String capabilityId, String version, byte[] archive) throws IOException {
        String sha256 = sha256Hex(archive);
        Path target = baseDir.resolve(capabilityId).resolve(version).resolve(sha256 + ".zip");
        if (!Files.exists(target)) {
            Files.createDirectories(target.getParent());
            Files.write(target, archive);
        }
        return capabilityId + "/" + version + "/" + sha256 + ".zip";
    }

    public Path resolve(String relativeKey) {
        Path resolved = baseDir.resolve(relativeKey).normalize();
        if (!resolved.startsWith(baseDir)) {
            throw new IllegalArgumentException("制品键越界：" + relativeKey);
        }
        return resolved;
    }

    public boolean exists(String relativeKey) {
        try {
            return Files.exists(resolve(relativeKey));
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    public static String sha256Hex(byte[] content) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(digest.digest(content));
        } catch (Exception e) {
            throw new IllegalStateException("SHA-256 不可用", e);
        }
    }
}
