import type { ModelPriceView, PricingView } from "./api";
import { usePricing } from "./queries/billing";

export { usePricing } from "./queries/billing";

/** 平台价展示：最多四位小数，末尾零省略；缺失返回 null（调用方显示「价格未配置」，禁填假值）。 */
export function formatPlatformPrice(value: number | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const numeric = Number(value);
  if (Number.isNaN(numeric)) return null;
  return String(Number(numeric.toFixed(4)));
}

/** 相对消耗参考展示：最多两位小数、末尾零省略；非零极小值返回 "<0.01"（不显示 0 冒充免费）；无值返回 null。 */
export function formatReferenceMultiplier(value: number | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const numeric = Number(value);
  if (Number.isNaN(numeric)) return null;
  const rounded = Number(numeric.toFixed(2));
  if (numeric > 0 && rounded === 0) return "<0.01";
  return String(rounded);
}

export function findModelPrice(pricing: PricingView | null | undefined, modelId: string): ModelPriceView | null {
  return pricing?.models.find((entry) => entry.model_id === modelId) ?? null;
}

export function hasPlatformPrice(entry: ModelPriceView | null | undefined): entry is ModelPriceView {
  return entry !== null
    && entry !== undefined
    && formatPlatformPrice(entry.input_uncached_credits_per_mtok) !== null
    && formatPlatformPrice(entry.output_credits_per_mtok) !== null
    && formatPlatformPrice(entry.cache_read_credits_per_mtok) !== null
    && formatPlatformPrice(entry.cache_write_credits_per_mtok) !== null;
}
