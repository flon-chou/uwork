package com.uwork.server.common;

/** 模型描述端口（§6.5.7）：供 commerce 计价/展示读取用途与计价形态，实现留在 modelgateway。 */
public interface ModelDescriptorPort {

    /** 模型用途；未知模型返回 UNKNOWN（fail-closed）。 */
    ModelPurpose purposeOf(String modelId);

    /** 计价形态；未知模型返回 UNKNOWN（fail-closed）。 */
    BillingProfile billingProfileOf(String modelId);
}
