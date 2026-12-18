import { LoadingOutlined } from "@ant-design/icons";
import type { StatusMarker } from "./sessionStatus";

/** 会话状态标记：行尾状态槽与「会话详情」浮窗共用同一形制（client-ui §2）。
 *
 * 发送中/运行中＝小转圈（语义 info 色）；等待确认＝橙点；已完成＝绿点；失败＝红点；空闲＝中性点。
 * 槽内图形一律 aria-hidden，状态文字由激活按钮的可访问名与浮窗正文承载。
 */
export function SessionStatusMarker({ marker }: { marker: StatusMarker }) {
  if (marker === "spinner") {
    return (
      <span className="uw-session-status uw-session-status-spinner" aria-hidden="true">
        <LoadingOutlined spin aria-hidden="true" />
      </span>
    );
  }
  if (marker === "waiting") {
    return <span className="uw-session-status uw-session-status-waiting" aria-hidden="true" />;
  }
  if (marker === "completed") {
    return <span className="uw-session-status uw-session-status-completed" aria-hidden="true" />;
  }
  if (marker === "failed") {
    return <span className="uw-session-status uw-session-status-failed" aria-hidden="true" />;
  }
  return <span className="uw-session-status uw-session-status-idle" aria-hidden="true" />;
}
