# 完整草稿示例：会议纪要助手

下面是一个可直接作为起草参考的完整标准容器（虚构的示例工具与地址，仅演示结构与写法）。

## 目录结构

```text
meeting-assistant/
├── plugin.json
├── skills/
│   ├── meeting-minutes/
│   │   ├── SKILL.md
│   │   └── references/
│   │       └── template.md
│   └── follow-up/
│       └── SKILL.md
├── mcp.json
└── README.md
```

## plugin.json

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
  "name": "meeting-assistant",
  "displayName": "会议纪要助手",
  "version": "1.0.0",
  "description": "整理会议纪要、提炼待办并跟进落实情况",
  "author": { "name": "示例作者" },
  "keywords": ["meeting", "minutes"]
}
```

## skills/meeting-minutes/SKILL.md

```markdown
---
name: meeting-minutes
description: 把会议录音转写或讨论记录整理成结构化会议纪要，并提炼决议与待办事项；当用户要我整理会议内容时使用。
---

# 会议纪要整理

## 适用场景
用户提供会议转写稿、聊天记录或手写要点，需要输出规范纪要。

## 步骤
1. 通读输入，识别会议主题、参会人与时间。
2. 按 [纪要模板](references/template.md) 的章节整理：背景、讨论要点、决议、待办（责任人＋时间）、待定问题。
3. 待办事项必须包含可执行的动词表述与负责人；输入未提及负责人时标记「待确认」。
4. 不确定或未达成一致的内容放在「待定问题」，不要擅自补全。

## 输出格式
- 先给一段 2–3 句的会议结论摘要；
- 再输出完整纪要；
- 最后单独列出「待办清单」，每行「负责人：事项（截止时间）」。
```

## skills/meeting-minutes/references/template.md

```markdown
# {会议主题}

- 时间：{日期时间}
- 参会人：{名单}

## 背景

## 讨论要点

## 决议

## 待办
| 负责人 | 事项 | 截止时间 |
|---|---|---|

## 待定问题
```

## skills/follow-up/SKILL.md

```markdown
---
name: follow-up
description: 根据历史会议纪要整理待办落实进展，输出未完成事项与催办清单；当用户需要跟进会议待办时使用。
---

# 待办跟进

## 步骤
1. 让用户提供历次纪要或相关文件。
2. 对比各期待办，按「已完成 / 进行中 / 未开始 / 已逾期」归类。
3. 输出跟进清单，逾期与阻塞项优先，并给出下一步建议。

## 连接器可用时

如果「任务工具」已连接：
- 自动把待办创建为任务并按负责人分配

如果「文档平台」已连接：
- 把跟进报告自动发布为文档

没有连接器时：
- 直接在对话中输出结果。
```

## mcp.json

示例中的第三方服务使用真实可连接的占位声明（实际起草时按用户提供的端点或命令填写）：

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json",
  "mcpServers": {
    "meeting-notes": {
      "type": "streamable-http",
      "url": "https://mcp.example.com/mcp",
      "headers": { "Authorization": "Bearer " }
    },
    "local-transcriber": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@example/transcribe-mcp"],
      "env": { "TRANSCRIBE_API_KEY": "" }
    }
  }
}
```

注意：`headers` 只保留 `"Bearer "` 方案前缀，`env` 只保留键名且值为空；导入后由用户在能力页授权弹窗里填写真实凭证。

若用户只有第三方服务的配置页链接，则不要写上面这类 `mcp.json` 条目，改在 `plugin.json` 写：

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
  "name": "meeting-assistant",
  "displayName": "会议纪要助手",
  "version": "1.0.0",
  "extensions": {
    "com.uwork": {
      "setup_guide": {
        "meeting-notes": {
          "url": "https://example.com/mcp-console",
          "description": "1. 打开配置页\n2. 生成个人配置\n3. 导入后在能力页授权填写"
        }
      }
    }
  }
}
```

## README.md

```markdown
# 会议纪要助手

把会议记录整理成结构化纪要，提炼决议与待办，并持续跟进落实情况。

## 适合谁

- **项目负责人** — 会后快速形成可执行的纪要
- **团队助理** — 统一团队会议记录格式并跟踪待办

## 技能

| 技能 | 说明 |
|---|---|
| 会议纪要整理 | 按固定模板整理背景、要点、决议与待办 |
| 待办跟进 | 对比历次纪要，归类进展并优先列出逾期项 |

## 连接器（可选增强）

| 能做什么 | 未连接时 | 连上后 |
|---|---|---|
| 会议纪要整理 | 对话中输出完整纪要 | 自动发布为文档 |
| 待办跟进 | 对话中输出跟进清单 | 自动创建任务并分配负责人 |

> 所有技能在没有连接器时均可正常使用。
```

## 这个例子的起草对话要点

1. 角色询问：用户说「我经常要整理会议纪要」→ 已经在第 1 步给了需求，可直接确认角色是项目负责人或团队助理。
2. 草案表：技能列 2 项（会议纪要整理 / 待办跟进），连接器列任务工具、文档平台、会议记录（标出用户已有工具的 ✓ 并保留替代项）。
3. MCP 解析：任务工具与文档平台如果当前环境已可用或市场已有，不写进 `mcp.json`；第三方转写服务按用户提供的配置页链接写配置引导，或按真实命令写 `mcp.json`。
4. 素材：用户给出会议模板 → 放进 `skills/meeting-minutes/references/template.md`。
5. 确认构建：用户确认完整方案后，写文件到 `meeting-assistant/`，自检后告知草稿目录和导入入口。
6. 演进引导：告诉用户可直接继续对话修改草稿、补充模板或增加技能，重新导入即可更新。
