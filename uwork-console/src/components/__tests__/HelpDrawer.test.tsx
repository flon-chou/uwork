// HelpDrawer（O12）：语义对话框标题＋可访问关闭按钮。
import {render, screen} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';
import HelpDrawer from '../HelpDrawer';

describe('HelpDrawer', () => {
  it('帮助抽屉使用语义标题且可关闭', async () => {
    const onClose = vi.fn();
    render(
      <HelpDrawer open onClose={onClose} title="邮件服务帮助">
        先保存连接，再执行连接测试。
      </HelpDrawer>,
    );
    expect(screen.getByRole('dialog', {name: '邮件服务帮助'})).toBeInTheDocument();
    expect(screen.getByText(/先保存连接，再执行连接测试/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '关闭'}));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
