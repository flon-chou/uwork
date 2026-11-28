import { ApiOutlined, AppstoreOutlined, PlusOutlined, ThunderboltOutlined } from "@ant-design/icons";
import { useQueryClient } from "@tanstack/react-query";
import { Button, Input, Modal, Segmented, Typography, message } from "antd";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { useAuthStore } from "../../authStore";
import { capabilityOriginLabel } from "../../copy/labels";
import { useInstalledCapabilities } from "../../queries/capabilities";
import { accountKey } from "../../queries/keys";
import { DetailDrawer } from "../../components/ui/DetailDrawer";
import { QueryState } from "../../components/QueryState";
import { InstalledList, type InstalledListItem } from "../../components/InstalledList";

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
}

const KIND_LABEL: Record<CapabilityKind, string> = {
  plugin: "插件",
  skill: "技能",
  connector: "连接器",
};

const KIND_ICON: Record<CapabilityKind, ReactNode> = {
  plugin: <AppstoreOutlined />,
  skill: <ThunderboltOutlined />,
  connector: <ApiOutlined />,
};

export function CapabilitiesPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const installed = useInstalledCapabilities();
  const [kind, setKind] = useState<CapabilityKind>("plugin");
  const [search, setSearch] = useState("");
  const [detail, setDetail] = useState<InstalledCapability | null>(null);
  const rows = (installed.data?.body.capabilities ?? []) as InstalledCapability[];
  const invalidate = () => void queryClient.invalidateQueries({
    queryKey: accountKey(accountId, "capabilities-installed"),
  });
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
    Modal.confirm({
      title: "确认卸载",
      content: `卸载 ${item.display_name ?? item.capability_id}？`,
      okText: "卸载",
      cancelText: "取消",
      onOk: async () => {
        const result = await window.uwork.capabilities.uninstall(item.capability_id);
        if (result.status === 200) {
          message.success("已卸载");
          invalidate();
        } else {
          message.error("卸载失败，请重试");
        }
      },
    });
  };
  const items: InstalledListItem[] = filtered.map((row) => ({
    key: row.capability_id,
    title: row.display_name ?? row.capability_id,
    description: `${capabilityOriginLabel(row.origin)} · v${row.version}`,
    enabled: row.enabled,
    icon: KIND_ICON[row.kind],
  }));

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
            { key: "detail", label: "详情", onClick: () => setDetail(rows.find((row) => row.capability_id === item.key) ?? null) },
            { key: "uninstall", label: "卸载", danger: true, onClick: () => uninstall(rows.find((row) => row.capability_id === item.key) as InstalledCapability) },
          ]}
        />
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
