/** 续订游标三分支（software-design §8.17.2 / §11.17.5）。
 *
 * 快照同时提供最新事件游标与本轮起点游标；主进程随快照返回 last_known_cursor。
 * 游标对客户端不透明：只做等值判定，不排序。
 * - 无进行中轮：不补读增量（after=null），历史即完整；
 * - 最后已知游标等于本轮起点或快照最新：用最后已知游标（只补未消费部分）；
 * - 其余（空、跨轮、过期）：用本轮起点游标（可为 null：首轮尚无 checkpoint）。
 * 禁止直接用快照最新游标替代本轮起点，否则会丢进行中轮的在途输出。
 */
export interface ResumeCursorInput {
  hasCurrentRound: boolean;
  eventCursor: string | null;
  roundStartCursor: string | null;
  lastKnownCursor: string | null;
}

export function chooseResumeCursor(input: ResumeCursorInput): string | null {
  if (!input.hasCurrentRound) return null;
  const last = input.lastKnownCursor;
  if (last !== null && (last === input.roundStartCursor || last === input.eventCursor)) {
    return last;
  }
  return input.roundStartCursor;
}