import { App, Button, Card, Space, Typography } from "antd";
import { useState } from "react";
import { Link } from "react-router";
import { useExpertMarket, useInstalledExperts } from "../queries/experts";
import { QueryState } from "../components/QueryState";
import { CardGrid } from "../components/ui/CardGrid";
import { CardTitleButton } from "../components/ui/CardTitleButton";
import { DetailDrawer } from "../components/ui/DetailDrawer";
import { EmptyStateArt } from "../components/ui/EmptyStateArt";

interface InstalledExpert { expert_id: string }
interface MarketExpert { expert_id: string; name: string; summary: string | null; definition_version: number }

export default function Experts() {
  const { message } = App.useApp();
  const installed = useInstalledExperts();
  const market = useExpertMarket();
  const [installing, setInstalling] = useState<string | null>(null);
  const [detail, setDetail] = useState<MarketExpert | null>(null);
  const experts = (installed.data?.body.experts ?? []) as InstalledExpert[];
  const installedOf = (id: string) => experts.some((expert) => expert.expert_id === id);
  const marketExperts = ((market.data?.body.items ?? []) as MarketExpert[]);
  const install = async (id: string) => {
    setInstalling(id);
    try {
      const result = await window.uwork.experts.install(id);
      if (result.status === 200) {
        message.success("安装完成，下一会话生效");
        await installed.refetch();
      } else {
        message.error("安装失败，请稍后重试");
      }
    } catch {
      message.error("安装失败，请稍后重试");
    } finally {
      setInstalling(null);
    }
  };
  return (
    <div className="uw-page uw-page-fill"><div className="uw-page-inner">
      <div className="uw-page-head">
        <div><h1 className="uw-page-title">专家</h1><p className="uw-page-sub">安装专家，快速复用专业能力。</p></div>
        <Link className="uw-page-link" to="/settings/experts">我的专家</Link>
      </div>
      <div className="uw-page-content">
        <QueryState
          query={market}
          empty={() => marketExperts.length === 0}
          emptyIcon={<EmptyStateArt />}
          emptyTitle="暂无专家"
          emptyDescription="专家上架后会显示在这里"
        >
          {() => (
            <>
              <h2 className="uw-section-title">市场</h2>
              <CardGrid minItemWidth={280}>{marketExperts.map((expert) => {
                const existing = installedOf(expert.expert_id);
                return (
                  <Card
                    key={expert.expert_id}
                    title={<Space size={4}><CardTitleButton onClick={() => setDetail(expert)}>{expert.name}</CardTitleButton>{existing && <Link to="/settings/experts" className="uw-market-chip uw-market-chip-success" data-testid={`installed-${expert.expert_id}`}>已安装</Link>}</Space>}
                    extra={<Typography.Text type="secondary">v{expert.definition_version}</Typography.Text>}>
                    <Typography.Paragraph type="secondary" ellipsis={{ rows: 2 }}>{expert.summary ?? "无简介"}</Typography.Paragraph>
                    <div className="uw-card-actions">
                      {!existing && (
                        <Button type="primary" size="small" loading={installing === expert.expert_id} disabled={installing !== null} onClick={() => void install(expert.expert_id)}>安装</Button>
                      )}
                    </div>
                  </Card>
                );
              })}</CardGrid>
            </>
          )}
        </QueryState>
      </div>
      <DetailDrawer open={detail !== null} title={detail?.name ?? "专家详情"} onClose={() => setDetail(null)}>
        {detail && <><Typography.Paragraph>{detail.summary}</Typography.Paragraph><Typography.Text>定义版本：{detail.definition_version}</Typography.Text></>}
      </DetailDrawer>
    </div></div>
  );
}
