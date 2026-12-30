// 能力类型页签：发现页顶部直接以三类型 Tab 作为入口，并给出当前类型简介。

import { Tabs } from "antd";
import type { ReactNode } from "react";

export type CapabilityKindKey = "plugin" | "skill" | "connector";

export const CAPABILITY_KINDS: readonly {
  key: CapabilityKindKey;
  label: string;
  intro: string;
}[] = [
  {
    key: "plugin",
    label: "插件",
    intro: "组合多个技能、连接器与资源的能力包，安装后整套工作流即可使用。",
  },
  {
    key: "skill",
    label: "技能",
    intro: "可按需调用的工作流包，为任务补充专业方法与步骤。",
  },
  {
    key: "connector",
    label: "连接器",
    intro: "以 MCP 形态接入外部工具与服务，安装并授权后可在任务中调用。",
  },
];

export function CapabilityKindTabs({
  kind,
  onSelect,
  extra,
}: {
  kind: CapabilityKindKey;
  onSelect: (kind: CapabilityKindKey) => void;
  extra?: ReactNode;
}) {
  return (
    <Tabs
      className="uw-market-tabs"
      activeKey={kind}
      items={CAPABILITY_KINDS.map((item) => ({ key: item.key, label: item.label }))}
      tabBarExtraContent={extra}
      tabBarGutter={4}
      onChange={(key) => onSelect(key as CapabilityKindKey)}
    />
  );
}
