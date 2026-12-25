/**
 * 连接器授权弹窗（C2-3；§3.10 D12／US-CLI-36）：只展示键名/用途/授权三态与更新时间，
 * 永不回显凭证值；录入/轮换/撤销经主进程 safeStorage（account+device+key_ref 隔离），
 * 目录/日志零明文。缺授权时连接器不装配（CONNECTOR_AUTHORIZATION_MISSING，不静默降级）。
 */

import {App, Button, Flex, Input, Modal, Tag, Typography, theme} from "antd";
import {useEffect, useState} from "react";
import {DangerButton} from "../../components/ui/DangerButton";

export type SecretStatus = "missing" | "configured" | "invalid";

export interface SecretKeyRow {
  key: string;
  name: string;
  description?: string;
  is_required?: boolean;
  is_secret?: boolean;
  key_ref: string;
  target: "env" | "header";
  status: SecretStatus;
  updated_at?: string | null;
}

export interface SecretConnectorRow {
  capability_id: string;
  mcp_type: string;
  injectable: boolean;
  keys: SecretKeyRow[];
}

export const STATUS_LABEL: Record<SecretStatus, string> = {
  missing: "待授权",
  configured: "已授权",
  invalid: "失效",
};

const STATUS_COLOR: Record<SecretStatus, string> = {
  missing: "warning",
  configured: "success",
  invalid: "error",
};

export function statusText(rows: SecretConnectorRow[] | undefined): string | null {
  if (!rows || rows.length === 0) return null;
  const statuses = rows.flatMap(row => row.keys.map(key => key.status));
  if (statuses.some(status => status === "invalid")) return STATUS_LABEL.invalid;
  if (statuses.some(status => status === "missing")) return STATUS_LABEL.missing;
  return statuses.length > 0 ? STATUS_LABEL.configured : null;
}

/** 凭证值不入表单回显（提交后立即清空）；错误经统一脱敏文案（UI-9）。 */
export default function ConnectorAuthorizationModal({
  capabilityId,
  displayName,
  open,
  onClose,
  onChanged,
}: {
  capabilityId: string;
  displayName: string;
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const {token} = theme.useToken();
  const {message} = App.useApp();
  const [rows, setRows] = useState<SecretConnectorRow[]>([]);
  const [loading, setLoading] = useState(false);
  // 声明已成功加载：空行＝行缺失，空键行＝无需凭证；二者不可混同为同一态
  const [resolved, setResolved] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // M6：本机已变更、内核待同步（下次就绪/变更自动补推）
  const [kernelPending, setKernelPending] = useState(false);

  const refresh = async () => {
    setLoading(true);
    try {
      const result = await window.uwork.capabilities.secrets.list(capabilityId);
      if (result.status !== 200) {
        setError(
          result.status === 503
            ? "内核连接器声明面不可用，请稍后重试"
            : "授权状态读取失败，请稍后重试",
        );
        setResolved(false);
        return;
      }
      setRows((result.body.connectors ?? []) as SecretConnectorRow[]);
      setKernelPending(result.body.kernel_sync_pending === true);
      setResolved(true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setError(null);
    setDrafts({});
    setRows([]);
    setResolved(false);
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, capabilityId]);

  const save = async (row: SecretConnectorRow, key: SecretKeyRow) => {
    const value = drafts[key.key_ref] ?? "";
    if (value === "") {
      message.warning("请输入凭证值");
      return;
    }
    setBusy(key.key_ref);
    try {
      const result = await window.uwork.capabilities.secrets.set({
        capability_id: row.capability_id,
        key_ref: key.key_ref,
        value,
      });
      if (result.status !== 200) {
        message.error("授权保存失败，请稍后重试");
        return;
      }
      if (result.body.pushed === false) {
        message.warning("已保存到本机安全存储；内核暂不可用，稍后自动补推");
      } else {
        message.success(`${key.name} 已授权（下一轮生效）`);
      }
      // 零回显：提交后立即清空输入
      setDrafts(previous => ({...previous, [key.key_ref]: ""}));
      await refresh();
      onChanged();
    } catch {
      message.error("保存失败，请稍后重试");
    } finally {
      setBusy(null);
    }
  };

  const revoke = async (row: SecretConnectorRow, key: SecretKeyRow) => {
    setBusy(key.key_ref);
    try {
      const result = await window.uwork.capabilities.secrets.revoke({
        capability_id: row.capability_id,
        key_ref: key.key_ref,
      });
      if (result.status === 409) {
        message.error("凭证存储与当前设备不一致；请重新授权覆盖");
        return;
      }
      if (result.status !== 200) {
        message.error("撤销失败，请稍后重试");
        return;
      }
      if (result.body.pushed === false) {
        // M6：本机已撤销，但内核内存尚未同步——如实提示，待自动补推
        message.warning(`${key.name} 已在本机撤销；内核同步待重试（稍后自动补推）`);
      } else {
        message.success(`${key.name} 已撤销（回到待授权）`);
      }
      await refresh();
      onChanged();
    } catch {
      message.error("撤销失败，请稍后重试");
    } finally {
      setBusy(null);
    }
  };

  const hasKeys = rows.some(row => row.keys.length > 0);
  const missingDeclaration = resolved && rows.length === 0;
  const noCredentials = resolved && rows.length > 0 && !hasKeys;

  return (
    <Modal
      title={`授权 · ${displayName}`}
      open={open}
      onCancel={onClose}
      footer={<Flex justify="end"><Button onClick={onClose}>关闭</Button></Flex>}
      width={640}
      destroyOnHidden
      centered>
      <Typography.Paragraph type="secondary" /* style-dynamic：说明字号 */
        style={{fontSize: token.fontSizeSM}}>
        平台只展示键名、用途、授权状态与更新时间；凭证经系统安全存储，永不回显。
        {!resolved || hasKeys
          ? "未授权时连接器不装配（调用将明确报缺授权，不静默降级）。"
          : ""}
      </Typography.Paragraph>
      {error && <Typography.Paragraph type="danger">{error}</Typography.Paragraph>}
      {loading && !resolved && (
        <Typography.Paragraph type="secondary">正在读取授权状态…</Typography.Paragraph>
      )}
      {missingDeclaration && (
        <Typography.Paragraph type="warning">
          未找到该连接器的凭证声明，请重新安装连接器或稍后重试。
        </Typography.Paragraph>
      )}
      {noCredentials && (
        <Typography.Paragraph type="secondary">
          该连接器无需凭证授权，可直接使用。
        </Typography.Paragraph>
      )}
      {kernelPending && (
        <Typography.Paragraph type="warning" /* style-dynamic：同步提示字号 */
          style={{fontSize: token.fontSizeSM}}>
          本机凭证变更尚未同步到内核（内核暂不可用）；就绪或下次变更时自动补推。
        </Typography.Paragraph>
      )}
      {rows.filter(row => row.keys.length > 0).map(row => (
        <div key={row.capability_id} /* style-dynamic：分组间距 */ style={{marginBottom: token.marginMD}}>
          {!row.injectable && (
            <Typography.Paragraph type="warning" /* style-dynamic：提示字号 */
              style={{fontSize: token.fontSizeSM}}>
              stdio 连接器凭证注入（环境变量）需安全启动间接层，本期不注入；如需可用请改用 http 连接。
            </Typography.Paragraph>
          )}
          {row.keys.map(key => (
            <Flex
              key={key.key_ref}
              align="center"
              gap={token.marginSM}
              wrap
              /* style-dynamic：键行分隔与内边距随 token */
              style={{
                paddingBlock: token.paddingXS,
                borderBottom: `1px solid ${token.colorBorderSecondary}`,
              }}>
              <div /* style-dynamic：键名列弹性宽度 */ style={{minWidth: 200, flex: 1}}>
                <Flex align="center" gap={token.marginXS} wrap>
                  <Typography.Text strong>{key.name}</Typography.Text>
                  <Tag color={STATUS_COLOR[key.status]}>{STATUS_LABEL[key.status]}</Tag>
                  <Typography.Text type="secondary" /* style-dynamic：元信息字号 */
                    style={{fontSize: token.fontSizeSM}}>
                    {key.target === "header" ? "请求头" : "环境变量"}
                    {key.description ? ` · ${key.description}` : ""}
                    {key.updated_at ? ` · 更新于 ${key.updated_at.slice(0, 19).replace("T", " ")}` : ""}
                  </Typography.Text>
                </Flex>
              </div>
              <Input.Password
                aria-label={`凭证值 ${key.name}`}
                placeholder="输入凭证值（保存后不回显）"
                /* style-dynamic：值输入宽度 */
                style={{width: 200}}
                value={drafts[key.key_ref] ?? ""}
                disabled={!row.injectable || busy === key.key_ref}
                onChange={event => setDrafts(previous => ({
                  ...previous, [key.key_ref]: event.target.value}))}
              />
              <Button
                size="small"
                type="primary"
                loading={busy === key.key_ref}
                disabled={!row.injectable}
                onClick={() => void save(row, key)}>
                {key.status === "configured" ? "轮换" : "授权"}
              </Button>
              {key.status !== "missing" && (
                <DangerButton
                  size="small"
                  disabled={busy === key.key_ref}
                  confirmTitle={`撤销 ${key.name} 授权`}
                  confirmDescription="撤销后该连接器回到待授权（下一轮生效），调用将明确报缺授权；凭证值不可恢复。"
                  onConfirm={() => revoke(row, key)}>
                  撤销
                </DangerButton>
              )}
            </Flex>
          ))}
        </div>
      ))}
    </Modal>
  );
}