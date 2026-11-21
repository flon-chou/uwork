// US-PLT-13 界面：转换预览（完整项/缺件项）、缺件不阻塞、确认导入。
// T13 页面-6 组件半边：预览返回「展示摘要」与「完整转换定义」两节；确认导入提交完整定义原文，
// 不从摘要回造（此前 persona_excerpt 被直接当全文提交）。

import {render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import ExpertImportPage from '../ExpertImportPage';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

const FULL_PERSONA =
  '## 角色定位\n你是政务文档整理专家，负责公文的收文登记、分类归档与格式校核。'
  + '\n## 升级路径\n涉密或跨单位来文转交档案管理员。LEGACY-TAIL-MARK-9f3q（人设末尾唯一标记）';

const PREVIEW = {
  items: [
    {
      display_name: '政务文档整理助手',
      persona_excerpt: '## 角色定位\n你是政务文档整理专家…',
      definition: {
        display_name: '政务文档整理助手',
        summary: '旧智能体定义导入（legacy-de-0001）',
        persona: FULL_PERSONA,
        bindings: [
          {capability_id: 'gdc00000001', kind: 'skill', version_range: '1.2.0', missing: false},
          {capability_id: 'missing0001', kind: 'skill', missing: true},
        ],
        permissions: [],
        authorization_requirements: [],
        team_config: {source: 'legacy_scope_team', note: '旧仓 team 作用域承接'},
      },
      bindings: [
        {capability_id: 'gdc00000001', kind: 'skill', version_range: '1.2.0', missing: false},
        {capability_id: 'missing0001', kind: 'skill', missing: true},
      ],
      missing_bindings: [{capability_id: 'missing0001', reason: '引用的 capability_id 不在市场 published 集'}],
      unmapped_sections: [{section: 'executionKernel', reason: '旧段无对应新平台映射'}],
      team_config: '{"source":"legacy_scope_team","note":"旧仓 team 作用域承接"}',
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
    render(<ExpertImportPage />);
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
  });

  it('确认导入提交预览完整定义原文（含末尾标记），不提交摘要', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, PREVIEW));
    vi.stubGlobal('fetch', fetchMock);
    render(<ExpertImportPage />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await userEvent.upload(input, new File(['{}'], 'legacy.json', {type: 'application/json'}));
    await userEvent.click(screen.getByText('上传并转换预览'));
    await screen.findByText('政务文档整理助手');
    // 危险变更二次确认（§7.2）：先开确认层再执行
    await userEvent.click(screen.getByText('确认导入为草稿'));
    expect(screen.getByText(/二次确认：导入旧定义「政务文档整理助手」/)).toBeInTheDocument();
    expect(screen.getByText(/人设全文原样入库/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/admin/experts/import',
        expect.objectContaining({method: 'POST'}),
      ),
    );
    const importCall = (fetchMock as ReturnType<typeof vi.fn>).mock.calls.find(
      ([url]) => String(url) === '/api/v1/admin/experts/import',
    ) as [string, RequestInit];
    const body = JSON.parse(String(importCall[1].body));
    // 完整定义原文随请求提交（末尾标记在）
    expect(body.kind).toBe('expert');
    expect(body.definition.persona).toBe(FULL_PERSONA);
    expect(body.definition.persona).toContain('LEGACY-TAIL-MARK-9f3q');
    expect(body.definition.team_config).toEqual({
      source: 'legacy_scope_team',
      note: '旧仓 team 作用域承接',
    });
    expect(body.definition.bindings).toHaveLength(2);
    // 摘要不得作为导入数据（截断省略号不入库）
    expect(body.definition.persona).not.toBe(PREVIEW.items[0]!.persona_excerpt);
  });
});
