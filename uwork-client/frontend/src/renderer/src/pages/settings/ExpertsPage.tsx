import { PlusOutlined, TeamOutlined } from "@ant-design/icons";
import { useQueryClient } from "@tanstack/react-query";
import { App, Button, Input, Typography } from "antd";
import { useState } from "react";
import { useNavigate } from "react-router";
import { useAuthStore } from "../../authStore";
import { useInstalledExperts } from "../../queries/experts";
import { accountKey } from "../../queries/keys";
import { DetailDrawer } from "../../components/ui/DetailDrawer";
import { InstalledList, type InstalledListItem } from "../../components/InstalledList";
import {
  SettingsCard,
  SettingsQueryState,
  SettingsSections,
} from "../../components/settings/SettingsLayout";

interface InstalledExpert {
  expert_id: string;
  name: string;
  summary: string;
  definition_version: number;
  status: string;
  bindings: { kind: string; capability_id: string }[];
  authorization_statuses: { capability_id: string; state: string }[];
}

export function ExpertsPage() {
  const { message, modal } = App.useApp();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const installed = useInstalledExperts();
  const [search, setSearch] = useState("");
  const [detail, setDetail] = useState<InstalledExpert | null>(null);
  const experts = (installed.data?.body.experts ?? []) as InstalledExpert[];
  const invalidate = () => void queryClient.invalidateQueries({
    queryKey: accountKey(accountId, "experts-installed"),
  });
  const toggle = async (item: InstalledListItem, enabled: boolean) => {
    const result = enabled
      ? await window.uwork.experts.install(item.key)
      : await window.uwork.experts.uninstall(item.key, false);
    if (result.status === 200) invalidate();
    else message.error(enabled ? "启用失败，请重试" : "停用失败，请重试");
  };
  const remove = (expert: InstalledExpert) => {
    modal.confirm({
      title: "确认彻底移除专家",
      content: "将删除本地安装记录，绑定能力保留。",
      okText: "移除",
      cancelText: "取消",
      onOk: async () => {
        const result = await window.uwork.experts.uninstall(expert.expert_id, true);
        if (result.status === 200) {
          message.success("已移除");
          invalidate();
        } else {
          message.error("移除失败，请重试");
        }
      },
    });
  };
  const items: InstalledListItem[] = experts
    .filter((expert) => search.trim() === "" || expert.name.includes(search.trim()))
    .map((expert) => ({
      key: expert.expert_id,
      title: expert.name,
      description: expert.summary,
      enabled: expert.status !== "disabled",
      icon: <TeamOutlined />,
    }));

  return (
    <SettingsSections>
      <SettingsCard className="uw-installed-card">
        <SettingsQueryState
          query={installed}
          empty={() => experts.length === 0}
          emptyText="暂无内容（尚未安装专家）"
        >
          {() => (
            <>
              <div className="uw-installed-toolbar">
                <Typography.Text type="secondary">共 {experts.length} 位专家</Typography.Text>
                <div className="uw-page-head-actions">
                  <Input
                    className="uw-installed-search"
                    aria-label="搜索已安装专家"
                    allowClear
                    placeholder="搜索名称"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                  <Button icon={<PlusOutlined aria-hidden />} onClick={() => navigate("/experts")}>添加</Button>
                </div>
              </div>
              <InstalledList
                items={items}
                onToggle={toggle}
                emptyText={search.trim() !== "" ? "没有匹配的专家" : "暂无内容"}
                emptyAction={search.trim() !== ""
                  ? <Button size="small" onClick={() => setSearch("")}>清除搜索</Button>
                  : undefined}
                actionsFor={(item) => [
                  { key: "detail", label: "详情", onClick: () => setDetail(experts.find((expert) => expert.expert_id === item.key) ?? null) },
                  { key: "remove", label: "移除", danger: true, onClick: () => remove(experts.find((expert) => expert.expert_id === item.key) as InstalledExpert) },
                ]}
              />
              <DetailDrawer
                open={detail !== null}
                title={detail?.name ?? "专家详情"}
                onClose={() => setDetail(null)}
              >
                {detail && (
                  <>
                    <Typography.Paragraph>{detail.summary}</Typography.Paragraph>
                    <Typography.Text>定义版本：{detail.definition_version}</Typography.Text>
                    <br />
                    <Typography.Text>绑定能力：{detail.bindings.length} 项</Typography.Text>
                  </>
                )}
              </DetailDrawer>
            </>
          )}
        </SettingsQueryState>
      </SettingsCard>
    </SettingsSections>
  );
}
