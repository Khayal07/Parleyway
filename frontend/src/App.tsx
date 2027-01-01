import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  clearAuth,
  createTrip,
  errorCode,
  getEmail,
  getSharedTrip,
  getTrip,
  openTripStream,
  SessionExpiredError,
} from "./api";
import AuthForm from "./components/AuthForm";
import Landing from "./components/Landing";
import MissionControl from "./components/MissionControl";
import MyTrips from "./components/MyTrips";
import PrintableItinerary from "./components/PrintableItinerary";
import PlannerHome from "./components/PlannerHome";
import { LangContext, getInitialLang, translations, type Lang } from "./i18n";
import { planCenter } from "./lib/lodging";
import { derivePhase, initialStreamState, streamReducer } from "./streamState";
import type { Trip, TripInput } from "./types";

export default function App() {
  const [lang, setLang] = useState<Lang>(getInitialLang);
  const [userEmail, setUserEmail] = useState<string | null>(getEmail);
  const [view, setView] = useState<"planner" | "myTrips">("planner");
  const [trip, setTrip] = useState<Trip | null>(null);
  const [stream, dispatch] = useReducer(streamReducer, initialStreamState);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState(""); // an apiErrors code
  const [selectedDay, setSelectedDay] = useState(0);
  const [authMode, setAuthMode] = useState<"login" | "register" | null>(null);
  const closeRef = useRef<(() => void) | null>(null);
  // For answers that arrive late: openRef counts what the user asked to open (an older answer is
  // dropped), tripIdRef is the trip on screen right now
  const openRef = useRef(0);
  const tripIdRef = useRef<string | null>(null);
  tripIdRef.current = trip?.id ?? null;
  // Oxu-yalnız paylaşma rejimi: /?share=TOKEN — auth tələb olunmur
  const [shareToken] = useState(() => new URLSearchParams(window.location.search).get("share"));

  useEffect(() => () => closeRef.current?.(), []);

  useEffect(() => {
    if (!shareToken) return;
    let alive = true;
    getSharedTrip(shareToken)
      .then((detail) => {
        if (!alive) return;
        setTrip(detail);
        dispatch({
          type: "replay",
          messages: detail.messages,
          status: detail.status,
          itinerary: detail.itinerary,
        });
      })
      .catch((e) => alive && setError(errorCode(e)));
    return () => {
      alive = false;
    };
  }, [shareToken]);

  useEffect(() => {
    localStorage.setItem("parleyway-lang", lang);
    document.documentElement.lang = lang;
  }, [lang]);

  const t = translations[lang];
  const { messages, status, itinerary } = stream;
  const phase = derivePhase(trip, status);

  // Şəhərin mərkəzi ilk system mesajının payload-ından gəlir
  const cityCenter = useMemo<[number, number] | null>(() => {
    const m = messages.find((x) => x.agent === "system" && x.payload && "lat" in x.payload);
    if (m) return [m.payload!.lat as number, m.payload!.lon as number];
    // The city itself was not found, but the plan may still have places to show
    return itinerary && planCenter(itinerary);
  }, [messages, itinerary]);

  const handleApiError = (e: unknown) => {
    if (e instanceof SessionExpiredError) {
      reset(); // the next person to sign in must not see this trip
      setUserEmail(null);
    }
    setError(errorCode(e));
  };

  const attachStream = (tripId: string) => {
    closeRef.current?.();
    closeRef.current = openTripStream(tripId, {
      onMessage: (m) => dispatch({ type: "live_message", msg: m }),
      onStatus: (s) => dispatch({ type: "status", status: s }),
      onItinerary: (it) => dispatch({ type: "itinerary", itinerary: it }),
      onDone: () => {},
      onError: setError,
      onAuthLost: () => handleApiError(new SessionExpiredError()),
    });
  };

  const start = async (input: Omit<TripInput, "language">) => {
    const request = ++openRef.current;
    setError("");
    setStarting(true);
    dispatch({ type: "reset" });
    setSelectedDay(0);
    try {
      const t2 = await createTrip({ ...input, language: lang });
      if (request !== openRef.current) return;
      setTrip(t2);
      dispatch({ type: "status", status: "planning" });
      attachStream(t2.id);
    } catch (e) {
      if (request === openRef.current) handleApiError(e);
    } finally {
      setStarting(false);
    }
  };

  // "Səyahətlərim"dən köhnə trip-i açır; hələ bitməyibsə canlı stream-ə qoşulur
  const openPastTrip = async (tripId: string) => {
    const request = ++openRef.current;
    setError("");
    try {
      const detail = await getTrip(tripId);
      if (request !== openRef.current) return;
      setTrip(detail);
      dispatch({
        type: "replay",
        messages: detail.messages,
        status: detail.status,
        itinerary: detail.itinerary,
      });
      setSelectedDay(0);
      setView("planner");
      if (detail.status === "pending" || detail.status === "planning") {
        attachStream(tripId);
      }
    } catch (e) {
      if (request === openRef.current) handleApiError(e);
    }
  };

  const reset = () => {
    openRef.current++;
    closeRef.current?.();
    setTrip(null);
    dispatch({ type: "reset" });
    setError("");
  };

  const logout = () => {
    reset();
    clearAuth();
    setUserEmail(null);
    setView("planner");
  };

  // Landing anchors scroll inside the page's own scroll box
  const jumpTo = (id: string) => (e: React.MouseEvent) => {
    e.preventDefault();
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.getElementById(id)?.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
  };

  // Esc closes the sign-in dialog
  useEffect(() => {
    if (!authMode) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setAuthMode(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [authMode]);

  const langSwitcher = (
    <div
      className="flex overflow-hidden rounded-lg border border-line font-mono text-xs"
      role="group"
      aria-label="Language"
    >
      {(["en", "az"] as Lang[]).map((l) => (
        <button
          key={l}
          onClick={() => setLang(l)}
          aria-pressed={lang === l}
          className={`px-2.5 py-1.5 transition-colors ${
            lang === l ? "bg-ink text-white" : "text-muted hover:text-ink"
          }`}
        >
          {l.toUpperCase()}
        </button>
      ))}
    </div>
  );

  const mission = trip && (
    <MissionControl
      trip={trip}
      phase={phase}
      status={status}
      messages={messages}
      itinerary={itinerary}
      cityCenter={cityCenter}
      selectedDay={selectedDay}
      onSelectDay={setSelectedDay}
      onItineraryChange={(it) => {
        if (tripIdRef.current === trip.id) dispatch({ type: "itinerary", itinerary: it });
      }}
      onError={handleApiError}
      readOnly={!!shareToken}
    />
  );

  return (
    <LangContext.Provider value={{ lang, setLang }}>
      {trip && itinerary && <PrintableItinerary trip={trip} itinerary={itinerary} />}
      <div className="app-screen mx-auto flex h-screen max-w-[1700px] flex-col px-4 py-5">
        {authMode && !userEmail && (
          <div
            className="fixed inset-0 z-[2000] flex items-start justify-center overflow-y-auto bg-ink/40 p-4 pt-16 sm:items-center sm:pt-4"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setAuthMode(null);
            }}
          >
            <div role="dialog" aria-modal="true" aria-label={t.authTitle} className="relative w-full max-w-md">
              <button
                onClick={() => setAuthMode(null)}
                aria-label={t.landing.close}
                className="absolute right-3 top-3 z-10 flex h-10 w-10 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface hover:text-ink"
              >
                ✕
              </button>
              <AuthForm
                key={authMode}
                initialMode={authMode}
                embedded
                onAuthed={(email) => {
                  setError("");
                  setAuthMode(null);
                  setUserEmail(email);
                }}
              />
            </div>
          </div>
        )}
        <header className="rule-double mb-6 flex items-end justify-between pb-4">
          <div>
            <h1 className="font-display text-3xl font-semibold tracking-tight">
              Parleyway<span className="text-primary">.</span>
            </h1>
            <p className="whitespace-nowrap font-mono text-[11px] tracking-[0.25em] text-muted">{t.tagline}</p>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2 sm:gap-3">
            {!userEmail && !shareToken && (
              <nav className="mr-2 hidden items-center gap-5 text-sm md:flex" aria-label="Landing">
                <a href="#how" onClick={jumpTo("how")} className="text-ink transition-colors hover:text-primary-deep">
                  {t.landing.navHow}
                </a>
                <a href="#negotiation" onClick={jumpTo("negotiation")} className="text-ink transition-colors hover:text-primary-deep">
                  {t.landing.navSample}
                </a>
              </nav>
            )}
            {langSwitcher}
            {!userEmail && !shareToken && (
              <button
                onClick={() => setAuthMode("login")}
                className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink transition-all hover:border-muted hover:bg-surface active:translate-y-px"
              >
                {t.landing.signIn}
              </button>
            )}
            {shareToken && (
              <span className="rounded-md bg-surface-2 px-2 py-1 font-mono text-[10px] tracking-widest text-muted">
                {t.viewOnly}
              </span>
            )}
            {userEmail && !shareToken && (
              <>
                <button
                  onClick={() => {
                    reset();
                    setView(view === "myTrips" ? "planner" : "myTrips");
                  }}
                  className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink transition-all hover:border-muted hover:bg-surface active:translate-y-px"
                >
                  {view === "myTrips" ? t.backToPlanner : t.myTrips}
                </button>
                {trip && view === "planner" && (
                  <button
                    onClick={reset}
                    className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink transition-all hover:border-muted hover:bg-surface active:translate-y-px"
                  >
                    {t.newTrip}
                  </button>
                )}
                <div className="flex items-baseline gap-2">
                  <span className="hidden font-mono text-xs text-muted sm:inline">{userEmail}</span>
                  <button
                    onClick={logout}
                    className="text-sm text-muted underline-offset-2 transition-colors hover:text-ink hover:underline"
                  >
                    {t.logout}
                  </button>
                </div>
              </>
            )}
          </div>
        </header>

        {error && (
          <div className="mb-4 rounded-lg border border-alert/40 bg-alert/5 px-4 py-3 text-sm text-alert">
            {t.apiErrors[error] ?? t.apiErrors.request_failed}
            {trip && phase === "streaming" && error === "connection_lost" && (
              <button
                onClick={() => {
                  setError("");
                  attachStream(trip.id);
                }}
                className="ml-3 font-semibold underline underline-offset-2"
              >
                {t.tryAgain}
              </button>
            )}
          </div>
        )}

        {shareToken ? (
          trip ? (
            <div className="flex min-h-0 flex-1 flex-col">{mission}</div>
          ) : !error ? (
            <p className="py-10 text-center font-mono text-sm text-muted">{t.loadingTrip}</p>
          ) : null
        ) : !userEmail ? (
          <div className="-mx-4 min-h-0 flex-1 overflow-y-auto px-4">
            <Landing onStart={setAuthMode} />
          </div>
        ) : view === "myTrips" ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <MyTrips
              onOpen={openPastTrip}
              onNew={() => {
                reset();
                setView("planner");
              }}
              onError={handleApiError}
            />
          </div>
        ) : (
          <AnimatePresence mode="wait">
            {!trip ? (
              <motion.div
                key="form"
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.96, filter: "blur(4px)" }}
                transition={{ duration: 0.3 }}
                className="-mx-4 min-h-0 flex-1 overflow-y-auto px-4 pb-8 pt-2 sm:pt-4"
              >
                <PlannerHome onSubmit={start} busy={starting} onOpenTrip={openPastTrip} onError={handleApiError} />
              </motion.div>
            ) : (
              <motion.div
                key="mission"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.35 }}
                className="flex min-h-0 flex-1 flex-col"
              >
                {mission}
              </motion.div>
            )}
          </AnimatePresence>
        )}
      </div>
    </LangContext.Provider>
  );
}
