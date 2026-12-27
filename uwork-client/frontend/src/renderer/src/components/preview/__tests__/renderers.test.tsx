import { App as AntdApp } from "antd";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExcelPreview, ImagePreview } from "../renderers";

vi.mock("xlsx", () => ({
  read: () => ({ SheetNames: [], Sheets: {} }),
  utils: {},
}));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("预览渲染器边界（client-infra §11.7）", () => {
  it("空工作簿给出无内容出口，不再永久显示正在解析", async () => {
    render(
      <AntdApp>
        <ExcelPreview
          bytes={new Uint8Array([1])}
          filename="empty.xlsx"
          kind="xlsx"
          onText={vi.fn()}
          onError={vi.fn()}
        />
      </AntdApp>,
    );
    expect(await screen.findByText("此表格没有可显示的内容")).toBeInTheDocument();
    expect(screen.queryByText("正在解析表格…")).toBeNull();
  });

  it("图片预览按文件名推断合法 MIME，不传非法 image/*", async () => {
    const blobs: Blob[] = [];
    Object.defineProperty(URL, "createObjectURL", {
      value: vi.fn((blob: Blob) => {
        blobs.push(blob);
        return "blob:preview";
      }),
      configurable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", { value: vi.fn(), configurable: true });
    render(
      <AntdApp>
        <ImagePreview
          bytes={new Uint8Array([1, 2])}
          filename="图片.png"
          mime=""
          kind="image"
          onText={vi.fn()}
          onError={vi.fn()}
        />
      </AntdApp>,
    );
    await waitFor(() => expect(blobs.length).toBeGreaterThan(0));
    expect(blobs[0].type).toBe("image/png");
    expect(blobs[0].type).not.toBe("image/*");
  });
});
