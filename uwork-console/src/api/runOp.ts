// 写操作统一错误出口（整改计划 P-R5/F-19）：console 企业域六页写操作一律经 runOp 接入——
// 一能力一机制，不逐页手写 try/catch。失败经 App.useApp() 的 message.error 展示
// RFC 9457 问题体 detail（缺省回退通用文案），成功反馈（含生效时机）由调用方在 op 内给出。

import {App} from 'antd';
import {ApiRequestError} from './http';

export type RunOp = <T>(op: () => Promise<T>, fallback?: string) => Promise<T | undefined>;

/** hook 形态：须在 antd App 上下文内使用（禁静态 message，console-ui §6）。 */
export function useRunOp(): RunOp {
  const {message} = App.useApp();
  const runOp: RunOp = async (op, fallback = '操作失败，请稍后重试') => {
    try {
      return await op();
    } catch (error) {
      message.error(error instanceof ApiRequestError ? (error.problem.detail ?? fallback) : fallback);
      return undefined;
    }
  };
  return runOp;
}
