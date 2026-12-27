/**
 * 工作空间 IPC 面（阶段 5 T-a02；US-CLI-11/16）：renderer → preload → main →
 * 内核本地 /v1/spaces 端点（§8.13 登记；内核票据绑定活跃账号，§3.2 单运行时）。
 * 渲染层零 electron 导入（GUARDRAIL-14）；IPC 返回体不含凭据。
 */

import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from "electron";
import { activeAccountId, supervisor } from "./auth";

interface IpcResult {
  status: number;
  body: Record<string, unknown>;
}

interface WorkspaceCreateOptions {
  icon?: string;
  color?: string;
  folder?: { real_path: string; confirmed: boolean };
}

interface WorkspaceUpdatePatch {
  name?: string;
  icon?: string;
  color?: string;
}

interface MemoryCreatePayload {
  category: "personal" | "procedure" | "wiki";
  title: string;
  content: string;
  description?: string;
}

interface MemorySavePayload {
  id: string;
  content: string;
  baseMtime: string;
}

async function pickFolder(win: BrowserWindow | null): Promise<{ canceled: boolean; path: string | null }> {
  if (win === null) return { canceled: true, path: null };
  const result = await dialog.showOpenDialog(win, {
    title: "选择工作空间文件夹",
    defaultPath: app.getPath("home"),
    properties: ["openDirectory", "createDirectory"],
  });
  return { canceled: result.canceled, path: result.canceled ? null : (result.filePaths[0] ?? null) };
}

/** 内核本地产品端点调用（票据通道；活跃账号运行时就位后可用）。 */
async function kernelSpaceJson(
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

export function registerWorkspaceIpc(): void {
  // 空间列表（左侧两组数据面：kind 供「按会话/自定义空间」分组，§8.6）
  ipcMain.handle("workspace:list", () => kernelSpaceJson("/v1/spaces"));

  ipcMain.handle("workspace:pickFolder", (event: IpcMainInvokeEvent) =>
    pickFolder(BrowserWindow.fromWebContents(event.sender)),
  );

  // 创建自定义空间；folder 与空间行由内核同事务写入（§8.6）。
  ipcMain.handle(
    "workspace:create",
    (_e, name: string, options: WorkspaceCreateOptions = {}) =>
      kernelSpaceJson("/v1/spaces", { method: "POST", body: { name, ...options } }),
  );

  ipcMain.handle(
    "workspace:update",
    (_e, spaceId: string, patch: WorkspaceUpdatePatch) =>
      kernelSpaceJson(`/v1/spaces/${encodeURIComponent(spaceId)}`, {
        method: "PATCH",
        body: patch,
      }),
  );

  // 默认空间转普通（§8.6 转换行）
  ipcMain.handle("workspace:convertDefault", (_e, spaceId: string) =>
    kernelSpaceJson(`/v1/spaces/${encodeURIComponent(spaceId)}`, {
      method: "PATCH",
      body: { convert_default: true },
    }),
  );

  // 归档（默认空间不可删只可归档，§8.6）
  ipcMain.handle("workspace:archive", (_e, spaceId: string) =>
    kernelSpaceJson(`/v1/spaces/${encodeURIComponent(spaceId)}`, {
      method: "PATCH",
      body: { archived: true },
    }),
  );

  ipcMain.handle("workspace:listArchived", () =>
    kernelSpaceJson("/v1/spaces?archived=true"),
  );

  ipcMain.handle("workspace:restore", (_e, spaceId: string) =>
    kernelSpaceJson(`/v1/spaces/${encodeURIComponent(spaceId)}`, {
      method: "PATCH",
      body: { archived: false },
    }),
  );

  ipcMain.handle("workspace:listArchivedSessions", () =>
    kernelSpaceJson("/v1/sessions/archived"),
  );

  ipcMain.handle("workspace:archiveSession", (_e, sessionId: string) =>
    kernelSpaceJson(`/v1/sessions/${encodeURIComponent(sessionId)}/archive`, {
      method: "POST",
      body: {},
    }),
  );

  ipcMain.handle("workspace:restoreSession", (_e, sessionId: string) =>
    kernelSpaceJson(`/v1/sessions/${encodeURIComponent(sessionId)}/unarchive`, {
      method: "POST",
      body: {},
    }),
  );

  // 永久删除会话（T18；内核 DELETE /v1/sessions/{id}，§8.15）：204 即成功，
  // 不构造 DeleteResult；本地清理 warning 只落审计，不回 renderer 明细。
  ipcMain.handle("workspace:deleteSession", (_e, sessionId: string) =>
    kernelSpaceJson(`/v1/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE" }),
  );

  // 永久删除空间（内核 DELETE /v1/spaces/{id}）：必须携带 {confirm:true}（缺失 422；
  // 组织归属或在途任务拒绝 409；云端核验不可达等可重试失败 503）。同一套 204 口径。
  ipcMain.handle("workspace:deleteSpace", (_e, spaceId: string) =>
    kernelSpaceJson(`/v1/spaces/${encodeURIComponent(spaceId)}`, {
      method: "DELETE",
      body: { confirm: true },
    }),
  );

  // —— T-a03 文件夹绑定域（US-CLI-12/13/15；§8.2/§8.5-L1/§8.13）——

  // 绑定清单（含本机可用性派生位：换机/失效即 available=false）
  ipcMain.handle("workspace:folders", (_e, spaceId: string) =>
    kernelSpaceJson(`/v1/spaces/${encodeURIComponent(spaceId)}/folders`),
  );

  // 绑定本机目录（L1 红线/判重/上限由内核校验；confirmed=网络盘确认）
  ipcMain.handle(
    "workspace:bindFolder",
    (_e, spaceId: string, realPath: string, confirmed: boolean) =>
      kernelSpaceJson(`/v1/spaces/${encodeURIComponent(spaceId)}/folders`, {
        method: "POST",
        body: { real_path: realPath, confirmed },
      }),
  );

  // 设主（每设备一主；二次确认在渲染层，US-CLI-13）
  ipcMain.handle(
    "workspace:setPrimary",
    (_e, spaceId: string, folderId: string) =>
      kernelSpaceJson(
        `/v1/spaces/${encodeURIComponent(spaceId)}/folders/${encodeURIComponent(folderId)}/primary`,
        { method: "POST", body: {} },
      ),
  );

  // 解绑（执行根占用/主文件夹未换主由内核拒；磁盘文件保留）
  ipcMain.handle(
    "workspace:unbind",
    (_e, spaceId: string, folderId: string) =>
      kernelSpaceJson(
        `/v1/spaces/${encodeURIComponent(spaceId)}/folders/${encodeURIComponent(folderId)}`,
        { method: "DELETE" },
      ),
  );

  // —— 知识库绑定（US-CLI-206；§8.13；2026-12-25）：空间↔知识库多对多 ——

  ipcMain.handle("workspace:listKbs", (_e, payload: { space_id?: unknown }) => {
    const spaceId = typeof payload?.space_id === "string" ? payload.space_id : "";
    if (!spaceId) return Promise.resolve({ status: 422, body: { detail: "缺少空间标识" } });
    return kernelSpaceJson(`/v1/spaces/${encodeURIComponent(spaceId)}/kbs`);
  });

  ipcMain.handle(
    "workspace:bindKb",
    (_e, payload: { space_id?: unknown; kb_id?: unknown }) => {
      const spaceId = typeof payload?.space_id === "string" ? payload.space_id : "";
      const kbId = typeof payload?.kb_id === "string" ? payload.kb_id : "";
      if (!spaceId || !kbId) {
        return Promise.resolve({ status: 422, body: { detail: "参数不完整" } });
      }
      return kernelSpaceJson(`/v1/spaces/${encodeURIComponent(spaceId)}/kbs`, {
        method: "POST",
        body: { kb_id: kbId },
      });
    },
  );

  ipcMain.handle(
    "workspace:unbindKb",
    (_e, payload: { space_id?: unknown; kb_id?: unknown }) => {
      const spaceId = typeof payload?.space_id === "string" ? payload.space_id : "";
      const kbId = typeof payload?.kb_id === "string" ? payload.kb_id : "";
      if (!spaceId || !kbId) {
        return Promise.resolve({ status: 422, body: { detail: "参数不完整" } });
      }
      return kernelSpaceJson(`/v1/spaces/${encodeURIComponent(spaceId)}/kbs`, {
        method: "DELETE",
        body: { kb_id: kbId },
      });
    },
  );

  // —— 记忆页与手动 dream 整理（US-CLI-21；§8.7/§8.13）：scope 为记忆作用域 ——

  // 记忆条目清单（四类真实卡片元数据；不暴露记忆库物理路径）
  ipcMain.handle("workspace:memories", (_e, scope: string) =>
    kernelSpaceJson(`/v1/spaces/${encodeURIComponent(scope)}/memories`),
  );

  // 新建记忆条目（写入 digest/<category>/<清洗标题>.md；重名去重不覆盖）
  ipcMain.handle(
    "workspace:createMemory",
    (_e, scope: string, payload: MemoryCreatePayload) =>
      kernelSpaceJson(`/v1/spaces/${encodeURIComponent(scope)}/memories`, {
        method: "POST",
        body: payload,
      }),
  );

  // 记忆条目详情（原文含 frontmatter 与版本标识 mtime）
  ipcMain.handle("workspace:memoryEntry", (_e, scope: string, entryId: string) =>
    kernelSpaceJson(
      `/v1/spaces/${encodeURIComponent(scope)}/memory-entry?id=${encodeURIComponent(entryId)}`,
    ),
  );

  // 保存记忆条目（整文件原文＋基准 mtime；409 冲突）
  ipcMain.handle(
    "workspace:saveMemory",
    (_e, scope: string, payload: MemorySavePayload) =>
      kernelSpaceJson(`/v1/spaces/${encodeURIComponent(scope)}/memory-entry`, {
        method: "PUT",
        body: payload,
      }),
  );

  // 删除记忆条目（daily 笔记先重建天索引再重建检索索引；索引失败只标注不回滚）
  ipcMain.handle("workspace:deleteMemory", (_e, scope: string, entryId: string) =>
    kernelSpaceJson(
      `/v1/spaces/${encodeURIComponent(scope)}/memory-entry?id=${encodeURIComponent(entryId)}`,
      { method: "DELETE" },
    ),
  );

  // 清空默认对话记忆（仅默认对话域；删 daily/digest 卡片与天索引后重建检索索引）
  ipcMain.handle("workspace:clearMemories", (_e, scope: string) =>
    kernelSpaceJson(`/v1/spaces/${encodeURIComponent(scope)}/memories`, {
      method: "DELETE",
    }),
  );

  // 立即整理记忆（manual→官方 auto_dream；计费独立项经既有云端链）
  ipcMain.handle("workspace:dream", (_e, scope: string) =>
    kernelSpaceJson(`/v1/spaces/${encodeURIComponent(scope)}/dream`, {
      method: "POST",
      body: { source: "manual" },
    }),
  );
}
