const label = (values: Record<string, string>) => (value: string | null | undefined): string =>
  value == null ? "其他" : values[value] ?? "其他";

export const ledgerSourceLabel = label({
  trial: "体验套餐", first: "首购", renewal: "续费发放", upgrade: "升级", purchase: "套餐购买",
  bonus: "赠送", transition: "代开", compensation: "调整", grant: "赠送", adjustment: "调整",
});
export const ledgerTypeLabel = label({
  grant: "发放", consume: "消费", expire: "过期", adjust: "调整", platform_covered: "平台尾差",
});
export const ledgerRefLabel = label({
  memory: "记忆整理", compaction: "历史压缩", title: "标题生成", embedding: "文档嵌入",
  rerank: "结果重排", asr: "语音转写", session: "会话调用", search: "联网搜索",
});
export const subscriptionStatusLabel = label({
  active: "生效中", past_due: "续费逾期", canceled: "已退订", expired: "已到期", pending: "待生效",
});
export const orgRoleLabel = label({ owner: "所有者", admin: "管理员", member: "成员" });
export const orgStatusLabel = label({ active: "生效中", archived: "已归档", deleted: "已删除", suspended: "已停用" });
export const capabilityOriginLabel = label({
  marketplace: "能力市场", organization: "组织分发", custom: "自定义",
  plugin_component: "插件补装", builtin: "内置",
  // 能力级来源真源（server source_type）：外部市场同步与手工/MCP 导入
  skillhub: "SkillHub", modelscope: "魔搭", mcp: "MCP 导入", manual: "手工创建",
});
export const expertStatusLabel = label({
  authorized: "已授权", unauthorized: "缺授权", pending: "待授权", installed: "已安装",
  enabled: "已启用", disabled: "已停用", error: "授权异常",
});
export const sessionStatusLabel = label({
  idle: "空闲", sending: "发送中", running: "运行中", awaiting_confirmation: "等待确认", failed: "失败",
});
export const billingCycleLabel = label({ monthly: "月付", yearly: "年付", one_time: "一次性" });
export const precisionLabel = label({ estimated: "在途估算", final: "最终实测" });

/** 侧栏空间分组的稳定内部 ID；界面展示名只经 SPACE_GROUP_LABELS 取得，禁止用中文文案当状态键。 */
export const SPACE_GROUP_IDS = {
  recentTasks: "recent_tasks",
  workspaces: "workspaces",
} as const;

/** 内部 ID → 展示名的唯一映射；新增分组先在这里登记。 */
export const SPACE_GROUP_LABELS: Record<string, string> = {
  [SPACE_GROUP_IDS.recentTasks]: "最近任务",
  [SPACE_GROUP_IDS.workspaces]: "工作空间",
};

/** 空分组卡片内的空态提示文案（与分组展示名同表登记）。 */
export const SPACE_GROUP_EMPTY_TEXT: Record<string, string> = {
  [SPACE_GROUP_IDS.recentTasks]: "暂无任务",
  [SPACE_GROUP_IDS.workspaces]: "暂无工作空间",
};

/** 无归属空间会话的回退展示名（聊天标题栏、会话详情）。 */
export const DEFAULT_SPACE_LABEL = "任务默认工作空间";
