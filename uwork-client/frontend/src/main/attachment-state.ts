/**
 * 附件所有权重置登记（本地数据账号清除用；避免 local-data 反向依赖附件重模块）。
 */

type ResetListener = () => void;
const resetListeners = new Set<ResetListener>();

export function registerAttachmentResetter(listener: ResetListener): () => void {
  resetListeners.add(listener);
  return () => resetListeners.delete(listener);
}

export function resetAttachmentOwnership(): void {
  for (const listener of [...resetListeners]) {
    try {
      listener();
    } catch {
      // 单个重置失败不阻断清除流程
    }
  }
}
