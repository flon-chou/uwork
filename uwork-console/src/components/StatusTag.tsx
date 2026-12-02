// StatusTag 统一状态注册表（console-ui.md §6.1）：状态＝图标形状 + 颜色共同表达，终态弱化；
// 各页一律消费本注册表，禁再各自抄色映射（UI-8：6 处重复 STATUS_TAG 清零）。
// 形态走市场单源 recipe（market.css `.mk-chip` 22px 胶囊 / 11px）；tone 为语义基调，
// 默认由状态映射，显式传入可覆盖（图标仍按状态取形）。

import {
  CheckCircleFilled,
  ClockCircleFilled,
  CloseCircleFilled,
  EditFilled,
  MinusCircleFilled,
} from '@ant-design/icons';
import {Tag} from 'antd';
import type {ReactNode} from 'react';
import {useThemeMode} from '@/theme/ThemeProvider';
import '@/theme/market.css';

type Semantic = 'draft' | 'published' | 'pending' | 'failed' | 'retired';

/** 胶囊基调（与 market.css `.mk-chip--*` 对应）。 */
export type StatusTagTone = 'primary' | 'neutral' | 'muted' | 'success' | 'warning' | 'error';

interface SemanticSpec {
  icon: ReactNode;
  tone: StatusTagTone;
}

const SEMANTIC: Record<Semantic, SemanticSpec> = {
  draft: {icon: <EditFilled />, tone: 'neutral'},
  // F-01：11px 小字按有效合成背景 ≥4.5——文字/底色一律取 market.css 配方 token
  // （--mk-*-fg 已按 AA 收深），不再用 antd 原生色或内联覆盖
  published: {icon: <CheckCircleFilled />, tone: 'success'},
  pending: {icon: <ClockCircleFilled />, tone: 'warning'},
  failed: {icon: <CloseCircleFilled />, tone: 'error'},
  // 终态弱化：低饱和中性（Tertiary ≥4.5），减号形图标
  retired: {icon: <MinusCircleFilled />, tone: 'muted'},
};

/** 原始状态值 → 语义分类（注册表单源；新状态先登记此处再使用）。 */
const CLASSIFY: Record<string, Semantic> = {
  draft: 'draft',
  published: 'published',
  active: 'published',
  accepted: 'published',
  pending: 'pending',
  failed: 'failed',
  frozen: 'failed',
  retired: 'retired',
  disabled: 'retired',
  // 终态弱化组（console-ui.md §6.1 整改登记扩适用：过期/撤销/关闭/归档）
  expired: 'retired',
  revoked: 'retired',
  closed: 'retired',
  archived: 'retired',
  // 账号临时锁定（登录失败锁定，锁定期满自动解除）：时钟形/警示色（2026-11-23 运营账号页登记）
  locked: 'pending',
};

/** 原始状态值 → 界面文案（各页一致用语；未登记原样回显）。 */
const LABELS: Record<string, string> = {
  draft: '草稿',
  published: '已发布',
  active: '启用',
  accepted: '已接受',
  pending: '待处理',
  failed: '失败',
  frozen: '已冻结',
  retired: '已下架',
  disabled: '已停用',
  expired: '已过期',
  revoked: '已撤销',
  closed: '已关闭',
  archived: '已归档',
  locked: '已锁定',
};

/** tone → market.css 变量（token 声明；内联仅引用变量，防 antd 包裹样式覆盖 chip 配色）。 */
const TONE_STYLE: Record<StatusTagTone, {color: string; background: string}> = {
  primary: {color: 'var(--mk-primary-text)', background: 'var(--mk-primary-soft)'},
  neutral: {color: 'var(--mk-text-secondary)', background: 'var(--mk-bg-subtle)'},
  muted: {color: 'var(--mk-text-tertiary)', background: 'var(--mk-bg-subtle)'},
  success: {color: 'var(--mk-success-fg)', background: 'var(--mk-success-bg)'},
  warning: {color: 'var(--mk-warning-fg)', background: 'var(--mk-warning-bg)'},
  error: {color: 'var(--mk-error-fg)', background: 'var(--mk-error-bg)'},
};

export function classifyStatus(status: string): Semantic {
  return CLASSIFY[status] ?? 'draft';
}

export default function StatusTag({
  status,
  label,
  tone,
}: {
  status: string;
  label?: string;
  tone?: StatusTagTone;
}) {
  const {resolved} = useThemeMode();
  const spec = SEMANTIC[classifyStatus(status)];
  const resolvedTone = tone ?? spec.tone;
  const tint = TONE_STYLE[resolvedTone];
  // F-01：11px 小字颜色取 market.css 变量（同色相收深到 AA）；内联仅引用变量，禁字面色值。
  // M4：标签自持 data-mk-theme——市场外的暗色页（账号/总览/迁移/专家）没有市场根节点，
  // 由标签自身承载暗色变量作用域，避免落回 :root 浅色底造成对比冲突。
  return (
    <Tag
      data-mk-theme={resolved}
      icon={spec.icon}
      className={`mk-chip mk-chip--${resolvedTone}`}
      style={{color: tint.color, background: tint.background, borderColor: 'transparent'}}>
      {label ?? LABELS[status] ?? status}
    </Tag>
  );
}