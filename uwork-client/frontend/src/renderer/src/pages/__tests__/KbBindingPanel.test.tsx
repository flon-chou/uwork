import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthCallResult } from "../../api";
import { KbBindingPanel } from "../settings/KbBindingPanel";

const ok = (body: Record<string, unknown>): Promise<AuthCallResult> => Promise.resolve({ status: 200, body });

function renderPanel(overrides: {
  spaceKbs?: Record<string, unknown>[];
  allKbs?: Record<string, unknown>[];
} = {}) {
  const workspace = {
    listKbs: vi.fn(() => ok({ kbs: overrides.spaceKbs ?? [] })),
    bindKb: vi.fn(() => ok({ space_id: "space-1", kb_id: "kb-2" })),
    unbindKb: vi.fn(() => ok({ space_id: "space-1", kb_id: "kb-1" })),
  };
  const kb = {
    list: vi.fn(() => ok({ kbs: overrides.allKbs ?? [] })),
  };
  vi.stubGlobal("uwork", { workspace, kb });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <KbBindingPanel space={{ id: "space-1", name: "政务空间" }} />
      </AntdApp>
    </QueryClientProvider>,
  );
  return { workspace };
}

afterEach(() => vi.unstubAllGlobals());

describe("KbBindingPanel（US-CLI-206）", () => {
  it("已绑定列表只展示库名与文档数，解绑二次确认后调用桥", async () => {
    const { workspace } = renderPanel({
      spaceKbs: [{ kb_id: "kb-1", name: "政务库", doc_count: 3 }],
      allKbs: [{ kb_id: "kb-1", name: "政务库", doc_count: 3 }],
    });
    expect(await screen.findByText("政务库")).toBeInTheDocument();
    expect(screen.getByText("3 份文档")).toBeInTheDocument();
    expect(screen.queryByText(/模型|维度|索引|块数/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /解\s*绑/ }));
    const confirm = await screen.findByRole("button", { name: "确认解绑" });
    fireEvent.click(confirm);
    await waitFor(() => expect(workspace.unbindKb).toHaveBeenCalledWith("space-1", "kb-1"));
    expect(await screen.findByText("已解绑（知识库与文档保留）")).toBeInTheDocument();
  });

  it("空态提示不会检索任何知识库；可绑定未绑定库", async () => {
    const { workspace } = renderPanel({
      spaceKbs: [],
      allKbs: [{ kb_id: "kb-2", name: "待绑库", doc_count: 1 }],
    });
    expect(await screen.findByText(/不会检索任何知识库/)).toBeInTheDocument();
    const select = screen.getByRole("combobox", { name: "选择要绑定的知识库" });
    fireEvent.mouseDown(select);
    const option = await screen.findByTitle("待绑库（1 份文档）");
    fireEvent.click(option);
    fireEvent.click(screen.getByRole("button", { name: /绑定知识库/ }));
    await waitFor(() => expect(workspace.bindKb).toHaveBeenCalledWith("space-1", "kb-2"));
    const section = screen.getByRole("region", { name: "政务空间 知识库" });
    expect(within(section).getByText("「政务空间」绑定知识库")).toBeInTheDocument();
  });

  it("绑定失败按内核错误码给用户语言提示", async () => {
    const workspace = {
      listKbs: vi.fn(() => ok({ kbs: [] })),
      bindKb: vi.fn(() => Promise.resolve({
        status: 409,
        body: { detail: { code: "SPACE_KB_DEFAULT_SPACE_FORBIDDEN", message: "x" } },
      })),
      unbindKb: vi.fn(),
    };
    vi.stubGlobal("uwork", {
      workspace,
      kb: { list: vi.fn(() => ok({ kbs: [{ kb_id: "kb-2", name: "待绑库", doc_count: 0 }] })) },
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <AntdApp>
          <KbBindingPanel space={{ id: "space-1", name: "政务空间" }} />
        </AntdApp>
      </QueryClientProvider>,
    );
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "选择要绑定的知识库" }));
    fireEvent.click(await screen.findByTitle("待绑库（0 份文档）"));
    fireEvent.click(screen.getByRole("button", { name: /绑定知识库/ }));
    expect((await screen.findAllByText("默认工作空间不支持绑定知识库")).length).toBeGreaterThan(0);
  });

  it("绑定桥调用抛出时给用户语言提示", async () => {
    const workspace = {
      listKbs: vi.fn(() => ok({ kbs: [] })),
      bindKb: vi.fn(() => Promise.reject(new Error("ipc failed"))),
      unbindKb: vi.fn(),
    };
    vi.stubGlobal("uwork", {
      workspace,
      kb: { list: vi.fn(() => ok({ kbs: [{ kb_id: "kb-2", name: "待绑库", doc_count: 0 }] })) },
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <AntdApp>
          <KbBindingPanel space={{ id: "space-1", name: "政务空间" }} />
        </AntdApp>
      </QueryClientProvider>,
    );
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "选择要绑定的知识库" }));
    fireEvent.click(await screen.findByTitle("待绑库（0 份文档）"));
    fireEvent.click(screen.getByRole("button", { name: /绑定知识库/ }));
    expect((await screen.findAllByText("操作未完成，请稍后重试")).length).toBeGreaterThan(0);
  });

  it("解绑桥调用抛出时给用户语言提示", async () => {
    const workspace = {
      listKbs: vi.fn(() => ok({ kbs: [{ kb_id: "kb-1", name: "政务库", doc_count: 1 }] })),
      bindKb: vi.fn(),
      unbindKb: vi.fn(() => Promise.reject(new Error("ipc failed"))),
    };
    vi.stubGlobal("uwork", {
      workspace,
      kb: { list: vi.fn(() => ok({ kbs: [] })) },
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <AntdApp>
          <KbBindingPanel space={{ id: "space-1", name: "政务空间" }} />
        </AntdApp>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("政务库")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /解\s*绑/ }));
    fireEvent.click(await screen.findByRole("button", { name: "确认解绑" }));
    expect((await screen.findAllByText("操作未完成，请稍后重试")).length).toBeGreaterThan(0);
  });
});
