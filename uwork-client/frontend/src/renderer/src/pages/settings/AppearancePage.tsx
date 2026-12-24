import { AppearanceGallery } from "../../components/AppearanceGallery";
import { SettingsCard, SettingsSections } from "../../components/settings/SettingsLayout";

/**
 * 外观页（US-CLI-70 主题库，2026-12）：顶部大预览（当前主题的应用外壳＋新任务空态
 * ＋输入区；大预览是空态之外唯一允许壁纸背景的位置）＋主题库画廊
 * （默认两卡＋跟随系统分段控件＋壁纸四卡）。点击任一主题立即应用并持久化。
 */
export function AppearancePage() {
  return (
    <SettingsSections>
      <SettingsCard>
        <div className="uw-settings-card-pad" data-testid="appearance-mode">
          <div className="uw-appearance-hero" data-testid="appearance-hero" aria-hidden="true">
            <div className="uw-appearance-hero-shell">
              <span className="uw-appearance-hero-sidebar">
                <i /><i /><i />
              </span>
              <span className="uw-appearance-hero-main">
                <span className="uw-appearance-hero-empty">
                  <b className="uw-appearance-hero-greet" />
                  <em className="uw-appearance-hero-prompt" />
                  <em className="uw-appearance-hero-prompt uw-is-short" />
                </span>
                <span className="uw-appearance-hero-composer" />
              </span>
            </div>
          </div>
          <AppearanceGallery />
          <p className="uw-settings-footnote uw-appearance-footnote">壁纸只出现在新会话空态。</p>
        </div>
      </SettingsCard>
    </SettingsSections>
  );
}
