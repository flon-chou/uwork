import { ConsumptionTable } from "../../components/ConsumptionTable";
import { SettingsCard } from "../../components/settings/SettingsLayout";

/** 用量页（US-CLI-204）：结算轮分页（主/辅助轮、模型、金额与精度）与筛选。 */
export function UsageTab() {
  return (
    <SettingsCard className="uw-billing-table-card">
      <ConsumptionTable />
    </SettingsCard>
  );
}
