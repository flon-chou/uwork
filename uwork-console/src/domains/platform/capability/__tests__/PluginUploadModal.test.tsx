// 插件上传描述预填回归（T3-2）：清单 summary 作为描述默认值预填并可改；
// 既有能力摘要回显优先（冲突取既有值）；清单无该字段时描述留空，与既有行为一致。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {App as AntdApp} from 'antd';
import {fireEvent, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {
  confirmPluginUpload,
  uploadPluginZip,
  type PluginUploadStaging,
} from '@/api/catalog';
import PluginUploadModal from '../PluginUploadModal';

vi.mock('@/api/catalog', async importOriginal => ({
  ...(await importOriginal<typeof import('@/api/catalog')>()),
  uploadPluginZip: vi.fn(),
  confirmPluginUpload: vi.fn(async () => ({
    capability_id: 'pluginabc234',
    version: '1.0.0',
    status: 'draft',
    replaced_draft_version: false,
  })),
  fetchCapabilityIconObjectUrl: vi.fn(async () => null),
}));

vi.mock('@/components/capability/CategorySelect', () => ({
  default: ({onChange}: {onChange?: (code: string | null) => void}) => (
    <button type="button" onClick={() => onChange?.('data-ai')}>选择类别</button>
  ),
}));

/** 暂存响应夹具：defaultSummary 模拟服务端回传的清单默认值（null＝清单无该字段）。 */
function staging(options?: {
  defaultSummary?: string | null;
  existingSummary?: string | null;
  existingVersions?: Array<{version: string; status: 'published' | 'draft' | 'retired'}>;
}): PluginUploadStaging {
  const existingSummary = options?.existingSummary;
  return {
    staging_key: 'staging/00000000-0000-0000-0000-000000000001.zip',
    parse_result: {
      manifest: {
        capability_id: 'pluginabc234',
        kind: 'plugin',
        version: '1.0.0',
        display_name: '演示插件',
      },
      name: 'demo-plugin',
      default_summary: options?.defaultSummary ?? null,
      entry_count: 2,
      uncompressed_bytes: 2048,
      scan_verdict: 'structural-pass',
      components: {skills: [], connectors: []},
    } as PluginUploadStaging['parse_result'],
    existing_capability: existingSummary === undefined
      ? null
      : {
        capability_id: 'pluginabc234',
        publisher: 'uwork',
        display_name: '演示插件',
        summary: existingSummary,
        status: 'draft',
        icon_key: null,
        category_code: null,
        versions: options?.existingVersions ?? [{version: '0.9.0', status: 'published'}],
      },
  };
}

function renderModal() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <PluginUploadModal open onClose={vi.fn()} onUploaded={vi.fn()} />
      </AntdApp>
    </QueryClientProvider>,
  );
}

function pickZip() {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, {
    target: {
      files: [new File([new Uint8Array([1, 2, 3])], 'plugin.zip', {type: 'application/zip'})],
    },
  });
}

const summaryBox = () => screen.findByPlaceholderText('一句话说明插件用途（可留空）');

describe('PluginUploadModal（T3-2 描述预填）', () => {
  beforeEach(() => {
    vi.mocked(uploadPluginZip).mockReset();
    vi.mocked(confirmPluginUpload).mockClear();
  });

  it('清单带 summary：描述框预填清单值，可改后随确认提交', async () => {
    vi.mocked(uploadPluginZip).mockResolvedValueOnce(staging({defaultSummary: '作者声明摘要'}));
    renderModal();
    pickZip();

    const box = await summaryBox();
    expect(box).toHaveValue('作者声明摘要');

    fireEvent.change(box, {target: {value: '运营改写摘要'}});
    fireEvent.change(screen.getByPlaceholderText('组织或作者标识'), {target: {value: 'uwork'}});
    fireEvent.click(screen.getByRole('button', {name: /存为草稿/}));

    await waitFor(() => expect(confirmPluginUpload).toHaveBeenCalled());
    expect(vi.mocked(confirmPluginUpload).mock.calls[0][0].summary).toBe('运营改写摘要');
  });

  it('既有能力摘要回显优先于清单默认值（冲突取既有值）', async () => {
    vi.mocked(uploadPluginZip).mockResolvedValueOnce(staging({
      defaultSummary: '清单新摘要',
      existingSummary: '既有摘要',
    }));
    renderModal();
    pickZip();

    expect(await summaryBox()).toHaveValue('既有摘要');
  });

  it('同版本已发布冲突：存为草稿禁用并说明版本不可变原因', async () => {
    vi.mocked(uploadPluginZip).mockResolvedValueOnce(staging({
      existingSummary: '既有摘要',
      existingVersions: [{version: '1.0.0', status: 'published'}],
    }));
    renderModal();
    pickZip();

    const submit = await screen.findByRole('button', {name: /存为草稿/});
    expect(submit).toBeDisabled();
    await userEvent.hover(submit);
    expect(await screen.findByText('版本 v1.0.0 已存在且不可覆盖，请升级版本号后重新上传'))
      .toBeInTheDocument();
  });

  it('确认预览显示入口清单声明名（V38）', async () => {
    vi.mocked(uploadPluginZip).mockResolvedValueOnce(staging());
    renderModal();
    pickZip();

    expect(await screen.findByText('demo-plugin')).toBeInTheDocument();
  });

  it('确认预览按标准容器固定位展示组件（skills/ 名称＋mcp servers，无旧 capability_id 数组）', async () => {
    const staged = staging();
    staged.parse_result.components = {
      skills: [{
        name: 'greet',
        path: 'skills/greet',
        version: '1.0.0',
        compat_range: '1.0.0',
      }],
      connectors: [{
        name: 'srv',
        path: 'mcp.json',
        transport: 'sse',
        version: '1.0.0',
        compat_range: '1.0.0',
      }],
    };
    vi.mocked(uploadPluginZip).mockResolvedValueOnce(staged);
    renderModal();
    pickZip();

    expect(await screen.findByText('标准组件（skills/ · mcp.json）')).toBeInTheDocument();
    expect(screen.getByText('技能 · greet（skills/greet）')).toBeInTheDocument();
    expect(screen.getByText('连接器 · srv（sse）')).toBeInTheDocument();
  });

  it('清单无该字段：描述留空且未改动时省略 summary（不写覆盖）', async () => {
    vi.mocked(uploadPluginZip).mockResolvedValueOnce(staging());
    renderModal();
    pickZip();

    const box = await summaryBox();
    expect(box).toHaveValue('');

    fireEvent.change(screen.getByPlaceholderText('组织或作者标识'), {target: {value: 'uwork'}});
    fireEvent.click(screen.getByRole('button', {name: /存为草稿/}));

    await waitFor(() => expect(confirmPluginUpload).toHaveBeenCalled());
    expect(vi.mocked(confirmPluginUpload).mock.calls[0][0].summary).toBeUndefined();
  });

  it('清单带 summary 未改动：省略 summary，避免把派生摘要冻结成覆盖（V38）', async () => {
    vi.mocked(uploadPluginZip).mockResolvedValueOnce(staging({defaultSummary: '作者声明摘要'}));
    renderModal();
    pickZip();

    expect(await summaryBox()).toHaveValue('作者声明摘要');
    fireEvent.change(screen.getByPlaceholderText('组织或作者标识'), {target: {value: 'uwork'}});
    fireEvent.click(screen.getByRole('button', {name: /存为草稿/}));

    await waitFor(() => expect(confirmPluginUpload).toHaveBeenCalled());
    expect(vi.mocked(confirmPluginUpload).mock.calls[0][0].summary).toBeUndefined();
  });

  it('基线按 trim 比较：仅首尾空白差异仍省略 summary', async () => {
    vi.mocked(uploadPluginZip).mockResolvedValueOnce(staging({defaultSummary: '作者声明摘要 '}));
    renderModal();
    pickZip();

    const box = await summaryBox();
    fireEvent.change(box, {target: {value: '作者声明摘要'}});
    fireEvent.change(screen.getByPlaceholderText('组织或作者标识'), {target: {value: 'uwork'}});
    fireEvent.click(screen.getByRole('button', {name: /存为草稿/}));

    await waitFor(() => expect(confirmPluginUpload).toHaveBeenCalled());
    expect(vi.mocked(confirmPluginUpload).mock.calls[0][0].summary).toBeUndefined();
  });
});