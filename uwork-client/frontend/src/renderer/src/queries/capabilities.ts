import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "../authStore";
import { accountKey, publicKey } from "./keys";
import type { AuthCallResult } from "../api";

/** 市场消费面版本摘要（§3.17 GET /api/v1/capabilities 下发；D10b 详情来源）。 */
export interface CapabilityMarketVersion {
  version: string;
  archive_sha256: string;
  signature?: string | null;
  published_at?: string | null;
  capability_json?: Record<string, unknown> | null;
}

/** 市场消费面能力行（icon_key 为资产读取面键；来源四元组供详情展示）。 */
export interface CapabilityMarketItem {
  capability_id: string;
  kind: string;
  publisher: string;
  display_name: string;
  summary: string | null;
  icon_key?: string | null;
  source_type?: string | null;
  source_external_id?: string | null;
  source_url?: string | null;
  source_license?: string | null;
  upstream_version?: string | null;
  last_synced_at?: string | null;
  versions: CapabilityMarketVersion[];
}

export function useCapabilityMarket(kind: string) {
  return useQuery({ queryKey: publicKey("capability-market", kind), queryFn: async (): Promise<AuthCallResult> => {
    const result = await window.uwork.capabilities.market(kind);
    if (result.status !== 200) throw new Error("能力市场读取失败");
    return result;
  } });
}

export function useInstalledCapabilities() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({ queryKey: accountKey(accountId, "capabilities-installed"), queryFn: async (): Promise<AuthCallResult> => {
    const result = await window.uwork.capabilities.installed();
    if (result.status !== 200) throw new Error("本地能力清单读取失败");
    return result;
  } });
}
