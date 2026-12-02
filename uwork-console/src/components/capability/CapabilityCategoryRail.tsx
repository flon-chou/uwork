// 能力市场左侧分类导航栏（三 Tab 共用；§3.17 交互口径）。
// 单选：点选互斥、再点取消回「全部」；命中类别数 < 2 时整栏不渲染；不渲染「未分类」入口
// （AC 现状仅哨兵供过滤，不凭空补造）。字典只读云端、禁前端硬编码兜底类目。
// 形态走市场单源 recipe：固定宽 188px、右细分隔线、选中浅色 pill＋主色文字。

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
      <button
        key={code ?? 'all'}
        type="button"
        className="mk-rail-item"
        aria-pressed={active}
        onClick={() => onChange(active ? null : code)}>
        {label}
      </button>
    );
  };

  return (
    <aside className="mk-side" aria-label="能力类别">
      <div className="mk-rail">
        <span className="mk-rail-title">能力类别</span>
        {railItem(null, '全部')}
        {items.map(item => railItem(item.code, item.label))}
      </div>
    </aside>
  );
}