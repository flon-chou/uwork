// 控件几何单源（A1 债务收敛；console-ui.md §4.1）：feature 页不写裸数字样式，
// 控件定宽/测宽引用此处具名值；数值与既有版式一一对应（几何零漂移）。

export const CONTROLS = {
  /** 表格窄列下限 */
  cell: 100,
  /** 窄选择器（类型/状态筛选） */
  selectorSm: 120,
  /** 行内短输入（渠道前缀等） */
  inputSm: 140,
  /** 日期列/短选择器 */
  fieldSm: 180,
  /** 精确检索输入（模型/渠道 ID、主题触发器） */
  inputMd: 200,
  /** 表单字段测宽下限（时间/数值输入） */
  fieldMd: 220,
  /** ID 检索输入（供应商选择、成员检索） */
  inputLg: 240,
  /** 协议/成本供应商选择器 */
  inputXl: 260,
  /** 表单控件测宽（四维价格、迁移组织 ID、对账筛选） */
  fieldLg: 280,
  /** 开通向导字段列 */
  wizardField: 320,
  /** 向导字段列（组织信息输入组） */
  wizardColumn: 360,
  /** 登录卡宽 */
  loginCard: 380,
  /** 说明文字最大测宽（Alert description / ellipsis 文本） */
  measure: 480,
  /** 连接器凭证键名输入宽 */
  credentialKey: 190,
  /** 连接器请求头名输入宽 */
  credentialHeader: 180,
  /** 连接器凭证前缀输入宽 */
  credentialPrefix: 150,
  /** 连接器凭证用途说明最小宽 */
  credentialDescMin: 150,
} as const;
