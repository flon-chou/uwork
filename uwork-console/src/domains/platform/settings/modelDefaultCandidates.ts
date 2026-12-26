// 平台默认模型候选筛选（console-ui.md §7.2 / §6.5.7 纠正版）：
// 一律按云端模型描述的 model_purpose 分型；capabilities 仅展示不参与筛选；unknown fail-closed 不进入任何候选。
// 记忆模型=chat；向量模型=embedding 且维度规格有效（允许值非空且有效维度存在）；重排模型=rerank；
// 决策模型=decision 且 billing_profile=decision_input。

import type {AdminModel, AdminModelState} from '@/api/model';

const MODEL_STATE_LABELS: Record<AdminModelState, string> = {
  ready: '可用',
  pending_config: '待配置',
  missing_channel: '缺渠道',
  missing_price: '缺价格',
  price_profile_mismatch: '价格版本待重发',
  price_incomplete: '价格维度未补齐',
  missing_coefficient: '系数未填',
  embedding_dimension_incomplete: '向量维度未补齐',
  model_unknown: '模型用途未确定',
  disabled: '已下架',
};

export interface ModelReadiness {
  ready: boolean;
  label: string;
}

export function modelPurpose(model: AdminModel): AdminModel['model_purpose'] {
  return model.model_purpose ?? 'unknown';
}

export function isChatModel(model: AdminModel): boolean {
  return modelPurpose(model) === 'chat';
}

export function isEmbeddingModel(model: AdminModel): boolean {
  return modelPurpose(model) === 'embedding';
}

export function isRerankModel(model: AdminModel): boolean {
  return modelPurpose(model) === 'rerank';
}

export function isDecisionModel(model: AdminModel): boolean {
  return modelPurpose(model) === 'decision' && model.billing_profile === 'decision_input';
}

export function effectiveEmbeddingDimension(model: AdminModel): number | null {
  return model.effective_dimension ?? model.embedding_dimensions ?? null;
}

export function hasDimensionSpec(model: AdminModel): boolean {
  const options = model.dimension_options ?? [];
  const effective = effectiveEmbeddingDimension(model);
  return options.length > 0 && effective !== null && options.includes(effective);
}

export function memoryModelCandidates(models: AdminModel[]): AdminModel[] {
  return models.filter(isChatModel);
}

/** 向量模型候选：purpose=embedding 且登记/覆盖的维度规格有效（只从允许值选择有效维度）。 */
export function embeddingModelCandidates(models: AdminModel[]): AdminModel[] {
  return models.filter(model => isEmbeddingModel(model) && hasDimensionSpec(model));
}

/** 因向量维度规格未补齐而不进入候选的向量模型（字段下说明与空态原因用）。 */
export function embeddingModelsMissingDimensions(models: AdminModel[]): AdminModel[] {
  return models.filter(model => isEmbeddingModel(model) && !hasDimensionSpec(model));
}

/** 重排模型候选：只来自 purpose=rerank。 */
export function rerankModelCandidates(models: AdminModel[]): AdminModel[] {
  return models.filter(isRerankModel);
}

/** 决策模型候选：purpose=decision 且 billing_profile=decision_input（unknown 不进入）。 */
export function decisionModelCandidates(models: AdminModel[]): AdminModel[] {
  return models.filter(isDecisionModel);
}

export function effectiveModelState(model: AdminModel): AdminModelState {
  return model.default_state ?? model.state;
}

export function modelReadiness(model: AdminModel): ModelReadiness {
  const state = effectiveModelState(model);
  return {ready: state === 'ready', label: MODEL_STATE_LABELS[state]};
}
