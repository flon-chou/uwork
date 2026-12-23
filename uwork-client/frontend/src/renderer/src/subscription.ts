/** 个人订阅快照（US-CLI-73；金额与差价口径一律以服务端订单为准，不在客户端自算）。 */

export interface SubscriptionView {
  id: string;
  status: string;
  plan_snapshot_id: string;
  plan_id: string;
  code: string;
  name: string;
  billing_cycle: string;
  price: number;
  currency: string;
  credits_included: number;
  bonus_credits: number;
  validity_days: number | null;
  seat_count: number | null;
  period_start: string;
  period_end: string;
  auto_renew: boolean;
  revision: number;
}
