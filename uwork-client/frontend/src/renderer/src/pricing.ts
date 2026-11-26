import type { ModelPriceView, PricingView } from "./api";
import { usePricing } from "./queries/billing";

export { usePricing } from "./queries/billing";

export function formatRatio(ratio: number | null | undefined): string {
  if (ratio === null || ratio === undefined || Number.isNaN(Number(ratio))) return "定价暂不可用";
  return `${(Math.round(Number(ratio) * 10) / 10).toFixed(1)}×`;
}

export function findModelPrice(pricing: PricingView | null | undefined, modelId: string): ModelPriceView | null {
  return pricing?.models.find((entry) => entry.model_id === modelId) ?? null;
}
