import { Badge, Button, Card, Input, Segmented, Space, Tag, Typography, message } from "antd";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { capabilityOriginLabel } from "../copy/labels";
import { useCapabilityMarket, useInstalledCapabilities } from "../queries/capabilities";
import { useOrgMe } from "../queries/identity";
import { QueryState } from "../components/QueryState";
import { CardGrid } from "../components/ui/CardGrid";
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

export default function Capabilities() {
  const navigate = useNavigate();
  const [kind, setKind] = useState("plugin");
  const [search, setSearch] = useState("");
  const [installing, setInstalling] = useState<string | null>(null);
  const [detail, setDetail] = useState<MarketItem | null>(null);
  const market = useCapabilityMarket(kind);
  const installed = useInstalledCapabilities();
  const org = useOrgMe();
  const marketItems = ((market.data?.body.items ?? []) as MarketItem[]).filter((item) =>
    `${item.display_name} ${item.summary ?? ""} ${item.publisher}`.toLowerCase().includes(search.toLowerCase()));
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
        <Link className="uw-page-link" to="/library?type=capability">我的能力</Link>
      </div>
      <Segmented
        aria-label="能力类别"
        className="uw-market-segment"
        value={kind}
        onChange={setKind}
        options={KINDS.map((item) => ({ label: item.label, value: item.key }))}
      />
      <Input.Search className="uw-search-field" placeholder="搜索名称、摘要或发布者" value={search} onChange={(event) => setSearch(event.target.value)} />
      <QueryState query={market} empty={() => marketItems.length === 0}>{() => (
        <CardGrid minItemWidth={280}>{marketItems.map((item) => {
          const existing = installedOf(item.capability_id);
          const blocked = unauthorized(item.capability_id);
          return (
            <Card
              key={item.capability_id}
              title={<Space size={4}><CardTitleButton onClick={() => setDetail(item)}>{item.display_name}</CardTitleButton>{existing && <button type="button" data-testid={`installed-${item.capability_id}`} onClick={() => navigate("/library?type=capability")}><Badge count="已安装" /></button>}</Space>}
              extra={<Tag>{capabilityOriginLabel(existing?.origin ?? "marketplace")}</Tag>}>
              <Typography.Paragraph type="secondary" ellipsis={{ rows: 2 }}>{item.summary ?? "无摘要"}</Typography.Paragraph>
              <Typography.Text type="secondary">发布者：{item.publisher}</Typography.Text><br />
              <Typography.Text type="secondary">版本：{item.versions[0]?.version ?? "—"}</Typography.Text>
              {blocked && <><Typography.Text type="warning">组织未授权</Typography.Text><Typography.Text type="secondary">安装需组织管理员授权</Typography.Text></>}
              <div className="uw-card-actions">
                <Button type="primary" size="small" loading={installing === item.capability_id} disabled={blocked || existing !== undefined || installing !== null} onClick={() => void install(item)}>{existing ? "已安装" : "安装"}</Button>
              </div>
            </Card>
          );
        })}</CardGrid>
      )}</QueryState>
      <DetailDrawer open={detail !== null} title={detail?.display_name ?? "详情"} onClose={() => setDetail(null)}>
        {detail && <><Typography.Paragraph>{detail.summary}</Typography.Paragraph><Typography.Text>发布者：{detail.publisher}</Typography.Text><br /><Typography.Text>版本：{detail.versions[0]?.version}</Typography.Text></>}
      </DetailDrawer>
    </div></div>
  );
}
