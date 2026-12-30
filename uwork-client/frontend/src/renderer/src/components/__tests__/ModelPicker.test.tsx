import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ModelPicker,
  applySpaceModelPolicy,
  hiddenModelIdsOf,
  isChatModel,
  modelSwitchPresentation,
  resolveComposerModel,
  splitModels,
} from "../ModelPicker";
import type { ModelRow } from "../../api";
import { SHORTCUT_EVENT, isCommandAvailable } from "../../shortcuts";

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
  model_purpose: "chat",
  billing_profile: "chat_token",
});

const custom = (id: string): ModelRow => ({
  ...model(id),
  source: "custom",
  purpose: "chat",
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

  it("提供 defaultOptionLabel 时回显并可回选账号默认模型", async () => {
    function Harness() {
      const [value, setValue] = useState("");
      return (
        <ModelPicker
          models={[model("p1")]}
          value={value}
          onChange={setValue}
          defaultOptionLabel="账号默认模型"
        />
      );
    }
    wrapper(<Harness />);
    const trigger = screen.getByRole("button", { name: "模型" });
    expect(trigger).toHaveTextContent("账号默认模型");
    await openPicker();
    expect(screen.getByRole("option", { name: "账号默认模型" })).toHaveAttribute("aria-selected", "true");
    await userEvent.click(screen.getByRole("option", { name: "p1" }));
    expect(trigger).toHaveTextContent("p1");
    await openPicker();
    await userEvent.click(screen.getByRole("option", { name: "账号默认模型" }));
    expect(trigger).toHaveTextContent("账号默认模型");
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

  it("显示状态关闭的模型不出现在下拉列表，当前模型触发器仍回显", async () => {
    wrapper(
      <ModelPicker
        models={[model("p1"), model("p2")]}
        value="p2"
        onChange={vi.fn()}
        hiddenModelIds={new Set(["p2"])}
      />,
    );
    expect(screen.getByRole("button", { name: "模型" })).toHaveTextContent("p2");
    await openPicker();
    expect(screen.getByRole("option", { name: "p1" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "p2" })).toBeNull();
  });

  it("全部模型隐藏时仍可打开面板进入模型管理", async () => {
    const manage = vi.fn();
    wrapper(
      <ModelPicker
        models={[model("p1")]}
        value={null}
        onChange={vi.fn()}
        hiddenModelIds={new Set(["p1"])}
        onManage={manage}
      />,
    );
    await openPicker();
    expect(screen.getByText("暂无可用模型")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "模型管理" }));
    expect(manage).toHaveBeenCalledTimes(1);
  });

  it("隐藏模型集合只取显式关闭显示的覆盖项", () => {
    expect([...hiddenModelIdsOf({
      hidden: { display: false },
      shown: { display: true },
      untouched: { thinking: false },
    })]).toEqual(["hidden"]);
    expect(hiddenModelIdsOf(undefined).size).toBe(0);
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

  it("PreModelSwitch 钩子拒绝时展示服务端原因", () => {
    expect(modelSwitchPresentation({
      status: 403,
      body: { status: "denied", message: "hooks 拒绝切换模型：禁止切换" },
    })).toEqual({ kind: "error", message: "hooks 拒绝切换模型：禁止切换" });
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

describe("聊天模型选择器按 model_purpose 排除非对话模型", () => {
  it("平台 embedding/rerank/unknown 与自定义 purpose=embedding 的行都不进入选择器", async () => {
    const embeddingPlatform: ModelRow = { ...model("text-embedding-3-small"), model_purpose: "embedding" };
    const rerankPlatform: ModelRow = { ...model("qwen3-rerank"), model_purpose: "rerank" };
    const unknownPlatform: ModelRow = { ...model("unknown-model"), model_purpose: "unknown" };
    const chatPlatform: ModelRow = { ...model("deepseek-chat") };
    const chatCustom: ModelRow = { ...custom("byok:chat"), purpose: "chat" };
    const embeddingCustom: ModelRow = {
      ...custom("byok:emb"),
      label: "本机向量",
      purpose: "embedding",
    };
    wrapper(
      <ModelPicker
        models={[embeddingPlatform, rerankPlatform, unknownPlatform, chatPlatform, chatCustom, embeddingCustom]}
        value="deepseek-chat"
        onChange={vi.fn()}
      />,
    );
    await openPicker();
    expect(screen.getByRole("option", { name: "deepseek-chat" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "text-embedding-3-small" })).toBeNull();
    expect(screen.queryByRole("option", { name: "qwen3-rerank" })).toBeNull();
    expect(screen.queryByRole("option", { name: "unknown-model" })).toBeNull();
    await chooseTab("自定义");
    expect(screen.getByRole("option", { name: /我的模型/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /本机向量/ })).toBeNull();
  });

  it("默认模型解析与列表只保留 purpose=chat；未知用途 fail-closed", () => {
    const embeddingPlatform: ModelRow = { ...model("text-embedding-3-small"), model_purpose: "embedding" };
    const rerankPlatform: ModelRow = { ...model("qwen3-rerank"), model_purpose: "rerank" };
    const unknownPlatform: ModelRow = { ...model("mystery"), model_purpose: "unknown" };
    const plain: ModelRow = { ...model("plain-model") };
    expect(resolveComposerModel([embeddingPlatform, plain, rerankPlatform, unknownPlatform], null)).toBe("plain-model");
    expect(resolveComposerModel([embeddingPlatform, rerankPlatform, unknownPlatform], null)).toBeNull();
    expect(splitModels([embeddingPlatform, plain, rerankPlatform, unknownPlatform]).platform.map((row) => row.model_id)).toEqual([
      "plain-model",
    ]);
    expect(isChatModel(plain)).toBe(true);
    expect(isChatModel(embeddingPlatform)).toBe(false);
    expect(isChatModel(rerankPlatform)).toBe(false);
    expect(isChatModel(unknownPlatform)).toBe(false);
  });
});

describe("切换模型快捷键（model.picker）", () => {
  it("收到命令后打开模型面板并聚焦当前模型项", async () => {
    wrapper(<ModelPicker models={[model("p1"), model("p2")]} value="p2" onChange={vi.fn()} />);
    await screen.findByRole("button", { name: "模型" });
    expect(isCommandAvailable("model.picker")).toBe(true);
    act(() => {
      window.dispatchEvent(new CustomEvent(SHORTCUT_EVENT, { detail: "model.picker" }));
    });
    expect(await screen.findByRole("dialog", { name: "选择模型" })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("option", { name: "p2" })).toHaveFocus());
  });

  it("禁用时命令不可执行", async () => {
    wrapper(<ModelPicker models={[model("p1")]} value="p1" disabled onChange={vi.fn()} />);
    await screen.findByRole("button", { name: "模型" });
    expect(isCommandAvailable("model.picker")).toBe(false);
  });
});
