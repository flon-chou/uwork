import { useSyncExternalStore } from "react";
import type { RestoreStatus } from "./api";

export type AuthRestoreStatus = RestoreStatus | "idle" | "restoring";

export interface Session {
  accountId: string;
  email: string;
  displayName?: string;
  sessionPersistence?: "encrypted" | "memory_only";
}

let session: Session | null = null;
let restoreStatus: AuthRestoreStatus = "idle";
const listeners = new Set<() => void>();

export const authStore = {
  get(): Session | null {
    return session;
  },
  set(next: Session | null): void {
    session = next;
    listeners.forEach((fn) => fn());
  },
  setRestoreStatus(next: AuthRestoreStatus): void {
    restoreStatus = next;
    listeners.forEach((fn) => fn());
  },
  getRestoreStatus(): AuthRestoreStatus {
    return restoreStatus;
  },
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

export function useAuthStore<T>(selector: (s: Session | null) => T): T {
  return useSyncExternalStore(
    (fn) => authStore.subscribe(fn),
    () => selector(authStore.get())
  );
}

export function useRestoreStatus(): AuthRestoreStatus {
  return useSyncExternalStore(
    (fn) => authStore.subscribe(fn),
    () => authStore.getRestoreStatus(),
  );
}

export function isLoggedIn(): boolean {
  return authStore.get() !== null;
}
