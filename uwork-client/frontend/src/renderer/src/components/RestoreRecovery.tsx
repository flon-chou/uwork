/**
 * 启动恢复失败页：整窗恢复态（未进入外壳），沿用启动层与认证页的品牌语汇
 * （中性纸面＋品牌淡极光＋电光青点缀）。主文案面向用户，原始 detail 只作折叠诊断信息。
 */

import { ExclamationCircleOutlined } from "@ant-design/icons";
import { Button } from "antd";
import { useId, useState } from "react";
import { BrandMark } from "./BrandMark";
import { IconChevronDown, IconChevronRight } from "./ui/ChevronIcon";
import "./restore-recovery.css";

export interface RestoreFailure {
  code?: string;
  detail?: string;
}

export const RESTORE_UNAVAILABLE_TITLE = "暂时没能恢复登录";

export function RestoreRecovery({
  reason,
  detail,
  busy,
  onRetry,
}: {
  /** 结构化失败码映射后的可执行原因；无错误码时为 null。 */
  reason: string | null;
  /** 原始技术详情，仅进折叠的诊断信息，不作主文案。 */
  detail?: string;
  busy: boolean;
  onRetry: () => void;
}) {
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const diagnosticsId = useId();
  const hasDetail = typeof detail === "string" && detail.trim() !== "";
  const badgeText = busy ? "正在重试" : reason !== null ? "恢复遇到问题" : "连接中断";
  const hintText = busy
    ? "正在恢复登录状态，请稍候…"
    : reason === null
      ? "可能是网络波动或服务临时不可用，稍等片刻后再试一次。"
      : "稍等片刻后再试一次；若持续无法恢复，请联系管理员。";

  return (
    <div className={`uw-recovery${busy ? " is-busy" : ""}`}>
      <div className="uw-recovery-top uw-drag" />
      <main className="uw-recovery-main">
        <div className="uw-recovery-body">
          <div className="uw-recovery-emblem" aria-hidden="true">
            <span className="uw-recovery-halo" />
            <span className="uw-recovery-orbit">
              <span className="uw-recovery-orbit-dot" />
            </span>
            <span className="uw-recovery-plate">
              <BrandMark size={42} />
            </span>
          </div>
          <div className="uw-recovery-copy">
            <span className="uw-recovery-badge">
              <span className="uw-recovery-badge-dot" aria-hidden="true" />
              {badgeText}
            </span>
            <h1 className="uw-recovery-title">{RESTORE_UNAVAILABLE_TITLE}</h1>
            <p className="uw-recovery-lead">
              你的登录信息仍保存在这台电脑上，重新连接后即可继续，无需再次登录。
            </p>
          </div>
          {reason !== null && (
            <div className="uw-recovery-reason" role="alert">
              <ExclamationCircleOutlined className="uw-recovery-reason-icon" aria-hidden="true" />
              <span>{reason}</span>
            </div>
          )}
          <div className="uw-recovery-actions">
            <Button type="primary" loading={busy} onClick={onRetry}>
              {busy ? "正在重试" : "再试一次"}
            </Button>
            <p className="uw-recovery-hint" role="status">
              {hintText}
            </p>
          </div>
          {hasDetail && (
            <div className="uw-recovery-diagnostics">
              <button
                type="button"
                className="uw-recovery-diagnostics-toggle"
                aria-expanded={showDiagnostics}
                aria-controls={diagnosticsId}
                onClick={() => setShowDiagnostics((open) => !open)}
              >
                {showDiagnostics ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
                诊断信息
              </button>
              {showDiagnostics && (
                <p id={diagnosticsId} className="uw-recovery-diagnostics-text">
                  {detail}
                </p>
              )}
            </div>
          )}
        </div>
      </main>
      <footer className="uw-recovery-foot">
        <span className="uw-recovery-foot-dot" aria-hidden="true" />
        UWork · 桌面 Agent 平台
      </footer>
    </div>
  );
}
