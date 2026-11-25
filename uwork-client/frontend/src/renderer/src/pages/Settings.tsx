import { settingsSections, type SettingsSectionId } from "../components/SettingsNav";
import { AboutPage } from "./settings/AboutPage";
import { AppearancePage } from "./settings/AppearancePage";
import { DataPage } from "./settings/DataPage";
import { MemoryPage } from "./settings/MemoryPage";
import { ModelsPreferencesPage } from "./settings/ModelsPreferencesPage";
import { WorkspacesPage } from "./settings/WorkspacesPage";
import "./settings.css";

export interface SettingsProps {
  section?: SettingsSectionId;
}

export function Settings({ section = "models" }: SettingsProps) {
  const current = settingsSections.find((item) => item.id === section) ?? settingsSections[1];
  const split = section === "memory" || section === "workspaces";
  return (
    <div className={`uw-page${split ? " uw-settings-split-page" : ""}`}>
      <div className={`uw-page-inner${section === "models" ? "" : "-narrow"}${split ? " uw-settings-split-inner" : ""}`}>
        <div className="uw-page-head">
          <div>
            <h1 className="uw-page-title">{current.label}</h1>
            <p className="uw-page-sub">{current.description}</p>
          </div>
        </div>
        {section === "appearance" && <AppearancePage />}
        {section === "models" && <ModelsPreferencesPage />}
        {section === "memory" && <MemoryPage />}
        {section === "workspaces" && <WorkspacesPage />}
        {section === "data" && <DataPage />}
        {section === "about" && <AboutPage />}
      </div>
    </div>
  );
}

export default Settings;
