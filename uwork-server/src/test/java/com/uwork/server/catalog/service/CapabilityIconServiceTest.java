package com.uwork.server.catalog.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.uwork.server.catalog.dao.CapabilityRepository;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Optional;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;
import org.springframework.mock.web.MockMultipartFile;

/**
 * 图标资产生产面判据（§3.17 capability-icons、V15；A-1）：
 * png/jpg/svg 类型判定（magic bytes，不信声明）、体积/尺寸上限、SVG 活动内容拒绝、
 * 落 ArtifactStore icons/ 相对键＋注册行（origin=upload/sync）、读取面 404。
 */
class CapabilityIconServiceTest {

    @TempDir
    Path directory;

    private final CapabilityRepository capabilities = mock(CapabilityRepository.class);
    private CapabilityIconService service;
    private ArtifactStore store;

    @BeforeEach
    void setUp() {
        store = new ArtifactStore(directory.toString());
        service = new CapabilityIconService(capabilities, store);
    }

    // ---- 夹具 ----

    private static byte[] raster(String format, int width, int height) throws Exception {
        BufferedImage image = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageIO.write(image, format, out);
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
        assertThat(Files.exists(store.resolve(row.getValue().assetRelpath()))).isTrue();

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
}