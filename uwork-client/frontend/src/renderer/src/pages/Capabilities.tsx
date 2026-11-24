// 能力市场页（T-b03；US-CLI-35/36 UI；BV-5 组织未授权置灰＋安装禁用）：
// 三 Tab（插件/技能/连接器）、卡片四要素（名称/摘要/发布者/版本）、已安装徽标
// （点击弹出安装详情＝跳转已装管理面）、来源徽标（marketplace/organization/
// custom/agent_created/migration 五类＋plugin_component 补装位）、安装按钮。
// 数据：市场经云端 §3.17 端点（preload capabilities.* IPC）；已装清单经内核
// §3.18；组织白名单经 /me/organization.allowed_capability_ids（§7.8 下发）。

import {Alert, Badge, Button, Card, List, Modal, Space, Spin, Tabs, Tag, Typography, message} from "antd";
import {useEffect, useState} from "react";
import {useNavigate, useSearchParams} from "react-router";
import "./capabilities.css";

interface MarketItem {
  capability_id: string;
  kind: "skill" | "connector" | "plugin";
  publisher: string;
  display_name: string;
  summary: string | null;
  versions: {version: string; archive_sha256: string; published_at: string | null}[];
}

interface InstalledItem {
  capability_id: string;
  kind: string;
  version: string;
  origin: string;
  status: string;
  directory: string;
}

interface MeOrg {
  organization: {id: string; name: string; status: string} | null;
  allowed_capability_ids?: string[];
}

/** 来源徽标五类（§3.12.2 origin 枚举的界面口径；plugin_component 为补装位）。 */
const ORIGIN_LABELS: Record<string, string> = {
  marketplace: "市场",
  organization: "组织分发",
  custom: "自定义",
  agent_created: "Agent 创建",
  migration: "旧版导入",
  plugin_component: "插件补装",
};

const KIND_TABS: {key: MarketItem["kind"]; label: string}[] = [
  {key: "plugin", label: "插件"},
  {key: "skill", label: "技能"},
  {key: "connector", label: "连接器"},
];

export default function Capabilities() {
  const [kind, setKind] = useState<MarketItem["kind"]>("plugin");
  const [items, setItems] = useState<MarketItem[] | null>(null);
  const [installed, setInstalled] = useState<InstalledItem[]>([]);
  const [org, setOrg] = useState<MeOrg | null>(null);
  const [installing, setInstalling] = useState<string | null>(null);
  const [detail, setDetail] = useState<InstalledItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const view = searchParams.get("view") === "installed" ? "installed" : kind;

  useEffect(() => {
    setItems(null);
    void (async () => {
      const result = await window.uwork.capabilities.market(kind);
      if (result.status !== 200) {
        setError("市场列表加载失败，请稍后重试");
        setItems([]);
        return;
      }
      setItems((result.body.items as MarketItem[]) ?? []);
    })();
  }, [kind]);

  useEffect(() => {
    void (async () => {
      const me = await window.uwork.org.me();
      if (me.status === 200) setOrg(me.body as unknown as MeOrg);
      const local = await window.uwork.capabilities.installed();
      if (local.status === 200) {
        setInstalled((local.body.capabilities as InstalledItem[]) ?? []);
      }
    })();
  }, []);

  /** BV-5：组织白名单外「组织未授权」＋安装按钮禁用（§3.11 三层拒绝第②层）。 */
  const unauthorized = (id: string): boolean => {
    if (org?.organization == null || org.organization.status !== "active") return false;
    const allowed = org.allowed_capability_ids;
    if (allowed == null) return false; // 未配置＝跳过判定（§3.11.1）
    return !allowed.includes(id);
  };

  const installedOf = (id: string): InstalledItem | undefined =>
    installed.find((entry) => entry.capability_id === id && entry.status === "installed");

  const onInstall = async (item: MarketItem): Promise<void> => {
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
        message.success(`已安装 ${item.display_name} ${version}（下一会话生效）`);
        const local = await window.uwork.capabilities.installed();
        if (local.status === 200) {
          setInstalled((local.body.capabilities as InstalledItem[]) ?? []);
        }
      } else {
        const body = result.body as {detail?: {message?: string; code?: string}};
        const text = body.detail;
        message.error(
          typeof text === "string" ? text : (text?.message ?? `安装失败（${text?.code ?? result.status}）`),
        );
      }
    } finally {
      setInstalling(null);
    }
  };

  const refreshInstalled = async () => {
    const local = await window.uwork.capabilities.installed();
    if (local.status === 200) setInstalled((local.body.capabilities as InstalledItem[]) ?? []);
  };

  const onUninstall = async (item: InstalledItem) => {
    const result = await window.uwork.capabilities.uninstall(item.capability_id);
    if (result.status === 200) {
      message.success(`已卸载 ${item.capability_id}`);
      await refreshInstalled();
    } else {
      message.error(`卸载失败（${result.status}）`);
    }
  };

  return (
    <div className="uw-page">
      <div className="uw-page-inner">
        <div className="uw-page-head">
          <div>
            <h1 className="uw-page-title">能力市场</h1>
            <p className="uw-page-sub">插件 · 技能 · 连接器</p>
          </div>
        </div>
        {error && <Alert style={{marginBottom: 12}} type="error" showIcon message={error} closable onClose={() => setError(null)} />}
        <Tabs
          activeKey={view}
          onChange={(key) => {
            if (key === "installed") {
              setSearchParams({view: "installed"});
            } else {
              setKind(key as MarketItem["kind"]);
              setSearchParams({});
            }
          }}
          items={[...KIND_TABS.map((tab) => ({key: tab.key, label: tab.label})),
            {key: "installed", label: "已安装"}]}
        />
        {view === "installed" ? (
          <List
            className="uw-cap-grid"
            grid={{gutter: 12, column: 2}}
            dataSource={installed}
            locale={{emptyText: "暂无已安装能力"}}
            renderItem={(item) => (
              <List.Item key={item.capability_id}>
                <Card title={item.capability_id} extra={<Tag>{ORIGIN_LABELS[item.origin] ?? item.origin}</Tag>}>
                  <Typography.Text type="secondary">版本：{item.version}</Typography.Text>
                  <Button danger style={{marginTop: 12}} onClick={() => void onUninstall(item)}>卸载</Button>
                </Card>
              </List.Item>
            )}
          />
        ) : (
        <List
          className="uw-cap-grid"
          grid={{gutter: 12, column: 2}}
          dataSource={items ?? []}
          locale={{emptyText: items === null ? <Spin /> : "暂无能力"}}
          renderItem={(item) => {
            const existing = installedOf(item.capability_id);
            const blocked = unauthorized(item.capability_id);
            const latest = item.versions[0]?.version ?? "";
            return (
              <List.Item>
                <Card
                  title={
                    <Space>
                      {existing ? (
                        <Badge count="已安装" style={{backgroundColor: "var(--uw-status-success-icon)"}}
                          data-testid={`installed-${item.capability_id}`}>
                          <Button type="link" size="small" style={{padding: 0}}
                            onClick={() => setDetail(existing)}>
                            {item.display_name}
                          </Button>
                        </Badge>
                      ) : (
                        <span>{item.display_name}</span>
                      )}
                      <Tag>{ORIGIN_LABELS[existing?.origin ?? "marketplace"]}</Tag>
                    </Space>
                  }
                >
                  {/* 四要素：名称（标题）/摘要/发布者/版本 */}
                  <Typography.Paragraph type="secondary" ellipsis={{rows: 2}} style={{marginBottom: 8}}>
                    {item.summary ?? "（无摘要）"}
                  </Typography.Paragraph>
                  <Space direction="vertical" size={2}>
                    <Typography.Text type="secondary">发布者：{item.publisher}</Typography.Text>
                    <Typography.Text type="secondary">版本：{latest}</Typography.Text>
                  </Space>
                  <Space style={{marginTop: 12, width: "100%", justifyContent: "space-between"}}>
                    {blocked ? (
                      <>
                        <Typography.Text type="warning">组织未授权</Typography.Text>
                        <TooltipLink>安装需组织管理员授权</TooltipLink>
                      </>
                    ) : (
                      <Typography.Text type="secondary">&nbsp;</Typography.Text>
                    )}
                    <Button
                      type="primary"
                      disabled={blocked || existing !== undefined || installing !== null}
                      loading={installing === item.capability_id}
                      onClick={() => void onInstall(item)}
                    >
                      {existing ? "已安装" : "安装"}
                    </Button>
                  </Space>
                </Card>
              </List.Item>
            );
          }}
        />
        )}
        <Modal
          open={detail !== null}
          title={detail ? `已安装 · ${detail.capability_id}` : ""}
          onCancel={() => setDetail(null)}
          onOk={() => {
            setDetail(null);
            void navigate("/capabilities?view=installed");
          }}
          okText="前往管理"
          cancelText="关闭"
        >
          {detail && (
            <Space direction="vertical">
              <Typography.Text>版本：{detail.version}</Typography.Text>
              <Typography.Text>来源：{ORIGIN_LABELS[detail.origin] ?? detail.origin}</Typography.Text>
              <Typography.Text code style={{fontSize: 12}}>{detail.directory}</Typography.Text>
            </Space>
          )}
        </Modal>
      </div>
    </div>
  );
}

function TooltipLink({children}: {children: React.ReactNode}) {
  return <Typography.Text type="secondary" style={{fontSize: 12}}>{children}</Typography.Text>;
}
