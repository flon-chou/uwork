// 能力类型页签（2026-12-25 版式整改轮）：发现页与详情整页共用同一组件与同一位置，
// 当前类型高亮；点击切到对应类型（发现页改 URL 参数，详情页回列表页）。

export type CapabilityKindKey = "plugin" | "skill" | "connector";

export const CAPABILITY_KINDS: readonly {
  key: CapabilityKindKey;
  label: string;
}[] = [
  { key: "plugin", label: "插件" },
  { key: "skill", label: "技能" },
  { key: "connector", label: "连接器" },
];

export function CapabilityKindTabs({
  kind,
  onSelect,
}: {
  kind: CapabilityKindKey;
  onSelect: (kind: CapabilityKindKey) => void;
}) {
  return (
    <div className="uw-market-tabs" role="tablist" aria-label="能力类别">
      {CAPABILITY_KINDS.map((item) => (
        <button
          key={item.key}
          type="button"
          role="tab"
          aria-selected={kind === item.key}
          className={`uw-market-tab${kind === item.key ? " uw-market-tab-active" : ""}`}
          onClick={() => onSelect(item.key)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}