/** AskUser 问答卡（2026-12-01 五轮反馈 §10.6/§17；2026-12-06 R9 一次一题）。

- 形制同权限卡：header chip＋题干＋选项按钮组（multi_select＝多选勾选）＋
  「Other」自由文本输入（官方语义：用户总可用 Other 自由作答，不自带 Other 选项）；
- **一次仅渲染当前一题**（跨 ask 块扁平有序）：卡头右侧左/右细箭头＋「i/N」指示切换，
  单选点选项＝选定＋自动前进（末题停留），多选/Other 由本题 footer「下一题」确认前进，
  末题 footer＝「提交回答」；导航切换保留草稿；
- 卡面不直接终止 Agent（打断入口在发送框与权限卡）；footer 次按钮「无偏好」＝整包空答
  （官方 AskUserAnswer 空答合法，Agent 不终止、按用户未作答自行判断）；
- **整包一次提交**（官方协议要求原子校验，不得逐问发送）；submitting 防重；
- 失败回退＝ask 块保持 pending、卡片恢复可交互（Chat.tsx revertSubmittedToPending
  同形制）。
- 只收 questions 白名单结构（main 投影载荷），路径/凭证/原始报文不进 renderer。
*/

import { useEffect, useRef, useState } from "react";
import { Button, Input, Typography } from "antd";
import { QuestionCircleOutlined } from "@ant-design/icons";
import { IconChevronLeft, IconChevronRight } from "../../components/ui/ChevronIcon";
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
  /** 请求在途临时收起（组件不卸载，保留 draft/currentIndex）。 */
  hidden?: boolean;
}

export function AskUserCard({
  asks, submitting, onSubmit, hidden = false,
}: AskUserCardProps) {
  const [drafts, setDrafts] = useState<Record<string, AnswerDraft>>({});
  const [currentIndex, setCurrentIndex] = useState(0);
  const optionsRef = useRef<HTMLDivElement>(null);

  const flat = asks.flatMap((ask) =>
    ask.questions.map((question) => ({
      ask,
      question,
      key: answerKey(ask.tool_call_id, question.question),
    })),
  );
  const total = flat.length;
  const askSignature = flat.map((item) => item.key).join("\n");
  useEffect(() => {
    setCurrentIndex(0);
  }, [askSignature]);

  const draftOf = (key: string): AnswerDraft => drafts[key] ?? { selected: [], other: "" };
  const setDraft = (key: string, next: AnswerDraft): void => {
    setDrafts((prev) => ({ ...prev, [key]: next }));
  };

  const goTo = (next: number): void => {
    setCurrentIndex(Math.max(0, Math.min(next, total - 1)));
  };

  const toggleOption = (
    key: string,
    question: AskQuestion,
    label: string,
    questionIndex: number,
  ): void => {
    if (submitting) return;
    const draft = draftOf(key);
    if (question.multi_select) {
      const selected = draft.selected.includes(label)
        ? draft.selected.filter((item) => item !== label)
        : [...draft.selected, label];
      setDraft(key, { ...draft, selected });
      return;
    }
    setDraft(key, { ...draft, selected: [label] });
    goTo(questionIndex + 1);
  };

  /** 单选 radiogroup 方向键：在选项间移动并让选中随焦点移动，不立即提交/前进。 */
  const moveRadioSelection = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    optionIndex: number,
    question: AskQuestion,
    entryKey: string,
  ): void => {
    if (submitting) return;
    const step = event.key === "ArrowDown" || event.key === "ArrowRight"
      ? 1
      : event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const count = question.options.length;
    if (count === 0) return;
    const nextIndex = (optionIndex + step + count) % count;
    setDraft(entryKey, { ...draftOf(entryKey), selected: [question.options[nextIndex].label] });
    const radios = optionsRef.current?.querySelectorAll<HTMLElement>('[role="radio"]');
    radios?.[nextIndex]?.focus();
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

  const submitEmpty = (): void => {
    if (submitting) return;
    onSubmit(asks.map((ask) => ({
      tool_call_id: ask.tool_call_id,
      answers: ask.questions.map((question) => ({
        question: question.question,
        selected: [],
        other: null,
      })),
    })));
  };

  const footAction = (questionIndex: number): void => {
    if (submitting) return;
    if (questionIndex < total - 1) {
      goTo(questionIndex + 1);
      return;
    }
    submit();
  };

  const hasPending = asks.some((ask) => ask.state === "pending");

  if (total === 0) return null;
  const index = Math.min(currentIndex, total - 1);
  const entry = flat[index];
  const draft = draftOf(entry.key);
  const sourceName = asks.flatMap((item) => (
    item.source_subagent !== undefined
      ? [item.source_subagent.agent_name !== "" ? item.source_subagent.agent_name : "子 Agent"]
      : []
  ))[0] ?? "";

  return (
    <section className="uw-askuser-card" aria-label="等待回答" hidden={hidden}
      data-submitting={submitting ? "true" : "false"} >
      <div className="uw-askuser-head">
        <QuestionCircleOutlined className="uw-askuser-icon" />
        <Typography.Text strong>Agent 需要你的回答</Typography.Text>
        {sourceName !== "" && <span className="uw-hitl-source">子 Agent · {sourceName}</span>}
        <div className="uw-askuser-nav">
          <Button size="small" type="text" aria-label="上一问"
            icon={<IconChevronLeft />} disabled={index === 0}
            onClick={() => goTo(index - 1)} />
          <span className="uw-askuser-position">{index + 1}/{total}</span>
          <Button size="small" type="text" aria-label="下一问"
            icon={<IconChevronRight />} disabled={index === total - 1}
            onClick={() => goTo(index + 1)} />
        </div>
      </div>
      <div className="uw-askuser-question">
        <div className="uw-askuser-q-head">
          <span className="uw-askuser-chip">{entry.question.header}</span>
          <span className="uw-askuser-q-text">{entry.question.question}</span>
        </div>
        {entry.question.context !== null && entry.question.context !== "" && (
          <Typography.Text type="secondary" className="uw-askuser-context">
            {entry.question.context}
          </Typography.Text>
        )}
        <div className="uw-askuser-options" ref={optionsRef} role={entry.question.multi_select ? "group" : "radiogroup"}
          aria-label={entry.question.question}>
          {(() => {
            const multi = entry.question.multi_select;
            const selectedOptionIndex = entry.question.options
              .findIndex((option) => draft.selected.includes(option.label));
            return entry.question.options.map((option, optionIndex) => {
              const selected = draft.selected.includes(option.label);
              const recommended = isRecommendedLabel(option.label);
              const tabbable = selectedOptionIndex >= 0 ? optionIndex === selectedOptionIndex : optionIndex === 0;
              return (
                <button
                  key={option.label}
                  type="button"
                  role={multi ? undefined : "radio"}
                  className={`uw-askuser-option${selected ? " is-selected" : ""}`}
                  aria-pressed={multi ? selected : undefined}
                  aria-checked={multi ? undefined : selected}
                  tabIndex={multi ? undefined : tabbable ? 0 : -1}
                  disabled={submitting}
                  title={option.description}
                  onClick={() => toggleOption(entry.key, entry.question, option.label, index)}
                  onKeyDown={multi
                    ? undefined
                    : (event) => moveRadioSelection(event, optionIndex, entry.question, entry.key)}
                >
                  <span className={`uw-askuser-indicator is-${multi ? "checkbox" : "radio"}${selected ? " is-on" : ""}`} aria-hidden="true" />
                  <span className="uw-askuser-option-body">
                    <span className="uw-askuser-option-label">
                      {displayLabel(option.label)}
                      {recommended && <span className="uw-askuser-recommended">推荐</span>}
                    </span>
                    <span className="uw-askuser-option-desc">{option.description}</span>
                  </span>
                </button>
              );
            });
          })()}
        </div>
        <Input
          className="uw-askuser-other"
          aria-label={`其他（自由作答）：${entry.question.question}`}
          placeholder="其他…（自由作答）"
          disabled={submitting}
          value={draft.other}
          onChange={(event) => setDraft(entry.key, { ...draft, other: event.target.value })}
          onKeyDown={(event) => {
            // 中文输入法确认候选词的回车不当作提交
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") footAction(index);
          }}
        />
        <div className="uw-askuser-foot">
          <Button type="text" aria-label="无偏好" disabled={submitting || !hasPending} onClick={submitEmpty}>
            无偏好
          </Button>
          {index < total - 1 ? (
            <Button type="primary" aria-label="下一题" disabled={submitting} onClick={() => footAction(index)}>
              下一题
            </Button>
          ) : (
            <Button type="primary" aria-label="提交回答" disabled={submitting || !hasPending} onClick={submit}>
              {submitting ? "提交中…" : "提交回答"}
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}

function answerKey(toolCallId: string, question: string): string {
  return `${toolCallId}::${question}`;
}

/** LLM 推荐约定：原 label 末尾 `(Recommended)` / `（推荐）`；仅显示派生，不默认选中。 */
const RECOMMENDED_SUFFIX = /\s*[（(](?:recommended|推荐)[)）]\s*$/i;

function isRecommendedLabel(label: string): boolean {
  return RECOMMENDED_SUFFIX.test(label);
}

function displayLabel(label: string): string {
  return label.replace(RECOMMENDED_SUFFIX, "");
}