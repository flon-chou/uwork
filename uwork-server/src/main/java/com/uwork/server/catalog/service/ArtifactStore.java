package com.uwork.server.catalog.service;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.concurrent.ThreadLocalRandom;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * 制品磁盘存储（P-4；T11 制品-2）：MVP 云端本地磁盘目录，配置键 uwork.artifacts.dir
 * （dev 默认 uwork-server/artifacts/）；archive_url 落存储内相对键（capability/version/sha256.zip），
 * 对象存储为部署演进位不引入。
 * 写入语义：临时文件完整写入＋核摘要＋原子切换（ATOMIC_MOVE）——半文件/并发同包/已有目标损坏
 * 均安全收敛为完整同内容；同 sha256 幂等复用（版本内容寻址）；路径规范化与越界校验覆盖写入与读取。
 */
@Component
public class ArtifactStore {

    private final Path baseDir;

    public ArtifactStore(@Value("${uwork.artifacts.dir:artifacts}") String dir) {
        this.baseDir = Paths.get(dir).toAbsolutePath().normalize();
    }

    /** 落盘并返回（相对键，sha256）。目标已存在且摘要相符才幂等复用；否则完整重写修复。 */
    public String store(String capabilityId, String version, byte[] archive) throws IOException {
        String sha256 = sha256Hex(archive);
        String key = capabilityId + "/" + version + "/" + sha256 + ".zip";
        writeAtomic(key, archive, sha256);
        return key;
    }

    /**
     * 非制品资产写入（V15 图标资产：icons/{icon_key}.{ext} 等相对键；同一原子/摘要语义）。
     * 返回相对键；调用方负责键的命名约束（resolve() 仍做越界校验）。
     */
    public String storeAsset(String relativeKey, byte[] content) throws IOException {
        writeAtomic(relativeKey, content, sha256Hex(content));
        return relativeKey;
    }

    private void writeAtomic(String key, byte[] content, String sha256) throws IOException {
        Path target = resolve(key); // 规范化＋越界校验（键含 ../ 即拒）
        if (Files.exists(target) && sha256Hex(target).equals(sha256)) {
            return; // 完整同内容幂等复用
        }
        Files.createDirectories(target.getParent());
        Path tmp = target.resolveSibling(
                target.getFileName().toString() + ".tmp-" + Long.toUnsignedString(
                        ThreadLocalRandom.current().nextLong()));
        try {
            Files.write(tmp, content);
            if (!sha256Hex(tmp).equals(sha256)) {
                throw new IllegalStateException("临时制品摘要不符（写入损坏，已放弃切换）");
            }
            Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } finally {
            Files.deleteIfExists(tmp);
        }
    }

    public Path resolve(String relativeKey) {
        Path resolved = baseDir.resolve(relativeKey).normalize();
        if (!resolved.startsWith(baseDir)) {
            throw new IllegalArgumentException("制品键越界：" + relativeKey);
        }
        return resolved;
    }

    /** 删除存储内相对键文件（插件暂存消费与清理共用；键经 resolve 越界校验，缺失幂等放行）。 */
    public void delete(String relativeKey) {
        Path target = resolve(relativeKey);
        try {
            Files.deleteIfExists(target);
        } catch (IOException e) {
            throw new IllegalStateException("制品删除失败：" + relativeKey + "（" + e.getMessage() + "）", e);
        }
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

    /** 文件流式摘要（大文件不全量入内存）。 */
    public static String sha256Hex(Path file) throws IOException {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            try (var in = Files.newInputStream(file)) {
                byte[] buffer = new byte[8192];
                int read;
                while ((read = in.read(buffer)) > 0) {
                    digest.update(buffer, 0, read);
                }
            }
            return HexFormat.of().formatHex(digest.digest());
        } catch (IOException e) {
            throw e;
        } catch (Exception e) {
            throw new IllegalStateException("SHA-256 不可用", e);
        }
    }
}
