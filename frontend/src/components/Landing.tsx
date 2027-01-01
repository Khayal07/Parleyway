import { useReducedMotion } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "../i18n";

interface Props {
  onStart: (mode: "login" | "register") => void;
}

const STEPS = 6;
const AGENTS = [
  { code: "INTEREST", color: "text-agent-interest" },
  { code: "BUDGET", color: "text-agent-budget" },
  { code: "LOGISTICS", color: "text-agent-logistics" },
  { code: "PLANNER", color: "text-agent-planner" },
] as const;

// Sample negotiation script: which agent speaks, when, and with what status
const SCRIPT = [
  { agent: 0, time: "09:30", status: "proposal" },
  { agent: 1, time: "09:30", status: "objection" },
  { agent: 2, time: "09:31", status: "objection" },
  { agent: 0, time: "09:31", status: "revision" },
  { agent: 1, time: "09:32", status: "approved" },
  { agent: 3, time: "09:32", status: "ready" },
] as const;

const STATUS_STYLE: Record<string, string> = {
  proposal: "bg-surface-2 text-ink",
  revision: "bg-surface-2 text-ink",
  objection: "bg-alert/15 text-alert",
  approved: "bg-ok/15 text-ok",
  ready: "bg-primary text-white",
};

const PINS = [
  { x: 92, y: 236, base: "#9a6a10" },
  { x: 228, y: 172, base: "#9a6a10" },
  { x: 330, y: 186, base: "#33568f" },
  { x: 396, y: 210, base: "#33568f" },
];
const ROUTE_PATH = "M92 236 C 140 150, 190 140, 228 172 S 300 230, 330 186 S 380 120, 396 210";

function pinColor(n: number, base: string, step: number | null) {
  if (step === null) return base; // static hero poster
  if (step < 1) return "#c9c0ab";
  // Stop 4 breaks the budget, stop 3 the schedule, until the revision swaps them
  if (step < 4 && ((n === 4 && step >= 2) || (n === 3 && step >= 3))) return "#c8352f";
  return base;
}

function RomePoster({ step = null, label }: { step?: number | null; label: string }) {
  return (
    <svg viewBox="0 0 460 380" className="block h-auto w-full" role="img" aria-label={label}>
      <rect width="460" height="380" fill="var(--color-paper-2)" />
      {step === null && <circle cx="352" cy="96" r="62" fill="#d9a441" />}
      <path d="M0 300 C 90 270, 150 330, 240 300 S 380 250, 460 280 L460 380 L0 380 Z" fill="#cfdbe6" />
      <g stroke="#1d2433" strokeOpacity="0.12">
        <path d="M40 40 L420 260" />
        <path d="M20 200 L440 120" />
        <path d="M120 20 L200 360" />
        <path d="M300 20 L260 360" />
      </g>
      <path
        d={ROUTE_PATH}
        fill="none"
        stroke="var(--color-accent)"
        strokeWidth="3"
        strokeDasharray="8 6"
        strokeLinecap="round"
        className="transition-opacity duration-500 motion-reduce:transition-none"
        opacity={step === null || step >= STEPS ? 1 : 0.15}
      />
      <g fontFamily="IBM Plex Mono, monospace" fontSize="14" fontWeight="500" fill="#fff" textAnchor="middle">
        {PINS.map((p, i) => (
          <g key={i}>
            <circle
              cx={p.x}
              cy={p.y}
              r="16"
              fill={pinColor(i + 1, p.base, step)}
              className="transition-[fill] duration-300 motion-reduce:transition-none"
            />
            <text x={p.x} y={p.y + 5}>
              {i + 1}
            </text>
          </g>
        ))}
      </g>
      {step === null && (
        <text x="30" y="92" fontSize="64" fontWeight="600" fill="var(--color-ink)" style={{ fontFamily: "var(--font-display)" }}>
          ROMA
        </text>
      )}
    </svg>
  );
}

// 2×2 on phones, one row of four from sm up
const HOW_CELL = [
  "border-b border-r border-line pr-3 sm:border-b-0 sm:pr-5",
  "border-b border-line pl-3 sm:border-b-0 sm:border-r sm:px-5",
  "border-r border-line pr-3 sm:px-5",
  "pl-3 sm:pl-5",
];

const posterFrame = "m-0 rounded-[4px] border border-ink bg-paper p-3 shadow-[6px_6px_0_var(--color-ink)] sm:shadow-[8px_8px_0_var(--color-ink)]";

export default function Landing({ onStart }: Props) {
  const t = useT();
  const L = t.landing;
  const reduced = useReducedMotion();
  const [step, setStep] = useState(0);
  const timer = useRef<number | null>(null);
  const boardRef = useRef<HTMLElement | null>(null);
  const observerRef = useRef<IntersectionObserver | null>(null);

  const play = useCallback(() => {
    if (timer.current) window.clearInterval(timer.current);
    if (reduced) {
      setStep(STEPS);
      return;
    }
    setStep(0);
    timer.current = window.setInterval(() => {
      setStep((s) => {
        if (s + 1 >= STEPS && timer.current) window.clearInterval(timer.current);
        return Math.min(s + 1, STEPS);
      });
    }, 1000);
  }, [reduced]);

  // The negotiation starts when its section scrolls into view, not on page load
  useEffect(() => {
    const el = boardRef.current;
    if (!el) return;
    if (!("IntersectionObserver" in window)) {
      play();
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect();
          play();
        }
      },
      { threshold: 0.3 },
    );
    io.observe(el);
    observerRef.current = io;
    return () => io.disconnect();
  }, [play]);

  useEffect(() => () => {
    if (timer.current) window.clearInterval(timer.current);
  }, []);

  const watch = () => {
    observerRef.current?.disconnect(); // or it starts over when the board scrolls into view
    boardRef.current?.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
    play();
  };

  const phase =
    step >= STEPS ? L.phaseDeal : step === 2 ? L.phaseOne : step === 3 ? L.phaseTwo : L.phaseNegotiating;

  return (
    <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-9 pb-14 pt-2 sm:gap-11 sm:pt-6">
      {/* Hero */}
      <section className="flex flex-wrap items-center gap-10 lg:gap-14">
        <div className="flex min-w-0 flex-[999_1_520px] flex-col gap-4 sm:gap-5">
          <span className="font-mono text-[11px] tracking-[0.18em] text-primary-deep sm:text-xs">{L.eyebrow}</span>
          <h2 className="font-display text-[40px] font-medium leading-[1.05] tracking-tight sm:text-6xl lg:text-[76px] lg:leading-[1.02]">
            {L.titleA}
            <br className="hidden sm:block" /> {L.titleB}
            <em className="not-italic text-primary">{L.titleEm}</em>
          </h2>
          <p className="max-w-[520px] text-base leading-relaxed text-muted sm:text-lg">{L.sub}</p>
          <div className="flex flex-col gap-2.5 pt-1 sm:flex-row sm:flex-wrap sm:gap-3">
            <button
              onClick={() => onStart("register")}
              className="rounded-lg bg-primary px-6 py-3.5 text-[15px] font-semibold text-white transition-colors hover:bg-primary-deep active:translate-y-px"
            >
              {L.ctaPlan}
            </button>
            <button
              onClick={watch}
              className="rounded-lg border border-ink px-5 py-3.5 text-[15px] font-medium text-ink transition-colors hover:bg-surface active:translate-y-px"
            >
              {L.ctaWatch} ↓
            </button>
          </div>
          <ul className="grid grid-cols-2 gap-x-3 gap-y-1.5 pt-1 font-mono text-[11px] text-muted sm:flex sm:flex-wrap sm:gap-x-5 sm:text-xs">
            {L.facts.map((f) => (
              <li key={f}>◆ {f}</li>
            ))}
          </ul>
        </div>

        <figure className={`${posterFrame} min-w-0 flex-[1_1_420px] mr-2 sm:mr-0`}>
          <RomePoster label={`${L.posterNo} — ${L.posterStops}`} />
          <figcaption className="flex justify-between gap-3 pt-3 font-mono text-[10px] tracking-[0.12em] text-ink sm:text-[11px]">
            <span>{L.posterNo}</span>
            <span className="hidden sm:inline">{L.posterStops}</span>
            <span className="sm:hidden">{L.posterDays}</span>
          </figcaption>
        </figure>
      </section>

      {/* What each agent does */}
      <section id="how" className="grid grid-cols-2 border-y border-ink sm:grid-cols-4">
        {AGENTS.map((a, i) => (
          <div
            key={a.code}
            className={`flex flex-col gap-1.5 py-4 sm:gap-2 sm:py-5 ${HOW_CELL[i]}`}
          >
            <span className={`font-mono text-[11px] sm:text-xs ${a.color}`}>
              0{i + 1} · {a.code}
            </span>
            <strong className="text-[15px] font-semibold sm:text-base">{L.agents[i][0]}</strong>
            <span className="text-[13px] leading-snug text-muted sm:text-sm">{L.agents[i][1]}</span>
          </div>
        ))}
      </section>

      {/* Sample negotiation */}
      <section id="negotiation" ref={boardRef} className="flex scroll-mt-4 flex-col gap-5 pt-2 sm:gap-6">
        <div className="flex flex-col gap-2.5">
          <span className="font-mono text-[11px] tracking-[0.16em] text-primary-deep sm:text-xs">{L.negEyebrow}</span>
          <div className="flex items-end justify-between gap-4">
            <h3 className="font-display text-[28px] font-medium leading-tight sm:text-[44px]">{L.negTitle}</h3>
            <button
              onClick={play}
              aria-label={L.replay}
              className="flex h-11 shrink-0 items-center gap-2 rounded-lg border border-ink bg-bg px-3 text-sm font-medium text-ink transition-colors hover:bg-surface active:translate-y-px sm:px-4"
            >
              <span aria-hidden>↻</span>
              <span className="hidden sm:inline">{L.replay}</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-stretch gap-6 sm:gap-8">
          <div
            className={`${posterFrame} mr-2 min-w-0 flex-[999_1_600px] px-3.5 pb-3 pt-1.5 font-mono sm:mr-0 sm:px-5 sm:pt-4`}
          >
            <div className="hidden grid-cols-[64px_130px_minmax(0,1fr)_132px] gap-3 border-b border-ink pb-2.5 text-[11px] tracking-[0.18em] text-primary-deep sm:grid">
              {L.cols.map((c, i) => (
                <span key={c} className={i === 3 ? "text-right" : ""}>
                  {c}
                </span>
              ))}
            </div>
            <ol aria-live="polite">
              {SCRIPT.map((row, i) => {
                const a = AGENTS[row.agent];
                const shown = step > i;
                return (
                  <li
                    key={i}
                    aria-hidden={!shown}
                    className={`grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 border-b border-paper-line py-3 text-sm transition-[opacity,transform] duration-300 ease-out motion-reduce:transition-none sm:grid-cols-[64px_130px_minmax(0,1fr)_132px] sm:items-center ${
                      shown ? "translate-y-0 opacity-100" : "-translate-y-2 opacity-0"
                    }`}
                  >
                    <span className="hidden text-muted sm:block">{row.time}</span>
                    <span className={`text-[11px] font-semibold tracking-[0.06em] sm:text-sm ${a.color}`}>
                      {a.code}
                      <span className="font-normal text-muted sm:hidden"> · {row.time}</span>
                    </span>
                    <span className="col-span-2 row-start-2 font-body text-sm leading-snug text-ink sm:col-span-1 sm:row-start-auto sm:font-mono">
                      {L.msgs[i]}
                    </span>
                    <span
                      className={`col-start-2 row-start-1 justify-self-end rounded px-2 py-1 text-[10px] tracking-[0.08em] sm:col-start-auto sm:row-start-auto sm:text-[11px] ${
                        STATUS_STYLE[row.status]
                      }`}
                    >
                      {L.statuses[row.status]}
                    </span>
                  </li>
                );
              })}
            </ol>
            <div className="flex justify-between pt-3 text-[11px] text-muted sm:text-xs">
              <span>
                {step} / {STEPS} {L.messages}
              </span>
              <span>{phase}</span>
            </div>
          </div>

          <figure className={`${posterFrame} mr-2 flex min-w-0 flex-[1_1_320px] flex-col gap-2.5 sm:mr-0`}>
            <RomePoster step={step} label={L.mapNotes[Math.min(step, STEPS)]} />
            <figcaption className="font-mono text-[10px] tracking-[0.1em] text-ink sm:text-[11px]">
              {L.mapNotes[Math.min(step, STEPS)]}
            </figcaption>
          </figure>
        </div>
      </section>
    </div>
  );
}
