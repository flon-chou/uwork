import { useEffect, useId, useRef, type KeyboardEvent } from "react";
import { useSearchParams } from "react-router";
import InstalledCapabilitiesPanel from "../components/InstalledCapabilitiesPanel";
import InstalledExpertsPanel from "../components/InstalledExpertsPanel";

type LibraryType = "expert" | "capability";

const tabs: { key: LibraryType; label: string }[] = [
  { key: "expert", label: "专家" },
  { key: "capability", label: "能力" },
];

export default function MyCapabilities() {
  const [params, setParams] = useSearchParams();
  const requested = params.get("type");
  const activeType: LibraryType = requested === "capability" ? "capability" : "expert";
  const baseId = useId();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const expertTabId = `${baseId}-expert-tab`;
  const capabilityTabId = `${baseId}-capability-tab`;
  const expertPanelId = `${baseId}-expert-panel`;
  const capabilityPanelId = `${baseId}-capability-panel`;

  useEffect(() => {
    if (requested !== null && requested !== activeType) {
      setParams({ type: activeType }, { replace: true });
    }
  }, [activeType, requested, setParams]);

  const moveFocus = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next: number | undefined;
    if (event.key === "ArrowRight" || event.key === "End") next = event.key === "End" ? tabs.length - 1 : (index + 1) % tabs.length;
    if (event.key === "ArrowLeft" || event.key === "Home") next = event.key === "Home" ? 0 : (index - 1 + tabs.length) % tabs.length;
    if (next === undefined) return;
    event.preventDefault();
    tabRefs.current[next]?.focus();
  };

  return (
    <div className="uw-page"><div className="uw-page-inner">
      <div className="uw-page-head"><div><h1 className="uw-page-title">我的能力</h1><p className="uw-page-sub">管理已安装的专家与能力</p></div></div>
      <div className="uw-library-tabs" role="tablist" aria-label="我的能力分类">
        {tabs.map((tab, index) => {
          const selected = tab.key === activeType;
          return (
            <button
              key={tab.key}
              ref={(element) => { tabRefs.current[index] = element; }}
              id={tab.key === "expert" ? expertTabId : capabilityTabId}
              type="button"
              role="tab"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              className="uw-library-tab"
              onKeyDown={(event) => moveFocus(event, index)}
              onClick={() => setParams({ type: tab.key })}>
              {tab.label}
            </button>
          );
        })}
      </div>
      {activeType === "expert" ? (
        <div id={expertPanelId} role="tabpanel" aria-labelledby={expertTabId}>
          <InstalledExpertsPanel />
        </div>
      ) : (
        <div id={capabilityPanelId} role="tabpanel" aria-labelledby={capabilityTabId}>
          <InstalledCapabilitiesPanel />
        </div>
      )}
    </div></div>
  );
}
