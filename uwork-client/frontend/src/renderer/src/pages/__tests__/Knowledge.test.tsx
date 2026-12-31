// 知识库列表页组件判据（US-CLI-205/104；client-ui §5）：卡片网格只展示用户可见信息、
// 技术概念零暴露、菜单与整卡点击分离、搜索按库名过滤、空态安静文字、读取失败显式、
// 新建/编辑弹窗只有库名与简介且建库可用性只取布尔。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthCallResult, KbCard, KbDocRun, KbListResult } from "../../api";
import { KB_COPY } from "../../copy/knowledge";
import KnowledgeListPage from "../knowledge/KnowledgeListPage";

const card = (overrides: Partial<KbCard> = {}): KbCard => ({
  kb_id: "kb0000000001",
  name: "政务档案库",
  description: "整理政务资料，方便查阅",
  doc_count: 2,
  created_at: "2026-12-20T00:00:00Z",
  updated_at: "2026-12-24T00:00:00Z",
  state: "idle",
  ...overrides,
});

const doc = (overrides: Partial<KbDocRun> = {}): KbDocRun => ({
  doc_id: "doc0000000001",
  filename: "档案A.md",
  size: 120,
  content_type: "text/markdown",
  state: "ready",
  error_code: null,
  error_detail: null,
  summary: "",
  created_at: "2026-12-24T00:00:00Z",
  updated_at: "2026-12-24T00:00:00Z",
  ...overrides,
});

function ok(body: object = {}): AuthCallResult {
  return { status: 200, body: body as Record<string, unknown> };
}

function stubBridge(options: {
  list?: KbListResult | (() => Promise<AuthCallResult>);
  docs?: KbDocRun[];
  readiness?: boolean;
  readinessError?: boolean;
  create?: () => Promise<AuthCallResult>;
  update?: () => Promise<AuthCallResult>;
  remove?: () => Promise<AuthCallResult>;
  allSpaces?: Record<string, unknown>[];
  boundSpaces?: { space_id: string; name: string }[];
} = {}) {
  const calls = {
    list: vi.fn(async (): Promise<AuthCallResult> => {
      if (typeof options.list === "function") return options.list();
      return ok(options.list ?? { kbs: [card()] });
    }),
    create: vi.fn(options.create ?? (async () => ok({}))),
    update: vi.fn(options.update ?? (async () => ok({}))),
    remove: vi.fn(options.remove ?? (async () => ok({ kb_id: card().kb_id, removed_docs: 0 }))),
    docs: vi.fn(async () => ok({ docs: options.docs ?? [] })),
    createReadiness: vi.fn(async () => {
      if (options.readinessError === true) throw new Error("读取失败");
      return { ready: options.readiness ?? true };
    }),
    listSpaces: vi.fn(async () => ok({ spaces: options.boundSpaces ?? [] })),
  };
  const kb = {
    list: calls.list,
    create: calls.create,
    createReadiness: calls.createReadiness,
    update: calls.update,
    docs: calls.docs,
    remove: calls.remove,
    listSpaces: calls.listSpaces,
  };
  const workspace = {
    list: vi.fn(async () => ok({ spaces: options.allSpaces ?? [] })),
    listKbs: vi.fn(async () => ok({ kbs: [] })),
    bindKb: vi.fn(async () => ok({})),
    unbindKb: vi.fn(async () => ok({})),
  };
  vi.stubGlobal("uwork", { kb, workspace });
  return { calls, kb, workspace };
}

function renderKnowledge() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <MemoryRouter initialEntries={["/knowledge"]}>
          <Routes>
            <Route path="/knowledge" element={<KnowledgeListPage />} />
            <Route path="/knowledge/:kbId" element={<div>知识库详情占位</div>} />
          </Routes>
        </MemoryRouter>
      </AntdApp>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const FORBIDDEN = /模型|来源|维度|索引|集合|块数|分块|解析|嵌入|向量/;

describe("知识库列表页（US-CLI-205）", () => {
  it("卡片只展示名称、文档数、简介、最近更新与状态；界面零技术词", async () => {
    stubBridge();
    renderKnowledge();
    expect(await screen.findByText("知识库")).toBeInTheDocument();
    expect(screen.getByText("整理你的资料，方便随时查阅")).toBeInTheDocument();
    const cardNode = await screen.findByTestId("kb-card");
    expect(within(cardNode).getByText("政务档案库")).toBeInTheDocument();
    expect(within(cardNode).getByText("2 份文档")).toBeInTheDocument();
    expect(within(cardNode).getByText("整理政务资料，方便查阅")).toBeInTheDocument();
    expect(within(cardNode).getByText(/最近更新：/)).toBeInTheDocument();
    expect(within(cardNode).getByText(/最近更新：/).getAttribute("title")).toMatch(
      /^2026-12-24 \d{2}:\d{2}:\d{2}$/,
    );
    expect(document.body.textContent ?? "").not.toMatch(FORBIDDEN);
  });

  it("无简介显示「暂无简介」，有文档处理中或失败时给用户语言提示", async () => {
    stubBridge({
      list: {
        kbs: [
          card({ kb_id: "kb1", name: "无简介库", description: "", state: "processing" }),
          card({ kb_id: "kb2", name: "失败库", state: "attention", doc_count: 2 }),
        ],
      },
      docs: [
        doc({ doc_id: "d1", state: "failed", error_code: "unreadable" }),
        doc({ doc_id: "d2", state: "failed", error_code: "timeout" }),
      ],
    });
    renderKnowledge();
    const cards = await screen.findAllByTestId("kb-card");
    const intro = within(cards[0]);
    expect(intro.getByText("暂无简介")).toBeInTheDocument();
    expect(intro.getByText("有文档正在处理")).toBeInTheDocument();
    const failed = within(cards[1]);
    expect(await failed.findByText("2 份文档处理失败")).toBeInTheDocument();
  });

  it("库数 ≥2 时显示按库名过滤的搜索框", async () => {
    stubBridge({
      list: {
        kbs: [
          card({ kb_id: "kb1", name: "政务档案库" }),
          card({ kb_id: "kb2", name: "项目资料库" }),
        ],
      },
    });
    renderKnowledge();
    const search = await screen.findByPlaceholderText("搜索知识库");
    fireEvent.change(search, { target: { value: "项目" } });
    expect(screen.getByText("项目资料库")).toBeInTheDocument();
    expect(screen.queryByText("政务档案库")).toBeNull();
  });

  it("单库时不渲染搜索框；空态居中展示安静文案且不重复新建入口", async () => {
    stubBridge({ list: { kbs: [] } });
    renderKnowledge();
    expect(await screen.findByText("还没有知识库")).toBeInTheDocument();
    expect(screen.getByText(KB_COPY.emptyKbHint)).toBeInTheDocument();
    expect(document.querySelector(".uw-page-content .uw-empty-state")).not.toBeNull();
    expect(document.querySelector(".uw-empty-art")).not.toBeNull();
    expect(screen.queryByPlaceholderText("搜索知识库")).toBeNull();
    expect(screen.getAllByRole("button", { name: "新建知识库" })).toHaveLength(1);
  });

  it("读取失败显式展示并给重试，不伪装成空态", async () => {
    let fail = true;
    const { calls } = stubBridge({
      list: () => fail
        ? Promise.resolve({ status: 503, body: { detail: "内核不可达" } })
        : Promise.resolve(ok({ kbs: [card()] })),
    });
    renderKnowledge();
    expect(await screen.findByText("读取失败，请稍后重试。")).toBeInTheDocument();
    expect(screen.queryByText("还没有知识库")).toBeNull();
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: /重\s*试/ }));
    expect(await screen.findByText("政务档案库")).toBeInTheDocument();
    expect(calls.list).toHaveBeenCalledTimes(2);
  });

  it("整卡点击进入详情；菜单点击不触发进入", async () => {
    stubBridge();
    renderKnowledge();
    fireEvent.click(await screen.findByText("政务档案库"));
    expect(await screen.findByText("知识库详情占位")).toBeInTheDocument();
  });

  it("菜单含绑定工作空间、重命名与删除（无编辑简介）；重命名弹窗只有库名并只传 name", async () => {
    const { calls } = stubBridge();
    renderKnowledge();
    await screen.findByText("政务档案库");
    fireEvent.click(screen.getByRole("button", { name: "更多操作 政务档案库" }));
    expect(await screen.findByText("绑定工作空间")).toBeInTheDocument();
    expect(await screen.findByText("重命名")).toBeInTheDocument();
    expect(screen.queryByText("编辑简介")).toBeNull();
    expect(screen.getByText("删除")).toBeInTheDocument();
    expect(screen.queryByText("知识库详情占位")).toBeNull();

    fireEvent.click(screen.getByText("重命名"));
    const dialog = await screen.findByRole("dialog");
    const nameInput = within(dialog).getByLabelText("名称");
    expect(nameInput).toHaveValue("政务档案库");
    expect(within(dialog).queryByLabelText("简介")).toBeNull();
    expect(within(dialog).queryByText(KB_COPY.spaceLabel)).toBeNull();
    expect(within(dialog).queryByText(KB_COPY.addCostNotice)).toBeNull();
    fireEvent.change(nameInput, { target: { value: "新名称" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "保 存" }));
    await waitFor(() =>
      expect(calls.update).toHaveBeenCalledWith({
        kb_id: "kb0000000001",
        name: "新名称",
      }),
    );
    expect(await screen.findByText("已保存")).toBeInTheDocument();
  });

  it("删除知识库走二次确认并提示不可恢复", async () => {
    const { calls } = stubBridge();
    renderKnowledge();
    await screen.findByText("政务档案库");
    fireEvent.click(screen.getByRole("button", { name: "更多操作 政务档案库" }));
    fireEvent.click(await screen.findByText("删除"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("删除知识库「政务档案库」？")).toBeInTheDocument();
    expect(within(dialog).getByText(/文档一并删除，无法恢复/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(calls.remove).toHaveBeenCalledWith("kb0000000001", true));
    expect(await screen.findByText("知识库已删除")).toBeInTheDocument();
  });

  it("新建弹窗含名称与可选工作空间（无简介输入），展示费用提示，不展示模型信息；提交只传名称", async () => {
    const { calls } = stubBridge({ create: async () => ok({ kb_id: "kb-new", name: "新库", description: "" }) });
    renderKnowledge();
    await screen.findByText("政务档案库");
    fireEvent.click(screen.getByRole("button", { name: "新建知识库" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("创建知识库", { selector: ".ant-modal-title" })).toBeInTheDocument();
    expect(within(dialog).getByLabelText("名称")).toBeInTheDocument();
    expect(within(dialog).getByText("0/50")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /关联工作空间/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(within(dialog).getByText(KB_COPY.spaceHint)).toBeInTheDocument();
    expect(within(dialog).queryByLabelText("简介")).toBeNull();
    expect(await within(dialog).findByText(KB_COPY.addCostNotice)).toBeInTheDocument();
    expect(dialog.textContent ?? "").not.toMatch(FORBIDDEN);
    expect(within(dialog).queryByRole("region")).toBeNull();
    fireEvent.change(within(dialog).getByLabelText("名称"), { target: { value: "新库" } });
    await waitFor(() => expect(within(dialog).getByText("2/50")).toBeInTheDocument());
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "创建知识库" })).toBeEnabled(),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "创建知识库" }));
    await waitFor(() =>
      expect(calls.create).toHaveBeenCalledWith({ name: "新库" }),
    );
    expect(await screen.findByText("知识库已创建")).toBeInTheDocument();
    expect(calls.createReadiness).toHaveBeenCalled();
  });

  it("新建弹窗可搜索并多选关联工作空间，创建后用新库标识绑定", async () => {
    const { calls, workspace } = stubBridge({
      create: async () => ok({ kb_id: "kb-new", name: "新库", description: "" }),
      allSpaces: [
        { id: "sp1", name: "政务空间", kind: "normal", status: "active", owner_type: "account", icon: "doc", color: "seal" },
        { id: "sp2", name: "项目空间", kind: "normal", status: "active", owner_type: "account", icon: "folder", color: "blue" },
        { id: "sp-default", name: "默认空间", kind: "default", status: "active", owner_type: "account" },
        { id: "sp-org", name: "组织空间", kind: "normal", status: "active", owner_type: "organization" },
      ],
    });
    renderKnowledge();
    await screen.findByText("政务档案库");
    fireEvent.click(screen.getByRole("button", { name: "新建知识库" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("名称"), { target: { value: "新库" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /关联工作空间/ }));
    expect(within(dialog).getByRole("button", { name: /关联工作空间/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    const first = await screen.findByRole("checkbox", { name: /政务空间/ });
    expect(first).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: /项目空间/ })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /默认空间/ })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /组织空间/ })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "搜索工作空间" }), {
      target: { value: "项目" },
    });
    expect(screen.queryByRole("checkbox", { name: /政务空间/ })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: /项目空间/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "搜索工作空间" }), {
      target: { value: "" },
    });
    fireEvent.click(await screen.findByRole("checkbox", { name: /政务空间/ }));
    expect(within(dialog).getByTitle("政务空间、项目空间")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "创建知识库" }));
    await waitFor(() =>
      expect(calls.create).toHaveBeenCalledWith({ name: "新库" }),
    );
    await waitFor(() =>
      expect(workspace.bindKb).toHaveBeenCalledWith("sp2", "kb-new"),
    );
    expect(workspace.bindKb).toHaveBeenCalledWith("sp1", "kb-new");
    expect(await screen.findByText("知识库已创建")).toBeInTheDocument();
  });

  it("建库可用性只取布尔：未就绪时提示管理员配置并禁用创建", async () => {
    const { calls } = stubBridge({ readiness: false });
    renderKnowledge();
    await screen.findByText("政务档案库");
    fireEvent.click(screen.getByRole("button", { name: "新建知识库" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      await within(dialog).findByText("暂时无法创建知识库，请联系管理员完成平台配置后重试"),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "创建知识库" })).toBeDisabled();
    expect(calls.create).not.toHaveBeenCalled();
  });

  it("建库可用性读取失败时不禁用创建、也不提示联系管理员", async () => {
    const { calls } = stubBridge({ readinessError: true });
    renderKnowledge();
    await screen.findByText("政务档案库");
    fireEvent.click(screen.getByRole("button", { name: "新建知识库" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).queryByText("暂时无法创建知识库，请联系管理员完成平台配置后重试"),
    ).toBeNull();
    expect(await within(dialog).findByText("读取失败，请稍后重试")).toBeInTheDocument();
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "创建知识库" })).toBeEnabled(),
    );
    expect(calls.createReadiness).toHaveBeenCalled();
  });

  it("空名称校验提示请输入知识库名称", async () => {
    const { calls } = stubBridge({ list: { kbs: [] } });
    renderKnowledge();
    await screen.findByText("还没有知识库");
    fireEvent.click(screen.getByRole("button", { name: "新建知识库" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "创建知识库" })).toBeEnabled(),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "创建知识库" }));
    expect(await within(dialog).findByText("请输入知识库名称")).toBeInTheDocument();
    expect(calls.create).not.toHaveBeenCalled();
  });
});


describe("知识库列表页绑定工作空间入口（US-CLI-206）", () => {
  it("卡片菜单「绑定工作空间」打开多选弹窗并按勾选差异提交", async () => {
    const { workspace } = stubBridge({
      allSpaces: [
        { id: "sp1", name: "政务空间", kind: "normal", status: "active", owner_type: "account", icon: "doc", color: "seal" },
        { id: "sp2", name: "项目空间", kind: "normal", status: "active", owner_type: "account", icon: "folder", color: "blue" },
      ],
      boundSpaces: [{ space_id: "sp1", name: "政务空间" }],
    });
    renderKnowledge();
    await screen.findByText("政务档案库");
    fireEvent.click(screen.getByRole("button", { name: "更多操作 政务档案库" }));
    fireEvent.click(await screen.findByText("绑定工作空间"));
    const dialog = await screen.findByRole("dialog", { name: "绑定工作空间 · 政务档案库" });
    const first = await within(dialog).findByRole("checkbox", { name: /政务空间/ });
    expect(first).toBeChecked();
    const second = within(dialog).getByRole("checkbox", { name: /项目空间/ });
    expect(second).not.toBeChecked();
    fireEvent.click(second);
    fireEvent.click(within(dialog).getByRole("button", { name: /确\s*定/ }));
    await waitFor(() =>
      expect(workspace.bindKb).toHaveBeenCalledWith("sp2", "kb0000000001"),
    );
    expect(workspace.unbindKb).not.toHaveBeenCalled();
    expect(await screen.findByText("已保存")).toBeInTheDocument();
  });
});
