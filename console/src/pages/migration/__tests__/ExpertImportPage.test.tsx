// US-PLT-13 界面：转换预览（完整项/缺件项）、缺件不阻塞、确认导入。

import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import ExpertImportPage from '../ExpertImportPage';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

const PREVIEW = {
  items: [
    {
      display_name: '政务文档整理助手',
      persona_excerpt: '## 角色定位\n你是政务文档整理专家…',
      bindings: [
        {capability_id: 'gdc00000001', kind: 'skill', version_range: '1.2.0', missing: false},
        {capability_id: 'missing0001', kind: 'skill', missing: true},
      ],
      missing_bindings: [{capability_id: 'missing0001', reason: '引用的 capability_id 不在市场 published 集'}],
      unmapped_sections: [{section: 'executionKernel', reason: '旧段无对应新平台映射'}],
      team_config: null,
    },
  ],
};

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('ExpertImportPage', () => {
  it('上传→预览：完整/缺件分列呈现，缺件不阻塞导入按钮', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, PREVIEW));
    vi.stubGlobal('fetch', fetchMock);
    const {container} = render(<ExpertImportPage />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    await userEvent.upload(input, new File(['{}'], 'legacy.json', {type: 'application/json'}));
    await userEvent.click(screen.getByText('上传并转换预览'));
    expect(await screen.findByText('政务文档整理助手')).toBeInTheDocument();
    expect(screen.getByText('gdc00000001')).toBeInTheDocument();
    expect(screen.getByText('完整')).toBeInTheDocument();
    expect(screen.getByText('缺件（待补齐）')).toBeInTheDocument();
    expect(screen.getByText(/引用的 capability_id 不在市场 published 集/)).toBeInTheDocument();
    expect(screen.getByText(/无法映射的旧段/)).toBeInTheDocument();
    // 确认导入
    await userEvent.click(screen.getByText('确认导入为草稿'));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/admin/experts/import',
        expect.objectContaining({method: 'POST'}),
      ),
    );
  });
});
