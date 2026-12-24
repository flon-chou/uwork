import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import Settings from "../Settings";
import type { SettingsSectionId } from "../../components/SettingsNav";
import type { CustomModelRow, ModelRow } from "../../api";

export function platformModel(id: string, patch: Partial<ModelRow> = {}): ModelRow {
  return {
    model_id: id,
    model_class: "openai_chat",
    label: id,
    provider: "deepseek",
    icon_url: "https://cloud.test/model-icons/deepseek.svg",
    status: "active",
    context_size: 128000,
    output_size: 16000,
    supports_thinking: false,
    thinking_forced: false,
    is_available: true,
    unavailable_reason: null,
    display_group: "默认",
    sort_order: 0,
    default_level: "off",
    default_window_tokens: 50000,
    level_map: {},
    price: null,
    slider_bounds: [38400, 115200],
    has_official_card: true,
    model_purpose: "chat",
    billing_profile: "chat_token",
    ...patch,
  };
}

export function customModel(id: string, patch: Partial<CustomModelRow> = {}): CustomModelRow {
  return {
    model_id: `byok:${id}`,
    id,
    label: "我的模型",
    provider: "custom",
    protocol: "openai",
    base_url: "https://api.example.com/v1",
    upstream_model: "upstream-model",
    context_size: 128000,
    supports_thinking: false,
    purpose: "chat",
  dimensions: null,
  enabled: true,
    credential_id: `cred-${id}`,
    credential_type: "uwork_byok_credential",
    ...patch,
  };
}

export function windowUwork(overrides: Record<string, unknown> = {}): Window["uwork"] {
  const base: Record<string, unknown> = {
    updater: {
      status: vi.fn(async () => ({ version: "1.0.0", channel: "stable" })),
      onEvent: vi.fn(() => () => {}),
    },
    settings: {
      getAppearance: vi.fn(async () => ({ selection: "system" as const })),
      setAppearance: vi.fn(async () => ({ selection: "system" as const, recovered: false })),
      models: vi.fn(async () => ({ overlay_available: true, models: [platformModel("p1")] })),
    },
    localData: {
      get: vi.fn(async () => ({
        categories: [
          { kind: "cache", label: "应用缓存", bytes: 0, files: 0, directories: 0, clearable: false, skipped: 0 },
          { kind: "temporary", label: "临时文件", bytes: 0, files: 0, directories: 0, clearable: false, skipped: 0 },
          { kind: "history_logs", label: "历史日志", bytes: 0, files: 0, directories: 0, clearable: false, skipped: 0 },
          { kind: "account", label: "当前账号本地数据", bytes: 0, files: 0, directories: 0, clearable: true, skipped: 0 },
        ],
        account: { account_id: "acct-1", active: true },
      })),
      clear: vi.fn(async () => ({ kind: "cache", cleared_bytes: 0, cleared_files: 0, skipped: 0, failed: 0 })),
      getClear: vi.fn(async () => null),
      continueClear: vi.fn(async () => ({ kind: "account", cleared_bytes: 0, cleared_files: 0, skipped: 0, failed: 0 })),
      stopClear: vi.fn(async () => ({ status: "stopped", remaining: [] })),
    },
    customModels: {
      list: vi.fn(async () => ({ status: 200, body: { custom_models: [] } })),
      providers: vi.fn(async () => ({ status: 200, body: { providers: [] } })),
      probe: vi.fn(async () => ({ status: 200, body: { models: [] } })),
      create: vi.fn(async () => ({ status: 201, body: {} })),
      update: vi.fn(async () => ({ status: 200, body: {} })),
      remove: vi.fn(async () => ({ status: 204, body: {} })),
    },
    capabilities: {
      market: vi.fn(async () => ({ status: 200, body: { items: [] } })),
      installed: vi.fn(async () => ({ status: 200, body: { capabilities: [] } })),
      install: vi.fn(async () => ({ status: 200, body: {} })),
      uninstall: vi.fn(async () => ({ status: 200, body: {} })),
      setEnabled: vi.fn(async () => ({ status: 200, body: {} })),
      secrets: {
        list: vi.fn(async () => ({ status: 200, body: { connectors: [] } })),
        set: vi.fn(async () => ({ status: 200, body: { status: "configured" } })),
        revoke: vi.fn(async () => ({ status: 200, body: { status: "missing" } })),
      },
    },
    experts: {
      market: vi.fn(async () => ({ status: 200, body: { experts: [] } })),
      installed: vi.fn(async () => ({ status: 200, body: { experts: [] } })),
      install: vi.fn(async () => ({ status: 200, body: {} })),
      uninstall: vi.fn(async () => ({ status: 200, body: {} })),
      versionCheck: vi.fn(async () => ({ status: 200, body: { changes: [] } })),
    },
    billing: {
      pricing: vi.fn(async () => ({
        status: 200,
        body: { rate_version: 1, generated_at: "2026-11-01T00:00:00Z", models: [] },
      })),
    },
  };
  const merged: Record<string, unknown> = { ...base, ...overrides };
  for (const key of ["customModels", "capabilities", "experts"]) {
    const override = overrides[key];
    if (override !== null && typeof override === "object") {
      merged[key] = { ...(base[key] as Record<string, unknown>), ...(override as Record<string, unknown>) };
    }
  }
  return merged as unknown as Window["uwork"];
}

export function renderSettings(section: SettingsSectionId = "models") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Settings section={section} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function chooseCustomModels() {
  const label = screen.getByRole("radio", { name: "自定义" }).closest("label");
  if (label === null) throw new Error("自定义分段缺少可见标签");
  await userEvent.click(label);
}

describe("设置中心页面", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("默认显示模型页与两个页头动作，并直接消费云端最终显示名", async () => {
    vi.stubGlobal("uwork", windowUwork({
      settings: {
        models: vi.fn(async () => ({
          overlay_available: true,
          models: [platformModel("qwen3.8-flash", { label: "Qwen3.8-Flash" })],
        })),
      },
    }));
    renderSettings();
    expect(await screen.findByText("Qwen3.8-Flash")).toBeInTheDocument();
    expect(screen.queryByText("qwen3.8-flash")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "模型管理" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ 添加模型" })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "思考开关" })).toBeNull();
  });

  it("设置页未上架平台模型不展示", async () => {
    vi.stubGlobal("uwork", windowUwork({
      settings: {
        models: vi.fn(async () => ({
          overlay_available: true,
          models: [
            platformModel("available"),
            platformModel("unavailable", { is_available: false, unavailable_reason: "未配置模型渠道" }),
          ],
        })),
      },
    }));
    renderSettings();

    expect(await screen.findByText("available")).toBeInTheDocument();
    expect(screen.queryByText("unavailable")).not.toBeInTheDocument();
  });

  it("设置页平台模型不提供可用状态筛选", async () => {
    vi.stubGlobal("uwork", windowUwork());
    renderSettings();

    expect(await screen.findByText("p1")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "可用状态筛选" })).not.toBeInTheDocument();
  });

  it("平台模型列表展示供应商品牌图标", async () => {
    vi.stubGlobal("uwork", windowUwork({
      settings: {
        models: vi.fn(async () => ({
          overlay_available: true,
          models: [platformModel("deepseek-chat", { label: "DeepSeek Chat" })],
        })),
      },
    }));
    renderSettings();

    const name = await screen.findByText("DeepSeek Chat");
    const row = name.closest(".uw-model-row");
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByAltText("")).toHaveAttribute(
      "src",
      "https://cloud.test/model-icons/deepseek.svg",
    );
  });

  it("模型页分默认与自定义两段并显示免积分与启用态", async () => {
    vi.stubGlobal("uwork", windowUwork({
      customModels: {
        list: vi.fn(async () => ({
          status: 200,
          body: { custom_models: [customModel("m1", { enabled: true })] },
        })),
        providers: vi.fn(async () => ({ status: 200, body: { providers: [] } })),
      },
    }));
    renderSettings();
    await chooseCustomModels();

    expect(await screen.findByText("我的模型")).toBeInTheDocument();
    expect(screen.getByText(/自定义 · OpenAI 兼容 · api.example.com/)).toBeInTheDocument();
    expect(screen.getByText("不消耗积分")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "启用 我的模型" })).toBeChecked();
  });

  it("已有自定义模型时仍显示添加入口", async () => {
    vi.stubGlobal("uwork", windowUwork({
      customModels: {
        list: vi.fn(async () => ({
          status: 200,
          body: { custom_models: [customModel("m1")] },
        })),
      },
    }));
    renderSettings();
    await chooseCustomModels();
    expect(await screen.findByText("我的模型")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "添加模型" }));
    expect(await screen.findByRole("dialog", { name: "添加模型" })).toBeInTheDocument();
  });

  it("自定义模型列表按供应商预设展示品牌图标", async () => {
    vi.stubGlobal("uwork", windowUwork({
      customModels: {
        list: vi.fn(async () => ({
          status: 200,
          body: { custom_models: [customModel("m1", { provider: "deepseek" })] },
        })),
        providers: vi.fn(async () => ({
          status: 200,
          body: { providers: [{
            provider: "deepseek",
            label: "DeepSeek",
            protocol: "openai",
            base_url: "https://api.deepseek.com",
            key_url: "https://platform.deepseek.com/api_keys",
            icon_url: "https://cloud.test/model-icons/deepseek.svg",
          }] },
        })),
      },
    }));
    renderSettings();
    await chooseCustomModels();

    const name = await screen.findByText("我的模型");
    const row = name.closest(".uw-model-row");
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByAltText("")).toHaveAttribute(
      "src",
      "https://cloud.test/model-icons/deepseek.svg",
    );
  });

  it("自定义模型开关调用启停接口", async () => {
    const update = vi.fn(async () => ({ status: 200, body: {} }));
    vi.stubGlobal("uwork", windowUwork({
      customModels: {
        list: vi.fn(async () => ({ status: 200, body: { custom_models: [customModel("m1")] } })),
        providers: vi.fn(async () => ({ status: 200, body: { providers: [] } })),
        update,
      },
    }));
    renderSettings();
    await chooseCustomModels();
    const toggle = await screen.findByRole("switch", { name: "启用 我的模型" });
    await userEvent.click(toggle);
    await waitFor(() => expect(update).toHaveBeenCalledWith({
      id: "m1",
      patch: { enabled: false },
    }));
  });

  it("自定义模型空态提供添加入口", async () => {
    vi.stubGlobal("uwork", windowUwork());
    renderSettings();
    await chooseCustomModels();
    expect(await screen.findByText("还没有自定义模型")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "添加模型" }));
    expect(await screen.findByRole("dialog", { name: "添加模型" })).toBeInTheDocument();
  });

  it("编辑自定义模型回显名称、窗口与思考支持", async () => {
    const update = vi.fn(async () => ({ status: 200, body: {} }));
    vi.stubGlobal("uwork", windowUwork({
      customModels: {
        list: vi.fn(async () => ({
          status: 200,
          body: { custom_models: [customModel("m1", { context_size: 64000, supports_thinking: true })] },
        })),
        providers: vi.fn(async () => ({ status: 200, body: { providers: [] } })),
        update,
      },
    }));
    renderSettings();
    await chooseCustomModels();
    await userEvent.click(await screen.findByRole("button", { name: "操作 我的模型" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "编辑" }));

    expect(await screen.findByLabelText("显示名称")).toHaveValue("我的模型");
    expect(screen.getByLabelText("上下文窗口（tokens）")).toHaveValue("64000");
    expect(screen.getByRole("switch", { name: "支持思考" })).toBeChecked();
    await userEvent.clear(screen.getByLabelText("显示名称"));
    await userEvent.type(screen.getByLabelText("显示名称"), "新模型");
    await userEvent.click(screen.getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({
      id: "m1",
      patch: { label: "新模型", context_size: 64000, supports_thinking: true },
    }));
  });

  it.each(["", "   "])("自定义模型显示名称为 %j 时允许保存恢复自动名", async (nextLabel) => {
    const update = vi.fn(async () => ({ status: 200, body: {} }));
    vi.stubGlobal("uwork", windowUwork({
      customModels: {
        list: vi.fn(async () => ({
          status: 200,
          body: { custom_models: [customModel("m1")] },
        })),
        providers: vi.fn(async () => ({ status: 200, body: { providers: [] } })),
        update,
      },
    }));
    renderSettings();
    await chooseCustomModels();
    await userEvent.click(await screen.findByRole("button", { name: "操作 我的模型" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "编辑" }));
    const input = await screen.findByLabelText("显示名称");
    await userEvent.clear(input);
    if (nextLabel !== "") await userEvent.type(input, nextLabel);
    await userEvent.click(screen.getByRole("button", { name: /保\s*存/ }));

    await waitFor(() => expect(update).toHaveBeenCalledWith({
      id: "m1",
      patch: { label: "", context_size: 128000, supports_thinking: false },
    }));
  });

  it("删除自定义模型需要二次确认", async () => {
    const remove = vi.fn(async () => ({ status: 204, body: {} }));
    vi.stubGlobal("uwork", windowUwork({
      customModels: {
        list: vi.fn(async () => ({ status: 200, body: { custom_models: [customModel("m1")] } })),
        providers: vi.fn(async () => ({ status: 200, body: { providers: [] } })),
        remove,
      },
    }));
    renderSettings();
    await chooseCustomModels();
    await userEvent.click(await screen.findByRole("button", { name: "操作 我的模型" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "删除" }));
    expect(remove).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog", { name: "删除自定义模型？" });
    await userEvent.click(within(dialog).getByRole("button", { name: /删\s*除/ }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("m1"));
  });

  it.each([
    ["capabilities", "我的能力"],
    ["experts", "专家"],
    ["archive", "归档"],
  ] as const)("设置 %s 页有独立标题", async (section, title) => {
    vi.stubGlobal("uwork", windowUwork());
    renderSettings(section);
    expect(await screen.findByRole("heading", { name: title })).toBeInTheDocument();
  });

  it("我的能力页按类型分段，行尾开关调用启停", async () => {
    vi.stubGlobal("uwork", windowUwork({
      capabilities: {
        installed: vi.fn(async () => ({
          status: 200,
          body: {
            capabilities: [{
              capability_id: "c1", kind: "skill", display_name: "技能一",
              version: "1.0.0", enabled: true, origin: "marketplace",
            }],
          },
        })),
      },
    }));
    renderSettings("capabilities");
    expect(await screen.findByText("技能一")).toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: "能力类型" })).toHaveTextContent("技能 1");
    await userEvent.click(screen.getByRole("switch", { name: "启用 技能一" }));
    await waitFor(() => expect(window.uwork.capabilities.setEnabled).toHaveBeenCalledWith("c1", false));
  });

  it("专家页行尾开关停用后保留条目", async () => {
    vi.stubGlobal("uwork", windowUwork({
      experts: {
        installed: vi.fn(async () => ({
          status: 200,
          body: {
            experts: [{
              expert_id: "e1", name: "专家一", summary: "", definition_version: 1,
              status: "enabled", bindings: [], authorization_statuses: [],
            }],
          },
        })),
      },
    }));
    renderSettings("experts");
    await userEvent.click(await screen.findByRole("switch", { name: "启用 专家一" }));
    await waitFor(() => expect(window.uwork.experts.uninstall).toHaveBeenCalledWith("e1", false));
    expect(screen.getByText("专家一")).toBeInTheDocument();
  });

  it("归档页两组各有恢复按钮，点击调用恢复", async () => {
    const restore = vi.fn(async () => ({ status: 200, body: {} }));
    const restoreSession = vi.fn(async () => ({ status: 204, body: {} }));
    vi.stubGlobal("uwork", windowUwork({
      workspace: {
        listArchived: vi.fn(async () => ({
          status: 200,
          body: { spaces: [{
            id: "sp-old", name: "旧空间", kind: "normal", status: "archived",
            icon: "doc", color: "seal", updated_at: "2026-11-01T00:00:00Z",
          }] },
        })),
        listArchivedSessions: vi.fn(async () => ({
          status: 200,
          body: { archived: [{
            session_id: "sess-old", space_id: "sp-old",
            archived_at: "2026-11-01T00:00:00Z", name: "旧任务",
          }] },
        })),
        restore,
        restoreSession,
      },
    }));
    renderSettings("archive");
    expect(await screen.findByText("已归档的工作空间")).toBeInTheDocument();
    expect(screen.getByText("已归档的任务")).toBeInTheDocument();
    expect(await screen.findByText("旧空间")).toBeInTheDocument();
    expect(screen.getByText("旧任务")).toBeInTheDocument();
    const buttons = screen.getAllByRole("button", { name: /恢\s*复/ });
    await userEvent.click(buttons[0] as HTMLElement);
    await userEvent.click(buttons[1] as HTMLElement);
    await waitFor(() => expect(restore).toHaveBeenCalledWith("sp-old"));
    await waitFor(() => expect(restoreSession).toHaveBeenCalledWith("sess-old"));
  });

  it("本地数据页不再有旧导入入口，并展示四类清理项", async () => {
    vi.stubGlobal("uwork", windowUwork());
    renderSettings("data");
    expect(await screen.findByTestId("local-data-cache")).toBeInTheDocument();
    expect(screen.getByTestId("local-data-temporary")).toBeInTheDocument();
    expect(screen.getByTestId("local-data-history_logs")).toBeInTheDocument();
    expect(screen.getByTestId("local-data-account")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "导入旧能力" })).toBeNull();
  });

  it("外观页显示大预览与主题库（基础三卡＋壁纸四卡；字号入口在账户菜单）", async () => {
    vi.stubGlobal("uwork", windowUwork());
    renderSettings("appearance");
    expect(await screen.findByTestId("appearance-hero")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "浅色主题" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "深色主题" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "跟随系统主题" })).toBeInTheDocument();
    for (const name of ["林间晨雾主题", "海边落日主题", "山野清风主题", "暗夜星河主题"]) {
      expect(screen.getByRole("radio", { name })).toBeInTheDocument();
    }
    expect(screen.queryByText("字体大小")).toBeNull();
  });

  it("关于页只有一个主标题，卡片为版本与更新（T15/C8）", async () => {
    vi.stubGlobal("uwork", windowUwork());
    renderSettings("about");
    expect(await screen.findByText(/当前版本/)).toBeInTheDocument();
    expect(screen.getAllByText("关于与更新")).toHaveLength(1);
    expect(screen.getByText("版本与更新")).toBeInTheDocument();
  });

  it("关于页显示更新入口", async () => {
    vi.stubGlobal("uwork", windowUwork());
    renderSettings("about");
    expect(await screen.findByTestId("about-update")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /检查更新/ })).toBeInTheDocument();
  });
});
