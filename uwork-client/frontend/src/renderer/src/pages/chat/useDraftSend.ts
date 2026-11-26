import { useCallback, useState } from "react";
import type { ChatSendResult } from "../../api";

export type DraftSendStatus = "idle" | "creating" | "active" | "create_failed" | "create_unknown";

export interface DraftSendInput {
  draftId: string;
  text: string;
  spaceId?: string;
  modelId: string;
}

export interface DraftSendState {
  status: DraftSendStatus;
  result: ChatSendResult | null;
  lastInput: DraftSendInput | null;
}

const initialState: DraftSendState = { status: "idle", result: null, lastInput: null };

export function useDraftSend() {
  const [state, setState] = useState<DraftSendState>(initialState);
  const send = useCallback(async (input: DraftSendInput): Promise<ChatSendResult | null> => {
    setState({ status: "creating", result: null, lastInput: input });
    try {
      const result = await window.uwork.chat.send(input);
      if (result.status === 200 && typeof result.session_id === "string" && typeof result.agent_id === "string") {
        setState({ status: "active", result, lastInput: input });
      } else if (result.code === "CHAT_RESULT_UNKNOWN") {
        setState({ status: "create_unknown", result, lastInput: input });
      } else {
        setState({ status: "create_failed", result, lastInput: input });
      }
      return result;
    } catch (cause) {
      const result: ChatSendResult = {
        status: 409, code: "CHAT_RESULT_UNKNOWN", detail: String(cause), body: {},
      };
      setState({ status: "create_unknown", result, lastInput: input });
      return result;
    }
  }, []);
  const retry = useCallback(async () => {
    if (state.status !== "create_failed" || state.lastInput === null) return null;
    return send(state.lastInput);
  }, [send, state]);
  return { state, send, retry };
}
