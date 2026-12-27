import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ByokProvider, CustomModelRow, ModelRow, PreferencesResult } from "../../../api";
import { ModelManagementModal, toModelRow } from "../ModelManagementModal";

const platformModel = (id: string, patch: Partial<ModelRow> = {}): ModelRow => ({
  model_id: id,
  model_class: "openai_chat",
  label: id,
  provider: "deepseek",
  icon_url: "https://cloud.test/model-icons/deepseek.svg",
  status: "active",
  context_size: 100000,
  output_size: 10000,
  supports_thinking: true,
  thinking_forced: false,
  is_available: true,
  unavailable_reason: null,
  display_group: "默认",
  sort_order: 0,
  default_level: "medium",
  default_window_tokens: 50000,
  level_map: {off: {}, low: {}, medium: {}, high: {}, max: {}},
  price: null,
  slider_bounds: [30000, 90000],
  has_official_card: true,
  model_purpose: "chat",
  billing_profile: "chat_token",
  ...patch,
});

const customModel = (id: string, patch: Partial<CustomModelRow> = {}): CustomModelRow => ({
  model_id: `byok:${id}`,
  id,
  label: "我的模型",
  provider: "custom",
  protocol: "openai",
  base_url: "https://api.example.com/v1",
  upstream_model: "upstream-model",
  context_size: 64000,
  supports_thinking: true,
  purpose: "chat",
  dimensions: null,
  enabled: true,
  credential_id: `cred-${id}`,
  credential_type: "uwork_byok_credential",
  ...patch,
});

function preferences(overrides: PreferencesResult["overrides"] = {}): PreferencesResult {
  return { status: 200, pref_version: 1, defaults: {}, overrides };
}

function stubBridge(options: {
  models?: ModelRow[];
  customModels?: CustomModelRow[];
  providers?: ByokProvider[];
  prefs?: PreferencesResult;
  save?: ReturnType<typeof vi.fn>;
} = {}) {
  const save = options.save ?? vi.fn(async () => ({ status: 200, body: {} }));
  vi.stubGlobal("uwork", {
    settings: {
      models: vi.fn(async () => ({ overlay_available: true, models: options.models ?? [platformModel("p1")] })),
      preferences: vi.fn(async () => options.prefs ?? preferences()),
      savePreferences: save,
    },
    customModels: {
      list: vi.fn(async () => ({ status: 200, body: { custom_models: options.customModels ?? [] } })),
      providers: vi.fn(async () => ({ status: 200, body: { providers: options.providers ?? [] } })),
      probe: vi.fn(async () => ({ status: 200, body: { models: [] } })),
      create: vi.fn(async () => ({ status: 201, body: {} })),
      update: vi.fn(async () => ({ status: 200, body: {} })),
      remove: vi.fn(async () => ({ status: 204, body: {} })),
    },
  });
  return save;
}

function renderModal(onAdd?: () => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <ModelManagementModal open onClose={() => {}} onAdd={onAdd} />
      </AntdApp>
    </QueryClientProvider>,
  );
}

async function chooseCustomTab() {
  const label = screen.getByRole("radio", { name: "自定义" }).closest("label");
  if (label === null) throw new Error("自定义分段缺少可见标签");
  await userEvent.click(label);
}

describe("ModelManagementModal", () => {
  it("快照能力未知与明确不支持分开显示", async () => {
    stubBridge({models: [platformModel("unknown", {supports_thinking: null}), platformModel("plain", {supports_thinking: false})]});
    renderModal();
    expect(await screen.findByText("能力未知")).toBeInTheDocument();
    expect(screen.getByText("不支持思考")).toBeInTheDocument();
    expect(screen.getByLabelText("thinking-unknown")).toBeDisabled();
    expect(screen.getByLabelText("thinking-plain")).toBeDisabled();
  });

  it("五档下拉按模型支持档位展示并区分无档位信息", async () => {
    stubBridge({models: [
      platformModel("five", {thinking_levels: ["low", "medium", "high", "xhigh", "max"], default_level: "xhigh"}),
      platformModel("none", {thinking_levels: [], level_map: {}, default_level: "medium"}),
    ]});
    renderModal();
    expect(await screen.findByText("无思考档位")).toBeInTheDocument();
    expect(screen.queryByLabelText("level-none")).toBeNull();
    expect(screen.queryByText("默认 极高")).toBeNull();
    await userEvent.click(screen.getByLabelText("level-five"));
    await waitFor(() => expect(screen.getAllByText("极高").length).toBeGreaterThan(0));
    expect(screen.getAllByText("最大").length).toBeGreaterThan(0);
    expect(screen.getAllByText("默认").some((node) => node.classList.contains("uw-level-option-default"))).toBe(true);
  });

  it("有思考能力但档位为空时仍可切换并保存且不发送档位", async () => {
    const save = stubBridge({models: [platformModel("snapshot", {level_map: {}})]});
    renderModal();
    expect(await screen.findByText("档位未提供")).toBeInTheDocument();
    expect(screen.queryByLabelText("level-snapshot")).toBeNull();
    await userEvent.click(screen.getByLabelText("thinking-snapshot"));
    await userEvent.click(screen.getByLabelText("thinking-snapshot"));
    await userEvent.click(screen.getByRole("button", {name: /保存/}));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls[0][0].overrides.snapshot.thinking).toBe(true);
    expect(save.mock.calls[0][0].overrides.snapshot.level).toBeUndefined();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("模型名称列展示平台与自定义供应商品牌图标", async () => {
    const provider: ByokProvider = {
      provider: "deepseek",
      label: "DeepSeek",
      protocol: "openai",
      base_url: "https://api.deepseek.com",
      key_url: "https://platform.deepseek.com/api_keys",
      icon_url: "https://cloud.test/model-icons/deepseek.svg",
    };
    stubBridge({
      models: [platformModel("deepseek-chat", { label: "DeepSeek Chat" })],
      customModels: [customModel("m1", { provider: "deepseek" })],
      providers: [provider],
    });
    renderModal();

    const platformName = await screen.findByText("DeepSeek Chat");
    expect(platformName.closest("tr")?.querySelector("img")).toHaveAttribute(
      "src",
      "https://cloud.test/model-icons/deepseek.svg",
    );
    await chooseCustomTab();
    const customName = await screen.findByText("我的模型");
    expect(customName.closest("tr")?.querySelector("img")).toHaveAttribute(
      "src",
      "https://cloud.test/model-icons/deepseek.svg",
    );
  });

  it("自定义页始终提供添加模型入口并回调上层", async () => {
    const onAdd = vi.fn();
    stubBridge({ customModels: [customModel("m1")] });
    renderModal(onAdd);
    expect(screen.queryByRole("button", { name: "添加模型" })).toBeNull();
    await chooseCustomTab();
    expect(await screen.findByText("我的模型")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "添加模型" }));
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it("无改动时保存禁用，改动后启用且不提供恢复默认入口", async () => {
    stubBridge();
    renderModal();
    expect(await screen.findByRole("columnheader", { name: "模型名称" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "思考" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /思考强度/ })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /显示状态/ })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /上下文窗口/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "思考强度说明" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "显示状态说明" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "上下文窗口说明" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存设置" })).toBeDisabled();
    expect(screen.queryByText("极速")).toBeNull();

    await screen.findByRole("switch", { name: "thinking-p1" });
    await userEvent.click(screen.getByRole("switch", { name: "thinking-p1" }));
    expect(screen.getByRole("button", { name: "保存设置" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "恢复默认" })).toBeNull();
  });

  it("平台未上架模型不展示", async () => {
    stubBridge({ models: [
      platformModel("available"),
      platformModel("unavailable", { is_available: false, unavailable_reason: "未配置模型渠道" }),
    ] });
    renderModal();

    expect(await screen.findByText("available")).toBeInTheDocument();
    expect(screen.queryByText("unavailable")).not.toBeInTheDocument();
  });

  it("平台模型不提供可用状态筛选", async () => {
    stubBridge();
    renderModal();

    expect(await screen.findByRole("columnheader", { name: "模型名称" })).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "可用状态筛选" })).not.toBeInTheDocument();
  });

  it("自定义模型偏好以 custom 键保存", async () => {
    const save = stubBridge({ customModels: [customModel("m1")] });
    renderModal();
    await chooseCustomTab();
    const display = await screen.findByRole("switch", { name: "display-byok:m1" });
    await userEvent.click(display);
    await userEvent.click(screen.getByRole("button", { name: "保存设置" }));

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const payload = save.mock.calls[0]?.[0] as { overrides: Record<string, { display?: boolean }> };
    expect(payload.overrides["byok:m1"]).toMatchObject({ display: false });
  });

  it("已保存覆盖保持生效且无处可重置", async () => {
    stubBridge({
      prefs: preferences({ p1: { thinking: false, level: "off", display: false, window_tokens: 400_000 } }),
    });
    renderModal();
    await screen.findByRole("switch", { name: "thinking-p1" });
    expect(screen.getByRole("switch", { name: "thinking-p1" })).not.toBeChecked();
    expect(screen.getByRole("switch", { name: "display-p1" })).not.toBeChecked();
    expect(screen.queryByRole("button", { name: "恢复默认" })).toBeNull();
    expect(screen.getByRole("button", { name: "保存设置" })).toBeDisabled();
  });

  it("保存成功直接关闭且不弹成功提示", async () => {
    const save = stubBridge();
    const onClose = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <AntdApp>
          <ModelManagementModal open onClose={onClose} />
        </AntdApp>
      </QueryClientProvider>,
    );
    await screen.findByRole("switch", { name: "display-p1" });
    await userEvent.click(screen.getByRole("switch", { name: "display-p1" }));
    await userEvent.click(screen.getByRole("button", { name: "保存设置" }));

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/已保存，下一轮生效/)).toBeNull();
  });

  it("自定义模型未声明思考时思考与窗口置灰，显示状态仍可开关且默认开启", async () => {
    stubBridge({ customModels: [customModel("m1", { supports_thinking: false, context_size: 1_000_000 })] });
    renderModal();
    await chooseCustomTab();

    expect(await screen.findByText("不支持思考")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "thinking-byok:m1" })).toBeDisabled();
    const display = screen.getByRole("switch", { name: "display-byok:m1" });
    expect(display).toBeEnabled();
    expect(display).toBeChecked();
    expect(screen.getByRole("slider", { name: "window-byok:m1" }))
      .toHaveAttribute("aria-disabled", "true");
  });

  it("保存失败不关闭且提示可重试", async () => {
    const save = vi.fn(async () => ({ status: 502, body: { detail: "偏好服务不可达" } }));
    const onClose = vi.fn();
    stubBridge({ save });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <AntdApp>
          <ModelManagementModal open onClose={onClose} />
        </AntdApp>
      </QueryClientProvider>,
    );
    await screen.findByRole("switch", { name: "thinking-p1" });
    await userEvent.click(screen.getByRole("switch", { name: "thinking-p1" }));
    await userEvent.click(screen.getByRole("button", { name: "保存设置" }));

    expect(await screen.findByText("保存失败，请稍后重试")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("读取失败主文案用产品文案，原始错误只进可展开技术详情", async () => {
    vi.stubGlobal("uwork", {
      settings: {
        models: vi.fn(async () => ({ overlay_available: true, models: [] })),
        preferences: vi.fn(async () => { throw new Error("偏好服务不可达"); }),
        savePreferences: vi.fn(async () => ({ status: 200, body: {} })),
      },
      customModels: {
        list: vi.fn(async () => ({ status: 200, body: { custom_models: [] } })),
        providers: vi.fn(async () => ({ status: 200, body: { providers: [] } })),
        probe: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        remove: vi.fn(),
      },
    });
    renderModal();

    expect(await screen.findByText("读取失败，请稍后重试。")).toBeInTheDocument();
    expect(screen.queryByText(/偏好服务不可达/)).toBeNull();
    await userEvent.click(screen.getByText("技术详情"));
    expect(await screen.findByText("偏好服务不可达")).toBeInTheDocument();
  });

  it("保存条显示未保存项数并随编辑与保存变化", async () => {
    const save = stubBridge();
    renderModal();
    expect(await screen.findByText("未保存 0 项")).toBeInTheDocument();
    await screen.findByRole("switch", { name: "thinking-p1" });
    await userEvent.click(screen.getByRole("switch", { name: "thinking-p1" }));
    expect(screen.getByText("未保存 1 项")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "保存设置" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText("未保存 0 项")).toBeInTheDocument());
  });

  it("搜索无结果使用安静文字空态并可清空搜索恢复列表", async () => {
    stubBridge();
    renderModal();
    await screen.findByRole("switch", { name: "thinking-p1" });
    await userEvent.type(screen.getByLabelText("搜索模型"), "不存在");
    expect(await screen.findByText("当前搜索或筛选无结果")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "清空搜索" }));
    expect(await screen.findByRole("switch", { name: "thinking-p1" })).toBeInTheDocument();
  });

  it("自定义模型行映射上下文滑杆与来源", () => {
    expect(toModelRow(customModel("m1"))).toMatchObject({
      model_id: "byok:m1",
      source: "custom",
      slider_bounds: [19200, 57600],
      context_size: 64000,
      credential_id: "cred-m1",
    });
  });

  it("上下文窗口只提供 200K / 400K / 1M 三档且 1M 模型默认落在 200K", async () => {
    stubBridge({models: [platformModel("p1", {
      context_size: 1_000_000,
      default_window_tokens: 200_000,
      slider_bounds: [200_000, 900_000],
    })]});
    renderModal();
    const slider = await screen.findByRole("slider", {name: "window-p1"});
    expect(slider).toHaveAttribute("aria-valuetext", "200K");
    expect(screen.getByText("200K")).toBeInTheDocument();
    expect(screen.getByText("400K")).toBeInTheDocument();
    expect(screen.getByText("1M")).toBeInTheDocument();
    expect(screen.queryByText("900K")).toBeNull();
  });

  it("切换档位按整档 tokens 保存", async () => {
    const save = stubBridge({models: [platformModel("p1", {
      context_size: 1_000_000,
      default_window_tokens: 200_000,
    })]});
    renderModal();
    const slider = await screen.findByRole("slider", {name: "window-p1"});
    fireEvent.keyDown(slider, {keyCode: 39});
    await userEvent.click(screen.getByRole("button", {name: "保存设置"}));

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const payload = save.mock.calls[0]?.[0] as { overrides: Record<string, { window_tokens?: number }> };
    expect(payload.overrides.p1.window_tokens).toBe(400_000);
  });

  it("三档都容不下的小模型不提供选择，按模型最大窗口走", async () => {
    stubBridge({models: [platformModel("small", {context_size: 128_000, default_window_tokens: 115_200})]});
    renderModal();
    expect(await screen.findByText("115K")).toBeInTheDocument();
    expect(screen.queryByRole("slider", {name: "window-small"})).toBeNull();
  });

  it("只改一个控件不清掉该行其他已保存覆盖", async () => {
    const save = stubBridge({
      models: [platformModel("p1", {context_size: 1_000_000, default_window_tokens: 200_000})],
      prefs: preferences({ p1: { window_tokens: 400_000 } }),
    });
    renderModal();
    await screen.findByRole("switch", { name: "thinking-p1" });
    await userEvent.click(screen.getByRole("switch", { name: "thinking-p1" }));
    await userEvent.click(screen.getByRole("button", { name: "保存设置" }));

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const payload = save.mock.calls[0]?.[0] as { overrides: Record<string, { window_tokens?: number }> };
    expect(payload.overrides.p1.window_tokens).toBe(400_000);
  });

  it("模型管理支持搜索与分页", async () => {
    stubBridge({models: Array.from({length: 30}, (_, index) => platformModel(`p${index + 1}`))});
    renderModal();
    expect(await screen.findByRole("searchbox")).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector(".ant-pagination-item-2")).toBeInTheDocument());
    await userEvent.type(screen.getByRole("searchbox"), "p30");
    expect(await screen.findByText("p30")).toBeInTheDocument();
    expect(screen.queryByText("p1")).not.toBeInTheDocument();
  });

  it("128K 自定义模型默认最大安全窗口 115200", () => {
    const row = toModelRow(customModel("m1", {context_size: 128_000}));
    expect(row.default_window_tokens).toBe(115_200);
  });

  it("自定义页聊天选择器不包含决策用途模型", async () => {
    stubBridge({
      customModels: [
        customModel("chat-model", { label: "对话模型", purpose: "chat" }),
        customModel("decision-model", { label: "决策模型", purpose: "decision", protocol: "systemone" }),
      ],
    });
    renderModal();
    await chooseCustomTab();
    expect(await screen.findByText("对话模型")).toBeInTheDocument();
    expect(screen.queryByText("决策模型")).toBeNull();
  });
});
