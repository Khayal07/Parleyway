import type { AgentMsg, AuthResponse, Itinerary, Trip, TripDetail, TripInput } from "./types";

// QEYD: token localStorage-də saxlanılır — SSE EventSource header qoya bilmədiyi üçün token
// query param ilə göndərilməli, bu da httpOnly cookie keçidini çətinləşdirir. XSS riski React
// auto-escaping və raw HTML inyeksiyası olmayan kod sayəsində qəbul edilən qalıq risk kimi qalır.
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

export class SessionExpiredError extends Error {}

function authHeaders(): Record<string, string> {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(`${API_BASE}${url}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...authHeaders(), ...init?.headers },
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
  return resp.json();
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
  return request(`/api/trips/${tripId}`);
}

export function shareTrip(tripId: string): Promise<{ token: string }> {
  return request(`/api/trips/${tripId}/share`, { method: "POST" });
}

// Turns the public link off; sharing again creates a new link
export function unshareTrip(tripId: string): Promise<void> {
  return request(`/api/trips/${tripId}/share`, { method: "DELETE" });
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
  return request(`/api/trips/${tripId}/itinerary`, {
    method: "PATCH",
    body: JSON.stringify({ days }),
  });
}

export interface StreamHandlers {
  onMessage: (msg: AgentMsg) => void;
  onStatus: (status: string) => void;
  onItinerary: (itinerary: Itinerary) => void;
  onDone: () => void;
  onError: (detail: string) => void;
  onAuthLost?: () => void;
}

export function openTripStream(tripId: string, handlers: StreamHandlers): () => void {
  // EventSource cannot send headers. Instead of putting the session token in the URL (where it
  // would land in server logs and browser history) it asks for a short-lived ticket that only
  // opens this one trip's stream.
  let es: EventSource | null = null;
  let closed = false;
  request<{ ticket: string }>(`/api/trips/${encodeURIComponent(tripId)}/stream-ticket`, { method: "POST" })
    .then(({ ticket }) => {
      if (closed) return;
      es = new EventSource(
        `${API_BASE}/api/trips/${encodeURIComponent(tripId)}/stream?ticket=${encodeURIComponent(ticket)}`,
      );
      attachStream(es, handlers);
    })
    .catch((err) => {
      if (closed) return;
      if (err instanceof SessionExpiredError) handlers.onAuthLost?.();
      else handlers.onError(err instanceof Error && err.message ? err.message : "request_failed");
    });
  return () => {
    closed = true;
    es?.close();
  };
}

function attachStream(es: EventSource, handlers: StreamHandlers) {

  es.addEventListener("agent_message", (e) => handlers.onMessage(JSON.parse(e.data)));
  es.addEventListener("status", (e) => handlers.onStatus(JSON.parse(e.data).status));
  es.addEventListener("itinerary", (e) => handlers.onItinerary(JSON.parse(e.data)));
  es.addEventListener("done", () => {
    handlers.onDone();
    es.close();
  });
  es.addEventListener("error", (e) => {
    if (e instanceof MessageEvent && e.data) {
      // Server tərəfli "error" hadisəsi (planlaşdırma uğursuz)
      handlers.onError(JSON.parse(e.data).detail ?? "request_failed");
      es.close();
      return;
    }
    // Datasız error = bağlantı düşdü (şəbəkə/401). EventSource CONNECTING-də avto-reconnect edir;
    // yalnız qapanmış vəziyyətdə istifadəçiyə bildiririk ki, ekran səssizcə donmasın.
    if (es.readyState === EventSource.CLOSED) {
      handlers.onError("connection_lost");
    }
  });
}
