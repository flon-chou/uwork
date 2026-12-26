// 模型配置面 API（阶段 2 已登记接口直连——§6.9/§5.7；不平行实现）。

import {request} from './http';

export type ChannelStatus = 'active' | 'disabled';
export type ChannelProtocol = 'openai' | 'anthropic';

/** 运营标注的模型能力标签（展示用途，不参与路由与计费）。 */
export type ModelCapability =
  | 'text'
  | 'thinking'
  | 'vision'
  | 'omni'
  | 'speech-recognition'
  | 'speech-synthesis'
  | 'realtime-voice'
  | 'image'
  | 'video'
  | '3d-generation'
  | 'world-model'
  | 'audio-understanding'
  | 'embedding'
  | 'rerank';

export interface CatalogEntry {
  model_id: string;
  upstream_model_id: string;
  capabilities?: ModelCapability[];
}

/** 上游同步候选：上游模型标识与目录状态，不携带渠道凭据。 */
export interface ChannelModelCandidate {
  upstream_model_id: string;
  already_added: boolean;
  capabilities?: ModelCapability[] | null;
  context_window?: number | null;
  max_output_tokens?: number | null;
}

/** 添加渠道模型的请求条目：平台模型 ID 由服务端按「供应商标识/上游模型 ID」生成，请求不携带。 */
export interface ChannelModelAddition {
  upstream_model_id: string;
  capabilities?: ModelCapability[];
}

export interface ChannelModelSyncResult {
  channel_id: string;
  synced_at: string;
  candidates: ChannelModelCandidate[];
}

/** 候选缓存读取结果：synced_at 为 null 表示本渠道尚无缓存（或连接已变更失效）。 */
export interface ChannelModelCandidatesResult {
  channel_id: string;
  synced_at: string | null;
  candidates: ChannelModelCandidate[];
}

export interface ChannelModelBatchResult {
  channel_id: string;
  added: number;
  skipped: number;
  snapshot_warning?: string | null;
}

export interface Channel {
  id: string;
  name: string;
  provider: string;
  provider_label: string;
  icon_url: string | null;
  base_url: string | null;
  model_catalog: CatalogEntry[];
  model_count: number;
  custom_base_url: string | null;
  custom_protocol: ChannelProtocol | null;
  status: ChannelStatus;
  api_key_configured: boolean;
  last_probe_at: string | null;
  last_probe_ok: boolean | null;
  last_probe_http_status: number | null;
  last_probe_latency_ms: number | null;
  updated_at?: string | null;
}

/** 供应商预设只读摘要；逐渠道思考参数说明已随透传白名单删除（中继链路重设计 §8）。 */
export interface ChannelPreset {
  provider: string;
  label: string;
  icon_url: string | null;
}

export interface ChannelCreateRequest {
  name: string;
  provider: string;
  api_key: string;
  custom_base_url?: string | null;
  custom_protocol?: ChannelProtocol | null;
}

export interface ChannelPatchRequest {
  name?: string | null;
  api_key?: string | null;
  status?: ChannelStatus | null;
  custom_base_url?: string | null;
  custom_protocol?: ChannelProtocol | null;
}

export interface ChannelPreflightRequest {
  provider: string;
  api_key: string;
  custom_base_url?: string | null;
  custom_protocol?: ChannelProtocol | null;
}

export type ModelPurpose = 'chat' | 'embedding' | 'rerank' | 'decision' | 'unknown';
export type BillingProfile = 'chat_token' | 'embedding_input' | 'rerank_input' | 'decision_input' | 'unknown';

export interface PriceTypeBinding {
  mode: 'realtime' | 'batch' | 'REALTIME' | 'BATCH';
  platform_dimension: string;
}

export interface ChannelModelPatchRequest {
  upstream_model_id?: string;
  capabilities?: ModelCapability[];
  context_window?: number | null;
  max_output_tokens?: number | null;
  embedding_dimensions?: number | null;
  thinking_levels?: string[] | null;
  model_purpose?: ModelPurpose | null;
  billing_profile?: BillingProfile | null;
  embedding_dimension_options?: number[] | null;
  embedding_dimension_default?: number | null;
}

export interface ModelSyncDiff {
  id: string;
  model_id: string;
  status: 'pending' | 'applied' | 'discarded';
  items: {field: string; before: unknown; after: unknown; operator_maintained: boolean}[];
}

/** 重新同步结果：整渠道同步时上游未返回的模型单列，不生成差异、不改其快照与运营值。 */
export interface ModelResyncResult {
  diffs: ModelSyncDiff[];
  missing_models: {model_id: string; upstream_model_id: string}[];
}

export interface ProbeResult {
  ok: boolean;
  http_status: number | null;
  latency_ms: number;
  checked_at: string;
  error?: string | null;
}

export type PriceDimensionState = 'priced' | 'missing' | 'declared_free' | 'not_applicable';

export interface PriceTierView {
  up_to_input_tokens: number;
  input_uncached_price: number;
  cache_read_price: number;
  cache_write_price: number;
  output_price: number;
}

export interface PriceTimeBandView {
  band_name: string;
  band_start: string;
  band_end: string;
  weekdays: number[];
  input_uncached_price: number;
  cache_read_price: number;
  cache_write_price: number;
  output_price: number;
}

export interface ProviderPriceView {
  rate_version: number | null;
  currency: string;
  price_unit: string;
  billing_profile?: BillingProfile | null;
  input_uncached_state: PriceDimensionState;
  input_uncached_price: number | null;
  cache_read_state: PriceDimensionState;
  cache_read_price: number | null;
  cache_write_state: PriceDimensionState;
  cache_write_price: number | null;
  output_state: PriceDimensionState;
  output_price: number | null;
  thinking_output_price: number | null;
  tiers: PriceTierView[];
  time_bands: PriceTimeBandView[];
}

export interface PricingTier {
  up_to_input_tokens: number;
  input_uncached_credits_per_mtok: number;
  cache_read_credits_per_mtok: number;
  cache_write_credits_per_mtok: number;
  output_credits_per_mtok: number;
  thinking_output_credits_per_mtok: number | null;
}

export interface PricingTimeBand {
  band_name: string;
  band_start: string;
  band_end: string;
  weekdays: number[];
  input_uncached_credits_per_mtok: number;
  cache_read_credits_per_mtok: number;
  cache_write_credits_per_mtok: number;
  output_credits_per_mtok: number;
  thinking_output_credits_per_mtok: number | null;
}

export interface PricingModel {
  model_id: string;
  provider: string;
  rate_version: number;
  effective_from: string;
  effective_to: string | null;
  input_uncached_credits_per_mtok: number;
  cache_read_credits_per_mtok: number;
  cache_write_credits_per_mtok: number;
  output_credits_per_mtok: number;
  thinking_output_credits_per_mtok: number | null;
  reference_multiplier: number | string | null;
  min_charge_credits: number;
  tiers: PricingTier[];
  time_bands: PricingTimeBand[];
}

export type AdminModelState =
  | 'ready'
  | 'pending_config'
  | 'missing_channel'
  | 'missing_price'
  | 'price_profile_mismatch'
  | 'price_incomplete'
  | 'missing_coefficient'
  | 'embedding_dimension_incomplete'
  | 'model_unknown'
  | 'disabled';

export interface ProviderPricePublishInput {
  model_id: string;
  currency: string;
  price_unit: string;
  input_uncached_state: PriceDimensionState;
  input_uncached_price: number | null;
  cache_read_state: PriceDimensionState;
  cache_read_price: number | null;
  cache_write_state: PriceDimensionState;
  cache_write_price: number | null;
  output_state: PriceDimensionState;
  output_price: number | null;
  thinking_output_price: number | null;
  tiers: PriceTierView[];
  time_bands: PriceTimeBandView[];
}

export interface ProviderPricePublishResult {
  id: string;
  model_id: string;
  rate_version: number;
}

export interface ModelPricePublishInput {
  model_id: string;
  coefficient: number;
  min_charge_credits: number;
  effective_from: string;
}

export interface ModelPricePublishResult {
  id: string;
  model_id: string;
  rate_version: number;
  coefficient: number;
  exchange_ratio: number;
  input_uncached_credits_per_mtok: number | null;
  cache_read_credits_per_mtok: number | null;
  cache_write_credits_per_mtok: number | null;
  output_credits_per_mtok: number | null;
  thinking_output_credits_per_mtok: number | null;
  min_charge_credits: number;
  effective_from: string;
  effective_to: string | null;
}

/** 平台积分兑换比例读取视图：affects 按当前库存计算重估影响面（保存确认展示用）。 */
export interface ExchangeRatioAffected {
  models_to_republish: number;
  models_pending_future: number;
  derived_plans: number;
  manual_plans: number;
}

export interface ExchangeRatioInfo {
  ratio: number | null;
  version: number;
  updated_by: string | null;
  updated_at: string | null;
  affected: ExchangeRatioAffected;
}

export interface ExchangeRatioUpdateInput {
  ratio: number;
}

export interface ExchangeRatioUpdateResult {
  ratio: number;
  version: number;
  updated_by: string;
  updated_at: string;
  models_republished: string[];
  models_skipped: {model_id: string; reason: string}[];
  plans_rederived: number;
  plans_manual_kept: number;
}

/** 平台用量画像（US-PLT-21）：权重可能以字符串或数字返回，读取方统一转数值。 */
export interface UsageProfileView {
  input_weight: number | string;
  output_weight: number | string;
  cache_read_weight: number | string;
  cache_write_weight: number | string;
  version: number;
  updated_by: string | null;
  updated_at: string | null;
}

export interface UsageProfileUpdate {
  input_weight: number;
  output_weight: number;
  cache_read_weight: number;
  cache_write_weight: number;
  expected_version: number;
}

export interface AdminModelOverrides {
  model_purpose?: ModelPurpose | null;
  billing_profile?: BillingProfile | null;
  embedding_dimension_options?: number[] | null;
  embedding_dimension_default?: number | null;
  embedding_dimensions?: number | null;
  [key: string]: unknown;
}

export interface AdminModel {
  capabilities?: ModelCapability[] | null;
  capabilities_raw?: unknown;
  context_window?: number | null;
  max_output_tokens?: number | null;
  /** 规范化模型描述字段（服务端权威）：用途/计价形态/维度规格/来源。 */
  model_purpose?: ModelPurpose;
  billing_profile?: BillingProfile;
  dimension_options?: number[];
  dimension_default?: number | null;
  effective_dimension?: number | null;
  descriptor_source?: 'registry' | 'operator' | 'unknown';
  price_type_bindings?: Record<string, PriceTypeBinding>;
  /** 向量维度有效值：运营覆盖优先、否则登记默认值；仅向量模型有效维度有值，null＝未补齐。 */
  embedding_dimensions?: number | null;
  thinking_levels?: string[] | null;
  thinking_levels_hint?: string | null;
  synced_at?: string | null;
  field_sources?: Record<string, 'upstream' | 'preset' | 'operator' | 'registry' | 'unknown'>;
  /** 快照运营覆盖（管理端视图下发）：用途/计价形态/维度规格与已维护字段的实际存储值。 */
  operator_overrides?: AdminModelOverrides | null;
  model_id: string;
  label: string;
  provider: string;
  icon_url: string | null;
  state: AdminModelState;
  /** 默认用途就绪状态：渠道、价格与维度齐备即可，不要求上架；显式下架仍为 disabled。 */
  default_state?: AdminModelState;
  /** 运行就绪状态原因（ready 时为 null）。 */
  state_reason?: string | null;
  /** 默认用途就绪状态原因（ready 时为 null）。 */
  default_reason?: string | null;
  is_available: boolean;
  default_level: string | null;
  default_level_override?: string | null;
  rate_version: number | null;
  effective_from: string | null;
  effective_to: string | null;
  upcoming_effective_from: string | null;
  coefficient: number | null;
  exchange_ratio: number | null;
  min_charge_credits: number | null;
  input_uncached_credits_per_mtok: number | null;
  cache_read_credits_per_mtok: number | null;
  cache_write_credits_per_mtok: number | null;
  output_credits_per_mtok: number | null;
  thinking_output_credits_per_mtok: number | null;
  provider_price: ProviderPriceView | null;
  display_name: string | null;
  channel_ids: string[];
}

export interface ModelDefaultsRequest {
  is_available: boolean;
  default_level: string | null;
  display_name?: string | null;
}

export interface UpcomingEntry {
  model_id: string;
  rate_version: number;
  effective_from: string;
  old_price: Record<string, number> | null;
  new_price: Record<string, number>;
}

export interface PricingView {
  rate_version: number;
  models: PricingModel[];
  upcoming?: UpcomingEntry[];
}

export const listChannels = () => request<Channel[]>('/api/v1/admin/channels');

export const listChannelPresets = () =>
  request<ChannelPreset[]>('/api/v1/admin/channel-presets');

export const preflightChannel = (body: ChannelPreflightRequest) =>
  request<ProbeResult>('/api/v1/admin/channels/preflight', {method: 'POST', body});

export const createChannel = (body: ChannelCreateRequest) =>
  request<Channel>('/api/v1/admin/channels', {method: 'POST', body});

export const patchChannel = (id: string, body: ChannelPatchRequest) =>
  request<Channel>(`/api/v1/admin/channels/${id}`, {method: 'PATCH', body});

export const probeChannel = (id: string) =>
  request<ProbeResult>(`/api/v1/admin/channels/${id}/probe`, {method: 'POST'});

export const syncChannelModels = (id: string) =>
  request<ChannelModelSyncResult>(`/api/v1/admin/channels/${id}/models/sync`, {method: 'POST'});

export const getChannelModelCandidates = (id: string) =>
  request<ChannelModelCandidatesResult>(`/api/v1/admin/channels/${id}/models/candidates`);

export const addChannelModels = (id: string, models: ChannelModelAddition[]) =>
  request<ChannelModelBatchResult>(`/api/v1/admin/channels/${id}/models`, {
    method: 'POST',
    body: {models},
  });

// 按平台模型 ID 寻址走查询参数：ID 可含多个斜杠，编码进路径段会在到达应用前被拒（软件设计 §6.9）。
const channelModelUrl = (id: string, modelId: string) =>
  `/api/v1/admin/channels/${encodeURIComponent(id)}/models?${new URLSearchParams({model_id: modelId})}`;

export const updateChannelModel = (
  id: string,
  modelId: string,
  body: ChannelModelPatchRequest,
) =>
  request<Channel>(channelModelUrl(id, modelId), {
    method: 'PATCH',
    body,
  });

export const removeChannelModel = (id: string, modelId: string) =>
  request<void>(channelModelUrl(id, modelId), {
    method: 'DELETE',
  });

export const resyncChannelModels = (id: string, modelId?: string) =>
  request<ModelResyncResult>(`/api/v1/admin/channels/${encodeURIComponent(id)}/models/resync${
    modelId ? `?${new URLSearchParams({model_id: modelId})}` : ''}`, {method: 'POST'});

export const confirmModelSyncDiff = (id: string, fields: string[]) =>
  request(`/api/v1/admin/model-sync-diffs/${encodeURIComponent(id)}/confirm`, {method: 'POST', body: {fields}});

export const listAdminModels = () => request<AdminModel[]>('/api/v1/admin/models');

// 默认设置同按平台模型 ID 寻址：model_id 走查询参数，请求体只含业务字段（同 channelModelUrl 的理由）。
export const updateModelDefaults = (modelId: string, body: ModelDefaultsRequest) =>
  request<AdminModel>(`/api/v1/admin/models/defaults?${new URLSearchParams({model_id: modelId})}`, {
    method: 'PUT',
    body,
  });

export interface DecisionModelStatus {
  model_id: string | null;
  source: 'platform' | null;
  available: boolean;
  reason: string | null;
}

/** 平台级默认模型配置（system_model_defaults，ADR-034/ADR-044）：记忆/向量/重排/决策模型，缺省 null 表示未配置。 */
export interface PlatformModelDefaults {
  version: number;
  memory_model_id: string | null;
  embedding_model_id: string | null;
  rerank_model_id: string | null;
  decision_model_id: string | null;
  decision_model?: DecisionModelStatus;
  updated_at: string | null;
}

export interface PlatformModelDefaultsUpdate {
  memory_model_id: string | null;
  embedding_model_id: string | null;
  rerank_model_id: string | null;
  decision_model_id: string | null;
}

export const getPlatformModelDefaults = () =>
  request<PlatformModelDefaults>('/api/v1/admin/model-defaults');

export const updatePlatformModelDefaults = (body: PlatformModelDefaultsUpdate) =>
  request<PlatformModelDefaults>('/api/v1/admin/model-defaults', {method: 'PUT', body});

export const publishModelPrice = (body: ModelPricePublishInput) =>
  request<ModelPricePublishResult>('/api/v1/admin/model-prices', {method: 'POST', body});

export const publishProviderPrice = (body: ProviderPricePublishInput) =>
  request<ProviderPricePublishResult>('/api/v1/admin/provider-prices', {method: 'POST', body});

export const getPricing = () => request<PricingView>('/api/v1/pricing');

export const getExchangeRatio = () => request<ExchangeRatioInfo>('/api/v1/admin/exchange-ratio');

export const updateExchangeRatio = (body: ExchangeRatioUpdateInput) =>
  request<ExchangeRatioUpdateResult>('/api/v1/admin/exchange-ratio', {method: 'PUT', body});

export const getUsageProfile = () => request<UsageProfileView>('/api/v1/admin/usage-profile');

export const updateUsageProfile = (body: UsageProfileUpdate) =>
  request<UsageProfileView>('/api/v1/admin/usage-profile', {method: 'PUT', body});
