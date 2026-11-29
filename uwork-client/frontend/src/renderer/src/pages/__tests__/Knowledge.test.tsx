// 知识库页组件判据（T-c07；US-CLI-75；§8.12）：
// 库卡片四要素/建库锁定明示＋云嵌入唯一档/导入云嵌入告知三分列（外发片段/
// 目标服务/费用）＋未确认不导入/文档状态机失败显式原因/删除二次确认/
// 重建索引派生态。桩桥按 api.ts kb 可选域构造。

import {QueryClient, QueryClientProvider} from "@tanstack/react-query";
import {fireEvent, render, screen, waitFor} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {afterEach, describe, expect, it, vi} from "vitest";
import Knowledge from "../Knowledge";
import type {KbCard, KbDisclosure, KbDocsResult, KbImportResult, KbListResult} from "../../api";

const card = (overrides: Partial<KbCard> = {}): KbCard => ({
  kb_id: "kb0000000001",
  name: "政务档案库",
  embedding_model: "text-embedding-3-small",
  dimensions: 1536,
  collection: "kb_kb0000000001",
  doc_count: 2,
  index_status: "ready",
  ...overrides,
});

function stubBridge(options: {
  list?: KbListResult;
  docs?: KbDocsResult;
  disclosure?: KbDisclosure;
  importRuns?: KbImportResult;
  removed?: boolean;
} = {}) {
  const calls = {
    create: vi.fn(async () => ({status: 200, body: {}})),
    importDocs: vi.fn(async () => ({status: 200, body: options.importRuns ?? {runs: []}})),
    remove: vi.fn(async () => ({status: options.removed === false ? 400 : 200, body: {}})),
    rebuild: vi.fn(async () => ({status: 200, body: {runs: [{doc_id: "d1", filename: "a.md", status: "pending", error: null, chunks: 0}]}})),
    list: vi.fn(async () => ({status: 200, body: options.list ?? {kbs: [card()]}})),
  };
  const kb = {
    ...calls,
    docs: vi.fn(async () => ({status: 200, body: options.docs ?? {
      docs: [
        {doc_id: "d1", filename: "档案A.md", status: "ready", error: null, chunks: 4},
        {doc_id: "d2", filename: "扫描件B.pdf", status: "error", error: "ValueError: 无法解析", chunks: 0},
      ],
    }})),
    disclosure: vi.fn(async () => ({status: 200, body: options.disclosure ?? {
      outbound: "文档分块文本片段与后续检索查询文本",
      target_service: "云嵌入服务（模型 text-embedding-3-small，经模型网关）",
      cost: "嵌入调用按 token 计费、独立计费项单列（经网关计量）",
      file_count: 1,
      requires_confirmation: true,
    }})),
  };
  vi.stubGlobal("uwork", {kb});
  return {calls, kbApi: kb};
}

function renderKnowledge() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(<QueryClientProvider client={client}><Knowledge /></QueryClientProvider>);
}


describe("Knowledge 恢复（T14/C5/C11）", () => {
  it("嵌入不可用提供重试与排障说明，不暴露嵌入工厂", async () => {
    stubBridge();
    renderKnowledge();
    expect(await screen.findByText("知识库")).toBeInTheDocument();
    expect(screen.queryByText(/嵌入工厂/)).toBeNull();
    expect(screen.queryByText(/本轮界面/)).toBeNull();
    expect(screen.getAllByRole("button", { name: /重\s*试/ }).length).toBeGreaterThan(0);
    expect(screen.getByText("排障说明")).toBeInTheDocument();
  });
});

describe("知识库页（T-c07）", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("库卡片展示名称/嵌入模型徽标/文档数/索引状态", async () => {
    stubBridge();
    renderKnowledge();
    expect(await screen.findByText("政务档案库")).toBeInTheDocument();
    expect(screen.getByText("text-embedding-3-small")).toBeInTheDocument();
    expect(screen.getByText("2 个文档")).toBeInTheDocument();
    expect(screen.getByText("就绪")).toBeInTheDocument();
    expect(screen.getByText(/嵌入模型建库后不可改/)).toBeInTheDocument();
  });

  it("知识库清单读取失败时显示失败与重试，不伪装成空态", async () => {
    const {kbApi} = stubBridge();
    vi.stubGlobal("uwork", {kb: {...kbApi, list: () => Promise.resolve({status: 503, body: {detail: "内核不可达"}})}});
    renderKnowledge();
    expect(await screen.findByText("读取失败，请稍后重试。")).toBeInTheDocument();
    await userEvent.click(screen.getByText("技术详情"));
    expect(await screen.findByText(/知识库读取失败/)).toBeInTheDocument();
    expect(screen.queryByText("暂无内容")).not.toBeInTheDocument();
  });

  it("建库表单明示嵌入模型锁定与云嵌入唯一档", async () => {
    const {calls} = stubBridge({list: {kbs: []}});
    renderKnowledge();
    fireEvent.click(screen.getByRole("button", {name: "新建知识库"}));
    expect(await screen.findByText(/嵌入模型（云嵌入服务）/)).toBeInTheDocument();
    expect(screen.getByText(/维度建库即定，切换模型须新建库并全量重嵌入/)).toBeInTheDocument();
    // 云嵌入唯一档：只读说明，不使用禁用下拉
    expect(document.querySelector(".ant-select-disabled")).toBeNull();
    expect(calls.create).not.toHaveBeenCalled();
  });

  it("M-4 建库经真实桥：表单提交带名称/嵌入模型/维度调 kb.create", async () => {
    const {calls} = stubBridge({list: {kbs: []}});
    renderKnowledge();
    fireEvent.click(screen.getByRole("button", {name: "新建知识库"}));
    const nameInput = await screen.findByRole("textbox");
    fireEvent.change(nameInput, {target: {value: "政务档案库"}});
    fireEvent.click(screen.getByRole("button", {name: "创 建"}));
    await waitFor(() =>
      expect(calls.create).toHaveBeenCalledWith({
        name: "政务档案库",
        embedding_model: "text-embedding-3-small",
        dimensions: 1536,
      }),
    );
    expect(await screen.findByText(/知识库已创建/)).toBeInTheDocument();
  });

  it("查看文档：状态机状态与失败显式原因", async () => {
    stubBridge();
    renderKnowledge();
    await screen.findByText("政务档案库");
    fireEvent.click(screen.getByRole("button", {name: "查看文档"}));
    expect(await screen.findByText("档案A.md")).toBeInTheDocument();
    expect(screen.getByText("扫描件B.pdf")).toBeInTheDocument();
    expect(screen.getByText(/失败原因：ValueError: 无法解析/)).toBeInTheDocument();
    expect(screen.getByText("4 块")).toBeInTheDocument();
  });

  it("导入走云嵌入告知三分列；确认后才调用导入", async () => {
    const {kbApi} = stubBridge();
    renderKnowledge();
    await screen.findByText("政务档案库");
    fireEvent.click(screen.getByRole("button", {name: "查看文档"}));
    await screen.findByText("档案A.md");
    fireEvent.click(screen.getByTestId("import-trigger"));
    const fileInput = screen.getByLabelText("选择导入文档");
    fireEvent.change(fileInput, {target: {files: [new File(["hello"], "真实文档.md", {type: "text/markdown"})]}});
    expect(await screen.findByText(/外发内容：文档分块文本片段与后续检索查询文本/)).toBeInTheDocument();
    expect(screen.getByText(/目标服务：云嵌入服务/)).toBeInTheDocument();
    expect(screen.getByText(/费用口径：嵌入调用按 token 计费/)).toBeInTheDocument();
    expect(screen.getAllByText(/本地解析阶段零外发/).length).toBeGreaterThan(0);
    expect(kbApi.importDocs).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", {name: "已知悉，开始导入"}));
    await waitFor(() => expect(kbApi.importDocs).toHaveBeenCalledWith(
      expect.any(String), [{filename: "真实文档.md", content: btoa("hello")}], true,
    ));
  });

  it("拖入文件与选择文件走同一云嵌入告知流程", async () => {
    const {kbApi} = stubBridge();
    renderKnowledge();
    await screen.findByText("政务档案库");
    fireEvent.click(screen.getByRole("button", {name: "查看文档"}));
    await screen.findByText("档案A.md");
    const dropzone = screen.getByTestId("import-dropzone");
    fireEvent.dragOver(dropzone);
    fireEvent.drop(dropzone, {dataTransfer: {files: [new File(["drop"], "拖入文档.md", {type: "text/markdown"})]}});
    expect(await screen.findByText(/外发内容：文档分块文本片段与后续检索查询文本/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", {name: "已知悉，开始导入"}));
    await waitFor(() => expect(kbApi.importDocs).toHaveBeenCalledWith(
      expect.any(String), [{filename: "拖入文档.md", content: btoa("drop")}], true,
    ));
  });

  it("删除走二次确认并级联清理", async () => {
    const {kbApi} = stubBridge();
    renderKnowledge();
    await screen.findByText("政务档案库");
    fireEvent.click(screen.getByRole("button", {name: "删 除"}));
    expect(await screen.findByText(/将级联清理向量、文档记录与源文件/)).toBeInTheDocument();
    expect(kbApi.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", {name: "确认删除"}));
    await waitFor(() => expect(kbApi.remove).toHaveBeenCalledWith("kb0000000001", true));
  });

  it("重建索引先确认费用，再检查返回结果", async () => {
    const {kbApi} = stubBridge();
    renderKnowledge();
    await screen.findByText("政务档案库");
    fireEvent.click(screen.getByRole("button", {name: "重建索引"}));
    expect(await screen.findByText(/会产生嵌入费用/)).toBeInTheDocument();
    expect(kbApi.rebuild).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", {name: "确认重建"}));
    await waitFor(() => expect(kbApi.rebuild).toHaveBeenCalledWith("kb0000000001", true));
    expect(await screen.findByText(/已提交 1 个文档重建/)).toBeInTheDocument();
  });

  it("列表不显示内部集合名，建库不使用禁用下拉", async () => {
    stubBridge();
    renderKnowledge();
    await screen.findByText("政务档案库");
    expect(screen.queryByText(/kb_kb0000000001/)).toBeNull();
    fireEvent.click(screen.getByRole("button", {name: "新建知识库"}));
    expect(document.querySelector(".ant-select-disabled")).toBeNull();
    expect(screen.getByText(/当前嵌入服务暂不可用/)).toBeInTheDocument();
  });
});
