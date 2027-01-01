import { useLang, useT, type Lang } from "../i18n";

export type View = "planner" | "myTrips";

interface Props {
  userEmail: string | null;
  shared: boolean; // somebody else's trip, opened with a share link
  tripOpen: boolean;
  view: View;
  onLang: (lang: Lang) => void;
  onGoTo: (view: View) => void;
  onSignIn: () => void;
  onLogout: () => void;
}

const button =
  "rounded-lg border border-line px-3 py-1.5 text-sm text-ink transition-all hover:border-muted hover:bg-surface active:translate-y-px max-sm:min-h-10";

// Landing anchors scroll inside the page's own scroll box
const jumpTo = (id: string) => (e: React.MouseEvent) => {
  e.preventDefault();
  const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  document.getElementById(id)?.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
};

// One line; on a phone two: the name with the language switch, and the actions below
export default function Header({ userEmail, shared, tripOpen, view, onLang, onGoTo, onSignIn, onLogout }: Props) {
  const t = useT();
  const lang = useLang();
  const inMyTrips = view === "myTrips" && !tripOpen;

  return (
    <header className="rule-double mb-4 flex flex-wrap items-end justify-end gap-x-1 gap-y-3 pb-4 sm:mb-6 sm:gap-x-3">
      <div className="mr-auto">
        <h1 className="font-display text-3xl font-semibold tracking-tight">
          Parleyway<span className="text-primary">.</span>
        </h1>
        <p className="whitespace-nowrap font-mono text-[11px] tracking-[0.25em] text-muted">{t.tagline}</p>
      </div>
      {!userEmail && !shared && (
        <nav
          className="mr-2 hidden items-center gap-5 self-end py-1.5 text-sm md:flex"
          aria-label={t.landing.navLabel}
        >
          <a href="#how" onClick={jumpTo("how")} className="text-ink transition-colors hover:text-primary-deep">
            {t.landing.navHow}
          </a>
          <a
            href="#negotiation"
            onClick={jumpTo("negotiation")}
            className="text-ink transition-colors hover:text-primary-deep"
          >
            {t.landing.navSample}
          </a>
        </nav>
      )}
      <div
        className="flex overflow-hidden rounded-lg border border-line font-mono text-xs"
        role="group"
        aria-label={t.language}
      >
        {(["en", "az"] as Lang[]).map((l) => (
          <button
            key={l}
            onClick={() => onLang(l)}
            aria-pressed={lang === l}
            className={`px-2.5 py-1.5 transition-colors max-sm:min-h-10 max-sm:min-w-10 ${
              lang === l ? "bg-ink text-white" : "text-muted hover:text-ink"
            }`}
          >
            {l.toUpperCase()}
          </button>
        ))}
      </div>
      {shared ? (
        <span className="rounded-md bg-surface-2 px-2 py-1 font-mono text-[10px] tracking-widest text-muted">
          {t.viewOnly}
        </span>
      ) : !userEmail ? (
        <button onClick={onSignIn} className={button}>
          {t.landing.signIn}
        </button>
      ) : (
        <div className="flex items-center gap-2 max-sm:w-full sm:gap-3">
          <button onClick={() => onGoTo(inMyTrips ? "planner" : "myTrips")} className={button}>
            {inMyTrips ? t.backToPlanner : t.myTrips}
          </button>
          {tripOpen && (
            <button onClick={() => onGoTo("planner")} className={button}>
              {t.newTrip}
            </button>
          )}
          <span className="hidden font-mono text-xs text-muted sm:inline">{userEmail}</span>
          <button
            onClick={onLogout}
            className="py-1 text-sm text-muted underline-offset-2 transition-colors hover:text-ink hover:underline max-sm:ml-auto max-sm:min-h-10 max-sm:px-2"
          >
            {t.logout}
          </button>
        </div>
      )}
    </header>
  );
}
