import { SearchOutlined } from "@ant-design/icons";
import { Button, Input, Segmented, Typography, message } from "antd";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { capabilityOriginLabel } from "../copy/labels";
import { useCapabilityMarket, useInstalledCapabilities } from "../queries/capabilities";
import { useOrgMe } from "../queries/identity";
import { CardTitleButton } from "../components/ui/CardTitleButton";
import { DetailDrawer } from "../components/ui/DetailDrawer";

interface MarketItem {
  capability_id: string;
  kind: string;
  publisher: string;
  display_name: string;
  summary: string | null;
  versions: { version: string; archive_sha256: string; published_at: string | null }[];
}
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

/** 图标砖字形：名称首字符（拉丁字母取大写）。 */
function marketGlyph(name: string): string {
  return name.trim().charAt(0).toUpperCase();
}

export default function Capabilities() {
  const navigate = useNavigate();
  const [kind, setKind] = useState("plugin");
  const [search, setSearch] = useState("");
  const [installing, setInstalling] = useState<string | null>(null);
  const [detail, setDetail] = useState<MarketItem | null>(null);
  const market = useCapabilityMarket(kind);
  const installed = useInstalledCapabilities();
  const org = useOrgMe();
  const keyword = search.trim().toLowerCase();
  const marketItems = ((market.data?.body.items ?? []) as MarketItem[]).filter((item) =>
    `${item.display_name} ${item.summary ?? ""} ${item.publisher}`.toLowerCase().includes(keyword));
  const installedItems = (installed.data?.body.capabilities ?? []) as InstalledItem[];
  const installedOf = (id: string) => installedItems.find((item) => item.capability_id === id && item.status === "installed");
  const orgBody = org.data?.body as { organization?: { status?: string } | null; allowed_capability_ids?: string[] } | undefined;
  const unauthorized = (id: string) => orgBody?.organization?.status === "active" && orgBody.allowed_capability_ids != null && !orgBody.allowed_capability_ids.includes(id);
  const install = async (item: MarketItem) => {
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
        message.error(`安装失败（${result.status}）`);
      }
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
                  <span className="uw-market-card-icon" aria-hidden="true">{marketGlyph(item.display_name)}</span>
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
        {detail && (
          <>
            <Typography.Paragraph>{detail.summary ?? "无摘要"}</Typography.Paragraph>
            <Typography.Text>发布者：{detail.publisher}</Typography.Text><br />
            <Typography.Text>版本：{detail.versions[0]?.version ?? "—"}</Typography.Text>
          </>
        )}
      </DetailDrawer>
    </div></div>
  );
}