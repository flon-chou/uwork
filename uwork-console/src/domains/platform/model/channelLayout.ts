// 渠道抽屉表格几何单源：抽屉宽 1120 → 内容区 1072；候选表与已添加模型表共用该宽度。
// 列宽之和必须等于内容区宽：表头容器 overflow hidden、表体可见溢出，宽度不等即出现表头与表体列错位。

/** 渠道抽屉宽度（渠道三步共用单抽屉；模型表含多列编辑控件，需 1120 档）。 */
export const CHANNEL_DRAWER_WIDTH = 1120;

/** 抽屉内容区宽＝抽屉宽 − 左右内边距 24×2。 */
export const CHANNEL_CONTENT_WIDTH = CHANNEL_DRAWER_WIDTH - 48;

/** 候选表列宽：勾选／上游模型 ID／能力标签／上下文窗口／最大输出（平台模型 ID 不展示，由服务端生成）。 */
export const CANDIDATE_COLUMNS = {
  selection: 48,
  upstream: 340,
  capability: 280,
  context: 202,
  output: 202,
} as const;

/** 已添加模型表列宽：上游模型 ID／能力／上下文窗口／最大输出／向量维度／思考档位／操作（不展示平台模型 ID）。 */
export const ADDED_COLUMNS = {
  upstream: 160,
  capability: 220,
  context: 125,
  output: 125,
  embedding: 130,
  thinking: 200,
  actions: 112,
} as const;

/** 列表滚动区高度（表格内部滚动，抽屉体只滚上方固定区）。 */
export const CANDIDATE_LIST_HEIGHT = 360;
export const ADDED_LIST_HEIGHT = 260;
