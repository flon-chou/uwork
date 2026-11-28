import { Badge, Button, Card, Space, Typography, message } from "antd";
import { useState } from "react";
import { useInstalledExperts } from "../queries/experts";
import { QueryState } from "../components/QueryState";
import { CardGrid } from "../components/ui/CardGrid";
import { CardTitleButton } from "../components/ui/CardTitleButton";
import { DangerButton } from "../components/ui/DangerButton";
import { DetailDrawer } from "../components/ui/DetailDrawer";
import { expertStatusLabel } from "../copy/labels";

interface InstalledExpert {
  expert_id: string;
  name: string;
  summary: string;
  definition_version: number;
  status: string;
  bindings: { kind: string; capability_id: string }[];
  authorization_statuses: { capability_id: string; state: string }[];
}

export default function InstalledExpertsPanel() {
  const installed = useInstalledExperts();
  const [checking, setChecking] = useState(false);
  const [detail, setDetail] = useState<InstalledExpert | null>(null);
  const experts = (installed.data?.body.experts ?? []) as InstalledExpert[];
  const refresh = async () => { await installed.refetch(); };
  const uninstall = async (expert: InstalledExpert, purge: boolean) => {
    const result = await window.uwork.experts.uninstall(expert.expert_id, purge);
    if (result.status === 200) {
      message.success(purge ? "已移除" : "已停用");
      await refresh();
    } else {
      message.error("操作失败，请稍后重试");
    }
  };
  const check = async () => {
    if (experts.length === 0) return;
    setChecking(true);
    try {
      const result = await window.uwork.experts.versionCheck(
        experts.map((expert) => ({ expert_id: expert.expert_id, definition_version: expert.definition_version })),
      );
      if (result.status === 200) {
        const changes = (result.body.changes as { changed: boolean }[]) ?? [];
        message.info(changes.some((item) => item.changed) ? "专家定义已更新，下一轮对话生效" : "已是最新定义");
        await refresh();
      } else {
        message.error("检查失败，请联网后重试");
      }
    } finally {
      setChecking(false);
    }
  };
  return (
    <section aria-labelledby="installed-experts-title">
      <div className="uw-page-head">
        <h2 id="installed-experts-title" className="uw-section-title">已安装专家</h2>
        <Button size="large" loading={checking} disabled={experts.length === 0} onClick={() => void check()}>检查定义更新</Button>
      </div>
      <QueryState query={installed} empty={() => experts.length === 0}>{() => (
        <CardGrid minItemWidth={280}>{experts.map((expert) => (
          <Card
            key={expert.expert_id}
            title={<Space size={4}><CardTitleButton onClick={() => setDetail(expert)}>{expert.name}</CardTitleButton>{expert.authorization_statuses.some((item) => item.state !== "authorized") && <Badge count="缺授权" data-testid={`auth-${expert.expert_id}`} />}</Space>}
            extra={<Typography.Text type="secondary">v{expert.definition_version}</Typography.Text>}>
            <Typography.Paragraph type="secondary" ellipsis={{ rows: 2 }}>{expert.summary}</Typography.Paragraph>
            <Typography.Text type="secondary">绑定 {expert.bindings.length} 项能力</Typography.Text>
            {expert.authorization_statuses.some((item) => item.state !== "authorized") && <Typography.Text type="warning">部分能力尚未授权，请先在连接器中完成授权。</Typography.Text>}
            <div className="uw-card-actions">
              <DangerButton danger={false} size="small" confirmTitle="确认停用专家" confirmDescription="停用后保留名称与绑定关系。" onConfirm={() => uninstall(expert, false)}>停用</DangerButton>
              <DangerButton size="small" confirmTitle="确认彻底移除专家" confirmDescription="将删除本地安装记录，绑定能力保留。" onConfirm={() => uninstall(expert, true)}>移除</DangerButton>
            </div>
          </Card>
        ))}</CardGrid>
      )}</QueryState>
      <DetailDrawer open={detail !== null} title={detail?.name ?? "专家详情"} onClose={() => setDetail(null)}>
        {detail && <><Typography.Paragraph>{detail.summary}</Typography.Paragraph><Typography.Text>定义版本：{detail.definition_version}</Typography.Text><br /><Typography.Text>绑定能力：{detail.bindings.length} 项</Typography.Text><br /><Typography.Text>状态：{expertStatusLabel(detail.status)}</Typography.Text></>}
      </DetailDrawer>
    </section>
  );
}
