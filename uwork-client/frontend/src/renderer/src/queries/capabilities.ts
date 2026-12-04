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

/** 连接器声明键（C7；零凭证值——配置态由主进程安全存储按 key_ref 合并）。 */
export interface InstalledCredentialKey {
  key: string;
  name: string;
  key_ref: string;
  target: "env" | "header";
  description: string;
  is_required: boolean;
  is_secret: boolean;
}

/** 插件组件声明（plugin.json；安装期已校验结构）。 */
export interface InstalledPluginComponent {
  capability_id: string;
  kind: string;
  version: string;
}

/** 已安装详情（C7：内核 GET /v1/capabilities/{id}/detail，内容读本地安装目录）。 */
export interface InstalledCapabilityDetail {
  capability_id: string;
  kind: string;
  version: string;
  origin: string;
  installed_at: string;
  display_name: string;
  summary: string;
  content: { filename: string; text: string; truncated: boolean };
  credential_keys: InstalledCredentialKey[];
  components: InstalledPluginComponent[];
}

export function useInstalledCapabilityDetail(capabilityId: string | null) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "capability-detail", capabilityId),
    enabled: capabilityId !== null,
    queryFn: async (): Promise<InstalledCapabilityDetail> => {
      const result = await window.uwork.capabilities.detail(capabilityId ?? "");
      if (result.status !== 200) throw new Error("能力详情读取失败");
      return result.body as unknown as InstalledCapabilityDetail;
    },
  });
}

/** 市场版本入口内容（C2 消费面：技能 SKILL.md／连接器 connector.json／插件 plugin.json）。 */
export interface CapabilityVersionContent {
  capability_id: string;
  version: string;
  kind: string;
  entry_file: string;
  content: string;
  size: number;
  truncated: boolean;
}

/** 市场详情内容预览（T1-6）：按 capability_id＋version 读消费面 C2 端点（仅 published）。 */
export function useCapabilityVersionContent(capabilityId: string | null, version: string | null) {
  return useQuery({
    queryKey: publicKey("capability-version-content", capabilityId, version),
    enabled: capabilityId !== null && version !== null,
    queryFn: async (): Promise<CapabilityVersionContent> => {
      const result = await window.uwork.capabilities.versionContent(
        capabilityId ?? "", version ?? "");
      if (result.status !== 200) throw new Error("能力内容读取失败");
      return result.body as unknown as CapabilityVersionContent;
    },
  });
}
