// US-PLT-02/03 界面：三分类报错文案映射、发布/下架/回滚二次确认含影响面与「不删除制品」、同版本冲突呈现。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import CapabilitiesPage from '../CapabilitiesPage';
import VersionUploadWizard from '../VersionUploadWizard';
import {CapabilityActions, VersionActions} from '../VersionActions';
import type {Capability, CapabilityVersion} from '@/api/catalog';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

const CAPABILITY: Capability = {
  capability_id: 'cap123',
  kind: 'skill',
  publisher: 'uwork',
  display_name: '演示技能',
  status: 'published',
  versions: [
    {
      id: 'v1',
      capability_id: 'cap123',
      version: '1.0.0',
      archive_sha256: 'a'.repeat(64),
      archive_url: 'cap123/1.0.0/a.zip',
      signature: 'sig-base64',
      status: 'retired',
      published_at: '2026-11-01T00:00:00Z',
    },
    {
      id: 'v2',
      capability_id: 'cap123',
      version: '1.2.0',
      archive_sha256: 'b'.repeat(64),
      archive_url: 'cap123/1.2.0/b.zip',
      signature: 'sig-base64-2',
      status: 'published',
      published_at: '2026-11-10T00:00:00Z',
    },
  ],
};

function renderPage() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <CapabilitiesPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('CapabilitiesPage', () => {
  it('列表渲染能力与展开版本行，展示发布记录摘要', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(200, {items: [CAPABILITY], page: 0, size: 20, total: 1})),
    );
    const {container} = renderPage();
    expect(await screen.findByText('演示技能')).toBeInTheDocument();
    expect(screen.getByText('uwork')).toBeInTheDocument();
    // 展开详情：版本行与 sha256 摘要（antd 展开钮为行首图标钮）
    const expandIcon = container.querySelector('.ant-table-row-expand-icon');
    expect(expandIcon).not.toBeNull();
    await userEvent.click(expandIcon as HTMLElement);
    expect(await screen.findByText('1.2.0')).toBeInTheDocument();
    expect(screen.getByText(/bbbb/)).toBeInTheDocument();
  });

  // T13 页面-1 组件半边：空目录创建能力入口可达（此前 api 有 createCapability、页面无入口）
  it('新建能力：入口可达，POST /api/v1/admin/capabilities 带全要素并刷新列表', async () => {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'POST') {
        return jsonResponse(200, {
          capability_id: 'cap-new',
          kind: 'skill',
          publisher: 'uwork',
          display_name: '归档技能',
          status: 'draft',
        });
      }
      return jsonResponse(200, {items: [], page: 0, size: 20, total: 0});
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage();
    await userEvent.click(await screen.findByText('新建能力'));
    await userEvent.type(screen.getByLabelText('名称'), '归档技能');
    await userEvent.type(screen.getByLabelText('发布者'), 'uwork');
    await userEvent.click(screen.getByRole('button', {name: /创\s*建/}));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/admin/capabilities',
        expect.objectContaining({method: 'POST'}),
      ),
    );
    const [, init] = (fetchMock as ReturnType<typeof vi.fn>).mock.calls.find(
      ([, i]) => (i as RequestInit | undefined)?.method === 'POST',
    ) as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({kind: 'skill', display_name: '归档技能', publisher: 'uwork'});
    // 创建后列表刷新（重新 GET）
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/admin/capabilities',
        expect.objectContaining({method: 'GET'}),
      ),
    );
  });
});

describe('VersionActions 发布二次确认', () => {
  it('发布前 ConfirmChange 展示影响面（市场可见性变化）与版本不可变提示', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, {}));
    vi.stubGlobal('fetch', fetchMock);
    const draft: CapabilityVersion = {...CAPABILITY.versions![0]!, version: '2.0.0', status: 'draft', published_at: null};
    render(<VersionActions capability={CAPABILITY} version={draft} onChanged={() => {}} />);
    await userEvent.click(screen.getByText('发布'));
    expect(screen.getByText('二次确认：发布版本 2.0.0')).toBeInTheDocument();
    expect(screen.getByText('发布后市场可见、客户端可安装该版本')).toBeInTheDocument();
    expect(screen.getByText(/同版本重复发布将被拒绝/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/admin/capabilities/cap123/versions/2.0.0/publish',
      expect.objectContaining({method: 'POST'}),
    );
  });

  it('同版本冲突错误呈现（CAPABILITY_VERSION_EXISTS）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(409, {
          status: 409,
          code: 'CAPABILITY_VERSION_EXISTS',
          detail: '同版本已发布（HAZARD-05 版本不可变）',
        }),
      ),
    );
    const published: CapabilityVersion = {...CAPABILITY.versions![1]!};
    const onChange = vi.fn();
    render(<VersionActions capability={CAPABILITY} version={published} onChanged={onChange} />);
    await userEvent.click(screen.getByText('退役'));
    expect(screen.getByText('不删除制品文件与版本记录（审计需要）')).toBeInTheDocument();
    // 确认执行后 409 经 ConfirmChange 呈现 RFC 9457 detail＋code（UI-9 不静默）；
    // 失败不触发 onChanged、弹层保持可重试（audit P2-3：原用例未走到请求与错误反馈）
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    expect(await screen.findByText(/执行失败：同版本已发布（HAZARD-05 版本不可变）/)).toBeInTheDocument();
    expect(screen.getByText(/CAPABILITY_VERSION_EXISTS/)).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
    // 失败后弹层保持（父级 confirming 未清，可重试）——版本取夹具 versions[1]（1.2.0）
    expect(screen.getByText('二次确认：退役版本 1.2.0')).toBeInTheDocument();
  });
});

describe('CapabilityActions 下架与回滚', () => {
  it('下架二次确认含「不删除制品」说明', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, {}));
    vi.stubGlobal('fetch', fetchMock);
    render(<CapabilityActions capability={CAPABILITY} onChanged={() => {}} />);
    await userEvent.click(screen.getByText('下架'));
    expect(screen.getByText('二次确认：下架能力 演示技能')).toBeInTheDocument();
    expect(screen.getByText('市场不再返回该能力，新安装不可用')).toBeInTheDocument();
    expect(screen.getByText('不删除制品文件与版本记录（审计需要）')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/admin/capabilities/cap123/retire',
        expect.objectContaining({method: 'POST'}),
      ),
    );
  });

  it('回滚＝退役当前＋复置目标（两笔 API，纯状态机说明呈现）', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, {}));
    vi.stubGlobal('fetch', fetchMock);
    render(<CapabilityActions capability={CAPABILITY} onChanged={() => {}} />);
    await userEvent.click(screen.getByText('回滚到 1.0.0'));
    expect(screen.getByText('二次确认：回滚到版本 1.0.0')).toBeInTheDocument();
    expect(screen.getByText(/纯状态机操作，不修改任何版本内容/)).toBeInTheDocument();
    expect(screen.getByText(/不删除制品文件与版本记录/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/api/v1/admin/capabilities/cap123/versions/1.2.0/retire',
      expect.objectContaining({method: 'POST'}),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/api/v1/admin/capabilities/cap123/versions/1.0.0/publish',
      expect.objectContaining({method: 'POST'}),
    );
  });
});

describe('VersionUploadWizard 三分类报错文案', () => {
  async function uploadWithError(code: string, detail: string) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(400, {status: 400, code, detail})),
    );
    const {container} = render(
      <VersionUploadWizard open capabilityId="cap123" onCancel={() => {}} onDone={() => {}} />,
    );
    await userEvent.type(screen.getByLabelText('版本号（语义化，如 1.2.0）'), '1.3.0');
    // Modal 内容挂在 body 门户，须从 document 取文件输入
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).not.toBeNull();
    const file = new File(['zip-bytes'], 'a.zip', {type: 'application/zip'});
    await userEvent.upload(fileInput, file);
    await userEvent.click(screen.getByText('上传并解析扫描'));
    await waitFor(() =>
      expect(screen.getByText(new RegExp(detail.replace(/[.*+?^${}()|[\\]/g, '\\$&')))).toBeInTheDocument(),
    );
  }

  it('缺清单 → CAPABILITY_MANIFEST_MISSING 文案', async () => {
    await uploadWithError('CAPABILITY_MANIFEST_MISSING', '制品缺少根目录清单 manifest.json');
    expect(screen.getByText(/解析失败（缺清单）/)).toBeInTheDocument();
  });

  it('字段非法 → CAPABILITY_MANIFEST_INVALID 文案', async () => {
    await uploadWithError('CAPABILITY_MANIFEST_INVALID', 'manifest.json 缺必填字段或非字符串：name');
    expect(screen.getByText(/解析失败（字段非法）/)).toBeInTheDocument();
  });

  it('含符号链接 → CAPABILITY_SYMLINK_FOUND 文案', async () => {
    await uploadWithError('CAPABILITY_SYMLINK_FOUND', '制品含符号链接，拒绝上架：evil-link');
    expect(screen.getByText(/解析失败（含符号链接）/)).toBeInTheDocument();
  });
});
