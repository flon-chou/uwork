// 平台默认模型候选筛选（console-ui.md §7.2）：向量模型按能力标签 embedding 筛出；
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
  disabled: '已下架',
};

export interface ModelReadiness {
  ready: boolean;
  label: string;
}

export function isEmbeddingModel(model: AdminModel): boolean {
  return model.capabilities?.includes('embedding') ?? false;
}

export function isChatModel(model: AdminModel): boolean {
  if (isEmbeddingModel(model)) {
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

export function embeddingModelCandidates(models: AdminModel[]): AdminModel[] {
  return models.filter(isEmbeddingModel);
}

export function modelReadiness(model: AdminModel): ModelReadiness {
  if (!model.is_available) {
    return {ready: false, label: MODEL_STATE_LABELS.disabled};
  }
  return {ready: model.state === 'ready', label: MODEL_STATE_LABELS[model.state]};
}
