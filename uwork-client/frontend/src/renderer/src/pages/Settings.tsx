import { Button } from "antd";
import { useState } from "react";
import { useNavigate } from "react-router";
import { settingsSections, type SettingsSectionId } from "../components/SettingsNav";
import { BillingPage } from "./billing/BillingPage";
import { AboutPage } from "./settings/AboutPage";
import { AppearancePage } from "./settings/AppearancePage";
import { ArchivePage } from "./settings/ArchivePage";
import { CapabilitiesPage } from "./settings/CapabilitiesPage";
import { DataPage } from "./settings/DataPage";
import { ExpertsPage } from "./settings/ExpertsPage";
import { GeneralPage } from "./settings/GeneralPage";
import { MemoryPage } from "./settings/MemoryPage";
import { ModelsPage } from "./settings/ModelsPage";
import { NotificationsPage } from "./settings/NotificationsPage";
import { ShortcutsPage } from "./settings/ShortcutsPage";
import { StoragePage } from "./settings/StoragePage";
import "./settings.css";

export interface SettingsProps {
  section?: SettingsSectionId;
}

export function Settings({ section = "general" }: SettingsProps) {
  const navigate = useNavigate();
  const current = settingsSections.find((item) => item.id === section) ?? settingsSections[0];
  const [modelDialog, setModelDialog] = useState<null | "add" | "manage">(null);
  const split = section === "memory";
  return (
    <div className={`uw-page${split ? " uw-settings-split-page" : ""}`}>
      <div className={`uw-page-inner-narrow${split ? " uw-settings-split-inner" : ""}`}>
        <div className="uw-page-head">
          <div>
            <h1 className="uw-page-title">{current.title ?? current.label}</h1>
            <p className="uw-page-sub">{current.description}</p>
          </div>
          {section === "models" && (
            <div className="uw-page-head-actions">
              <Button onClick={() => setModelDialog("manage")}>模型管理</Button>
              <Button type="primary" onClick={() => setModelDialog("add")}>+ 添加模型</Button>
            </div>
          )}
          {section === "capabilities" && (
            <div className="uw-page-head-actions">
              <Button onClick={() => navigate("/capabilities")}>能力市场</Button>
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
        {section === "models" && (
          <ModelsPage
            addOpen={modelDialog === "add"}
            manageOpen={modelDialog === "manage"}
            onDialogChange={setModelDialog}
          />
        )}
        {section === "memory" && <MemoryPage />}
        {section === "capabilities" && <CapabilitiesPage />}
        {section === "experts" && <ExpertsPage />}
        {section === "archive" && <ArchivePage />}
        {section === "data" && <DataPage />}
        {section === "about" && <AboutPage />}
      </div>
    </div>
  );
}

export default Settings;
