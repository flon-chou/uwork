import { useSyncExternalStore } from "react";

export interface Session {
  accountId: string;
  email: string;
}

let session: Session | null = null;
const listeners = new Set<() => void>();

export const authStore = {
  get(): Session | null {
    return session;
  },
  set(next: Session | null): void {
    session = next;
    listeners.forEach((fn) => fn());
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

export function isLoggedIn(): boolean {
  return authStore.get() !== null;
}
