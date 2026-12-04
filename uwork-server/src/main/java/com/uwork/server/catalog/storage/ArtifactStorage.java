package com.uwork.server.catalog.storage;

import java.io.InputStream;
import java.util.List;

/**
 * 制品对象存储 SPI（§3.17）：归档、图标、插件暂存与草稿工作区统一经此读写，
 * 物理后端由 uwork.artifacts.storage.type 选定为本地目录或 OSS。
 * 键为相对 POSIX 键，不含前导斜杠；实现不解释键的业务语义。
 */
public interface ArtifactStorage {

    /** 写入并返回键（实现须原子落位）。 */
    String put(String key, byte[] content);

    /** 打开读取流，调用方负责关闭；对象缺失抛 {@link ArtifactMissingException}。 */
    InputStream open(String key);

    /** 读取全部字节；对象缺失抛 {@link ArtifactMissingException}。 */
    byte[] getBytes(String key);

    /** 对象字节数；对象缺失抛 {@link ArtifactMissingException}。 */
    long size(String key);

    boolean exists(String key);

    /** 删除对象，不存在时静默忽略。 */
    void delete(String key);

    /** 列举前缀目录下的文件（不含目录；目录不存在返回空表）。 */
    List<ObjectInfo> list(String prefix);

    /** 删除前缀目录下全部对象，不存在时静默忽略。 */
    void deleteByPrefix(String prefix);

    /** path 为相对查询前缀的 POSIX 路径，size 为字节数。 */
    record ObjectInfo(String path, long size) {}
}