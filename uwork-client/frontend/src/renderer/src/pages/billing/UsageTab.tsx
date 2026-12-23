import { ConsumptionTable } from "../../components/ConsumptionTable";

/** 用量页（US-CLI-204）：结算轮分页（主/辅助轮、模型、金额与精度）与筛选。 */
export function UsageTab() {
  return (
    <div className="uw-billing-usage">
      <ConsumptionTable />
    </div>
  );
}
