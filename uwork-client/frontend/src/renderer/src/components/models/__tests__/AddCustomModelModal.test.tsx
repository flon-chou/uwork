import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CustomModelRow } from "../../../api";
import { AddCustomModelModal } from "../AddCustomModelModal";

const customModel = (id: string, upstreamModel: string): CustomModelRow => ({
  model_id: `byok:${id}`,
  id,
  label: upstreamModel,
  provider: "deepseek",
  protocol: "openai",
  base_url: "https://api.deepseek.com",
  upstream_model: upstreamModel,
  context_size: 128000,
  supports_thinking: false,
  purpose: "chat",
  dimensions: null,
  enabled: true,
  credential_id: `cred-${id}`,
  credential_type: "uwork_byok_credential",
});

function stubCustomModels(overrides: Record<string, unknown> = {}) {
  const customModels = {
    list: vi.fn(async () => ({ status: 200, body: { custom_models: [] as CustomModelRow[] } })),
    providers: vi.fn(async () => ({
      status: 200,
      body: {
        providers: [{
          provider: "deepseek",
          label: "DeepSeek",
          protocol: "openai",
          base_url: "https://api.deepseek.com",
          key_url: "https://platform.deepseek.com/api_keys",
          icon_url: "https://cloud.test/model-icons/deepseek.svg",
        }],
      },
    })),
    probe: vi.fn(async () => ({ status: 200, body: { models: [{ id: "already" }, { id: "deepseek-chat" }] } })),
    create: vi.fn(async () => ({ status: 201, body: { model_id: "byok:m2", id: "m2" } })),
    update: vi.fn(async () => ({ status: 200, body: {} })),
    remove: vi.fn(async () => ({ status: 204, body: {} })),
    ...overrides,
  };
  vi.stubGlobal("uwork", { customModels });
  return customModels;
}

function renderModal() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <AddCustomModelModal open onClose={() => {}} />
      </AntdApp>
    </QueryClientProvider>,
  );
}

async function chooseModelOption(label: string) {
  fireEvent.mouseDown(screen.getByLabelText("模型"));
  const option = Array.from(document.querySelectorAll(".ant-select-item-option"))
    .find((node) => node.textContent?.includes(label));
  expect(option).toBeDefined();
  await userEvent.click(option as Element);
}

describe("AddCustomModelModal", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("供应商与候选模型选项展示品牌图标", async () => {
    stubCustomModels();
    renderModal();

    await userEvent.click(screen.getByLabelText("供应商"));
    const providerOption = Array.from(document.querySelectorAll(".ant-select-item-option"))
      .find((node) => node.textContent?.includes("DeepSeek"));
    expect(providerOption?.querySelector("img")).toHaveAttribute(
      "src",
      "https://cloud.test/model-icons/deepseek.svg",
    );
    await userEvent.click(providerOption as Element);
    await userEvent.type(screen.getByLabelText("API Key"), "sk-user");
    await userEvent.click(screen.getByRole("button", { name: /连\s*接/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /连\s*接/ })).toBeEnabled());
    fireEvent.mouseDown(screen.getByLabelText("模型"));
    const modelOption = Array.from(document.querySelectorAll(".ant-select-item-option"))
      .find((node) => node.textContent?.includes("deepseek-chat"));
    expect(modelOption?.querySelector("img")).toHaveAttribute(
      "src",
      "https://cloud.test/model-icons/deepseek.svg",
    );
  });

  it("选预设、连接、选模型后按预设地址创建，空显示名交由内核生成", async () => {
    const create = vi.fn(async () => ({ status: 201, body: { model_id: "byok:m2", id: "m2" } }));
    stubCustomModels({
      list: vi.fn(async () => ({
        status: 200,
        body: { custom_models: [customModel("m1", "already")] },
      })),
      create,
    });
    renderModal();

    await userEvent.click(screen.getByLabelText("供应商"));
    await userEvent.click(await screen.findByText("DeepSeek"));
    await userEvent.type(screen.getByLabelText("API Key"), "sk-user");
    await userEvent.click(screen.getByRole("button", { name: /连\s*接/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /连\s*接/ })).toBeEnabled());
    fireEvent.mouseDown(screen.getByLabelText("模型"));
    expect(await screen.findByText("已添加")).toBeInTheDocument();
    await chooseModelOption("deepseek-chat");
    await userEvent.click(screen.getByRole("button", { name: "校验并添加模型" }));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      label: "",
      provider: "deepseek",
      protocol: "openai",
      base_url: "https://api.deepseek.com",
      upstream_model: "deepseek-chat",
      api_key: "sk-user",
      context_size: 128000,
      supports_thinking: false,
      purpose: "chat",
      dimensions: null,
    }));
  });

  it("连接失败时禁止添加并显示产品主文案与可展开技术详情", async () => {
    stubCustomModels({
      probe: vi.fn(async () => ({ status: 502, body: { detail: "上游模型列表返回 HTTP 401" } })),
    });
    renderModal();
    await userEvent.type(screen.getByLabelText("API Key"), "sk-bad");
    await userEvent.click(screen.getByRole("button", { name: /连\s*接/ }));

    expect(await screen.findByText("操作未完成，请稍后重试")).toBeInTheDocument();
    expect(screen.queryByText(/上游模型列表返回 HTTP 401/)).toBeNull();
    await userEvent.click(screen.getByText("技术详情"));
    expect(await screen.findByText("上游模型列表返回 HTTP 401")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "校验并添加模型" })).toBeDisabled();
  });

  it("探测成功后修改密钥会清空选择并要求重新连接", async () => {
    const create = vi.fn(async () => ({ status: 201, body: {} }));
    const customModels = stubCustomModels({ create });
    renderModal();
    await userEvent.click(screen.getByLabelText("供应商"));
    await userEvent.click(await screen.findByText("DeepSeek"));
    await userEvent.type(screen.getByLabelText("API Key"), "sk-user");
    await userEvent.click(screen.getByRole("button", { name: /连\s*接/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /连\s*接/ })).toBeEnabled());
    await chooseModelOption("deepseek-chat");
    expect(screen.getByRole("button", { name: "校验并添加模型" })).toBeEnabled();

    await userEvent.clear(screen.getByLabelText("API Key"));
    await userEvent.type(screen.getByLabelText("API Key"), "sk-new");

    expect(screen.getByRole("button", { name: "校验并添加模型" })).toBeDisabled();
    expect(customModels.probe).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
  });

  it("上游列表为空时可手填模型名并添加", async () => {
    const create = vi.fn(async () => ({ status: 201, body: {} }));
    stubCustomModels({
      probe: vi.fn(async () => ({ status: 200, body: { models: [] } })),
      create,
    });
    renderModal();
    await userEvent.click(screen.getByLabelText("供应商"));
    await userEvent.click(await screen.findByText("DeepSeek"));
    await userEvent.type(screen.getByLabelText("API Key"), "sk-user");
    await userEvent.click(screen.getByRole("button", { name: /连\s*接/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /连\s*接/ })).toBeEnabled());
    await userEvent.type(screen.getByLabelText("手填模型名"), "manual-model");
    await userEvent.click(screen.getByRole("button", { name: "添加到列表" }));
    await userEvent.click(screen.getByRole("button", { name: "校验并添加模型" }));

    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
      upstream_model: "manual-model",
    })));
  });

  it("部分模型创建失败时显示模型级产品原因，原始详情仅进可展开技术详情且不关闭弹窗", async () => {
    const create = vi.fn(async (_input: { upstream_model: string }) => _input.upstream_model === "bad-model"
      ? { status: 409, body: { detail: "凭证实例已被占用" } }
      : { status: 201, body: {} });
    stubCustomModels({
      probe: vi.fn(async () => ({ status: 200, body: { models: [{ id: "good-model" }, { id: "bad-model" }] } })),
      create,
    });
    const onClose = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <AntdApp>
          <AddCustomModelModal open onClose={onClose} />
        </AntdApp>
      </QueryClientProvider>,
    );
    await userEvent.click(screen.getByLabelText("供应商"));
    await userEvent.click(await screen.findByText("DeepSeek"));
    await userEvent.type(screen.getByLabelText("API Key"), "sk-user");
    await userEvent.click(screen.getByRole("button", { name: /连\s*接/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /连\s*接/ })).toBeEnabled());
    await chooseModelOption("good-model");
    await chooseModelOption("bad-model");
    await userEvent.click(screen.getByRole("button", { name: "校验并添加模型" }));

    expect(await screen.findByText("bad-model：操作未完成，请稍后重试")).toBeInTheDocument();
    expect(screen.queryByText(/凭证实例已被占用/)).toBeNull();
    await userEvent.click(screen.getByText("技术详情"));
    expect(await screen.findByText("bad-model：凭证实例已被占用")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(2);

    const retry = await screen.findByRole("button", { name: /校验并添加模型/ });
    await waitFor(() => expect(retry).toBeEnabled());
    await userEvent.click(retry);
    await waitFor(() => expect(create).toHaveBeenCalledTimes(3));
    expect(create.mock.calls[2]?.[0].upstream_model).toBe("bad-model");
  });

  it("「获取 API Key」外链经 chat:openExternal 受控外开，不走默认开新窗（审核修复轮 P1-1）", async () => {
    const openExternal = vi.fn(async () => ({ status: 200, body: { ok: true } }));
    const customModels = stubCustomModels();
    vi.stubGlobal("uwork", { customModels, chat: { openExternal } });
    renderModal();
    await userEvent.click(screen.getByLabelText("供应商"));
    await userEvent.click(await screen.findByText("DeepSeek"));
    const link = await screen.findByRole("link", { name: /获取 API Key/ });
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    await waitFor(() => expect(openExternal).toHaveBeenCalledWith("https://platform.deepseek.com/api_keys"));
  });
});

describe("AddCustomModelModal 用途与向量维度（US-CLI-105）", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function choosePurpose(label: string) {
    const radio = screen.getByRole("radio", { name: label }).closest("label");
    if (radio === null) throw new Error(`用途分段缺少可见标签：${label}`);
    await userEvent.click(radio);
  }

  it("向量用途隐藏上下文/思考字段、限 OpenAI 兼容并要求必填正整数维度后提交 purpose/dimensions", async () => {
    const create = vi.fn(async () => ({ status: 201, body: { model_id: "byok:e1", id: "e1" } }));
    stubCustomModels({ create });
    renderModal();

    await choosePurpose("向量");
    // 向量用途：向量维度字段出现；上下文窗口与支持思考不适用（高级设置展开也不出现）
    expect(screen.getByLabelText("向量维度")).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText("供应商"));
    expect(await screen.findByText("自定义 · OpenAI 兼容")).toBeInTheDocument();
    expect(screen.queryByText(/Anthropic/)).toBeNull();
    await userEvent.click(screen.getByText("自定义 · OpenAI 兼容"));

    // 向量用途协议固定为 OpenAI 兼容（Anthropic 选项不出现）
    expect(screen.getAllByText("OpenAI 兼容").length).toBeGreaterThan(0);
    expect(screen.queryByText("Anthropic 兼容")).toBeNull();

    await userEvent.type(screen.getByLabelText("API 地址"), "https://api.example.com/v1");
    await userEvent.type(screen.getByLabelText("API Key"), "sk-user");
    await userEvent.click(screen.getByRole("button", { name: /连\s*接/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /连\s*接/ })).toBeEnabled());
    await chooseModelOption("deepseek-chat");

    // 未填向量维度前不可提交
    expect(screen.getByRole("button", { name: "校验并添加模型" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("向量维度"), { target: { value: "768" } });
    expect(screen.getByRole("button", { name: "校验并添加模型" })).toBeEnabled();

    await userEvent.click(screen.getByRole("button", { name: "校验并添加模型" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      protocol: "openai",
      upstream_model: "deepseek-chat",
      purpose: "embedding",
      dimensions: 768,
      supports_thinking: false,
    }));
  });

  it("向量用途的高级设置不出现上下文窗口与支持思考控件", async () => {
    stubCustomModels();
    renderModal();
    await choosePurpose("向量");
    await userEvent.click(screen.getByText("高级设置"));
    expect(await screen.findByLabelText("显示名称")).toBeInTheDocument();
    expect(screen.queryByLabelText("上下文窗口（tokens）")).toBeNull();
    expect(screen.queryByLabelText("支持思考")).toBeNull();
  });

  it("内核按错误码拒绝用途/维度时展示真实原因且不写入", async () => {
    const create = vi.fn(async () => ({
      status: 422,
      body: { detail: { code: "CUSTOM_MODEL_PURPOSE_INVALID", message: "向量用途模型必须提供正整数维度" } },
    }));
    stubCustomModels({ create });
    renderModal();
    await choosePurpose("向量");
    await userEvent.click(screen.getByLabelText("供应商"));
    await userEvent.click(await screen.findByText("自定义 · OpenAI 兼容"));
    await userEvent.type(screen.getByLabelText("API 地址"), "https://api.example.com/v1");
    await userEvent.type(screen.getByLabelText("API Key"), "sk-user");
    await userEvent.click(screen.getByRole("button", { name: /连\s*接/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /连\s*接/ })).toBeEnabled());
    await chooseModelOption("deepseek-chat");
    fireEvent.change(screen.getByLabelText("向量维度"), { target: { value: "768" } });
    await userEvent.click(screen.getByRole("button", { name: "校验并添加模型" }));
    expect(await screen.findByText("deepseek-chat：模型用途或向量维度不符合要求。")).toBeInTheDocument();
    expect(screen.queryByText(/向量用途模型必须提供正整数维度/)).toBeNull();
    await userEvent.click(screen.getByText("技术详情"));
    expect(await screen.findByText("deepseek-chat：向量用途模型必须提供正整数维度")).toBeInTheDocument();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("决策用途仅允许 System One 协议、直填模型名并提交 purpose=decision 且不做云端探测", async () => {
    const create = vi.fn(async () => ({ status: 201, body: { model_id: "byok:d1", id: "d1" } }));
    const customModels = stubCustomModels({ create });
    renderModal();

    await choosePurpose("决策");
    // 决策用途不显示向量维度、上下文窗口与支持思考
    expect(screen.queryByLabelText("向量维度")).toBeNull();
    await userEvent.click(screen.getByLabelText("供应商"));
    expect(await screen.findByText("自定义 · System One 兼容")).toBeInTheDocument();
    expect(screen.queryByText("DeepSeek")).toBeNull();
    expect(screen.queryByText("自定义 · OpenAI 兼容")).toBeNull();
    await userEvent.click(screen.getByText("自定义 · System One 兼容"));

    expect(screen.getAllByText("System One 兼容").length).toBeGreaterThan(0);
    expect(screen.queryByText("OpenAI 兼容")).toBeNull();
    expect(screen.queryByRole("button", { name: /连\s*接/ })).toBeNull();

    await userEvent.type(screen.getByLabelText("API 地址"), "https://decision.intra.example/systemone");
    await userEvent.type(screen.getByLabelText("API Key"), "sk-decision");
    const modelInput = screen.getByLabelText("模型名");
    await userEvent.clear(modelInput);
    await userEvent.type(modelInput, "decision-model");

    await userEvent.click(screen.getByRole("button", { name: "校验并添加模型" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      protocol: "systemone",
      base_url: "https://decision.intra.example/systemone",
      upstream_model: "decision-model",
      api_key: "sk-decision",
      purpose: "decision",
      dimensions: null,
      supports_thinking: false,
      context_size: 128000,
    }));
    expect(customModels.probe).not.toHaveBeenCalled();
  });
});
