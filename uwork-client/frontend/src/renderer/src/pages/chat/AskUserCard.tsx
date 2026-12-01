/** AskUser 问答卡（2026-12-01 五轮反馈 §10.6/§17）：占据发送框位置的卡面。

- 形制同权限卡：header chip＋题干＋选项按钮组（multi_select＝多选勾选）＋
  「Other」自由文本输入（官方语义：用户总可用 Other 自由作答，不自带 Other 选项）；
- **整包一次提交**（官方协议要求原子校验，不得逐问发送）；submitting 防重；
- 失败回退＝ask 块保持 pending、卡片恢复可交互（Chat.tsx revertSubmittedToPending
  同形制）；卡头保留「打断」入口。
- 只收 questions 白名单结构（main 投影载荷），路径/凭证/原始报文不进 renderer。
*/

import { useState } from "react";
import { Button, Typography } from "antd";
import { QuestionCircleOutlined, StopOutlined } from "@ant-design/icons";
import type { AskBlock, AskQuestion } from "./model";

/** 单问本地作答（选中标签集合＋自由文本）。 */
type AnswerDraft = { selected: string[]; other: string };

export interface AskUserCardProps {
  /** 待答问答块（state=pending；answered 块不入卡，由执行链行呈现）。 */
  asks: AskBlock[];
  /** 提交中（防重：按钮与选项禁交互）。 */
  submitting: boolean;
  /** 整包提交（Chat.tsx 调 chat.answer；失败由其回退 pending 并复位 submitting）。 */
  onSubmit: (payload: Array<{
    tool_call_id: string;
    answers: Array<{ question: string; selected: string[]; other: string | null }>;
  }>) => void;
  onInterrupt: () => void;
}

export function AskUserCard({ asks, submitting, onSubmit, onInterrupt }: AskUserCardProps) {
  const [drafts, setDrafts] = useState<Record<string, AnswerDraft>>({});
  const draftOf = (key: string): AnswerDraft => drafts[key] ?? { selected: [], other: "" };
  const setDraft = (key: string, next: AnswerDraft): void => {
    setDrafts((prev) => ({ ...prev, [key]: next }));
  };

  const toggleOption = (key: string, label: string, multiSelect: boolean): void => {
    if (submitting) return;
    const current = draftOf(key);
    if (multiSelect) {
      const selected = current.selected.includes(label)
        ? current.selected.filter((item) => item !== label)
        : [...current.selected, label];
      setDraft(key, { ...current, selected });
      return;
    }
    // 单选：再点已选项＝取消
    const selected = current.selected.includes(label) ? [] : [label];
    setDraft(key, { ...current, selected });
  };

  const submit = (): void => {
    if (submitting) return;
    onSubmit(asks.map((ask) => ({
      tool_call_id: ask.tool_call_id,
      answers: ask.questions.map((question: AskQuestion) => {
        const draft = draftOf(answerKey(ask.tool_call_id, question.question));
        return {
          question: question.question,
          selected: draft.selected,
          other: draft.other.trim() !== "" ? draft.other.trim() : null,
        };
      }),
    })));
  };

  const hasPending = asks.some((ask) => ask.state === "pending");

  return (
    <section className="uw-askuser-card" aria-label="等待回答" data-submitting={submitting ? "true" : "false"}>
      <div className="uw-askuser-head">
        <QuestionCircleOutlined className="uw-askuser-icon" />
        <Typography.Text strong>Agent 需要你的回答</Typography.Text>
        <Button size="small" type="text" className="uw-askuser-stop"
          icon={<StopOutlined />} aria-label="打断当前轮" onClick={onInterrupt} />
      </div>
      {asks.map((ask) => ask.questions.map((question) => {
        const key = answerKey(ask.tool_call_id, question.question);
        const draft = draftOf(key);
        return (
          <div key={key} className="uw-askuser-question">
            <div className="uw-askuser-q-head">
              <span className="uw-askuser-chip">{question.header}</span>
              <span className="uw-askuser-q-text">{question.question}</span>
            </div>
            {question.context !== null && question.context !== "" && (
              <Typography.Text type="secondary" className="uw-askuser-context">
                {question.context}
              </Typography.Text>
            )}
            <div className="uw-askuser-options" role={question.multi_select ? "group" : "radiogroup"}
              aria-label={question.question}>
              {question.options.map((option) => {
                const selected = draft.selected.includes(option.label);
                return (
                  <button
                    key={option.label}
                    type="button"
                    className={`uw-askuser-option${selected ? " is-selected" : ""}`}
                    aria-pressed={question.multi_select ? selected : undefined}
                    aria-checked={question.multi_select ? undefined : selected}
                    disabled={submitting}
                    title={option.description}
                    onClick={() => toggleOption(key, option.label, question.multi_select)}
                  >
                    <span className="uw-askuser-option-label">{option.label}</span>
                    <span className="uw-askuser-option-desc">{option.description}</span>
                  </button>
                );
              })}
            </div>
            <input
              className="uw-askuser-other"
              aria-label={`其他（自由作答）：${question.question}`}
              placeholder="其他…（自由作答）"
              disabled={submitting}
              value={draft.other}
              onChange={(event) => setDraft(key, { ...draft, other: event.target.value })}
            />
          </div>
        );
      }))}
      <div className="uw-askuser-actions">
        <Button type="primary" aria-label="提交回答" disabled={submitting || !hasPending} onClick={submit}>
          {submitting ? "提交中…" : "提交回答"}
        </Button>
      </div>
    </section>
  );
}

function answerKey(toolCallId: string, question: string): string {
  return `${toolCallId}::${question}`;
}
