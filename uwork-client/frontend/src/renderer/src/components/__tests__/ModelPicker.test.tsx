import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ModelPicker,
  applySpaceModelPolicy,
  isEmbeddingModel,
  isNonChatModel,
  modelSwitchPresentation,
  resolveComposerModel,
  splitModels,
} from "../ModelPicker";
import type { ModelRow } from "../../api";

const pricingModel = {
  model_id: "p1",
  provider: "deepseek",
  rate_version: 1,
  effective_from: "2026-11-01T00:00:00Z",
  effective_to: null,
  input_uncached_credits_per_mtok: "100",
  cache_read_credits_per_mtok: "10",
  cache_write_credits_per_mtok: "20",
  output_credits_per_mtok: "50",
  thinking_output_credits_per_mtok: null,
  min_charge_credits: "0",
  reference_multiplier: 0.2,
  tiers: [],
  time_bands: [],
};

function stubPricing() {
  vi.stubGlobal("uwork", {
    billing: {
      pricing: () =>
        Promise.resolve({
          status: 200,
          body: {
            rate_version: 1,
            generated_at: "2026-11-01T00:00:00Z",
            models: [pricingModel],
            upcoming: [],
          },
        }),
    },
  });
}

beforeEach(() => {
  stubPricing();
});

const model = (id: string, available = true): ModelRow => ({
  model_id: id,
  model_class: "openai_chat",
  label: id,
  provider: "deepseek",
  icon_url: "https://cloud.test/model-icons/deepseek.svg",
  status: "active",
  context_size: 100000,
  output_size: 10000,
  supports_thinking: false,
  thinking_forced: false,
  is_available: available,
  unavailable_reason: available ? null : "模型下线",
  display_group: null,
  sort_order: 0,
  default_level: "off",
  default_window_tokens: 102400,
  level_map: {},
  price: null,
  slider_bounds: null,
  has_official_card: true,
});

const custom = (id: string): ModelRow => ({
  ...model(id),
  source: "custom",
  provider: "deepseek",
  icon_url: null,
  label: "我的模型",
  credential_id: "cred-1",
  credential_type: "uwork_byok_credential",
  upstream_model: "upstream-model",
});

function wrapper(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Routes>
          <Route path="/" element={ui} />
          <Route path="/settings/models" element={<div>设置模型页</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openPicker() {
  await userEvent.click(screen.getByRole("button", { name: "模型" }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

async function chooseTab(label: string) {
  const tab = screen.getByRole("radio", { name: label }).closest("label");
  if (tab === null) throw new Error(`${label} 分段缺少可见标签`);
  await userEvent.click(tab);
}

describe("ModelPicker", () => {
  it("平台模型触发器与选项展示供应商品牌图标", async () => {
    wrapper(<ModelPicker models={[model("deepseek-chat")]} value="deepseek-chat" onChange={vi.fn()} />);

    const trigger = screen.getByRole("button", { name: "模型" });
    expect(within(trigger).getByAltText("")).toHaveAttribute(
      "src",
      "https://cloud.test/model-icons/deepseek.svg",
    );
    await openPicker();
    const option = screen.getByRole("option", { name: "deepseek-chat" });
    expect(within(option).getByAltText("")).toHaveAttribute(
      "src",
      "https://cloud.test/model-icons/deepseek.svg",
    );
    expect(within(option).getByRole("button", { name: "模型价格与相对消耗参考" })).toBeInTheDocument();
  });

  it("自定义模型按供应商预设展示品牌图标", async () => {
    vi.stubGlobal("uwork", {
      customModels: {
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
    });
    wrapper(<ModelPicker models={[custom("byok:m1")]} value="byok:m1" onChange={vi.fn()} />);
    await openPicker();

    const option = screen.getByRole("option", { name: /我的模型/ });
    expect(within(option).getByAltText("")).toHaveAttribute(
      "src",
      "https://cloud.test/model-icons/deepseek.svg",
    );
  });

  it("默认页列平台模型，自定义页列自定义模型并标免积分", async () => {
    const change = vi.fn();
    wrapper(
      <ModelPicker
        models={[model("p1"), custom("byok:m1"), model("m-b", false)]}
        value="p1"
        onChange={change}
      />,
    );
    await openPicker();
    expect(screen.getByRole("option", { name: "p1" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /我的模型/ })).toBeNull();
    expect(screen.queryByText("m-b")).toBeNull();

    await chooseTab("自定义");
    const option = screen.getByRole("option", { name: /我的模型/ });
    expect(option).toHaveTextContent("不消耗积分");
    expect(within(option).queryByRole("button", { name: "模型价格与相对消耗参考" })).toBeNull();
    await userEvent.click(option);
    expect(change).toHaveBeenCalledTimes(1);
    expect(change).toHaveBeenCalledWith("byok:m1");
  });

  it("上次选择自定义模型时默认打开自定义页", async () => {
    wrapper(<ModelPicker models={[model("p1"), custom("byok:m1")]} value="byok:m1" onChange={vi.fn()} />);
    await openPicker();
    expect(screen.getByRole("radio", { name: "自定义" })).toBeChecked();
    expect(screen.getByRole("option", { name: /我的模型/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "p1" })).toBeNull();
  });

  it("异步恢复自定义模型后打开面板停在自定义页", async () => {
    function Harness() {
      const [value, setValue] = useState("p1");
      return (
        <>
          <button type="button" onClick={() => setValue("byok:m1")}>恢复自定义模型</button>
          <ModelPicker models={[model("p1"), custom("byok:m1")]} value={value} onChange={() => {}} />
        </>
      );
    }
    wrapper(<Harness />);
    await userEvent.click(screen.getByRole("button", { name: "恢复自定义模型" }));
    await openPicker();
    expect(screen.getByRole("radio", { name: "自定义" })).toBeChecked();
  });

  it("组织空间不显示自定义页", async () => {
    wrapper(
      <ModelPicker
        models={[model("p1"), custom("byok:m1")]}
        value="p1"
        onChange={vi.fn()}
        space={{ id: "sp", name: "组织", owner_type: "organization", owner_id: "o1", allowed_model_ids: null }}
      />,
    );
    await openPicker();
    expect(screen.queryByRole("radio", { name: "自定义" })).toBeNull();
    expect(screen.queryByRole("option", { name: /我的模型/ })).toBeNull();
  });

  it("点击模型管理回调上层", async () => {
    const manage = vi.fn();
    wrapper(<ModelPicker models={[model("p1")]} value="p1" onChange={vi.fn()} onManage={manage} />);
    await openPicker();
    await userEvent.click(screen.getByRole("button", { name: "模型管理" }));
    expect(manage).toHaveBeenCalledTimes(1);
  });

  it("自定义页空态提供去添加入口", async () => {
    wrapper(<ModelPicker models={[model("p1")]} value="p1" onChange={vi.fn()} />);
    await openPicker();
    await chooseTab("自定义");
    expect(screen.getByText("还没有自定义模型")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "去添加" }));
    expect(await screen.findByText("设置模型页")).toBeInTheDocument();
  });

  it("加载中、空目录与目录不可达保持禁用态", () => {
    const { unmount } = wrapper(<ModelPicker models={[]} value={null} onChange={vi.fn()} loading />);
    expect(screen.getByRole("button", { name: "模型加载中…" })).toBeDisabled();
    unmount();

    const empty = wrapper(<ModelPicker models={[]} value={null} onChange={vi.fn()} />);
    expect(screen.getByRole("button", { name: "暂无可用模型" })).toHaveAttribute(
      "title",
      "平台尚未配置可用模型",
    );
    empty.unmount();

    wrapper(<ModelPicker models={[]} value={null} onChange={vi.fn()} catalogUnavailable />);
    expect(screen.getByRole("button", { name: "模型目录暂不可达" })).toHaveAttribute(
      "title",
      "模型目录暂不可达，请检查网络后重试",
    );
  });

  it("目录不可达时不展示模型面板", async () => {
    wrapper(<ModelPicker models={[model("p1")]} value="p1" onChange={vi.fn()} catalogUnavailable />);
    expect(screen.getByRole("button", { name: "模型目录暂不可达" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "模型" })).toBeNull();
    expect(screen.queryByText("p1")).toBeNull();
  });

  it("个人空间不套组织策略，组织空间按授权交集", () => {
    const models = [model("m-a"), model("m-b")];
    expect(applySpaceModelPolicy(models, undefined).map((row) => row.model_id)).toEqual(["m-a", "m-b"]);
    expect(applySpaceModelPolicy(models, {
      id: "s1", name: "个人", owner_type: "account", owner_id: "a1",
    }).map((row) => row.model_id)).toEqual(["m-a", "m-b"]);
    const filtered = applySpaceModelPolicy(models, {
      id: "s2", name: "组织", owner_type: "organization", owner_id: "org1",
      allowed_model_ids: ["m-b"],
    });
    expect(filtered[0]).toMatchObject({ model_id: "m-a", is_available: false });
    expect(filtered[0].unavailable_reason).toBe("组织未授权");
    expect(filtered[1].is_available).toBe(true);
  });

  it("组织空间禁用自定义模型，个人空间保持可用", () => {
    const row = custom("byok:m1");
    expect(applySpaceModelPolicy([row], {
      id: "sp", name: "组织", owner_type: "organization", owner_id: "o1", allowed_model_ids: null,
    })[0]).toMatchObject({
      is_available: false,
      unavailable_reason: "组织空间不可用自定义模型",
    });
    expect(applySpaceModelPolicy([row], {
      id: "sp", name: "个人", owner_type: "account",
    })[0].is_available).toBe(true);
  });

  it("默认模型重新校验目录与组织策略，不可用时回落首个可用模型", () => {
    const models = [model("m-a"), model("m-b", false), model("m-c")];
    expect(resolveComposerModel(models, "m-b", undefined)).toBe("m-a");
    expect(resolveComposerModel(models, "m-c", {
      id: "s", name: "组织", owner_type: "organization", owner_id: "org", allowed_model_ids: ["m-a"],
    })).toBe("m-a");
  });

  it("五个切换结果映射四个呈现，冲突不重试", () => {
    expect(modelSwitchPresentation({ status: 200, body: { status: "applied" } }))
      .toMatchObject({ kind: "success" });
    expect(modelSwitchPresentation({ status: 409, body: { status: "conflict" } }))
      .toMatchObject({ kind: "conflict" });
    expect(modelSwitchPresentation({ status: 422, body: { status: "invalid" } }))
      .toMatchObject({ kind: "invalid" });
    expect(modelSwitchPresentation({ status: 404, body: { status: "not_found" } }))
      .toMatchObject({ kind: "error" });
    expect(modelSwitchPresentation({ status: 502, body: { status: "failed" } }))
      .toMatchObject({ kind: "error" });
  });
});

describe("ModelPicker 键盘语义（T12A/A4）", () => {
  it("触发器声明展开状态并支持 Escape 关闭", async () => {
    wrapper(<ModelPicker models={[model("p1")]} value="p1" onChange={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: "模型" });
    expect(trigger).toHaveAttribute("aria-haspopup", "listbox");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    await userEvent.keyboard("{Escape}");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
  });

  it("下拉行显示相对消耗参考，点击价格触发器不触发选中回调", async () => {
    const change = vi.fn();
    wrapper(<ModelPicker models={[model("p1")]} value="p1" onChange={change} />);
    await openPicker();
    const option = screen.getByRole("option", { name: "p1" });
    expect(option.tagName).toBe("DIV");
    expect(option).toHaveAttribute("tabindex", "0");
    expect(option).toHaveAttribute("aria-selected", "true");
    expect(await within(option).findByText("0.2×")).toBeInTheDocument();

    const priceTrigger = within(option).getByRole("button", { name: "模型价格与相对消耗参考" });
    await userEvent.click(priceTrigger);
    expect(change).not.toHaveBeenCalled();
    expect(await screen.findByText("仅供比较，实际按用量计费")).toBeInTheDocument();
    expect(screen.getByText("相对消耗参考")).toBeInTheDocument();
    expect(screen.queryByText(/积分\/百万 token/)).toBeNull();
    expect(screen.queryByText("阶梯价格")).toBeNull();
    expect(screen.getByRole("option", { name: "p1" })).toBeInTheDocument();
  });

  it("选项行可键盘聚焦，方向键移动焦点，Enter 与 Space 选中且 Space 阻止页面滚动", async () => {
    const change = vi.fn();
    wrapper(<ModelPicker models={[model("p1"), model("m-b")]} value="p1" onChange={change} />);
    await openPicker();
    const first = screen.getByRole("option", { name: "p1" });
    const second = screen.getByRole("option", { name: "m-b" });
    first.focus();
    expect(first).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    expect(second).toHaveFocus();
    await userEvent.keyboard("{ArrowUp}");
    expect(first).toHaveFocus();
    expect(fireEvent.keyDown(first, { key: " " })).toBe(false);
    expect(change).toHaveBeenCalledTimes(1);
    expect(change).toHaveBeenLastCalledWith("p1");

    await userEvent.click(screen.getByRole("button", { name: "模型" }));
    const again = await screen.findByRole("option", { name: "m-b" });
    again.focus();
    await userEvent.keyboard("{Enter}");
    expect(change).toHaveBeenLastCalledWith("m-b");
  });
});

describe("聊天模型选择器排除向量模型", () => {
  it("平台 capabilities 含 embedding 与自定义 purpose=embedding 的行都不进入选择器", async () => {
    const embeddingPlatform: ModelRow = { ...model("text-embedding-3-small"), capabilities: ["embedding"] };
    const chatPlatform: ModelRow = { ...model("deepseek-chat"), capabilities: ["text", "thinking"] };
    const chatCustom: ModelRow = { ...custom("byok:chat"), purpose: "chat", capabilities: ["text"] };
    const embeddingCustom: ModelRow = {
      ...custom("byok:emb"),
      label: "本机向量",
      purpose: "embedding",
      capabilities: ["embedding"],
    };
    wrapper(
      <ModelPicker
        models={[embeddingPlatform, chatPlatform, chatCustom, embeddingCustom]}
        value="deepseek-chat"
        onChange={vi.fn()}
      />,
    );
    await openPicker();
    expect(screen.getByRole("option", { name: "deepseek-chat" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "text-embedding-3-small" })).toBeNull();
    await chooseTab("自定义");
    expect(screen.getByRole("option", { name: /我的模型/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /本机向量/ })).toBeNull();
  });

  it("默认模型解析跳过向量模型；capabilities 为 null 的平台行保留为聊天候选", () => {
    const embeddingPlatform: ModelRow = {
      ...model("text-embedding-3-small"),
      capabilities: ["embedding"],
      is_available: true,
    };
    const plain: ModelRow = { ...model("plain-model"), capabilities: null };
    expect(resolveComposerModel([embeddingPlatform, plain], null)).toBe("plain-model");
    expect(resolveComposerModel([embeddingPlatform], null)).toBeNull();
    expect(splitModels([embeddingPlatform, plain]).platform.map((row) => row.model_id)).toEqual([
      "plain-model",
    ]);
    expect(isEmbeddingModel(embeddingPlatform)).toBe(true);
    expect(isEmbeddingModel(plain)).toBe(false);
  });

  it("重排平台模型不进入聊天选择器、默认解析与分组", async () => {
    const rerankPlatform: ModelRow = {
      ...model("qwen3-rerank"),
      capabilities: ["rerank"],
      is_available: true,
    };
    const chatPlatform: ModelRow = {
      ...model("deepseek-chat"),
      capabilities: ["text"],
      is_available: true,
    };
    expect(isNonChatModel(rerankPlatform)).toBe(true);
    expect(isNonChatModel(chatPlatform)).toBe(false);
    expect(resolveComposerModel([rerankPlatform, chatPlatform], null)).toBe("deepseek-chat");
    expect(resolveComposerModel([rerankPlatform], null)).toBeNull();
    expect(splitModels([rerankPlatform, chatPlatform]).platform.map((row) => row.model_id)).toEqual([
      "deepseek-chat",
    ]);

    wrapper(
      <ModelPicker
        models={[rerankPlatform, chatPlatform]}
        value="deepseek-chat"
        onChange={vi.fn()}
      />,
    );
    await openPicker();
    expect(screen.getByRole("option", { name: "deepseek-chat" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "qwen3-rerank" })).toBeNull();
  });
});
