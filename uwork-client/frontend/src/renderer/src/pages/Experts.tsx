// 专家页（T-b08；US-CLI-30/31/32 客户端半边；§4.10 场景界面面）：
// 本地安装清单（授权三态「缺授权」徽标）＋市场列表安装入口＋卸载（disabled 留
// schema/绑定）＋purge 二次确认＋版本探测刷新（变更下一轮生效提示）。
// 人设正文只在内核内存（§4.2），本页零人设数据处理。

import {Alert, Badge, Button, Card, List, Modal, Space, Typography, message} from "antd";
import {useEffect, useState} from "react";
import "./experts.css";

interface InstalledExpert {
  expert_id: string;
  name: string;
  summary: string;
  definition_version: number;
  status: string;
  bindings: {kind: string; capability_id: string}[];
  authorization_statuses: {capability_id: string; state: string}[];
}

interface MarketExpert {
  expert_id: string;
  name: string;
  summary: string | null;
  definition_version: number;
}

export default function Experts() {
  const [installed, setInstalled] = useState<InstalledExpert[] | null>(null);
  const [market, setMarket] = useState<MarketExpert[]>([]);
  const [installing, setInstalling] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refreshInstalled = async (): Promise<void> => {
    const result = await window.uwork.experts.installed();
    if (result.status === 200) {
      setInstalled((result.body.experts as InstalledExpert[]) ?? []);
    }
  };

  useEffect(() => {
    void (async () => {
      await refreshInstalled();
      const marketResult = await window.uwork.experts.market();
      if (marketResult.status === 200) {
        setMarket(((marketResult.body.items as MarketExpert[]) ?? []));
      }
    })();
  }, []);

  const onInstall = async (expertId: string): Promise<void> => {
    setInstalling(expertId);
    try {
      const result = await window.uwork.experts.install(expertId);
      if (result.status === 200) {
        const body = result.body as {
          authorization_statuses?: {state: string}[];
          backfilled?: string[];
        };
        const pending = (body.authorization_statuses ?? [])
          .some((item) => item.state !== "authorized");
        message.success(
          pending ? "安装完成，请完成连接器授权后使用" : "安装完成（下一会话生效）");
        await refreshInstalled();
      } else {
        const detail = (result.body as {detail?: {message?: string}}).detail;
        message.error(
          typeof detail === "string" ? detail
            : (detail?.message ?? "安装失败，请稍后重试"));
      }
    } finally {
      setInstalling(null);
    }
  };

  const onUninstall = (expert: InstalledExpert, purge: boolean): void => {
    Modal.confirm({
      title: purge ? `彻底移除专家 ${expert.name}？` : `停用专家 ${expert.name}？`,
      content: purge
        ? "将删除本地安装记录；绑定能力保留。"
        : "停用后保留名称与绑定关系，可随时恢复；绑定能力保留。",
      okText: purge ? "彻底移除" : "停用",
      okButtonProps: {danger: purge},
      onOk: async () => {
        const result = await window.uwork.experts.uninstall(expert.expert_id, purge);
        if (result.status === 200) {
          message.success(purge ? "已移除" : "已停用（绑定能力保留）");
          await refreshInstalled();
        }
      },
    });
  };

  const onVersionCheck = async (): Promise<void> => {
    if (installed === null || installed.length === 0) return;
    const result = await window.uwork.experts.versionCheck(
      installed.map((expert) => ({
        expert_id: expert.expert_id, definition_version: expert.definition_version})));
    if (result.status === 200) {
      const changes = (result.body.changes as {changed: boolean}[]) ?? [];
      if (changes.some((change) => change.changed)) {
        message.info("专家定义已更新，下一轮对话生效");
        await refreshInstalled();
      } else {
        message.success("已是最新定义");
      }
    } else {
      const detail = (result.body as {detail?: {message?: string}}).detail;
      message.error(
        typeof detail === "string" ? detail
          : (detail?.message ?? "同步失败，请联网后重试"));
    }
  };

  const installedIds = new Set((installed ?? []).map((expert) => expert.expert_id));

  return (
    <div className="uw-page">
      <div className="uw-page-inner">
        <div className="uw-page-head">
          <div>
            <h1 className="uw-page-title">专家</h1>
            <p className="uw-page-sub">专家人设存储在云端并在会话中实时下发，不在本地磁盘留存。</p>
          </div>
          <Button onClick={() => void onVersionCheck()}>检查定义更新</Button>
        </div>
        {error && <Alert style={{marginBottom: 12}} type="error" showIcon message={error} closable onClose={() => setError(null)} />}
        <h2 className="uw-section-title">已安装</h2>
        <List
          className="uw-expert-grid"
          grid={{gutter: 12, column: 2}}
          dataSource={installed ?? []}
          locale={{emptyText: installed === null ? "加载中…" : "暂无已安装专家"}}
          renderItem={(expert) => (
            <List.Item>
              <Card
                title={
                  <Space>
                    <span>{expert.name}</span>
                    {expert.status === "disabled" && <Badge count="已停用" style={{backgroundColor: "var(--uw-text-tertiary)"}} />}
                    {expert.authorization_statuses.some((item) => item.state !== "authorized") && (
                      <Badge count="缺授权" style={{backgroundColor: "var(--uw-status-warning-icon)"}}
                        data-testid={`auth-${expert.expert_id}`} />
                    )}
                  </Space>
                }
                extra={<Typography.Text type="secondary">v{expert.definition_version}</Typography.Text>}
              >
                <Typography.Paragraph type="secondary" ellipsis={{rows: 2}}>
                  {expert.summary}
                </Typography.Paragraph>
                <Typography.Text type="secondary">
                  绑定 {expert.bindings.length} 项能力
                </Typography.Text>
                <Space style={{marginTop: 12, width: "100%", justifyContent: "flex-end"}}>
                  {expert.status === "disabled" ? (
                    <Button size="small" onClick={() => void onInstall(expert.expert_id)}>
                      恢复
                    </Button>
                  ) : (
                    <Button size="small" onClick={() => onUninstall(expert, false)}>停用</Button>
                  )}
                  <Button size="small" danger onClick={() => onUninstall(expert, true)}>移除</Button>
                </Space>
              </Card>
            </List.Item>
          )}
        />
        <h2 className="uw-section-title">市场</h2>
        <List
          className="uw-expert-grid"
          grid={{gutter: 12, column: 2}}
          dataSource={market.filter((expert) => !installedIds.has(expert.expert_id))}
          locale={{emptyText: "暂无可安装专家"}}
          renderItem={(expert) => (
            <List.Item>
              <Card title={expert.name} extra={<Typography.Text type="secondary">v{expert.definition_version}</Typography.Text>}>
                <Typography.Paragraph type="secondary" ellipsis={{rows: 2}}>
                  {expert.summary ?? "（无简介）"}
                </Typography.Paragraph>
                <Space style={{marginTop: 8, width: "100%", justifyContent: "flex-end"}}>
                  <Button
                    type="primary"
                    loading={installing === expert.expert_id}
                    disabled={installing !== null}
                    onClick={() => void onInstall(expert.expert_id)}
                  >
                    安装
                  </Button>
                </Space>
              </Card>
            </List.Item>
          )}
        />
      </div>
    </div>
  );
}
