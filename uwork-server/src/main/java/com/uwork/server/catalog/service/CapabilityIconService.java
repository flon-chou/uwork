package com.uwork.server.catalog.service;

import cn.hutool.core.img.ImgUtil;
import cn.hutool.crypto.digest.DigestUtil;
import com.uwork.server.catalog.dao.CapabilityRepository;
import com.uwork.server.catalog.storage.ArtifactMissingException;
import com.uwork.server.catalog.storage.ArtifactStorage;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.ShortId;
import java.awt.Image;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.imageio.ImageIO;
import javax.imageio.ImageReader;
import javax.imageio.stream.ImageInputStream;
import javax.xml.XMLConstants;
import javax.xml.parsers.DocumentBuilderFactory;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.web.multipart.MultipartFile;
import org.w3c.dom.Attr;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.NamedNodeMap;
import org.w3c.dom.Node;

/**
 * 图标资产生产/读取面（§3.17 capability-icons 端点、§5.3/U15 D4/D5；V15 注册表）：
 * 上传/同步图标 → 类型与上限校验（png/jpg/svg；体积上限、栅格先读头校验尺寸、
 * SVG 严格 XML 白名单——禁 script/事件属性/foreignObject/外部引用/javascript:）→
 * 落 ArtifactStorage {@code icons/{icon_key}.{ext}} 相对键 → 注册 business_capability_icon → 回 icon_key。
 * 资产读取面按「已发布消费面可读、仅草稿/未引用引用仅运营」判定（访问控制在控制器完成）。
 * 图标键命名 {@code icon-{short_id}}（^[a-z0-9-]{1,64}$）；禁远程 URL（只收字节，不收地址）。
 *
 * <p>补偿（2026-12-02 R1/m4）：注册行纳入调用方事务；注册异常立即删除已落盘文件，
 * 事务回滚经 TransactionSynchronization 删除文件——业务回滚不留图标行/文件残留。
 */
@Service
public class CapabilityIconService {

    private static final Logger LOG = LoggerFactory.getLogger(CapabilityIconService.class);

    /** 图标体积上限（技术安全界：设计未给数值，512KB）。上传面严格按此拒绝。 */
    static final int MAX_ICON_BYTES = 512 * 1024;
    /** 栅格图标单边尺寸上限（1024px；SVG 为矢量不设像素上限，体积上限同一口径）。 */
    static final int MAX_RASTER_DIMENSION = 1024;
    /** 同步 ingestion 规范化目标：长边 ≤512px（2026-12-04 D-1）。 */
    static final int SYNC_ICON_MAX_DIMENSION = 512;
    /** 同步解码内存界：上游声明的单边超过该值直接拒绝（不解码）。 */
    static final int MAX_SYNC_DECODE_DIMENSION = 4096;

    /** SVG 命名空间（无命名空间视为 SVG；其余命名空间一律拒）。 */
    private static final Set<String> SVG_NAMESPACES =
            Set.of("http://www.w3.org/2000/svg", "");
    private static final String XLINK_NS = "http://www.w3.org/1999/xlink";
    private static final String XMLNS_NS = "http://www.w3.org/2000/xmlns/";
    private static final String XML_NS = "http://www.w3.org/XML/1998/namespace";

    /** SVG 元素白名单（结构/图形/文字/渐变/裁剪；禁 script/style/image/foreignObject/a/animate 等）。 */
    private static final Set<String> SVG_ELEMENTS = Set.of(
            "svg", "g", "defs", "symbol", "use",
            "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
            "text", "tspan", "title", "desc",
            "clipPath", "mask", "linearGradient", "radialGradient", "stop");

    /** SVG 属性白名单（呈现/几何/渐变；禁 style 属性、事件属性与外部引用）。 */
    private static final Set<String> SVG_ATTRIBUTES = Set.of(
            "id", "class",
            "width", "height", "x", "y", "x1", "x2", "y1", "y2",
            "cx", "cy", "r", "rx", "ry", "fx", "fy", "fr", "dx", "dy",
            "d", "points", "pathLength", "viewBox", "preserveAspectRatio", "version",
            "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-opacity",
            "stroke-linecap", "stroke-linejoin", "stroke-miterlimit",
            "stroke-dasharray", "stroke-dashoffset", "opacity", "transform", "color",
            "gradientUnits", "gradientTransform", "spreadMethod", "offset",
            "stop-color", "stop-opacity",
            "clip-path", "clip-rule", "clipPathUnits", "mask", "maskUnits", "maskContentUnits",
            "text-anchor", "dominant-baseline", "alignment-baseline",
            "font-family", "font-size", "font-weight", "font-style",
            "letter-spacing", "word-spacing", "vector-effect", "shape-rendering",
            "paint-order", "font-variant",
            "display", "visibility", "role", "aria-hidden", "aria-label");

    /**
     * url(...) 只允许内部引用（url(#id)）；其余（http/file/data/javascript）一律拒。
     */
    private static final Pattern URL_FUNC = Pattern.compile("(?i)url\\(\\s*['\"]?\\s*([^)\\s'\"]*)");

    private final CapabilityRepository capabilities;
    private final ArtifactStorage storage;

    public CapabilityIconService(CapabilityRepository capabilities, ArtifactStorage storage) {
        this.capabilities = capabilities;
        this.storage = storage;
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

    /**
     * 同步下载图标（origin=sync）：上游栅格超限时先规范化再走同一校验/注册面；
     * 失败由调用方按 warning 处理，不阻断同步。
     */
    public String registerSynced(byte[] bytes) {
        return register(normalizeSynced(bytes), "sync");
    }

    /** 浏览预热缓存 Content-Type 判定（与注册面同一 magic bytes 判据，2026-12-05 裁定）。 */
    public String contentTypeOf(byte[] bytes) {
        return detect(bytes).contentType();
    }

    /**
     * 同步 ingestion 规范化（2026-12-04 D-1）：与上传限额区分——
     * 上游栅格超过 512KB 或单边 >1024px 时，用 Hutool ImgUtil 缩放并重编码为
     * 长边 ≤512px 且 ≤512KB（保持图形可辨）；仍超体积则拒绝。
     * SVG 不做栅格化（原样交既有白名单校验），未超限栅格原样返回。
     */
    public byte[] normalizeSynced(byte[] bytes) {
        if (bytes == null || bytes.length == 0) {
            return bytes;
        }
        ImageType type = detect(bytes);
        if (".svg".equals(type.extension())) {
            return bytes;
        }
        int[] dimensions = readRasterDimensions(bytes);
        boolean overLimit = bytes.length > MAX_ICON_BYTES
                || dimensions[0] > MAX_RASTER_DIMENSION
                || dimensions[1] > MAX_RASTER_DIMENSION;
        if (!overLimit) {
            return bytes;
        }
        return normalizeRaster(bytes, type);
    }

    /** 超限栅格规范化：有界解码（头校验＋子采样）→ ImgUtil 缩放/重编码 → 体积收敛。 */
    private static byte[] normalizeRaster(byte[] bytes, ImageType type) {
        BufferedImage decoded = decodeBounded(bytes);
        byte[] encoded = encodeAtLongEdge(decoded, SYNC_ICON_MAX_DIMENSION, type);
        int target = SYNC_ICON_MAX_DIMENSION;
        while (encoded.length > MAX_ICON_BYTES && target > 64) {
            target = Math.max(64, target * 3 / 4);
            encoded = encodeAtLongEdge(decoded, target, type);
        }
        if (encoded.length > MAX_ICON_BYTES) {
            throw invalid("上游图标规范化后仍超过体积上限（512KB）");
        }
        return encoded;
    }

    /** 长边缩放到目标尺寸（不大于原图）并用 ImgUtil 重编码为原格式。 */
    private static byte[] encodeAtLongEdge(BufferedImage source, int target, ImageType type) {
        int maxSide = Math.max(source.getWidth(), source.getHeight());
        float scale = Math.min(1f, (float) target / maxSide);
        Image scaled = scale < 1f ? ImgUtil.scale(source, scale) : source;
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try {
            if (".jpg".equals(type.extension())) {
                ImgUtil.writeJpg(scaled, out);
            } else {
                ImgUtil.writePng(scaled, out);
            }
        } catch (RuntimeException e) {
            throw invalid("上游图标重编码失败");
        }
        return out.toByteArray();
    }

    /**
     * 同步解码（R1/M9 口径的内存界）：先读头校验尺寸，再按子采样解码（解码后单边 ≤1024），
     * 使 2048/4096 级上游图不会先分配巨量内存。
     */
    private static BufferedImage decodeBounded(byte[] bytes) {
        try (ImageInputStream stream = ImageIO.createImageInputStream(
                new ByteArrayInputStream(bytes))) {
            if (stream == null) {
                throw invalid("图标图片无法解码");
            }
            Iterator<ImageReader> readers = ImageIO.getImageReaders(stream);
            if (!readers.hasNext()) {
                throw invalid("图标图片无法解码");
            }
            ImageReader reader = readers.next();
            try {
                reader.setInput(stream, true, true);
                int width = reader.getWidth(0);
                int height = reader.getHeight(0);
                if (width > MAX_SYNC_DECODE_DIMENSION || height > MAX_SYNC_DECODE_DIMENSION) {
                    throw invalid("上游图标尺寸过大（单边 >" + MAX_SYNC_DECODE_DIMENSION + "px）");
                }
                int subsampling = Math.max(1,
                        (int) Math.ceil(Math.max(width, height) / 1024.0));
                javax.imageio.ImageReadParam param = reader.getDefaultReadParam();
                param.setSourceSubsampling(subsampling, subsampling, 0, 0);
                BufferedImage image = reader.read(0, param);
                if (image == null) {
                    throw invalid("上游图标无法解码");
                }
                return image;
            } finally {
                reader.dispose();
            }
        } catch (ApiException e) {
            throw e;
        } catch (IOException | RuntimeException e) {
            throw invalid("上游图标无法解码");
        }
    }

    /** 仅读栅格头尺寸（不解码像素；损坏/非栅格拒绝）。 */
    private static int[] readRasterDimensions(byte[] bytes) {
        try (ImageInputStream stream = ImageIO.createImageInputStream(
                new ByteArrayInputStream(bytes))) {
            if (stream == null) {
                throw invalid("图标图片无法解码");
            }
            Iterator<ImageReader> readers = ImageIO.getImageReaders(stream);
            if (!readers.hasNext()) {
                throw invalid("图标图片无法解码");
            }
            ImageReader reader = readers.next();
            try {
                reader.setInput(stream, true, true);
                return new int[] {reader.getWidth(0), reader.getHeight(0)};
            } finally {
                reader.dispose();
            }
        } catch (ApiException e) {
            throw e;
        } catch (IOException | RuntimeException e) {
            throw invalid("图标图片无法解码");
        }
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
            storage.put(relpath, bytes);
        } catch (RuntimeException e) {
            throw new IllegalStateException("图标资产落盘失败：" + e.getMessage(), e);
        }
        try {
            capabilities.insertIcon(new CapabilityRepository.CapabilityIconRow(
                    iconKey, relpath, type.contentType(), bytes.length,
                    DigestUtil.sha256Hex(bytes), origin, null));
        } catch (RuntimeException e) {
            deleteQuietly(relpath);  // 注册失败立即删除文件（不留孤儿资产）
            throw e;
        }
        registerRollbackCleanup(relpath);  // 调用方业务事务回滚时删除文件
        return iconKey;
    }

    /** 读取注册图标资产（未注册或文件缺失均 404；访问控制由控制器判定）。 */
    public IconAsset asset(String iconKey) {
        CapabilityRepository.CapabilityIconRow row = capabilities.findIcon(iconKey)
                .orElseThrow(() -> notFound(iconKey));
        try {
            if (!storage.exists(row.assetRelpath())) {
                throw notFound(iconKey);
            }
            return new IconAsset(storage.getBytes(row.assetRelpath()), row.contentType());
        } catch (ArtifactMissingException | IllegalArgumentException e) {
            throw notFound(iconKey);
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

    // ---- 补偿 ----

    private void registerRollbackCleanup(String relpath) {
        if (!TransactionSynchronizationManager.isSynchronizationActive()) {
            return;
        }
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCompletion(int status) {
                if (status == STATUS_ROLLED_BACK) {
                    deleteQuietly(relpath);
                }
            }
        });
    }

    private void deleteQuietly(String relpath) {
        try {
            storage.delete(relpath);
        } catch (RuntimeException e) {
            LOG.warn("图标资产补偿删除失败：{}", relpath, e);
        }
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
            validateSvgStrict(bytes);
            return;
        }
        validateRasterDimensions(bytes);
    }

    /**
     * 栅格尺寸校验（M9）：ImageReader 先读头取宽高，超限即拒，再按上限内的尺寸解码，
     * 避免「小体积大尺寸」图标在 ImageIO.read 处先分配巨量内存（解码 OOM）。
     */
    private static void validateRasterDimensions(byte[] bytes) {
        try (ImageInputStream stream = ImageIO.createImageInputStream(
                new ByteArrayInputStream(bytes))) {
            if (stream == null) {
                throw invalid("图标图片无法解码");
            }
            Iterator<ImageReader> readers = ImageIO.getImageReaders(stream);
            if (!readers.hasNext()) {
                throw invalid("图标图片无法解码");
            }
            ImageReader reader = readers.next();
            try {
                reader.setInput(stream, true, true);
                int width = reader.getWidth(0);
                int height = reader.getHeight(0);
                if (width > MAX_RASTER_DIMENSION || height > MAX_RASTER_DIMENSION) {
                    throw invalid("图标尺寸超过上限（单边 ≤" + MAX_RASTER_DIMENSION + "px）");
                }
                reader.read(0);  // 尺寸已在上限内，解码内存有界
            } finally {
                reader.dispose();
            }
        } catch (ApiException e) {
            throw e;
        } catch (IOException | RuntimeException e) {
            throw invalid("图标图片无法解码");
        }
    }

    /**
     * SVG 严格校验（存储型 XSS）：禁用 DOCTYPE/外部实体（XXE），随后按元素/属性白名单遍历；
     * 事件属性、style、外部引用（href 非 #、url(http:)、javascript:、data:）与白名单外元素一律拒。
     * 校验即拒绝（不改写字节），保证读取面只存已净化形态的图标。
     */
    static void validateSvgStrict(byte[] bytes) {
        Document document;
        try {
            DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
            factory.setNamespaceAware(true);
            factory.setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true);
            factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
            factory.setFeature("http://xml.org/sax/features/external-general-entities", false);
            factory.setFeature("http://xml.org/sax/features/external-parameter-entities", false);
            factory.setFeature(
                    "http://apache.org/xml/features/nonvalidating/load-external-dtd", false);
            factory.setXIncludeAware(false);
            factory.setExpandEntityReferences(false);
            document = factory.newDocumentBuilder()
                    .parse(new ByteArrayInputStream(bytes));
        } catch (ApiException e) {
            throw e;
        } catch (Exception e) {
            throw invalid("SVG 不是合法 XML 或含不允许的结构（DOCTYPE/实体/解析失败）");
        }
        Element root = document.getDocumentElement();
        if (root == null || !"svg".equals(root.getLocalName())
                || !SVG_NAMESPACES.contains(namespaceOf(root))) {
            throw invalid("SVG 根元素非法（仅接受无命名空间或 SVG 命名空间）");
        }
        walkSvg(root);
    }

    private static void walkSvg(Element element) {
        String localName = element.getLocalName();
        if (localName == null || !SVG_ELEMENTS.contains(localName)
                || !SVG_NAMESPACES.contains(namespaceOf(element))) {
            throw invalid("SVG 含不允许的元素：" + (localName == null ? element.getNodeName() : localName));
        }
        NamedNodeMap attributes = element.getAttributes();
        for (int index = 0; index < attributes.getLength(); index++) {
            Attr attribute = (Attr) attributes.item(index);
            validateSvgAttribute(attribute);
        }
        for (Node child = element.getFirstChild(); child != null; child = child.getNextSibling()) {
            if (child.getNodeType() == Node.ELEMENT_NODE) {
                walkSvg((Element) child);
            } else if (child.getNodeType() == Node.PROCESSING_INSTRUCTION_NODE) {
                throw invalid("SVG 含处理指令，拒绝");
            }
        }
    }

    private static void validateSvgAttribute(Attr attribute) {
        String namespace = attribute.getNamespaceURI();
        String localName = attribute.getLocalName();
        if (localName == null) {
            throw invalid("SVG 属性命名非法，拒绝");
        }
        String value = attribute.getValue() == null ? "" : attribute.getValue();
        if (XMLNS_NS.equals(namespace)) {
            // 命名空间声明只允许 SVG/xlink 官方 URI（防注入其他命名空间负载）
            if (!value.equals("http://www.w3.org/2000/svg") && !value.equals(XLINK_NS)) {
                throw invalid("SVG 命名空间声明不被允许：" + value);
            }
            return;
        }
        if (XML_NS.equals(namespace)) {
            // SEC2/m3：标准 XML 命名空间只放行安全属性——xml:space 取 default/preserve，
            // xml:lang 为语言声明；xml:base 等可改变外部解析语义的属性仍拒
            if ("space".equals(localName)) {
                String trimmed = value.trim();
                if (!trimmed.equals("default") && !trimmed.equals("preserve")) {
                    throw invalid("SVG xml:space 取值非法：" + value);
                }
                return;
            }
            if ("lang".equals(localName)) {
                return;
            }
            throw invalid("SVG 含不允许的 XML 命名空间属性：" + attribute.getNodeName());
        }
        String lower = localName.toLowerCase(Locale.ROOT);
        if (lower.startsWith("on")) {
            throw invalid("SVG 含事件属性，拒绝：" + lower);
        }
        if ("href".equals(lower)) {
            // xlink:href / href：只允许文档内引用（#id）
            if (!value.startsWith("#")) {
                throw invalid("SVG 外部引用被拒（href 仅允许 #id）");
            }
            return;
        }
        if ("style".equals(lower)) {
            throw invalid("SVG style 属性被拒（请使用呈现属性）");
        }
        if (namespace != null && !namespace.isEmpty()) {
            throw invalid("SVG 含非 SVG 命名空间属性：" + attribute.getNodeName());
        }
        if (!SVG_ATTRIBUTES.contains(localName)) {
            throw invalid("SVG 含不允许的属性：" + localName);
        }
        String lowered = value.toLowerCase(Locale.ROOT);
        if (lowered.contains("javascript:") || lowered.contains("data:")
                || lowered.contains("expression(")) {
            throw invalid("SVG 属性值含活动内容，拒绝：" + localName);
        }
        Matcher url = URL_FUNC.matcher(value);
        while (url.find()) {
            if (!url.group(1).startsWith("#")) {
                throw invalid("SVG 外部资源引用被拒：" + localName);
            }
        }
    }

    private static String namespaceOf(Element element) {
        return element.getNamespaceURI() == null ? "" : element.getNamespaceURI();
    }

    private static ApiException invalid(String detail) {
        return new ApiException(ApiError.CAPABILITY_ICON_UPLOAD_INVALID, HttpStatus.BAD_REQUEST, detail);
    }

    private static ApiException notFound(String iconKey) {
        return new ApiException(
                ApiError.CAPABILITY_NOT_FOUND, HttpStatus.NOT_FOUND, "图标不存在：" + iconKey);
    }
}