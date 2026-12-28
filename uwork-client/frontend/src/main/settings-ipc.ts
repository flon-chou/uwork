/**
 * 设置域 IPC 面（阶段 5 T-d07 外观段＋M-4「留统筹」收口泳道 c 模型偏好段）：
 * - 外观选择（US-CLI-70 主题库，schema v2 selection 值域）：settings.device.json 读写（settings.ts 纯逻辑可测）。
 * - 模型目录：内核本地 GET /v1/models（§8.13；票据＋Bearer 透传取云端覆盖层）。
 * - 模型偏好：云端 GET/PUT /v1/me/model-preferences（§9.10；直连形制沿 billing.ts），
 *   断网回退主进程内最近一次成功快照并带 cached_at 标注（§3.11.1 展示口径）。
 * 本文件只做 electron 挂接；渲染层零 electron 导入。
 */

import { ipcMain, nativeTheme } from "electron";
import { dataRoot } from "./paths";
import { loadDeviceSettings, saveDeviceSettings } from "./settings";
import { activeAccountId, authedJsonDirect, currentBearerToken, supervisor } from "./auth";
import { isAppearanceFontSize, isAppearanceSelection, THEME_BRIGHTNESS } from "../shared/appearance";

export function registerSettingsIpc(): void {
  ipcMain.handle("settings:getAppearance", async (): Promise<{ selection: string; font_size: string }> => {
    const { settings } = loadDeviceSettings(dataRoot());
    return { selection: settings.appearance.selection, font_size: settings.appearance.font_size };
  });

  ipcMain.handle(
    "settings:setAppearance",
    async (_e, selection: string): Promise<{ selection: string; recovered: boolean }> => {
      if (!isAppearanceSelection(selection)) {
        throw new Error(`非法外观选择：${String(selection)}`);
      }
      saveDeviceSettings(dataRoot(), { appearance: { selection } });
      // 运行期切换同步原生明度轴（与启动口径一致）：webview 的 prefers-color-scheme 跟随 themeSource，
      // 不同步会停留在旧明度（切到浅色后 webview 仍按深色解析 → 白字叠浅底不可读）。
      nativeTheme.themeSource = selection === "system" ? "system" : THEME_BRIGHTNESS[selection];
      return { selection, recovered: false };
    },
  );

  // 字体大小（六轮反馈）：与外观选择同载体同机制，仅对话区消费
  ipcMain.handle("settings:getFontSize", async (): Promise<{ font_size: string }> => ({
    font_size: loadDeviceSettings(dataRoot()).settings.appearance.font_size,
  }));

  ipcMain.handle("settings:setFontSize", async (_e, size: string): Promise<{ font_size: string }> => {
    if (!isAppearanceFontSize(size)) {
      throw new Error(`非法字体大小：${String(size)}`);
    }
    saveDeviceSettings(dataRoot(), { appearance: { font_size: size } });
    return { font_size: size };
  });

  // 对话展示偏好（设备级）：执行时是否自动展开当前步骤详情，默认关闭
  ipcMain.handle("settings:getChatDisplay", async (): Promise<{ expand_running_detail: boolean }> => ({
    expand_running_detail: loadDeviceSettings(dataRoot()).settings.chat?.expand_running_detail === true,
  }));

  ipcMain.handle(
    "settings:setChatDisplay",
    async (_e, payload: unknown): Promise<{ expand_running_detail: boolean }> => {
      if (typeof payload !== "object" || payload === null) throw new Error("对话展示设置载荷不合法");
      const value = (payload as Record<string, unknown>).expand_running_detail;
      if (typeof value !== "boolean") throw new Error("执行时展开详情须为布尔值");
      saveDeviceSettings(dataRoot(), { chat: { expand_running_detail: value } });
      return { expand_running_detail: value };
    },
  );

  ipcMain.handle("settings:getSidebarCollapsed", async (): Promise<{ collapsed: boolean }> => ({
    collapsed: loadDeviceSettings(dataRoot()).settings.sidebar?.collapsed === true,
  }));

  ipcMain.handle("settings:setSidebarCollapsed", async (_e, collapsed: boolean): Promise<{ collapsed: boolean }> => {
    if (typeof collapsed !== "boolean") throw new Error("侧栏折叠位须为布尔值");
    saveDeviceSettings(dataRoot(), { sidebar: { collapsed } });
    return { collapsed };
  });

  ipcMain.handle("settings:getLastModel", async (): Promise<{ model_id: string | null }> => {
    const accountId = activeAccountId();
    const mapping = loadDeviceSettings(dataRoot()).settings.composer?.last_model_id ?? {};
    return { model_id: accountId === null ? null : mapping[accountId] ?? null };
  });

  ipcMain.handle("settings:setLastModel", async (_e, modelId: string): Promise<{ ok: boolean }> => {
    const accountId = activeAccountId();
    if (accountId === null || typeof modelId !== "string" || modelId.trim() === "") {
      return { ok: false };
    }
    saveDeviceSettings(dataRoot(), { composer: { last_model_id: { [accountId]: modelId } } });
    return { ok: true };
  });

  // 权限档记忆（2026-12-01 整改轮）：与模型记忆同机制（账号→最近一档，新建会话缺省沿用）
  ipcMain.handle("settings:getLastPermissionMode", async (): Promise<{ permission_mode: string | null }> => {
    const accountId = activeAccountId();
    const mapping = loadDeviceSettings(dataRoot()).settings.composer?.last_permission_mode ?? {};
    return { permission_mode: accountId === null ? null : mapping[accountId] ?? null };
  });

  ipcMain.handle("settings:setLastPermissionMode", async (_e, mode: string): Promise<{ ok: boolean }> => {
    const accountId = activeAccountId();
    if (accountId === null || !["default", "accept_edits", "bypass"].includes(mode)) {
      return { ok: false };
    }
    saveDeviceSettings(dataRoot(), { composer: { last_permission_mode: { [accountId]: mode } } });
    return { ok: true };
  });

}

// —— 泳道 c 模型偏好段（M-4 收口；US-CLI-22/23/24；§8.13/§9.10）——
// 返回形态对齐渲染层自持类型（api.ts）：models＝内核合并视图本体（降级＝
// overlay_available=false＋仅官方卡）；preferences＝带 status 的扁平视图。

/** 偏好最近一次成功快照（主进程内；断网回退用，含缓存时间标注）。 */
let preferenceSnapshot: { pref_version: number; defaults: Record<string, unknown>; overrides: Record<string, unknown>; cached_at: string } | null =
  null;

function rememberSnapshot(view: Record<string, unknown>): void {
  preferenceSnapshot = {
    pref_version: typeof view.pref_version === "number" ? view.pref_version : 0,
    defaults:
      view.defaults !== undefined && typeof view.defaults === "object" && view.defaults !== null
        ? (view.defaults as Record<string, unknown>)
        : {},
    overrides:
      view.overrides !== undefined && typeof view.overrides === "object" && view.overrides !== null
        ? (view.overrides as Record<string, unknown>)
        : {},
    cached_at: new Date().toISOString().replace("T", " ").slice(0, 19),
  };
}

export function registerModelPreferencesIpc(): void {
  // 模型目录（内核 GET /v1/models；Authorization 透传取云端覆盖层，§8.13 T-c03 登记；
  // 内核不可达＝降级空目录＋overlay_available=false，与内核自身降级形态同型）
  ipcMain.handle("settings:models", async () => {
    const accountId = activeAccountId();
    if (accountId === null) return { overlay_available: false, models: [] };
    const token = await currentBearerToken();
    try {
      const response = await supervisor.request("/v1/models", {
        headers: {
          accept: "application/json",
          ...(token === null ? {} : { authorization: `Bearer ${token}` }),
          "x-uwork-kernel-ticket": supervisor.ticket(accountId),
        },
      });
      if (!response.ok) return { overlay_available: false, models: [] };
      const body = (await response.json()) as Record<string, unknown>;
      return {
        overlay_available: body.overlay_available === true,
        models: Array.isArray(body.models) ? body.models : [],
      };
    } catch {
      return { overlay_available: false, models: [] };
    }
  });

  // 偏好读（云端 GET /v1/me/model-preferences；断网回退快照＋cached_at 标注，§3.11.1）
  ipcMain.handle("settings:preferences", async () => {
    const degraded = (status: number): Record<string, unknown> =>
      preferenceSnapshot !== null
        ? { status, ...preferenceSnapshot }
        : { status, pref_version: 0, defaults: {}, overrides: {} };
    if (activeAccountId() === null) return degraded(401);
    let result;
    try {
      result = await authedJsonDirect("/v1/me/model-preferences");
    } catch (err) {
      result = { status: 502, body: { detail: `云端不可达: ${String(err)}` } };
    }
    if (result.status === 200) {
      rememberSnapshot(result.body);
      return { status: 200, ...result.body };
    }
    // 失败不静默假装：带快照则回退展示（cached_at 标注），无快照如实带空态
    return degraded(result.status);
  });

  // 偏好写（云端 PUT /v1/me/model-preferences；全量替换、后写胜出，§9.10）
  ipcMain.handle(
    "settings:savePreferences",
    async (
      _e,
      payload: { defaults: Record<string, unknown>; overrides: Record<string, unknown> },
    ) => {
      if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
      if (
        payload === null ||
        typeof payload !== "object" ||
        typeof payload.defaults !== "object" ||
        typeof payload.overrides !== "object" ||
        payload.defaults === null ||
        payload.overrides === null
      ) {
        return { status: 422, body: { detail: "偏好载荷不合法（须含 defaults/overrides 对象）" } };
      }
      let result;
      try {
        result = await authedJsonDirect("/v1/me/model-preferences", {
          method: "PUT",
          body: payload,
        });
      } catch (err) {
        return { status: 502, body: { detail: `云端不可达: ${String(err)}` } };
      }
      if (result.status === 200) rememberSnapshot(result.body);
      return result;
    },
  );
}
