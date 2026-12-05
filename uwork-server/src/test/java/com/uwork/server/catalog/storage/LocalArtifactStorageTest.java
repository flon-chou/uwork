package com.uwork.server.catalog.storage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.uwork.server.config.ArtifactLocalProperties;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class LocalArtifactStorageTest {

    private static LocalArtifactStorage storage(Path dir) {
        ArtifactLocalProperties properties = new ArtifactLocalProperties();
        properties.setDir(dir.toString());
        return new LocalArtifactStorage(properties);
    }

    @Test
    void 读写删与列举覆盖相对键(@TempDir Path dir) {
        ArtifactStorage store = storage(dir);
        store.put("a/b/c.zip", "hi".getBytes(StandardCharsets.UTF_8));

        assertThat(store.exists("a/b/c.zip")).isTrue();
        assertThat(store.size("a/b/c.zip")).isEqualTo(2L);
        assertThat(store.getBytes("a/b/c.zip")).isEqualTo("hi".getBytes(StandardCharsets.UTF_8));
        assertThat(store.list("a/b")).containsExactly(new ArtifactStorage.ObjectInfo("c.zip", 2L));

        store.delete("a/b/c.zip");
        assertThat(store.exists("a/b/c.zip")).isFalse();
        store.delete("a/b/c.zip");  // 幂等
    }

    @Test
    void 缺失对象抛缺失异常(@TempDir Path dir) {
        ArtifactStorage store = storage(dir);
        assertThatThrownBy(() -> store.getBytes("none.zip"))
                .isInstanceOf(ArtifactMissingException.class);
        assertThatThrownBy(() -> store.open("none.zip"))
                .isInstanceOf(ArtifactMissingException.class);
        assertThatThrownBy(() -> store.size("none.zip"))
                .isInstanceOf(ArtifactMissingException.class);
    }

    @Test
    void 越界与非法键拒写读(@TempDir Path dir) {
        ArtifactStorage store = storage(dir);
        for (String key : List.of("../escape.zip", "/abs.zip", "a\\b.zip", "a//b.zip", "a/./b.zip")) {
            assertThatThrownBy(() -> store.put(key, new byte[] {1}))
                    .isInstanceOf(IllegalArgumentException.class);
        }
    }

    @Test
    void 前缀删除清空目录(@TempDir Path dir) {
        ArtifactStorage store = storage(dir);
        store.put("drafts/x/SKILL.md", "a".getBytes(StandardCharsets.UTF_8));
        store.put("drafts/x/sub/b.md", "b".getBytes(StandardCharsets.UTF_8));
        store.deleteByPrefix("drafts/x");
        assertThat(store.list("drafts/x")).isEmpty();
        assertThat(store.exists("drafts/x/SKILL.md")).isFalse();
    }

    @Test
    void 相对目录启动即拒(@TempDir Path dir) {
        ArtifactLocalProperties properties = new ArtifactLocalProperties();
        properties.setDir("target/relative-artifacts");
        assertThatThrownBy(() -> new LocalArtifactStorage(properties))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("须为绝对路径");
    }

    @Test
    void 空配置启动即拒() {
        assertThatThrownBy(() -> new LocalArtifactStorage(new ArtifactLocalProperties()))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("未配置");
    }

    @Test
    void 同内容重复写入幂等(@TempDir Path dir) throws Exception {
        ArtifactStorage store = storage(dir);
        store.put("k.zip", "same".getBytes(StandardCharsets.UTF_8));
        Path target = dir.resolve("k.zip");
        byte[] first = Files.readAllBytes(target);
        long modifiedAt = Files.getLastModifiedTime(target).toMillis();
        store.put("k.zip", "same".getBytes(StandardCharsets.UTF_8));
        assertThat(Files.readAllBytes(target)).isEqualTo(first);
        assertThat(Files.getLastModifiedTime(target).toMillis()).isEqualTo(modifiedAt);
    }

    @Test
    void 损坏目标被修复而非复用(@TempDir Path dir) throws Exception {
        ArtifactStorage store = storage(dir);
        byte[] archive = "payload-v1".getBytes(StandardCharsets.UTF_8);
        store.put("k.zip", archive);
        Files.write(dir.resolve("k.zip"), "corrupted-bytes".getBytes(StandardCharsets.UTF_8));
        store.put("k.zip", archive);
        assertThat(store.getBytes("k.zip")).isEqualTo(archive);
    }

    @Test
    void 半文件重试不认领截断归档(@TempDir Path dir) throws Exception {
        ArtifactStorage store = storage(dir);
        byte[] archive = "complete-test-artifact".getBytes(StandardCharsets.UTF_8);
        store.put("k.zip", archive);
        Files.write(dir.resolve("k.zip"), new byte[] {1});
        store.put("k.zip", archive);
        assertThat(store.getBytes("k.zip")).isEqualTo(archive);
    }

    @Test
    void 同包并发落盘收敛完整内容(@TempDir Path dir) throws Exception {
        ArtifactStorage store = storage(dir);
        byte[] archive = new byte[256 * 1024];
        new java.util.Random(42).nextBytes(archive);
        ExecutorService pool = Executors.newFixedThreadPool(4);
        CountDownLatch start = new CountDownLatch(1);
        List<Future<?>> outcomes = new ArrayList<>();
        for (int i = 0; i < 4; i++) {
            outcomes.add(pool.submit(() -> {
                start.await();
                return store.put("c/d.zip", archive);
            }));
        }
        start.countDown();
        for (Future<?> outcome : outcomes) {
            outcome.get();
        }
        pool.shutdownNow();
        assertThat(store.getBytes("c/d.zip")).isEqualTo(archive);
        try (var files = Files.list(dir.resolve("c"))) {
            assertThat(files.allMatch(p -> p.getFileName().toString().endsWith(".zip"))).isTrue();
        }
    }
}