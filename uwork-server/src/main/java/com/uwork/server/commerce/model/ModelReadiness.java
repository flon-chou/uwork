package com.uwork.server.commerce.model;

/**
 * 模型就绪端口（包结构整改 T3）：结算轮要求模型适配元数据就绪，commerce 只依赖本端口；
 * 实现＝modelgateway 的模型适配服务（modelgateway→commerce 单向，消 billing↔gateway 包级环）。
 */
public interface ModelReadiness {

    /** 用户会话与上架目录模型的就绪判定；未上架或运行未就绪时抛 MODEL_NOT_READY 语义错误。 */
    void requireReady(String modelId);

    /** 平台默认模型（记忆模型/向量模型）就绪判定：不要求上架，渠道、价格与向量维度齐备即可。 */
    void requireDefaultReady(String modelId);

    /** 平台级默认模型 ID（记忆模型/向量模型/重排模型，未配置为空），供组织许可收窄时并入本轮价格快照。 */
    java.util.List<String> platformDefaultModelIds();
}
