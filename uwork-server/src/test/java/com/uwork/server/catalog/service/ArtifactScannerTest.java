package com.uwork.server.catalog.service;

import com.uwork.server.catalog.service.ArtifactScanner;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.ObjectMapper;

/** 制品结构扫描（T11 制品-1）：分块读取逐块检查、超限读取期间拒绝、受限子进程内存稳定。 */
class ArtifactScannerTest {

    private final ArtifactScanner scanner = new ArtifactScanner(new ObjectMapper());

    private static byte[] zipOf(java.util.Map<String, String> entries) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(out)) {
            for (var entry : entries.entrySet()) {
                zip.putNextEntry(new ZipEntry(entry.getKey()));
                zip.write(entry.getValue().getBytes(StandardCharsets.UTF_8));
            }
        }
        return out.toByteArray();
    }

    private static String manifest(String kind, String version) {
        return "{\"kind\":\"" + kind + "\",\"name\":\"demo\",\"version\":\"" + version + "\"}";
    }

    /** 单条目即超限（zip 炸弹）：读取期间拒绝（不解压完才检查）。 */
    @Test
    void singleOversizedEntryRejectedDuringRead() throws Exception {
        // ~300MB 的零字节序列压缩后极小（解压炸弹形态）
        byte[] bomb = zipOf(java.util.Map.of(
                "manifest.json", manifest("skill", "1.0.0"),
                "data/blob.bin", "0".repeat(300 * 1024 * 1024)));
        long startedAt = System.currentTimeMillis();
        assertThatThrownBy(() -> scanner.scan(bomb, "skill"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("超过阈值");
        // 读取期间拒绝：不应解压完整 300MB（I/O 上限时远小于全量解压耗时）
        assertThat(System.currentTimeMillis() - startedAt).isLessThan(20_000);
    }

    /** 多条目累计超限同样读取期间拒绝。 */
    @Test
    void cumulativeOverflowRejectedDuringRead() throws Exception {
        java.util.Map<String, String> entries = new java.util.LinkedHashMap<>();
        entries.put("manifest.json", manifest("skill", "1.0.0"));
        for (int i = 0; i < 40; i++) {
            entries.put("data/file-" + i + ".bin", "7".repeat(8 * 1024 * 1024)); // 累计 320MB
        }
        byte[] archive = zipOf(entries);
        assertThatThrownBy(() -> scanner.scan(archive, "skill"))
                .hasMessageContaining("超过阈值");
    }

    @Test
    void deepPathAndSymlinkRejected() throws Exception {
        StringBuilder deep = new StringBuilder();
        for (int i = 0; i < 40; i++) {
            deep.append("d").append(i).append('/');
        }
        deep.append("leaf.txt");
        assertThatThrownBy(() -> scanner.scan(zipOf(java.util.Map.of(
                        "manifest.json", manifest("skill", "1.0.0"), deep.toString(), "x")),
                "skill"))
                .hasMessageContaining("深度");
        assertThatThrownBy(() -> scanner.scan(zipOf(java.util.Map.of(
                        "manifest.json", manifest("skill", "1.0.0"), "../escape.txt", "x")),
                "skill"))
                .hasMessageContaining("越界路径");
    }

    @Test
    void corruptCentralDirectoryRejected() throws Exception {
        byte[] archive = zipOf(java.util.Map.of("manifest.json", manifest("skill", "1.0.0")));
        // 破坏中央目录签名区
        for (int i = archive.length - 40; i < archive.length; i++) {
            archive[i] = 0x11;
        }
        assertThatThrownBy(() -> scanner.scan(archive, "skill"))
                .hasMessageContaining("中央目录");
    }

    @Test
    void manifestMissingOrKindMismatchRejected() throws Exception {
        assertThatThrownBy(() -> scanner.scan(zipOf(java.util.Map.of("readme", "x")), "skill"))
                .hasMessageContaining("manifest.json");
        assertThatThrownBy(() -> scanner.scan(
                zipOf(java.util.Map.of("manifest.json", manifest("plugin", "1.0.0"))), "skill"))
                .hasMessageContaining("kind");
    }

    /** 合法制品扫描通过（分块读取不破坏正常路径）。 */
    @Test
    void validArchivePassesWithBoundedManifest() throws Exception {
        var result = scanner.scan(zipOf(java.util.Map.of(
                "manifest.json", manifest("skill", "1.2.0"), "SKILL.md", "# demo")), "skill");
        assertThat(result.entryCount()).isEqualTo(2);
        assertThat(result.manifestJson()).contains("\"verdict\":\"structural-pass\"");
    }

    /** 受限子进程内存稳定（T11：资源边界测试在受限子进程内执行，不能让整机 OOM）：
     * -Xmx64m 子进程扫描解压 300MB 的炸弹 → 以错误退出（拒绝）而非 OOM。 */
    @Test
    void boundedSubprocessRejectsBombWithoutOom(@TempDir Path workDir) throws Exception {
        byte[] bomb = zipOf(java.util.Map.of(
                "manifest.json", manifest("skill", "1.0.0"),
                "data/blob.bin", "0".repeat(300 * 1024 * 1024)));
        Path bombPath = workDir.resolve("bomb.zip");
        Files.write(bombPath, bomb);
        String childMain = """
                import java.nio.file.Files;
                import java.nio.file.Path;
                public class ScanBombMain {
                    public static void main(String[] args) throws Exception {
                        byte[] archive = Files.readAllBytes(Path.of(args[0]));
                        try {
                            var mapper = new tools.jackson.databind.ObjectMapper();
                            new com.uwork.server.catalog.service.ArtifactScanner(mapper).scan(archive, "skill");
                            System.exit(0); // 未拒绝＝错误
                        } catch (IllegalArgumentException e) {
                            System.out.println("rejected:" + e.getMessage());
                            System.exit(7); // 确定性拒绝退出码
                        }
                    }
                }
                """;
        Path source = workDir.resolve("ScanBombMain.java");
        Files.write(source, childMain.getBytes(StandardCharsets.UTF_8));
        String javaBin = System.getProperty("java.home") + "/bin/java";
        String classpath = System.getProperty("java.class.path");
        Path classes = workDir.resolve("classes");
        Files.createDirectories(classes);
        // 编译子主类（复用测试 classpath）
        Process compile = new ProcessBuilder(
                javaBin.replace("bin/java", "bin/javac"), "-cp", classpath,
                "-d", classes.toString(), source.toString())
                .redirectErrorStream(true).start();
        if (compile.waitFor() != 0) {
            throw new IllegalStateException("子主类编译失败");
        }
        Process child = new ProcessBuilder(
                javaBin, "-Xmx64m", "-cp", classes + ":" + classpath, "ScanBombMain",
                bombPath.toString())
                .redirectErrorStream(true).start();
        String output = new String(child.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        int exit = child.waitFor();
        assertThat(exit).as("受限子进程输出：" + output).isEqualTo(7);
        assertThat(output).contains("rejected").contains("超过阈值");
    }
}
