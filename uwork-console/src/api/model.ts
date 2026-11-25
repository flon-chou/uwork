// 模型配置面 API（阶段 2 已登记接口直连——§6.9/§5.7；不平行实现）。

import {request} from './http';

export type ChannelStatus = 'active' | 'disabled';
export type ChannelProtocol = 'openai' | 'anthropic';

/** 与后端 RetryPolicy 对齐；PATCH 中 null 表示保持原值。 */
export interface RetryPolicy {
  max_retries: number | null;
  timeout_ms: number | null;
}

/** 与后端 ParamMapping 对齐；protocol 是运行时实际消费的转发协议。 */
export interface ParamMapping {
  passthrough_fields: string[] | null;
  rename: Record<string, string> | null;
  protocol: ChannelProtocol | null;
}

export interface CatalogEntry {
  model_id: string;
  upstream_model_id: string;
}

/** 上游同步候选只包含模型标识与目录状态，不携带渠道凭据。 */
export interface ChannelModelCandidate {
  upstream_model_id: string;
  already_added: boolean;
}

export interface ChannelModelSyncResult {
  channel_id: string;
  synced_at: string;
  candidates: ChannelModelCandidate[];
}

export interface ChannelModelBatchResult {
  channel_id: string;
  added: number;
  skipped: number;
}

export interface Channel {
  id: string;
  name: string;
  provider: string;
  provider_label: string;
  base_url: string;
  priority: number;
  weight: number;
  retry_policy: RetryPolicy;
  param_mapping: ParamMapping;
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

export interface ChannelPreset {
  provider: string;
  label: string;
  base_url?: string;
  param_mapping?: ParamMapping;
  thinking: string;
}

export interface ChannelCreateRequest {
  name: string;
  provider: string;
  api_key: string;
  base_url?: string;
  priority?: number | null;
  weight?: number | null;
  retry_policy?: RetryPolicy | null;
  param_mapping?: ParamMapping | null;
  model_catalog?: CatalogEntry[] | null;
  status?: ChannelStatus | null;
  custom_base_url?: string | null;
  custom_protocol?: ChannelProtocol | null;
}

export interface ChannelPatchRequest {
  name?: string | null;
  provider?: string | null;
  base_url?: string | null;
  api_key?: string | null;
  priority?: number | null;
  weight?: number | null;
  retry_policy?: RetryPolicy | null;
  param_mapping?: ParamMapping | null;
  model_catalog?: CatalogEntry[] | null;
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

export interface ChannelModelPatchRequest {
  upstream_model_id: string;
}

export interface ProbeResult {
  ok: boolean;
  http_status: number | null;
  latency_ms: number;
  checked_at: string;
  error?: string | null;
}

export interface OverlayRow {
  model_id: string;
  is_available: boolean;
  display_group?: string | null;
  sort_order: number;
  default_level: string;
  default_window_ratio: number;
  level_map: unknown;
  thinking_ineffective_risk: boolean;
}

export interface ModelView {
  model_id: string;
  provider?: string;
  is_available?: boolean;
  context_size?: number | null;
  thinking_supported?: boolean;
  forced_thinking?: boolean;
  [key: string]: unknown;
}

export interface PricingModel {
  model_id: string;
  rate_version: number;
  input_credits_per_ktok: number;
  output_credits_per_ktok: number;
  cache_read_credits_per_ktok: number;
  cache_write_credits_per_ktok: number;
  min_charge_credits: number;
  cache_in_prompt_tokens: boolean;
  ratio?: number | null;
  time_bands?: TimeBand[];
}

export interface TimeBand {
  id: string;
  band_start: string;
  band_end: string;
  weekdays: number[];
  pricing_mode: 'multiplier' | 'absolute';
  multiplier?: number | null;
  input_credits_per_ktok?: number | null;
  output_credits_per_ktok?: number | null;
  cache_read_credits_per_ktok?: number | null;
  cache_write_credits_per_ktok?: number | null;
  rate_version: number;
  effective_from?: string | null;
  effective_to?: string | null;
  status?: 'active' | 'disabled';
}

export type AdminModelState =
  | 'ready'
  | 'pending_config'
  | 'missing_metadata'
  | 'missing_channel'
  | 'missing_price'
  | 'disabled';

export interface ProviderCost {
  provider: string;
  model_id: string;
  currency: string;
  input_per_mtok: number;
  output_per_mtok: number;
  cache_read_per_mtok: number;
  cache_write_per_mtok: number;
  effective_from: string;
  effective_to: string | null;
}

export interface ProviderPricePublishInput {
  provider: string;
  model_id: string;
  currency: string;
  input_per_mtok: number;
  output_per_mtok: number;
  cache_read_per_mtok: number;
  cache_write_per_mtok: number;
  source_url?: string | null;
  effective_from: string;
  effective_to?: string | null;
}

export interface AdminModel {
  model_id: string;
  label: string;
  provider: string;
  context_size: number | null;
  supported_levels: string[];
  state: AdminModelState;
  is_available: boolean;
  default_level: string;
  default_window_ratio: number;
  min_charge_credits: number | null;
  rate_version: number | null;
  ratio: number | null;
  input_credits_per_ktok: number | null;
  output_credits_per_ktok: number | null;
  cache_read_credits_per_ktok: number | null;
  cache_write_credits_per_ktok: number | null;
  upcoming_effective_from: string | null;
  time_bands: TimeBand[];
  provider_costs: ProviderCost[];
  channel_ids: string[];
}

export interface ModelDefaultsRequest {
  is_available: boolean;
  default_level: string;
  default_window_ratio: number;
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
  base_model_id?: string | null;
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

export const addChannelModels = (id: string, models: CatalogEntry[]) =>
  request<ChannelModelBatchResult>(`/api/v1/admin/channels/${id}/models`, {
    method: 'POST',
    body: {models},
  });

export const updateChannelModel = (
  id: string,
  modelId: string,
  body: ChannelModelPatchRequest,
) =>
  request<Channel>(`/api/v1/admin/channels/${encodeURIComponent(id)}/models/${encodeURIComponent(modelId)}`, {
    method: 'PATCH',
    body,
  });

export const removeChannelModel = (id: string, modelId: string) =>
  request<void>(`/api/v1/admin/channels/${encodeURIComponent(id)}/models/${encodeURIComponent(modelId)}`, {
    method: 'DELETE',
  });

export const listAdminModels = () => request<AdminModel[]>('/api/v1/admin/models');

export const updateModelDefaults = (modelId: string, body: ModelDefaultsRequest) =>
  request<AdminModel>(`/api/v1/admin/models/${encodeURIComponent(modelId)}/defaults`, {
    method: 'PUT',
    body,
  });

export const listModels = () => request<ModelView[]>('/api/v1/models');

export const publishOverlay = (modelId: string, body: Record<string, unknown>) =>
  request(`/api/v1/admin/model-overlays/${encodeURIComponent(modelId)}`, {method: 'PUT', body});

export const publishModelPrice = (body: Record<string, unknown>) =>
  request('/api/v1/admin/model-prices', {method: 'POST', body});

export const publishProviderPrice = (body: ProviderPricePublishInput) =>
  request<{published: boolean}>('/api/v1/admin/provider-prices', {method: 'POST', body});

export const publishTimeBand = (body: Record<string, unknown>) =>
  request('/api/v1/admin/time-bands', {method: 'POST', body});

export const getPricing = () => request<PricingView>('/api/v1/pricing');

export const getPricingConfig = () =>
  request<{announce_lead_days: number}>('/api/v1/admin/pricing-config');

export const putPricingConfig = (announceLeadDays: number) =>
  request<{announce_lead_days: number}>('/api/v1/admin/pricing-config', {
    method: 'PUT',
    body: {announce_lead_days: announceLeadDays},
  });
