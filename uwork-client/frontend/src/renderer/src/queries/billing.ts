import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "../authStore";
import { accountKey, publicKey } from "./keys";
import type {
  AuthCallResult,
  BalanceView,
  LedgerView,
  OrderView,
  PersonalOrdersView,
  PricingView,
  PublicPlanView,
  RoundsView,
  SessionLookupItemView,
} from "../api";
import type { SubscriptionView } from "../subscription";
import { errorMessage } from "../copy/errors";

async function bodyOf(result: AuthCallResult): Promise<Record<string, unknown>> {
  if (result.status !== 200) throw new Error(errorMessage(result));
  return result.body;
}

export interface LedgerQuery {
  page: number;
  size: number;
  from?: string;
  to?: string;
  type?: string;
}

export interface RoundsQuery {
  page: number;
  size: number;
  from?: string;
  to?: string;
  model_id?: string;
  kind?: string;
}

export interface OrdersQuery {
  page: number;
  size: number;
  status?: string;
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

export function useLedger(query: LedgerQuery) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const params = {
    page: query.page,
    size: query.size,
    ...(query.from === undefined || query.from === "" ? {} : { from: query.from }),
    ...(query.to === undefined || query.to === "" ? {} : { to: query.to }),
    ...(query.type === undefined || query.type === "" ? {} : { type: query.type }),
  };
  return useQuery({
    queryKey: accountKey(accountId, "ledger", params),
    queryFn: async () => {
      const ledgerFn = window.uwork.billing.ledger;
      if (ledgerFn === undefined) throw new Error("账本通道不可用");
      return await bodyOf(await ledgerFn(params)) as unknown as LedgerView;
    },
    enabled: accountId !== null,
  });
}

export function useRounds(query: RoundsQuery) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const params = {
    page: query.page,
    size: query.size,
    ...(query.from === undefined || query.from === "" ? {} : { from: query.from }),
    ...(query.to === undefined || query.to === "" ? {} : { to: query.to }),
    ...(query.model_id === undefined || query.model_id === "" ? {} : { model_id: query.model_id }),
    ...(query.kind === undefined || query.kind === "" ? {} : { kind: query.kind }),
  };
  return useQuery({
    queryKey: accountKey(accountId, "rounds", params),
    queryFn: async () => {
      const roundsFn = window.uwork.billing.rounds;
      if (roundsFn === undefined) throw new Error("轮次用量通道不可用");
      return await bodyOf(await roundsFn(params)) as unknown as RoundsView;
    },
    enabled: accountId !== null,
  });
}

export function useOrders(query: OrdersQuery) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const params = {
    page: query.page,
    size: query.size,
    ...(query.status === undefined || query.status === "" ? {} : { status: query.status }),
  };
  return useQuery({
    queryKey: accountKey(accountId, "orders", params),
    queryFn: async () => {
      const ordersFn = window.uwork.billing.orders;
      if (ordersFn === undefined) throw new Error("购买记录通道不可用");
      return await bodyOf(await ordersFn(params)) as unknown as PersonalOrdersView;
    },
    enabled: accountId !== null,
  });
}

/** 本页会话标题批量查询（失败不拿其他缓存替代；调用方保留费用与重试）。 */
export function useSessionLookup(sessionIds: string[]) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const unique = [...new Set(sessionIds.filter((item) => item !== ""))].sort();
  return useQuery({
    queryKey: accountKey(accountId, "session-lookup", unique.join(",")),
    queryFn: async (): Promise<Record<string, SessionLookupItemView>> => {
      const bridge = window.uwork.chat.lookupSessions;
      if (bridge === undefined) throw new Error("会话查询通道不可用");
      const result = await bridge(unique);
      if (result.status !== 200) throw new Error("会话标题查询失败");
      const map: Record<string, SessionLookupItemView> = {};
      for (const item of result.body.sessions ?? []) {
        map[item.session_id] = item;
      }
      return map;
    },
    enabled: accountId !== null && unique.length > 0,
    retry: false,
  });
}

export function usePlans() {
  return useQuery({ queryKey: publicKey("plans"), queryFn: async () =>
    await bodyOf(await window.uwork.billing.plans()) as unknown as PublicPlanView[], staleTime: 60_000 });
}

export function usePricing() {
  return useQuery({ queryKey: publicKey("pricing"), queryFn: async (): Promise<PricingView> => {
    const result = await window.uwork.billing.pricing();
    return await bodyOf(result) as unknown as PricingView;
  }, staleTime: 60_000, refetchOnMount: "always", retry: 1 });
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
    enabled: accountId !== null && order !== null && order.status === "created",
    refetchInterval: (query) => {
      const data = query.state.data as OrderView | undefined;
      const status = data?.status ?? order?.status;
      return status === "created" ? 2000 : false;
    },
    refetchIntervalInBackground: true,
  });
}
