import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const frontend = path.join(root, "uwork-client/frontend");
const scanRoots = ["src/main", "src/preload", "src/renderer/src"].map((item) =>
  path.join(frontend, item),
);
const failures = [];

function files(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : files(full);
    if (/\.test\.(ts|tsx)$/.test(entry.name)) return [];
    return /\.(ts|tsx|css|html)$/.test(entry.name) ? [full] : [];
  });
}

const productionFiles = scanRoots.flatMap(files);
const forbidden = [
  // ChatMessage 名称退役项取消（2026-12-01 Task 19）：聊天窗口重设计 §5.2 把新消息外层
  // 模型重新命名为 ChatMessage（schema_version/blocks/lifecycle 新形状，T12 重写），
  // 旧手写实现已删；防回流改由「旧流归约器」行的旧符号名承担。
  ["旧事件字段", /\bevent\.(kind|payload)\b/],
  ["旧流事件", /\b(reply_started|reply_finished)\b/],
  ["旧会话 IPC", /\bchat:enter\b|\benterChat\s*\(|\buseEnterChat\b|\bplanEnter\b/],
  ["旧位置参数发送", /\bchat\.send\(\s*(?:sessionId\s*,|["'\d])/],
  ["概览页", /\/home\b|Home\.tsx|home\.css/],
  ["旧导航常量", /\b(NAV_GROUPS|ACCOUNT_ITEMS)\b/],
  // 旧侧栏折叠＝64px 双分支渲染形态（T13 起首帧缓存键 uw-sidebar-collapsed 为新契约，见 shell 整改计划）
  ["旧侧栏折叠", /width:\s*64px/],
  ["皮肤轴", /theme\/skins|\bskins\.ts\b|\bthemeStore\b|appearance\.theme/],
  ["独立升级页", /\bPlanUpgrade\b/],
  ["旧输入卡圆角变量", /--uw-radius-surface/],
  ["旧 Enter 发送标签", /<Tag\b[^>]*>\s*Enter 发送\s*<\/Tag>/],
  ["旧 Sender 动作按钮", /ant-sender-actions-btn/],
  ["旧工作空间重命名 IPC", /\bworkspace:rename\b|\bworkspace\.rename\s*\(/],
  // 会话迁移整链下线（2026-11-29 用户裁定）：IPC、内核端点路径与专属错误码都不得回流
  ["旧会话迁移入口", /\bworkspace:migrate\b|\bworkspace\.migrate\s*\(|\bmigrate:\s*\([^)]*sessionId|\/migrate\b|SPACE_MIGRATE_FORBIDDEN|SPACE_SESSION_BUSY/],
  ["手输工作空间文件夹路径", /绑定目录路径|本机目录绝对路径/],
  ["旧工作空间独立页", /["'`]\/workspace(?:[?"'`#]|$)|pages\/Workspace\.tsx|pages\/workspace\.css/],
  ["主进程原始事件载荷", /\bevent\.raw\b/],
  // ChatStreamState 为 R-20（2026-11-30）裁定的新自持有界 store 状态名，不再视为旧归约器；
  // 旧归约器防回流仍锁 applyStreamEvent/ChatStreamItem/initialChatStreamState/chatStreamReducer。
  ["旧流归约器", /\b(applyStreamEvent|ChatStreamItem|initialChatStreamState)\b|chatStreamReducer/],
  ["旧提示组件", /\b(CreditGuard|RetrievalFailureNotice|MigrationHint)\b/],
  ["旧会话行元信息", /\.uw-session-meta\b|\.uw-brand-text\b|\.uw-brand-sub\b/],
  ["旧手写会话树", /\.uw-(?:tree-group|tree-head|tree-body|space-row|space-toggle|space-count|space-manage|space-children|srow|sicon|sname|chev|chev-sm)\b|\.uw-space-node\s*\{/],
  ["旧对话占位样式", /\.uw-chat-empty-greet\b|\.uw-chat-head-spacer\b/],
  ["旧浮层配方", /\.uw-recipe-float\b|\.uw-recipe-modal\b/],
  ["全局 important 覆写", /!important/],
  ["旧组织模型常量", /\bKNOWN_MODELS\b/],
  ["重复倍率组件", /\bModelRatioColumn\b/],
  ["旧计费页", /pages\/Billing|pages\/billing\.css|["'`]\.\.\/Billing["'`]/],
  ["旧查询键", /["'`](?:billing-balance|me-subscription|billing-plans|me-ledger)["'`]|\["chat",\s*"sidebar"\]/],
  ["旧密码强度实现", /\bpasswordStrength\b/],
  ["弃用列表组件", /<List\b/],
  ["弃用 Alert 属性", /<Alert\b[^>]*\bmessage\s*=/s],
  ["弃用 Space 属性", /<Space\b[^>]*\bdirection\s*=/s],
  // 旧能力导入整链退役（US-CLI-48；2026-12 基础设置补齐轮）：向导、桥接、旧根探测与
  // 内核旧端点均不得回流；正常 zip/目录导入、第三方同步、专家创建与组织迁入不在此列。
  ["旧导入向导", /\bMigrationWizard\b/],
  ["旧导入桥接", /\bmigration:(?:scan|import|hint|dismissHint)\b/],
  ["旧导入根探测", /\b(legacyRootHint|defaultLegacyRoot)\b/],
  ["旧导入内核端点", /\/v1\/capabilities\/migration\//],
  ["旧导入载荷字段", /\blegacy_path\b/],
];

for (const file of productionFiles) {
  const source = readFileSync(file, "utf8");
  const relative = path.relative(root, file);
  for (const [label, pattern] of forbidden) {
    if (pattern.test(source)) failures.push(`${relative}: 退役项仍存在（${label}）`);
  }
  if (relative !== "uwork-client/frontend/src/renderer/src/routes.ts"
      && /<Route\b[\s\S]*?\bpath\s*=\s*["']/.test(source)) {
    failures.push(`${relative}: routes.ts 之外存在字面路由声明`);
  }
  if (relative.endsWith("App.tsx") === false
      && relative.includes("src/renderer/src")
      && source.includes("window.uwork.auth.restore(")) {
    failures.push(`${relative}: 业务页面直接调用 auth.restore`);
  }
  if (source.includes("window.uwork.billing.createOrder(")
      && relative !== "uwork-client/frontend/src/renderer/src/components/PlanPurchaseFlow.tsx") {
    failures.push(`${relative}: 套餐下单调用点不在 PlanPurchaseFlow`);
  }
  if (/\binterface\s+StreamEvent\b|\btype\s+StreamEvent\s*=/.test(source)
      && relative !== "uwork-client/frontend/src/shared/chat-events.ts") {
    failures.push(`${relative}: StreamEvent 声明不在共享模块`);
  }
  if (relative.endsWith("pages/settings/ModelsPreferencesPage.tsx")
      && /<select\b|type=["']range["']/.test(source)) {
    failures.push(`${relative}: 模型偏好仍使用原生控件`);
  }
}

for (const retired of [
  "uwork-client/frontend/src/renderer/src/pages/Home.tsx",
  "uwork-client/frontend/src/renderer/src/pages/home.css",
  "uwork-client/frontend/src/renderer/src/themeStore.ts",
  "uwork-client/frontend/src/renderer/src/theme/skins.ts",
  "uwork-client/frontend/src/renderer/src/theme/skins",
  "uwork-client/frontend/src/renderer/src/pages/PlanUpgrade.tsx",
  "uwork-client/frontend/src/renderer/src/pages/Workspace.tsx",
  "uwork-client/frontend/src/renderer/src/pages/workspace.css",
  "uwork-client/frontend/src/renderer/src/pages/__tests__/Workspace.test.tsx",
  "uwork-client/frontend/src/renderer/src/pages/chatStreamReducer.ts",
  "uwork-client/frontend/src/renderer/src/pages/__tests__/chatStreamReducer.test.ts",
  "uwork-client/frontend/src/renderer/src/components/CreditGuard.tsx",
  "uwork-client/frontend/src/renderer/src/components/RetrievalFailureNotice.tsx",
  "uwork-client/frontend/src/renderer/src/components/MigrationHint.tsx",
  "uwork-client/frontend/src/renderer/src/components/ModelRatioColumn.tsx",
  "uwork-client/frontend/src/renderer/src/pages/Billing.tsx",
  "uwork-client/frontend/src/renderer/src/pages/billing.css",
  "uwork-client/frontend/src/main/migration.ts",
  "uwork-client/frontend/src/renderer/src/pages/MigrationWizard.tsx",
  "uwork-client/frontend/src/renderer/src/queries/migration.ts",
  "uwork-client/frontend/src/renderer/src/__tests__/MigrationWizard.test.tsx",
]) {
  if (existsSync(path.join(root, retired))) failures.push(`${retired}: 退役文件仍存在`);
}

if (failures.length > 0) {
  console.error("客户端零双轨门失败：");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
console.log("客户端零双轨门通过：生产源码旧引用为零，购买与路由入口唯一。");
