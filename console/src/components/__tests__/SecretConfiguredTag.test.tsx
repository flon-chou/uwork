// US-PLT-05/19 红线：密钥字段仅「已配置＋更新时间」，永不出现明文。

import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import SecretConfiguredTag from '../SecretConfiguredTag';

describe('SecretConfiguredTag', () => {
  it('已配置时展示标签与更新时间提示，不含明文位', () => {
    render(<SecretConfiguredTag configured updatedAt="2026-11-20T01:00:00Z" />);
    expect(screen.getByText('已配置')).toBeInTheDocument();
    expect(screen.queryByText(/sk-|明文|api[_-]?key/i)).toBeNull();
  });

  it('未配置时展示未配置标签', () => {
    render(<SecretConfiguredTag configured={false} />);
    expect(screen.getByText('未配置')).toBeInTheDocument();
  });
});
