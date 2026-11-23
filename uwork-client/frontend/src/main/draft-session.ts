export interface CreatedSession {
  session_id: string;
  agent_id: string;
}

export interface DraftSessionEntry {
  promise: Promise<CreatedSession>;
  session_id?: string;
  agent_id?: string;
  bind_status?: number;
}

export class DraftSessionRegistry {
  private readonly entries = new Map<string, DraftSessionEntry>();

  get(draftId: string): DraftSessionEntry | undefined {
    return this.entries.get(draftId);
  }

  ensure(draftId: string, create: () => Promise<CreatedSession>): Promise<CreatedSession> {
    const existing = this.entries.get(draftId);
    if (existing?.session_id !== undefined && existing.agent_id !== undefined) {
      return Promise.resolve({ session_id: existing.session_id, agent_id: existing.agent_id });
    }
    if (existing !== undefined) return existing.promise;

    const entry = {} as DraftSessionEntry;
    const promise = Promise.resolve().then(create).then((created) => {
      entry.session_id = created.session_id;
      entry.agent_id = created.agent_id;
      return created;
    });
    entry.promise = promise;
    this.entries.set(draftId, entry);
    void promise.catch(() => {
      if (this.entries.get(draftId) === entry) this.entries.delete(draftId);
    });
    return promise;
  }
}
