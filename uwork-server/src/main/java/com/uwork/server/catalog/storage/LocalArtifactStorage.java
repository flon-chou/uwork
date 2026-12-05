package com.uwork.server.catalog.storage;

import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.config.ArtifactLocalProperties;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.Comparator;
import java.util.List;
import java.util.stream.Stream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

/** 本地目录制品后端（uwork.artifacts.storage.type=local，缺省）。 */
@Component
@ConditionalOnProperty(name = "uwork.artifacts.storage.type", havingValue = "local", matchIfMissing = true)
public class LocalArtifactStorage implements ArtifactStorage {

    private static final Logger LOG = LoggerFactory.getLogger(LocalArtifactStorage.class);

    private final Path baseDir;

    public LocalArtifactStorage(ArtifactLocalProperties properties) {
        this.baseDir = properties.resolveBaseDir();
        LOG.info("制品存储就绪（local）：dir={}", baseDir);
    }

    @Override
    public String put(String key, byte[] content) {
        Path target = resolve(key);
        try {
            if (Files.isRegularFile(target) && DigestUtil.sha256Hex(target.toFile()).equals(DigestUtil.sha256Hex(content))) {
                return key;  // 同内容幂等复用，不重写
            }
            Files.createDirectories(target.getParent());
            // 临时名须并发唯一：nanoTime 分辨率不足会撞名，一方 finally 删除另一方的临时文件
            Path tmp = target.resolveSibling(target.getFileName() + ".tmp-"
                    + Long.toUnsignedString(java.util.concurrent.ThreadLocalRandom.current().nextLong()));
            try {
                Files.write(tmp, content);
                if (!DigestUtil.sha256Hex(tmp.toFile()).equals(DigestUtil.sha256Hex(content))) {
                    throw new IllegalStateException("临时制品摘要不符（写入损坏，已放弃切换）");
                }
                Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
            } finally {
                Files.deleteIfExists(tmp);
            }
            return key;
        } catch (IOException e) {
            throw new IllegalStateException("制品落盘失败：" + key, e);
        }
    }

    @Override
    public InputStream open(String key) {
        Path target = requireFile(key);
        try {
            return Files.newInputStream(target);
        } catch (IOException e) {
            throw new IllegalStateException("制品读取失败：" + key, e);
        }
    }

    @Override
    public byte[] getBytes(String key) {
        Path target = requireFile(key);
        try {
            return Files.readAllBytes(target);
        } catch (IOException e) {
            throw new IllegalStateException("制品读取失败：" + key, e);
        }
    }

    @Override
    public long size(String key) {
        Path target = requireFile(key);
        try {
            return Files.size(target);
        } catch (IOException e) {
            throw new IllegalStateException("制品读取失败：" + key, e);
        }
    }

    @Override
    public boolean exists(String key) {
        return Files.isRegularFile(resolve(key));
    }

    @Override
    public void delete(String key) {
        try {
            Files.deleteIfExists(resolve(key));
        } catch (IOException e) {
            throw new IllegalStateException("制品删除失败：" + key, e);
        }
    }

    @Override
    public List<ObjectInfo> list(String prefix) {
        Path root = resolve(prefix);
        if (!Files.isDirectory(root)) {
            return List.of();
        }
        try (Stream<Path> walk = Files.walk(root)) {
            return walk.filter(Files::isRegularFile)
                    .map(file -> new ObjectInfo(
                            root.relativize(file).toString().replace('\\', '/'), sizeQuietly(file)))
                    .sorted(Comparator.comparing(ObjectInfo::path))
                    .toList();
        } catch (IOException e) {
            throw new IllegalStateException("制品列举失败：" + prefix, e);
        }
    }

    @Override
    public void deleteByPrefix(String prefix) {
        Path root = resolve(prefix);
        if (!Files.exists(root)) {
            return;
        }
        try (Stream<Path> walk = Files.walk(root)) {
            for (Path path : walk.sorted(Comparator.reverseOrder()).toList()) {
                Files.deleteIfExists(path);
            }
        } catch (IOException e) {
            throw new IllegalStateException("制品前缀删除失败：" + prefix, e);
        }
    }

    private Path resolve(String key) {
        Path resolved = baseDir.resolve(ArtifactKeys.requireValid(key)).normalize();
        if (!resolved.startsWith(baseDir)) {
            throw new IllegalArgumentException("制品键越界：" + key);
        }
        return resolved;
    }

    private Path requireFile(String key) {
        Path target = resolve(key);
        if (!Files.isRegularFile(target)) {
            throw new ArtifactMissingException(key);
        }
        return target;
    }

    private static long sizeQuietly(Path file) {
        try {
            return Files.size(file);
        } catch (IOException e) {
            return 0L;
        }
    }
}