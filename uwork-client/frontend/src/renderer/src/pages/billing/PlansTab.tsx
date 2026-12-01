import { Card } from "antd";
import { MySubscriptionCard } from "../../components/MySubscriptionCard";
import { PlansSection } from "../../components/PlansSection";

export function PlansTab() {
  return (
    <div className="uw-billing-plans">
      <MySubscriptionCard />
      <Card title="套餐" id="plans" className="uw-billing-card"><PlansSection /></Card>
    </div>
  );
}
