import { Button, Card, Space, Typography } from "antd";
import { useNavigate } from "react-router";

export function DataPage() {
  const navigate = useNavigate();
  return (
    <Card title="数据与迁移" size="small">
      <Space direction="vertical">
        <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
          导入旧版本的能力安装记录；旧目录只读，不修改。
        </Typography.Paragraph>
        <Button onClick={() => navigate("/migration")}>导入旧能力</Button>
      </Space>
    </Card>
  );
}
