import { useEffect, useState } from "react";
import { Alert, Button, Card, Drawer, Space, Tabs, Tag, Typography } from "antd";
import { useSearchParams } from "react-router";
import { useBalance } from "../../queries/billing";
import { ceilCredits, type PublicPlanView } from "../../api";
import { MySubscriptionCard } from "../../components/MySubscriptionCard";
import { PurchaseOrdersTable } from "../../components/PurchaseOrdersTable";
import { PlanPurchaseFlow } from "../../components/PlanPurchaseFlow";
import { PlanSelectionModal } from "../../components/PlanSelectionModal";
import { sourceGroupLabel } from "../../billingFilters";
import { OverviewTab } from "./OverviewTab";
import { UsageTab } from "./UsageTab";
import { LedgerTable } from "../../components/LedgerTable";
import "./billing.css";

const VIEWS = ["overview", "usage", "ledger"] as const;
type BillingView = typeof VIEWS[number];

function isBillingView(value: string | null): value is BillingView {
  return value !== null && (VIEWS as readonly string[]).includes(value);
}

/** 顶部余额来源摘要（与余额接口同一快照；读取失败不拼旧值或假 0）。 */
function BalanceSummary() {
  const balance = useBalance();
  return (
    <Card className="uw-billing-summary-card" data-testid="billing-summary-balance">
      <div className="uw-billing-summary-row">
        <div>
          <Typography.Text type="secondary">可用积分</Typography.Text>
          {balance.isError ? (
            <Space>
              <Typography.Text type="danger">余额读取失败</Typography.Text>
              <Button size="small" onClick={() => void balance.refetch()}>重试</Button>
            </Space>
          ) : balance.data === undefined ? (
            <Typography.Text>余额读取中…</Typography.Text>
          ) : (
            <Space size="small" wrap>
              <Typography.Text strong data-testid="summary-balance">{ceilCredits(balance.data.balance)}</Typography.Text>
              <Typography.Text type="secondary">
                精确 {Number(balance.data.balance).toFixed(4)}
              </Typography.Text>
              {(balance.data.source_groups ?? []).map((group) => (
                <Tag key={group.source_group}>
                  {sourceGroupLabel(group.source_group)} 剩余 {ceilCredits(group.remaining)} / 发放 {ceilCredits(group.amount)}
                </Tag>
              ))}
            </Space>
          )}
        </div>
      </div>
    </Card>
  );
}

export function BillingPage() {
  const [params, setParams] = useSearchParams();
  const rawView = params.get("view");
  const view: BillingView = isBillingView(rawView) ? rawView : "overview";
  const planModalOpen = params.get("tab") === "plans";
  const [selectionConflict, setSelectionConflict] = useState(false);
  const [pendingPlan, setPendingPlan] = useState<PublicPlanView | null>(null);
  const [recordsOpen, setRecordsOpen] = useState(false);

  useEffect(() => {
    if (!planModalOpen) setSelectionConflict(false);
  }, [planModalOpen]);

  const setView = (next: string) => {
    const updated = new URLSearchParams(params);
    updated.set("view", next);
    updated.delete("page");
    setParams(updated, { replace: true });
  };

  const openPlanModal = () => {
    setSelectionConflict(false);
    const updated = new URLSearchParams(params);
    updated.delete("view");
    updated.delete("page");
    updated.set("tab", "plans");
    setParams(updated);
  };

  const closePlanModal = () => {
    setSelectionConflict(false);
    setParams({ tab: "usage" }, { replace: true });
  };

  return (
    <div className="uw-billing-page" data-testid="billing-page">
      <MySubscriptionCard
        onChoosePlan={openPlanModal}
        onShowOrders={() => setRecordsOpen(true)}
      />
      <BalanceSummary />
      <Tabs
        activeKey={view}
        onChange={setView}
        items={[
          { key: "overview", label: "积分概览", children: <OverviewTab /> },
          { key: "usage", label: "用量明细", children: <UsageTab /> },
          {
            key: "ledger",
            label: "积分记录",
            children: <Card className="uw-billing-card"><LedgerTable /></Card>,
          },
        ]}
      />
      <PlanSelectionModal
        open={planModalOpen}
        conflict={selectionConflict}
        onCancel={closePlanModal}
        onConfirm={(plan) => {
          setSelectionConflict(false);
          setPendingPlan(plan);
          closePlanModal();
        }}
      />
      <PlanPurchaseFlow
        planId={pendingPlan?.plan_id ?? ""}
        configVersion={pendingPlan?.config_version ?? 0}
        label=""
        autoStart
        onAutoClose={() => setPendingPlan(null)}
        onConfigConflict={() => {
          setPendingPlan(null);
          setSelectionConflict(true);
          const updated = new URLSearchParams(params);
          updated.set("tab", "plans");
          setParams(updated, { replace: true });
        }}
      />
      <Drawer
        open={recordsOpen}
        title="购买记录"
        size={900}
        onClose={() => setRecordsOpen(false)}
        destroyOnHidden
      >
        {recordsOpen && <PurchaseOrdersTable />}
      </Drawer>
    </div>
  );
}
