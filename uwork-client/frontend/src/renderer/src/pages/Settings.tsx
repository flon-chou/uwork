import { settingsSections, type SettingsSectionId } from "../components/SettingsNav";
import { AboutPage } from "./settings/AboutPage";
import { AppearancePage } from "./settings/AppearancePage";
import { DataPage } from "./settings/DataPage";
import { ModelsPreferencesPage } from "./settings/ModelsPreferencesPage";
import "./settings.css";

export interface SettingsProps {
  section?: SettingsSectionId;
}

export function Settings({ section = "models" }: SettingsProps) {
  const current = settingsSections.find((item) => item.id === section) ?? settingsSections[1];
  return (
    <div className="uw-page">
      <div className={`uw-page-inner${section === "models" ? "" : "-narrow"}`}>
        <div className="uw-page-head">
          <div>
            <h1 className="uw-page-title">{current.label}</h1>
            <p className="uw-page-sub">{current.description}</p>
          </div>
        </div>
        {section === "appearance" && <AppearancePage />}
        {section === "models" && <ModelsPreferencesPage />}
        {section === "data" && <DataPage />}
        {section === "about" && <AboutPage />}
      </div>
    </div>
  );
}

export default Settings;
