import {render, screen, waitFor} from '@/test/render';
import {useState} from 'react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import VersionUploadWizard from '../../catalog/VersionUploadWizard';
import {CapabilityActions, VersionActions} from '../../catalog/VersionActions';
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
  name: 'demo-skill',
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

beforeEach(() => {
  vi.unstubAllGlobals();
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

  it('能力已下架时草稿发布禁用并说明原因', async () => {
    const draft: CapabilityVersion = {...CAPABILITY.versions![0]!, version: '2.0.0', status: 'draft', published_at: null};
    render(
      <VersionActions
        capability={{...CAPABILITY, status: 'retired'}}
        version={draft}
        onChanged={() => {}}
      />,
    );
    const publish = screen.getByRole('button', {name: /发\s*布/});
    expect(publish).toBeDisabled();
    await userEvent.hover(publish);
    expect(await screen.findByText('该技能已下架，不能发布草稿')).toBeInTheDocument();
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
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    expect(await screen.findByText(/执行失败：同版本已发布（HAZARD-05 版本不可变）/)).toBeInTheDocument();
    expect(screen.getByText(/CAPABILITY_VERSION_EXISTS/)).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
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

function WizardHost() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(value => !value)}>
        {open ? '收起向导' : '展开向导'}
      </button>
      <VersionUploadWizard
        open={open}
        capabilityId="cap123"
        onCancel={() => setOpen(false)}
        onDone={() => {}}
      />
    </>
  );
}

describe('VersionUploadWizard 步骤与可达性', () => {
  it('四步说明完整，成功上传后操作入口为 Button（键盘可达）', async () => {
    const uploaded: CapabilityVersion = {
      ...CAPABILITY.versions![0]!,
      version: '1.3.0',
      status: 'draft',
      published_at: null,
      archive_sha256: 'c'.repeat(64),
      signature: 'sig-new',
      capability_json: {
        uwork_scan: {
          verdict: 'structural-pass',
          entry_count: 2,
          uncompressed_bytes: 120,
          note: 'ok',
        },
      },
    };
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, uploaded)));
    render(<VersionUploadWizard open capabilityId="cap123" onCancel={() => {}} onDone={() => {}} />);

    expect(screen.getByText('校验清单字段、条目与解压体积')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('版本号（语义化，如 1.2.0）'), '1.3.0');
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    await userEvent.upload(fileInput, new File(['zip-bytes'], 'a.zip', {type: 'application/zip'}));
    await userEvent.click(screen.getByText('上传并解析扫描'));

    const publish = await screen.findByRole('button', {name: /进入发布确认/});
    expect(publish.tagName).toBe('BUTTON');
    expect(screen.getByRole('button', {name: /保留草稿，稍后发布/})).toBeInTheDocument();
    expect(screen.queryByRole('link', {name: /进入发布确认/})).toBeNull();
  });

  it('关闭即销毁内容并清空表单（destroyOnHidden + preserve=false）', async () => {
    render(<WizardHost />);
    await userEvent.type(screen.getByLabelText('版本号（语义化，如 1.2.0）'), '1.3.0');
    await userEvent.click(screen.getByRole('button', {name: '收起向导'}));
    await waitFor(() =>
      expect(screen.queryByLabelText('版本号（语义化，如 1.2.0）')).toBeNull());
    await userEvent.click(screen.getByRole('button', {name: '展开向导'}));
    expect(await screen.findByLabelText('版本号（语义化，如 1.2.0）')).toHaveValue('');
  });
});

describe('VersionUploadWizard 三分类报错文案', () => {
  it('D-3：草稿步骤含图标入口并回显能力当前图标', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(404, {status: 404})));
    render(
      <VersionUploadWizard
        open
        capabilityId="cap123"
        capability={{...CAPABILITY, icon_key: 'icon-keep'}}
        onCancel={() => {}}
        onDone={() => {}}
      />,
    );
    expect(await screen.findByRole('button', {name: '替换图标'})).toBeInTheDocument();
    expect(screen.getByText('支持 PNG/JPG/SVG，最大 512KB')).toBeInTheDocument();
  });
  async function uploadWithError(code: string, detail: string) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(400, {status: 400, code, detail})),
    );
    render(<VersionUploadWizard open capabilityId="cap123" onCancel={() => {}} onDone={() => {}} />);
    await userEvent.type(screen.getByLabelText('版本号（语义化，如 1.2.0）'), '1.3.0');
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).not.toBeNull();
    const file = new File(['zip-bytes'], 'a.zip', {type: 'application/zip'});
    await userEvent.upload(fileInput, file);
    await userEvent.click(screen.getByText('上传并解析扫描'));
    await waitFor(() =>
      expect(screen.getByText(new RegExp(detail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeInTheDocument(),
    );
  }

  it('缺清单 → CAPABILITY_MANIFEST_MISSING 文案', async () => {
    await uploadWithError('CAPABILITY_MANIFEST_MISSING', '制品缺少根目录清单 capability.json');
    expect(screen.getByText(/解析失败（缺清单）/)).toBeInTheDocument();
  });

  it('字段非法 → CAPABILITY_MANIFEST_INVALID 文案', async () => {
    await uploadWithError('CAPABILITY_MANIFEST_INVALID', 'capability.json 缺必填字段或非字符串：capability_id');
    expect(screen.getByText(/解析失败（字段非法）/)).toBeInTheDocument();
  });

  it('含符号链接 → CAPABILITY_SYMLINK_FOUND 文案', async () => {
    await uploadWithError('CAPABILITY_SYMLINK_FOUND', '制品含符号链接，拒绝上架：evil-link');
    expect(screen.getByText(/解析失败（含符号链接）/)).toBeInTheDocument();
  });
});
