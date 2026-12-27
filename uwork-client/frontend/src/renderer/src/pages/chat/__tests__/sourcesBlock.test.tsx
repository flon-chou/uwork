import { App as AntdApp } from "antd";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SourcesBlockView } from "../blocks/SourcesBlock";

const HITS = [
  {
    kb_id: "kb-1", kb_name: "甲库", document_id: "doc-1", filename: "通知.md",
    chunk_index: 0, total_chunks: 2, score: 0.9, snippet: "命中片段一",
  },
  {
    kb_id: "kb-2", kb_name: "乙库", document_id: "doc-2", filename: "批复.md",
    chunk_index: 1, total_chunks: 1, score: 0.7, snippet: "命中片段二",
  },
];

afterEach(() => vi.unstubAllGlobals());

describe("SourcesBlockView（US-CLI-76/207）", () => {
  it("展示库名、文档名与片段，点击来源用统一预览打开", async () => {
    const kb = {
      previewDoc: vi.fn(async () => ({
        url: "uwork-preview://kb/kb-1/doc-1?session=s1",
        expires_at: "2030-01-01T00:00:00Z",
      })),
      docText: vi.fn(async () => ({ status: 200, body: { text: "全文" } })),
      download: vi.fn(async () => ({ saved: true, path: "/tmp/a", canceled: false })),
      openDocExternally: vi.fn(async () => ({ status: 200, body: { ok: true } })),
    };
    vi.stubGlobal("uwork", { kb });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new TextEncoder().encode("全文内容"), { status: 200 })));

    render(
      <AntdApp>
        <SourcesBlockView hits={HITS} />
      </AntdApp>,
    );
    expect(screen.getByRole("list", { name: "检索来源" })).toBeInTheDocument();
    expect(screen.getByText("甲库")).toBeInTheDocument();
    expect(screen.getByText("通知.md")).toBeInTheDocument();
    expect(screen.getByText("命中片段一")).toBeInTheDocument();

    const buttons = screen.getAllByRole("listitem");
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0]);
    await waitFor(() => expect(kb.previewDoc).toHaveBeenCalledWith({ kb_id: "kb-1", doc_id: "doc-1" }));
    expect(await screen.findByText("甲库 · 通知.md")).toBeInTheDocument();
    expect(await screen.findByText("全文内容")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "用系统应用打开" })).toBeInTheDocument();
  });

  it("预览加载失败显示统一预览错误态，重试重新签发预览会话", async () => {
    let issued = 0;
    const kb = {
      previewDoc: vi.fn(async () => {
        issued += 1;
        return {
          url: `uwork-preview://kb/kb-1/doc-1?session=s${issued}`,
          expires_at: "2030-01-01T00:00:00Z",
        };
      }),
      docText: vi.fn(async () => ({ status: 200, body: { text: "全文" } })),
      download: vi.fn(),
      openDocExternally: vi.fn(),
    };
    vi.stubGlobal("uwork", { kb });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("session=s1")) return new Response("expired", { status: 404 });
      return new Response(new TextEncoder().encode("重试后正文"), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(
      <AntdApp>
        <SourcesBlockView hits={HITS} />
      </AntdApp>,
    );
    fireEvent.click(screen.getAllByRole("listitem")[0]);
    expect(await screen.findByText("读取失败，请稍后重试")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /重\s*试/ }));
    await waitFor(() => expect(kb.previewDoc).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("重试后正文")).toBeInTheDocument();
  });
});
