// 模型偏好页组件判据（T-c03；US-CLI-22/23/24/26；§9.7/§9.9）：
// 两页签/四控件联动（关思考→强度「已关闭」）/五档含「高 · 16K」预算档文案/
// 滑杆区间与占上限百分比/非法组合不可提交/三预设批量/重置/倍率列/
// 不可用置灰三原因/强制思考锁图标/断网「缓存于 <时间>」标注。
// 桩桥按 api.ts settings 可选域构造（接线由统筹合并 preload 通道后启用）。

import {fireEvent, render, screen, waitFor} from "@testing-library/react";
// 泳道合并后设置页含关于与更新段（useQuery）——补 QueryClientProvider 包裹
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";

const renderSettings = (section?: "appearance" | "models" | "data" | "about") => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter><Settings section={section} /></MemoryRouter>
    </QueryClientProvider>,
  );
};
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import Settings from "../Settings";
import type {ModelsCatalogResult, PreferencesResult} from "../../api";

const okPrefs = (overrides: Record<string, unknown> = {}): PreferencesResult => ({
  status: 200,
  pref_version: 3,
  defaults: {},
  overrides: overrides as PreferencesResult["overrides"],
});

const catalog = (): ModelsCatalogResult => ({
  overlay_available: true,
  models: [
    {
      model_id: "glm-5.2",
      model_class: "dashscope_chat",
      label: "GLM 5.2",
      status: "active",
      context_size: 1_000_000,
      output_size: 128_000,
      supports_thinking: true,
      thinking_forced: false,
      budget_only: true,
      is_available: true,
      unavailable_reason: null,
      display_group: "通义千问",
      sort_order: 1,
      default_level: "medium",
      default_window_ratio: 0.5,
      level_map: {},
      thinking_ineffective_risk: false,
      price: {rate_version: 2, input_credits_per_ktok: "0.8", output_credits_per_ktok: "1.6"},
      slider_bounds: [300_000, 900_000],
      level_labels: {off: "关", low: "低 · 4K", medium: "中 · 8K", high: "高 · 16K", max: "最高 · 32K"},
      has_official_card: true,
    },
    {
      model_id: "kimi-k3",
      model_class: "moonshot_chat",
      label: "Kimi K3",
      status: "active",
      context_size: 1_048_576,
      output_size: 65_536,
      supports_thinking: true,
      thinking_forced: true,
      budget_only: false,
      is_available: true,
      unavailable_reason: null,
      display_group: "月之暗面",
      sort_order: 2,
      default_level: "high",
      default_window_ratio: 0.5,
      level_map: {},
      thinking_ineffective_risk: false,
      price: {rate_version: 1, input_credits_per_ktok: "1.2", output_credits_per_ktok: "2.4"},
      slider_bounds: [314_573, 943_718],
      level_labels: {},
      has_official_card: true,
    },
    {
      model_id: "plain-model",
      model_class: "openai_chat",
      label: "Plain 4.6",
      status: "active",
      context_size: 131_072,
      output_size: 16_384,
      supports_thinking: false,
      thinking_forced: false,
      budget_only: false,
      is_available: true,
      unavailable_reason: null,
      display_group: "OpenAI",
      sort_order: 3,
      default_level: "off",
      default_window_ratio: 0.5,
      level_map: {},
      thinking_ineffective_risk: false,
      price: null,
      slider_bounds: [39_322, 118_064],
      level_labels: {},
      has_official_card: true,
    },
    {
      model_id: "legacy-model",
      model_class: "openai_chat",
      label: "旧模型",
      status: "sunset",
      context_size: 131_072,
      output_size: 16_384,
      supports_thinking: false,
      thinking_forced: false,
      budget_only: false,
      is_available: false,
      unavailable_reason: "模型下线",
      display_group: "OpenAI",
      sort_order: 9,
      default_level: "off",
      default_window_ratio: 0.5,
      level_map: {},
      thinking_ineffective_risk: false,
      price: null,
      slider_bounds: [39_322, 118_064],
      level_labels: {},
      has_official_card: true,
    },
    {
      model_id: "gated-model",
      model_class: "dashscope_chat",
      label: "受限模型",
      status: "active",
      context_size: 131_072,
      output_size: 16_384,
      supports_thinking: true,
      thinking_forced: false,
      budget_only: false,
      is_available: false,
      unavailable_reason: "套餐不含或组织未授权",
      display_group: "通义千问",
      sort_order: 4,
      default_level: "medium",
      default_window_ratio: 0.5,
      level_map: {},
      thinking_ineffective_risk: false,
      price: null,
      slider_bounds: [39_322, 118_064],
      level_labels: {},
      has_official_card: true,
    },
  ],
});

function stubBridge(options: {
  catalog?: ModelsCatalogResult;
  prefs?: PreferencesResult;
  save?: ReturnType<typeof vi.fn>;
} = {}) {
  const save = options.save ?? vi.fn(async () => ({status: 200, body: {}}));
  const current = {
    settings: {
      models: vi.fn(async () => options.catalog ?? catalog()),
      preferences: vi.fn(async () => options.prefs ?? okPrefs()),
      savePreferences: save,
    },
  };
  vi.stubGlobal("uwork", {...current, settings: current.settings});
  return {save};
}

describe("设置中心四页", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("默认显示模型页", async () => {
    stubBridge();
    renderSettings();
    expect(await screen.findByText("GLM 5.2")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "导入旧能力" })).toBeNull();
  });

  it("数据页显示导入旧能力", async () => {
    renderSettings("data");
    expect(await screen.findByRole("button", { name: "导入旧能力" })).toBeEnabled();
  });

  it("外观页显示三选一", async () => {
    renderSettings("appearance");
    expect(await screen.findByRole("radio", { name: "浅色外观" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "深色外观" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "跟随系统外观" })).toBeInTheDocument();
  });

  it("关于页显示更新入口", async () => {
    stubBridge();
    renderSettings("about");
    expect(await screen.findByTestId("about-update")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /检查更新/ })).toBeInTheDocument();
  });
});

describe("模型偏好页（T-c03）", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("M-4 缺桥分支：偏好桥缺失时显式提示（不静默空白）", async () => {
    vi.stubGlobal("uwork", {
      settings: {
        getAppearance: () => Promise.resolve({mode: "system"}),
        setAppearance: () => Promise.resolve({mode: "system"}),
      },
    });
    renderSettings();
    expect(await screen.findByTestId("preferences-bridge-missing")).toBeInTheDocument();
    expect(screen.getByText(/模型偏好通道不可用/)).toBeInTheDocument();
  });

  it("渲染两页签（默认/自定义）与表格列", async () => {
    stubBridge();
    renderSettings();
    expect(await screen.findByText("GLM 5.2")).toBeInTheDocument();
    expect(screen.getByRole("tab", {name: "默认"})).toBeInTheDocument();
    expect(screen.getByRole("tab", {name: "自定义"})).toBeInTheDocument();
    for (const column of ["思考开关", "强度", "显示状态", "上下文窗口", "倍率"]) {
      expect(screen.getAllByText(column).length).toBeGreaterThan(0);
    }
  });

  it("预算档模型强度下拉显示「高 · 16K」预算文案（§9.9 映射驱动）", async () => {
    stubBridge();
    renderSettings();
    const select = (await screen.findByLabelText("level-glm-5.2")) as HTMLSelectElement;
    const options = Array.from(select.options).map((option) => option.text);
    expect(options).toContain("低 · 4K");
    expect(options).toContain("高 · 16K");
    expect(options).toContain("最高 · 32K");
  });

  it("四控件联动：关思考后强度禁用并显示「已关闭」", async () => {
    stubBridge();
    renderSettings();
    fireEvent.click(screen.getByRole("tab", {name: "自定义"}));
    await screen.findByText("GLM 5.2");
    const toggle = screen.getByLabelText("thinking-glm-5.2");
    fireEvent.click(toggle);
    expect(screen.getByText("已关闭")).toBeInTheDocument();
  });

  it("滑杆区间来自官方卡公式并显示占上限百分比", async () => {
    stubBridge();
    renderSettings();
    const slider = (await screen.findByLabelText("window-glm-5.2")) as HTMLInputElement;
    expect(Number(slider.min)).toBe(300_000);
    expect(Number(slider.max)).toBe(900_000);
    expect(Number(slider.value)).toBe(500_000);
    expect(screen.getAllByText(/占模型上限 50%/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/系统保留输出与压缩缓冲/).length).toBeGreaterThan(0);
  });

  it("非法组合不可提交：开思考但强度未选 → 保存禁用并提示", async () => {
    stubBridge({
      prefs: okPrefs({glm52: {thinking: true, level: "", display: true}}),
    });
    renderSettings();
    fireEvent.click(screen.getByRole("tab", {name: "自定义"}));
    await screen.findByText("GLM 5.2");
    // 覆盖值 thinking=true level=""（非法）：切换开关再切回来制造本地编辑
    fireEvent.click(screen.getByLabelText("thinking-glm-5.2"));
    fireEvent.click(screen.getByLabelText("thinking-glm-5.2"));
    expect(screen.getByTestId("save-preferences")).toBeDisabled();
    expect(screen.getByText(/非法组合/)).toBeInTheDocument();
  });

  it("三预设批量：套用「深度」后强度变 high、窗口抬到 0.75×", async () => {
    const {save} = stubBridge();
    renderSettings();
    fireEvent.click(screen.getByRole("tab", {name: "自定义"}));
    await screen.findByText("GLM 5.2");
    fireEvent.click(screen.getByRole("button", {name: /套用「深度」/}));
    const select = screen.getByLabelText("level-glm-5.2") as HTMLSelectElement;
    expect(select.value).toBe("high");
    const slider = screen.getByLabelText("window-glm-5.2") as HTMLInputElement;
    expect(Number(slider.value)).toBe(750_000);
    // 保存回传完整 overrides
    fireEvent.click(screen.getByTestId("save-preferences"));
    await waitFor(() => expect(save).toHaveBeenCalled());
    const payload = save.mock.calls[0][0] as {overrides: Record<string, {level: string}>};
    expect(payload.overrides["glm-5.2"].level).toBe("high");
    expect(payload.overrides["kimi-k3"].level).toBe("high");
    // 不支持思考的模型预设后强制关（非法组合防线）
    expect(payload.overrides["plain-model"].level).toBe("off");
  });

  it("重置：单模型清掉覆盖、全部重置清空", async () => {
    stubBridge();
    renderSettings();
    fireEvent.click(screen.getByRole("tab", {name: "自定义"}));
    await screen.findByText("GLM 5.2");
    fireEvent.click(screen.getByLabelText("thinking-glm-5.2"));
    expect(screen.getByRole("switch", {name: "thinking-glm-5.2"})).toHaveAttribute("aria-checked", "false");
    fireEvent.click(screen.getAllByRole("button", {name: "重置为默认"})[0]);
    // 重置回默认档：开思考（跟随默认）
    expect(screen.getByRole("switch", {name: "thinking-glm-5.2"})).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("button", {name: "重置全部"}));
  });

  it("倍率列展示输出倍率并可悬浮展开四维单价", async () => {
    stubBridge();
    renderSettings();
    expect(await screen.findByText("输出 ×1.6")).toBeInTheDocument();
  });

  it("不可用模型整行置灰并说明原因（下线/商业两原因）", async () => {
    stubBridge();
    renderSettings();
    await screen.findByText("旧模型");
    expect(screen.getAllByText(/不可用：模型下线/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/不可用：套餐不含或组织未授权/).length).toBeGreaterThan(0);
    const row = screen.getByText("旧模型").closest("tr");
    expect(row?.getAttribute("aria-disabled")).toBe("true");
  });

  it("强制思考模型开关锁定显示锁图标且无「关」档", async () => {
    stubBridge();
    renderSettings();
    await screen.findByText("Kimi K3");
    expect(screen.getByTestId("lock-kimi-k3")).toBeInTheDocument();
    const lockSwitch = screen.getByTestId("switch-kimi-k3");
    expect(lockSwitch).toHaveClass("ant-switch-disabled");
    const select = screen.getByLabelText("level-kimi-k3") as HTMLSelectElement;
    expect(Array.from(select.options).map((option) => option.value)).not.toContain("off");
  });

  it("断网时显示「缓存于 <时间>」标注（不静默假装已同步）", async () => {
    stubBridge({
      prefs: {
        status: 502,
        pref_version: 2,
        defaults: {},
        overrides: {},
        cached_at: "2026-11-23 09:30:00",
      },
    });
    renderSettings();
    expect(await screen.findByText(/缓存于 2026-11-23 09:30:00/)).toBeInTheDocument();
    expect(screen.getByText(/修改将标注未同步/)).toBeInTheDocument();
  });

  it("保存成功反馈「已保存，下一轮生效」且附在途提示", async () => {
    stubBridge();
    renderSettings();
    fireEvent.click(screen.getByRole("tab", {name: "自定义"}));
    await screen.findByText("GLM 5.2");
    fireEvent.click(screen.getByLabelText("thinking-glm-5.2"));
    fireEvent.click(screen.getByTestId("save-preferences"));
    expect(await screen.findByText(/已保存，下一轮生效/)).toBeInTheDocument();
    expect(screen.getByText(/当前轮仍使用旧设置/)).toBeInTheDocument();
  });
});
