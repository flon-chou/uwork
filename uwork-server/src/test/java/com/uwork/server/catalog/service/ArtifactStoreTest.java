package com.uwork.server.catalog.service;

import com.uwork.server.catalog.service.ArtifactStore;
import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** 制品磁盘存储写入语义（T11 制品-2）：原子写入/摘要核验/幂等复用/越界拒绝。 */
class ArtifactStoreTest {

    @TempDir
    Path directory;

    /** 计划代表红验：中断写入留下的半文件不被同包重试认领（修复前 exists 即复用）。 */
    @Test
    void retryDoesNotReuseTruncatedArchive(@TempDir Path directory) throws Exception {
        ArtifactStore store = new ArtifactStore(directory.toString());
        byte[] archive = "complete-test-artifact".getBytes(StandardCharsets.UTF_8);
        String key = store.store("auditcapabcd", "1", archive);
        Files.write(store.resolve(key), new byte[] {1});
        String retried = store.store("auditcapabcd", "1", archive);
        assertArrayEquals(archive, Files.readAllBytes(store.resolve(retried)));
    }

    /** 已有目标损坏时安全修复（不虚假成功）。 */
    @Test
    void corruptTargetIsRepairedNotReused() throws Exception {
        ArtifactStore store = new ArtifactStore(directory.toString());
        byte[] archive = "payload-v1".getBytes(StandardCharsets.UTF_8);
        String key = store.store("auditcapabcd", "2", archive);
        Files.write(store.resolve(key), "corrupted-bytes".getBytes(StandardCharsets.UTF_8));
        String repaired = store.store("auditcapabcd", "2", archive);
        assertEquals(key, repaired);
        assertArrayEquals(archive, Files.readAllBytes(store.resolve(repaired)));
    }

    /** 完整同内容幂等复用（版本内容寻址）。 */
    @Test
    void identicalContentReusesExistingFile() throws Exception {
        ArtifactStore store = new ArtifactStore(directory.toString());
        byte[] archive = "same-content".getBytes(StandardCharsets.UTF_8);
        String first = store.store("auditcapabcd", "3", archive);
        long modifiedAt = Files.getLastModifiedTime(store.resolve(first)).toMillis();
        String second = store.store("auditcapabcd", "3", archive);
        assertEquals(first, second);
        assertEquals(modifiedAt, Files.getLastModifiedTime(store.resolve(first)).toMillis());
    }

    /** 同包并发落盘：最终内容一致（原子切换收敛）。 */
    @Test
    void concurrentSameArchiveConvergesToCompleteContent() throws Exception {
        ArtifactStore store = new ArtifactStore(directory.toString());
        byte[] archive = new byte[256 * 1024];
        new java.util.Random(42).nextBytes(archive);
        ExecutorService pool = Executors.newFixedThreadPool(4);
        CountDownLatch start = new CountDownLatch(1);
        Future<?>[] outcomes = new Future<?>[4];
        for (int i = 0; i < 4; i++) {
            outcomes[i] = pool.submit(() -> {
                start.await();
                return store.store("auditcapabcd", "4", archive);
            });
        }
        start.countDown();
        for (Future<?> outcome : outcomes) {
            outcome.get();
        }
        pool.shutdownNow();
        assertArrayEquals(archive, Files.readAllBytes(store.resolve("auditcapabcd/4/"
                + ArtifactStore.sha256Hex(archive) + ".zip")));
        // 无临时文件残留
        try (var files = Files.list(store.resolve("auditcapabcd/4"))) {
            assertTrue(files.allMatch(p -> p.getFileName().toString().endsWith(".zip")),
                    "无 .tmp 残留");
        }
    }

    /** 删除：键经越界校验、缺失幂等；暂存消费与清理共用。 */
    @Test
    void deleteRemovesFileAndRejectsEscape() throws Exception {
        ArtifactStore store = new ArtifactStore(directory.toString());
        Files.createDirectories(store.resolve("staging"));
        Files.writeString(store.resolve("staging/abc.zip"), "staged");
        store.delete("staging/abc.zip");
        assertTrue(!Files.exists(store.resolve("staging/abc.zip")));
        store.delete("staging/abc.zip"); // 缺失幂等
        assertThrows(IllegalArgumentException.class, () -> store.delete("../../etc/passwd"));
    }

    /** 路径越界（../ 键）写入与读取均拒绝。 */
    @Test
    void pathEscapeRejectedOnWriteAndRead() {
        ArtifactStore store = new ArtifactStore(directory.toString());
        assertThrows(Exception.class, () ->
                store.store("../escape", "1", "x".getBytes(StandardCharsets.UTF_8)));
        assertThrows(IllegalArgumentException.class, () -> store.resolve("../../etc/passwd"));
        assertTrue(!store.exists("../../etc/passwd"));
    }
}
