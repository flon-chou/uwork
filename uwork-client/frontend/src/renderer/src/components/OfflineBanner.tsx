/**
 * 离线提示横幅（T-d09；US-CLI-49）：断网明确提示——积分余额与专家定义需联网校验；
 * 本地已安装的能力仍可查看与管理；账号级启停等变更断网暂存、联网后同步并标注「未同步」
 * （§3.11.1 契约；离线不执行语义＝新调用/同步类操作不可用，管理面只读可见）。
 */

import { Alert } from "antd";
import { useOnline } from "../onlineStore";

export function OfflineBanner() {
  const online = useOnline();
  if (online) return null;
  return (
    <Alert
      data-testid="offline-banner"
      type="warning"
      showIcon
      banner
      message="当前处于离线状态"
      description="积分余额与专家定义需联网校验，暂不可用；本地已安装的能力仍可查看与管理，启停等变更将暂存并标注「未同步」，联网后自动同步。"
    />
  );
}
