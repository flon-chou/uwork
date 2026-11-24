import { Button, Result } from "antd";
import { Link } from "react-router";

export function NotFound() {
  return (
    <Result status="404" title="页面不存在" subTitle="地址可能已变更或输入有误。"
      extra={<Link to="/"><Button type="primary">返回新会话</Button></Link>} />
  );
}
