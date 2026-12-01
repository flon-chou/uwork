// parseMcpJson 纯逻辑定向测试（Task 19）：mcpServers 包裹/键名回填/transport 归一/密钥值丢弃。

import {describe, expect, it} from 'vitest';
import {parseMcpJson} from '../McpRegisterModal';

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