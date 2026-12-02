package com.uwork.server.catalog.service;

import com.uwork.server.catalog.dao.CapabilityRepository;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.ShortId;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Locale;
import java.util.Optional;
import java.util.regex.Pattern;
import javax.imageio.ImageIO;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;

/**
 * 图标资产生产/读取面（§3.17 capability-icons 端点、§5.3/U15 D4/D5；V15 注册表）：
 * 上传/同步图标 → 类型与上限校验（png/jpg/svg；体积与栅格尺寸上限、SVG 禁活动内容）→
 * 落 ArtifactStore {@code icons/{icon_key}.{ext}} 相对键 → 注册 business_capability_icon → 回 icon_key。
 * 资产读取面按「已发布消费面可读、仅草稿/未引用引用仅运营」判定（访问控制在控制器完成）。
 * 图标键命名 {@code icon-{short_id}}（^[a-z0-9-]{1,64}$）；禁远程 URL（只收字节，不收地址）。
 */
@Service
public class CapabilityIconService {

    /** 图标体积上限（技术安全界：设计未给数值，512KB）。 */
    static final int MAX_ICON_BYTES = 512 * 1024;
    /** 栅格图标单边尺寸上限（1024px；SVG 为矢量不设像素上限，体积上限同一口径）。 */
    static final int MAX_RASTER_DIMENSION = 1024;
    /** SVG 活动内容防线（资产按图片渲染；<img> 不执行脚本，此处仍拒可疑内容）。 */
    private static final Pattern SVG_ACTIVE = Pattern.compile(
            "(?is)<script|javascript:|\\son[a-z]+\\s*=");

    private final CapabilityRepository capabilities;
    private final ArtifactStore store;

    public CapabilityIconService(CapabilityRepository capabilities, ArtifactStore store) {
        this.capabilities = capabilities;
        this.store = store;
    }

    /** 图标资产读取结果（字节＋响应 Content-Type）。 */
    public record IconAsset(byte[] content, String contentType) {}

    /** 图片类型判定结果（magic bytes；不信任请求声明）。 */
    private record ImageType(String contentType, String extension) {}

    /** 上传（multipart image）：校验→落盘→注册→回 icon_key（origin=upload）。 */
    public String upload(MultipartFile file) {
        if (file == null || file.isEmpty()) {
            throw invalid("图标文件不能为空");
        }
        byte[] bytes;
        try {
            bytes = file.getBytes();
        } catch (IOException e) {
            throw invalid("图标文件读取失败");
        }
        return register(bytes, "upload");
    }

    /** 同步下载图标（origin=sync）：同一校验与注册面；失败由调用方按 warning 处理，不阻断同步。 */
    public String registerSynced(byte[] bytes) {
        return register(bytes, "sync");
    }

    private String register(byte[] bytes, String origin) {
        if (bytes.length == 0 || bytes.length > MAX_ICON_BYTES) {
            throw invalid("图标体积须在 1B–" + MAX_ICON_BYTES + "B 之间");
        }
        ImageType type = detect(bytes);
        validateContent(bytes, type);
        String iconKey = "icon-" + ShortId.next();
        String relpath = "icons/" + iconKey + type.extension();
        try {
            store.storeAsset(relpath, bytes);
        } catch (IOException e) {
            throw new IllegalStateException("图标资产落盘失败：" + e.getMessage(), e);
        }
        capabilities.insertIcon(new CapabilityRepository.CapabilityIconRow(
                iconKey, relpath, type.contentType(), bytes.length,
                ArtifactStore.sha256Hex(bytes), origin, null));
        return iconKey;
    }

    /** 读取注册图标资产（未注册或文件缺失均 404；访问控制由控制器判定）。 */
    public IconAsset asset(String iconKey) {
        CapabilityRepository.CapabilityIconRow row = capabilities.findIcon(iconKey)
                .orElseThrow(() -> notFound(iconKey));
        Path file = store.resolve(row.assetRelpath());
        if (!Files.exists(file)) {
            throw notFound(iconKey);
        }
        try {
            return new IconAsset(Files.readAllBytes(file), row.contentType());
        } catch (IOException e) {
            throw new IllegalStateException("图标资产读取失败：" + iconKey, e);
        }
    }

    /** 消费面可读性：已发布能力（能力级或已发布版本 manifest）引用即公开；否则仅运营可见。 */
    public boolean publishedReference(String iconKey) {
        return capabilities.hasPublishedIconReference(iconKey);
    }

    /** 图标键是否已注册（控制器 404 判定同源）。 */
    public Optional<CapabilityRepository.CapabilityIconRow> find(String iconKey) {
        return capabilities.findIcon(iconKey);
    }

    // ---- 校验 ----

    private static ImageType detect(byte[] bytes) {
        if (bytes.length >= 8 && (bytes[0] & 0xFF) == 0x89 && bytes[1] == 'P' && bytes[2] == 'N'
                && bytes[3] == 'G' && bytes[4] == 0x0D && bytes[5] == 0x0A
                && bytes[6] == 0x1A && bytes[7] == 0x0A) {
            return new ImageType("image/png", ".png");
        }
        if (bytes.length >= 3 && (bytes[0] & 0xFF) == 0xFF && (bytes[1] & 0xFF) == 0xD8
                && (bytes[2] & 0xFF) == 0xFF) {
            return new ImageType("image/jpeg", ".jpg");
        }
        String text = new String(bytes, StandardCharsets.UTF_8)
                .replace("\uFEFF", "").stripLeading().toLowerCase(Locale.ROOT);
        if (text.startsWith("<svg") || (text.startsWith("<?xml") && text.contains("<svg"))) {
            return new ImageType("image/svg+xml", ".svg");
        }
        throw invalid("图标类型仅支持 png/jpg/svg");
    }

    private static void validateContent(byte[] bytes, ImageType type) {
        if (".svg".equals(type.extension())) {
            String text = new String(bytes, StandardCharsets.UTF_8);
            if (SVG_ACTIVE.matcher(text).find()) {
                throw invalid("SVG 含活动内容（script/事件/javascript:），拒绝");
            }
            return;
        }
        BufferedImage image;
        try {
            image = ImageIO.read(new ByteArrayInputStream(bytes));
        } catch (IOException e) {
            image = null;
        }
        if (image == null) {
            throw invalid("图标图片无法解码");
        }
        if (image.getWidth() > MAX_RASTER_DIMENSION || image.getHeight() > MAX_RASTER_DIMENSION) {
            throw invalid("图标尺寸超过上限（单边 ≤" + MAX_RASTER_DIMENSION + "px）");
        }
    }

    private static ApiException invalid(String detail) {
        return new ApiException(ApiError.CAPABILITY_ICON_UPLOAD_INVALID, HttpStatus.BAD_REQUEST, detail);
    }

    private static ApiException notFound(String iconKey) {
        return new ApiException(
                ApiError.CAPABILITY_NOT_FOUND, HttpStatus.NOT_FOUND, "图标不存在：" + iconKey);
    }
}