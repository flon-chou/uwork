// Feedback（console-ui.md §6/§8）：全局 mutation 反馈——成功说明生效时机、失败不静默
// （展示 RFC 9457 detail/code）。hook 版走 App.useApp()（禁静态 message/notification）。

import {App} from 'antd';
import {ApiRequestError} from '../api/http';

export interface Feedback {
  success: (text: string) => void;
  /** 失败反馈：优先问题体 detail（服务端文案为准），兜底 title / HTTP 状态 / 调用方 fallback。 */
  failure: (error: unknown, fallback?: string) => void;
}

export function useFeedback(): Feedback {
  const {message} = App.useApp();
  return {
    success: (text: string) => message.success(text),
    failure: (error: unknown, fallback = '操作失败') => {
      if (error instanceof ApiRequestError) {
        const detail = error.problem.detail || error.problem.title || `HTTP ${error.problem.status}`;
        const codeSuffix = error.problem.code ? `（${error.problem.code}）` : '';
        message.error(`${fallback}：${detail}${codeSuffix}`);
        return;
      }
      message.error(fallback);
    },
  };
}
