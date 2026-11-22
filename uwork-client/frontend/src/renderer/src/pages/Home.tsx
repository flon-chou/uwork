import { useQuery } from "@tanstack/react-query";
import { Button, Card, Descriptions, Typography } from "antd";
import { useNavigate } from "react-router";
import { authStore, useAuthStore } from "../authStore";

/** 主壳页（US-CLI-05 渲染半边收口：显示账号邮箱与数据根路径）。 */
export function Home() {
  const navigate = useNavigate();
  const email = useAuthStore((s) => s?.email ?? "");
  const accountId = useAuthStore((s) => s?.accountId ?? "");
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

  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Card title="UWork" style={{ width: 420 }}>
        <Descriptions column={1}>
          <Descriptions.Item label="当前账号">{email}</Descriptions.Item>
          <Descriptions.Item label="账号 ID">{accountId}</Descriptions.Item>
          <Descriptions.Item label="数据根目录">{dataRoot ?? "…"}</Descriptions.Item>
        </Descriptions>
        <Typography.Paragraph type="secondary" style={{ marginTop: 16 }}>
          账号目录与本地数据库已就位。工作台能力随阶段推进接入。
        </Typography.Paragraph>
        <div style={{ display: "flex", gap: 8 }}>
          {/* 阶段 5 T-a02：工作空间入口（左侧两组数据面） */}
          <Button type="link" onClick={() => navigate("/workspace")}>
            工作空间
          </Button>
          {/* 阶段 5 T-a07：会话工作台入口（新会话空态） */}
          <Button type="link" onClick={() => navigate("/chat")}>
            会话工作台
          </Button>
          {hasOrg && (
            <Button type="link" onClick={() => navigate("/organization")}>
              我的组织
            </Button>
          )}
          <Button type="link" onClick={() => void logout()}>
            退出登录
          </Button>
        </div>
      </Card>
    </div>
  );
}
