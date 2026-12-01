// 连接声明打包纯逻辑定向测试：zip 字节结构/CRC、connector.json 组装、capability.json 沿用。

import {describe, expect, it} from 'vitest';
import type {Capability} from '@/api/catalog';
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

describe('composeConnectorJson', () => {
  it('stdio：command/args/env_key_refs（只含 key_ref，不出现任何值字段）', () => {
    const connector = composeConnectorJson('cnabcdefghij', {
      transport: 'stdio',
      command: 'npx',
      args: ['-y', 'pkg'],
      envKeys: ['API_KEY'],
      headerKeys: [],
      resetHeaders: false,
    });
    expect(connector.mcp_type).toBe('stdio');
    expect(connector.command).toBe('npx');
    expect(connector.env_key_refs).toEqual(['uwork:connector:cnabcdefghij:API_KEY']);
    expect(JSON.stringify(connector)).not.toContain('value');
  });

  it('http：resetHeaders 关闭＝不提交认证声明；开启才写 headers_key_refs', () => {
    const base = {
      transport: 'http' as const,
      args: [],
      envKeys: [],
      url: 'https://mcp.example.com/mcp',
      headerKeys: ['AUTH_TOKEN'],
    };
    const off = composeConnectorJson('cnabcdefghij', {...base, resetHeaders: false});
    expect(off.url).toBe('https://mcp.example.com/mcp');
    expect(off).not.toHaveProperty('headers_key_refs');
    const on = composeConnectorJson('cnabcdefghij', {...base, resetHeaders: true});
    expect(on.headers_key_refs).toEqual(['uwork:connector:cnabcdefghij:AUTH_TOKEN']);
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
});

describe('nextPatchVersion', () => {
  it('补丁号递增；非法/缺省回落 1.0.0', () => {
    expect(nextPatchVersion('1.2.3')).toBe('1.2.4');
    expect(nextPatchVersion('2.0.0-rc.1')).toBe('2.0.1');
    expect(nextPatchVersion(undefined)).toBe('1.0.0');
    expect(nextPatchVersion('latest')).toBe('1.0.0');
  });
});