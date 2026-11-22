import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Descriptions, Popconfirm, Typography } from "antd";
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

  // T-d09：旧根检测（只读）→ 迁移引导位（MigrationWizard 由泳道 b 承载，此处留挂接点）
  const { data: migrationHint } = useQuery({
    queryKey: ["migration-hint"],
    staleTime: Infinity,
    queryFn: () => window.uwork.migration.hint(),
  });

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
        {migrationHint?.legacy_detected === true && (
          <Alert
            data-testid="migration-hint"
            style={{ marginBottom: 16 }}
            type="info"
            showIcon
            message="检测到旧版本数据"
            description="发现旧版能力安装记录，可导入到当前版本（旧目录只读，不修改）。"
          />
        )}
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
          {/* 阶段 5 T-d03：计费页入口（余额/批次与转化引导） */}
          <Button type="link" onClick={() => navigate("/billing")}>
            计费与套餐
          </Button>
          {/* 阶段 5 T-d07：设置入口（外观三选一） */}
          <Button type="link" onClick={() => navigate("/settings")}>
            设置
          </Button>
          {/* T-d09：危险操作二次确认——退出登录需确认 */}
          <Popconfirm
            title="确认退出登录"
            description="退出后将清除本地凭据，需重新登录。"
            okText="退出"
            cancelText="取消"
            onConfirm={() => void logout()}
          >
            <Button type="link">退出登录</Button>
          </Popconfirm>
        </div>
      </Card>
    </div>
  );
}
