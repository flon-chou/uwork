// parseMcpJson 纯逻辑定向测试：mcpServers 包裹/键名回填/transport 归一/密钥值丢弃。

import {describe, expect, it} from 'vitest';
import {credentialKeyOfHeader, credentialsFromParsed, parseMcpJson} from '../McpRegisterModal';

describe('parseMcpJson', () => {
  it('解析 mcpServers 包裹：取第一个 server 并用键名回填名称', () => {
    const parsed = parseMcpJson(JSON.stringify({
      mcpServers: {
        'demo-server': {
          command: 'npx',
          args: ['-y', '@scope/pkg'],
          env: {API_KEY: 'secret-value'},
        },
      },
    }));
    expect(parsed.transport).toBe('stdio');
    expect(parsed.serverName).toBe('demo-server');
    expect(parsed.command).toBe('npx');
    expect(parsed.args).toEqual(['-y', '@scope/pkg']);
    // 只保留键名：粘贴的密钥值不进入解析结果
    expect(parsed.envKeys).toEqual(['API_KEY']);
    expect(JSON.stringify(parsed)).not.toContain('secret-value');
    expect(parsed.warnings).toEqual([]);
  });

  it('解析直接 stdio 结构：args 原样、env 键名集合', () => {
    const parsed = parseMcpJson('{"command":"node","args":["server.js"],"env":{"A_KEY":1,"B_KEY":"x"}}');
    expect(parsed.transport).toBe('stdio');
    expect(parsed.command).toBe('node');
    expect(parsed.args).toEqual(['server.js']);
    expect(parsed.envKeys).toEqual(['A_KEY', 'B_KEY']);
    expect(parsed.serverName).toBeUndefined();
  });

  it('解析远端结构：归一为 http（含社区 type 字段），headers 只留键名', () => {
    const parsed = parseMcpJson(JSON.stringify({
      type: 'streamable_http',
      url: 'https://mcp.example.com/mcp',
      headers: {AUTH_TOKEN: 'Bearer secret'},
    }));
    expect(parsed.transport).toBe('http');
    expect(parsed.url).toBe('https://mcp.example.com/mcp');
    expect(parsed.headerKeys).toEqual(['AUTH_TOKEN']);
    expect(JSON.stringify(parsed)).not.toContain('secret');
  });

  it('url 与 command 同时存在：按 http 优先并给出警告', () => {
    const parsed = parseMcpJson('{"url":"https://x.example/mcp","command":"npx"}');
    expect(parsed.transport).toBe('http');
    expect(parsed.warnings).toHaveLength(1);
    expect(parsed.warnings[0]).toContain('http');
  });

  it('非法输入拒绝：非 JSON/顶层非对象/args 非字符串数组/env 非对象/缺连接字段', () => {
    expect(() => parseMcpJson('not-json')).toThrow(/不是合法 JSON/);
    expect(() => parseMcpJson('[1,2]')).toThrow(/顶层.*必须是对象/);
    expect(() => parseMcpJson('{"command":"npx","args":[1]}')).toThrow(/args 必须是字符串数组/);
    expect(() => parseMcpJson('{"command":"npx","env":[]}')).toThrow(/env 必须是对象/);
    expect(() => parseMcpJson('{"display_name":"x"}')).toThrow(/command|url/);
    expect(() => parseMcpJson('{"mcpServers":{}}')).toThrow(/mcpServers 为空/);
    expect(() => parseMcpJson('{"mcpServers":{"a":1}}')).toThrow(/必须是对象/);
  });
});

describe('credentialsFromParsed（F-03 JSON Bearer 导入）', () => {
  it('{"headers":{"Authorization":"Bearer …"}} → bearer 声明：固定 header 名、凭证键净化、值丢弃', () => {
    const parsed = parseMcpJson(JSON.stringify({
      url: 'https://mcp.example.com/mcp',
      headers: {Authorization: 'Bearer sk-live-secret-value'},
    }));
    const {authType, drafts} = credentialsFromParsed(parsed);
    expect(authType).toBe('bearer');
    expect(drafts).toHaveLength(1);
    expect(drafts[0].key).toBe('API_TOKEN');  // 净化键（Authorization 非合法 ^[A-Z][A-Z0-9_]*$）
    expect(drafts[0].name).toBe('Authorization');  // bearer 固定 header 名
    expect(JSON.stringify({parsed, authType, drafts})).not.toContain('sk-live-secret-value');
  });

  it('大小写不敏感识别 authorization；多请求头走 custom-header 且头名净化为合法键', () => {
    const single = credentialsFromParsed(parseMcpJson(JSON.stringify({
      url: 'https://x.example/mcp', headers: {authorization: 'x'},
    })));
    expect(single.authType).toBe('bearer');

    const multi = credentialsFromParsed(parseMcpJson(JSON.stringify({
      url: 'https://x.example/mcp',
      headers: {Authorization: 'x', 'X-API-Key': 'y', 'x-trace': 'z'},
    })));
    expect(multi.authType).toBe('custom-header');
    expect(multi.drafts.map(row => row.key)).toEqual(['API_TOKEN', 'X_API_KEY', 'X_TRACE']);
    expect(multi.drafts.map(row => row.name)).toEqual(['Authorization', 'X-API-Key', 'x-trace']);
  });

  it('无 headers＝none；stdio 环境变量键原样按 none', () => {
    expect(credentialsFromParsed(parseMcpJson('{"url":"https://x/mcp"}')).authType).toBe('none');
    const stdio = credentialsFromParsed(parseMcpJson(
      '{"command":"npx","env":{"API_KEY":"v"}}'));
    expect(stdio.authType).toBe('none');
    expect(stdio.drafts[0].key).toBe('API_KEY');
  });

  it('请求头名净化：非法字符换下划线、数字开头补前缀、空名回落', () => {
    expect(credentialKeyOfHeader('X-API-Key')).toBe('X_API_KEY');
    expect(credentialKeyOfHeader('123-key')).toBe('K_123_KEY');
    expect(credentialKeyOfHeader('---')).toBe('API_KEY');
  });
});
