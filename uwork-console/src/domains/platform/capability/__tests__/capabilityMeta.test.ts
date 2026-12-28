import {describe, expect, it} from 'vitest';
import {
  canDelete,
  canEditContent,
  canEditInfo,
  canPublish,
  canRefreshUpstream,
  canRetire,
  canUploadVersion,
} from '../capabilityMeta';

describe('能力操作 gating 单源', () => {
  it('非下架能力：编辑内容/编辑信息/上传新版/上游刷新可用', () => {
    for (const kind of ['plugin', 'skill', 'connector'] as const) {
      for (const status of ['draft', 'published'] as const) {
        expect(canEditContent(status, kind, true)).toEqual({allowed: true, reason: null});
        expect(canEditInfo(status, kind, true)).toEqual({allowed: true, reason: null});
        expect(canUploadVersion(status, kind, true)).toEqual({allowed: true, reason: null});
        expect(canRefreshUpstream(status, kind, true)).toEqual({allowed: true, reason: null});
      }
    }
  });

  it('已下架能力：编辑内容按类型给出原因', () => {
    expect(canEditContent('retired', 'skill', true)).toEqual({
      allowed: false,
      reason: '该技能已下架，不能编辑或发布草稿',
    });
    expect(canEditContent('retired', 'connector', true)).toEqual({
      allowed: false,
      reason: '该连接器已下架，不能编辑连接',
    });
    expect(canEditContent('retired', 'plugin', true)).toEqual({
      allowed: false,
      reason: '该插件已下架，不能上传新版',
    });
  });

  it('下架能力：上传新版、从上游刷新禁用并说明原因', () => {
    expect(canUploadVersion('retired', 'skill', true)).toEqual({
      allowed: false,
      reason: '该技能已下架，不能上传新版',
    });
    expect(canUploadVersion('retired', 'connector', true)).toEqual({
      allowed: false,
      reason: '该连接器已下架，不能上传新版',
    });
    expect(canUploadVersion('retired', 'plugin', true)).toEqual({
      allowed: false,
      reason: '该插件已下架，不能上传新版',
    });
    expect(canRefreshUpstream('retired', 'skill', true)).toEqual({
      allowed: false,
      reason: '该能力已下架，不能从上游刷新',
    });
  });

  it('编辑信息不受状态与类型限制（已下架仍可维护元信息）', () => {
    expect(canEditInfo('retired', 'skill', false)).toEqual({allowed: true, reason: null});
    expect(canEditInfo('published', 'connector', true)).toEqual({allowed: true, reason: null});
  });

  it('发布：仅非下架且有草稿版本可用', () => {
    expect(canPublish('draft', 'skill', true)).toEqual({allowed: true, reason: null});
    expect(canPublish('published', 'plugin', true)).toEqual({allowed: true, reason: null});
    expect(canPublish('draft', 'connector', false)).toEqual({
      allowed: false,
      reason: '暂无可发布的草稿版本',
    });
    expect(canPublish('retired', 'skill', true)).toEqual({
      allowed: false,
      reason: '该技能已下架，不能发布草稿',
    });
    expect(canPublish('retired', 'plugin', false)).toEqual({
      allowed: false,
      reason: '该插件已下架，不能发布草稿',
    });
  });

  it('下架：仅已发布能力可用，其余状态说明原因', () => {
    expect(canRetire('published', 'plugin', true)).toEqual({allowed: true, reason: null});
    expect(canRetire('draft', 'skill', true)).toEqual({
      allowed: false,
      reason: '该技能尚未发布，无法下架',
    });
    expect(canRetire('retired', 'connector', true)).toEqual({
      allowed: false,
      reason: '该连接器已下架，无需重复下架',
    });
  });

  it('删除：含已发布版本须先下架，草稿与已下架可删', () => {
    expect(canDelete('published', 'plugin', true)).toEqual({
      allowed: false,
      reason: '含已发布版本，须先下架再删除',
    });
    expect(canDelete('draft', 'skill', true)).toEqual({allowed: true, reason: null});
    expect(canDelete('retired', 'connector', false)).toEqual({allowed: true, reason: null});
  });
});
