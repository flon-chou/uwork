/**
 * 公开定价数据面（阶段 5 T-d05；§5.7 数据来源行）：GET /api/v1/pricing 公开只读接口
 * （含 rate_version 与 upcoming 公告半边）。三处展示（模型选择器悬浮卡/偏好页列/价格表）
 * 共用同一 usePricing 缓存——同源同值（US-CLI-45）。
 * 类型对齐服务端 PricingView（消费方自持类型，ADR-022）。
 */

import { useQuery } from "@tanstack/react-query";
import type { PricingView } from "./api";

/** 倍率展示格式：一眼可比较（如「6.9×」）；null/缺失 →「未知」禁假值（§5.7）。 */
export function formatRatio(ratio: number | null | undefined): string {
  if (ratio === null || ratio === undefined || Number.isNaN(Number(ratio))) return "未知";
  return `${(Math.round(Number(ratio) * 10) / 10).toFixed(1)}×`;
}

/** 定价缓存带版本号（§5.7：登录时/每日/进入相关页面拉取——React Query staleTime 每日）。 */
export const PRICING_STALE_TIME_MS = 24 * 3600 * 1000;

export function usePricing() {
  return useQuery({
    queryKey: ["pricing"],
    staleTime: PRICING_STALE_TIME_MS,
    queryFn: async (): Promise<PricingView | null> => {
      const result = await window.uwork.billing.pricing();
      if (result.status !== 200) return null;
      return result.body as unknown as PricingView;
    },
  });
}

/** 按 model_id 查当前价目（缺失返回 null——调用方展示「未知」）。 */
export function findModelPrice(pricing: PricingView | null | undefined, modelId: string) {
  return pricing?.models.find((entry) => entry.model_id === modelId) ?? null;
}
