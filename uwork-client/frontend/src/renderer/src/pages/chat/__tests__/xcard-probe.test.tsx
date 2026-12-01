// Task 14：XCard A2UI v0.9 隔离探针（设计真源 §16、计划 §16 Step 1 红测形状保留）。
// 只验证探针与协议行为：本地 catalog、固定命令、假数据；禁远程 catalog；零网络请求；不进生产消息链。
// 性能口径：1000 命令重放 ≤5s；单次交互 p95 ≤100ms（performance.now 实测，测试内断言）。

import { fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { XAgentCommand_v0_9 } from "@ant-design/x-card";
import {
  PROBE_CATALOG_ID,
  PROBE_SURFACE_ID,
  createSurface,
  deleteSurface,
  probeButton,
  probeColumn,
  probeInitialState,
  probeInput,
  probeText,
  renderProbe,
  updateComponents,
  updateDataModel,
} from "../__probe__/XCardProbe";
import type { ProbeComponentSpec, ProbeResult } from "../__probe__/XCardProbe";

function probeTree(): ProbeComponentSpec[] {
  return [probeColumn("root", ["title"]), probeText("title", { path: "/title" }, "title")];
}

function textEl(probe: ProbeResult, key: string): HTMLElement | null {
  return probe.container.querySelector(`[data-probe="text"][data-probe-key="${key}"]`);
}

function textContent(probe: ProbeResult, key: string): string | null {
  return textEl(probe, key)?.textContent ?? null;
}

function p95(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
}

describe("XCard 探针：隔离与远程 catalog 拒绝", () => {
  it("rejects remote catalog and isolates replayed commands", () => {
    const remote = renderProbe({ catalogUrl: "https://example.invalid/catalog.json" });
    expect(remote.error).toMatch(/remote catalog/i);

    const local = renderProbe({ commands: [createSurface(), createSurface()] });
    expect(local.surfaceCount).toBe(1);
    expect(local.state).toEqual(probeInitialState);
  });

  it("命令内非 local:// catalogId 同样被拒绝且零渲染", () => {
    const probe = renderProbe({
      commands: [createSurface(PROBE_SURFACE_ID, "https://example.invalid/catalog.json")],
    });
    expect(probe.error).toMatch(/remote catalog/i);
    expect(probe.surfaceCount).toBe(0);
    expect(probe.state.surfaces).toEqual({});
  });
});

describe("XCard 探针：命令语义 create/update/data/delete", () => {
  it("create→update→data→delete 全生命周期且 delete 清空内容", async () => {
    const probe = renderProbe({
      commands: [createSurface(), updateComponents("probe", probeTree()), updateDataModel("probe", "/title", "标题一")],
    });
    await probe.flush();
    expect(textContent(probe, "title")).toBe("标题一");
    expect(probe.state.surfaces.probe?.rootPresent).toBe(true);
    expect(probe.state.surfaces.probe?.componentCount).toBe(2);

    await probe.append([deleteSurface("probe")]);
    expect(textEl(probe, "title")).toBeNull();
    expect(probe.surfaceCount).toBe(0);
    expect(probe.state.surfaces.probe).toBeUndefined();
    expect(probe.errors).toHaveLength(0);
    probe.unmount();
  });

  it("delete 后重建 surface 状态干净（无旧数据残留）", async () => {
    const probe = renderProbe({
      commands: [
        createSurface(),
        updateComponents("probe", probeTree()),
        updateDataModel("probe", "/title", "旧值"),
        deleteSurface("probe"),
        createSurface(),
        updateComponents("probe", probeTree()),
        updateDataModel("probe", "/title", "新值"),
      ],
    });
    await probe.flush();
    expect(probe.surfaceCount).toBe(1);
    expect(probe.container.querySelectorAll('[data-probe="text"]')).toHaveLength(1);
    expect(textContent(probe, "title")).toBe("新值");
    expect(probe.container.textContent).not.toContain("旧值");
    expect(probe.errors).toHaveLength(0);
    probe.unmount();
  });

  it("root 缺失：整树不渲染且不崩溃", async () => {
    const probe = renderProbe({
      commands: [
        createSurface(),
        updateComponents("probe", [probeText("orphan", "孤儿文本", "orphan")]),
        updateDataModel("probe", "/x", "1"),
      ],
    });
    await probe.flush();
    expect(probe.container.querySelectorAll("[data-probe]")).toHaveLength(0);
    expect(probe.errors).toHaveLength(0);
    probe.unmount();
  });

  it("扁平邻接表树渲染（children 仅 id 引用）", async () => {
    const probe = renderProbe({
      commands: [
        createSurface(),
        updateComponents("probe", [
          probeColumn("root", ["left", "right"]),
          probeText("left", { path: "/left" }, "left"),
          probeText("right", "右侧字面量", "right"),
        ]),
        updateDataModel("probe", "/left", "左值"),
      ],
    });
    await probe.flush();
    const column = probe.container.querySelector('[data-probe="column"]');
    expect(column).not.toBeNull();
    expect(textContent(probe, "left")).toBe("左值");
    expect(textContent(probe, "right")).toBe("右侧字面量");
    expect(column?.contains(textEl(probe, "left") ?? null)).toBe(true);
    expect(column?.contains(textEl(probe, "right") ?? null)).toBe(true);
    expect(probe.errors).toHaveLength(0);
    probe.unmount();
  });
});

describe("XCard 探针：模板绑定与双向绑定与 action", () => {
  it("路径绑定读取 dataModel 且响应 updateDataModel", async () => {
    const probe = renderProbe({
      commands: [createSurface(), updateComponents("probe", probeTree()), updateDataModel("probe", "/title", "初值")],
    });
    await probe.flush();
    expect(textContent(probe, "title")).toBe("初值");
    await probe.append([updateDataModel("probe", "/title", "改后值")]);
    expect(textContent(probe, "title")).toBe("改后值");
    expect(probe.errors).toHaveLength(0);
    probe.unmount();
  });

  it("双向绑定：输入写回 dataModel 并联动绑定 Text", async () => {
    const probe = renderProbe({
      commands: [
        createSurface(),
        updateComponents("probe", [
          probeColumn("root", ["show", "edit"]),
          probeText("show", { path: "/form/name" }, "show"),
          probeInput("edit", { path: "/form/name" }, "/form/name", "edit", "姓名"),
        ]),
      ],
    });
    await probe.flush();
    const input = probe.container.querySelector('[data-probe-key="edit"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.value).toBe("");
    // user-event 真实键入（仓库既有先例：AddCustomModelModal/WorkspacePicker 测试），确保 React onChange 真实触发
    const user = userEvent.setup();
    await user.type(input, "李四");
    await probe.flush();
    expect(input.value).toBe("李四");
    expect(textContent(probe, "show")).toBe("李四");
    expect(probe.state.surfaces.probe?.dataModel.edit).toBe("李四");
    expect(probe.state.surfaces.probe?.dataModel.show).toBe("李四");
    expect(probe.errors).toHaveLength(0);
    probe.unmount();
  });

  it("action：点击上抛 name/surfaceId 且 context path 解析为实际值", async () => {
    const probe = renderProbe({
      commands: [
        createSurface(),
        updateComponents("probe", [
          probeColumn("root", ["edit", "submit"]),
          probeInput("edit", { path: "/form/name" }, "/form/name", "edit", "姓名"),
          probeButton("submit", "提交", { event: { name: "submit", context: { name: { path: "/form/name", label: "姓名" } } } }),
        ]),
        updateDataModel("probe", "/form/name", "张三"),
      ],
    });
    await probe.flush();
    fireEvent.click(probe.container.querySelector('[data-probe-key="submit"]') as HTMLElement);
    await probe.flush();
    expect(probe.record.actions).toHaveLength(1);
    expect(probe.record.actions[0]?.name).toBe("click");
    expect(probe.record.actions[0]?.surfaceId).toBe("probe");
    expect(probe.record.actions[0]?.context).toEqual({ name: { label: "姓名", value: "张三" } });
    expect(probe.record.clicks).toEqual([{ surfaceId: "probe", button: "submit" }]);
    expect(probe.errors).toHaveLength(0);
    probe.unmount();
  });

  it("实现怪癖记录：以 / 开头的字面量字符串被当路径解析", async () => {
    const probe = renderProbe({
      commands: [
        createSurface(),
        updateComponents("probe", [probeColumn("root", ["lit"]), probeText("lit", "/__no_such_key__", "lit")]),
        updateDataModel("probe", "/real", "真实值"),
      ],
    });
    await probe.flush();
    expect(textContent(probe, "lit")).toBe("");
    expect(probe.container.textContent).not.toContain("/__no_such_key__");
    expect(probe.errors).toHaveLength(0);
    probe.unmount();
  });
});

describe("XCard 探针：渐进渲染与命令次序", () => {
  it("渐进渲染：命令分批追加逐步成形", async () => {
    const probe = renderProbe({ commands: [createSurface(), updateComponents("probe", [probeColumn("root", [])])] });
    await probe.flush();
    expect(probe.container.querySelectorAll('[data-probe="text"]')).toHaveLength(0);

    await probe.append([
      updateComponents("probe", [probeColumn("root", ["t1"]), probeText("t1", { path: "/v" }, "t1")]),
    ]);
    expect(probe.container.querySelectorAll('[data-probe="text"]')).toHaveLength(1);
    expect(textContent(probe, "t1")).toBe("");

    await probe.append([updateDataModel("probe", "/v", "渐进值")]);
    expect(textContent(probe, "t1")).toBe("渐进值");
    expect(probe.errors).toHaveLength(0);
    probe.unmount();
  });

  it("重复命令幂等：同树与同值重放不破坏状态", async () => {
    const probe = renderProbe({
      commands: [createSurface(), updateComponents("probe", probeTree()), updateDataModel("probe", "/title", "重复值")],
    });
    await probe.flush();
    await probe.append([createSurface(), updateComponents("probe", probeTree()), updateDataModel("probe", "/title", "重复值")]);
    expect(probe.surfaceCount).toBe(1);
    expect(probe.container.querySelectorAll('[data-probe="text"]')).toHaveLength(1);
    expect(textContent(probe, "title")).toBe("重复值");
    expect(probe.state).toEqual({
      surfaces: {
        probe: { catalogId: PROBE_CATALOG_ID, componentCount: 2, rootPresent: true, dataModel: { title: "重复值" } },
      },
    });
    expect(probe.errors).toHaveLength(0);
    probe.unmount();
  });

  it("冲突重放：同路径后写胜出（last-wins 记录）", async () => {
    const probe = renderProbe({
      commands: [createSurface(), updateComponents("probe", probeTree()), updateDataModel("probe", "/title", "旧值")],
    });
    await probe.flush();
    expect(textContent(probe, "title")).toBe("旧值");
    await probe.append([updateDataModel("probe", "/title", "新值")]);
    expect(textContent(probe, "title")).toBe("新值");
    await probe.append([updateDataModel("probe", "/title", "新值")]);
    expect(textContent(probe, "title")).toBe("新值");
    expect(probe.errors).toHaveLength(0);
    probe.unmount();
  });

  it("乱序记录：updateDataModel 先于 createSurface 时数据被重置丢失", async () => {
    const probe = renderProbe({
      commands: [
        updateDataModel("probe", "/title", "早到数据"),
        createSurface(),
        updateComponents("probe", probeTree()),
      ],
    });
    await probe.flush();
    expect(textEl(probe, "title")).not.toBeNull();
    expect(textContent(probe, "title")).toBe("");
    expect(probe.state.surfaces.probe?.dataModel.title).toBeNull();
    expect(probe.errors).toHaveLength(0);
    probe.unmount();
  });
});

describe("XCard 探针：非法输入隔离", () => {
  it("非法/缺失版本号命令被静默忽略且不崩溃", async () => {
    const probe = renderProbe({
      commands: [createSurface(), updateComponents("probe", probeTree()), updateDataModel("probe", "/title", "基线")],
    });
    await probe.flush();
    expect(textContent(probe, "title")).toBe("基线");
    const malformed = [
      { version: "v0.10", updateComponents: { surfaceId: "probe", components: probeTree() } },
      { updateComponents: { surfaceId: "probe", components: probeTree() } },
    ] as unknown as XAgentCommand_v0_9[];
    await probe.append(malformed);
    expect(textContent(probe, "title")).toBe("基线");
    expect(probe.container.querySelectorAll('[data-probe="text"]')).toHaveLength(1);
    expect(probe.errors).toHaveLength(0);
    probe.unmount();
  });

  it("未知组件名只跳过自身，不拖垮兄弟节点", async () => {
    const probe = renderProbe({
      commands: [
        createSurface(),
        updateComponents("probe", [
          probeColumn("root", ["ok", "mystery"]),
          probeText("ok", "可见文本", "ok"),
          { id: "mystery", component: "NoSuchWidget", probeKey: "mystery" },
        ]),
      ],
    });
    await probe.flush();
    expect(textContent(probe, "ok")).toBe("可见文本");
    expect(probe.container.querySelector('[data-probe-key="mystery"]')).toBeNull();
    expect(probe.errors).toHaveLength(0);
    probe.unmount();
  });

  it("未注册本地 catalog：零网络请求、不崩溃、已注册组件照常渲染（catalog 为建议性校验）", async () => {
    expect(typeof globalThis.fetch).toBe("function");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const probe = renderProbe({
      commands: [
        createSurface(PROBE_SURFACE_ID, "local://not-registered-probe.json"),
        updateComponents(PROBE_SURFACE_ID, probeTree()),
        updateDataModel(PROBE_SURFACE_ID, "/title", "目录缺失值"),
      ],
    });
    await probe.flush();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(probe.state.surfaces.probe?.catalogId).toBe("local://not-registered-probe.json");
    expect(textContent(probe, "title")).toBe("目录缺失值");
    expect(probe.errors).toHaveLength(0);
    fetchSpy.mockRestore();
    probe.unmount();
  });

  it("未知 surfaceId 的命令被忽略且不影响既有 surface", async () => {
    const probe = renderProbe({
      commands: [
        createSurface(),
        updateComponents("probe", probeTree()),
        updateComponents("ghost", [probeText("g", "幽灵", "g")]),
        updateDataModel("ghost", "/g", "幽灵数据"),
        deleteSurface("ghost"),
        updateDataModel("probe", "/title", "主值"),
      ],
    });
    await probe.flush();
    expect(probe.surfaceCount).toBe(1);
    expect(textContent(probe, "title")).toBe("主值");
    expect(probe.container.textContent).not.toContain("幽灵");
    expect(probe.errors).toHaveLength(0);
    probe.unmount();
  });
});

describe("XCard 探针：JSON Pointer 边界", () => {
  it("超深路径写入与读取不崩溃", async () => {
    const deepPath = `/${Array.from({ length: 2000 }, (_, i) => `k${i}`).join("/")}`;
    const probe = renderProbe({
      commands: [
        createSurface(),
        updateComponents("probe", [probeColumn("root", ["deep"]), probeText("deep", { path: deepPath }, "deep")]),
        updateDataModel("probe", deepPath, "深值"),
      ],
    });
    await probe.flush();
    expect(textContent(probe, "deep")).toBe("深值");
    expect(probe.errors).toHaveLength(0);
    probe.unmount();
  });

  it("异常路径（空串/斜杠连击/~1 转义不展开）不崩溃且读写自洽", async () => {
    const probe = renderProbe({
      commands: [
        createSurface(),
        updateComponents("probe", [
          probeColumn("root", ["a", "b", "c"]),
          probeText("a", { path: "" }, "a"),
          probeText("b", { path: "///" }, "b"),
          probeText("c", { path: "/a~1b" }, "c"),
        ]),
        updateDataModel("probe", "", "空路径值"),
        updateDataModel("probe", "///", "斜杠值"),
        updateDataModel("probe", "/a~1b", "转义键值"),
      ],
    });
    await probe.flush();
    // 怪癖记录：空串路径绑定退化为字面量（isPathValue 要求 / 前缀，{path:""} 解析后与字面量不可区分）
    expect(textContent(probe, "a")).toBe("");
    expect(textContent(probe, "b")).toBe("斜杠值");
    expect(textContent(probe, "c")).toBe("转义键值");
    // RFC 6901 的 ~1 解码（→ /a/b）未实现：写 /a/b 不命中 ~1 键
    await probe.append([updateDataModel("probe", "/a/b", "不应命中转义键")]);
    expect(textContent(probe, "c")).toBe("转义键值");
    expect(probe.errors).toHaveLength(0);
    probe.unmount();
  });

  it("__proto__ 路径只写局部原型链，不污染全局原型", async () => {
    const probe = renderProbe({
      commands: [
        createSurface(),
        updateComponents("probe", [
          probeColumn("root", ["p"]),
          probeText("p", { path: "/__proto__/polluted" }, "p"),
        ]),
        updateDataModel("probe", "/__proto__/polluted", "污染值"),
      ],
    });
    await probe.flush();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect((Object.prototype as Record<string, unknown>).polluted).toBeUndefined();
    expect(textContent(probe, "p")).toBe("污染值");
    expect(probe.errors).toHaveLength(0);
    probe.unmount();
  });
});

describe("XCard 探针：主题、键盘、焦点与读屏", () => {
  it("探针子树零内联颜色（主题不漂移，颜色继承宿主）", async () => {
    const probe = renderProbe({
      commands: [createSurface(), updateComponents("probe", probeTree()), updateDataModel("probe", "/title", "主题")],
    });
    await probe.flush();
    expect(probe.container.querySelectorAll("[style]")).toHaveLength(0);
    const html = probe.container.innerHTML;
    expect(html).not.toMatch(/rgb\(/i);
    expect(html).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    probe.unmount();
  });

  it("键盘可达：Tab 聚焦按钮且 Enter 触发 action", async () => {
    const probe = renderProbe({
      commands: [
        createSurface(),
        updateComponents("probe", [
          probeColumn("root", ["t", "btn"]),
          probeText("t", "键盘", "t"),
          probeButton("btn", "回车触发", { event: { name: "enter" } }),
        ]),
      ],
    });
    await probe.flush();
    const user = userEvent.setup();
    await user.tab();
    const button = probe.container.querySelector('[data-probe="button"]');
    expect(button).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(probe.record.actions).toHaveLength(1);
    expect(probe.record.actions[0]?.surfaceId).toBe("probe");
    expect(probe.errors).toHaveLength(0);
    probe.unmount();
  });

  it("读屏语义：aria-live 提示区、aria-label 与可访问名称", async () => {
    const probe = renderProbe({
      commands: [
        createSurface(),
        updateComponents("probe", [
          probeColumn("root", ["t", "in"]),
          probeText("t", "读屏文本", "t"),
          probeInput("in", { path: "/form/name" }, "/form/name", "in", "姓名输入"),
        ]),
      ],
    });
    await probe.flush();
    expect(probe.container.querySelector('[aria-live="polite"]')).not.toBeNull();
    expect(probe.container.querySelector('input[aria-label="姓名输入"]')).not.toBeNull();
    expect(probe.container.ownerDocument.activeElement).not.toBeNull();
    expect(probe.errors).toHaveLength(0);
    probe.unmount();
  });
});

describe("XCard 探针：性能与稳定", () => {
  it("1000 命令重放 ≤5s 且终值正确、零 React 错误", async () => {
    const replay: XAgentCommand_v0_9[] = [createSurface(), updateComponents("probe", probeTree())];
    for (let i = 0; i < 998; i += 1) {
      replay.push(updateDataModel("probe", "/title", `值${i}`));
    }
    const t0 = performance.now();
    const probe = renderProbe({ commands: replay });
    await probe.flush();
    const elapsed = performance.now() - t0;
    expect(textContent(probe, "title")).toBe("值997");
    expect(elapsed).toBeLessThanOrEqual(5000);
    expect(probe.errors).toHaveLength(0);
    probe.unmount();
  });

  it("单次交互 p95 ≤100ms（20 次点击实测）且零 React 错误", async () => {
    const probe = renderProbe({
      commands: [
        createSurface(),
        updateComponents("probe", [
          probeColumn("root", ["act"]),
          probeButton("act", "点我", { event: { name: "tap", context: { last: { path: "/lastTap" } } } }),
        ]),
      ],
    });
    await probe.flush();
    const button = probe.container.querySelector('[data-probe="button"]');
    expect(button).not.toBeNull();
    const durations: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const t0 = performance.now();
      fireEvent.click(button as HTMLElement);
      await probe.flush();
      durations.push(performance.now() - t0);
    }
    expect(probe.record.actions).toHaveLength(20);
    expect(p95(durations)).toBeLessThanOrEqual(100);
    expect(probe.errors).toHaveLength(0);
    probe.unmount();
  });
});
