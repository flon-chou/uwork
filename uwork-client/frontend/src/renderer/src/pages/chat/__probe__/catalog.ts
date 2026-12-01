// Task 14：XCard 探针本地 catalog（设计真源 §16：本地 catalog、禁远程 catalog）。
// 只服务探针（__probe__），不进生产消息链、不挂生产路由。

import { registerCatalog } from "@ant-design/x-card";
import type { Catalog } from "@ant-design/x-card";

/** 探针固定使用的本地 catalogId（必须 local:// 前缀） */
export const PROBE_CATALOG_ID = "local://uwork-xcard-probe.json";

/**
 * 探针本地 catalog：只登记探针自绘的四个组件。
 * probeKey/probePath 是探针观测约定（用于把渲染结果回写观测记录），一并登记避免校验告警。
 */
export const PROBE_CATALOG: Catalog = {
  catalogId: PROBE_CATALOG_ID,
  components: {
    ProbeText: {
      type: "object",
      properties: { text: { type: "string" }, probeKey: { type: "string" } },
      required: ["text"],
    },
    ProbeButton: {
      type: "object",
      properties: { text: { type: "string" }, action: { type: "object" }, probeKey: { type: "string" } },
      required: ["text"],
    },
    ProbeInput: {
      type: "object",
      properties: {
        value: { type: "string" },
        probePath: { type: "string" },
        probeKey: { type: "string" },
        label: { type: "string" },
      },
      required: ["value", "probePath"],
    },
    ProbeColumn: {
      type: "object",
      properties: { probeKey: { type: "string" } },
    },
  },
};

let registered = false;

/** 幂等注册本地 catalog（必须在渲染前注册；loadCatalog 对已注册 id 直接命中缓存） */
export function registerProbeCatalog(): void {
  if (registered) return;
  registerCatalog(PROBE_CATALOG);
  registered = true;
}
