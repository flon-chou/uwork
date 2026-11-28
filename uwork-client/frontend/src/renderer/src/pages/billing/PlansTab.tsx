import { Card } from "antd";
import { MySubscriptionCard } from "../../components/MySubscriptionCard";
import { PlansSection } from "../../components/PlansSection";
import { useAuthStore } from "../../authStore";

export function PlansTab() {
  const loggedIn = useAuthStore((session) => session !== null);
  return (
    <div className="uw-billing-plans">
      {loggedIn && <MySubscriptionCard />}
      <Card title="套餐" id="plans" className="uw-billing-card"><PlansSection /></Card>
    </div>
  );
}
