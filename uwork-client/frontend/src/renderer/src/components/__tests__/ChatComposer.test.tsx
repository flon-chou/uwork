import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { ChatComposer, type ChatComposerProps } from "../ChatComposer";
import type { ModelRow } from "../../api";

const model = (id: string, available = true): ModelRow => ({
  model_id: id, model_class: "openai_chat", label: id, status: "active",
  context_size: 100000, output_size: 10000, supports_thinking: false,
  thinking_forced: false, budget_only: false, is_available: available,
  unavailable_reason: available ? null : "组织未授权", display_group: null,
  sort_order: 0, default_level: "off", default_window_ratio: 0.8,
  level_map: {}, thinking_ineffective_risk: false, price: null,
  slider_bounds: null, level_labels: {}, has_official_card: true,
});

const baseProps: ChatComposerProps = {
  value: "", onChange: () => {}, onSubmit: () => {}, onInterrupt: () => {},
  models: [], modelId: null, onModelChange: () => {}, spaces: [], spaceId: null,
  onSpaceChange: () => {}, spaceLocked: false, running: false, awaitingConfirmation: false,
};

function wrapper(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

function StatefulComposer(props: Partial<ChatComposerProps>) {
  const [value, setValue] = useState("");
  return <ChatComposer {...baseProps} {...props} value={value} onChange={setValue} />;
}

describe("ChatComposer", () => {
  it("多行文本域支持 Enter 发送、Shift+Enter 换行", async () => {
    const submit = vi.fn();
    wrapper(<StatefulComposer models={[model("m-a")]} modelId="m-a" onSubmit={submit} />);
    const input = screen.getByPlaceholderText("输入内容，Enter 发送");
    expect(input.tagName).toBe("TEXTAREA");
    await userEvent.type(input, "你好");
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(submit).not.toHaveBeenCalled();
    await userEvent.keyboard("{Enter}");
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("输入法组合回车不提交", () => {
    const submit = vi.fn();
    wrapper(<StatefulComposer value="你好" onSubmit={submit} />);
    const input = screen.getByPlaceholderText("输入内容，Enter 发送");
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229, isComposing: true });
    fireEvent.compositionEnd(input);
    expect(submit).not.toHaveBeenCalled();
  });

  it("回复进行中只提供停止，不产生第二次发送", async () => {
    const submit = vi.fn();
    const interrupt = vi.fn();
    wrapper(<ChatComposer {...baseProps} value="第二条" onSubmit={submit}
      onInterrupt={interrupt} running />);
    expect(screen.getByRole("button", { name: "打断当前轮" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "打断当前轮" }));
    expect(interrupt).toHaveBeenCalledTimes(1);
    expect(submit).not.toHaveBeenCalled();
  });

  it("会话建立后工作空间只读", () => {
    wrapper(<ChatComposer {...baseProps} spaces={[{ id: "s1", name: "空间一" }]}
      spaceId="s1" spaceLocked />);
    expect(screen.getByLabelText("工作空间")).toBeDisabled();
  });

  it("全部控件可键盘到达", async () => {
    wrapper(<ChatComposer {...baseProps} models={[model("m-a")]} modelId="m-a"
      spaces={[{ id: "s1", name: "空间一" }]} spaceId="s1" />);
    expect(screen.getByRole("combobox", { name: "工作空间" })).toBeEnabled();
    expect(screen.getByRole("combobox", { name: "模型" })).toBeEnabled();
    expect(screen.getByPlaceholderText("输入内容，Enter 发送").tabIndex).toBe(0);
  });
});
