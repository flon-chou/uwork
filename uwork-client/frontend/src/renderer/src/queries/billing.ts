import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "../authStore";
import { accountKey, publicKey } from "./keys";
import type { AuthCallResult, BalanceView, LedgerView, OrderView, PricingView, PublicPlanView } from "../api";
import type { SubscriptionView } from "../subscription";
import { errorMessage } from "../copy/errors";

async function bodyOf(result: AuthCallResult): Promise<Record<string, unknown>> {
  if (result.status !== 200) throw new Error(errorMessage(result));
  return result.body;
}

export function useBalance() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({ queryKey: accountKey(accountId, "balance"), queryFn: async () =>
    await bodyOf(await window.uwork.billing.balance()) as unknown as BalanceView, enabled: accountId !== null });
}

export function useSubscription() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({ queryKey: accountKey(accountId, "subscription"), queryFn: async () => {
    const result = await window.uwork.billing.subscription();
    if (result.status === 404) return null;
    return await bodyOf(result) as unknown as SubscriptionView;
  }, enabled: accountId !== null });
}

export function useLedger(page: number, size: number) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({ queryKey: accountKey(accountId, "ledger", page, size), queryFn: async () =>
    await bodyOf(await window.uwork.billing.ledger(page, size)) as unknown as LedgerView, enabled: accountId !== null });
}

export function usePlans() {
  return useQuery({ queryKey: publicKey("plans"), queryFn: async () =>
    await bodyOf(await window.uwork.billing.plans()) as unknown as PublicPlanView[], staleTime: 60_000 });
}

export function usePricing() {
  return useQuery({ queryKey: publicKey("pricing"), queryFn: async (): Promise<PricingView | null> => {
    const result = await window.uwork.billing.pricing();
    return result.status === 200 ? result.body as unknown as PricingView : null;
  }, staleTime: 60_000, refetchOnMount: "always" });
}

export function useOrderPoll(order: OrderView | null) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "order-poll", order?.id),
    queryFn: async (): Promise<OrderView> => {
      const result = await window.uwork.billing.getOrder(order?.id ?? "");
      if (result.status !== 200) throw new Error("订单状态读取失败");
      return result.body as unknown as OrderView;
    },
    enabled: accountId !== null && order !== null && order.status !== "paid" && order.status !== "closed",
    refetchInterval: 2000,
    refetchIntervalInBackground: true,
  });
}
