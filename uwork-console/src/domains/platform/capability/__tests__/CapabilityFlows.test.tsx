import {render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';
import type {Capability} from '@/api/catalog';
import CapabilityCreateModal from '../CapabilityCreateModal';
import CapabilityDetailDrawer from '../CapabilityDetailDrawer';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

const capability: Capability = {
  capability_id: 'cap-skill',
  kind: 'skill',
  publisher: '平台',
  display_name: '公文校对技能',
  summary: '检查公文格式与用语',
  status: 'published',
  versions: [{
    id: 'v1',
    capability_id: 'cap-skill',
    version: '1.0.0',
    archive_sha256: 'b'.repeat(64),
    archive_url: 'cap-skill/1.0.0/b.zip',
    signature: 'sig',
    status: 'published',
    published_at: '2026-11-30T00:00:00Z',
  }],
};

describe('能力创建与详情', () => {
  it('创建请求固定携带当前 Tab 类型', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, {
      capability_id: 'cap-new',
      kind: 'connector',
      publisher: '平台',
      display_name: '档案系统连接器',
      status: 'draft',
    }));
    vi.stubGlobal('fetch', fetchMock);
    const onCreated = vi.fn();
    render(
      <CapabilityCreateModal
        kind="connector"
        open
        onClose={vi.fn()}
        onCreated={onCreated}
      />,
    );

    expect(screen.queryByLabelText('类型')).toBeNull();
    await userEvent.type(screen.getByLabelText('名称'), '档案系统连接器');
    await userEvent.type(screen.getByLabelText('发布者'), '平台');
    await userEvent.click(screen.getByRole('button', {name: /创\s*建/}));

    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
    const [, init] = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(JSON.parse(String(init?.body))).toMatchObject({
      kind: 'connector',
      display_name: '档案系统连接器',
      publisher: '平台',
    });
  });

  it('创建失败时保持弹层并显示脱敏错误', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(400, {
      status: 400,
      code: 'CAPABILITY_MANIFEST_INVALID',
      detail: '名称不合法',
    })));
    const onCreated = vi.fn();
    render(
      <CapabilityCreateModal
        kind="plugin"
        open
        onClose={vi.fn()}
        onCreated={onCreated}
      />,
    );

    await userEvent.type(screen.getByLabelText('名称'), '测试插件');
    await userEvent.type(screen.getByLabelText('发布者'), '平台');
    await userEvent.click(screen.getByRole('button', {name: /创\s*建/}));

    expect(await screen.findByText(/名称不合法/)).toBeInTheDocument();
    expect(onCreated).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('详情 Drawer 展示版本表与上传入口', async () => {
    const onUpload = vi.fn();
    render(
      <CapabilityDetailDrawer
        capability={capability}
        open
        onClose={vi.fn()}
        onChanged={vi.fn()}
        onUpload={onUpload}
      />,
    );

    expect(screen.getByText('公文校对技能')).toBeInTheDocument();
    expect(screen.getByText('cap-skill')).toBeInTheDocument();
    expect(screen.getByText('1.0.0')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '上传新版本'}));
    expect(onUpload).toHaveBeenCalledWith(capability);
  });
});
