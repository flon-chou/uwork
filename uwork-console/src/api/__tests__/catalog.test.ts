import {afterEach, describe, expect, it, vi} from 'vitest';
import {listCapabilities} from '../catalog';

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
