import type { AgentMsg } from "../types";

const PATHS = {
  interest: "M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.600-7 10-7 10Z",
  budget:
    "M5 7c0-1.700 3.100-3 7-3s7 1.300 7 3-3.100 3-7 3-7-1.300-7-3v5c0 1.700 3.100 3 7 3s7-1.300 7-3V7M5 12v5c0 1.700 3.100 3 7 3s7-1.300 7-3v-5",
  logistics: "M8 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0h6a3 3 0 0 0 0-6h-4a3 3 0 0 1 0-6h6a2 2 0 1 0 4 0 2 2 0 0 0-4 0",
  planner: "M6.500 5h11a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM8 3v4M16 3v4M4.500 10h15M8.500 14h4M8.500 17h7",
  sun: "M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM12 3v2M12 19v2M3 12h2M19 12h2M5.600 5.600 7 7M17 17l1.400 1.400M5.600 18.400 7 17M17 7l1.400-1.400",
  moon: "M19.500 14.500A8 8 0 0 1 9.500 4.500a8 8 0 1 0 10 10Z",
  cloud: "M7 18a4 4 0 1 1 .8-7.900A5 5 0 0 1 17.500 12a3 3 0 0 1 0 6Z",
  fog: "M7 14a4 4 0 1 1 .8-7.900A5 5 0 0 1 17.500 8a3 3 0 0 1 0 6M5 18h14M8 21h8",
  rain: "M7 15a4 4 0 1 1 .8-7.900A5 5 0 0 1 17.500 9a3 3 0 0 1-.5 6M9 18l-1 2M13 18l-1 2M17 18l-1 2",
  snow: "M7 15a4 4 0 1 1 .8-7.900A5 5 0 0 1 17.500 9a3 3 0 0 1-.5 6M8 19h.01M12 18h.01M12 21h.01M16 19h.01",
  storm: "M7 15a4 4 0 1 1 .8-7.900A5 5 0 0 1 17.500 9a3 3 0 0 1-.5 6M13 13l-3 4h4l-3 4",
  close: "M6 6l12 12M18 6 6 18",
  menu: "M5 8h14M5 16h14",
  play: "M8 5.500v13l10.500-6.500Z",
  stop: "M7 7h10v10H7Z",
  share: "M12 15V4M8 7.500 12 3.500l4 4M6 12v6a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-6",
  check: "M5 12.500 10 17.500 19 7",
  print: "M7 9V4h10v5M7 17H5a1 1 0 0 1-1-1v-5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v5a1 1 0 0 1-1 1h-2M7 14h10v6H7Z",
} as const;

export type IconName = keyof typeof PATHS;
export const isAgent = (agent: AgentMsg["agent"]): agent is Exclude<AgentMsg["agent"], "system"> => agent !== "system";

/** Line icons in one weight. They only repeat what the words next to them say. */
export default function Icon({ name, size = 24 }: { name: IconName; size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

export function Logo() {
  return (
    <svg viewBox="0 0 32 32" width="32" height="32" fill="none" strokeWidth="3" strokeLinecap="round" aria-hidden="true">
      <path d="M5 26.5 12 18l8 3 7-10" stroke="var(--thread)" strokeLinejoin="round" />
      <path d="M5 26V15M27 11V4" stroke="currentColor" />
    </svg>
  );
}
