import { describe, expect, it } from "vitest";
import { parseFolders, parseSpaces } from "../workspaceSpaces";

describe("工作空间共享解析", () => {
  it("空间行保留元数据并过滤无效或归档行", () => {
    const rows = parseSpaces({
      status: 200,
      body: {
        spaces: [
          {
            id: "sp-1", name: "公文整理", kind: "normal", status: "active",
            default_session_id: null, owner_type: "account", owner_id: "acct-1",
            icon: "doc", color: "seal", updated_at: "2026-11-24T09:30:00Z",
          },
          { id: "sp-2", name: "已归档", kind: "normal", status: "archived" },
          { name: "无编号", kind: "normal", status: "active" },
        ],
      },
    });
    expect(rows).toEqual([{
      id: "sp-1", name: "公文整理", kind: "normal", status: "active",
      default_session_id: null, owner_type: "account", owner_id: "acct-1",
      icon: "doc", color: "seal", updated_at: "2026-11-24T09:30:00Z",
    }]);
  });

  it("缺桥或非 200 返回空解析结果，调用方负责显式失败", () => {
    expect(parseSpaces(undefined)).toEqual([]);
    expect(parseSpaces({ status: 503, body: { detail: "内核不可达" } })).toEqual([]);
  });

  it("文件夹行保留主文件夹与本机可用性", () => {
    expect(parseFolders({
      status: 200,
      body: {
        folders: [
          { id: "f1", real_path: "/Users/u/公文", is_primary: true, available: false },
          { id: "f2", real_path: "/Users/u/附件", mode: "read", alias: "附件" },
        ],
      },
    })).toEqual([
      { id: "f1", real_path: "/Users/u/公文", alias: null, mode: "readwrite", is_primary: true, available: false },
      { id: "f2", real_path: "/Users/u/附件", alias: "附件", mode: "read", is_primary: false, available: true },
    ]);
  });
});
