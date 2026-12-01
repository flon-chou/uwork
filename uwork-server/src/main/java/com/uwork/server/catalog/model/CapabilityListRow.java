package com.uwork.server.catalog.model;

/**
 * 管理面能力列表行投影：能力行＋分类与「需授权」标记。
 * category_code/requires_credential 为 V13 新增列，CapabilityDO 保持既有形状，列表专用列走本投影。
 */
public record CapabilityListRow(
        CapabilityDO capability,
        String categoryCode,
        boolean requiresCredential) {}