/**
 * 积分/额度拦截提示与优雅收尾（T-d06 前端层；US-CLI-46）：
 * kind=insufficient_credit（BILLING_INSUFFICIENT_CREDIT：积分不足拦截＋充值入口）/
 * quota_exceeded（BILLING_QUOTA_EXCEEDED：组织额度用尽——申请入口，不引导自购替组织付款）/
 * partial_round（finished_reason=partial_due_to_credit 优雅收尾：因积分耗尽提前结束、
 * 已生成内容保留、差额由平台承担）。「继续此任务」＝新轮入口，仅用户手动触发——
 * 充值后不自动续跑、不追偿尾差（§5.6 收尾唯一语义）。
 * 挂接点：Chat 页发送链与轮次终态（泳道 a Chat.tsx——内核 proxy 透传层接线移交统筹）。
 */

import { Alert, Button, Space, Typography } from "antd";
import { Link } from "react-router";

export type CreditBlockKind = "insufficient_credit" | "quota_exceeded" | "partial_round";

export function CreditBlockBanner({
  kind,
  onContinue,
}: {
  kind: CreditBlockKind;
  /** 「继续此任务」新轮入口（用户手动触发；新 reply_id 重新计费）。 */
  onContinue?: () => void;
}) {
  return (
    <div data-testid="credit-block" style={{ marginTop: 8 }}>
      {kind === "insufficient_credit" && (
        <Alert
          type="warning"
          showIcon
          message="积分不足，发送新消息将被拦截"
          description={
            <Space direction="vertical">
              <Typography.Text>当前有效余额为零，本轮请求未发出（未产生计费）。</Typography.Text>
              <Link to="/billing">去充值</Link>
            </Space>
          }
        />
      )}
      {kind === "quota_exceeded" && (
        <Alert
          type="warning"
          showIcon
          message="本月组织额度已用完"
          description="本周期组织月度额度已用尽，新调用被拦截；请联系管理员申请额度。"
        />
      )}
      {kind === "partial_round" && (
        <Alert
          type="info"
          showIcon
          message="因积分耗尽提前结束（已优雅收尾）"
          description={
            <Space direction="vertical">
              <Typography.Text>本轮已生成内容已保留；未完成部分的差额由平台承担，不向你追偿。</Typography.Text>
              <Typography.Text type="secondary">
                充值后手动继续——本轮不会自动续跑，「继续此任务」将按新轮重新发起（重新计费）。
              </Typography.Text>
              {onContinue !== undefined && (
                <Button size="small" onClick={onContinue}>
                  继续此任务
                </Button>
              )}
              <Link to="/billing">去充值</Link>
            </Space>
          }
        />
      )}
    </div>
  );
}
