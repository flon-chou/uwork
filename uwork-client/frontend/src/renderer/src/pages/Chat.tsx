import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Typography } from "antd";
import { Bubble, Prompts, Sender, XProvider } from "@ant-design/x";
import { StopOutlined, ThunderboltOutlined } from "@ant-design/icons";
import { BrandSeal } from "../components/BrandSeal";
import "./chat.css";

/**
 * 会话工作台（阶段 5 T-a07；US-CLI-53；ADR-009/P-2）。
 *
 * - 消息流＝AntD X（Bubble/Sender/XProvider）；思考块折叠与工具卡经
 *   Bubble 变体渲染（事件流 thinking/tool 事件）；轮次消耗尾部占位
 *   （消耗视图数据源落 T-d0x，本页留尾部行占位）。
 * - 新会话空态：问候语＋输入框＋预置问题（不设独立欢迎页）。
 * - 打断：流式进行中显示「停止」按钮；打断受理后渲染「已打断」终态行
 *   （SSE 合成终态事件 uwork.interrupted；收尾 finished_reason=interrupted
 *   由内核结算，见 §8.13 interrupt 行）。
 */

export interface ChatMessage {
  key: string;
  role: "user" | "assistant" | "system";
  content: string;
  variant?: "thinking" | "tool" | "terminal";
  collapsible?: boolean;
}

const PRESET_QUESTIONS = [
  { key: "preset-1", label: "帮我整理这份会议纪要的待办事项" },
  { key: "preset-2", label: "把这份通知改写为正式公文口径" },
  { key: "preset-3", label: "总结当前空间内文档的核心结论" },
];

function messageToBubble(message: ChatMessage): {
  key: string;
  role: "user" | "assistant" | "system";
  content: string;
  variant: "borderless" | "filled" | "outlined" | "shadow";
} {
  const variant =
    message.variant === "terminal"
      ? "borderless"
      : message.variant === "thinking" || message.variant === "tool"
        ? "outlined"
        : message.role === "user"
          ? "filled"
          : "borderless";
  return { key: message.key, role: message.role, content: message.content, variant };
}

export function Chat({ sessionId, agentId }: { sessionId: string | null; agentId: string | null }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [draft, setDraft] = useState("");
  const bodyRef = useRef<HTMLDivElement>(null);
  // T-d04 接线（泳道合并）：轮末查最近结算批次展示实际消耗（estimated→final 由云端标注）
  const [roundCost, setRoundCost] = useState<string | null>(null);
  const seqRef = useRef(0);
  const nextKey = () => `m-${(seqRef.current += 1)}`;

  // H-4 生产接线：挂载按路由参数开启官方 SSE 流；卸载（切页/退出）关闭流
  useEffect(() => {
    if (sessionId === null || agentId === null) return;
    const chat = window.uwork.chat; // 捕获引用：卸载清理不依赖运行期桥是否仍可用
    void chat.open(sessionId, agentId);
    return () => {
      void chat.close(sessionId);
    };
  }, [sessionId, agentId]);

  useEffect(() => {
    const off = window.uwork.chat.onEvent(
      (sessionIdOfEvent: string, event: { kind?: string; [k: string]: unknown }) => {
        if (sessionIdOfEvent !== sessionId) return;
        const kind = String(event.kind ?? "");
        if (kind === "uwork.interrupted") {
          setStreaming(false);
          setMessages((prev) => [
            ...prev,
            {
              key: nextKey(),
              role: "system",
              content: "已打断（本轮按已产生用量结算收尾）",
              variant: "terminal",
            },
          ]);
          return;
        }
        if (kind === "reply_started" || kind === "reply_start") {
          setStreaming(true);
          return;
        }
        if (kind === "reply_finished" || kind === "reply_end") {
          setStreaming(false);
          void window.uwork.billing.ledger(0, 1).then((result) => {
            const body = (result.body ?? {}) as {
              items?: Array<{
                credits?: string | number;
                precision?: string;
                type?: string;
              }>;
            };
            // H-5：服务端真形为 entry_type AS type（MeBillingController §5.9）——按 type 匹配
            const latest = body.items?.find((item) => item.type === "consume");
            if (latest != null) {
              setRoundCost(
                `${latest.credits ?? "—"} 积分（${
                  latest.precision === "estimated" ? "在途估算" : "实测"
                }）`,
              );
            }
          });
          return;
        }
        const payload = (event.payload ?? {}) as Record<string, unknown>;
        const text = typeof payload.text === "string" ? payload.text : "";
        if (kind === "thinking" || kind === "reasoning") {
          if (text) {
            setMessages((prev) => [
              ...prev,
              {
                key: nextKey(),
                role: "assistant",
                content: `思考：${text}`,
                variant: "thinking",
                collapsible: true,
              },
            ]);
          }
          return;
        }
        if (kind === "tool_call" || kind === "tool") {
          const name = typeof payload.name === "string" ? payload.name : "工具";
          setMessages((prev) => [
            ...prev,
            {
              key: nextKey(),
              role: "assistant",
              content: `工具调用：${name}`,
              variant: "tool",
              collapsible: true,
            },
          ]);
          return;
        }
        if (kind === "text" || kind === "message" || kind === "assistant") {
          if (text) {
            setMessages((prev) => [
              ...prev,
              { key: nextKey(), role: "assistant", content: text },
            ]);
          }
        }
      },
    );
    return off;
  }, [sessionId]);

  const bubbleItems = useMemo(() => messages.map(messageToBubble), [messages]);

  // 消息/结算行变化后滚到底（尾行不被输入壳遮蔽）
  useEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, roundCost]);

  const send = async (text: string) => {
    if (!sessionId || !agentId || !text.trim()) return;
    setDraft("");
    setMessages((prev) => [
      ...prev,
      { key: nextKey(), role: "user", content: text },
    ]);
    setStreaming(true);
    const outcome = await window.uwork.chat.send(sessionId, agentId, text);
    if (outcome.status !== 200) {
      setStreaming(false);
      setMessages((prev) => [
        ...prev,
        { key: nextKey(), role: "system", content: "本轮发送失败，请重试" },
      ]);
    }
  };

  const interrupt = async () => {
    if (!sessionId || !agentId) return;
    const outcome = await window.uwork.chat.interrupt(sessionId, agentId);
    if (outcome.status !== 200) {
      setMessages((prev) => [
        ...prev,
        { key: nextKey(), role: "system", content: "打断未受理，请重试" },
      ]);
    }
    // 受理后的终态行由合成事件 uwork.interrupted 驱动
  };

  const empty = messages.length === 0 && !streaming;

  return (
    <XProvider>
      <div className="uw-chat">
        <div className="uw-chat-head uw-drag">
          <span className={`uw-chat-dot${streaming ? "" : " uw-chat-dot-idle"}`} aria-hidden="true" />
          <span className="uw-chat-title">{sessionId === null ? "新会话" : "会话工作台"}</span>
          <span className="uw-chat-head-spacer" />
          {streaming && (
            <Button
              danger
              size="small"
              icon={<StopOutlined />}
              aria-label="打断当前轮"
              onClick={() => void interrupt()}
            >
              停止
            </Button>
          )}
        </div>
        <div className="uw-chat-body" ref={bodyRef}>
          <div className="uw-chat-col">
            {empty ? (
              <div aria-label="新会话空态" className="uw-chat-empty">
                <BrandSeal size={56} />
                <Typography.Paragraph className="uw-chat-empty-greet">
                  你好，我是 UWork 工作台助手。选择左侧空间后直接开始，或从下面的问题入手。
                </Typography.Paragraph>
                <Prompts
                  title="预置问题"
                  items={PRESET_QUESTIONS}
                  onItemClick={(info: { data: { label?: unknown } }) => {
                    const label = info.data.label;
                    if (typeof label === "string" && label) void send(label);
                  }}
                  vertical
                />
              </div>
            ) : (
              <Bubble.List
                items={bubbleItems}
                role={{
                  user: { placement: "end" },
                  assistant: {
                    placement: "start",
                    avatar: (
                      <span className="uw-chat-ai-avatar">
                        <ThunderboltOutlined />
                      </span>
                    ),
                  },
                  system: { placement: "start" },
                }}
              />
            )}
            {/* T-d04 轮次消耗尾部：同一 reply_id 结算批次（最近消费行，精度标注） */}
            {messages.length > 0 && (
              <Typography.Text className="uw-round-cost" data-testid="round-cost-tail">
                本轮消耗：{roundCost ?? "——（结算中）"}
              </Typography.Text>
            )}
          </div>
        </div>
        <div className="uw-chat-composer">
          <div className="uw-composer-shell">
            <Sender
              value={draft}
              onChange={setDraft}
              placeholder={sessionId === null ? "请先选择或创建会话" : "输入内容，Enter 发送"}
              disabled={sessionId === null || agentId === null}
              onSubmit={(value) => void send(value)}
            />
          </div>
        </div>
      </div>
    </XProvider>
  );
}
