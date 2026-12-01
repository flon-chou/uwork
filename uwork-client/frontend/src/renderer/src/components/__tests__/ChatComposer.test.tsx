import { readFileSync } from "node:fs";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatComposer, type ChatComposerProps } from "../ChatComposer";
import type { ModelRow } from "../../api";

const model = (id: string, available = true): ModelRow => ({
  model_id: id, model_class: "openai_chat", label: id, status: "active",
  context_size: 100000, output_size: 10000, supports_thinking: false,
  thinking_forced: false, budget_only: false, is_available: available,
  unavailable_reason: available ? null : "组织未授权", display_group: null,
  sort_order: 0, default_level: "off", default_window_tokens: 102400,
  level_map: {}, price: null,
  slider_bounds: null, level_labels: {}, has_official_card: true,
});

const pickerSpace = (id: string, name: string) => ({
  id, name, icon: "doc", color: "seal", updated_at: "2026-11-24T09:30:00Z",
  folderPath: `/Users/u/${name}`, folderAvailable: true,
});

const baseProps: ChatComposerProps = {
  value: "", onChange: () => {}, onSubmit: () => {}, onInterrupt: () => {},
  models: [], modelId: null, onModelChange: () => {}, spaces: [], spaceId: null,
  onSpaceChange: () => {}, onSpacesChanged: () => {}, spaceLocked: false,
  running: false, awaitingConfirmation: false,
};

function wrapper(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>);
}

function StatefulComposer(props: Partial<ChatComposerProps>) {
  const [value, setValue] = useState("");
  return <ChatComposer {...baseProps} {...props} value={value} onChange={setValue} />;
}

describe("ChatComposer", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("custom: BYOK 模型不挂价格悬浮", () => {
    const pricing = vi.fn(async () => ({ status: 200, body: {} }));
    vi.stubGlobal("uwork", { billing: { pricing } });
    const custom = { ...model("custom:m1"), source: "custom" as const };
    wrapper(<ChatComposer {...baseProps} models={[custom]} modelId="custom:m1" />);

    expect(screen.queryByRole("button", { name: "查看模型价格详情" })).not.toBeInTheDocument();
    expect(pricing).not.toHaveBeenCalled();
  });

  it("多行文本域支持 Enter 发送、Shift+Enter 换行", async () => {
    const submit = vi.fn();
    wrapper(<StatefulComposer models={[model("m-a")]} modelId="m-a" onSubmit={submit} />);
    const input = screen.getByPlaceholderText("输入问题或任务");
    expect(input.tagName).toBe("TEXTAREA");
    await userEvent.type(input, "你好");
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(submit).not.toHaveBeenCalled();
    await userEvent.keyboard("{Enter}");
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("空输入按 Enter 不提交", () => {
    const submit = vi.fn();
    wrapper(<StatefulComposer models={[model("m-a")]} modelId="m-a" onSubmit={submit} />);
    fireEvent.keyDown(screen.getByPlaceholderText("输入问题或任务"), { key: "Enter" });
    expect(submit).not.toHaveBeenCalled();
  });

  it("输入法组合回车不提交", () => {
    const submit = vi.fn();
    wrapper(<StatefulComposer value="你好" onSubmit={submit} />);
    const input = screen.getByPlaceholderText("输入问题或任务");
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229, isComposing: true });
    fireEvent.compositionEnd(input);
    expect(submit).not.toHaveBeenCalled();
  });

  it("无可用模型时发送与模型均禁用，且只有一个发送控件", () => {
    wrapper(<ChatComposer {...baseProps} value="你好" models={[]} modelId={null} />);
    expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "暂无可用模型" })).toBeDisabled();
    expect(screen.getAllByRole("button", { name: /^(发送|打断当前轮)$/ })).toHaveLength(1);
    expect(screen.queryByText("Enter 发送")).toBeNull();
  });

  it("模型目录不可达时发送与 Enter 均禁用", async () => {
    const submit = vi.fn();
    wrapper(<StatefulComposer models={[model("m-a")]} modelId="m-a"
      onSubmit={submit} catalogUnavailable />);
    expect(screen.getByRole("button", { name: "模型目录暂不可达" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();
    const input = screen.getByPlaceholderText("输入问题或任务");
    await userEvent.type(input, "测试");
    await userEvent.keyboard("{Enter}");
    expect(submit).not.toHaveBeenCalled();
    expect(screen.getByText("模型目录暂不可达，请检查网络后重试。")).toBeInTheDocument();
  });

  it("回复进行中只提供停止，不产生第二次发送", async () => {
    const submit = vi.fn();
    const interrupt = vi.fn();
    wrapper(<ChatComposer {...baseProps} value="第二条" onSubmit={submit}
      onInterrupt={interrupt} running />);
    expect(screen.getAllByRole("button", { name: "打断当前轮" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "发送" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "打断当前轮" }));
    expect(interrupt).toHaveBeenCalledTimes(1);
    expect(submit).not.toHaveBeenCalled();
  });

  it("工作空间选择器位于输入卡外侧，发送与停止按钮为正圆", () => {
    const first = wrapper(
      <ChatComposer {...baseProps} models={[model("m-a")]} modelId="m-a" value="你好" spaces={[]} />,
    );
    const shell = document.querySelector(".uw-composer-shell") as HTMLElement;
    const below = document.querySelector(".uw-composer-below") as HTMLElement;
    expect(below).not.toBeNull();
    expect(shell.contains(below.querySelector(".uw-ws-chip"))).toBe(false);
    expect(screen.getByText("选择工作空间")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "发送" })).toHaveClass("is-round");
    first.unmount();

    wrapper(<ChatComposer {...baseProps} value="继续" running />);
    expect(screen.getByRole("button", { name: "打断当前轮" })).toHaveClass("is-round");
  });

  it("输入卡样式使用 16px 圆角与描边柔光，不留旧双轨样式", () => {
    const css = readFileSync(
      `${process.cwd()}/src/renderer/src/components/chat-composer.css`, "utf8",
    );
    expect(css).not.toMatch(/--uw-radius-surface|outline|ant-sender-actions-btn/);
    expect(css).toContain("--uw-radius-xl");
    expect(css).toMatch(/\.uw-composer-shell\s*\{[^}]*padding:\s*var\(--uw-space-3\)/s);
    expect(css).toMatch(/textarea::placeholder\s*\{[^}]*color:\s*var\(--uw-text-quaternary\)/s);
    expect(css).toMatch(/\.uw-composer-shell:focus-within\s*\{[^}]*--uw-action-ring/s);
  });

  it("输入卡未聚焦使用可见实线描边，聚焦保持主色与 ring", () => {
    const css = readFileSync(
      `${process.cwd()}/src/renderer/src/components/chat-composer.css`, "utf8",
    );
    const tokens = readFileSync(`${process.cwd()}/src/renderer/src/theme/tokens.css`, "utf8");
    expect(tokens).toContain("--uw-composer-border: var(--uw-border-default);");
    expect(css).toMatch(/\.uw-composer-shell\s*\{[^}]*border:\s*1px solid var\(--uw-composer-border\)/s);
    expect(css).not.toMatch(/\.uw-composer-shell\s*\{[^}]*border:\s*1px solid var\(--uw-border-subtle\)/s);
    expect(css).toMatch(/\.uw-composer-shell:focus-within\s*\{[^}]*border-color:\s*var\(--uw-action-primary\)/s);
  });

  it("会话建立后工作空间只读", () => {
    wrapper(<ChatComposer {...baseProps} spaces={[pickerSpace("s1", "空间一")]}
      spaceId="s1" spaceLocked />);
    expect(screen.getByLabelText("工作空间")).toBeDisabled();
  });

  it("附件添加按钮位于底部工具行左端（与工作空间选择器同行）", () => {
    const pick = vi.fn();
    wrapper(<ChatComposer {...baseProps} onAttachmentPick={pick} attachments={[]} />);
    const add = screen.getByRole("button", { name: "添加附件" });
    const below = document.querySelector(".uw-composer-below") as HTMLElement;
    expect(below.contains(add)).toBe(true); // 底部工具行
    const wsChip = screen.getByRole("button", { name: "工作空间" });
    expect(add.compareDocumentPosition(wsChip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); // 左端在前
    fireEvent.click(add);
    expect(pick).toHaveBeenCalledTimes(1);
  });

  it("全部控件可键盘到达", async () => {
    wrapper(<ChatComposer {...baseProps} models={[model("m-a")]} modelId="m-a"
      spaces={[pickerSpace("s1", "空间一")]} spaceId="s1" />);
    expect(screen.getByRole("button", { name: "工作空间" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "模型" })).toBeEnabled();
    expect(screen.getByPlaceholderText("输入问题或任务").tabIndex).toBe(0);
  });
});
