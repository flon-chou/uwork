package com.uwork.server.commerce.model;

/**
 * 模型就绪端口（包结构整改 T3）：结算轮要求模型适配元数据就绪，commerce 只依赖本端口；
 * 实现＝modelgateway 的模型适配服务（modelgateway→commerce 单向，消 billing↔gateway 包级环）。
 */
public interface ModelReadiness {

    /** 模型不可用（缺适配元数据）时抛 MODEL_NOT_READY 语义错误。 */
    void requireReady(String modelId);
}
