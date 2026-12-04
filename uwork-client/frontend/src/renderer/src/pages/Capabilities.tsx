import { SearchOutlined } from "@ant-design/icons";
import { App as AntdApp, Button, Input, Segmented, Typography } from "antd";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { capabilityOriginLabel } from "../copy/labels";
import { formatDateTime } from "../format/datetime";
import {
  useCapabilityMarket,
  useInstalledCapabilities,
  type CapabilityMarketItem,
} from "../queries/capabilities";
import { useOrgMe } from "../queries/identity";
import { CardTitleButton } from "../components/ui/CardTitleButton";
import { CapabilityDefaultIcon, capabilityDisplayType } from "../components/CapabilityDefaultIcon";
import { DetailDrawer } from "../components/ui/DetailDrawer";

interface InstalledItem {
  capability_id: string;
  kind: string;
  version: string;
  origin: string;
  status: string;
  directory: string;
  display_name?: string;
}
const KINDS = [
  { key: "plugin", label: "插件" },
  { key: "skill", label: "技能" },
  { key: "connector", label: "连接器" },
];
const KIND_LABEL: Record<string, string> = { plugin: "插件", skill: "技能", connector: "连接器" };

/** 资产图标键解析（管理端同源口径）：能力级 icon_key → 版本 capability_json.icon_key。 */
export function capabilityIconKey(item: CapabilityMarketItem): string | null {
  if (typeof item.icon_key === "string" && item.icon_key !== "") return item.icon_key;
  const manifest = item.versions[0]?.capability_json;
  const versionKey = manifest?.["icon_key"];
  return typeof versionKey === "string" && versionKey !== "" ? versionKey : null;
}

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

/** 取资产图标数据 URL（主进程持登录态读云端读取面）；无键/失败＝null（回退类型默认）。 */
function useIconDataUrl(iconKey: string | null): string | null {
  const [dataUrl, setDataUrl] = useState<string | null>(
    iconKey === null ? null : iconDataUrlCache.get(iconKey) ?? null);
  useEffect(() => {
    if (iconKey === null) {
      setDataUrl(null);
      return;
    }
    const cached = iconDataUrlCache.get(iconKey);
    if (cached !== undefined) {
      setDataUrl(cached);
      return;
    }
    let alive = true;
    void (async () => {
      try {
        const url = await window.uwork.capabilities.iconDataUrl(iconKey);
        if (typeof url !== "string" || !url.startsWith("data:image/")) return;
        cacheIconDataUrl(iconKey, url);
        if (alive) setDataUrl(url);
      } catch {
        // 取图失败（桥不可用/网络异常）：回退类型默认图标，不静默破图
      }
    })();
    return () => {
      alive = false;
    };
  }, [iconKey]);
  return dataUrl;
}

function CapabilityIconMark({ item, className }: { item: CapabilityMarketItem; className: string }) {
  const dataUrl = useIconDataUrl(capabilityIconKey(item));
  const asset = dataUrl !== null;
  return (
    <span
      className={`${className} uw-capability-icon--${asset ? "asset" : "default"}`}
      aria-hidden="true"
    >
      {asset
        ? <img src={dataUrl} alt="" draggable={false}
          /* style-dynamic：资产图标直渲、占满图标位（无底无内边距不裁切，F2） */
          style={{width: "100%", height: "100%", objectFit: "contain"}} />
        : <CapabilityDefaultIcon
            type={capabilityDisplayType(item.kind, item.source_type)}
            size={24}
          />}
    </span>
  );
}

/** 安装失败的可重试原因（不透传服务端原文，client-ui §6.3）。 */
function installFailureMessage(status: number): string {
  if (status === 401) return "登录已失效，请重新登录";
  if (status === 403) return "组织未授权，请联系管理员";
  if (status === 404) return "能力不存在或已下架";
  if (status >= 500) return "服务暂不可用，请稍后重试";
  return "安装失败，请重试";
}

/** 制品摘要短码：完整 hash 展示前 12 位。 */
function shortDigest(value: string): string {
  return value.length > 12 ? `${value.slice(0, 12)}…` : value;
}

export default function Capabilities() {
  // antd App 容器提供主题化反馈（D10c：静态 message 不吃主题 context）
  return (
    <AntdApp component={false}>
      <CapabilitiesView />
    </AntdApp>
  );
}

function CapabilitiesView() {
  const { message } = AntdApp.useApp();
  const navigate = useNavigate();
  const [kind, setKind] = useState("plugin");
  const [search, setSearch] = useState("");
  const [installing, setInstalling] = useState<string | null>(null);
  const [detail, setDetail] = useState<CapabilityMarketItem | null>(null);
  const market = useCapabilityMarket(kind);
  const installed = useInstalledCapabilities();
  const org = useOrgMe();
  const keyword = search.trim().toLowerCase();
  const marketItems = ((market.data?.body.items ?? []) as CapabilityMarketItem[]).filter((item) =>
    `${item.display_name} ${item.summary ?? ""} ${item.publisher}`.toLowerCase().includes(keyword));
  const installedItems = (installed.data?.body.capabilities ?? []) as InstalledItem[];
  const installedOf = (id: string) => installedItems.find((item) => item.capability_id === id && item.status === "installed");
  const orgBody = org.data?.body as { organization?: { status?: string } | null; allowed_capability_ids?: string[] } | undefined;
  const unauthorized = (id: string) => orgBody?.organization?.status === "active" && orgBody.allowed_capability_ids != null && !orgBody.allowed_capability_ids.includes(id);
  const install = async (item: CapabilityMarketItem) => {
    const version = item.versions[0]?.version;
    if (version === undefined) return;
    setInstalling(item.capability_id);
    try {
      const result = await window.uwork.capabilities.install({
        capability_id: item.capability_id,
        version,
        archive_sha256: item.versions[0]?.archive_sha256,
      });
      if (result.status === 200) {
        message.success(`已安装 ${item.display_name}`);
        await installed.refetch();
      } else {
        message.error(installFailureMessage(result.status));
      }
    } catch {
      message.error("安装失败，请检查网络后重试");
    } finally {
      setInstalling(null);
    }
  };
  return (
    <div className="uw-page"><div className="uw-page-inner">
      <div className="uw-page-head">
        <div><h1 className="uw-page-title">能力市场</h1><p className="uw-page-sub">插件 · 技能 · 连接器</p></div>
        <Link className="uw-page-link" to="/settings/capabilities">我的能力</Link>
      </div>
      <div className="uw-market-toolbar">
        <Segmented
          aria-label="能力类别"
          className="uw-market-seg"
          value={kind}
          onChange={setKind}
          options={KINDS.map((item) => ({ label: item.label, value: item.key }))}
        />
        <Input
          className="uw-market-search"
          prefix={<SearchOutlined />}
          allowClear
          placeholder="搜索名称、摘要或发布者"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      {market.isPending ? (
        <div className="uw-market-grid" role="status" aria-label="能力市场加载中">
          {Array.from({ length: 8 }, (_, index) => <div key={index} className="uw-market-skeleton" />)}
        </div>
      ) : market.isError ? (
        <div className="uw-market-alert" role="alert">
          <div className="uw-market-alert-text">
            <span className="uw-market-alert-title">能力市场读取失败</span>
            <span className="uw-market-alert-desc">请检查网络连接后重试。</span>
          </div>
          <Button size="small" onClick={() => void market.refetch()}>重试</Button>
        </div>
      ) : marketItems.length === 0 ? (
        <div className="uw-market-zone">
          <span>{keyword === "" ? "能力市场暂无可用能力" : "没有匹配的能力"}</span>
          {keyword !== "" && (
            <button type="button" className="uw-market-zone-action" onClick={() => setSearch("")}>清除搜索</button>
          )}
        </div>
      ) : (
        <div className="uw-market-grid">
          {marketItems.map((item) => {
            const existing = installedOf(item.capability_id);
            const blocked = unauthorized(item.capability_id);
            const version = item.versions[0]?.version;
            return (
              <article key={item.capability_id} className="uw-market-card" data-testid="market-card">
                <div className="uw-market-card-head">
                  <CapabilityIconMark item={item} className="uw-market-card-icon" />
                  <div className="uw-market-card-headtext">
                    <CardTitleButton onClick={() => setDetail(item)}>{item.display_name}</CardTitleButton>
                    <div className="uw-market-chips">
                      <span className="uw-market-chip uw-market-chip-kind">{KIND_LABEL[item.kind] ?? item.kind}</span>
                      <span className="uw-market-chip uw-market-chip-neutral">{capabilityOriginLabel(existing?.origin ?? "marketplace")}</span>
                      {existing
                        ? <span className="uw-market-chip uw-market-chip-success">已安装</span>
                        : !blocked && <span className="uw-market-chip uw-market-chip-neutral">可安装</span>}
                      {blocked && <span className="uw-market-chip uw-market-chip-warning">组织未授权</span>}
                      {version !== undefined && <span className="uw-market-chip uw-market-chip-neutral">v{version}</span>}
                    </div>
                  </div>
                </div>
                <p className="uw-market-card-desc">{item.summary ?? "无摘要"}</p>
                {blocked && <p className="uw-market-card-hint">安装需组织管理员授权</p>}
                <div className="uw-market-card-foot">
                  <span className="uw-market-card-meta">
                    发布者：{item.publisher}{version !== undefined ? ` · v${version}` : ""}
                  </span>
                  <div className="uw-market-card-actions">
                    {existing ? (
                      <Button
                        size="small"
                        type="text"
                        data-testid={`installed-${item.capability_id}`}
                        onClick={() => navigate("/settings/capabilities")}
                      >
                        已安装
                      </Button>
                    ) : (
                      <Button
                        size="small"
                        type="primary"
                        title={blocked ? "安装需组织管理员授权" : undefined}
                        loading={installing === item.capability_id}
                        disabled={blocked || installing !== null}
                        onClick={() => void install(item)}
                      >
                        安装
                      </Button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
      <DetailDrawer open={detail !== null} title={detail?.display_name ?? "详情"} onClose={() => setDetail(null)}>
        {detail && <CapabilityDetail item={detail} />}
      </DetailDrawer>
    </div></div>
  );
}

/** 详情（D10b）：图标／来源／许可／版本历史／制品摘要。 */
function CapabilityDetail({ item }: { item: CapabilityMarketItem }) {
  const latest = item.versions[0];
  return (
    <div className="uw-market-detail">
      <div className="uw-market-detail-head">
        <CapabilityIconMark item={item} className="uw-market-card-icon uw-market-detail-icon" />
        <div className="uw-market-chips">
          <span className="uw-market-chip uw-market-chip-kind">{KIND_LABEL[item.kind] ?? item.kind}</span>
          <span className="uw-market-chip uw-market-chip-neutral">{capabilityOriginLabel(item.source_type ?? "marketplace")}</span>
          {latest !== undefined && <span className="uw-market-chip uw-market-chip-neutral">v{latest.version}</span>}
        </div>
      </div>
      <Typography.Paragraph className="uw-market-detail-desc">
        {item.summary ?? "无摘要"}
      </Typography.Paragraph>
      <dl className="uw-market-facts">
        <div className="uw-market-fact"><dt>发布者</dt><dd>{item.publisher}</dd></div>
        <div className="uw-market-fact">
          <dt>来源</dt>
          <dd>{item.source_type ? capabilityOriginLabel(item.source_type) : "能力市场"}</dd>
        </div>
        {item.source_external_id != null && item.source_external_id !== "" && (
          <div className="uw-market-fact"><dt>来源标识</dt><dd className="uw-market-mono">{item.source_external_id}</dd></div>
        )}
        {item.upstream_version != null && item.upstream_version !== "" && (
          <div className="uw-market-fact"><dt>上游版本</dt><dd className="uw-market-mono">{item.upstream_version}</dd></div>
        )}
        {item.source_url != null && item.source_url !== "" && (
          <div className="uw-market-fact"><dt>来源地址</dt><dd className="uw-market-mono">{item.source_url}</dd></div>
        )}
        <div className="uw-market-fact"><dt>许可</dt><dd>{item.source_license ?? "未声明"}</dd></div>
        {item.last_synced_at != null && item.last_synced_at !== "" && (
          <div className="uw-market-fact"><dt>最近同步</dt><dd>{formatDateTime(item.last_synced_at)}</dd></div>
        )}
      </dl>
      <div className="uw-market-detail-section">版本历史</div>
      {item.versions.length === 0 ? (
        <Typography.Text type="secondary">暂无已发布版本</Typography.Text>
      ) : (
        <ul className="uw-market-versions">
          {item.versions.map((version) => (
            <li key={version.version} className="uw-market-version">
              <div className="uw-market-version-head">
                <span className="uw-market-version-tag">v{version.version}</span>
                <span className="uw-market-version-time">
                  {version.published_at != null ? formatDateTime(version.published_at) : "未记录发布时间"}
                </span>
              </div>
              <div className="uw-market-version-meta">
                <span>制品摘要 SHA-256 · <span className="uw-market-mono">{shortDigest(version.archive_sha256)}</span></span>
                <span>{version.signature != null && version.signature !== "" ? "签名已下发" : "未签名"}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
