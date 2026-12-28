import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatComposer, matchTrigger, type ChatComposerProps } from "../ChatComposer";
import { SHORTCUT_EVENT } from "../../shortcuts";
import type { ModelRow } from "../../api";

const model = (id: string, available = true): ModelRow => ({
  model_id: id, model_class: "openai_chat", label: id, status: "active",
  context_size: 100000, output_size: 10000, supports_thinking: false,
  thinking_forced: false, is_available: available,
  unavailable_reason: available ? null : "组织未授权", display_group: null,
  sort_order: 0, default_level: "off", default_window_tokens: 102400,
  level_map: {}, price: null,
  slider_bounds: null, has_official_card: true, model_purpose: "chat", billing_profile: "chat_token",
});

const pickerSpace = (id: string, name: string) => ({
  id, name, icon: "doc", color: "seal", updated_at: "2026-11-24T09:30:00Z",
  folderPath: `/Users/u/${name}`, folderAvailable: true,
});

const baseProps: ChatComposerProps = {
  parts: [{ type: "text", text: "" }], onPartsChange: () => {}, resetKey: 0,
  references: [], referencesState: "ready", onReferencesRetry: () => {},
  onSubmit: () => {}, onInterrupt: () => {},
  models: [], modelId: null, onModelChange: () => {}, spaces: [], spaceId: null,
  onSpaceChange: () => {}, onSpacesChanged: () => {}, spaceLocked: false,
  running: false, awaitingConfirmation: false,
  permissionMode: "accept_edits", onPermissionModeChange: () => {},
};

function wrapper(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>);
}

function StatefulComposer(props: Partial<ChatComposerProps>) {
  const [parts, setParts] = useState<ChatComposerProps["parts"]>([{ type: "text", text: "" }]);
  const [resetKey, setResetKey] = useState(0);
  return <ChatComposer {...baseProps} {...props} parts={parts} onPartsChange={setParts} resetKey={resetKey} />;
}

describe("ChatComposer", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it("聚焦发送框命令把焦点移入消息输入框", async () => {
    wrapper(<ChatComposer {...baseProps} />);
    const input = screen.getByRole("textbox");
    expect(input).not.toHaveFocus();
    await act(async () => {
      window.dispatchEvent(new CustomEvent(SHORTCUT_EVENT, { detail: "composer.focus" }));
    });
    expect(input).toHaveFocus();
  });

  it("发送框不挂模型价格悬浮（2026-12-01 整改轮整块移除）", () => {
    const pricing = vi.fn(async () => ({ status: 200, body: {} }));
    vi.stubGlobal("uwork", { billing: { pricing } });
    wrapper(<ChatComposer {...baseProps} models={[model("m-a")]} modelId="m-a" />);

    expect(screen.queryByRole("button", { name: "查看模型价格详情" })).not.toBeInTheDocument();
    expect(pricing).not.toHaveBeenCalled();
  });

  it("多行文本域支持 Enter 发送、Shift+Enter 换行", async () => {
    const submit = vi.fn();
    wrapper(<StatefulComposer models={[model("m-a")]} modelId="m-a" onSubmit={submit} />);
    const input = screen.getByRole("textbox");
    expect(input).toHaveAttribute("contenteditable", "true");
    await userEvent.type(input, "你好");
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(submit).not.toHaveBeenCalled();
    await userEvent.keyboard("{Enter}");
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("空输入按 Enter 不提交", () => {
    const submit = vi.fn();
    wrapper(<StatefulComposer models={[model("m-a")]} modelId="m-a" onSubmit={submit} />);
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(submit).not.toHaveBeenCalled();
  });

  it("输入法组合回车不提交", () => {
    const submit = vi.fn();
    wrapper(<StatefulComposer parts={[{ type: "text", text: "你好" }]} onSubmit={submit} />);
    const input = screen.getByRole("textbox");
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229, isComposing: true });
    fireEvent.compositionEnd(input);
    expect(submit).not.toHaveBeenCalled();
  });

  it("无可用模型时发送与模型均禁用，且只有一个发送控件", () => {
    wrapper(<ChatComposer {...baseProps} parts={[{ type: "text", text: "你好" }]} models={[]} modelId={null} />);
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
    const input = screen.getByRole("textbox");
    await userEvent.type(input, "测试");
    await userEvent.keyboard("{Enter}");
    expect(submit).not.toHaveBeenCalled();
    expect(screen.getByText("模型目录暂不可达，请检查网络后重试。")).toBeInTheDocument();
  });

  it("回复进行中只提供停止，不产生第二次发送", async () => {
    const submit = vi.fn();
    const interrupt = vi.fn();
    wrapper(<ChatComposer {...baseProps} parts={[{ type: "text", text: "第二条" }]} onSubmit={submit}
      onInterrupt={interrupt} running />);
    expect(screen.getAllByRole("button", { name: "打断当前轮" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "发送" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "打断当前轮" }));
    expect(interrupt).toHaveBeenCalledTimes(1);
    expect(submit).not.toHaveBeenCalled();
  });

  it("工作空间选择器位于输入卡外侧，发送与停止按钮为正圆", () => {
    const first = wrapper(
      <ChatComposer {...baseProps} models={[model("m-a")]} modelId="m-a" parts={[{ type: "text", text: "你好" }]} spaces={[]} />,
    );
    const shell = document.querySelector(".uw-composer-shell") as HTMLElement;
    const below = document.querySelector(".uw-composer-below") as HTMLElement;
    expect(below).not.toBeNull();
    expect(shell.contains(below.querySelector(".uw-ws-chip"))).toBe(false);
    expect(screen.getByText("选择工作空间")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "发送" })).toHaveClass("is-round");
    first.unmount();

    wrapper(<ChatComposer {...baseProps} parts={[{ type: "text", text: "继续" }]} running />);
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

  it("附件按钮与权限模式选择器位于输入卡内左组", () => {
    const pick = vi.fn();
    wrapper(<ChatComposer {...baseProps} onAttachmentPick={pick} attachments={[]} />);
    const add = screen.getByRole("button", { name: "添加附件" });
    const tools = document.querySelector(".uw-composer-tools-left") as HTMLElement;
    expect(tools).not.toBeNull();
    expect(tools.contains(add)).toBe(true);
    expect(document.querySelector(".uw-composer-shell")?.contains(tools)).toBe(true);
    expect(tools.contains(screen.getByRole("button", { name: "权限模式" }))).toBe(true);
    fireEvent.click(add);
    expect(pick).toHaveBeenCalledTimes(1);
  });

  it("权限模式选择器三档与官方语义描述，选择回调新档", async () => {
    const change = vi.fn();
    wrapper(<ChatComposer {...baseProps} onPermissionModeChange={change} />);
    await userEvent.click(screen.getByRole("button", { name: "权限模式" }));
    expect(await screen.findByRole("option", { name: /每次询问/ })).toHaveTextContent("每个需要确认的操作都先询问");
    expect(screen.getByRole("option", { name: /自动审批/ })).toHaveTextContent("工作区内自动放行，其余按规则确认");
    expect(screen.getByRole("option", { name: /完全访问/ })).toHaveTextContent("跳过工具安全确认，内置硬拒规则仍生效");
    await userEvent.click(screen.getByRole("option", { name: /每次询问/ }));
    expect(change).toHaveBeenCalledWith("default");
  });

  it("首次切换完全访问需二次确认，确认后回调生效", async () => {
    const change = vi.fn();
    wrapper(<ChatComposer {...baseProps} onPermissionModeChange={change} />);
    await userEvent.click(screen.getByRole("button", { name: "权限模式" }));
    await userEvent.click(await screen.findByRole("option", { name: /完全访问/ }));
    expect(change).not.toHaveBeenCalled(); // 未确认不生效
    expect(await screen.findByText("启用完全访问？")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /启用完全访问/ }));
    expect(change).toHaveBeenCalledWith("bypass");
    expect(window.localStorage.getItem("uwork.permissionMode.bypassAcknowledged")).toBe("1");
  });

  it("快照未回显权限档时显示未知，不回落自动审批", () => {
    wrapper(<ChatComposer {...baseProps} permissionMode={null} />);
    const trigger = screen.getByRole("button", { name: "权限模式" });
    expect(trigger).toHaveTextContent("档位未知");
    expect(trigger).not.toHaveTextContent("自动审批");
  });

  it("运行中权限模式选择器置灰并提示轮次结束后可切换", () => {
    wrapper(<ChatComposer {...baseProps} running />);
    const trigger = screen.getByRole("button", { name: "权限模式" });
    expect(trigger).toBeDisabled();
    expect(trigger).toHaveAttribute("title", "轮次结束后可切换");
  });

  it("全部控件可键盘到达", async () => {
    wrapper(<ChatComposer {...baseProps} models={[model("m-a")]} modelId="m-a"
      spaces={[pickerSpace("s1", "空间一")]} spaceId="s1" />);
    expect(screen.getByRole("button", { name: "工作空间" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "模型" })).toBeEnabled();
    expect(screen.getByRole("textbox").tabIndex).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 五轮反馈：发送框附件 header 化（FileCard.List 在 Sender header 槽，textarea 上方）
// ---------------------------------------------------------------------------

/** FileCard 文件名按扩展名拆 span、点击面在内层 file 节点；按整名定位（点击＝预览）。 */
function fileCardOf(container: HTMLElement, name: string): HTMLElement {
  const node = [...container.querySelectorAll<HTMLElement>(".ant-file-card-file")]
    .find((el) => el.textContent?.includes(name));
  expect(node).toBeDefined();
  return node!;
}

const composerAttachment = {
  attachment_id: "att-1", name: "纪要.docx", size: 2048, mime: "docx", status: "ready",
} as const;

describe("ChatComposer 附件 header 化（五轮反馈）", () => {
  it("文件卡在 textarea 上方（header 槽 DOM 序）；卡内移除 icon 触发回调、无外置移除按钮", () => {
    const onAttachmentRemove = vi.fn();
    const { container } = wrapper(
      <ChatComposer {...baseProps} attachments={[composerAttachment]}
        onAttachmentRemove={onAttachmentRemove} />,
    );
    const textarea = container.querySelector("[contenteditable]");
    expect(textarea).not.toBeNull();
    // DOM 顺序：附件卡容器在词槽编辑域之前（Sender header 槽＝root 内编辑域上方）
    const card = fileCardOf(container, "纪要.docx");
    expect(card).not.toBeNull();
    expect(card.compareDocumentPosition(textarea!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 官方 removable icon（卡右上角 CloseCircle）触发 onRemove；外置「移除」文字按钮不复存在
    const removeIcon = container.querySelector('[class*="file-card-list-remove"]');
    expect(removeIcon).not.toBeNull();
    fireEvent.click(removeIcon!);
    expect(onAttachmentRemove).toHaveBeenCalledWith("att-1");
    expect(screen.queryByRole("button", { name: "移除 纪要.docx" })).toBeNull();
  });

  it("运行中（busy）不可移除；无附件时不渲染 header 卡", () => {
    const { container, rerender } = wrapper(
      <ChatComposer {...baseProps} running attachments={[composerAttachment]}
        onAttachmentRemove={vi.fn()} />,
    );
    expect(container.querySelector('[class*="file-card-list-remove"]')).toBeNull();

    rerender(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><ChatComposer {...baseProps} attachments={[]} /></MemoryRouter>
    </QueryClientProvider>);
    expect(container.querySelector('[class*="file-card"]')).toBeNull();
  });

  it("stale/denied 警示走 FileCard description（卡内文字，不另占行）", () => {
    wrapper(
      <ChatComposer {...baseProps}
        attachments={[{ ...composerAttachment, status: "stale" }]}
        onAttachmentRemove={vi.fn()} />,
    );
    expect(screen.getByText("附件已失效，请移除后重选")).toBeInTheDocument();
  });
});

describe("修正轮：/ 浮层触发与空态键盘（US-CLI-98）", () => {
  const ref = {
    capability_id: "aaaaaaaaaaaa", kind: "skill" as const, display_name: "示例技能",
    summary: "简介", icon_key: "", version: "1.0.0", origin: "marketplace", selectable: true,
  };
  afterEach(() => { vi.unstubAllGlobals(); window.localStorage.clear(); });

  it("半角 / 打开三类浮层；URL 中间斜杠不触发", async () => {
    wrapper(<StatefulComposer models={[model("m-a")]} modelId="m-a"
      references={[ref]} referencesState="ready" />);
    const input = screen.getByRole("textbox");
    await userEvent.type(input, "/");
    expect(await screen.findByRole("dialog", { name: "选择能力引用" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "技能" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "插件" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "连接器" })).toBeInTheDocument();
    await userEvent.clear(input);
    await userEvent.type(input, "https://example.com/a/b");
    await waitFor(() => expect(
      (document.querySelector(".uw-composer-shell") as HTMLElement).dataset.capLayer,
    ).toBe("closed"));
  });

  it("空候选 Enter 不发送；Esc 关层后按键抬起不重新打开且保留焦点", async () => {
    const submit = vi.fn();
    wrapper(<StatefulComposer models={[model("m-a")]} modelId="m-a"
      references={[]} referencesState="ready" onSubmit={submit} />);
    const input = screen.getByRole("textbox");
    await userEvent.type(input, "/");
    expect(await screen.findByRole("dialog", { name: "选择能力引用" })).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(submit).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.keyUp(input, { key: "Escape" });
    await waitFor(() => expect(
      (document.querySelector(".uw-composer-shell") as HTMLElement).dataset.capLayer,
    ).toBe("closed"));
    expect(document.activeElement).toBe(input);
  });

  it("上下键切换候选后按键抬起不回到第一项", async () => {
    const second = {
      ...ref, capability_id: "bbbbbbbbbbbb", display_name: "第二技能", summary: "第二项简介",
    };
    wrapper(<StatefulComposer models={[model("m-a")]} modelId="m-a"
      references={[ref, second]} referencesState="ready" />);
    const input = screen.getByRole("textbox");
    await userEvent.type(input, "/");
    await screen.findByRole("dialog", { name: "选择能力引用" });
    const options = () => screen.getAllByRole("option");
    expect(options()[0]).toHaveAttribute("aria-selected", "true");
    expect(options()[1]).toHaveAttribute("aria-selected", "false");

    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(options()[1]).toHaveAttribute("aria-selected", "true"));
    expect(options()[0]).toHaveAttribute("aria-selected", "false");

    fireEvent.keyUp(input, { key: "ArrowDown" });
    await waitFor(() => expect(options()[1]).toHaveAttribute("aria-selected", "true"));

    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(options()[0]).toHaveAttribute("aria-selected", "true"));
    await userEvent.keyboard("{ArrowUp}");
    await waitFor(() => expect(options()[1]).toHaveAttribute("aria-selected", "true"));
  });
});

describe("修正轮 2：D4/D5/D6", () => {
  const refA = {
    capability_id: "aaaaaaaaaaaa", kind: "skill" as const, display_name: "同名技能",
    summary: "甲", icon_key: "", version: "1.0.0", origin: "marketplace",
    publisher: "发布者甲", selectable: true,
  };
  const refB = {
    ...refA, capability_id: "bbbbbbbbbbbb", summary: "乙", publisher: "发布者乙",
  };
  afterEach(() => { vi.unstubAllGlobals(); window.localStorage.clear(); });

  it("D4 同名候选以发布者与 ID 尾段区分", async () => {
    wrapper(<StatefulComposer models={[model("m-a")]} modelId="m-a"
      references={[refA, refB]} referencesState="ready" />);
    await userEvent.type(screen.getByRole("textbox"), "/");
    expect(await screen.findByText(/发布者甲/)).toBeInTheDocument();
    expect(screen.getByText(/发布者乙/)).toBeInTheDocument();
    expect(screen.getByText(/· aaaa$/)).toBeInTheDocument();
    expect(screen.getByText(/· bbbb$/)).toBeInTheDocument();
  });

  it("D5 正文中间（空白后、后有内容）输入 / 触发浮层", async () => {
    wrapper(<StatefulComposer models={[model("m-a")]} modelId="m-a"
      references={[refA]} referencesState="ready" />);
    const input = screen.getByRole("textbox");
    await userEvent.type(input, "/");
    expect(await screen.findByRole("dialog", { name: "选择能力引用" })).toBeInTheDocument();
    // jsdom 无法在官方词槽重渲染间保持中间光标：边界守卫以纯函数正/负例断言。
    expect(matchTrigger("前置文字 /")).toEqual({ query: "", replace: "/" });
    expect(matchTrigger("前置文字 /收")).toEqual({ query: "收", replace: "/收" });
    expect(matchTrigger("前置文字/后续")).toBeNull();
    expect(matchTrigger("https://example.com/a/")).toBeNull();
    expect(matchTrigger("路径a/b")).toBeNull();
  });

  it("D6 组字确认后按最终文本刷新候选", async () => {
    wrapper(<StatefulComposer models={[model("m-a")]} modelId="m-a"
      references={[refA]} referencesState="ready" />);
    const input = screen.getByRole("textbox");
    fireEvent.compositionStart(input);
    await userEvent.type(input, "/");
    expect(screen.queryByRole("dialog", { name: "选择能力引用" })).toBeNull();
    fireEvent.compositionEnd(input);
    expect(await screen.findByRole("dialog", { name: "选择能力引用" })).toBeInTheDocument();
  });
});

describe("修正轮 3：U6/D10 样式契约", () => {
  it("U6 词槽内容面左对齐规则覆盖 textarea 与 contenteditable", () => {
    const css = readFileSync(
      `${process.cwd()}/src/renderer/src/components/chat-composer.css`, "utf8",
    );
    expect(css).toMatch(/\.uw-composer-shell textarea,\s*\.uw-composer-shell \[contenteditable\] \{[^}]*text-align: left/s);
  });

  it("D10 浮层宽度随内容自适应并封顶输入卡左缘对齐", () => {
    const css = readFileSync(
      `${process.cwd()}/src/renderer/src/components/chat-composer.css`, "utf8",
    );
    const source = readFileSync(
      `${process.cwd()}/src/renderer/src/components/ChatComposer.tsx`, "utf8",
    );
    expect(css).toMatch(/\.uw-composer-shell \{[^}]*position: relative/s);
    expect(source).toMatch(/styles=\{\{ root: \{ left: -1, maxWidth: "calc\(100% \+ 2px\)" \} \}\}/s);
    expect(source).not.toMatch(/styles=\{\{ root: \{[^}]*\bwidth:/s);
    expect(css).not.toMatch(/\.uw-cap-layer\s*\{[^}]*[;{\s]width:/s);
    expect(css).toMatch(/\.uw-cap-popover \.ant-popover-container\s*\{[^}]*padding:\s*var\(--uw-space-2\)/s);
    expect(css).not.toMatch(/ant-popover-inner/);
  });

  it("能力浮层行紧凑且列表滚动区落在真实 Listy 容器上", () => {
    const css = readFileSync(
      `${process.cwd()}/src/renderer/src/components/chat-composer.css`, "utf8",
    );
    const source = readFileSync(
      `${process.cwd()}/src/renderer/src/components/ChatComposer.tsx`, "utf8",
    );
    expect(source).toMatch(/className="uw-cap-layer-list"/);
    expect(source).toMatch(/itemClassName="uw-cap-layer-row"/);
    expect(css).toMatch(/\.uw-cap-layer \.uw-cap-layer-list \.uw-cap-layer-row\s*\{[^}]*padding:\s*0/s);
    expect(css).toMatch(/\.uw-cap-layer \.uw-cap-layer-list \.uw-cap-layer-row\s*\{[^}]*border-bottom:\s*0/s);
    expect(css).toMatch(/\.uw-cap-layer-list\s*\{[^}]*max-height:\s*240px/s);
    expect(css).toMatch(/\.uw-cap-layer-item\s*\{[^}]*min-height:\s*28px/s);
    expect(css).not.toMatch(/\.uw-cap-layer-item\s*\{[^}]*padding:\s*6px/s);
  });

  it("能力浮层名称完整显示，仅简介允许省略", () => {
    const css = readFileSync(
      `${process.cwd()}/src/renderer/src/components/chat-composer.css`, "utf8",
    );
    expect(css).toMatch(/\.uw-cap-layer-name\s*\{[^}]*flex:\s*none/s);
    expect(css).toMatch(/\.uw-cap-layer-name\s*\{[^}]*white-space:\s*nowrap/s);
    expect(css).not.toMatch(/\.uw-cap-layer-name\s*\{[^}]*overflow:\s*hidden/s);
    expect(css).not.toMatch(/\.uw-cap-layer-name\s*\{[^}]*text-overflow:\s*ellipsis/s);
    expect(css).toMatch(/\.uw-cap-layer-summary\s*\{[^}]*min-width:\s*0/s);
    expect(css).toMatch(/\.uw-cap-layer-summary\s*\{[^}]*text-overflow:\s*ellipsis/s);
  });
});

describe("S2a 插件命令 slash 面板", () => {
  const cmd = {
    key: "demo-plugin:status", plugin: "demo-plugin", name: "status",
    description: "查看任务状态", argument_hint: "<范围>", allowed_tools: ["Read"],
  };
  afterEach(() => { vi.unstubAllGlobals(); window.localStorage.clear(); });

  it("有命令时浮层出现命令类，输入 / 默认列命令并可插入 /插件名:命令", async () => {
    const parts: Array<{ type: string; text?: string }> = [{ type: "text", text: "" }];
    let latest = "";
    function CmdComposer() {
      const [state, setState] = useState<ChatComposerProps["parts"]>([{ type: "text", text: "" }]);
      return <ChatComposer {...baseProps} commands={[cmd]} models={[model("m-a")]} modelId="m-a"
        parts={state} onPartsChange={(next) => { latest = next.map((p) => p.type === "text" ? p.text : "").join(""); setState(next); }} />;
    }
    wrapper(<CmdComposer />);
    const input = screen.getByRole("textbox");
    await userEvent.type(input, "/");
    expect(await screen.findByRole("dialog", { name: "选择能力引用" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "命令" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "技能" })).toBeInTheDocument();
    expect(screen.getByText("/demo-plugin:status")).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(latest).toContain("/demo-plugin:status "));
    void parts;
  });

  it("命令候选按查询词过滤，未匹配时不显示", async () => {
    wrapper(<StatefulComposer models={[model("m-a")]} modelId="m-a"
      commands={[cmd]} references={[]} referencesState="ready" />);
    const input = screen.getByRole("textbox");
    await userEvent.type(input, "/demo");
    expect(await screen.findByText("/demo-plugin:status")).toBeInTheDocument();
    await userEvent.clear(input);
    await userEvent.type(input, "/zzz");
    await waitFor(() => expect(screen.queryByText("/demo-plugin:status")).toBeNull());
  });

  it("无命令时不出现命令类（保持既有三类能力面板）", async () => {
    wrapper(<StatefulComposer models={[model("m-a")]} modelId="m-a"
      references={[]} referencesState="ready" />);
    await userEvent.type(screen.getByRole("textbox"), "/");
    expect(await screen.findByRole("dialog", { name: "选择能力引用" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "命令" })).toBeNull();
    expect(screen.getAllByRole("tab")).toHaveLength(3);
  });
});
