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
  // The user's own words for a place they asked for; such a stop is never dropped
  must_visit?: string;
  // The light stop after dark: what it is and the earliest time it makes sense
  evening?: { kind: string; from: string };
}

export type PlaceType = "airport" | "hotel" | "center" | "stop";

// A fixed step of the day (not a stop): airport transfer, check-in, hotel change, ...
export interface DayEvent {
  kind: "arrival" | "bag_drop" | "check_in" | "check_out" | "bag_pickup" | "hotel_change" | "free_time" | "departure";
  // "evening": between the last stop of the day and the evening stop
  at: "start" | "evening" | "end";
  time: string;
  until?: string; // free time: when they leave for the evening stop
  // A flight soon after midnight: this step happens the evening before
  previous_day?: boolean;
  place?: string | null;
  bags_stored?: boolean;
  from?: string | null;
  from_type?: PlaceType;
  to?: string | null;
  to_type?: PlaceType;
  km?: number;
  minutes?: number;
  cost_est?: number | null;
  airport_by?: string;
  flight?: string;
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
  // In the time of the city; not in older plans
  sunset?: string;
  // Only in plans with hotel bases: index into lodging.stays, and the day's fixed steps
  base?: number | null;
  events?: DayEvent[];
  // Set after a manual edit when day 1 / the last day no longer fits the flight times
  warning?: "arrival" | "departure";
}

export interface Stay {
  name: string | null;
  lat: number | null;
  lon: number | null;
  from_day: number;
  to_day: number;
  nights: number;
  check_in: string;
  check_out: string;
  nightly_est: number | null;
  total: number;
}

export interface Transfer {
  kind: "arrival" | "hotel_change" | "departure";
  day: number;
  from: string | null;
  from_type: PlaceType;
  to: string | null;
  to_type: PlaceType;
  km: number;
  minutes: number;
  cost_est: number | null;
}

export interface Airport {
  name: string;
  lat: number;
  lon: number;
  km_to_center: number;
}

// Plans made before hotel bases: one nightly estimate
interface LegacyLodging {
  nightly: number;
  nights: number;
  rooms: number;
  total: number;
}

export interface LodgingV2 {
  v: 2;
  rooms: number;
  stays: Stay[];
  airport: Airport | null;
  transfers: Transfer[];
  center: { lat: number; lon: number } | null;
  arrival: string | null;
  departure: string | null;
  assumed: { arrival: boolean; departure: boolean };
  stays_total: number;
  transfers_total: number;
  total: number;
  // Only when the plan ended over budget: the least this trip can cost
  min_budget?: number;
}

export type Lodging = LegacyLodging | LodgingV2;

export interface Itinerary {
  days: ItineraryDay[];
  total_cost: number;
  lodging?: Lodging | null;
}
