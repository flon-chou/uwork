import { Button, Space, Typography } from "antd";
import { useNavigate } from "react-router";

export function DataPage() {
  const navigate = useNavigate();
  return (
    <Space orientation="vertical">
      <Typography.Paragraph type="secondary">导入旧版本的能力安装记录；旧目录只读，不修改，不迁移账号、会话、空间与记忆。</Typography.Paragraph>
      <Button onClick={() => navigate("/migration")}>导入旧能力</Button>
    </Space>
  );
}
