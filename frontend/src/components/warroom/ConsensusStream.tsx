import { motion, useReducedMotion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../../i18n";
import type { Phase } from "../../streamState";
import type { AgentMsg } from "../../types";
import StreamLine, { type StreamLineMode } from "./StreamLine";

interface Props {
  messages: AgentMsg[];
  phase: Phase;
  onRetry?: () => void;
}

const PHASE_DOT: Record<Phase, string> = {
  streaming: "typing-dot bg-primary",
  waiting: "bg-muted",
  done: "bg-ok",
  failed: "bg-alert",
};

// Canlı log axını. Eyni anda yalnız BİR mesaj typewriter olur (FIFO);
// typedUpTo id-watermark-ı hansı mesajların artıq tam göründüyünü izləyir.
export default function ConsensusStream({ messages, phase, onRetry }: Props) {
  const t = useT();
  const reduced = useReducedMotion();
  const [typedUpTo, setTypedUpTo] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const lastTopRef = useRef(0);

  const pendingIds = useMemo(
    () => messages.filter((m) => m.live && m.id > typedUpTo).map((m) => m.id),
    [messages, typedUpTo],
  );

  // Reduced motion: typing yoxdur. Burst (reconnect seli): yalnız ən yenisi yazılsın.
  useEffect(() => {
    if (pendingIds.length === 0) return;
    if (reduced) {
      setTypedUpTo(pendingIds[pendingIds.length - 1]);
    } else if (pendingIds.length > 3) {
      setTypedUpTo(pendingIds[pendingIds.length - 2]);
    }
  }, [pendingIds, reduced]);

  const activeId = !reduced && pendingIds.length > 0 ? pendingIds[0] : null;

  // The chat follows its last line until the user scrolls up. Only a move up counts: when the text
  // grows before the scroll event arrives, the view is far from the end without anyone scrolling.
  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    if (atEnd || el.scrollTop < lastTopRef.current) stickRef.current = atEnd;
    lastTopRef.current = el.scrollTop;
  };

  // Typed letters, new messages, the final stamp and the phone's tabs all change a size
  useEffect(() => {
    const el = scrollRef.current!;
    const observer = new ResizeObserver(() => {
      if (stickRef.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    observer.observe(el.firstElementChild!);
    return () => observer.disconnect();
  }, []);

  const planning = phase === "streaming";
  const status = { streaming: t.statusActive, waiting: t.statusWaiting, done: t.statusIdle, failed: t.statusFailed };
  // Yekun ştamp — typewriter növbəsi bitəndən sonra
  const finished = (phase === "done" || phase === "failed") && messages.length > 0 && activeId == null;
  const stamp = phase === "failed" ? t.missionFailed : t.missionComplete;

  const modeFor = (m: AgentMsg): StreamLineMode => {
    if (!m.live || m.id <= typedUpTo) return "static";
    if (m.id === activeId) return "typing";
    return "queued";
  };

  return (
    <div className="panel flex min-h-0 flex-1 flex-col">
      <header className="flex items-center justify-between border-b border-line px-4 py-2.5">
        <span className="font-mono text-[11px] font-medium tracking-[0.2em] text-muted">
          {t.consensusStream}
        </span>
        <span className="flex items-center gap-1.5 font-mono text-[11px] text-muted">
          <span className={`h-2 w-2 rounded-full ${PHASE_DOT[phase]}`} />
          {status[phase]}
          {onRetry && (
            <button onClick={onRetry} className="ml-1.5 font-semibold text-primary-deep underline underline-offset-2">
              {t.tryAgain}
            </button>
          )}
        </span>
      </header>

      {messages.length === 0 && !planning && (
        <p className="py-8 text-center font-mono text-xs text-muted">{t.chatEmpty}</p>
      )}

      {/* The same talk for a screen reader: whole messages, because below they are typed letter by letter */}
      <div role="log" aria-label={t.consensusStream} className="sr-only">
        {messages.filter((m) => modeFor(m) === "static").map((m) => (
          <p key={m.id}>
            {t.agents[m.agent]}: {m.content}
          </p>
        ))}
        {finished && <p>{stamp}</p>}
      </div>

      <div ref={scrollRef} onScroll={handleScroll} className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        <div aria-hidden>
          {messages.map((m) => (
            <StreamLine
              key={m.id}
              msg={m}
              mode={modeFor(m)}
              onTyped={() => setTypedUpTo((prev) => Math.max(prev, m.id))}
            />
          ))}
          {planning && activeId == null && (
            <div className="flex items-center gap-1.5 px-1 pt-2">
              <span className="typing-dot h-1.5 w-1.5 rounded-full bg-primary" />
              <span className="typing-dot h-1.5 w-1.5 rounded-full bg-primary" />
              <span className="typing-dot h-1.5 w-1.5 rounded-full bg-primary" />
            </div>
          )}

          {finished && (
            <motion.div
              initial={reduced ? false : { opacity: 0, scale: 0.92 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ type: "spring", stiffness: 260, damping: 20 }}
              className={`mt-3 rounded border py-2 text-center font-mono text-[10px] font-semibold tracking-[0.3em] ${
                phase === "failed"
                  ? "border-alert/60 bg-alert/5 text-alert"
                  : "border-ok/50 bg-ok/10 text-ok"
              }`}
            >
              ✦ {stamp}
            </motion.div>
          )}
        </div>
      </div>
    </div>
  );
}
