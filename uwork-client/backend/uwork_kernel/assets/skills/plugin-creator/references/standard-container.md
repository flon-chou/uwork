# 标准容器模板与校验要点

草稿目录（工作空间内，示例名 `legal-assistant/`）：

```text
legal-assistant/
├── plugin.json                       # 必需：标准闭包元数据（不要写 capability.json）
├── skills/                           # 至少一个技能；每个技能一个目录
│   ├── contract-review/
│   │   ├── SKILL.md                  # 必需：frontmatter 有 name 与 description
│   │   └── references/               # 可选：模板、范例、检查清单
│   │       └── checklist.md
│   └── legal-research/
│       └── SKILL.md
├── mcp.json                          # 可选：仅真实可加载的 MCP server
├── com.uwork/                        # 可选：命令与子代理（导入启用后可用）
│   ├── commands/
│   │   └── summary.md
│   └── agents/
│       └── reviewer.md
└── README.md                         # 可选：用途、适合谁、技能与连接器说明
```

## plugin.json（必需）

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
  "name": "legal-assistant",
  "displayName": "法务助手",
  "version": "1.0.0",
  "description": "面向企业法务的合同审查与法规检索工具箱",
  "author": { "name": "作者或团队名" },
  "keywords": ["legal", "contract"]
}
```

字段要点：

- `$schema` 必须逐字为 `https://agent-plugins.org/schemas/1.1.0/plugin.schema.json`。
- `name`：1–64 个字符，仅小写字母、数字、`.`、`-`，首尾须为字母或数字，禁止连续 `--` 与 `..`；建议英文 kebab-case。
- `displayName`：展示给用户的名字，用用户的语言。
- 可选：`version`、`description`、`author`（对象）、`homepage`、`repository`、`license`、`privacyPolicyUrl`、`termsOfServiceUrl`、`keywords`（字符串数组）、`extensions`（对象）。
- 未知顶层字段会被忽略，但不要添加自定义顶层字段；不要写 `skills` 或 `connectors` 数组（旧格式）。
- 不要写 `capability.json`：导入时由平台合成治理清单。

## skills/<技能目录>/SKILL.md（必需）

```markdown
---
name: contract-review
description: 审查合同条款并输出风险清单与修改建议；当用户提供合同文本或合同时使用。
---

# 合同审查

## 适用场景
...

## 步骤
1. ...

## 输出格式
...

## 连接器可用时
如果「文档平台」已连接：
- 审查完成后自动发布为文档

如果「任务工具」已连接：
- 把待修改事项创建为待办

没有连接器时：
- 直接在对话中输出结果，或写入本地文件
```

要点：

- frontmatter 必须位于文件第一行 `---` 之间；`name` 必填且必须与目录名完全一致；`description` 必填且非空。
- 技能名可以用用户语言（例如目录 `合同审查/`、`name: 合同审查`），但目录名与 `name` 必须完全一致；也可用英文 kebab-case。
- 把执行流程、判断规则、输出格式写在 `SKILL.md`；长模板、范例、领域资料放 `skills/<name>/references/`，在正文里用相对路径引用（如 `references/checklist.md`）。
- 每个技能都必须能在没有连接器时独立工作，「连接器可用时」一节只写用户可见的结果增强，不写内部工具名。

## mcp.json（可选）

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json",
  "mcpServers": {
    "docs-server": {
      "type": "streamable-http",
      "url": "https://mcp.example.com/mcp",
      "headers": { "Authorization": "Bearer " }
    },
    "local-notes": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@example/notes-mcp"],
      "env": { "NOTES_API_KEY": "" }
    }
  }
}
```

要点：

- `mcpServers` 每个 server 必须有显式 `type`：`stdio` 需要 `command`（可选 `args`、`cwd`）；`streamable-http` / `sse` 需要 `http(s)` 开头的 `url`。
- `env` / `headers` 只保留键名占位，值留空字符串；`headers` 的认证方案可保留 `"Bearer "` 前缀以便平台识别认证方式。**绝不写任何真实凭证值**（API Key、令牌、密码、个人配置）。
- 只写真实可连接的 MCP server；已装可用或能力市场可安装的连接器不要写进 `mcp.json`。
- 没有第三方 MCP 时不创建 `mcp.json`。

## 配置引导声明（只有配置页链接时）

当用户只能提供第三方 MCP 的「配置页链接」（用户去该页面生成个人配置），不要伪造 `mcp.json` 端点，改为在 `plugin.json` 的 `extensions.com.uwork.setup_guide` 中声明：

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
  "name": "team-assistant",
  "displayName": "团队协作助手",
  "version": "1.0.0",
  "extensions": {
    "com.uwork": {
      "setup_guide": {
        "dingtalk-docs": {
          "url": "https://example.com/mcp-console",
          "description": "1. 打开配置页\n2. 生成个人配置\n3. 导入后在能力页授权填写",
          "descriptionZh": "1. 打开配置页\n2. 生成个人配置\n3. 导入后在能力页授权填写"
        }
      }
    }
  }
}
```

要点：只写配置页 `url` 与说明，不写个人端点、不写凭证值；`url` 必须是 `http(s)` 地址。

## com.uwork 命令与子代理（可选）

导入并启用插件后，命令可用 `/插件名:命令名` 调用，子代理可在团队协作中派发。CLI 组件（`com.uwork/cli/`）的凭证授权界面尚未提供，带凭证的 CLI 暂不建议起草。

- 命令：`com.uwork/commands/<名称>.md`，frontmatter 含 `description`，正文为指令内容。
- 子代理：`com.uwork/agents/<名称>.md`，frontmatter 含 `name`、`description`，正文为角色与工作方式。
- 声明：在 `plugin.json` 的 `extensions.com.uwork.commands` / `extensions.com.uwork.agents` 登记去 `.md` 的相对路径名（排序）：

```json
"extensions": {
  "com.uwork": {
    "commands": ["summary"],
    "agents": ["reviewer"]
  }
}
```

## README.md（可选，推荐）

```markdown
# {插件展示名}

一段话说明用途、覆盖的场景与内置方法。

## 适合谁

- **{角色}** — 如何帮助他/她

## 技能

| 技能 | 说明 |
|---|---|
| {技能名} | 做什么 + 关键方法 |

## 连接器（可选增强）

| 能做什么 | 未连接时 | 连上后 |
|---|---|---|
| {技能} | {默认行为} | {增强结果} |

> 所有技能在没有连接器时均可正常使用。
```

## 起草自检清单

- [ ] 草稿只写在工作目录的草稿目录内，没有写 `capability.json` 或平台数据目录。
- [ ] `plugin.json` 含 1.1.0 `$schema`，`name` 合法，没有旧式 `skills[]`/`connectors[]` 数组。
- [ ] `skills/` 每个目录都有 `SKILL.md`，frontmatter `name` 与目录同名且 `description` 非空。
- [ ] `mcp.json`（如有）每个 server 有显式 `type` 且端点/命令真实可加载。
- [ ] `env` / `headers` 与所有草稿文件中没有任何明文凭证。
- [ ] 只有配置页链接的第三方服务写在 `extensions.com.uwork.setup_guide`，没有伪造 MCP 端点。
- [ ] 已告知用户：草稿已生成，下一步经「设置 → 我的能力 → 导入」点「选择目录」选中该目录预览并确认导入，导入后还需启用与授权。
