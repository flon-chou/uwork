import { Alert, Tabs, Typography } from "antd";
import { useEffect } from "react";
import { useSearchParams } from "react-router";
import { useAuthStore } from "../../authStore";
import { useSubscription } from "../../queries/billing";
import { PageHeader } from "../../components/ui/PageHeader";
import { UsageTab } from "./UsageTab";
import { PlansTab } from "./PlansTab";
import "./billing.css";

export function BillingPage() {
  const loggedIn = useAuthStore((session) => session !== null);
  const subscription = useSubscription();
  const [params, setParams] = useSearchParams();
  const requested = params.get("tab");
  const defaultTab = loggedIn && subscription.data != null ? "usage" : "plans";
  const tab = requested === "usage" || requested === "plans" ? requested : defaultTab;
  useEffect(() => {
    if (loggedIn && subscription.data !== undefined && requested === null && defaultTab === "usage") {
      setParams({ tab: "usage" }, { replace: true });
    }
  }, [defaultTab, loggedIn, requested, setParams, subscription.data]);
  return (
    <div className="uw-page">
      <div className="uw-page-inner">
        <PageHeader title="计费与套餐" sub="额度资源、Credits 记录与个人套餐" />
        {!loggedIn && <Alert type="info" title="登录后查看用量" description="套餐与价格可公开浏览，登录后可查看余额、Credits 记录与订阅。" />}
        <Tabs activeKey={tab} onChange={(next) => setParams({ tab: next })} items={[
          ...(loggedIn ? [{ key: "usage", label: "用量", children: <UsageTab /> }] : []),
          { key: "plans", label: "套餐", children: <PlansTab /> },
        ]} />
      </div>
    </div>
  );
}
