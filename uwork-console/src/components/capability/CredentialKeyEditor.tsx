// 连接器凭证键元数据编辑（§3.17 D9 / console-ui §7.4「认证声明」）：只收键名与元数据，
// 零凭证值（平台不收集、不存储、不回显）；none/bearer/custom-header 三态校验与 C1 服务端同口径。

import {DeleteOutlined, PlusOutlined} from '@ant-design/icons';
import {Button, Checkbox, Flex, Input, theme} from 'antd';
import {CONTROLS} from '@/theme/controls';

/** 凭证键落点：stdio 环境变量 / http 请求头。 */
export type CredentialTarget = 'env' | 'header';

/** 认证方式（oauth2 预留置灰，本期不提供）。 */
export type AuthType = 'none' | 'bearer' | 'custom-header';

export interface CredentialKeyDraft {
  /** 凭证键（key_ref 末段；^[A-Z][A-Z0-9_]{0,63}$）。 */
  key: string;
  /** env 名 / header 名（env 缺省同 key；bearer 固定 Authorization）。 */
  name: string;
  /** 值前缀（CRED2/B2：http 声明可配，如 "Token "；bearer 由服务端强制 "Bearer "）。 */
  prefix?: string;
  description: string;
  isRequired: boolean;
  isSecret: boolean;
}

export const CREDENTIAL_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
const HEADER_NAME_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/;

export function emptyCredentialKey(): CredentialKeyDraft {
  return {key: '', name: '', prefix: '', description: '', isRequired: true, isSecret: true};
}

/** 键集校验（返回错误文案；null＝通过）。与 C1 服务端约束同口径。 */
export function validateCredentialKeys(
  keys: CredentialKeyDraft[],
  target: CredentialTarget,
  authType: AuthType,
): string | null {
  const seen = new Set<string>();
  const seenHeaderNames = new Set<string>();
  for (const item of keys) {
    const key = item.key.trim();
    if (!CREDENTIAL_KEY_PATTERN.test(key)) {
      return `凭证键命名非法（须 ^[A-Z][A-Z0-9_]{0,63}$）：${key || '（空）'}`;
    }
    if (seen.has(key)) {
      return `凭证键重复：${key}`;
    }
    seen.add(key);
    if (target === 'header' && authType === 'custom-header') {
      const name = item.name.trim() || key;
      if (!HEADER_NAME_PATTERN.test(name)) {
        return `请求头名非法：${name}`;
      }
      if (/[\r\n]/.test(item.prefix ?? '')) {
        return `前缀含非法换行：${name}`;
      }
      // m3：HTTP header 名大小写不敏感——重复名会静默覆盖 key_ref，须显式拒绝
      const normalized = name.toLowerCase();
      if (seenHeaderNames.has(normalized)) {
        return `请求头名重复（大小写不敏感）：${name}`;
      }
      seenHeaderNames.add(normalized);
    }
  }
  if (target === 'header') {
    if (authType === 'none' && keys.length > 0) {
      return '无认证模式不得声明请求头凭证键';
    }
    if (authType === 'bearer' && keys.length !== 1) {
      return 'Bearer 须且仅声明一个凭证键';
    }
    if (authType === 'custom-header' && keys.length === 0) {
      return '自定义请求头须至少声明一个凭证键';
    }
  }
  return null;
}

/** 归一后的键元数据（name 按落点/认证方式落定；只含键名与用途）。 */
export function toCredentialKeys(
  keys: CredentialKeyDraft[],
  target: CredentialTarget,
  authType: AuthType,
): Array<{
  key: string;
  name: string;
  prefix?: string;
  description: string;
  isRequired: boolean;
  isSecret: boolean;
}> {
  return keys
    .filter(item => item.key.trim())
    .map(item => {
      const key = item.key.trim();
      let name = key;
      if (target === 'header' && authType === 'bearer') {
        name = 'Authorization';
      } else if (target === 'header' && item.name.trim()) {
        name = item.name.trim();
      }
      // 前缀保留尾部空格（如 "Token "）——trim 会破坏前缀语义；空前缀不落字段
      const prefix = target === 'header' ? (item.prefix ?? '') : '';
      return {
        key,
        name,
        ...(prefix ? {prefix} : {}),
        description: item.description.trim(),
        isRequired: item.isRequired,
        isSecret: item.isSecret,
      };
    });
}

/** name→key_ref 映射（§3.10；connector.json 与服务端生成同锚）。 */
export function toKeyRefMap(
  capabilityId: string,
  keys: CredentialKeyDraft[],
  target: CredentialTarget,
  authType: AuthType,
): Record<string, string> {
  const refs: Record<string, string> = {};
  for (const item of toCredentialKeys(keys, target, authType)) {
    refs[item.name] = `uwork:connector:${capabilityId}:${item.key}`;
  }
  return refs;
}

/** 凭证键元数据编辑器（行内增删；bearer 不展示 header 名，固定 Authorization）。 */
export default function CredentialKeyEditor({
  value,
  onChange,
  target,
  authType,
  disabled,
}: {
  value: CredentialKeyDraft[];
  onChange: (next: CredentialKeyDraft[]) => void;
  target: CredentialTarget;
  authType: AuthType;
  disabled?: boolean;
}) {
  const {token} = theme.useToken();
  const update = (index: number, patch: Partial<CredentialKeyDraft>) => {
    onChange(value.map((row, i) => (i === index ? {...row, ...patch} : row)));
  };
  return (
    <Flex vertical gap={token.marginXS}>
      {value.map((row, index) => (
        <Flex key={index} gap={token.marginXS} align="center" wrap>
          <Input
            size="small"
            aria-label={`凭证键 ${index + 1}`}
            placeholder={target === 'env' ? '环境变量键名（如 API_KEY）' : '凭证键（如 API_TOKEN）'}
            style={{width: CONTROLS.credentialKey}}
            value={row.key}
            disabled={disabled}
            onChange={event => update(index, {key: event.target.value})}
          />
          {target === 'header' && authType === 'custom-header' && (
            <>
              <Input
                size="small"
                aria-label={`请求头名 ${index + 1}`}
                placeholder="请求头名（如 X-API-Key）"
                style={{width: CONTROLS.credentialHeader}}
                value={row.name}
                disabled={disabled}
                onChange={event => update(index, {name: event.target.value})}
              />
              <Input
                size="small"
                aria-label={`前缀 ${index + 1}`}
                placeholder="可选前缀（如 Token ）"
                style={{width: CONTROLS.credentialPrefix}}
                maxLength={32}
                value={row.prefix ?? ''}
                disabled={disabled}
                onChange={event => update(index, {prefix: event.target.value})}
              />
            </>
          )}
          <Input
            size="small"
            aria-label={`用途说明 ${index + 1}`}
            placeholder="用途说明（可选）"
            style={{flex: 1, minWidth: CONTROLS.credentialDescMin}}
            value={row.description}
            disabled={disabled}
            onChange={event => update(index, {description: event.target.value})}
          />
          <Checkbox
            checked={row.isRequired}
            disabled={disabled}
            onChange={event => update(index, {isRequired: event.target.checked})}>
            必填
          </Checkbox>
          <Checkbox
            checked={row.isSecret}
            disabled={disabled}
            onChange={event => update(index, {isSecret: event.target.checked})}>
            密钥
          </Checkbox>
          <Button
            type="text"
            size="small"
            danger
            icon={<DeleteOutlined />}
            aria-label={`删除凭证键 ${index + 1}`}
            disabled={disabled}
            onClick={() => onChange(value.filter((_, i) => i !== index))}
          />
        </Flex>
      ))}
      <Button
        size="small"
        icon={<PlusOutlined />}
        disabled={disabled}
        onClick={() => onChange([...value, emptyCredentialKey()])}>
        添加凭证键
      </Button>
    </Flex>
  );
}