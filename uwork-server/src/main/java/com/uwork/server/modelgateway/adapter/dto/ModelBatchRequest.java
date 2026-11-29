package com.uwork.server.modelgateway.adapter.dto;

import com.uwork.server.modelgateway.adapter.model.CatalogEntry;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotEmpty;
import java.util.List;

/** 渠道模型批量添加请求；条目复用 CatalogEntry 的严格类型与非空校验。 */
public record ModelBatchRequest(@NotEmpty List<@Valid CatalogEntry> models) {}
