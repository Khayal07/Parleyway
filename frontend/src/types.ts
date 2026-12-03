export interface TripInput {
  city: string;
  start_date: string;
  end_date: string;
  budget: number;
  currency: string;
  travelers: number;
  interests: string[];
  must_visit: string[];
  avoid: string[];
  pace: string;
  language: string;
  // Local flight times "HH:MM"; null = not given
  arrival_time?: string | null;
  departure_time?: string | null;
}

export interface Trip extends TripInput {
  id: string;
  status: string;
  created_at?: string;
  // Only in the trips list: summary of the finished plan
  total_cost?: number | null;
  stops?: number | null;
  // Owner view: a public share link is on
  shared?: boolean;
}

export interface AuthResponse {
  token: string;
  email: string;
}

export interface TripDetail extends Trip {
  messages: AgentMsg[];
  itinerary: Itinerary | null;
}

export interface AgentMsg {
  id: number;
  agent: "interest" | "budget" | "logistics" | "planner" | "system";
  round: number;
  role: "proposal" | "objection" | "revision" | "approval" | "final" | "info";
  content: string;
  payload?: Record<string, unknown> | null;
  // Client-only: SSE ilə canlı gələn mesaj (typewriter alır), replay yox
  live?: boolean;
  receivedAt?: number;
}

export interface ItineraryItem {
  name: string;
  category: string;
  est_cost: number;
  duration_min: number;
  lat?: number | null;
  lon?: number | null;
  start_time?: string;
  wiki?: string | null;
}

export interface ItineraryDay {
  day: number;
  date: string;
  items: ItineraryItem[];
  weather?: {
    code: number;
    t_max: number | null;
    t_min: number | null;
    precip: number | null;
  } | null;
}

interface Lodging {
  nightly: number;
  nights: number;
  rooms: number;
  total: number;
}

export interface Itinerary {
  days: ItineraryDay[];
  total_cost: number;
  lodging?: Lodging | null;
}
