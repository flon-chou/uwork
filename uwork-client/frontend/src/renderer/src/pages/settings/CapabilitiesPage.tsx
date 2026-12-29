// 我的能力（设置中心）——已安装能力管理（2026-12-25 版式整改轮）：
// 行式条目与市场发现页同形制（图标＋名称＋一行截断描述＋右侧动作槽）；
// 本机版本落后市场最新版本时给「可更新」标记并提供更新动作；详情跳市场详情整页。

import { EllipsisOutlined, PlusOutlined } from "@ant-design/icons";
import { useQueryClient } from "@tanstack/react-query";
import { App, Button, Dropdown, Input, Segmented, Switch } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useAuthStore } from "../../authStore";
import { capabilityOriginLabel } from "../../copy/labels";
import {
  useCapabilityMarket,
  useInstalledCapabilities,
  type CapabilityMarketItem,
} from "../../queries/capabilities";
import { accountKey } from "../../queries/keys";
import { CapabilityAssetIcon, capabilityIconKey } from "../../components/CapabilityIcon";
import { CapabilityRow } from "../../components/CapabilityRow";
import {
  SettingsCard,
  SettingsEmpty,
  SettingsQueryState,
  SettingsSections,
} from "../../components/settings/SettingsLayout";
import { isUpdateAvailable } from "../../format/capabilityVersion";
import ConnectorAuthorizationModal, {
  statusText,
  type SecretConnectorRow,
} from "./ConnectorAuthorizationModal";
import OrphanCleanupModal from "./OrphanCleanupModal";

type CapabilityKind = "plugin" | "skill" | "connector";

interface InstalledCapability {
  capability_id: string;
  kind: CapabilityKind;
  version: string;
  origin: string;
  status: string;
  directory: string;
  name?: string;
  display_name?: string;
  summary?: string;
  installed_at?: string;
  enabled?: boolean;
  /** 引用登记（§3.9 references_json；卸载影响面数据源）。 */
  references?: Array<{ kind?: string; ref_id?: string }>;
}

/** 卸载影响面文案（§3.9/§3.18：引用校验结果在确认文案展示；不触碰客户端实体）。 */
export function uninstallImpact(references: InstalledCapability["references"]): string[] {
  const refs = references ?? [];
  const named = refs.filter(ref => ref.kind !== "direct");
  const lines = ["卸载后客户端不再装配该能力；已授权的凭证保留在本机安全存储（可重新安装沿用）"];
  if (named.length === 0) {
    lines.push("未发现插件/专家引用");
  } else {
    for (const ref of named) {
      lines.push(`被${ref.kind === "expert" ? "专家" : "插件"} ${ref.ref_id ?? "?"} 引用（卸载后其组件将显示缺失）`);
    }
  }
  lines.push("云端启用偏好中的该 ID 按未安装/已失效收敛，不静默装配");
  return lines;
}

/** 卸载响应组件去向（§3.9：kept_components 保留 / orphaned_components 孤儿，未自动删除）。 */
export interface UninstallOutcome {
  kept: string[];
  orphaned: string[];
}

export function uninstallOutcome(body: Record<string, unknown>): UninstallOutcome {
  const read = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
  return {
    kept: read(body.kept_components),
    orphaned: read(body.orphaned_components),
  };
}

/**
 * D11 展示元数据分层合并：市场来源行用云端运营维护值（市场缓存按 capability_id 命中即覆盖），
 * custom/其他来源行用本地清单值；云端不可达/未命中回退本地值（不报错、不白屏）。
 */
export function mergeDisplayMeta(
  row: { origin: string; display_name?: string; summary?: string },
  cloud: CapabilityMarketItem | undefined,
): { displayName: string; summary: string } {
  const localName = row.display_name ?? "";
  const localSummary = row.summary ?? "";
  if (row.origin !== "marketplace" || cloud === undefined) {
    return { displayName: localName, summary: localSummary };
  }
  return {
    displayName: cloud.display_name !== "" ? cloud.display_name : localName,
    summary: cloud.summary !== null && cloud.summary !== "" ? cloud.summary : localSummary,
  };
}

const KIND_LABEL: Record<CapabilityKind, string> = {
  plugin: "插件",
  skill: "技能",
  connector: "连接器",
};

/** 内置技能行引导文案（G3）：只给简短引导，不设独立创建器入口/按钮。 */
export function builtinSkillGuide(row: Pick<InstalledCapability, "capability_id" | "name" | "display_name">): string {
  const declared = row.name ?? row.display_name ?? "";
  if (declared === "plugin-creator") return "在对话中描述想创建的插件即可启动创建器";
  return "在对话中直接描述需求即可使用";
}

export function CapabilitiesPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const spaceId = searchParams.get("space_id");
  const queryClient = useQueryClient();
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const installed = useInstalledCapabilities();
  const { message, modal } = App.useApp();
  // 授权三态（C2）：经主进程 IPC 读取声明×存储状态（查询层棘轮：本页不用 useQuery）
  const [secretRows, setSecretRows] = useState<SecretConnectorRow[]>([]);
  // 声明面读取态：区分加载中/失败/行缺失与已加载，避免把未知态误判为无需授权
  const [secretState, setSecretState] = useState<"loading" | "ready" | "failed">("loading");
  const loadSecrets = async () => {
    if (accountId === null) return;
    const result = await window.uwork.capabilities.secrets.list(null);
    if (result.status === 200) {
      setSecretRows((result.body.connectors ?? []) as SecretConnectorRow[]);
      setSecretState("ready");
    } else {
      setSecretState("failed");
    }
  };
  useEffect(() => {
    setSecretRows([]);
    setSecretState("loading");
    void loadSecrets();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId]);
  const secretRowsOf = (capabilityId: string) =>
    secretRows.filter(row => row.capability_id === capabilityId);
  /** 授权入口：仅声明已加载且存在凭证键时隐藏；加载中/失败/行缺失保留入口（弹窗给错误提示）。 */
  const needsAuthEntry = (capabilityId: string): boolean => {
    if (secretState !== "ready") return true;
    const declared = secretRowsOf(capabilityId);
    if (declared.length === 0) return true;
    return declared.some(row => row.keys.length > 0);
  };
  const refreshSecrets = () => void loadSecrets();
  const [kind, setKind] = useState<CapabilityKind>("plugin");
  // 仅首次数据到达时按实际内容择默认页签；用户交互后不再因空计数强制切回
  const kindTouchedRef = useRef(false);
  const kindInitializedRef = useRef(false);
  const [search, setSearch] = useState("");
  const [authFor, setAuthFor] = useState<InstalledCapability | null>(null);
  const [orphanOpen, setOrphanOpen] = useState(false);
  const [updating, setUpdating] = useState<string | null>(null);
  // 展示元数据来源：市场（已发布能力）列表——D11 按 capability_id 合并（图标键/名称/摘要同源）
  const market = useCapabilityMarket(kind);
  const rows = (installed.data?.body.capabilities ?? []) as InstalledCapability[];
  const invalidate = () => void queryClient.invalidateQueries({
    queryKey: accountKey(accountId, "capabilities-installed"),
  });
  const marketMetaById = useMemo(() => {
    const map = new Map<string, CapabilityMarketItem>();
    const items = (market.data?.body.items ?? []) as CapabilityMarketItem[];
    for (const item of items) map.set(item.capability_id, item);
    return map;
  }, [market.data]);
  const mergedOf = (row: InstalledCapability) =>
    mergeDisplayMeta(row, marketMetaById.get(row.capability_id));
  const counts = useMemo(() => rows.reduce<Record<CapabilityKind, number>>((result, row) => {
    result[row.kind] += 1;
    return result;
  }, { plugin: 0, skill: 0, connector: 0 }), [rows]);

  useEffect(() => {
    if (kindInitializedRef.current || kindTouchedRef.current || rows.length === 0) return;
    kindInitializedRef.current = true;
    if (counts[kind] === 0) setKind(rows[0].kind);
  }, [counts, kind, rows]);

  const filtered = rows.filter((row) => row.kind === kind && (
    search.trim() === "" || (mergedOf(row).displayName || row.capability_id).includes(search.trim())
  ));
  const setEnabled = async (capabilityId: string, enabled: boolean) => {
    const result = await window.uwork.capabilities.setEnabled(capabilityId, enabled, spaceId);
    if (result.status === 200) invalidate();
    else message.error("启停失败，请重试");
  };
  const uninstall = (item: InstalledCapability) => {
    modal.confirm({
      title: `确认卸载 ${mergedOf(item).displayName || item.capability_id}`,
      okText: "卸载",
      okButtonProps: { danger: true },
      cancelText: "取消",
      content: (
        <ul /* style-dynamic：确认弹层影响面列表缩进 */ style={{ margin: 0, paddingLeft: 18 }}>
          {uninstallImpact(item.references).map(line => <li key={line}>{line}</li>)}
        </ul>
      ),
      onOk: async () => {
        const result = await window.uwork.capabilities.uninstall(item.capability_id);
        if (result.status === 200) {
          message.success("已卸载");
          invalidate();
          refreshSecrets();
          const outcome = uninstallOutcome(result.body);
          if (outcome.kept.length > 0 || outcome.orphaned.length > 0) {
            modal.info({
              title: "卸载完成 · 组件去向",
              content: (
                <div>
                  {outcome.kept.length > 0 && (
                    <p>保留组件（仍有引用或独立启用）：{outcome.kept.join("、")}</p>
                  )}
                  {outcome.orphaned.length > 0 && (
                    <p>
                      孤儿组件（已无引用，未自动删除，可在「清理孤儿」中确认清理）：
                      {outcome.orphaned.join("、")}
                    </p>
                  )}
                </div>
              ),
            });
          }
        } else {
          message.error(
            String((result.body as { detail?: string }).detail ?? "卸载失败，请重试"));
        }
      },
    });
  };
  /** 更新动作：装市场最新版本（复用安装端点，零新机制）。 */
  const update = async (item: InstalledCapability) => {
    const meta = marketMetaById.get(item.capability_id);
    const version = meta?.versions[0]?.version;
    if (meta === undefined || version === undefined) return;
    setUpdating(item.capability_id);
    try {
      const result = await window.uwork.capabilities.install({
        capability_id: item.capability_id,
        version,
        archive_sha256: meta.versions[0]?.archive_sha256,
      });
      if (result.status === 200) {
        message.success(`已更新 ${mergedOf(item).displayName || item.capability_id}`);
        invalidate();
      } else {
        message.error("更新失败，请重试");
      }
    } catch {
      message.error("更新失败，请检查网络后重试");
    } finally {
      setUpdating(null);
    }
  };

  const searchActive = search.trim() !== "";
  return (
    <SettingsSections>
      <SettingsCard className="uw-installed-card">
        <SettingsQueryState
          query={installed}
          empty={() => rows.length === 0}
          emptyText="暂无内容"
        >
          {() => (
            <>
              <div className="uw-installed-toolbar">
                <Segmented
                  aria-label="能力类型"
                  value={kind}
                  onChange={(next) => {
                    kindTouchedRef.current = true;
                    setKind(next as CapabilityKind);
                  }}
                  options={(["plugin", "skill", "connector"] as const).map((value) => ({
                    value,
                    label: `${KIND_LABEL[value]} ${counts[value]}`,
                  }))}
                />
                <div className="uw-page-head-actions">
                  <Input
                    className="uw-installed-search"
                    aria-label="搜索已安装能力"
                    allowClear
                    placeholder="搜索名称"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                  <Button onClick={() => setOrphanOpen(true)}>清理孤儿</Button>
                  <Button icon={<PlusOutlined aria-hidden />} onClick={() => navigate("/capabilities")}>
                    添加
                  </Button>
                </div>
              </div>
              <div className="uw-cap-list" role="list">
                {filtered.map((row) => {
                  const merged = mergedOf(row);
                  const meta = marketMetaById.get(row.capability_id);
                  const auth = row.kind === "connector" ? statusText(secretRowsOf(row.capability_id)) : null;
                  const summaryLine = merged.summary !== "" ? `${merged.summary} · ` : "";
                  const latest = meta?.versions[0]?.version;
                  const canUpdate = isUpdateAvailable(row.version, latest);
                  const title = merged.displayName !== "" ? merged.displayName : row.capability_id;
                  const builtin = row.origin === "builtin";
                  const description = builtin
                    ? `${merged.summary !== "" ? `${merged.summary} · ` : ""}内置 · ${builtinSkillGuide(row)}`
                    : `${summaryLine}${capabilityOriginLabel(row.origin)} · v${row.version}${auth ? ` · ${auth}` : ""}`;
                  return (
                    <CapabilityRow
                      key={row.capability_id}
                      icon={(
                        <CapabilityAssetIcon
                          className="uw-market-card-icon"
                          iconKey={meta === undefined ? null : capabilityIconKey(meta)}
                          kind={row.kind}
                          sourceType={meta?.source_type ?? null}
                        />
                      )}
                      title={(
                        <>
                          <span className="uw-cap-row-name">{title}</span>
                          {canUpdate && (
                            <span className="uw-cap-row-update">可更新</span>
                          )}
                        </>
                      )}
                      description={description}
                      actions={builtin ? undefined : (
                        <>
                          <Switch
                            size="small"
                            aria-label={`启用 ${title}`}
                            checked={row.enabled !== false}
                            onChange={(checked) => void setEnabled(row.capability_id, checked)}
                          />
                          <Dropdown
                            trigger={["click"]}
                            menu={{
                              items: [
                                ...(row.kind === "connector" && needsAuthEntry(row.capability_id)
                                  ? [{
                                    key: "authorize",
                                    label: "授权",
                                    onClick: () => setAuthFor(row),
                                  }]
                                  : []),
                                ...(canUpdate
                                  ? [{
                                    key: "update",
                                    label: "更新",
                                    disabled: updating === row.capability_id,
                                    onClick: () => void update(row),
                                  }]
                                  : []),
                                {
                                  key: "detail",
                                  label: "详情",
                                  onClick: () => navigate(
                                    `/capabilities/${row.kind}/${encodeURIComponent(row.capability_id)}`),
                                },
                                {
                                  key: "uninstall",
                                  label: "卸载",
                                  danger: true,
                                  onClick: () => uninstall(row),
                                },
                              ],
                            }}
                          >
                            <Button
                              size="small"
                              type="text"
                              icon={<EllipsisOutlined />}
                              aria-label={`操作 ${title}`}
                            />
                          </Dropdown>
                        </>
                      )}
                    />
                  );
                })}
                {filtered.length === 0 && (
                  <SettingsEmpty action={searchActive
                    ? <Button size="small" onClick={() => setSearch("")}>清除搜索</Button>
                    : undefined}>
                    {searchActive ? "没有匹配的能力" : "暂无内容"}
                  </SettingsEmpty>
                )}
              </div>
              {authFor && (
                <ConnectorAuthorizationModal
                  capabilityId={authFor.capability_id}
                  displayName={mergedOf(authFor).displayName || authFor.capability_id}
                  open={authFor !== null}
                  onClose={() => setAuthFor(null)}
                  onChanged={refreshSecrets}
                />
              )}
            </>
          )}
        </SettingsQueryState>
      </SettingsCard>
      <OrphanCleanupModal
        open={orphanOpen}
        onClose={() => setOrphanOpen(false)}
        onCleaned={() => {
          invalidate();
          refreshSecrets();
        }}
      />
    </SettingsSections>
  );
}