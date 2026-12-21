// 渠道抽屉表格几何单源：抽屉宽 880 → 内容区 832；候选表与已添加模型表共用该宽度。
// 列宽之和必须等于内容区宽：表头容器 overflow hidden、表体可见溢出，宽度不等即出现表头与表体列错位。

/** 渠道抽屉宽度（渠道三步共用单抽屉）。 */
export const CHANNEL_DRAWER_WIDTH = 880;

/** 抽屉内容区宽＝抽屉宽 − 左右内边距 24×2。 */
export const CHANNEL_CONTENT_WIDTH = CHANNEL_DRAWER_WIDTH - 48;

/** 候选表列宽：勾选／上游模型 ID／平台模型 ID。 */
export const CANDIDATE_COLUMNS = {
  selection: 48,
  upstream: 220,
  platform: 180,
  capability: 192,
  context: 96,
  output: 96,
} as const;

/** 已添加模型表列宽：平台模型 ID／上游模型 ID／能力／操作。 */
export const ADDED_COLUMNS = {
  platformId: 160,
  upstream: 140,
  capability: 160,
  context: 84,
  output: 84,
  thinking: 124,
  actions: 80,
} as const;

/** 列表滚动区高度（表格内部滚动，抽屉体只滚上方固定区）。 */
export const CANDIDATE_LIST_HEIGHT = 360;
export const ADDED_LIST_HEIGHT = 240;
