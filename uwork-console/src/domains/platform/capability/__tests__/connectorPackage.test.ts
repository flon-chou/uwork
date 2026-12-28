// 连接声明打包纯逻辑定向测试：zip 字节结构/CRC、connector.json 组装、capability.json 沿用。

import {describe, expect, it} from 'vitest';
import type {Capability} from '@/api/catalog';
import {validateCredentialKeys} from '@/components/capability/CredentialKeyEditor';
import {
  buildStoreZip,
  composeCapabilityJson,
  composeConnectorJson,
  crc32,
  nextPatchVersion,
} from '../ConnectorEditModal';

/** 最小 store-zip 读取器：顺序解析本地文件头直至中央目录，校验 CRC 并取回内容。 */
function readStoreZip(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const entries = new Map<string, string>();
  let offset = 0;
  while (offset + 4 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    expect(view.getUint16(offset + 8, true)).toBe(0); // 存储方式：不压缩
    expect(view.getUint16(offset + 6, true) & 0x0800).toBe(0x0800); // UTF-8 标志
    const crc = view.getUint32(offset + 14, true);
    const size = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const name = decoder.decode(bytes.subarray(offset + 30, offset + 30 + nameLength));
    const dataStart = offset + 30 + nameLength + extraLength;
    const data = bytes.subarray(dataStart, dataStart + size);
    expect(crc32(data)).toBe(crc);
    entries.set(name, decoder.decode(data));
    offset = dataStart + size;
  }
  // 中央目录与 EOCD 紧随本地条目之后（服务端按 EOCD 反查中央目录读取外部属性）
  expect(view.getUint32(offset, true)).toBe(0x02014b50);
  expect(view.getUint32(bytes.length - 22, true)).toBe(0x06054b50);
  return entries;
}

const capability: Capability = {
  capability_id: 'cnabcdefghij',
  kind: 'connector',
  publisher: 'mcp',
  name: 'demo-connector',
  display_name: '演示连接器',
  summary: 's',
  status: 'published',
  category_code: 'data-ai',
  versions: [{
    id: 'v1',
    capability_id: 'cnabcdefghij',
    version: '1.0.0',
    archive_sha256: 'a'.repeat(64),
    archive_url: 'cnabcdefghij/1.0.0/a.zip',
    signature: 'sig',
    status: 'published',
    capability_json: {
      capability_id: 'cnabcdefghij',
      kind: 'connector',
      version: '1.0.0',
      display_name: '演示连接器',
      icon_key: 'modelscope',
      source: {type: 'modelscope', external_id: 'mcp/org/demo'},
      uwork_scan: {verdict: 'structural-pass'},
    },
  }],
};

describe('crc32 与 zip 组装', () => {
  it('CRC-32 标准向量（"123456789" → 0xCBF43926）', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xCBF43926);
  });

  it('store-zip 可被逐条读回（文件名/内容/CRC 一致，含中央目录与 EOCD）', () => {
    const bytes = buildStoreZip([
      {name: 'capability.json', content: '{"kind":"connector"}'},
      {name: 'connector.json', content: '{"mcp_type":"stdio","command":"npx"}'},
    ]);
    const entries = readStoreZip(bytes);
    expect(entries.get('capability.json')).toBe('{"kind":"connector"}');
    expect(entries.get('connector.json')).toContain('npx');
  });
});

describe('composeConnectorJson（C1 契约同锚：name→key_ref 映射＋auth_type＋键元数据）', () => {
  it('stdio：auth_type=none＋env_key_refs 映射＋credential_keys（零值字段）', () => {
    const connector = composeConnectorJson('cnabcdefghij', {
      transport: 'stdio',
      command: 'npx',
      args: ['-y', 'pkg'],
      authType: 'none',
      credentialKeys: [{
        key: 'API_KEY', name: '', description: '解析令牌', isRequired: true, isSecret: true,
      }],
    });
    expect(connector.mcp_type).toBe('stdio');
    expect(connector.command).toBe('npx');
    expect(connector.auth_type).toBe('none');
    expect(connector.env_key_refs).toEqual({
      API_KEY: 'uwork:connector:cnabcdefghij:API_KEY',
    });
    expect(connector.credential_keys).toEqual([{
      key: 'API_KEY', name: 'API_KEY', description: '解析令牌', isRequired: true, isSecret: true,
    }]);
    expect(JSON.stringify(connector)).not.toContain('value');
  });

  it('http bearer：单键且 header 名固定 Authorization（前缀由内核按 auth_type 注入）', () => {
    const connector = composeConnectorJson('cnabcdefghij', {
      transport: 'http',
      args: [],
      url: 'https://mcp.example.com/mcp',
      authType: 'bearer',
      credentialKeys: [{key: 'API_TOKEN', name: '', description: '', isRequired: true, isSecret: true}],
    });
    expect(connector.auth_type).toBe('bearer');
    expect(connector.headers_key_refs).toEqual({
      Authorization: 'uwork:connector:cnabcdefghij:API_TOKEN',
    });
    expect((connector.credential_keys as Array<{name: string}>)[0].name).toBe('Authorization');
  });

  it('http custom-header：自定头名映射；auth_type=none 不声明凭证键', () => {
    const custom = composeConnectorJson('cnabcdefghij', {
      transport: 'http',
      args: [],
      url: 'https://mcp.example.com/mcp',
      authType: 'custom-header',
      credentialKeys: [{
        key: 'API_KEY', name: 'X-API-Key', description: '', isRequired: false, isSecret: true,
      }],
    });
    expect(custom.auth_type).toBe('custom-header');
    expect(custom.headers_key_refs).toEqual({
      'X-API-Key': 'uwork:connector:cnabcdefghij:API_KEY',
    });
    const none = composeConnectorJson('cnabcdefghij', {
      transport: 'http',
      args: [],
      url: 'https://mcp.example.com/mcp',
      authType: 'none',
      credentialKeys: [],
    });
    expect(none.headers_key_refs).toEqual({});
    expect(none.credential_keys).toEqual([]);
  });

  it('入口清单写入声明名 name（V38）', () => {
    const connector = composeConnectorJson('cnabcdefghij', {
      transport: 'stdio',
      command: 'npx',
      args: [],
      authType: 'none',
      credentialKeys: [],
    }, 'fetch');
    expect(connector.name).toBe('fetch');
    // 未提供声明名时不写空 name（服务端按缺失回退展示名）
    const unnamed = composeConnectorJson('cnabcdefghij', {
      transport: 'stdio',
      command: 'npx',
      args: [],
      authType: 'none',
      credentialKeys: [],
    });
    expect(unnamed).not.toHaveProperty('name');
  });

  it('键集校验与 C1 同口径（命名/重复/bearer 单键/custom-header 至少一键）', () => {
    expect(validateCredentialKeys(
      [{key: 'bad-key', name: '', description: '', isRequired: true, isSecret: true}],
      'env', 'none')).toContain('命名非法');
    expect(validateCredentialKeys(
      [
        {key: 'A', name: '', description: '', isRequired: true, isSecret: true},
        {key: 'A', name: '', description: '', isRequired: true, isSecret: true},
      ], 'env', 'none')).toContain('重复');
    expect(validateCredentialKeys(
      [
        {key: 'A', name: '', description: '', isRequired: true, isSecret: true},
        {key: 'B', name: '', description: '', isRequired: true, isSecret: true},
      ], 'header', 'bearer')).toContain('Bearer');
    expect(validateCredentialKeys([], 'header', 'custom-header')).toContain('至少');
    expect(validateCredentialKeys([], 'header', 'none')).toBeNull();
  });
});

describe('composeCapabilityJson', () => {
  it('沿用最近版本清单的 icon_key/source，剥掉 uwork_scan，替换版本号', () => {
    const manifest = composeCapabilityJson(
      capability,
      capability.versions![0].capability_json as Record<string, unknown>,
      '1.0.1',
    );
    expect(manifest).toMatchObject({
      capability_id: 'cnabcdefghij',
      kind: 'connector',
      version: '1.0.1',
      display_name: '演示连接器',
      icon_key: 'modelscope',
      permissions: [],
    });
    expect(manifest.source).toEqual({type: 'modelscope', external_id: 'mcp/org/demo'});
    expect(manifest).not.toHaveProperty('uwork_scan');
  });

  it('无历史清单时按能力级字段兜底（source 缺省不写）', () => {
    const manifest = composeCapabilityJson(capability, undefined, '1.0.0');
    expect(manifest).toMatchObject({
      capability_id: 'cnabcdefghij',
      kind: 'connector',
      version: '1.0.0',
      display_name: '演示连接器',
    });
    expect(manifest).not.toHaveProperty('source');
  });

  it('携带最近版本清单 summary（保留派生摘要，防上传写 NULL）', () => {
    const manifest = composeCapabilityJson(
      capability,
      {...(capability.versions![0].capability_json as Record<string, unknown>), summary: '派生摘要'},
      '1.0.1',
    );
    expect(manifest.summary).toBe('派生摘要');
    const noSummary = composeCapabilityJson(
      capability,
      capability.versions![0].capability_json as Record<string, unknown>,
      '1.0.1',
    );
    expect(noSummary).not.toHaveProperty('summary');
  });
});

describe('nextPatchVersion', () => {
  it('补丁号递增；非法/缺省回落 1.0.0', () => {
    expect(nextPatchVersion('1.2.3')).toBe('1.2.4');
    expect(nextPatchVersion('2.0.0-rc.1')).toBe('2.0.1');
    expect(nextPatchVersion(undefined)).toBe('1.0.0');
    expect(nextPatchVersion('latest')).toBe('1.0.0');
  });
});