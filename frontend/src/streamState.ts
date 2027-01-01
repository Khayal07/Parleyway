import type { AgentMsg, Itinerary } from "./types";

// SSE axını + replay üçün mərkəzi reducer.
// `live` bayrağı kritikdir: yalnız canlı gələn mesajlar typewriter animasiyası alır,
// DB replay-i dərhal tam render olunur.

interface StreamState {
  messages: AgentMsg[];
  status: string;
  itinerary: Itinerary | null;
}

export const initialStreamState: StreamState = {
  messages: [],
  status: "idle",
  itinerary: null,
};

type StreamAction =
  | { type: "live_message"; msg: AgentMsg }
  | { type: "replay"; messages: AgentMsg[]; status: string; itinerary: Itinerary | null }
  | { type: "status"; status: string }
  | { type: "itinerary"; itinerary: Itinerary }
  | { type: "reset" };

export function streamReducer(state: StreamState, action: StreamAction): StreamState {
  switch (action.type) {
    case "live_message": {
      // id-dedupe: replay + canlı stream eyni mesajı iki dəfə gətirə bilər
      if (state.messages.some((m) => m.id === action.msg.id)) return state;
      return {
        ...state,
        messages: [...state.messages, { ...action.msg, live: true, receivedAt: Date.now() }],
      };
    }
    case "replay":
      return {
        messages: action.messages.map((m) => ({ ...m, live: false })),
        status: action.status,
        itinerary: action.itinerary,
      };
    case "status":
      return { ...state, status: action.status };
    case "itinerary":
      return { ...state, itinerary: action.itinerary };
    case "reset":
      return initialStreamState;
    default:
      return state;
  }
}

// waiting: the plan is not finished, but no stream is open (refused by a quota, or lost)
export type Phase = "streaming" | "waiting" | "done" | "failed";

export function derivePhase(status: string): Phase {
  return status === "done" || status === "failed" || status === "waiting" ? status : "streaming";
}
