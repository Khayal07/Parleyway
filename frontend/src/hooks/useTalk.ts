import { useMemo } from "react";
import type { LatLon } from "../scene/types";
import type { AgentMsg, Itinerary, ItineraryItem, Stay } from "../types";
import { pointOf, stopPlace } from "../lib/daybook";

export interface TalkStop {
  id: string;
  day: number;
  name: string;
  cost: number; // per person
  at: LatLon;
  refused: boolean;
  /** What it may cost at most, when the Budget agent refused it. */
  target?: number;
}

/** A place an agent wants out of the plan, as its message lists it. */
export interface Cut {
  name: string;
  cost?: number;
  target?: number;
}

export interface Talk {
  stops: TalkStop[];
  hotel: LatLon | null;
  hotelRefused: boolean;
  /** What the plan costs, as the Budget agent counted it; null before its first word. */
  total: number | null;
  /** By the id of the message. */
  cuts: Map<number, Cut[]>;
}

type PlanItem = Pick<ItineraryItem, "name" | "est_cost" | "lat" | "lon"> & { llm_lat?: number | null; llm_lon?: number | null };
type PlanDay = { day: number; items: PlanItem[] };
// A refused hotel is not a stop, so its objection brings the price of a night along
type Objection = { day: number; name: string; target?: number; cost?: number; hotel?: boolean };

const list = <T,>(value: unknown): T[] | null => (Array.isArray(value) ? (value as T[]) : null);

/** Reads the state of the negotiation out of its messages: the places on the table, which of them
 * are refused, and the price. */
export function useTalk(messages: AgentMsg[], itinerary: Itinerary | null): Talk {
  return useMemo(() => {
    let days: PlanDay[] = [];
    let refused = new Map<string, Objection>();
    let total: number | null = null;
    let hotel: LatLon | null = null;
    let hotelRefused = false;
    const cuts: Talk["cuts"] = new Map();

    for (const { id, agent, payload } of messages) {
      const plan = list<PlanDay>(payload?.days);
      if (plan && (agent === "interest" || agent === "planner")) {
        days = plan;
        refused = new Map(); // a new plan answers the objections to the old one
        hotelRefused = false;
      }
      const objections = list<Objection>(payload?.objections);
      if (objections?.length) {
        for (const o of objections) {
          if (o.hotel) hotelRefused = true;
          else refused.set(stopPlace(o.day, o.name), o);
        }
        const cost = (o: Objection) =>
          o.cost ?? days.find((d) => d.day === o.day)?.items?.find((i) => i.name === o.name)?.est_cost;
        cuts.set(id, objections.map((o) => ({ name: o.name, cost: cost(o), target: o.target })));
      }
      if (typeof payload?.total === "number") total = payload.total;
      const stay = list<Stay>(payload?.stays)?.[0];
      if (stay) hotel = pointOf(stay);
    }
    if (itinerary) {
      days = itinerary.days;
      total = itinerary.total_cost;
      refused = new Map();
      hotelRefused = false;
    }

    const stops = new Map<string, TalkStop>();
    for (const d of days) {
      for (const i of d.items ?? []) {
        // Before the places are looked up, the model's own guess of the spot is all there is
        const at = pointOf(i) ?? pointOf({ lat: i.llm_lat, lon: i.llm_lon });
        const id = stopPlace(d.day, i.name);
        if (!at) continue;
        const no = refused.get(id);
        stops.set(id, { id, day: d.day, name: i.name, cost: i.est_cost ?? 0, at, refused: !!no, target: no?.target });
      }
    }
    return { stops: [...stops.values()], hotel, hotelRefused, total, cuts };
  }, [messages, itinerary]);
}
