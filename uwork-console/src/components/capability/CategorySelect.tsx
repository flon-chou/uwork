// 能力分类单选控件（资产创建/编辑写路径用；§3.17 单选口径）。
// 选项只读云端字典（仅 published、按 kind 过滤）；字典缺省/为空时渲染禁用占位，
// 不硬编码兜底类目。clear 清空＝未分类（落库 null）。

import {Select} from 'antd';
import {useQuery} from '@tanstack/react-query';
import {listCategories, type CapabilityKind} from '@/api/capabilityCategories';

export default function CategorySelect({
  kind,
  value,
  onChange,
  allowClear = true,
  disabled,
}: {
  kind: CapabilityKind;
  value?: string | null;
  onChange?: (code: string | null) => void;
  allowClear?: boolean;
  disabled?: boolean;
}) {
  const categories = useQuery({
    queryKey: ['capability-categories', 'select', kind],
    queryFn: () => listCategories(kind),
    select: data => data.filter(item => item.status === 'published'),
  });
  const options = (categories.data ?? []).map(item => ({
    label: item.label,
    value: item.code,
  }));

  return (
    <Select
      allowClear={allowClear}
      disabled={disabled || options.length === 0}
      placeholder={options.length === 0 ? '暂无可选类别' : '选择类别（单选）'}
      options={options}
      value={value ?? undefined}
      onChange={next => onChange?.(next ?? null)}
      style={{width: '100%'}}
    />
  );
}