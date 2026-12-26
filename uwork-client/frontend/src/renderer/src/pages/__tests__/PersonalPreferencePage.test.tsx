import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthCallResult, PersonalPreferenceSavePayload, PersonalPreferenceView } from "../../api";
import {
  PersonalPreferenceError,
  usePersonalPreference,
} from "../../queries/personalPreference";
import { PersonalPreferencePage } from "../settings/PersonalPreferencePage";

const ok = (body: AuthCallResult["body"]): AuthCallResult => ({ status: 200, body });

const defaultView: PersonalPreferenceView = {
  enabled: true,
  content: "",
  max_chars: 2000,
  updated_at: null,
};

interface SetupOptions {
  get?: () => Promise<AuthCallResult>;
  save?: (payload: PersonalPreferenceSavePayload) => Promise<AuthCallResult>;
}

function setup(options: SetupOptions = {}) {
  const get = vi.fn(options.get ?? (async () => ok({ ...defaultView })));
  const save = vi.fn(options.save ?? (async (payload: PersonalPreferenceSavePayload) => ok({
    ...payload,
    max_chars: 2000,
    updated_at: "2026-12-26T10:00:00Z",
  })));
  vi.stubGlobal("uwork", { personalPreference: { get, save } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <MemoryRouter>
          <PersonalPreferencePage />
        </MemoryRouter>
      </AntdApp>
    </QueryClientProvider>,
  );
  return { get, save, ...view };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("个人偏好设置页", () => {
  it("加载中显示骨架且不渲染可编辑表单", () => {
    setup({ get: () => new Promise<AuthCallResult>(() => {}) });
    expect(screen.getByText("加载中")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "个人偏好内容" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "启用个人偏好" })).toBeNull();
  });

  it("读取失败显示带重试错误且不渲染可编辑表单，重试成功后恢复", async () => {
    const get = vi.fn()
      .mockResolvedValueOnce({
        status: 500,
        body: { detail: { code: "PERSONAL_PREFERENCE_CORRUPT", message: "文件损坏" } },
      })
      .mockResolvedValueOnce(ok({ ...defaultView, content: "恢复内容" }));
    setup({ get });
    expect(await screen.findByText("个人偏好数据异常，请稍后重试。")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("个人偏好数据异常");
    expect(screen.queryByRole("textbox", { name: "个人偏好内容" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "启用个人偏好" })).toBeNull();
    expect(screen.queryByRole("button", { name: /保\s*存/ })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: /重\s*试/ }));
    expect(await screen.findByRole("textbox", { name: "个人偏好内容" })).toHaveValue("恢复内容");
    expect(get).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("个人偏好数据异常，请稍后重试。")).toBeNull();
  });

  it("回显已保存内容与启用位，初始无脏态", async () => {
    setup({
      get: async () => ok({ ...defaultView, enabled: false, content: "先给结论\n保持简洁" }),
    });
    const textarea = await screen.findByRole("textbox", { name: "个人偏好内容" });
    expect(textarea).toHaveValue("先给结论\n保持简洁");
    expect(screen.getByRole("switch", { name: "启用个人偏好" })).not.toBeChecked();
    expect(screen.getByText("已用 9 / 2000 字")).toBeInTheDocument();
    expect(screen.getByText("仅保存在本机，不会同步到其他设备")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /保\s*存/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "取消修改" })).toBeDisabled();
  });

  it("空内容保留表单与示例，显示尚未设置", async () => {
    setup();
    const textarea = await screen.findByRole("textbox", { name: "个人偏好内容" });
    expect(textarea).toHaveValue("");
    expect(textarea).toHaveAttribute("placeholder", expect.stringContaining("回答先给结论"));
    expect(screen.getByText("已用 0 / 2000 字")).toBeInTheDocument();
    expect(screen.getByText("尚未设置")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: /保\s*存/ })).toBeDisabled();
  });

  it("码点计数按 Unicode 码点与换行口径（含 emoji）并显示脏态", async () => {
    setup();
    const textarea = await screen.findByRole("textbox", { name: "个人偏好内容" });
    fireEvent.change(textarea, { target: { value: "你好😀\r\n世界" } });
    expect(screen.getByText("已用 6 / 2000 字")).toBeInTheDocument();
    expect(screen.getByText("有未保存修改")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /保\s*存/ })).toBeEnabled();
  });

  it("超限不静默截断，显示行内错误并禁用保存", async () => {
    setup();
    const textarea = await screen.findByRole("textbox", { name: "个人偏好内容" });
    const over = "😀".repeat(2001);
    fireEvent.change(textarea, { target: { value: over } });
    expect(textarea).not.toHaveAttribute("maxlength");
    expect((textarea as HTMLTextAreaElement).value).toBe(over);
    expect(screen.getByText("已用 2001 / 2000 字")).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent("内容超过 2000 字，请精简后再保存");
    expect(screen.getByRole("button", { name: /保\s*存/ })).toBeDisabled();
  });

  it("开关与内容一起显式保存，成功更新基线并提示后续生效", async () => {
    const { save } = setup({
      get: async () => ok({ ...defaultView, content: "初始内容" }),
    });
    const textarea = await screen.findByRole("textbox", { name: "个人偏好内容" });
    fireEvent.change(textarea, { target: { value: "新的偏好" } });
    const toggle = screen.getByRole("switch", { name: "启用个人偏好" });
    await userEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(save).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ enabled: false, content: "新的偏好" }));
    expect(await screen.findByText("已保存，后续对话生效")).toBeInTheDocument();
    expect(screen.queryByText("有未保存修改")).toBeNull();
    expect(screen.getByRole("button", { name: /保\s*存/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "取消修改" })).toBeDisabled();
    expect(screen.getByRole("switch", { name: "启用个人偏好" })).not.toBeChecked();

    // 基线已更新为刚保存值：再改动后取消应回到新保存值
    fireEvent.change(screen.getByRole("textbox", { name: "个人偏好内容" }), { target: { value: "再次改动" } });
    await userEvent.click(screen.getByRole("button", { name: "取消修改" }));
    expect(screen.getByRole("textbox", { name: "个人偏好内容" })).toHaveValue("新的偏好");
  });

  it("保存失败保留草稿并显示行内错误，重试后可成功", async () => {
    const save = vi.fn()
      .mockResolvedValueOnce({
        status: 503,
        body: { detail: { code: "PERSONAL_PREFERENCE_WRITE_FAILED", message: "磁盘只读" } },
      })
      .mockImplementationOnce(async (payload: PersonalPreferenceSavePayload) => ok({
        ...payload,
        max_chars: 2000,
        updated_at: "2026-12-26T10:05:00Z",
      }));
    setup({ save });
    const textarea = await screen.findByRole("textbox", { name: "个人偏好内容" });
    fireEvent.change(textarea, { target: { value: "草稿内容" } });
    await userEvent.click(screen.getByRole("switch", { name: "启用个人偏好" }));

    await userEvent.click(screen.getByRole("button", { name: /保\s*存/ }));
    expect(await screen.findByText("个人偏好保存失败，请稍后重试。")).toBeInTheDocument();
    expect(screen.queryByText("已保存，后续对话生效")).toBeNull();
    expect(screen.getByRole("textbox", { name: "个人偏好内容" })).toHaveValue("草稿内容");
    expect(screen.getByRole("switch", { name: "启用个人偏好" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: /保\s*存/ })).toBeEnabled();

    const alert = screen.getByRole("alert");
    await userEvent.click(within(alert).getByRole("button", { name: /重\s*试/ }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save).toHaveBeenLastCalledWith({ enabled: false, content: "草稿内容" });
    expect(await screen.findByText("已保存，后续对话生效")).toBeInTheDocument();
    expect(screen.queryByText("个人偏好保存失败，请稍后重试。")).toBeNull();
  });

  it("取消修改还原为已保存的启用位与内容", async () => {
    setup({ get: async () => ok({ ...defaultView, content: "原始内容" }) });
    const textarea = await screen.findByRole("textbox", { name: "个人偏好内容" });
    fireEvent.change(textarea, { target: { value: "改动后" } });
    await userEvent.click(screen.getByRole("switch", { name: "启用个人偏好" }));
    expect(screen.getByText("有未保存修改")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "取消修改" }));
    expect(screen.getByRole("textbox", { name: "个人偏好内容" })).toHaveValue("原始内容");
    expect(screen.getByRole("switch", { name: "启用个人偏好" })).toBeChecked();
    expect(screen.queryByText("有未保存修改")).toBeNull();
    expect(screen.getByRole("button", { name: /保\s*存/ })).toBeDisabled();
  });

  it("清空需二次确认，确认后以空内容与当前启用位立即保存", async () => {
    const save = vi.fn(async (payload: PersonalPreferenceSavePayload) => ok({
      ...payload,
      max_chars: 2000,
      updated_at: "2026-12-26T10:10:00Z",
    }));
    setup({
      get: async () => ok({ ...defaultView, enabled: false, content: "旧的偏好" }),
      save,
    });
    await screen.findByRole("textbox", { name: "个人偏好内容" });
    await userEvent.click(screen.getByRole("button", { name: /清\s*空/ }));
    const dialog = await screen.findByRole("dialog", { name: "清空个人偏好？" });
    expect(dialog).toHaveTextContent("清空后，所有对话将不再使用这段内容，且无法恢复。");
    expect(save).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole("button", { name: /确认清空/ }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ enabled: false, content: "" }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "个人偏好内容" })).toHaveValue(""));
    expect(await screen.findByText("已保存，后续对话生效")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "启用个人偏好" })).not.toBeChecked();
  });

  it("无顶部技术提示框，引导与可访问名完整且不暴露技术概念", async () => {
    const { container } = setup({ get: async () => ok({ ...defaultView, content: "内容" }) });
    expect(await screen.findByRole("textbox", { name: "个人偏好内容" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "启用个人偏好" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /保\s*存/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "取消修改" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /清\s*空/ })).toBeInTheDocument();
    expect(screen.getByText("仅保存在本机，不会同步到其他设备")).toBeInTheDocument();
    expect(screen.getByText(/可以写回答风格、常用格式、你的工作背景、常用称呼和通用习惯/)).toBeInTheDocument();
    expect(screen.getByText(/请勿填写密码、密钥、证件号等敏感信息/)).toBeInTheDocument();
    expect(screen.getByText(/关闭后所有对话不再使用这段内容，已填写内容会保留/)).toBeInTheDocument();
    expect(screen.queryByText("生效范围与优先级")).toBeNull();
    expect(container.textContent).not.toMatch(/AGENTS\.md|第一方|工作空间|空间约定|记忆|与优先级|模型|提示词|令牌|token|api[_-]?key|accounts\/|personal-preference\.json|\.tmp/i);
    expect(container.textContent).not.toMatch(/\/Users\/|~\/\.uwork/);
  });

  it("读取非 200 抛出带状态与可读信息的错误", async () => {
    vi.stubGlobal("uwork", {
      personalPreference: {
        get: vi.fn(async () => ({
          status: 503,
          body: { detail: { code: "PERSONAL_PREFERENCE_READ_FAILED", message: "io failed" } },
        })),
        save: vi.fn(),
      },
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => usePersonalPreference(), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBeInstanceOf(PersonalPreferenceError);
    expect((result.current.error as PersonalPreferenceError).status).toBe(503);
    expect(result.current.error?.message).toBe("个人偏好读取失败，请稍后重试。");
  });
});
