/**
 * 计费页（阶段 5 T-d03 前端半边，US-CLI-44 体验套餐与转化引导）：
 * 余额卡＋有效批次卡（来源徽标/剩余/到期）＋到期提醒＋用尽/到期后拦截引导与转化路径文案。
 * 数据源 GET /api/v1/me/balance（§5.9 登记，经 billing.balance IPC 透传）。
 * 展示层整数积分向上取整（§5.2.1，不改账本精度）；无期限批次不展示到期行（禁假值）。
 */

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Empty, List, Modal, Space, Tag, Typography } from "antd";
import { useLocation, useNavigate } from "react-router";
import { ceilCredits, type BalanceView, type CreditLotView } from "../api";
import { useAuthStore } from "../authStore";
// T-d05：价格表（三处之三）与精算器
import { PricingCalculator } from "../components/PricingCalculator";
import { PricingTable } from "../components/PricingTable";
import { usePricing } from "../pricing";
// T-d01：套餐卡与下单（公开接口；游客可浏览）
import { PlansSection } from "../components/PlansSection";
// T-d02：我的套餐卡（版本/周期/auto_renew/到期＋升级差价明细）
import { MySubscriptionCard } from "../components/MySubscriptionCard";
// T-d04：消费明细页（ledger 流水）
import { LedgerTable } from "../components/LedgerTable";
import "./billing.css";

/** 批次来源文案（§5.3 source 枚举；未知来源原样展示不编造）。 */
const LOT_SOURCE_LABELS: Record<string, string> = {
  trial: "体验",
  first: "首购",
  renewal: "续费",
  upgrade: "升级",
  bonus: "赠送",
  transition: "代开",
  compensation: "调整",
};

/** 到期提醒窗口（§5.6 交互行：批次到期提醒按每批 expires_at）。 */
const EXPIRY_REMIND_DAYS = 7;

function lotSourceLabel(source: string): string {
  return LOT_SOURCE_LABELS[source] ?? source;
}

function daysUntil(expiresAt: string): number {
  return Math.ceil((Date.parse(expiresAt) - Date.now()) / 86400000);
}

function LotCard({ lot }: { lot: CreditLotView }) {
  const items: React.ReactNode[] = [
    <Typography.Text key="remaining">
      剩余 <strong>{ceilCredits(lot.remaining)}</strong> 积分
    </Typography.Text>,
  ];
  if (lot.expires_at !== null) {
    const date = new Date(lot.expires_at);
    const remainingDays = daysUntil(lot.expires_at);
    items.push(
      <Typography.Text key="expires">
        到期 {date.getFullYear()}-{String(date.getMonth() + 1).padStart(2, "0")}-
        {String(date.getDate()).padStart(2, "0")}
      </Typography.Text>,
    );
    if (remainingDays <= EXPIRY_REMIND_DAYS) {
      items.push(
        <Tag key="remind" color="warning">
          {Math.max(remainingDays, 0)} 天后到期
        </Tag>,
      );
    }
  }
  return (
    <List.Item data-testid={`lot-card-${lot.lot_id}`}>
      <Space wrap>
        <Tag color={lot.source === "trial" ? "processing" : "default"}>
          {lotSourceLabel(lot.source)}
        </Tag>
        {items}
      </Space>
    </List.Item>
  );
}

export function Billing() {
  const navigate = useNavigate();
  const location = useLocation();
  const [calcOpen, setCalcOpen] = useState(false);
  // 锚点修复：/billing#plans 定位到套餐卡（同页跳转也生效）
  useEffect(() => {
    if (location.hash === "#plans") {
      document.getElementById("plans")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [location.hash]);
  // T-d01：登录态才查余额（游客可浏览套餐与价格表）
  const loggedIn = useAuthStore((s) => s !== null);
  const { data: balance, isLoading, isError, refetch } = useQuery({
    queryKey: ["billing-balance"],
    enabled: loggedIn,
    queryFn: async (): Promise<BalanceView> => {
      const result = await window.uwork.billing.balance();
      if (result.status !== 200) throw new Error("余额读取失败");
      return result.body as unknown as BalanceView;
    },
  });
  // T-d05：价格表与精算器共用同一 pricing 缓存（三处同源同值）
  const pricing = usePricing();
  const exhausted = balance !== undefined && ceilCredits(balance.balance) === 0;
  const hasTrialLot = balance?.lots.some((lot) => lot.source === "trial") ?? false;

  return (
    <div className="uw-page">
      <div className="uw-page-inner-narrow">
        <div className="uw-page-head">
          <div>
            <h1 className="uw-page-title">计费与套餐</h1>
            <p className="uw-page-sub">积分余额与消费明细</p>
          </div>
        </div>
        <Card title="积分余额" loading={isLoading}>
          {isError ? (
            <Alert type="error" showIcon title="余额读取失败" action={<Button onClick={() => void refetch()}>重试</Button>} />
          ) : balance === undefined ? (
            <Typography.Text>…</Typography.Text>
          ) : (
            <div className="uw-billing-balance">
              <span className="uw-stat-label">当前余额</span>
              <span className="uw-stat-value">{ceilCredits(balance.balance)}</span>
              <span className="uw-stat-label">积分</span>
            </div>
          )}
        </Card>
        {balance !== undefined && balance.lots.length > 0 && (
          <Card title="积分批次" style={{ marginTop: 16 }}>
            <List
              dataSource={balance.lots}
              renderItem={(lot) => <LotCard lot={lot} />}
              rowKey={(lot) => lot.lot_id}
            />
          </Card>
        )}
        {balance !== undefined && balance.lots.length === 0 && !exhausted && (
          <Card style={{ marginTop: 16 }}>
            <Empty description="暂无有效积分批次" />
          </Card>
        )}
        {hasTrialLot && !exhausted && (
          <div data-testid="trial-conversion" style={{ marginTop: 16 }}>
            <Alert
              type="info"
              message="体验套餐进行中"
              description="当前使用体验积分。体验积分用尽或到期后，可购买正式套餐转正式，历史会话保留。"
              action={
                <Button size="small" onClick={() => navigate("/billing#plans")}>
                  了解正式套餐
                </Button>
              }
            />
          </div>
        )}
        {exhausted && (
          <div data-testid="exhausted-guide" style={{ marginTop: 16 }}>
            <Alert
              type="warning"
              message="积分已用尽或已到期，发送新消息将被拦截"
              description={
                <Space direction="vertical">
                  <Typography.Text>历史会话仍可完整回看，不受影响。</Typography.Text>
                  <Typography.Text>购买正式套餐或充值后即可继续发送新消息。</Typography.Text>
                  <Button type="primary" onClick={() => navigate("/billing#plans")}>
                    购买正式套餐
                  </Button>
                </Space>
              }
            />
          </div>
        )}
        {/* T-d05：价格表（三处之三；含 upcoming 公告条与分时规则）＋精算器入口 */}
        <Card
          title="价格表"
          style={{ marginTop: 16 }}
          extra={
            <Button size="small" onClick={() => setCalcOpen(true)}>
              精算器
            </Button>
          }
        >
          <PricingTable />
        </Card>
        <Modal
          open={calcOpen}
          title="精算器（预估积分）"
          footer={null}
          onCancel={() => setCalcOpen(false)}
        >
          <PricingCalculator models={pricing.data?.models ?? []} />
        </Modal>
        {/* T-d02：我的套餐卡（登录态；空态引导购买；升级差价明细；无降级入口） */}
        {loggedIn && <MySubscriptionCard />}
        {/* T-d01：套餐卡与下单面（游客可浏览；支付二维码＋订单轮询在 PlansSection 内） */}
        <Card title="套餐" id="plans" style={{ marginTop: 16 }}>
          <PlansSection />
        </Card>
        {/* T-d04：消费明细（登录态；ledger 流水分页） */}
        {loggedIn && (
          <Card title="消费明细" style={{ marginTop: 16 }}>
            <LedgerTable />
          </Card>
        )}
      </div>
    </div>
  );
}
