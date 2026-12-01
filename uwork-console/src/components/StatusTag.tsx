// StatusTag 统一状态注册表（console-ui.md §6.1）：状态＝图标形状 + 颜色共同表达，终态弱化；
// 各页一律消费本注册表，禁再各自抄色映射（UI-8：6 处重复 STATUS_TAG 清零）。

import {
  CheckCircleFilled,
  ClockCircleFilled,
  CloseCircleFilled,
  EditFilled,
  MinusCircleFilled,
} from '@ant-design/icons';
import {Tag, theme} from 'antd';
import type {ReactNode} from 'react';

type Semantic = 'draft' | 'published' | 'pending' | 'failed' | 'retired';

interface SemanticSpec {
  icon: ReactNode;
  /** 文字色与底色（token 派生，禁硬编码色值） */
  color: (token: Record<string, string>) => string;
  background: (token: Record<string, string>) => string;
}

const SEMANTIC: Record<Semantic, SemanticSpec> = {
  draft: {
    icon: <EditFilled />,
    color: token => token.colorTextSecondary,
    background: token => token.colorFillTertiary,
  },
  published: {
    icon: <CheckCircleFilled />,
    color: token => token.colorSuccess,
    background: token => token.colorSuccessBg,
  },
  pending: {
    icon: <ClockCircleFilled />,
    color: token => token.colorWarning,
    background: token => token.colorWarningBg,
  },
  failed: {
    icon: <CloseCircleFilled />,
    color: token => token.colorError,
    background: token => token.colorErrorBg,
  },
  // 终态弱化：低饱和中性（Tertiary ≥4.5），减号形图标，不用跌破 AA 的浅文字
  retired: {
    icon: <MinusCircleFilled />,
    color: token => token.colorTextTertiary,
    background: token => token.colorFillTertiary,
  },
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

export function classifyStatus(status: string): Semantic {
  return CLASSIFY[status] ?? 'draft';
}

export default function StatusTag({status, label}: {status: string; label?: string}) {
  const {token} = theme.useToken();
  const tokens = token as unknown as Record<string, string>;
  const spec = SEMANTIC[classifyStatus(status)];
  return (
    <Tag
      icon={spec.icon}
      style={{
        color: spec.color(tokens),
        background: spec.background(tokens),
        borderColor: spec.background(tokens),
      }}>
      {label ?? LABELS[status] ?? status}
    </Tag>
  );
}
