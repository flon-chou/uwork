import { useEffect, useMemo, useRef, useState } from "react";
import { Typography } from "antd";
import { Bubble, Prompts, Sender, Welcome, XProvider } from "@ant-design/x";
import { ThunderboltOutlined } from "@ant-design/icons";
import { applyStreamEvent, initialChatStreamState, appendUserMessage, type StreamEvent } from "./chatStreamReducer";
import "./chat.css";

const PRESET_QUESTIONS = [
  { key: "preset-1", label: "帮我整理这份会议纪要的待办事项" },
  { key: "preset-2", label: "把这份通知改写为正式公文口径" },
  { key: "preset-3", label: "总结当前空间内文档的核心结论" },
];

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 6) return "夜深了，需要我帮你整理什么？";
  if (hour < 12) return "早上好，今天从哪份材料开始？";
  if (hour < 18) return "下午好，需要我帮你处理什么？";
  return "晚上好，需要我帮你整理什么？";
}

export function Chat({ sessionId, agentId }: { sessionId: string | null; agentId: string | null }) {
  const [stream, setStream] = useState(initialChatStreamState);
  const [value, setValue] = useState("");
  const [streamCursor, setStreamCursor] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setStream(initialChatStreamState);
    setStreamCursor(null);
    if (sessionId === null || agentId === null) return;
    const chat = window.uwork.chat;
    void chat.history({ sessionId, agentId }).then((result) => {
      if (result.status !== 200) return;
      const body = result.body as { messages?: unknown[]; event_cursor?: string | null; is_running?: boolean };
      const items = (body.messages ?? []).map((message, index) => {
        const row = message as { role?: string; content?: unknown };
        const content = typeof row.content === "string" ? row.content : JSON.stringify(row.content ?? "");
        return { key: `history:${index}`, role: row.role === "user" ? "user" as const : "assistant" as const, content };
      });
      setStream((previous) => ({ ...previous, items, running: body.is_running === true }));
      setStreamCursor(body.event_cursor ?? null);
    });
    void chat.open(sessionId, agentId, null);
    return () => { void chat.close(sessionId); };
  }, [sessionId, agentId]);

  useEffect(() => window.uwork.chat.onEvent((sessionIdOfEvent, raw) => {
    if (sessionIdOfEvent !== sessionId) return;
    const normalized = raw.type === "CUSTOM"
      ? { ...raw, type: `CUSTOM:${String(raw.name ?? "")}` } as unknown as StreamEvent
      : raw as unknown as StreamEvent;
    setStream((previous) => applyStreamEvent(previous, normalized));
  }), [sessionId]);

  const bubbleItems = useMemo(() => stream.items.map((item) => ({
    key: item.key, role: item.role, content: item.content,
    variant: item.variant === "terminal" ? "borderless" as const
      : item.variant === "tool" || item.variant === "thinking" ? "outlined" as const
      : item.role === "user" ? "filled" as const : "borderless" as const,
  })), [stream.items]);

  useEffect(() => {
    if (bodyRef.current !== null) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [stream.items]);

  const send = async (text: string) => {
    if (!text.trim() || stream.running) return;
    setValue("");
    setStream((previous) => appendUserMessage(previous, text));
    const result = await window.uwork.chat.send({ sessionId: sessionId ?? undefined, text });
    if (result.status !== 200) {
      setStream((previous) => applyStreamEvent(previous, {
        type: "TRANSPORT_ERROR", message: String(result.body.detail ?? "发送失败"), raw: {},
      }));
    }
  };

  return (
    <XProvider>
      <div className="uw-chat">
        <div className="uw-chat-head uw-drag">
          <span className={`uw-chat-dot${stream.running ? "" : " uw-chat-dot-idle"}`} aria-hidden="true" />
          <span className="uw-chat-title">{sessionId === null ? "新会话" : "会话工作台"}</span>
          <span className="uw-chat-head-spacer" />
          {stream.awaitingConfirmation && <Typography.Text type="warning">等待工具确认</Typography.Text>}
        </div>
        <div className="uw-chat-body" ref={bodyRef}>
          <div className="uw-chat-col">
            {stream.items.length === 0 ? (
              <div aria-label="新会话空态" className="uw-chat-empty">
                <Welcome variant="borderless" icon={<ThunderboltOutlined />}
                  title={greeting()} description="输入内容，或从下面的问题开始。" />
                <Prompts title="预置问题" items={PRESET_QUESTIONS} vertical
                  onItemClick={(info: { data: { label?: unknown } }) => {
                    const label = info.data.label;
                    if (typeof label === "string") setValue(label);
                  }} />
              </div>
            ) : (
              <Bubble.List items={bubbleItems} role={{
                user: { placement: "end" },
                assistant: { placement: "start", avatar: <span className="uw-chat-ai-avatar"><ThunderboltOutlined /></span> },
                system: { placement: "start" },
              }} />
            )}
          </div>
        </div>
        <div className="uw-chat-composer">
          <div className="uw-composer-shell">
            <Sender value={value} onChange={setValue} onSubmit={(text) => void send(text)}
              loading={stream.running} placeholder="输入内容，Enter 发送" />
          </div>
        </div>
      </div>
    </XProvider>
  );
}
