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

  const logout = () => {
    authStore.set(null);
    navigate("/login");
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
        <Button type="link" onClick={logout}>
          退出登录
        </Button>
      </Card>
    </div>
  );
}
