/**
 * 个人计费面 IPC（阶段 5 T-d03；§5.9 个人计费面端点）：renderer → preload → main → 云端。
 * 形制沿 org.ts（P-R3 直连 serverOrigin，不经内核；Bearer 经主进程统一续期）。
 * 渲染层零 electron 导入（GUARDRAIL-14）；IPC 返回体不含凭据。
 */

import { ipcMain } from "electron";
import { activeAccountId, anonJsonDirect, authedJsonDirect } from "./auth";

interface IpcResult {
  status: number;
  body: Record<string, unknown>;
}

export function registerBillingIpc(): void {
  // 余额＋有效批次摘要（US-CLI-43/44 余额卡数据源；GET /api/v1/me/balance 只读）
  ipcMain.handle("billing:balance", async (): Promise<IpcResult> => {
    if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
    return authedJsonDirect("/v1/me/balance");
  });

  // 公开定价（T-d05；GET /api/v1/pricing 免登录只读，含 upcoming 公告半边；三处展示同源）
  ipcMain.handle("billing:pricing", async (): Promise<IpcResult> =>
    anonJsonDirect("/v1/pricing"),
  );

  // 公开套餐卡（T-d01；GET /api/v1/public/plans 免登录——游客可浏览；audience=personal）
  ipcMain.handle("billing:plans", async (): Promise<IpcResult> =>
    anonJsonDirect("/v1/public/plans?audience=personal"),
  );

  // 个人下单（T-d01；POST /api/v1/orders 受理 audience=personal——本人主体；Q-1 登记）
  ipcMain.handle(
    "billing:createOrder",
    async (_e, body: { plan_version_id: string; channel?: string; seats?: number }): Promise<IpcResult> => {
      if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
      return authedJsonDirect("/v1/orders", { method: "POST", body });
    },
  );

  // 订单状态轮询（T-d01；GET /api/v1/orders/{id}——下单账号本人）
  ipcMain.handle(
    "billing:getOrder",
    async (_e, orderId: string): Promise<IpcResult> => {
      if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
      return authedJsonDirect(`/v1/orders/${encodeURIComponent(orderId)}`);
    },
  );

  // 个人订阅卡（T-d02；GET /api/v1/me/subscription；空态 404 SUBSCRIPTION_NOT_FOUND 透传）
  ipcMain.handle("billing:subscription", async (): Promise<IpcResult> => {
    if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
    return authedJsonDirect("/v1/me/subscription");
  });

  // 自动续费开关（T-d02；PATCH /api/v1/me/subscription/auto-renew 即时落库）
  ipcMain.handle(
    "billing:setAutoRenew",
    async (_e, enabled: boolean): Promise<IpcResult> => {
      if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
      return authedJsonDirect("/v1/me/subscription/auto-renew", {
        method: "PATCH",
        body: { enabled },
      });
    },
  );

  // 退订（T-d02；POST /api/v1/me/subscription/cancel＝权益保留至 period_end）
  ipcMain.handle("billing:cancelSubscription", async (): Promise<IpcResult> => {
    if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
    return authedJsonDirect("/v1/me/subscription/cancel", { method: "POST", body: {} });
  });

  // 消费明细（T-d04；GET /api/v1/me/ledger 流水分页——US-CLI-43⑨ 明细页数据源）
  ipcMain.handle(
    "billing:ledger",
    async (_e, page = 0, size = 20): Promise<IpcResult> => {
      if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
      return authedJsonDirect(`/v1/me/ledger?page=${page}&size=${size}`);
    },
  );
}
