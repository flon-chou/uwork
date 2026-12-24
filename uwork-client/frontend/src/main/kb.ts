/**
 * 本地知识库 IPC 面（阶段 5 M-4「留统筹」收口；US-CLI-75；§8.13 /v1/kb 面）：
 * renderer → preload → main → 内核本地 /v1/kb 端点族（票据通道，形制沿 workspace.ts）。
 * 文件经 b64 载体过 IPC（渲染层 content 文本 → content_b64）；云嵌入告知先于导入
 * （confirmed_disclosure 由渲染层确认后置真）。渲染层零 electron 导入（GUARDRAIL-14）。
 */

import { ipcMain } from "electron";
import { activeAccountId, supervisor } from "./auth";

interface IpcResult {
  status: number;
  body: Record<string, unknown>;
}

/** 内核本地 /v1/kb 调用（票据通道；登录门沿 workspace.ts 形制）。 */
async function kernelKbJson(
  path: string,
  init?: { method?: string; body?: unknown },
): Promise<IpcResult> {
  const accountId = activeAccountId();
  if (accountId === null) return { status: 401, body: { detail: "未登录" } };
  const method =
    init?.body === undefined ? (init?.method ?? "GET") : (init?.method ?? "POST");
  let response: Response;
  try {
    response = await supervisor.request(path, {
      method,
      headers: {
        "content-type": "application/json",
        "x-uwork-kernel-ticket": supervisor.ticket(accountId),
      },
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    return { status: 503, body: { detail: "内核未启动或不可达" } };
  }
  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = { detail: text };
    }
  }
  return { status: response.status, body: parsed };
}

/** 渲染层文件载荷（utf-8 文本）→ 内核 b64 载体。 */
function toB64Files(files: { filename: string; content: string }[]): {
  filename: string;
  content_b64: string;
}[] {
  return files.map((file) => ({
    filename: file.filename,
    content_b64: Buffer.from(file.content, "utf8").toString("base64"),
  }));
}

export function registerKbIpc(): void {
  // 知识库清单（GET /v1/kb；§8.13）
  ipcMain.handle("kb:list", () => kernelKbJson("/v1/kb"));

  // 建库（POST /v1/kb；§8.12）：嵌入模型与维度由内核取账号级向量模型并锁定，请求体只传名称/描述
  ipcMain.handle("kb:create", (_e, payload: { name: string; description?: string }) => {
    if (typeof payload?.name !== "string" || !payload.name.trim()) {
      return Promise.resolve({ status: 422, body: { detail: "建库参数不合法" } });
    }
    const body: { name: string; description?: string } = { name: payload.name };
    if (typeof payload.description === "string" && payload.description !== "") {
      body.description = payload.description;
    }
    return kernelKbJson("/v1/kb", { method: "POST", body });
  });

  // 改名与简介编辑（PATCH /v1/kb/{id}；§8.13，库名允许重复）
  ipcMain.handle(
    "kb:update",
    (_e, payload: { kb_id?: unknown; name?: unknown; description?: unknown }) => {
      const kbId = typeof payload?.kb_id === "string" ? payload.kb_id : "";
      if (!kbId) {
        return Promise.resolve({ status: 422, body: { detail: "缺少知识库标识" } });
      }
      const body: { name?: string; description?: string } = {};
      if (typeof payload.name === "string") body.name = payload.name;
      if (typeof payload.description === "string") body.description = payload.description;
      return kernelKbJson(`/v1/kb/${encodeURIComponent(kbId)}`, {
        method: "PATCH",
        body,
      });
    },
  );

  // 建库可用性只回布尔（不向渲染层透出模型标识、来源、维度与配置版本）
  ipcMain.handle("kb:createReadiness", async () => {
    const result = await kernelKbJson("/v1/model-defaults");
    if (result.status !== 200) return { ready: false };
    const embedding = result.body.embedding_model;
    const ready =
      typeof embedding === "object" &&
      embedding !== null &&
      (embedding as Record<string, unknown>).available === true;
    return { ready };
  });

  // 删除（DELETE /v1/kb/{id}；级联清理，确认随体）
  ipcMain.handle("kb:remove", (_e, kbId: string, confirm: boolean) =>
    kernelKbJson(`/v1/kb/${encodeURIComponent(kbId)}`, {
      method: "DELETE",
      body: { confirm: confirm === true },
    }),
  );

  // 文档清单（GET /v1/kb/{id}/docs；状态机状态与失败原因）
  ipcMain.handle("kb:docs", (_e, kbId: string) =>
    kernelKbJson(`/v1/kb/${encodeURIComponent(kbId)}/docs`),
  );

  // 云嵌入告知（POST /v1/kb/{id}/disclosure；先告知后导入，US-CLI-75）
  ipcMain.handle(
    "kb:disclosure",
    (_e, kbId: string, files: { filename: string }[]) =>
      kernelKbJson(`/v1/kb/${encodeURIComponent(kbId)}/disclosure`, {
        method: "POST",
        body: { files: toB64Files((files ?? []).map((f) => ({ ...f, content: "" }))), confirmed_disclosure: false },
      }),
  );

  // 文档导入（POST /v1/kb/{id}/import；告知确认后置真）
  ipcMain.handle(
    "kb:importDocs",
    (_e, kbId: string, files: { filename: string; content: string }[], confirmed: boolean) =>
      kernelKbJson(`/v1/kb/${encodeURIComponent(kbId)}/import`, {
        method: "POST",
        body: { files: toB64Files(files ?? []), confirmed_disclosure: confirmed === true },
      }),
  );

  // 一键重建索引（POST /v1/kb/{id}/rebuild；停句柄后派生）
  ipcMain.handle("kb:rebuild", (_e, kbId: string, confirm: boolean) =>
    kernelKbJson(`/v1/kb/${encodeURIComponent(kbId)}/rebuild`, {
      method: "POST",
      body: { confirm: confirm === true },
    }),
  );
}
