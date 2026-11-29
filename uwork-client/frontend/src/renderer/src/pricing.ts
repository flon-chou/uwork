import type { ModelPriceView, PricingView } from "./api";
import { usePricing } from "./queries/billing";

export { usePricing } from "./queries/billing";

export function formatReferencePrice(value: number | string | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "价格未配置";
  return String(Number(Number(value).toFixed(4)));
}

export function findModelPrice(pricing: PricingView | null | undefined, modelId: string): ModelPriceView | null {
  return pricing?.models.find((entry) => entry.model_id === modelId) ?? null;
}
