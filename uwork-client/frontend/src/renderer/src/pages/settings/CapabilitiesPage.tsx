import { PlusOutlined } from "@ant-design/icons";
import { useQueryClient } from "@tanstack/react-query";
import { App, Button, Input, Segmented, Typography } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useAuthStore } from "../../authStore";
import { capabilityOriginLabel } from "../../copy/labels";
import {
  useCapabilityMarket,
  useInstalledCapabilities,
  type CapabilityMarketItem,
} from "../../queries/capabilities";
import { accountKey } from "../../queries/keys";
import { CapabilityDefaultIcon, capabilityDisplayType } from "../../components/CapabilityDefaultIcon";
import { DetailDrawer } from "../../components/ui/DetailDrawer";
import { QueryState } from "../../components/QueryState";
import { InstalledList, type InstalledListItem } from "../../components/InstalledList";
import ConnectorAuthorizationModal, {
  statusText,
  type SecretConnectorRow,
} from "./ConnectorAuthorizationModal";

type CapabilityKind = "plugin" | "skill" | "connector";

interface InstalledCapability {
  capability_id: string;
  kind: CapabilityKind;
  version: string;
  origin: string;
  status: string;
  directory: string;
  display_name?: string;
  enabled?: boolean;
  /** 引用登记（§3.9 references_json；卸载影响面数据源）。 */
  references?: Array<{ kind?: string; ref_id?: string }>;
}

/** 卸载影响面文案（§3.9/§3.18：引用校验结果在确认文案展示；不触碰客户端实体）。 */
export function uninstallImpact(references: InstalledCapability["references"]): string[] {
  const refs = references ?? [];
  const named = refs.filter(ref => ref.kind !== "direct");
  const lines = ["卸载后客户端不再装配该能力；已授权的凭证保留在本机安全存储（可重新安装沿用）"]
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

const KIND_LABEL: Record<CapabilityKind, string> = {
  plugin: "插件",
  skill: "技能",
  connector: "连接器",
};

/** 图标资产缓存（渲染层内存；键 → 数据 URL），同键不重复取数。 */
const iconDataUrlCache = new Map<string, string>();
/** 渲染层缓存上限（超限淘汰最早条目，避免长会话无限增长）。 */
const ICON_CACHE_LIMIT = 64;

function cacheIconDataUrl(iconKey: string, dataUrl: string): void {
  if (iconDataUrlCache.size >= ICON_CACHE_LIMIT) {
    const oldest = iconDataUrlCache.keys().next().value;
    if (oldest !== undefined) iconDataUrlCache.delete(oldest);
  }
  iconDataUrlCache.set(iconKey, dataUrl);
}

/** 取资产图标数据 URL（复用 D10a 主进程桥 capabilities:iconDataUrl）；无键/失败＝null。 */
export function useIconDataUrl(iconKey: string | null): string | null {
  // m3：状态携带键——URL 与所属键同存，渲染期即可判定是否属于当前键（不靠 effect 清空兜底）
  const [state, setState] = useState<{key: string; url: string} | null>(() => {
    if (iconKey === null) return null;
    const cached = iconDataUrlCache.get(iconKey);
    return cached === undefined ? null : {key: iconKey, url: cached};
  });
  // m4：请求代际——旧键的迟到响应不得覆盖新键状态
  const requestedKey = useRef<string | null>(iconKey);
  useEffect(() => {
    requestedKey.current = iconKey;
    if (iconKey === null) {
      setState(null);
      return;
    }
    const cached = iconDataUrlCache.get(iconKey);
    if (cached !== undefined) {
      setState({key: iconKey, url: cached});
      return;
    }
    // m4：换到未缓存的新键时先清空——不残留上一枚图标，等待新资产（期间回退类型默认）
    setState(null);
    let alive = true;
    void (async () => {
      try {
        const url = await window.uwork.capabilities.iconDataUrl(iconKey);
        if (typeof url !== "string" || !url.startsWith("data:image/")) return;
        cacheIconDataUrl(iconKey, url);
        if (alive && requestedKey.current === iconKey) setState({key: iconKey, url});
      } catch {
        // 取图失败（桥不可用/网络异常）：回退类型默认图标，不静默破图
      }
    })();
    return () => {
      alive = false;
    };
  }, [iconKey]);
  // m3：仅当状态键与当前键一致才返回 URL——换键后的首个渲染期即回退类型默认（消除残留一帧）
  return state !== null && state.key === iconKey ? state.url : null;
}

/**
 * 行图标（D1 三端同源）：能力级 icon_key → 版本 capability_json.icon_key → 四类默认 SVG；
 * 资产经 D10a 桥读取本地资产图标，取图失败/无图标回退类型默认（禁文字图标）。
 * sourceType 优先取市场映射（已安装行自身无 source_type；缺省按 MCP 连接器兜底）。
 */
function CapabilityRowIcon({
  iconKey,
  kind,
  sourceType,
}: {
  iconKey: string | null;
  kind: CapabilityKind;
  sourceType: string | null;
}) {
  const dataUrl = useIconDataUrl(iconKey);
  if (dataUrl !== null) {
    return (
      <img src={dataUrl} alt="" draggable={false}
        /* style-dynamic：资产图标铺满行图标位 */
        style={{width: "100%", height: "100%", objectFit: "contain"}} />
    );
  }
  return <CapabilityDefaultIcon type={capabilityDisplayType(kind, sourceType)} size={24} />;
}

/** 图标键解析（与管理端同源口径）：能力级 icon_key → 版本 capability_json.icon_key。 */
export function iconKeyOfItem(item: CapabilityMarketItem): string | null {
  if (typeof item.icon_key === "string" && item.icon_key !== "") return item.icon_key;
  const manifest = item.versions[0]?.capability_json;
  const versionKey = manifest?.["icon_key"];
  return typeof versionKey === "string" && versionKey !== "" ? versionKey : null;
}

export function CapabilitiesPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const installed = useInstalledCapabilities();
  const { message, modal } = App.useApp();
  // 授权三态（C2）：经主进程 IPC 读取声明×存储状态（查询层棘轮：本页不用 useQuery）
  const [secretRows, setSecretRows] = useState<SecretConnectorRow[]>([]);
  const loadSecrets = async () => {
    if (accountId === null) return;
    const result = await window.uwork.capabilities.secrets.list(null);
    if (result.status === 200) {
      setSecretRows((result.body.connectors ?? []) as SecretConnectorRow[]);
    }
  };
  useEffect(() => {
    void loadSecrets();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId]);
  const secretRowsOf = (capabilityId: string) =>
    secretRows.filter(row => row.capability_id === capabilityId);
  const refreshSecrets = () => void loadSecrets();
  const [kind, setKind] = useState<CapabilityKind>("plugin");
  const [search, setSearch] = useState("");
  const [detail, setDetail] = useState<InstalledCapability | null>(null);
  const [authFor, setAuthFor] = useState<InstalledCapability | null>(null);
  // 图标键来源：市场（已发布能力）列表——能力级 icon_key → 版本 capability_json.icon_key
  const market = useCapabilityMarket(kind);
  const rows = (installed.data?.body.capabilities ?? []) as InstalledCapability[];
  const invalidate = () => void queryClient.invalidateQueries({
    queryKey: accountKey(accountId, "capabilities-installed"),
  });
  const iconMetaById = useMemo(() => {
    const map = new Map<string, { iconKey: string | null; sourceType: string | null }>();
    const items = (market.data?.body.items ?? []) as CapabilityMarketItem[];
    for (const item of items) {
      map.set(item.capability_id, {
        iconKey: iconKeyOfItem(item),
        sourceType: item.source_type ?? null,
      });
    }
    return map;
  }, [market.data]);
  const counts = useMemo(() => rows.reduce<Record<CapabilityKind, number>>((result, row) => {
    result[row.kind] += 1;
    return result;
  }, { plugin: 0, skill: 0, connector: 0 }), [rows]);

  useEffect(() => {
    if (rows.length > 0 && counts[kind] === 0) setKind(rows[0].kind);
  }, [counts, kind, rows]);

  const filtered = rows.filter((row) => row.kind === kind && (
    search.trim() === "" || (row.display_name ?? row.capability_id).includes(search.trim())
  ));
  const setEnabled = async (item: InstalledListItem, enabled: boolean) => {
    const result = await window.uwork.capabilities.setEnabled(item.key, enabled);
    if (result.status === 200) invalidate();
    else message.error("启停失败，请重试");
  };
  const uninstall = (item: InstalledCapability) => {
    modal.confirm({
      title: `确认卸载 ${item.display_name ?? item.capability_id}`,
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
        } else {
          message.error(
            String((result.body as { detail?: string }).detail ?? "卸载失败，请重试"));
        }
      },
    });
  };
  const items: InstalledListItem[] = filtered.map((row) => {
    const auth = row.kind === "connector" ? statusText(secretRowsOf(row.capability_id)) : null;
    const iconMeta = iconMetaById.get(row.capability_id);
    return {
      key: row.capability_id,
      title: row.display_name ?? row.capability_id,
      // 连接器行展示授权三态（§3.10 D12）；图标消费 icon_key 资产，取图失败回退四类默认（D1/D3）
      description: `${capabilityOriginLabel(row.origin)} · v${row.version}${auth ? ` · ${auth}` : ""}`,
      enabled: row.enabled,
      icon: (
        <CapabilityRowIcon
          iconKey={iconMeta?.iconKey ?? null}
          kind={row.kind}
          sourceType={iconMeta?.sourceType ?? null}
        />
      ),
    };
  });

  return (
    <QueryState query={installed} empty={() => rows.length === 0}>{() => (
      <>
        <div className="uw-installed-toolbar">
          <Segmented
            aria-label="能力类型"
            value={kind}
            onChange={(next) => setKind(next as CapabilityKind)}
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
            <Button icon={<PlusOutlined aria-hidden />} onClick={() => navigate("/capabilities")}>添加</Button>
          </div>
        </div>
        <InstalledList
          items={items}
          onToggle={setEnabled}
          actionsFor={(item) => [
            ...(rows.find((row) => row.capability_id === item.key)?.kind === "connector"
              ? [{
                  key: "authorize",
                  label: "授权",
                  onClick: () => setAuthFor(
                    rows.find((row) => row.capability_id === item.key) ?? null),
                }]
              : []),
            { key: "detail", label: "详情", onClick: () => setDetail(rows.find((row) => row.capability_id === item.key) ?? null) },
            { key: "uninstall", label: "卸载", danger: true, onClick: () => uninstall(rows.find((row) => row.capability_id === item.key) as InstalledCapability) },
          ]}
        />
        {authFor && (
          <ConnectorAuthorizationModal
            capabilityId={authFor.capability_id}
            displayName={authFor.display_name ?? authFor.capability_id}
            open={authFor !== null}
            onClose={() => setAuthFor(null)}
            onChanged={refreshSecrets}
          />
        )}
        <DetailDrawer
          open={detail !== null}
          title={detail ? `已安装 · ${detail.display_name ?? detail.capability_id}` : "详情"}
          onClose={() => setDetail(null)}
        >
          {detail && (
            <>
              <Typography.Text>版本：{detail.version}</Typography.Text>
              <br />
              <Typography.Text>来源：{capabilityOriginLabel(detail.origin)}</Typography.Text>
            </>
          )}
        </DetailDrawer>
      </>
    )}</QueryState>
  );
}
