// P-3：二次确认弹层展示变更 diff 与影响面；确认触发回调并等待完成；
// UI-9：mutation 失败不静默（RFC 9457 detail 经 App.useApp hook 反馈呈现，弹层保持开启可重试）。

import {render, screen} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';
import ConfirmChange from '../ConfirmChange';
import {ApiRequestError} from '@/api/http';

describe('ConfirmChange', () => {
  it('渲染 diff 行与影响面说明', () => {
    render(
      <ConfirmChange
        open
        title="下架制品"
        diffRows={[
          {field: 'status', before: 'published', after: 'retired'},
          {field: 'version', before: '1.2.0'},
        ]}
        impact={['新安装不可用', '已安装用户不再收到更新', '不删除制品文件（审计需要）']}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText('二次确认：下架制品')).toBeInTheDocument();
    expect(screen.getByText('status')).toBeInTheDocument();
    expect(screen.getByText('published')).toBeInTheDocument();
    expect(screen.getByText('retired')).toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument(); // version 无变更后值
    expect(screen.getByText('新安装不可用')).toBeInTheDocument();
    expect(screen.getByText('不删除制品文件（审计需要）')).toBeInTheDocument();
  });

  it('确认按钮触发 onConfirm 并走 loading 完成', async () => {
    let resolveConfirm: () => void = () => {};
    const onConfirm = vi.fn(
      () =>
        new Promise<void>(resolve => {
          resolveConfirm = resolve;
        }),
    );
    render(
      <ConfirmChange open title="发布价格" diffRows={[{field: 'rate_version', before: 3, after: 4}]} onConfirm={onConfirm} onCancel={vi.fn()} />,
    );
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    resolveConfirm();
  });
});

describe('ConfirmChange UI-9 失败反馈', () => {
  it('onConfirm 抛 ApiRequestError：呈现 RFC9457 detail＋code，不静默；弹层保持可重试', async () => {
    const onConfirm = vi.fn(async () => {
      throw new ApiRequestError({
        status: 409,
        code: 'PUBLISH_STATE_CONFLICT',
        title: 'Conflict',
        detail: '发布状态冲突（合法前态 draft→published；版本不可变）：x@1，当前 published',
        trace_id: 'trace-conflict',
      });
    });
    render(
      <ConfirmChange open title="发布版本 1" onConfirm={onConfirm} onCancel={vi.fn()} />,
    );
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await vi.waitFor(() =>
      expect(screen.getByText(/发布状态冲突（合法前态 draft→published；版本不可变）/)).toBeInTheDocument(),
    );
    expect(screen.getByText(/PUBLISH_STATE_CONFLICT/)).toBeInTheDocument();
    expect(screen.getByText(/trace-conflict/)).toBeInTheDocument();
    expect(screen.getByRole('button', {name: '确认执行'})).toBeInTheDocument();
  });

  it('onConfirm 抛 status-0 凭证异常：只展示固定提示', async () => {
    const onConfirm = vi.fn(async () => {
      throw new ApiRequestError({
        status: 0,
        detail: '网络错误：request failed Authorization: Bearer sk-confirm-secret',
      });
    });
    render(<ConfirmChange open title="轮换密钥" onConfirm={onConfirm} onCancel={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));

    await vi.waitFor(() => expect(screen.getByText(/执行失败：/)).toBeInTheDocument());
    expect(document.body.innerHTML).not.toContain('sk-confirm-secret');
    expect(screen.queryByText(/request failed/)).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain('HTTP 0');
  });

  it('onConfirm 抛非标准错误体（无 code 与 trace_id）：提示补 HTTP 状态码，弹层保持可重试', async () => {
    const onConfirm = vi.fn(async () => {
      throw new ApiRequestError({status: 400});
    });
    render(<ConfirmChange open title="下架模型" onConfirm={onConfirm} onCancel={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));

    expect(await screen.findByText('执行失败：请稍后重试（HTTP 400）')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: '确认执行'})).toBeEnabled();
  });

  it('onConfirm 抛非安全白名单 502：隐藏原始 detail 并保留 trace_id', async () => {
    const onConfirm = vi.fn(async () => {
      throw new ApiRequestError({
        status: 502,
        code: 'INTERNAL_ERROR',
        detail: 'raw upstream detail: api_key=sk-upstream-secret',
        trace_id: 'trace-confirm-502',
      });
    });
    render(<ConfirmChange open title="停用渠道" onConfirm={onConfirm} onCancel={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));

    await vi.waitFor(() => expect(screen.getByText(/trace-confirm-502/)).toBeInTheDocument());
    expect(document.body.innerHTML).not.toContain('sk-upstream-secret');
    expect(document.body.innerHTML).not.toContain('raw upstream detail');
    expect(screen.getByText(/INTERNAL_ERROR/)).toBeInTheDocument();
  });

  it('onConfirm 抛非问题体错误：兜底文案呈现', async () => {
    const onConfirm = vi.fn(async () => {
      throw new Error('boom');
    });
    render(
      <ConfirmChange open title="执行操作" onConfirm={onConfirm} onCancel={vi.fn()} />,
    );
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await vi.waitFor(() => expect(screen.getByText('执行失败，请重试')).toBeInTheDocument());
  });
});
