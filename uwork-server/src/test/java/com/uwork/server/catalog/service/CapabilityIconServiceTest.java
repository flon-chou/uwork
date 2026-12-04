package com.uwork.server.catalog.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.uwork.server.catalog.dao.CapabilityRepository;
import com.uwork.server.catalog.storage.ArtifactStorage;
import com.uwork.server.catalog.storage.LocalArtifactStorage;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.config.ArtifactLocalProperties;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Optional;
import java.util.zip.CRC32;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * 图标资产生产面判据（§3.17 capability-icons、V15；A-1）：
 * png/jpg/svg 类型判定（magic bytes，不信声明）、体积/尺寸上限、SVG 活动内容拒绝、
 * 落 ArtifactStorage icons/ 相对键＋注册行（origin=upload/sync）、读取面 404。
 */
class CapabilityIconServiceTest {

    @TempDir
    Path directory;

    private final CapabilityRepository capabilities = mock(CapabilityRepository.class);
    private CapabilityIconService service;
    private ArtifactStorage store;

    @BeforeEach
    void setUp() {
        ArtifactLocalProperties properties = new ArtifactLocalProperties();
        properties.setDir(directory.toString());
        store = new LocalArtifactStorage(properties);
        service = new CapabilityIconService(capabilities, store);
    }

    // ---- 夹具 ----

    private static byte[] raster(String format, int width, int height) throws Exception {
        BufferedImage image = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageIO.write(image, format, out);
        return out.toByteArray();
    }

    /** 随机像素 PNG（体积随尺寸显著增长；同步规范化测试用）。 */
    private static byte[] noisyPng(int width, int height) throws Exception {
        BufferedImage image = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        java.util.Random random = new java.util.Random(20261204L);
        for (int y = 0; y < height; y++) {
            for (int x = 0; x < width; x++) {
                image.setRGB(x, y, random.nextInt(0x1000000));
            }
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageIO.write(image, "png", out);
        return out.toByteArray();
    }

    private static byte[] svg(String content) {
        return content.getBytes(StandardCharsets.UTF_8);
    }

    private static MockMultipartFile file(byte[] bytes) {
        return new MockMultipartFile("file", "icon", "application/octet-stream", bytes);
    }

    // ---- 上传成功面 ----

    @Test
    void uploadPngRegistersKeyAndStoresAsset() throws Exception {
        byte[] png = raster("png", 64, 64);
        String iconKey = service.upload(file(png));

        assertThat(iconKey).matches("icon-[a-z2-7]{12}");
        ArgumentCaptor<CapabilityRepository.CapabilityIconRow> row =
                ArgumentCaptor.forClass(CapabilityRepository.CapabilityIconRow.class);
        verify(capabilities).insertIcon(row.capture());
        assertThat(row.getValue().iconKey()).isEqualTo(iconKey);
        assertThat(row.getValue().contentType()).isEqualTo("image/png");
        assertThat(row.getValue().assetRelpath()).isEqualTo("icons/" + iconKey + ".png");
        assertThat(row.getValue().origin()).isEqualTo("upload");
        assertThat(row.getValue().sha256()).hasSize(64);
        assertThat(Files.exists(directory.resolve(row.getValue().assetRelpath()))).isTrue();

        when(capabilities.findIcon(iconKey)).thenReturn(Optional.of(row.getValue()));
        CapabilityIconService.IconAsset asset = service.asset(iconKey);
        assertThat(asset.contentType()).isEqualTo("image/png");
        assertThat(asset.content()).isEqualTo(png);
    }

    @Test
    void uploadJpegAndSvgAccepted() throws Exception {
        assertThat(service.upload(file(raster("jpg", 32, 32)))).startsWith("icon-");
        String svgKey = service.upload(file(svg(
                "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"></svg>")));
        assertThat(svgKey).startsWith("icon-");
        ArgumentCaptor<CapabilityRepository.CapabilityIconRow> row =
                ArgumentCaptor.forClass(CapabilityRepository.CapabilityIconRow.class);
        verify(capabilities, org.mockito.Mockito.times(2)).insertIcon(row.capture());
        assertThat(row.getAllValues().get(1).contentType()).isEqualTo("image/svg+xml");
        assertThat(row.getAllValues().get(1).assetRelpath()).endsWith(".svg");
    }

    @Test
    void syncedRegisterUsesSameValidationAndOrigin() throws Exception {
        String iconKey = service.registerSynced(raster("png", 16, 16));

        ArgumentCaptor<CapabilityRepository.CapabilityIconRow> row =
                ArgumentCaptor.forClass(CapabilityRepository.CapabilityIconRow.class);
        verify(capabilities).insertIcon(row.capture());
        assertThat(row.getValue().iconKey()).isEqualTo(iconKey);
        assertThat(row.getValue().origin()).isEqualTo("sync");
    }

    @Test
    void syncedOversizedRasterNormalizedThenRegistered() throws Exception {
        // D-1：上游 1024×1024 PNG 超 512KB → 规范化（长边 ≤512px 且 ≤512KB）后登记
        byte[] oversizeBytes = noisyPng(1024, 1024);
        assertThat(oversizeBytes.length).isGreaterThan(CapabilityIconService.MAX_ICON_BYTES);
        String iconKey = service.registerSynced(oversizeBytes);

        ArgumentCaptor<CapabilityRepository.CapabilityIconRow> row =
                ArgumentCaptor.forClass(CapabilityRepository.CapabilityIconRow.class);
        verify(capabilities).insertIcon(row.capture());
        assertThat(row.getValue().iconKey()).isEqualTo(iconKey);
        assertThat(row.getValue().origin()).isEqualTo("sync");
        assertThat(row.getValue().contentType()).isEqualTo("image/png");
        assertThat(row.getValue().byteSize()).isLessThanOrEqualTo(CapabilityIconService.MAX_ICON_BYTES);
        byte[] stored = Files.readAllBytes(directory.resolve(row.getValue().assetRelpath()));
        BufferedImage image = ImageIO.read(new java.io.ByteArrayInputStream(stored));
        assertThat(image).isNotNull();
        assertThat(Math.max(image.getWidth(), image.getHeight()))
                .isLessThanOrEqualTo(CapabilityIconService.SYNC_ICON_MAX_DIMENSION);

        // 仅尺寸超限（字节很小）的栅格同样规范化
        String wideKey = service.registerSynced(raster("png", 1600, 8));
        ArgumentCaptor<CapabilityRepository.CapabilityIconRow> rows =
                ArgumentCaptor.forClass(CapabilityRepository.CapabilityIconRow.class);
        verify(capabilities, org.mockito.Mockito.times(2)).insertIcon(rows.capture());
        CapabilityRepository.CapabilityIconRow wideRow = rows.getAllValues().stream()
                .filter(item -> item.iconKey().equals(wideKey)).findFirst().orElseThrow();
        BufferedImage wide = ImageIO.read(new java.io.ByteArrayInputStream(
                Files.readAllBytes(directory.resolve(wideRow.assetRelpath()))));
        assertThat(wide).isNotNull();
        assertThat(Math.max(wide.getWidth(), wide.getHeight()))
                .isLessThanOrEqualTo(CapabilityIconService.SYNC_ICON_MAX_DIMENSION);
    }

    // ---- 拒绝面（CAPABILITY_ICON_UPLOAD_INVALID） ----

    @Test
    void rejectsNonImageContent() {
        assertThatThrownBy(() -> service.upload(file(
                "not-an-image".getBytes(StandardCharsets.UTF_8))))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_ICON_UPLOAD_INVALID));
        verify(capabilities, never()).insertIcon(any());
    }

    @Test
    void rejectsOversizedBytes() {
        byte[] oversized = new byte[CapabilityIconService.MAX_ICON_BYTES + 1];
        oversized[0] = (byte) 0x89;
        assertThatThrownBy(() -> service.upload(file(oversized)))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_ICON_UPLOAD_INVALID));
    }

    @Test
    void rejectsEmptyFile() {
        assertThatThrownBy(() -> service.upload(file(new byte[0])))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_ICON_UPLOAD_INVALID));
    }

    @Test
    void rejectsOversizedRasterDimensions() throws Exception {
        byte[] big = raster("png", CapabilityIconService.MAX_RASTER_DIMENSION + 1, 8);
        assertThatThrownBy(() -> service.upload(file(big)))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_ICON_UPLOAD_INVALID));
    }

    @Test
    void rejectsSvgWithActiveContent() {
        byte[] script = svg("<svg xmlns=\"http://www.w3.org/2000/svg\">"
                + "<script>alert(1)</script></svg>");
        byte[] handler = svg("<svg xmlns=\"http://www.w3.org/2000/svg\" onload=\"x()\"></svg>");
        for (byte[] content : new byte[][] {script, handler}) {
            assertThatThrownBy(() -> service.upload(file(content)))
                    .isInstanceOfSatisfying(ApiException.class, e ->
                            assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_ICON_UPLOAD_INVALID));
        }
    }

    // ---- 读取面 ----

    @Test
    void assetOfUnregisteredKeyIsNotFound() {
        when(capabilities.findIcon("icon-ghost000000")).thenReturn(Optional.empty());
        assertThatThrownBy(() -> service.asset("icon-ghost000000"))
                .isInstanceOfSatisfying(ApiException.class, e ->
                        assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_NOT_FOUND));
    }

    // ---- R1：SVG 严格白名单（存储型 XSS） ----

    @Test
    void rejectsMaliciousSvgVariantsUnderStrictWhitelist() {
        String[] payloads = {
            "<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>",
            "<svg xmlns=\"http://www.w3.org/2000/svg\" onload=\"alert(1)\"></svg>",
            "<svg xmlns=\"http://www.w3.org/2000/svg\"><foreignObject>"
                    + "<body xmlns=\"http://www.w3.org/1999/xhtml\">x</body></foreignObject></svg>",
            "<svg xmlns=\"http://www.w3.org/2000/svg\">"
                    + "<image href=\"http://evil.example/x.png\"/></svg>",
            "<svg xmlns=\"http://www.w3.org/2000/svg\">"
                    + "<a href=\"javascript:alert(1)\"><text>x</text></a></svg>",
            "<svg xmlns=\"http://www.w3.org/2000/svg\">"
                    + "<use href=\"http://evil.example/s.svg#p\"/></svg>",
            "<svg xmlns=\"http://www.w3.org/2000/svg\">"
                    + "<rect fill=\"url(http://evil.example/x)\"/></svg>",
            "<!DOCTYPE svg [<!ENTITY xxe SYSTEM \"file:///etc/passwd\">]>"
                    + "<svg xmlns=\"http://www.w3.org/2000/svg\"><text>&xxe;</text></svg>",
            "<svg xmlns=\"http://www.w3.org/2000/svg\"><style>*{}</style></svg>",
            "<svg xmlns=\"http://www.w3.org/2000/svg\">"
                    + "<path style=\"fill:url(http://evil/x)\"/></svg>",
            "<svg xmlns=\"http://www.w3.org/2000/svg\">"
                    + "<path d=\"M0 0\" onclick=\"x()\"/></svg>",
            "<svg xmlns=\"http://www.w3.org/2000/svg\">"
                    + "<path d=\"M0 0\" data-evil=\"1\"/></svg>",
            "<svg xmlns=\"http://www.w3.org/2000/svg\"><iframe/></svg>",
            "<html><body>not-svg</body></html>",
            "<svg xmlns=\"http://www.w3.org/1999/xhtml\"></svg>",
            "<svg><text><?php echo 1; ?></text></svg>",
        };
        for (String payload : payloads) {
            assertThatThrownBy(() -> service.upload(file(svg(payload))))
                    .as(payload)
                    .isInstanceOfSatisfying(ApiException.class, e ->
                            assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_ICON_UPLOAD_INVALID));
        }
        verify(capabilities, never()).insertIcon(any());
    }

    @Test
    void acceptsXmlSpaceAndSafePresentationAttributes() {
        // m3：标准 XML 命名空间的安全属性（xml:space/xml:lang）与常见安全呈现属性放行
        String valid = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\">"
                + "<text x=\"2\" y=\"12\" xml:space=\"preserve\" xml:lang=\"zh\""
                + " paint-order=\"stroke\" font-variant=\"small-caps\"> A  B </text>"
                + "</svg>";
        assertThat(service.upload(file(svg(valid)))).startsWith("icon-");
    }

    @Test
    void rejectsUnsafeXmlNamespaceAttributes() {
        String[] payloads = {
            "<svg xmlns=\"http://www.w3.org/2000/svg\">"
                    + "<text xml:space=\"evil\">x</text></svg>",
            "<svg xmlns=\"http://www.w3.org/2000/svg\">"
                    + "<text xml:base=\"http://evil.example/\">x</text></svg>",
            "<svg xmlns=\"http://www.w3.org/2000/svg\" xmlns:evil=\"http://evil.example\">"
                    + "<text>t</text></svg>",
        };
        for (String payload : payloads) {
            assertThatThrownBy(() -> service.upload(file(svg(payload))))
                    .as(payload)
                    .isInstanceOfSatisfying(ApiException.class, e ->
                            assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_ICON_UPLOAD_INVALID));
        }
    }

    @Test
    void acceptsWellFormedSvgWithInternalReferences() {
        String valid = "<svg xmlns=\"http://www.w3.org/2000/svg\" xmlns:xlink=\"http://www.w3.org/1999/xlink\""
                + " viewBox=\"0 0 24 24\" width=\"24\" height=\"24\" role=\"img\">"
                + "<defs><linearGradient id=\"g\"><stop offset=\"0\" stop-color=\"#fff\"/></linearGradient>"
                + "<path id=\"p\" d=\"M0 0h24v24H0z\"/></defs>"
                + "<use xlink:href=\"#p\" fill=\"url(#g)\"/>"
                + "<text x=\"4\" y=\"16\" font-size=\"12\" text-anchor=\"start\">A</text>"
                + "</svg>";
        assertThat(service.upload(file(svg(valid)))).startsWith("icon-");
    }

    // ---- R1：解码 OOM（M9 先读头再解码） ----

    @Test
    void rejectsDeclaredLargeRasterByHeaderBeforeDecode() throws Exception {
        byte[] bomb = pngWithDeclaredSize(20000, 20000);
        assertThatThrownBy(() -> service.upload(file(bomb)))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.code()).isEqualTo(ApiError.CAPABILITY_ICON_UPLOAD_INVALID);
                    assertThat(e.getMessage()).contains("尺寸超过上限");
                });
        verify(capabilities, never()).insertIcon(any());
    }

    // ---- R1：注册失败/事务回滚补偿（m4） ----

    @Test
    void insertFailureDeletesStoredIconFile() throws Exception {
        doThrow(new IllegalStateException("db down"))
                .when(capabilities).insertIcon(any());
        assertThatThrownBy(() -> service.upload(file(raster("png", 16, 16))))
                .isInstanceOf(IllegalStateException.class);
        Path iconsDir = directory.resolve("icons");
        if (Files.exists(iconsDir)) {
            try (java.util.stream.Stream<Path> files = Files.list(iconsDir)) {
                assertThat(files.toList()).isEmpty();
            }
        }
    }

    @Test
    void transactionRollbackDeletesStoredIconFile() throws Exception {
        TransactionSynchronizationManager.initSynchronization();
        String iconKey;
        try {
            iconKey = service.upload(file(raster("png", 16, 16)));
            assertThat(Files.exists(directory.resolve("icons/" + iconKey + ".png"))).isTrue();
            TransactionSynchronizationManager.getSynchronizations().forEach(
                    synchronization -> synchronization.afterCompletion(
                            TransactionSynchronization.STATUS_ROLLED_BACK));
        } finally {
            TransactionSynchronizationManager.clearSynchronization();
        }
        assertThat(Files.exists(directory.resolve("icons/" + iconKey + ".png"))).isFalse();
    }

    /** 仅含 IHDR/IEND 的 PNG：声明超大尺寸但文件极小（解码炸弹形态）。 */
    private static byte[] pngWithDeclaredSize(int width, int height) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(new byte[] {(byte) 0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A});
        byte[] ihdr = new byte[13];
        writeInt(ihdr, 0, width);
        writeInt(ihdr, 4, height);
        ihdr[8] = 8;   // bit depth
        ihdr[9] = 2;   // color type RGB
        writeChunk(out, "IHDR", ihdr);
        writeChunk(out, "IEND", new byte[0]);
        return out.toByteArray();
    }

    private static void writeChunk(ByteArrayOutputStream out, String type, byte[] data)
            throws Exception {
        writeInt(out, data.length);
        byte[] typeBytes = type.getBytes(StandardCharsets.US_ASCII);
        out.write(typeBytes);
        out.write(data);
        CRC32 crc = new CRC32();
        crc.update(typeBytes);
        crc.update(data);
        writeInt(out, (int) crc.getValue());
    }

    private static void writeInt(byte[] target, int offset, int value) {
        target[offset] = (byte) (value >>> 24);
        target[offset + 1] = (byte) (value >>> 16);
        target[offset + 2] = (byte) (value >>> 8);
        target[offset + 3] = (byte) value;
    }

    private static void writeInt(ByteArrayOutputStream out, int value) {
        out.write(value >>> 24);
        out.write(value >>> 16);
        out.write(value >>> 8);
        out.write(value);
    }
}
