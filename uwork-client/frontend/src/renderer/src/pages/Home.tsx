import { useQuery } from "@tanstack/react-query";
import {
  AppstoreOutlined,
  BankOutlined,
  BookOutlined,
  FolderOutlined,
  LogoutOutlined,
  RightOutlined,
  SettingOutlined,
  TeamOutlined,
  WalletOutlined,
} from "@ant-design/icons";
import { Alert, Button, Card, Descriptions, Popconfirm } from "antd";
import { useNavigate } from "react-router";
import { authStore, useAuthStore } from "../authStore";
import { BrandSeal } from "../components/BrandSeal";
import { useEnterChat } from "../useEnterChat";
import "./home.css";

function greeting(): string {
  const h = new Date().getHours();
  if (h < 6) return "夜深了";
  if (h < 12) return "早上好";
  if (h < 14) return "中午好";
  if (h < 18) return "下午好";
  return "晚上好";
}

/** 概览页（US-CLI-05 渲染半边收口：账号邮箱与数据根路径＋工作台枢纽）。 */
export function Home() {
  const navigate = useNavigate();
  const email = useAuthStore((s) => s?.email ?? "");
  const accountId = useAuthStore((s) => s?.accountId ?? "");
  const enterChat = useEnterChat();
  const { data: dataRoot } = useQuery({
    queryKey: ["data-root"],
    staleTime: Infinity,
    queryFn: () => window.uwork.app.dataRoot(),
  });

  // 整改 T13（F-17）：组织页常驻入口——org:me 返回归属才显示（无归属/查询失败不显示）
  const { data: orgMe } = useQuery({
    queryKey: ["org-me"],
    queryFn: () => window.uwork.org.me(),
  });
  const hasOrg =
    orgMe !== undefined &&
    orgMe.status === 200 &&
    Boolean((orgMe.body as { organization?: unknown }).organization);

  // T03：退出走命名 logout IPC（先清本地凭据与运行时，再远端撤销；远端未确认时如实提示）
  const logout = async () => {
    const result = await window.uwork.auth.logout();
    authStore.set(null);
    navigate("/login");
    if (!result.remote_confirmed) {
      console.warn("服务端会话撤销尚未确认（本地已退出）");
    }
  };

  // T-d09：旧根检测（只读）→ 迁移引导位
  const { data: migrationHint } = useQuery({
    queryKey: ["migration-hint"],
    staleTime: Infinity,
    queryFn: () => window.uwork.migration.hint(),
  });

  const quick = [
    { to: "/workspace", icon: <FolderOutlined />, label: "工作空间", desc: "按会话与自定义空间组织文档" },
    { to: "/knowledge", icon: <BookOutlined />, label: "知识库", desc: "本地库与云嵌入检索" },
    { to: "/capabilities", icon: <AppstoreOutlined />, label: "能力市场", desc: "插件 · 技能 · 连接器" },
    { to: "/experts", icon: <TeamOutlined />, label: "专家", desc: "人设与能力绑定，云端下发" },
    { to: "/billing", icon: <WalletOutlined />, label: "计费与套餐", desc: "积分余额与消费明细" },
    ...(hasOrg
      ? [{ to: "/organization", icon: <BankOutlined />, label: "我的组织", desc: "额度、授权模型与组织空间" }]
      : []),
    { to: "/settings", icon: <SettingOutlined />, label: "设置", desc: "外观、模型偏好与更新" },
  ];

  return (
    <div className="uw-page">
      <div className="uw-page-inner">
        <div className="uw-page-head">
          <div>
            <h1 className="uw-page-title">{greeting()}，{email.split("@")[0] || "欢迎"}</h1>
            <p className="uw-page-sub">{email}</p>
          </div>
          {/* T-d09：危险操作二次确认——退出登录需确认 */}
          <Popconfirm
            title="确认退出登录"
            description="退出后将清除本地凭据，需重新登录。"
            okText="退出"
            cancelText="取消"
            onConfirm={() => void logout()}
          >
            <Button icon={<LogoutOutlined />}>退出登录</Button>
          </Popconfirm>
        </div>

        <div className="uw-home-hero">
          <BrandSeal size={44} />
          <div className="uw-home-hero-text">
            <div className="uw-home-hero-title">今天想整理什么？</div>
            <div className="uw-home-hero-sub">从一份会议纪要、一则通知开始，或继续上次的空间。</div>
          </div>
          <div className="uw-home-hero-actions">
            <Button type="primary" size="large" onClick={() => void enterChat({ fresh: true })}>
              开始新会话
            </Button>
            <Button size="large" onClick={() => navigate("/workspace")}>
              浏览工作空间
            </Button>
          </div>
        </div>

        {migrationHint?.legacy_detected === true && (
          <Alert
            data-testid="migration-hint"
            style={{ marginBottom: 16 }}
            type="info"
            showIcon
            message="检测到旧版本数据"
            description="发现旧版能力安装记录，可导入到当前版本（旧目录只读，不修改）。"
            action={
              <Button size="small" onClick={() => navigate("/migration")}>
                前往导入
              </Button>
            }
          />
        )}

        <div className="uw-quick-grid">
          {quick.map((item) => (
            <button
              key={item.to}
              type="button"
              className="uw-quick-card"
              onClick={() => navigate(item.to)}
            >
              <span className="uw-quick-icon">{item.icon}</span>
              <span className="uw-quick-text">
                <span className="uw-quick-label">{item.label}</span>
                <span className="uw-quick-desc">{item.desc}</span>
              </span>
              <RightOutlined className="uw-quick-arrow" />
            </button>
          ))}
        </div>

        <Card title="账号与数据" size="small">
          <Descriptions column={1} size="small">
            <Descriptions.Item label="当前账号">{email}</Descriptions.Item>
            <Descriptions.Item label="账号 ID">{accountId}</Descriptions.Item>
            <Descriptions.Item label="数据根目录">{dataRoot ?? "…"}</Descriptions.Item>
          </Descriptions>
        </Card>
      </div>
    </div>
  );
}