import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelsPreferencesPage } from "../settings/ModelsPreferencesPage";
import type { ModelRow } from "../../api";

const model = (id: string, supports = true): ModelRow => ({
  model_id: id, model_class: "openai_chat", label: id, status: "active", context_size: 100000,
  output_size: 10000, supports_thinking: supports, thinking_forced: false, budget_only: false,
  is_available: true, unavailable_reason: null, display_group: null, sort_order: 0,
  default_level: supports ? "medium" : "off", default_window_ratio: 0.8, level_map: {},
  thinking_ineffective_risk: false, price: null, slider_bounds: [30000, 90000],
  level_labels: {}, has_official_card: true,
});

function renderPage(rows: ModelRow[]) {
  vi.stubGlobal("uwork", { settings: {
    models: () => Promise.resolve({ overlay_available: true, models: rows }),
    preferences: () => Promise.resolve({ status: 200, pref_version: 1, defaults: {}, overrides: {} }),
    savePreferences: vi.fn().mockResolvedValue({ status: 200, body: {} }),
  } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ModelsPreferencesPage /></QueryClientProvider>);
}

afterEach(() => vi.unstubAllGlobals());

describe("模型偏好单表", () => {
  it("默认状态不误报非法组合且只有一个倍率列", async () => {
    renderPage([model("m-a"), model("m-plain", false)]);
    expect(await screen.findByText("m-a")).toBeInTheDocument();
    expect(screen.queryByText(/非法组合/)).toBeNull();
    expect(screen.getAllByRole("columnheader", { name: "倍率" })).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "模型偏好" })).toBeInTheDocument();
    expect(document.querySelector("select")).toBeNull();
    expect(document.querySelector('input[type="range"]')).toBeNull();
  });

  it("改动出现未保存计数，恢复默认后消失", async () => {
    renderPage([model("m-a")]);
    const toggle = await screen.findByLabelText("thinking-m-a");
    fireEvent.click(toggle);
    expect(await screen.findByText(/未保存 1 个模型/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /恢\s*复\s*默\s*认/ }));
    expect(screen.queryByText(/未保存 1 个模型/)).toBeNull();
  });
});
