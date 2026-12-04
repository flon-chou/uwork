package com.uwork.server.config;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.context.annotation.Configuration;

/** 本地制品目录配置（uwork.artifacts.local.dir）。 */
@Configuration
@ConfigurationProperties(prefix = "uwork.artifacts.local")
public class ArtifactLocalProperties {

    /**
     * 制品根目录，必须绝对路径：相对路径随启动工作目录漂移，
     * 2026-12-05 审核实证同一 dev 库出现仓库根与模块目录两个 store，制品与图标全量 404。
     */
    private String dir;

    public String getDir() {
        return dir;
    }

    public void setDir(String dir) {
        this.dir = dir;
    }

    /** 解析并校验根目录：空值、相对路径、不可创建、不可写一律启动即失败，不静默落到空目录。 */
    public Path resolveBaseDir() {
        if (dir == null || dir.isBlank()) {
            throw new IllegalStateException("uwork.artifacts.local.dir 未配置（须为绝对路径）");
        }
        Path base = Path.of(dir);
        if (!base.isAbsolute()) {
            throw new IllegalStateException("uwork.artifacts.local.dir 须为绝对路径：配置=" + dir
                    + "，按当前工作目录解析为 " + base.toAbsolutePath());
        }
        Path normalized = base.normalize();
        try {
            Files.createDirectories(normalized);
        } catch (IOException e) {
            throw new IllegalStateException("制品目录不可创建：" + normalized, e);
        }
        if (!Files.isWritable(normalized)) {
            throw new IllegalStateException("制品目录不可写：" + normalized);
        }
        return normalized;
    }
}