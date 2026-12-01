// Task 14：XCard A2UI v0.9 隔离探针（设计真源 §16）。
// 职责：在隔离环境里测量 @ant-design/x-card@2.10.0 对 v0.9 命令流的真实行为——
// 命令语义、绑定、action、渐进渲染、非法输入隔离、JSON Pointer 边界、无障碍与性能。
// 铁律：本地 catalog（local://）、固定命令、假数据；远程 catalog 一律拒绝；零网络请求；
// 不挂生产路由、不进 Blocks、不读会话。此文件只被探针测试导入，禁止被生产代码引用。

import React, { createContext, useContext, useEffect, useMemo } from "react";
import { act, render } from "@testing-library/react";
import { XCard } from "@ant-design/x-card";
import type { ActionPayload, XAgentCommand_v0_9 } from "@ant-design/x-card";
import { PROBE_CATALOG_ID, registerProbeCatalog } from "./catalog";

export { PROBE_CATALOG, PROBE_CATALOG_ID, registerProbeCatalog } from "./catalog";

/** 探针默认 surfaceId */
export const PROBE_SURFACE_ID = "probe";

/** v0.9 扁平邻接表组件描述（探针侧形状；与包内 BaseComponent_v0_9 结构兼容） */
export interface ProbeComponentSpec {
  id: string;
  component: string;
  child?: string;
  children?: string[];
  [key: string]: unknown;
}

/** 单个 surface 的可观测状态：catalog 登记、最近组件树规模、root 在位、经组件观测到的绑定值 */
export interface ProbeSurfaceState {
  catalogId: string | null;
  componentCount: number;
  rootPresent: boolean;
  dataModel: Record<string, string | null>;
}

export interface ProbeState {
  surfaces: Record<string, ProbeSurfaceState>;
}

/** 探针观测记录：组件渲染回写 + action/点击/React 错误收集 */
export interface ProbeRecord {
  readonly texts: Map<string, string | null>;
  readonly actions: ActionPayload[];
  readonly clicks: { surfaceId: string; button: string }[];
  readonly errors: string[];
  setText(surfaceId: string, key: string, value: unknown): void;
  clearText(surfaceId: string, key: string): void;
}

export function createProbeRecord(): ProbeRecord {
  const texts = new Map<string, string | null>();
  return {
    texts,
    actions: [],
    clicks: [],
    errors: [],
    setText(surfaceId, key, value) {
      texts.set(`${surfaceId}:${key}`, value === null || value === undefined ? null : String(value));
    },
    clearText(surfaceId, key) {
      texts.delete(`${surfaceId}:${key}`);
    },
  };
}

export interface RenderProbeOptions {
  /** 故意传入远程 catalog 地址：探针策略必须拒绝（禁远程 catalog） */
  catalogUrl?: string;
  /** 固定命令序列（重放日志） */
  commands?: XAgentCommand_v0_9[];
}

export interface ProbeResult {
  /** 探针策略错误（如远程 catalog 拒绝）；null 表示已正常挂载 */
  readonly error: string | null;
  readonly surfaceCount: number;
  readonly state: ProbeState;
  readonly record: ProbeRecord;
  readonly errors: readonly string[];
  readonly container: HTMLElement;
  /** 排空微任务与 effect（catalog 异步装载等） */
  flush(): Promise<void>;
  /** 追加命令并重渲染（渐进渲染/重放/乱序探针入口） */
  append(commands: XAgentCommand_v0_9[]): Promise<void>;
  /** 整体替换命令序列 */
  setCommands(commands: XAgentCommand_v0_9[]): Promise<void>;
  unmount(): void;
}

// ─── v0.9 命令构造器（固定形状，version 恒 v0.9） ────────────────────────────

export function createSurface(surfaceId: string = PROBE_SURFACE_ID, catalogId: string = PROBE_CATALOG_ID): XAgentCommand_v0_9 {
  return { version: "v0.9", createSurface: { surfaceId, catalogId } };
}

export function updateComponents(surfaceId: string, components: ProbeComponentSpec[]): XAgentCommand_v0_9 {
  return { version: "v0.9", updateComponents: { surfaceId, components } };
}

export function updateDataModel(surfaceId: string, path: string, value: unknown): XAgentCommand_v0_9 {
  return { version: "v0.9", updateDataModel: { surfaceId, path, value } };
}

export function deleteSurface(surfaceId: string): XAgentCommand_v0_9 {
  return { version: "v0.9", deleteSurface: { surfaceId } };
}

// ─── 组件描述构造器（邻接表扁平形状，probeKey 用于观测归位） ─────────────────

export function probeColumn(id: string, children: string[], probeKey?: string): ProbeComponentSpec {
  return { id, component: "ProbeColumn", children, probeKey: probeKey ?? id };
}

export function probeText(id: string, text: string | { path: string }, probeKey?: string): ProbeComponentSpec {
  return { id, component: "ProbeText", text, probeKey: probeKey ?? id };
}

export function probeButton(
  id: string,
  text: string,
  action?: Record<string, unknown>,
  probeKey?: string,
): ProbeComponentSpec {
  const spec: ProbeComponentSpec = { id, component: "ProbeButton", text, probeKey: probeKey ?? id };
  if (action !== undefined) spec.action = action;
  return spec;
}

export function probeInput(
  id: string,
  value: { path: string },
  probePath: string,
  probeKey?: string,
  label?: string,
): ProbeComponentSpec {
  // probePath 去掉前导 /：v0.9 会把以 / 开头的字符串 prop 当作路径引用解析成数据值（探针怪癖），
  // 组件内再拼回完整路径做写回。
  const spec: ProbeComponentSpec = {
    id,
    component: "ProbeInput",
    value,
    probePath: probePath.replace(/^\//, ""),
    probeKey: probeKey ?? id,
  };
  if (label !== undefined) spec.label = label;
  return spec;
}

// ─── 探针自绘组件（零色值字面量，颜色继承宿主；aria 语义内置） ────────────────

interface ProbeSurfaceCtx {
  surfaceId: string;
  record: ProbeRecord;
}

const ProbeSurfaceContext = createContext<ProbeSurfaceCtx | null>(null);

function useProbeSurface(): ProbeSurfaceCtx {
  const ctx = useContext(ProbeSurfaceContext);
  if (ctx === null) throw new Error("探针组件必须在 ProbeSurfaceContext 内使用");
  return ctx;
}

function ProbeTextView({ text, probeKey }: { text?: unknown; probeKey?: string }) {
  const ctx = useProbeSurface();
  const key = probeKey ?? "text";
  useEffect(() => {
    ctx.record.setText(ctx.surfaceId, key, text);
    return () => ctx.record.clearText(ctx.surfaceId, key);
  });
  return (
    <p data-probe="text" data-probe-key={key} aria-live="polite">
      {text === null || text === undefined ? "" : String(text)}
    </p>
  );
}

function ProbeButtonView({
  text,
  probeKey,
  onAction,
}: {
  text?: unknown;
  probeKey?: string;
  onAction?: (name: string, context: Record<string, unknown>) => void;
}) {
  const ctx = useProbeSurface();
  const key = probeKey ?? "button";
  const handleClick = () => {
    ctx.record.clicks.push({ surfaceId: ctx.surfaceId, button: key });
    onAction?.("click", {});
  };
  return (
    <button type="button" data-probe="button" data-probe-key={key} onClick={handleClick}>
      {text === null || text === undefined ? "" : String(text)}
    </button>
  );
}

function ProbeInputView({
  value,
  probePath,
  probeKey,
  label,
  onDataChange,
}: {
  value?: unknown;
  probePath?: string;
  probeKey?: string;
  label?: string;
  onDataChange?: (path: string, next: unknown) => void;
}) {
  const ctx = useProbeSurface();
  const key = probeKey ?? "input";
  useEffect(() => {
    ctx.record.setText(ctx.surfaceId, key, value);
    return () => ctx.record.clearText(ctx.surfaceId, key);
  });
  return (
    <input
      data-probe="input"
      data-probe-key={key}
      aria-label={label ?? key}
      value={value === null || value === undefined ? "" : String(value)}
      onChange={(event) => {
        if (probePath !== undefined) onDataChange?.(`/${probePath}`, event.target.value);
      }}
    />
  );
}

function ProbeColumnView({ children }: { children?: React.ReactNode }) {
  return <div data-probe="column">{children}</div>;
}

/** 组件映射必须是模块级稳定常量（官方规则：不得内联重建，避免无谓重渲染） */
const PROBE_COMPONENTS = {
  ProbeText: ProbeTextView,
  ProbeButton: ProbeButtonView,
  ProbeInput: ProbeInputView,
  ProbeColumn: ProbeColumnView,
};

// ─── surface 登记簿（镜像协议语义：create 登记 / update 计数 / delete 注销） ──

interface ProbeRegistryEntry {
  catalogId: string | null;
  componentCount: number;
  rootPresent: boolean;
}

function buildRegistry(commands: XAgentCommand_v0_9[]): Map<string, ProbeRegistryEntry> {
  const registry = new Map<string, ProbeRegistryEntry>();
  for (const cmd of commands) {
    if ("createSurface" in cmd) {
      const { surfaceId, catalogId } = cmd.createSurface;
      const existing = registry.get(surfaceId);
      registry.set(surfaceId, {
        catalogId: catalogId ?? existing?.catalogId ?? null,
        componentCount: existing?.componentCount ?? 0,
        rootPresent: existing?.rootPresent ?? false,
      });
    } else if ("updateComponents" in cmd) {
      const entry = registry.get(cmd.updateComponents.surfaceId);
      if (entry) {
        entry.componentCount = cmd.updateComponents.components.length;
        entry.rootPresent = cmd.updateComponents.components.some((c) => c.id === "root");
      }
    } else if ("deleteSurface" in cmd) {
      registry.delete(cmd.deleteSurface.surfaceId);
    }
  }
  return registry;
}

function buildState(commands: XAgentCommand_v0_9[], record: ProbeRecord): ProbeState {
  const surfaces: Record<string, ProbeSurfaceState> = {};
  for (const [surfaceId, entry] of buildRegistry(commands)) {
    const dataModel: Record<string, string | null> = {};
    const prefix = `${surfaceId}:`;
    for (const [key, value] of record.texts) {
      if (key.startsWith(prefix)) dataModel[key.slice(prefix.length)] = value;
    }
    surfaces[surfaceId] = {
      catalogId: entry.catalogId,
      componentCount: entry.componentCount,
      rootPresent: entry.rootPresent,
      dataModel,
    };
  }
  return { surfaces };
}

/** 重复 createSurface（同 surfaceId）折叠为一个 surface 后的初始状态——计划 Step 1 断言基准 */
export const probeInitialState: ProbeState = {
  surfaces: {
    [PROBE_SURFACE_ID]: {
      catalogId: PROBE_CATALOG_ID,
      componentCount: 0,
      rootPresent: false,
      dataModel: {},
    },
  },
};

// ─── 渲染宿主 ────────────────────────────────────────────────────────────────

class ProbeErrorBoundary extends React.Component<{ onError: (message: string) => void; children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: Error): void {
    this.props.onError(error.message);
  }

  render() {
    if (this.state.failed) return <div data-probe="boundary">探针捕获到渲染错误</div>;
    return this.props.children;
  }
}

function ProbeHost({
  commands,
  record,
  onAction,
}: {
  commands: XAgentCommand_v0_9[];
  record: ProbeRecord;
  onAction: (payload: ActionPayload) => void;
}) {
  const registry = useMemo(() => buildRegistry(commands), [commands]);
  return (
    <ProbeErrorBoundary onError={(message) => record.errors.push(message)}>
      <XCard.Box commands={commands} components={PROBE_COMPONENTS} onAction={onAction}>
        {Array.from(registry.keys()).map((surfaceId) => (
          <ProbeSurfaceContext.Provider key={surfaceId} value={{ surfaceId, record }}>
            <XCard.Card id={surfaceId} />
          </ProbeSurfaceContext.Provider>
        ))}
      </XCard.Box>
    </ProbeErrorBoundary>
  );
}

// ─── 探针策略：远程 catalog 一律拒绝（含 catalogUrl 与命令内 catalogId 两条路） ─

function probePolicyError(options: RenderProbeOptions): string | null {
  if (options.catalogUrl !== undefined) {
    return `remote catalog is forbidden: ${options.catalogUrl}（探针只允许 local:// 本地 catalog）`;
  }
  for (const cmd of options.commands ?? []) {
    if ("createSurface" in cmd) {
      const { catalogId } = cmd.createSurface;
      if (!catalogId.startsWith("local://")) {
        return `remote catalog is forbidden: ${catalogId}（探针只允许 local:// 本地 catalog）`;
      }
    }
  }
  return null;
}

function policyRejectedResult(error: string, record: ProbeRecord): ProbeResult {
  const detached = document.createElement("div");
  const refuse = () => {
    throw new Error("探针已因策略错误拒绝渲染，无法追加命令");
  };
  return {
    get error() {
      return error;
    },
    get surfaceCount() {
      return 0;
    },
    get state(): ProbeState {
      return { surfaces: {} };
    },
    get record() {
      return record;
    },
    get errors() {
      return record.errors;
    },
    get container() {
      return detached;
    },
    async flush() {
      // 错误路径未挂载任何组件，无微任务可排
    },
    async append() {
      refuse();
    },
    async setCommands() {
      refuse();
    },
    unmount() {},
  };
}

/**
 * 挂载隔离探针并返回可测量结果。同步返回（红测形状）；DOM/异步结论经 flush() 排空后断言。
 * 零网络请求：catalogId 一律 local:// 且已注册，loadCatalog 只走内存缓存。
 */
export function renderProbe(options: RenderProbeOptions = {}): ProbeResult {
  registerProbeCatalog();
  const record = createProbeRecord();
  const policyError = probePolicyError(options);
  if (policyError !== null) return policyRejectedResult(policyError, record);

  let current: XAgentCommand_v0_9[] = [...(options.commands ?? [])];
  const handleAction = (payload: ActionPayload) => {
    record.actions.push(payload);
  };
  const utils = render(<ProbeHost commands={current} record={record} onAction={handleAction} />);
  const rerenderWith = (next: XAgentCommand_v0_9[]) => {
    current = next;
    utils.rerender(<ProbeHost commands={current} record={record} onAction={handleAction} />);
  };
  return {
    get error() {
      return null;
    },
    get surfaceCount() {
      return buildRegistry(current).size;
    },
    get state() {
      return buildState(current, record);
    },
    get record() {
      return record;
    },
    get errors() {
      return record.errors;
    },
    get container() {
      return utils.container;
    },
    async flush() {
      await act(async () => {
        for (let round = 0; round < 4; round += 1) {
          await new Promise<void>((resolve) => setImmediate(() => resolve()));
        }
      });
    },
    async append(next) {
      await act(async () => {
        rerenderWith([...current, ...next]);
      });
    },
    async setCommands(next) {
      await act(async () => {
        rerenderWith([...next]);
      });
    },
    unmount() {
      utils.unmount();
    },
  };
}
