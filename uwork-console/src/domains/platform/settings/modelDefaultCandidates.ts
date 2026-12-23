// 平台默认模型候选筛选（console-ui.md §7.2）：向量模型按能力标签 embedding 且维度已补齐筛出；
// 记忆模型为对话模型——排除向量与明确非对话的行，上游未提供能力（null）的行无法判定为非对话而保留。

import type {AdminModel, AdminModelState, ModelCapability} from '@/api/model';

const CHAT_CAPABILITIES: ReadonlySet<ModelCapability> = new Set([
  'text',
  'thinking',
  'vision',
  'omni',
  'audio-understanding',
]);

const MODEL_STATE_LABELS: Record<AdminModelState, string> = {
  ready: '可用',
  pending_config: '待配置',
  missing_channel: '缺渠道',
  missing_price: '缺价格',
  price_incomplete: '价格维度未补齐',
  missing_coefficient: '系数未填',
  embedding_dimension_incomplete: '向量维度未补齐',
  disabled: '已下架',
};

export interface ModelReadiness {
  ready: boolean;
  label: string;
}

export function isEmbeddingModel(model: AdminModel): boolean {
  return (model.capabilities?.includes('embedding') ?? false) || model.model_kind === 'embedding';
}

export function isRerankModel(model: AdminModel): boolean {
  if (isEmbeddingModel(model)) {
    return false;
  }
  return (model.capabilities?.includes('rerank') ?? false) || model.model_kind === 'rerank';
}

export function isChatModel(model: AdminModel): boolean {
  if (isEmbeddingModel(model) || isRerankModel(model)) {
    return false;
  }
  if (model.capabilities == null) {
    return true;
  }
  return model.capabilities.some(capability => CHAT_CAPABILITIES.has(capability));
}

export function memoryModelCandidates(models: AdminModel[]): AdminModel[] {
  return models.filter(isChatModel);
}

/** 向量模型候选：须能力标签含 embedding 且向量维度已补齐（embedding_dimensions 非空）。 */
export function embeddingModelCandidates(models: AdminModel[]): AdminModel[] {
  return models.filter(model => isEmbeddingModel(model) && model.embedding_dimensions != null);
}

/** 重排模型候选：能力标签含 rerank 或模型类型为重排。 */
export function rerankModelCandidates(models: AdminModel[]): AdminModel[] {
  return models.filter(isRerankModel);
}

/** 因向量维度未补齐而不进入候选的向量模型（字段下说明与空态原因用）。 */
export function embeddingModelsMissingDimensions(models: AdminModel[]): AdminModel[] {
  return models.filter(model => isEmbeddingModel(model) && model.embedding_dimensions == null);
}

export function effectiveModelState(model: AdminModel): AdminModelState {
  return model.default_state ?? model.state;
}

export function modelReadiness(model: AdminModel): ModelReadiness {
  const state = effectiveModelState(model);
  return {ready: state === 'ready', label: MODEL_STATE_LABELS[state]};
}
