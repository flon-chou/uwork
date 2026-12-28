/** 监控来源地址白名单（2026-12-28）：保留可打开的普通查询/片段，敏感查询词与非 http(s) 不出。 */
import { describe, expect, it } from "vitest";
import { projectMonitorRound, safeSourceUrl } from "../chat-monitor-projection";

describe("监控来源地址白名单", () => {
  it("保留可打开的 http/https 地址（含普通查询串与片段）", () => {
    expect(safeSourceUrl("https://wttr.in/Guangzhou?lang=zh")).toBe("https://wttr.in/Guangzhou?lang=zh");
    expect(safeSourceUrl("https://example.com/doc#section")).toBe("https://example.com/doc#section");
  });

  it("拒绝凭据、敏感查询词与非 http(s)", () => {
    expect(safeSourceUrl("https://user:pass@example.com/a")).toBeUndefined();
    expect(safeSourceUrl("https://example.com/a?token=1")).toBeUndefined();
    expect(safeSourceUrl("https://example.com/a?api_key=secret")).toBeUndefined();
    expect(safeSourceUrl("javascript:alert(1)")).toBeUndefined();
  });

  it("轮投影保留网页来源打开地址；敏感地址只留标题", () => {
    const round = projectMonitorRound({
      session_id: "s-1", reply_id: "r-1", local_version: 1, run_state: "terminal",
      monitor: {
        schema_version: 1, capability_references: [], capabilities: [], coverage: [],
        resources: [
          {
            resource_id: "source_a", role: "source", origin: "web_fetch", entry_kind: "website",
            title: "wttr.in — Weather Report", url: "https://wttr.in/Guangzhou?lang=zh", evidence: [],
          },
          {
            resource_id: "source_b", role: "source", origin: "web_fetch", entry_kind: "website",
            title: "敏感链接", url: "https://example.com/?token=1", evidence: [],
          },
        ],
      },
    });
    expect(round?.monitor?.resources[0].url).toBe("https://wttr.in/Guangzhou?lang=zh");
    expect(round?.monitor?.resources[1].url).toBeUndefined();
  });
});
