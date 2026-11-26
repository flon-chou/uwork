import { Button } from "antd";
import { Link } from "react-router";
import "../pages/settings.css";

export function NotFound() {
  return (
    <div className="uw-page">
      <div className="uw-page-inner-narrow">
        <div className="uw-drag uw-not-found">
          <span className="uw-not-found-code">404</span>
          <h1>页面不存在</h1>
          <p>地址可能已变更或输入有误。</p>
          <Link to="/"><Button type="primary">返回新会话</Button></Link>
        </div>
      </div>
    </div>
  );
}
