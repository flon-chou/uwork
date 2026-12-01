import { Tabs } from "antd";
import { useEffect } from "react";
import { useSearchParams } from "react-router";
import { useSubscription } from "../../queries/billing";
import { UsageTab } from "./UsageTab";
import { PlansTab } from "./PlansTab";
import "./billing.css";

export function BillingPage() {
  const subscription = useSubscription();
  const [params, setParams] = useSearchParams();
  const requested = params.get("tab");
  const defaultTab = subscription.data != null ? "usage" : "plans";
  const tab = requested === "usage" || requested === "plans" ? requested : defaultTab;
  useEffect(() => {
    if (subscription.data !== undefined && requested === null && defaultTab === "usage") {
      setParams({ tab: "usage" }, { replace: true });
    }
  }, [defaultTab, requested, setParams, subscription.data]);
  return (
    <Tabs activeKey={tab} onChange={(next) => setParams({ tab: next })} items={[
      { key: "usage", label: "用量", children: <UsageTab /> },
      { key: "plans", label: "套餐", children: <PlansTab /> },
    ]} />
  );
}
