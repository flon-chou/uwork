import { Card, Tag, Typography, message } from "antd";
import { useState } from "react";
import { useInstalledCapabilities } from "../queries/capabilities";
import { capabilityOriginLabel } from "../copy/labels";
import { QueryState } from "./QueryState";
import { CardGrid } from "./ui/CardGrid";
import { CardTitleButton } from "./ui/CardTitleButton";
import { DangerButton } from "./ui/DangerButton";
import { DetailDrawer } from "./ui/DetailDrawer";

interface InstalledCapability {
  capability_id: string;
  kind: string;
  version: string;
  origin: string;
  status: string;
  directory: string;
  display_name?: string;
}

export default function InstalledCapabilitiesPanel() {
  const installed = useInstalledCapabilities();
  const [detail, setDetail] = useState<InstalledCapability | null>(null);
  const items = (installed.data?.body.capabilities ?? []) as InstalledCapability[];
  const uninstall = async (item: InstalledCapability) => {
    const result = await window.uwork.capabilities.uninstall(item.capability_id);
    if (result.status === 200) {
      message.success("已卸载");
      await installed.refetch();
    } else {
      message.error("卸载失败，请重试");
    }
  };
  return (
    <section aria-labelledby="installed-capabilities-title">
      <h2 id="installed-capabilities-title" className="uw-section-title">已安装能力</h2>
      <QueryState query={installed} empty={() => items.length === 0}>{() => (
        <CardGrid minItemWidth={280}>{items.map((item) => (
          <Card
            key={item.capability_id}
            title={<CardTitleButton onClick={() => setDetail(item)}>{item.display_name ?? item.capability_id}</CardTitleButton>}
            extra={<Tag>{capabilityOriginLabel(item.origin)}</Tag>}>
            <Typography.Text type="secondary">版本：{item.version}</Typography.Text>
            <div className="uw-card-actions">
              <DangerButton size="small" confirmTitle="确认卸载" confirmDescription={`卸载 ${item.display_name ?? item.capability_id}？`} onConfirm={() => uninstall(item)}>卸载</DangerButton>
            </div>
          </Card>
        ))}</CardGrid>
      )}</QueryState>
      <DetailDrawer open={detail !== null} title={detail ? `已安装 · ${detail.display_name ?? detail.capability_id}` : "详情"} onClose={() => setDetail(null)}>
        {detail && <><Typography.Text>版本：{detail.version}</Typography.Text><br /><Typography.Text>来源：{capabilityOriginLabel(detail.origin)}</Typography.Text></>}
      </DetailDrawer>
    </section>
  );
}
