// 凭证键校验（R3 m3）：HTTP header 名大小写不敏感去重；bearer 固定 Authorization 名。

import {describe, expect, it} from 'vitest';
import {
  toCredentialKeys,
  validateCredentialKeys,
  type CredentialKeyDraft,
} from '../capability/CredentialKeyEditor';

function draft(key: string, name: string, prefix = ''): CredentialKeyDraft {
  return {key, name, prefix, description: '', isRequired: true, isSecret: true};
}

describe('validateCredentialKeys（m3 重复 header 名）', () => {
  it('自定义请求头：大小写不敏感重复名拒绝（会静默覆盖 key_ref）', () => {
    expect(validateCredentialKeys(
      [draft('API_KEY', 'X-Api-Key'), draft('OTHER_KEY', 'x-api-key')],
      'header', 'custom-header',
    )).toBe('请求头名重复（大小写不敏感）：x-api-key');
  });

  it('不同 header 名通过；bearer 单键固定 Authorization', () => {
    expect(validateCredentialKeys(
      [draft('API_KEY', 'X-Api-Key'), draft('TRACE_KEY', 'X-Trace')],
      'header', 'custom-header',
    )).toBeNull();
    expect(validateCredentialKeys([draft('API_TOKEN', 'Authorization')], 'header', 'bearer'))
      .toBeNull();
    expect(toCredentialKeys([draft('API_TOKEN', 'whatever')], 'header', 'bearer')[0].name)
      .toBe('Authorization');
  });

  it('B2：自定义头前缀原样保留（含尾部空格）；env 不带前缀', () => {
    const header = toCredentialKeys(
      [draft('API_TOKEN', 'X-Api-Key', 'Token ')], 'header', 'custom-header');
    expect(header[0].prefix).toBe('Token ');
    const env = toCredentialKeys([draft('PARSER_TOKEN', 'PARSER_TOKEN', 'x')], 'env', 'none');
    expect(env[0].prefix).toBeUndefined();  // 空前缀不落字段（维持旧清单形态）
  });
});