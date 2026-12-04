// 工作区文件面板（附件整改 W 泳道）：树渲染/懒加载/筛选/点击登记回调/空态错误态。

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceFilesPanel } from "../WorkspaceFilesPanel";
import type { SpaceFileEntry, SpaceFilesBridge } from "../WorkspaceFilesPanel";

const ROOT_ENTRIES: SpaceFileEntry[] = [
  { name: "材料", rel_path: "材料", is_dir: true, size: 0, mime: "" },
  { name: "报告.txt", rel_path: "报告.txt", is_dir: false, size: 12, mime: "text/plain" },
];

const NESTED_ENTRIES: SpaceFileEntry[] = [
  { name: "子文件.txt", rel_path: "材料/子文件.txt", is_dir: false, size: 3, mime: "text/plain" },
];

function makeBridge(overrides: Partial<SpaceFilesBridge> = {}): SpaceFilesBridge {
  return {
    listSpaceFiles: vi.fn().mockImplementation(async (_spaceId: string, relPath: string) => ({
      status: 200,
      body: { path: relPath, entries: relPath === "" ? ROOT_ENTRIES : NESTED_ENTRIES },
    })),
    openSpaceFile: vi.fn().mockResolvedValue({
      status: 200,
      body: {
        attachment: {
          attachment_id: "att-1",
          name: "报告.txt",
          size: 12,
          mime: "text/plain",
          status: "ready",
        },
      },
    }),
    ...overrides,
  };
}

describe("WorkspaceFilesPanel", () => {
  it("渲染根层目录树（目录与文件）", async () => {
    const bridge = makeBridge();
    render(<WorkspaceFilesPanel spaceId="space-1" bridge={bridge} onOpenAttachment={vi.fn()} />);
    expect(await screen.findByText("材料")).toBeInTheDocument();
    expect(screen.getByText("报告.txt")).toBeInTheDocument();
    expect(bridge.listSpaceFiles).toHaveBeenCalledWith("space-1", "");
  });

  it("展开目录按需加载下一层", async () => {
    const bridge = makeBridge();
    const { container } = render(
      <WorkspaceFilesPanel spaceId="space-1" bridge={bridge} onOpenAttachment={vi.fn()} />,
    );
    await screen.findByText("材料");
    const switcher = container.querySelector(".ant-tree-switcher");
    expect(switcher).not.toBeNull();
    fireEvent.click(switcher as Element);
    expect(await screen.findByText("子文件.txt")).toBeInTheDocument();
    expect(bridge.listSpaceFiles).toHaveBeenCalledWith("space-1", "材料");
  });

  it("筛选输入只保留命中条目", async () => {
    const bridge = makeBridge();
    render(<WorkspaceFilesPanel spaceId="space-1" bridge={bridge} onOpenAttachment={vi.fn()} />);
    await screen.findByText("材料");
    fireEvent.change(screen.getByPlaceholderText("筛选文件…"), { target: { value: "报告" } });
    await waitFor(() => expect(screen.queryByText("材料")).not.toBeInTheDocument());
    expect(screen.getByText("报告.txt")).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText("筛选文件…"), { target: { value: "无此文件" } });
    expect(await screen.findByText("无匹配项")).toBeInTheDocument();
  });

  it("点击文件经桥登记并回调附件视图", async () => {
    const bridge = makeBridge();
    const onOpenAttachment = vi.fn();
    render(
      <WorkspaceFilesPanel spaceId="space-1" bridge={bridge} onOpenAttachment={onOpenAttachment} />,
    );
    fireEvent.click(await screen.findByText("报告.txt"));
    await waitFor(() => expect(bridge.openSpaceFile).toHaveBeenCalledWith("space-1", "报告.txt"));
    await waitFor(() =>
      expect(onOpenAttachment).toHaveBeenCalledWith(
        expect.objectContaining({ attachment_id: "att-1", name: "报告.txt", status: "ready" }),
      ),
    );
    // 目录节点不触发登记
    expect(bridge.openSpaceFile).toHaveBeenCalledTimes(1);
  });

  it("登记失败显式错误态且不回调", async () => {
    const bridge = makeBridge({
      openSpaceFile: vi.fn().mockResolvedValue({
        status: 422,
        body: { detail: { code: "SPACE_FILE_OUT_OF_SCOPE", message: "路径命中硬拒清单" } },
      }),
    });
    const onOpenAttachment = vi.fn();
    render(
      <WorkspaceFilesPanel spaceId="space-1" bridge={bridge} onOpenAttachment={onOpenAttachment} />,
    );
    fireEvent.click(await screen.findByText("报告.txt"));
    expect(await screen.findByText("路径命中硬拒清单")).toBeInTheDocument();
    expect(onOpenAttachment).not.toHaveBeenCalled();
  });

  it("根清单失败显示错误并可重试", async () => {
    const listSpaceFiles = vi
      .fn()
      .mockResolvedValueOnce({ status: 500, body: { detail: "内核未启动或不可达" } })
      .mockResolvedValueOnce({ status: 200, body: { path: "", entries: ROOT_ENTRIES } });
    const bridge = makeBridge({ listSpaceFiles });
    render(<WorkspaceFilesPanel spaceId="space-1" bridge={bridge} onOpenAttachment={vi.fn()} />);
    expect(await screen.findByText("内核未启动或不可达")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /重\s*试/ }));
    expect(await screen.findByText("报告.txt")).toBeInTheDocument();
  });

  it("空目录与未选择空间显式空态", async () => {
    const bridge = makeBridge({
      listSpaceFiles: vi.fn().mockResolvedValue({ status: 200, body: { path: "", entries: [] } }),
    });
    const { rerender } = render(
      <WorkspaceFilesPanel spaceId="space-1" bridge={bridge} onOpenAttachment={vi.fn()} />,
    );
    expect(await screen.findByText("空间内暂无文件")).toBeInTheDocument();
    rerender(<WorkspaceFilesPanel spaceId={null} bridge={bridge} onOpenAttachment={vi.fn()} />);
    expect(await screen.findByText("未选择空间")).toBeInTheDocument();
  });
});