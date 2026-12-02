import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  capabilityErrorText,
  capabilityIconAssetPath,
  deleteCapability,
  fetchCapabilityIconObjectUrl,
  listCapabilities,
  uploadCapabilityIcon,
  uploadSkillDraftFile,
} from '../catalog';

afterEach(() => vi.unstubAllGlobals());

describe('listCapabilities', () => {
  it('按类型、状态和页码生成管理端查询', async () => {
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({items: [], page: 2, size: 50, total: 0}),
      {status: 200, headers: {'Content-Type': 'application/json'}},
    ));
    vi.stubGlobal('fetch', fetchMock);

    await listCapabilities('skill', 'draft', 2, 50);

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/admin/capabilities?kind=skill&status=draft&page=2&size=50',
      expect.objectContaining({method: 'GET'}),
    );
  });

  it('默认查询不附加无意义分页参数', async () => {
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({items: [], page: 0, size: 20, total: 0}),
      {status: 200, headers: {'Content-Type': 'application/json'}},
    ));
    vi.stubGlobal('fetch', fetchMock);

    await listCapabilities();

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/admin/capabilities',
      expect.objectContaining({method: 'GET'}),
    );
  });
});

describe('图标 API（A-3；§3.17 capability-icons）', () => {
  it('上传走 multipart（file 字段）并回 icon_key', async () => {
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({icon_key: 'icon-abcdefghijk2'}),
      {status: 200, headers: {'Content-Type': 'application/json'}},
    ));
    vi.stubGlobal('fetch', fetchMock);
    const file = new File([new Uint8Array([1, 2, 3])], 'logo.png', {type: 'image/png'});

    const result = await uploadCapabilityIcon(file);

    expect(result.icon_key).toBe('icon-abcdefghijk2');
    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe('/api/v1/admin/capability-icons');
    expect(init.method).toBe('POST');
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.body as FormData).get('file')).toBeInstanceOf(File);
  });

  it('资产路径只拼本地端点（禁远程 URL）', () => {
    expect(capabilityIconAssetPath('icon-abc')).toBe('/api/v1/capability-icons/icon-abc');
    expect(capabilityIconAssetPath('bad key')).toBe('/api/v1/capability-icons/bad%20key');
  });

  it('资产取回返回 object URL（登录态请求）', async () => {
    const fetchMock = vi.fn(async () => new Response(new Blob(['x']), {status: 200}));
    vi.stubGlobal('fetch', fetchMock);
    URL.createObjectURL = vi.fn(() => 'blob:icon-asset');

    await expect(fetchCapabilityIconObjectUrl('icon-abc')).resolves.toBe('blob:icon-asset');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/capability-icons/icon-abc',
      expect.objectContaining({headers: expect.any(Object)}),
    );
  });
});
describe('能力删除 API（D3；§3.17 DELETE）', () => {
  it('DELETE 端点与删除结果', async () => {
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({capability_id: 'cap-1', deleted: true, versions_deleted: 2}),
      {status: 200, headers: {'Content-Type': 'application/json'}},
    ));
    vi.stubGlobal('fetch', fetchMock);

    const result = await deleteCapability('cap-1');

    expect(result.deleted).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/admin/capabilities/cap-1',
      expect.objectContaining({method: 'DELETE'}),
    );
  });

  it('删除状态错误码有运营文案', () => {
    expect(capabilityErrorText('CAPABILITY_DELETE_STATE_INVALID'))
      .toContain('须先下架');
  });
});
describe('草稿二进制上传（D7；§3.17 draft/files/upload）', () => {
  it('multipart 携带 path 与 file，回字节摘要', async () => {
    const sha = 'a'.repeat(64);
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({path: 'assets/logo.png', size: 3, sha256: sha}),
      {status: 200, headers: {'Content-Type': 'application/json'}},
    ));
    vi.stubGlobal('fetch', fetchMock);
    const file = new File([new Uint8Array([1, 2, 3])], 'logo.png', {type: 'image/png'});

    const result = await uploadSkillDraftFile('cap-1', 'assets/logo.png', file);

    expect(result.sha256).toBe(sha);
    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe('/api/v1/admin/capabilities/cap-1/draft/files/upload');
    expect(init.method).toBe('POST');
    const body = init.body as FormData;
    expect(body.get('path')).toBe('assets/logo.png');
    expect(body.get('file')).toBeInstanceOf(File);
  });
});