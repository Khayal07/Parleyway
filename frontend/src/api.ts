import type { AgentMsg, AuthResponse, Itinerary, Trip, TripDetail, TripInput } from "./types";

// The session token is kept in localStorage and sent as a header (the API may live on another
// origin, where cookies are harder). A script injected into the page could read it, so the page
// never renders raw HTML and its CSP allows only its own scripts.
const TOKEN_KEY = "parleyway-token";
const EMAIL_KEY = "parleyway-email";

// Deployed: the API lives on its own origin (VITE_API_URL). Local dev: empty, Vite proxies /api.
const API_BASE = (import.meta.env.VITE_API_URL ?? "").replace(/\/+$/, "");

function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function getEmail(): string | null {
  return localStorage.getItem(EMAIL_KEY);
}

export function setAuth(token: string, email: string) {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(EMAIL_KEY, email);
}

export function clearAuth() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(EMAIL_KEY);
}

export class SessionExpiredError extends Error {
  constructor() {
    super("token_invalid");
  }
}

/** The code the UI translates (i18n apiErrors) for anything a request can throw. */
export function errorCode(e: unknown): string {
  return e instanceof Error && e.message ? e.message : "request_failed";
}

function authHeaders(): Record<string, string> {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(`${API_BASE}${url}`, {
    ...init,
    // A content type on a plain GET would cost a CORS preflight for nothing
    headers: { ...(init?.body ? { "Content-Type": "application/json" } : {}), ...authHeaders() },
  }).catch(() => {
    // Offline, or a server error page without CORS headers: the browser tells no more than that
    throw new Error("connection_lost");
  });
  if (resp.ok && resp.status === 204) return undefined as T;
  if (!resp.ok) {
    const body = await resp.json().catch(() => null);
    // Error details are short codes; the UI translates them (i18n apiErrors)
    const code = typeof body?.detail === "string" ? body.detail : "request_failed";
    // A wrong password is a 401 too, but it is not an expired session
    if (resp.status === 401 && code !== "invalid_credentials") {
      clearAuth();
      throw new SessionExpiredError();
    }
    throw new Error(code);
  }
  return resp.json().catch(() => {
    throw new Error("request_failed");
  });
}

export function register(email: string, password: string): Promise<AuthResponse> {
  return request("/api/auth/register", { method: "POST", body: JSON.stringify({ email, password }) });
}

export function login(email: string, password: string): Promise<AuthResponse> {
  return request("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
}

export function createTrip(input: TripInput): Promise<Trip> {
  return request("/api/trips", { method: "POST", body: JSON.stringify(input) });
}

export function listTrips(): Promise<Trip[]> {
  return request("/api/trips");
}

export function getTrip(tripId: string): Promise<TripDetail> {
  return request(`/api/trips/${encodeURIComponent(tripId)}`);
}

export function shareTrip(tripId: string): Promise<{ token: string }> {
  return request(`/api/trips/${encodeURIComponent(tripId)}/share`, { method: "POST" });
}

// Turns the public link off; sharing again creates a new link
export function unshareTrip(tripId: string): Promise<void> {
  return request(`/api/trips/${encodeURIComponent(tripId)}/share`, { method: "DELETE" });
}

// Auth tələb etmir — token bilən hər kəs oxu-yalnız baxır
export function getSharedTrip(token: string): Promise<TripDetail> {
  return request(`/api/trips/shared/${encodeURIComponent(token)}`);
}

export function getRates(base: string): Promise<{ base: string; rates: Record<string, number> }> {
  return request(`/api/rates?base=${encodeURIComponent(base)}`);
}

export function patchItinerary(
  tripId: string,
  days: { day: number; items: string[] }[],
): Promise<Itinerary> {
  return request(`/api/trips/${encodeURIComponent(tripId)}/itinerary`, {
    method: "PATCH",
    body: JSON.stringify({ days }),
  });
}

interface StreamHandlers {
  onMessage: (msg: AgentMsg) => void;
  onStatus: (status: string) => void;
  onItinerary: (itinerary: Itinerary) => void;
  onError: (code: string) => void;
  onAuthLost: () => void;
}

const RETRY_DELAYS_MS = [1000, 3000, 8000, 15000];

export function openTripStream(tripId: string, handlers: StreamHandlers): () => void {
  let es: EventSource | null = null;
  let closed = false;
  let retries = 0;
  let timer: number | undefined;

  const giveUp = (code: string) => {
    handlers.onStatus("waiting"); // nobody is listening to the agents now
    handlers.onError(code);
  };

  // Every stream starts from the first message, so a new one also brings whatever was missed
  const retry = () => {
    if (retries < RETRY_DELAYS_MS.length) timer = window.setTimeout(connect, RETRY_DELAYS_MS[retries++]);
    else giveUp("connection_lost");
  };

  // EventSource cannot send headers. Instead of putting the session token in the URL (where it
  // would land in server logs and browser history) it asks for a short-lived ticket that only
  // opens this one trip's stream.
  const connect = () => {
    request<{ ticket: string }>(`/api/trips/${encodeURIComponent(tripId)}/stream-ticket`, { method: "POST" })
      .then(({ ticket }) => {
        if (closed) return;
        es = new EventSource(
          `${API_BASE}/api/trips/${encodeURIComponent(tripId)}/stream?ticket=${encodeURIComponent(ticket)}`,
        );
        es.addEventListener("open", () => (retries = 0));
        attachStream(es, handlers, retry);
      })
      .catch((err) => {
        if (closed) return;
        const code = errorCode(err);
        if (err instanceof SessionExpiredError) handlers.onAuthLost();
        else if (code === "connection_lost" || code === "request_failed") retry();
        else giveUp(code);
      });
  };

  connect();
  return () => {
    closed = true;
    window.clearTimeout(timer);
    es?.close();
  };
}

function attachStream(es: EventSource, handlers: StreamHandlers, onRefused: () => void) {
  es.addEventListener("agent_message", (e) => handlers.onMessage(JSON.parse(e.data)));
  es.addEventListener("status", (e) => handlers.onStatus(JSON.parse(e.data).status));
  es.addEventListener("itinerary", (e) => handlers.onItinerary(JSON.parse(e.data)));
  es.addEventListener("done", () => es.close());
  es.addEventListener("error", (e) => {
    if (e instanceof MessageEvent && e.data) {
      // The server's own "error" event: planning failed
      handlers.onStatus("failed");
      handlers.onError(JSON.parse(e.data).detail ?? "request_failed");
      es.close();
      return;
    }
    // No data: the connection dropped. EventSource reconnects by itself unless the server refused
    // it (expired ticket, 502); then it is closed for good and a new ticket is needed.
    if (es.readyState === EventSource.CLOSED) onRefused();
  });
}
