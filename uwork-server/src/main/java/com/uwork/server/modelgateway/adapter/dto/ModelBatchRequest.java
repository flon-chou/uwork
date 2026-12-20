package com.uwork.server.modelgateway.adapter.dto;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotEmpty;
import java.util.List;

/** 渠道模型批量添加请求；条目只带上游模型 ID 与能力标签，平台模型 ID 由服务端生成。 */
public record ModelBatchRequest(@NotEmpty List<@Valid ModelAddRequest> models) {}
