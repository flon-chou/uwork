// 知识库页组件判据（T-c07＋2026-12 记忆与向量模型补齐；US-CLI-75/103/104；§8.12）：
// 账号级向量模型只读展示（来源/就绪/配置版本/缺失原因与影响，无选择控件，无旧常驻告警）＋
// 库卡片四要素/建库锁定明示＋建库请求体仅名称（嵌入模型取账号级向量模型）＋导入云嵌入
// 告知三分列（外发片段/目标服务/费用）＋未确认不导入/文档状态机失败显式原因/删除二次确认/
// 重建索引派生态。桩桥按 api.ts kb 与 modelDefaults 可选域构造。

import {QueryClient, QueryClientProvider} from "@tanstack/react-query";
import {fireEvent, render, screen, waitFor, within} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {afterEach, describe, expect, it, vi} from "vitest";
import Knowledge from "../Knowledge";
import type {
  KbCard,
  KbDisclosure,
  KbDocsResult,
  KbImportResult,
  KbListResult,
  ModelDefaultsResult,
} from "../../api";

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

export const modelDefaults = (overrides: Partial<ModelDefaultsResult> = {}): ModelDefaultsResult => ({
  version: 2,
  memory_model: {
    model_id: "qwen3.8-flash",
    label: "Qwen3.8-Flash",
    source: "platform",
    available: true,
    reason: null,
  },
  embedding_model: {
    model_id: "openai/text-embedding-3-small",
    label: "Openai/text-Embedding-3-Small",
    source: "platform",
    available: true,
    reason: null,
    dimensions: 1536,
  },
  rerank_model: {
    model_id: "dashscope/qwen3-rerank",
    label: "Dashscope/qwen3-Rerank",
    source: "platform",
    available: true,
    reason: null,
  },
  updated_at: "2026-12-23T00:00:00Z",
  ...overrides,
});

function stubBridge(options: {
  list?: KbListResult;
  docs?: KbDocsResult;
  disclosure?: KbDisclosure;
  importRuns?: KbImportResult;
  removed?: boolean;
  defaults?: ModelDefaultsResult;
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
  const modelDefaultsChannel = {
    get: vi.fn(async () => ({status: 200, body: options.defaults ?? modelDefaults()})),
  };
  vi.stubGlobal("uwork", {kb, modelDefaults: modelDefaultsChannel});
  return {calls, kbApi: kb, modelDefaultsApi: modelDefaultsChannel};
}

function renderKnowledge() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(<QueryClientProvider client={client}><Knowledge /></QueryClientProvider>);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("知识库页（T-c07）", () => {
  it("缺省页不展示模型信息与旧常驻告警，新建弹窗只读展示账号级向量模型", async () => {
    stubBridge();
    renderKnowledge();
    expect(await screen.findByText("知识库")).toBeInTheDocument();
    expect(screen.queryByRole("region", {name: "当前生效模型"})).toBeNull();
    expect(screen.queryByText("Openai/text-Embedding-3-Small")).toBeNull();
    // 旧常驻告警与排障说明已删除
    expect(screen.queryByText("当前嵌入服务尚不可用")).toBeNull();
    expect(screen.queryByText("排障说明")).toBeNull();

    fireEvent.click(screen.getByRole("button", {name: "新建知识库"}));
    const dialog = await screen.findByRole("dialog");
    const section = within(dialog).getByRole("region", {name: "建库使用的向量模型"});
    expect(await within(section).findByText("Openai/text-Embedding-3-Small")).toBeInTheDocument();
    expect(within(section).getByText("平台模型")).toBeInTheDocument();
    expect(within(section).getByText("已就绪")).toBeInTheDocument();
    expect(within(section).getByText("1536 维")).toBeInTheDocument();
    expect(within(section).getByText(/配置版本 v2/)).toBeInTheDocument();
    expect(within(section).queryByText("记忆模型")).toBeNull();
    // 只读展示：无任何选择/切换/保存控件
    expect(section.querySelector("button, .ant-select, .ant-switch, select")).toBeNull();
  });

  it("向量模型未就绪时不阻断打开新建弹窗，弹窗内提示原因并禁用创建", async () => {
    stubBridge({
      list: {kbs: []},
      defaults: modelDefaults({
        embedding_model: {
          model_id: null,
          label: null,
          source: null,
          available: false,
          reason: "账号级向量模型未配置",
          dimensions: null,
        },
      }),
    });
    renderKnowledge();
    expect(screen.queryByRole("region", {name: "建库使用的向量模型"})).toBeNull();
    const createButton = screen.getByRole("button", {name: "新建知识库"});
    expect(createButton).toBeEnabled();
    fireEvent.click(createButton);
    const dialog = await screen.findByRole("dialog");
    const section = within(dialog).getByRole("region", {name: "建库使用的向量模型"});
    expect(
      await within(section).findByText(/尚未配置可用的向量模型，暂不能新建知识库/),
    ).toBeInTheDocument();
    expect(within(section).getByText("未配置")).toBeInTheDocument();
    expect(within(section).queryByText(/text-embedding-3-small/)).toBeNull();
    expect(within(dialog).getByRole("button", {name: "创 建"})).toBeDisabled();
  });

  it("新建弹窗区分展示本地档来源", async () => {
    stubBridge({
      list: {kbs: []},
      defaults: modelDefaults({
        embedding_model: {
          model_id: "byok:local1",
          label: "本机向量",
          source: "custom",
          available: true,
          reason: null,
          dimensions: 768,
        },
      }),
    });
    renderKnowledge();
    fireEvent.click(screen.getByRole("button", {name: "新建知识库"}));
    const dialog = await screen.findByRole("dialog");
    const section = within(dialog).getByRole("region", {name: "建库使用的向量模型"});
    expect(await within(section).findByText("本机向量")).toBeInTheDocument();
    expect(within(section).getByText("本地档")).toBeInTheDocument();
    expect(within(section).getByText("768 维")).toBeInTheDocument();
  });

  it("库卡片展示名称/嵌入模型徽标/来源/文档数/索引状态", async () => {
    stubBridge({list: {kbs: [card({embedding_source: "platform"})]}});
    renderKnowledge();
    const nameNode = await screen.findByText("政务档案库");
    const row = nameNode.closest(".uw-data-row");
    expect(row).not.toBeNull();
    const scope = within(row as HTMLElement);
    expect(scope.getByText("text-embedding-3-small")).toBeInTheDocument();
    expect(scope.getByText("平台模型")).toBeInTheDocument();
    expect(scope.getByText("2 个文档")).toBeInTheDocument();
    expect(scope.getByText("就绪")).toBeInTheDocument();
    expect(scope.getByText(/嵌入模型建库后不可改/)).toBeInTheDocument();
  });

  it("知识库清单读取失败时显示失败与重试，不伪装成空态", async () => {
    const {kbApi, modelDefaultsApi} = stubBridge();
    vi.stubGlobal("uwork", {
      kb: {...kbApi, list: () => Promise.resolve({status: 503, body: {detail: "内核不可达"}})},
      modelDefaults: modelDefaultsApi,
    });
    renderKnowledge();
    expect(await screen.findByText("读取失败，请稍后重试。")).toBeInTheDocument();
    await userEvent.click(screen.getByText("技术详情"));
    expect(await screen.findByText(/知识库读取失败/)).toBeInTheDocument();
    expect(screen.queryByText("暂无内容")).not.toBeInTheDocument();
  });

  it("建库表单明示嵌入模型锁定并只读回显账号级向量模型", async () => {
    const {calls} = stubBridge({list: {kbs: []}});
    renderKnowledge();
    fireEvent.click(screen.getByRole("button", {name: "新建知识库"}));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("建库使用的向量模型")).toBeInTheDocument();
    expect(await within(dialog).findByText("Openai/text-Embedding-3-Small")).toBeInTheDocument();
    expect(within(dialog).getByText("平台模型")).toBeInTheDocument();
    expect(within(dialog).getByText(/建库后嵌入模型不可改，换模型须新建库/)).toBeInTheDocument();
    // 不使用禁用下拉，不提供嵌入模型选择器
    expect(dialog.querySelector(".ant-select-disabled")).toBeNull();
    expect(dialog.querySelector(".ant-select")).toBeNull();
    expect(calls.create).not.toHaveBeenCalled();
  });

  it("建库经真实桥：请求体仅传名称（嵌入模型取账号级向量模型）", async () => {
    const {calls} = stubBridge({list: {kbs: []}});
    renderKnowledge();
    fireEvent.click(screen.getByRole("button", {name: "新建知识库"}));
    const dialog = await screen.findByRole("dialog");
    const nameInput = within(dialog).getByLabelText("库名");
    fireEvent.change(nameInput, {target: {value: "政务档案库"}});
    fireEvent.click(screen.getByRole("button", {name: "创 建"}));
    await waitFor(() => expect(calls.create).toHaveBeenCalledWith({name: "政务档案库"}));
    expect(await screen.findByText(/知识库已创建/)).toBeInTheDocument();
  });

  it("建库失败按内核错误码语义展示真实原因", async () => {
    const {kbApi, modelDefaultsApi} = stubBridge({list: {kbs: []}});
    kbApi.create.mockResolvedValue({status: 409, body: {detail: {code: "VECTOR_MODEL_REQUIRED"}}});
    vi.stubGlobal("uwork", {kb: kbApi, modelDefaults: modelDefaultsApi});
    renderKnowledge();
    fireEvent.click(screen.getByRole("button", {name: "新建知识库"}));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("库名"), {target: {value: "政务档案库"}});
    fireEvent.click(screen.getByRole("button", {name: "创 建"}));
    expect(await screen.findByText("账号级向量模型未配置或不可用。")).toBeInTheDocument();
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

  it("列表不显示内部集合名，建库弹窗无旧常驻告警", async () => {
    stubBridge();
    renderKnowledge();
    await screen.findByText("政务档案库");
    expect(screen.queryByText(/kb_kb0000000001/)).toBeNull();
    fireEvent.click(screen.getByRole("button", {name: "新建知识库"}));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByText(/当前嵌入服务暂不可用/)).toBeNull();
  });
});
