import { useState } from "react";
import { AddCustomModelModal } from "../../components/models/AddCustomModelModal";
import { CustomModelList } from "../../components/models/CustomModelList";
import { SettingsCard, SettingsSections } from "../../components/settings/SettingsLayout";

export function ModelsPage() {
  const [addOpen, setAddOpen] = useState(false);
  return (
    <SettingsSections data-testid="models-page">
      <SettingsCard>
        <CustomModelList onAdd={() => setAddOpen(true)} />
      </SettingsCard>
      <AddCustomModelModal open={addOpen} onClose={() => setAddOpen(false)} />
    </SettingsSections>
  );
}
