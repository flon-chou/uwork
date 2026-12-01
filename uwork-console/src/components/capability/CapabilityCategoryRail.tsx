// 能力市场左侧分类导航栏（三 Tab 共用；§3.17 交互口径）。
// 单选：点选互斥、再点取消回「全部」；命中类别数 < 2 时整栏不渲染；不渲染「未分类」入口
// （AC 现状仅哨兵供过滤，不凭空补造）。字典只读云端、禁前端硬编码兜底类目。

import {Button, Flex, Typography, theme} from 'antd';
import {useQuery} from '@tanstack/react-query';
import {listCategories, type CapabilityKind} from '@/api/capabilityCategories';

export default function CapabilityCategoryRail({
  kind,
  value,
  onChange,
}: {
  kind: CapabilityKind;
  value: string | null;
  onChange: (code: string | null) => void;
}) {
  const {token} = theme.useToken();
  const categories = useQuery({
    queryKey: ['capability-categories', 'rail', kind],
    queryFn: () => listCategories(kind),
    select: data => data.filter(item => item.status === 'published'),
  });
  const items = categories.data ?? [];

  // 命中 < 2 整栏不渲染（避免「只有未分类」的死面）
  if (items.length < 2) {
    return null;
  }

  const railItem = (code: string | null, label: string) => {
    const active = value === code;
    return (
      <Button
        key={code ?? 'all'}
        type="text"
        block
        aria-pressed={active}
        onClick={() => onChange(active ? null : code)}
        style={{
          justifyContent: 'flex-start',
          paddingInline: token.paddingSM,
          color: active ? token.colorPrimaryText : token.colorText,
          background: active ? token.colorPrimaryBg : undefined,
        }}>
        {label}
      </Button>
    );
  };

  return (
    <aside aria-label="能力类别" style={{width: 168, flex: 'none'}}>
      <Typography.Text
        type="secondary"
        style={{
          display: 'block',
          paddingInline: token.paddingSM,
          marginBottom: token.marginXS,
        }}>
        能力类别
      </Typography.Text>
      <Flex vertical gap={token.marginXXS}>
        {railItem(null, '全部')}
        {items.map(item => railItem(item.code, item.label))}
      </Flex>
    </aside>
  );
}