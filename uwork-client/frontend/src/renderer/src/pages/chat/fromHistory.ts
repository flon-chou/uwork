import type { ChatBlock, ChatItem } from "./model";

type OfficialBlockType = "text" | "thinking" | "tool_call" | "tool_result" | "hint" | "data";
type OfficialBlock = { type?: string; text?: string; thinking?: string; id?: string; name?: string; input?: string; output?: unknown; state?: string; hint?: unknown; finished_at?: string | null };

function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map((entry) => {
    if (typeof entry === "string") return entry;
    const block = entry as OfficialBlock;
    return block.text ?? block.thinking ?? "";
  }).join("");
  return "";
}

const blockMappers: Record<OfficialBlockType, (block: OfficialBlock) => ChatBlock> = {
  text: (block) => ({ type: "text", markdown: block.text ?? "" }),
  thinking: (block) => ({ type: "thinking", text: block.thinking ?? "", done: block.finished_at !== undefined }),
  tool_call: (block) => ({ type: "tool", call: { id: block.id ?? "", name: block.name ?? "工具", input: block.input ?? "" }, state: block.state ?? "pending" }),
  tool_result: (block) => ({ type: "tool", call: { id: block.id ?? "", name: block.name ?? "工具", input: "" }, result: textOf(block.output), state: block.state ?? "success" }),
  hint: (block) => ({ type: "notice", level: "info", text: textOf(block.hint) }),
  data: () => ({ type: "notice", level: "info", text: "暂不支持的内容" }),
};

function mapBlock(block: OfficialBlock): ChatBlock {
  if (block.type === undefined || !Object.hasOwn(blockMappers, block.type)) {
    return { type: "notice", level: "warning", text: "暂不支持的内容" };
  }
  return blockMappers[block.type as OfficialBlockType](block);
}

function mergeToolResults(blocks: ChatBlock[]): ChatBlock[] {
  return blocks.reduce<ChatBlock[]>((merged, block) => {
    if (block.type === "tool" && block.result !== undefined) {
      const index = merged.findIndex((candidate) => candidate.type === "tool"
        && candidate.call.id === block.call.id && candidate.result === undefined);
      if (index !== -1) {
        merged[index] = { ...block, call: (merged[index] as Extract<ChatBlock, { type: "tool" }>).call };
        return merged;
      }
    }
    merged.push(block);
    return merged;
  }, []);
}

export function fromHistory(messages: unknown[]): ChatItem[] {
  return messages.map((message, index) => {
    const row = message as { role?: string; content?: unknown };
    const blocks = Array.isArray(row.content)
      ? mergeToolResults(row.content.map((entry) => mapBlock(entry as OfficialBlock)))
      : [{ type: "text", markdown: textOf(row.content) } as ChatBlock];
    return { key: `history:${index}`, role: row.role === "user" ? "user" : row.role === "system" ? "system" : "assistant", blocks };
  });
}
