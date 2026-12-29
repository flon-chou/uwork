import { useQueryClient } from "@tanstack/react-query";
import { Button } from "antd";
import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useAuthStore } from "../authStore";
import { accountKey } from "../queries/keys";
import { settingsSections, type SettingsSectionId } from "../components/SettingsNav";
import { BillingPage } from "./billing/BillingPage";
import { AboutPage } from "./settings/AboutPage";
import { AppearancePage } from "./settings/AppearancePage";
import { ArchivePage } from "./settings/ArchivePage";
import { CapabilitiesPage } from "./settings/CapabilitiesPage";
import { DataPage } from "./settings/DataPage";
import { ExpertsPage } from "./settings/ExpertsPage";
import { GeneralPage } from "./settings/GeneralPage";
import { HooksPage } from "./settings/HooksPage";
import ImportCapabilityModal from "./settings/ImportCapabilityModal";
import { MemoryPage } from "./settings/MemoryPage";
import { ModelsPage } from "./settings/ModelsPage";
import { NotificationsPage } from "./settings/NotificationsPage";
import { PersonalPreferencePage } from "./settings/PersonalPreferencePage";
import { ShortcutsPage } from "./settings/ShortcutsPage";
import { StoragePage } from "./settings/StoragePage";
import "./settings.css";
import "./settings-layout.css";

export interface SettingsProps {
  section?: SettingsSectionId;
}

export function Settings({ section = "general" }: SettingsProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const [searchParams, setSearchParams] = useSearchParams();
  // 市场发现页「添加插件／添加技能」深链：带 import=1&kind=<kind> 进入即打开导入弹窗并预选类型
  const [importOpen, setImportOpen] = useState(searchParams.get("import") === "1");
  const importKindParam = searchParams.get("kind");
  const importKind = importKindParam === "skill" || importKindParam === "plugin"
    || importKindParam === "connector"
    ? importKindParam
    : null;
  const closeImport = () => {
    setImportOpen(false);
    if (searchParams.has("import") || searchParams.has("kind")) {
      const next = new URLSearchParams(searchParams);
      next.delete("import");
      next.delete("kind");
      setSearchParams(next, { replace: true });
    }
  };
  const openImport = () => {
    if (searchParams.has("kind")) {
      const next = new URLSearchParams(searchParams);
      next.delete("kind");
      setSearchParams(next, { replace: true });
    }
    setImportOpen(true);
  };
  const invalidateCapabilities = () => void queryClient.invalidateQueries({
    queryKey: accountKey(accountId, "capabilities-installed"),
  });
  const current = settingsSections.find((item) => item.id === section) ?? settingsSections[0];
  const split = section === "memory";
  return (
    <div className={"uw-page uw-settings-page" + (split ? " uw-settings-split-page" : "")}>
      <div className={"uw-settings-inner" + (split ? " uw-settings-split-inner" : "")}>
        <div className="uw-page-head uw-settings-head">
          <div>
            <h1 className="uw-page-title">{current.title ?? current.label}</h1>
            <p className="uw-page-sub">{current.description}</p>
          </div>
          {section === "capabilities" && (
            <div className="uw-page-head-actions">
              <Button onClick={() => navigate("/capabilities")}>能力市场</Button>
              <Button onClick={openImport}>导入</Button>
            </div>
          )}
          {section === "experts" && (
            <div className="uw-page-head-actions">
              <Button onClick={() => navigate("/experts")}>专家市场</Button>
            </div>
          )}
        </div>
        {section === "billing" && <BillingPage />}
        {section === "appearance" && <AppearancePage />}
        {section === "general" && <GeneralPage />}
        {section === "shortcuts" && <ShortcutsPage />}
        {section === "notifications" && <NotificationsPage />}
        {section === "storage" && <StoragePage />}
        {section === "models" && <ModelsPage />}
        {section === "memory" && <MemoryPage />}
        {section === "capabilities" && <CapabilitiesPage />}
        {section === "hooks" && <HooksPage />}
        {section === "experts" && <ExpertsPage />}
        {section === "personal-preference" && <PersonalPreferencePage />}
        {section === "archive" && <ArchivePage />}
        {section === "data" && <DataPage />}
        {section === "about" && <AboutPage />}
        {section === "capabilities" && (
          <ImportCapabilityModal
            open={importOpen}
            kind={importKind}
            onClose={closeImport}
            onImported={invalidateCapabilities}
          />
        )}
      </div>
    </div>
  );
}

export default Settings;
