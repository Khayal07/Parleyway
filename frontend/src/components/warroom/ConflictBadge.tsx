import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useState } from "react";
import { useT } from "../../i18n";
import type { Conflict } from "../../hooks/useAgentStatuses";

interface Props {
  conflicts: Conflict[];
}

// Canlı konflikt kartı: etiraz gələndə qırmızı yanır; həll olunanda (revision/approval)
// eyni kart yaşıl "KONSENSUS ƏLDƏ OLUNDU"-ya morph olur və 4 saniyə sonra yığılır.
// Yalnız bu sessiyada AÇIQ görünmüş konfliktlər göstərilir — replay-dəki köhnələr yox.
export default function ConflictBadge({ conflicts }: Props) {
  const t = useT();
  const reduced = useReducedMotion();
  const [shownId, setShownId] = useState<number | null>(null);

  const lastOpen = [...conflicts].reverse().find((c) => !c.resolved);
  const shown = conflicts.find((c) => c.msgId === shownId);
  const open = !shown?.resolved;

  useEffect(() => {
    if (lastOpen) setShownId(lastOpen.msgId);
  }, [lastOpen?.msgId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (open) return;
    const id = setTimeout(() => setShownId(null), 4000);
    return () => clearTimeout(id);
  }, [shownId, open]);

  return (
    <AnimatePresence>
      {shown && (
        <motion.div
          initial={reduced ? false : { opacity: 0, y: -6 }}
          animate={{
            opacity: 1,
            y: 0,
            backgroundColor: open ? "oklch(0.55 0.2 25 / 0.07)" : "oklch(0.52 0.14 152 / 0.08)",
            borderColor: open ? "oklch(0.55 0.2 25 / 0.55)" : "oklch(0.52 0.14 152 / 0.55)",
          }}
          exit={{ opacity: 0, height: 0, marginTop: -12, transition: { duration: 0.35 } }}
          transition={
            reduced ? { duration: 0.15 } : { type: "spring", stiffness: 200, damping: 24 }
          }
          className="overflow-hidden rounded-lg border px-3 py-2"
        >
          <div
            className={`flex items-center gap-2 font-mono text-[10px] font-semibold tracking-widest ${
              open ? "text-alert" : "text-ok"
            }`}
          >
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.span
                key={open ? "warn" : "ok"}
                initial={reduced ? false : { scale: 0.5, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.5, opacity: 0 }}
                transition={{ type: "spring", stiffness: 500, damping: 25 }}
                aria-hidden
              >
                {open ? "⚠" : "✓"}
              </motion.span>
            </AnimatePresence>
            {open ? t.conflict[shown.agent] : t.consensusReached}
            <span className="font-normal opacity-70">R{shown.round}</span>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
