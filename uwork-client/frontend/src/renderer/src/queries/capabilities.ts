import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "../authStore";
import { describeError } from "../copy/errors";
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
  /** 声明名（V38：入口清单 name；详情页标题在展示名缺失时回退展示）。 */
  name?: string | null;
  display_name: string;
  summary: string | null;
  /** 分类单值（§3.17 消费面下发；未分类为 null）。 */
  category_code?: string | null;
  /** 连接器需授权标记（消费面下发；非连接器恒 false）。 */
  requires_credential?: boolean;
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

/** 消费面分类字典行（§3.17：仅 published 分类；code/label/sort_order）。 */
export interface CapabilityMarketCategory {
  code: string;
  label: string;
  sort_order: number;
}

/** 消费面分类字典（按 kind 过滤 applies_to；仅 published）。 */
export function useCapabilityMarketCategories(kind: string) {
  return useQuery({
    queryKey: publicKey("capability-market-categories", kind),
    queryFn: async (): Promise<AuthCallResult> => {
      const result = await window.uwork.capabilities.marketCategories(kind);
      if (result.status !== 200) throw new Error("分类字典读取失败");
      return result;
    },
  });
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

/** 插件组件声明（标准容器固定位提取件＋com.uwork/hooks 插件绑定件）。 */
export interface InstalledPluginComponent {
  capability_id: string;
  kind: string;
  version: string;
  /** 声明名/显示名（缺失时回退 capability_id）。 */
  name?: string;
  display_name?: string;
  path?: string;
  /** true＝插件绑定件（命令/子代理/CLI/hooks，不提取）；false＝共享提取件。 */
  binding?: boolean;
}

/** 已安装详情（C7：内核 GET /v1/capabilities/{id}/detail，内容读本地安装目录）。 */
export interface InstalledCapabilityDetail {
  capability_id: string;
  kind: string;
  version: string;
  origin: string;
  installed_at: string;
  /** 声明名（V38：入口清单 name，缺失回退 display_name）。 */
  name?: string;
  display_name: string;
  summary: string;
  content: { filename: string; text: string; truncated: boolean };
  credential_keys: InstalledCredentialKey[];
  components: InstalledPluginComponent[];
  /** 自定义能力留档版本（.uwork-versions；新版本在前）。 */
  versions?: string[];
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

/** 导入预览的逐项授权要素（内核 parse_import_manifest 投影；values 多值，零制品正文）。 */
export interface CapabilityImportAuthorizationItem {
  label: string;
  values: string[];
}

/** 导入预览投影（§3.18 POST /v1/capabilities/import/preview）。 */
export interface CapabilityImportPreview {
  kind: "plugin" | "skill" | "connector";
  display_name: string;
  entries: string[];
  authorization: CapabilityImportAuthorizationItem[];
  /** 方言识别结论（标准容器为 standard；方言导入 S3 扩展）。 */
  dialect: string | null;
  /** 不支持组件跳过清单（逐项披露）。 */
  skipped: string[];
}

export interface CapabilityImportPreviewResult {
  preview: CapabilityImportPreview;
  /** 主进程已复制入 cache/import-staging/ 的暂存路径；确认导入时原样回传。 */
  archivePath: string;
}

function failureText(result: AuthCallResult): string {
  const error = describeError(result);
  return error.technicalDetail ?? error.message;
}

const IMPORT_KINDS = new Set(["plugin", "skill", "connector"]);

function parsePreviewResult(body: Record<string, unknown>): CapabilityImportPreviewResult {
  const archivePath = body.archive_path;
  const kind = body.kind;
  if (typeof archivePath !== "string" || archivePath === ""
    || typeof kind !== "string" || !IMPORT_KINDS.has(kind)) {
    throw new Error("预览结果异常，请重试");
  }
  const entries = Array.isArray(body.entries)
    ? body.entries.filter((entry): entry is string => typeof entry === "string")
    : [];
  const authorization = Array.isArray(body.authorization)
    ? body.authorization.flatMap((item): CapabilityImportAuthorizationItem[] => {
        if (typeof item !== "object" || item === null) return [];
        const { label, values } = item as { label?: unknown; values?: unknown };
        if (typeof label !== "string" || label === "") return [];
        // 与内核 values:string[] 对齐：逐元素过滤非串值，保留有标签的项（不静默丢项）
        return [{
          label,
          values: Array.isArray(values)
            ? values.filter((value): value is string => typeof value === "string")
            : [],
        }];
      })
    : [];
  const dialect = typeof body.dialect === "string" && body.dialect !== ""
    ? body.dialect
    : null;
  const skipped = Array.isArray(body.skipped)
    ? body.skipped.filter((item): item is string => typeof item === "string")
    : [];
  return {
    preview: {
      kind: kind as CapabilityImportPreview["kind"],
      display_name: typeof body.display_name === "string" ? body.display_name : "",
      entries,
      authorization,
      dialect,
      skipped,
    },
    archivePath,
  };
}

/** 导入预览（选择框在主进程；用户取消返回 null；失败抛可重试原因）。 */
export async function previewCapabilityImport(
  mode: "zip" | "directory",
): Promise<CapabilityImportPreviewResult | null> {
  const result = await window.uwork.capabilities.importPreview(mode);
  if (result.status !== 200) throw new Error(failureText(result));
  if (result.body.canceled === true) return null;
  return parsePreviewResult(result.body);
}

/** 确认导入（origin=custom、confirmed=true、method=import；成功＝installed 不自动启用）。 */
export async function importCapability(input: {
  archive_path: string;
  kind: string;
  display_name?: string;
}): Promise<void> {
  const result = await window.uwork.capabilities.import(input);
  if (result.status !== 200) throw new Error(failureText(result));
}

/** 连接器手动注册表单输入（§3.12.1 custom form；只收凭证键名，值走钥匙串）。 */
export interface ConnectorRegisterInput {
  display_name: string;
  mcp_type: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  env_keys?: string[];
  header_keys?: string[];
}

/** 连接器手动注册（主进程生成短 ID 与 env/headers key_ref，内核 _stage_form 落盘）。 */
export async function registerConnector(input: ConnectorRegisterInput): Promise<void> {
  const result = await window.uwork.capabilities.custom({ kind: "connector", ...input });
  if (result.status !== 200) throw new Error(failureText(result));
}

/** hooks handler 明细（统一清单；本地设置 UI 可展示命令，零正文红线约束日志/审计/诊断）。 */
export interface HookHandlerDetail {
  command: string;
  args: string[];
  matcher: string | null;
  timeout: number;
  async: boolean;
  enabled: boolean;
  shell: boolean;
  group?: number;
  handler?: number;
}

/** hooks 事件分组（计数＋handler 明细）。 */
export interface HookEventDetail {
  event: string;
  count: number;
  handlers: HookHandlerDetail[];
}

/** hooks 统一清单行（用户级＋插件，来源标注；GET /v1/capabilities/hooks）。 */
export interface HooksPluginRow {
  source: "user" | "plugin";
  plugin_id: string;
  plugin_name: string;
  display_name: string;
  plugin_enabled: boolean;
  binding_enabled: boolean;
  binding_id: string;
  events: HookEventDetail[];
  skipped: string[];
  error_code?: string;
}

export interface CapabilitiesHooksPayload {
  hooks: HooksPluginRow[];
  skipped: string[];
}

function parseHookHandler(value: unknown): HookHandlerDetail | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.command !== "string") return null;
  const args = Array.isArray(raw.args)
    ? raw.args.filter((a): a is string => typeof a === "string")
    : [];
  const timeout = typeof raw.timeout === "number" && Number.isFinite(raw.timeout)
    ? raw.timeout
    : 600;
  return {
    command: raw.command,
    args,
    matcher: typeof raw.matcher === "string" ? raw.matcher : null,
    timeout,
    async: raw.async === true,
    enabled: raw.enabled !== false,
    shell: raw.shell === true,
    ...(typeof raw.group === "number" && Number.isFinite(raw.group) ? { group: raw.group } : {}),
    ...(typeof raw.handler === "number" && Number.isFinite(raw.handler)
      ? { handler: raw.handler } : {}),
  };
}

function parseHooksPayload(body: Record<string, unknown>): CapabilitiesHooksPayload {
  const hooks = Array.isArray(body.hooks)
    ? body.hooks.flatMap((item): HooksPluginRow[] => {
      if (typeof item !== "object" || item === null || Array.isArray(item)) return [];
      const raw = item as Record<string, unknown>;
      if (typeof raw.plugin_id !== "string" || raw.plugin_id === "") return [];
      const events = Array.isArray(raw.events)
        ? raw.events.flatMap((entry): HookEventDetail[] => {
          if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return [];
          const event = entry as Record<string, unknown>;
          if (typeof event.event !== "string" || event.event === ""
            || typeof event.count !== "number" || !Number.isFinite(event.count)) return [];
          const handlers = Array.isArray(event.handlers)
            ? event.handlers
              .map(parseHookHandler)
              .filter((h): h is HookHandlerDetail => h !== null)
            : [];
          return [{ event: event.event, count: event.count, handlers }];
        })
        : [];
      const skipped = Array.isArray(raw.skipped)
        ? raw.skipped.filter((value): value is string => typeof value === "string")
        : [];
      const pluginName = typeof raw.plugin_name === "string" && raw.plugin_name !== ""
        ? raw.plugin_name : raw.plugin_id;
      const displayName = typeof raw.display_name === "string" && raw.display_name !== ""
        ? raw.display_name : pluginName;
      const isUser = raw.source === "user";
      return [{
        source: isUser ? "user" : "plugin",
        plugin_id: raw.plugin_id,
        plugin_name: pluginName,
        display_name: displayName,
        plugin_enabled: raw.plugin_enabled === true,
        binding_enabled: raw.binding_enabled === true,
        binding_id: typeof raw.binding_id === "string" && raw.binding_id !== ""
          ? raw.binding_id
          : isUser ? "user" : `plugin:${raw.plugin_id}:hooks.json`,
        events,
        skipped,
        ...(typeof raw.error_code === "string" ? { error_code: raw.error_code } : {}),
      }];
    })
    : [];
  const skipped = Array.isArray(body.skipped)
    ? body.skipped.filter((value): value is string => typeof value === "string")
    : [];
  return { hooks, skipped };
}

/** hooks 统一清单（§3.20.8）：用户级＋插件双源；启停走既有 capabilities.setEnabled。 */
export function useCapabilitiesHooks() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "capabilities-hooks"),
    queryFn: async (): Promise<CapabilitiesHooksPayload> => {
      const result = await window.uwork.capabilities.hooks();
      if (result.status !== 200) throw new Error("Hooks 配置读取失败");
      return parseHooksPayload(result.body);
    },
  });
}

/** 用户级 hooks 配置草稿（Claude 方言；整份提交保真，保留非 command 项与跳过项）。 */
export interface UserHookGroupDraft {
  matcher?: string;
  hooks: Record<string, unknown>[];
}

export interface UserHooksDraft {
  hooks: Record<string, UserHookGroupDraft[]>;
  state: Record<string, boolean>;
}

function parseUserHooks(body: Record<string, unknown>): UserHooksDraft {
  const hooks: Record<string, UserHookGroupDraft[]> = {};
  const hooksRaw = body.hooks;
  if (typeof hooksRaw === "object" && hooksRaw !== null && !Array.isArray(hooksRaw)) {
    for (const [event, groups] of Object.entries(hooksRaw as Record<string, unknown>)) {
      if (!Array.isArray(groups)) continue;
      // 保真保留原始组/ handler 位置（不压缩索引）：与统一清单原始位置键及服务端 state 键对齐，
      // 手改文件的非法组/非对象项占位保留，整份提交不丢内容、编辑/启停/删除命中正确位置。
      hooks[event] = groups.map((g): UserHookGroupDraft => {
        if (typeof g !== "object" || g === null || Array.isArray(g)) return { hooks: [] };
        const group = g as Record<string, unknown>;
        const rawHandlers = Array.isArray(group.hooks) ? group.hooks : [];
        const handlers = rawHandlers.map((h) =>
          typeof h === "object" && h !== null && !Array.isArray(h)
            ? h as Record<string, unknown>
            : {});
        return {
          ...(typeof group.matcher === "string" ? { matcher: group.matcher } : {}),
          hooks: handlers,
        };
      });
    }
  }
  const state: Record<string, boolean> = {};
  const stateRaw = body.state;
  if (typeof stateRaw === "object" && stateRaw !== null && !Array.isArray(stateRaw)) {
    for (const [key, value] of Object.entries(stateRaw as Record<string, unknown>)) {
      if (typeof value === "boolean") state[key] = value;
    }
  }
  return { hooks, state };
}

/** 用户级 hooks 读面（GET /v1/capabilities/hooks/user）：配置＋state；缺失＝空态。 */
export function useUserHooks() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "capabilities-hooks-user"),
    queryFn: async (): Promise<UserHooksDraft> => {
      const result = await window.uwork.capabilities.hooksUser();
      if (result.status !== 200) throw new Error("用户级 hooks 读取失败");
      return parseUserHooks(result.body);
    },
  });
}

/** 用户级整份保存（PUT /v1/capabilities/hooks/user）：失败抛可重试原因（草稿保留由页负责）。 */
export async function saveUserHooks(payload: UserHooksDraft): Promise<void> {
  const result = await window.uwork.capabilities.hooksUserSave(payload);
  if (result.status !== 200) throw new Error(failureText(result));
}

/** 插件 hooks 正文只读预览（GET /v1/capabilities/{plugin_id}/hooks；详情页消费）。 */
export async function hooksPluginBody(pluginId: string): Promise<AuthCallResult> {
  const result = await window.uwork.capabilities.hooksPluginBody(pluginId);
  if (result.status !== 200) throw new Error(failureText(result));
  return result;
}

/** 插件 hooks 正文投影（事件→handler command/args/extensions＋skipped；安全投影）。 */
export interface PluginHooksBodyView {
  events: {
    event: string;
    handlers: { command: string; args: string[]; extensions: Record<string, unknown> }[];
  }[];
  skipped: string[];
}

function parsePluginHooksBody(body: Record<string, unknown>): PluginHooksBodyView {
  const events = Array.isArray(body.events)
    ? body.events.flatMap((entry): PluginHooksBodyView["events"] => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return [];
      const event = entry as Record<string, unknown>;
      if (typeof event.event !== "string" || event.event === "") return [];
      const handlers = Array.isArray(event.handlers)
        ? event.handlers.flatMap((h): PluginHooksBodyView["events"][number]["handlers"] => {
          if (typeof h !== "object" || h === null || Array.isArray(h)) return [];
          const handler = h as Record<string, unknown>;
          if (typeof handler.command !== "string") return [];
          const args = Array.isArray(handler.args)
            ? handler.args.filter((a): a is string => typeof a === "string")
            : [];
          const extensions = typeof handler.extensions === "object"
            && handler.extensions !== null && !Array.isArray(handler.extensions)
            ? handler.extensions as Record<string, unknown>
            : {};
          return [{ command: handler.command, args, extensions }];
        })
        : [];
      return [{ event: event.event, handlers }];
    })
    : [];
  const skipped = Array.isArray(body.skipped)
    ? body.skipped.filter((s): s is string => typeof s === "string")
    : [];
  return { events, skipped };
}

/** 插件 hooks 正文只读查询（账号级；详情页预览消费，无 hooks 时 events/skipped 均空）。 */
export function usePluginHooksBody(pluginId: string) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "capability-hooks-body", pluginId),
    queryFn: async (): Promise<PluginHooksBodyView> => {
      const result = await hooksPluginBody(pluginId);
      return parsePluginHooksBody(result.body);
    },
  });
}
