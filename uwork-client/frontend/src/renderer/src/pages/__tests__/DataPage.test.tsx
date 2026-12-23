import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Settings } from "../Settings";

afterEach(() => vi.unstubAllGlobals());

function renderSettings(section: "appearance" | "models" | "data" | "about") {
  vi.stubGlobal("uwork", { updater: { status: () => Promise.resolve({ version: "0.1.0", channel: "stable" }), onEvent: () => () => {} } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter><Settings section={section} /></MemoryRouter></QueryClientProvider>);
}

describe("设置容器", () => {
  it.each(["appearance", "models", "data", "about"] as const)("%s 使用统一窄容器", (section) => {
    const { container } = renderSettings(section);
    expect(container.querySelector(".uw-page-inner-narrow")).not.toBeNull();
  });

  it("本地数据页标题不重复", () => {
    renderSettings("data");
    expect(screen.getAllByRole("heading", { name: "本地数据" })).toHaveLength(1);
  });
});
