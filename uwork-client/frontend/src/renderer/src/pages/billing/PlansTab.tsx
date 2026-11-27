import { Card } from "antd";
import { MySubscriptionCard } from "../../components/MySubscriptionCard";
import { PlansSection } from "../../components/PlansSection";
import { PricingCalculator } from "../../components/PricingCalculator";
import { PricingTable } from "../../components/PricingTable";
import { usePricing } from "../../pricing";
import { useAuthStore } from "../../authStore";

export function PlansTab() {
  const pricing = usePricing();
  const loggedIn = useAuthStore((session) => session !== null);
  return (
    <div className="uw-billing-plans">
      {loggedIn && <MySubscriptionCard />}
      <Card title="套餐" id="plans" className="uw-billing-card"><PlansSection /></Card>
      <Card title="价格表" className="uw-billing-card" extra={<PricingCalculator models={pricing.data?.models ?? []} />}>
        <PricingTable />
      </Card>
    </div>
  );
}
