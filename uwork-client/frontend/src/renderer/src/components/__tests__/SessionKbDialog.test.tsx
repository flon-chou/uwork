import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthCallResult } from "../../api";
import { SessionKbDialog } from "../SessionKbDialog";

const ok = (body: Record<string, unknown>): Promise<AuthCallResult> => Promise.resolve({ status: 200, body });

function renderDialog(options: {
  attached?: string[];
  kbs?: Record<string, unknown>[];
  setKbs?: (sessionId: string, kbIds: string[]) => Promise<AuthCallResult>;
} = {}) {
  const chat = {
    listKbs: vi.fn(() => ok({ kb_ids: options.attached ?? [] })),
    setKbs: vi.fn(options.setKbs ?? (() => ok({ kb_ids: [] }))),
  };
  const kb = {
    list: vi.fn(() => ok({
      kbs: options.kbs ?? [
        { kb_id: "kb-1", name: "甲库", description: "", doc_count: 2, created_at: "", updated_at: "", state: "idle" },
        { kb_id: "kb-2", name: "乙库", description: "", doc_count: 1, created_at: "", updated_at: "", state: "idle" },
      ],
    })),
  };
  vi.stubGlobal("uwork", { chat, kb });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <SessionKbDialog open sessionId="session-1" sessionName="任务甲" onClose={onClose} />
      </AntdApp>
    </QueryClientProvider>,
  );
  return { chat, onClose, client };
}

afterEach(() => vi.unstubAllGlobals());

describe("SessionKbDialog（US-CLI-206）", () => {
  it("回显已挂接库，多选保存整体设置并只展示库名与文档数", async () => {
    const { chat, onClose } = renderDialog({ attached: ["kb-1"] });
    const first = await screen.findByRole("checkbox", { name: /甲库/ });
    expect(first).toBeChecked();
    expect(screen.getByText("2 份文档")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /乙库/ })).not.toBeChecked();
    expect(screen.queryByText(/模型|维度|索引|块数/)).toBeNull();

    fireEvent.click(screen.getByRole("checkbox", { name: /乙库/ }));
    fireEvent.click(screen.getByRole("button", { name: "保 存" }));
    await waitFor(() =>
      expect(chat.setKbs).toHaveBeenCalledWith("session-1", ["kb-1", "kb-2"]),
    );
    expect(await screen.findByText("已保存")).toBeInTheDocument();
    expect(onClose).toHaveBeenCalled();
  });

  it("无知识库时给引导文案不展示空列表", async () => {
    renderDialog({ kbs: [] });
    expect(await screen.findByText(/还没有知识库/)).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("保存失败按内核错误码提示并保持弹窗", async () => {
    const { onClose } = renderDialog({
      attached: [],
      setKbs: () => Promise.resolve({
        status: 404,
        body: { detail: { code: "SESSION_KB_NOT_FOUND", message: "x" } },
      }),
    });
    await screen.findByRole("checkbox", { name: /甲库/ });
    fireEvent.click(screen.getByRole("button", { name: "保 存" }));
    expect(await screen.findByText("知识库不存在或已删除")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("保存桥调用抛出时给用户语言提示并保持弹窗", async () => {
    const { onClose } = renderDialog({
      attached: ["kb-1"],
      setKbs: () => Promise.reject(new Error("ipc failed")),
    });
    await screen.findByRole("checkbox", { name: /甲库/ });
    fireEvent.click(screen.getByRole("button", { name: "保 存" }));
    expect(await screen.findByText("操作未完成，请稍后重试")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("打开期间后台 refetch 不覆盖未保存勾选", async () => {
    const { chat, client } = renderDialog({ attached: ["kb-1"] });
    const first = await screen.findByRole("checkbox", { name: /甲库/ });
    expect(first).toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: /乙库/ }));
    expect(screen.getByRole("checkbox", { name: /乙库/ })).toBeChecked();
    chat.listKbs.mockImplementation(() => ok({ kb_ids: [] }));
    await act(async () => {
      await client.refetchQueries({ queryKey: ["session-kbs", "session-1"] });
    });
    expect(screen.getByRole("checkbox", { name: /甲库/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /乙库/ })).toBeChecked();
  });
});
