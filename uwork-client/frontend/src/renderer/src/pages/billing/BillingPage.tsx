import { useEffect, useState } from "react";
import { Button, Drawer, Tabs, Typography } from "antd";
import { useSearchParams } from "react-router";
import { useBalance } from "../../queries/billing";
import { ceilCredits, type PublicPlanView } from "../../api";
import { MySubscriptionCard } from "../../components/MySubscriptionCard";
import { PurchaseOrdersTable } from "../../components/PurchaseOrdersTable";
import { PlanPurchaseFlow } from "../../components/PlanPurchaseFlow";
import { PlanSelectionModal } from "../../components/PlanSelectionModal";
import {
  SettingsCard,
  SettingsInlineError,
  SettingsRow,
  SettingsSkeletonRows,
} from "../../components/settings/SettingsLayout";
import { OverviewTab } from "./OverviewTab";
import { UsageTab } from "./UsageTab";
import { LedgerTable } from "../../components/LedgerTable";
import "./billing.css";

const VIEWS = ["overview", "usage", "ledger"] as const;
type BillingView = typeof VIEWS[number];

function isBillingView(value: string | null): value is BillingView {
  return value !== null && (VIEWS as readonly string[]).includes(value);
}

/** 顶部「积分」卡：只突出总余额与精确余额（来源分组与批次在概览页签）。 */
function BalanceSummary() {
  const balance = useBalance();
  return (
    <SettingsCard data-testid="billing-summary-balance" header={{ title: "积分" }}>
      {balance.isError ? (
        <SettingsRow
          title="总余额"
          control={<SettingsInlineError onRetry={() => void balance.refetch()}>余额读取失败</SettingsInlineError>}
        />
      ) : balance.data === undefined ? (
        <SettingsSkeletonRows rows={1} />
      ) : (
        <div className="uw-billing-balance-row">
          <span className="uw-stat-label">总余额</span>
          <div className="uw-billing-balance">
            <span className="uw-stat-value" data-testid="balance-total">{ceilCredits(balance.data.balance)}</span>
            <span className="uw-settings-muted">积分</span>
            <Typography.Text type="secondary" data-testid="balance-precise">
              精确余额 {Number(balance.data.balance).toFixed(4)}
            </Typography.Text>
          </div>
        </div>
      )}
    </SettingsCard>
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
    <div className="uw-settings-sections" data-testid="billing-page">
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
            children: <SettingsCard className="uw-billing-table-card"><LedgerTable /></SettingsCard>,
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
