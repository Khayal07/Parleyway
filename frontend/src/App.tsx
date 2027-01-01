import { AnimatePresence, motion, MotionConfig } from "motion/react";
import { lazy, Suspense, useEffect, useMemo, useReducer, useRef, useState } from "react";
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
import AuthDialog from "./components/AuthDialog";
import ErrorBoundary from "./components/ErrorBoundary";
import Header, { type View } from "./components/Header";
import Landing from "./components/Landing";
import MyTrips from "./components/MyTrips";
import PrintableItinerary from "./components/PrintableItinerary";
import PlannerHome from "./components/PlannerHome";
import { LangContext, getInitialLang, translations, type Lang } from "./i18n";
import { planCenter } from "./lib/lodging";
import { derivePhase, initialStreamState, streamReducer } from "./streamState";
import type { Trip, TripDetail, TripInput } from "./types";

// The map and the agent chat are a big part of the code and the landing page does not need them
const loadMission = () => import("./components/MissionControl");
const MissionControl = lazy(loadMission);

// The open trip is in the address (/?trip=<id>), so back, reload and bookmarks work
const tripInUrl = () => new URLSearchParams(window.location.search).get("trip");

function putTripInUrl(id: string | null) {
  if (id !== tripInUrl()) window.history.pushState(null, "", id ? `/?trip=${encodeURIComponent(id)}` : "/");
}

export default function App() {
  const [lang, setLang] = useState<Lang>(getInitialLang);
  const [userEmail, setUserEmail] = useState<string | null>(getEmail);
  // Oxu-yalnız paylaşma rejimi: /?share=TOKEN — auth tələb olunmur
  const [shareToken] = useState(() => new URLSearchParams(window.location.search).get("share"));
  const [view, setView] = useState<View>("planner"); // the screen behind an open trip
  const [trip, setTrip] = useState<Trip | null>(null);
  const [stream, dispatch] = useReducer(streamReducer, initialStreamState);
  const [loading, setLoading] = useState(() => !!shareToken || (!!userEmail && !!tripInUrl()));
  const [starting, setStarting] = useState(false);
  const [draft, setDraft] = useState<TripInput>(); // what the form starts with
  const [error, setError] = useState(""); // an apiErrors code
  const [selectedDay, setSelectedDay] = useState(0);
  const [authMode, setAuthMode] = useState<"login" | "register" | null>(() =>
    !shareToken && !userEmail && tripInUrl() ? "login" : null,
  );
  const closeRef = useRef<(() => void) | null>(null);
  // For answers that arrive late: openRef counts what the user asked to open (an older answer is
  // dropped), tripIdRef is the trip on screen right now
  const openRef = useRef(0);
  const tripIdRef = useRef<string | null>(null);
  tripIdRef.current = trip?.id ?? null;

  const t = translations[lang];
  const { messages, status, itinerary } = stream;
  const phase = derivePhase(status);
  const signingIn = authMode !== null && !userEmail;

  const showTrip = (detail: TripDetail) => {
    setTrip(detail);
    dispatch({
      type: "replay",
      messages: detail.messages,
      status: detail.status,
      itinerary: detail.itinerary,
    });
    setSelectedDay(0);
  };

  const closeTrip = () => {
    openRef.current++;
    closeRef.current?.();
    setTrip(null);
    dispatch({ type: "reset" });
    setLoading(false);
    setError("");
  };

  const goTo = (next: View) => {
    closeTrip();
    putTripInUrl(null);
    setView(next);
  };

  const signOut = () => {
    setDraft(undefined); // the next person to sign in must not see it
    setUserEmail(null);
  };

  const handleApiError = (e: unknown) => {
    if (e instanceof SessionExpiredError) {
      // The address keeps the trip: signing in again leads back to it, and nobody else may read it
      closeTrip();
      signOut();
    }
    setError(errorCode(e));
  };

  const attachStream = (tripId: string) => {
    closeRef.current?.();
    setError("");
    dispatch({ type: "status", status: "planning" });
    closeRef.current = openTripStream(tripId, {
      onMessage: (m) => dispatch({ type: "live_message", msg: m }),
      onStatus: (s) => dispatch({ type: "status", status: s }),
      onItinerary: (it) => dispatch({ type: "itinerary", itinerary: it }),
      onError: setError,
      onAuthLost: () => handleApiError(new SessionExpiredError()),
    });
  };

  /** Puts a trip on screen and in the address; one that is not finished continues live. */
  const openTrip = (detail: TripDetail) => {
    closeTrip();
    showTrip(detail);
    putTripInUrl(detail.id);
    if (detail.status === "pending" || detail.status === "planning") attachStream(detail.id);
  };

  const loadTrip = async (tripId: string) => {
    const request = ++openRef.current;
    setError("");
    try {
      const detail = await getTrip(tripId);
      if (request === openRef.current) openTrip(detail);
    } catch (e) {
      if (request !== openRef.current) return;
      setLoading(false);
      handleApiError(e);
    }
  };

  const start = async (input: Omit<TripInput, "language">) => {
    const user = getEmail();
    setError("");
    setStarting(true);
    try {
      const created = await createTrip({ ...input, language: lang });
      // The agents start when the trip is opened, so it opens even if the user went elsewhere
      // meanwhile. After a log out it waits in "My trips".
      if (getEmail() === user) openTrip({ ...created, messages: [], itinerary: null });
    } catch (e) {
      if (getEmail() === user || e instanceof SessionExpiredError) handleApiError(e);
    } finally {
      setStarting(false);
    }
  };

  const logout = () => {
    goTo("planner");
    clearAuth();
    signOut();
  };

  useEffect(() => () => closeRef.current?.(), []);

  useEffect(() => {
    if (!shareToken) return;
    let alive = true;
    getSharedTrip(shareToken)
      .then((detail) => alive && showTrip(detail))
      .catch((e) => alive && setError(errorCode(e)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [shareToken]);

  // Follow the address: on page load, after signing in, and on back / forward
  useEffect(() => {
    if (!userEmail || shareToken) return;
    const follow = () => {
      const id = tripInUrl();
      if (id && id === tripIdRef.current) return;
      closeTrip();
      if (!id) return;
      setLoading(true);
      void loadTrip(id);
    };
    follow();
    window.addEventListener("popstate", follow);
    return () => window.removeEventListener("popstate", follow);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userEmail, shareToken]);

  // After a failed run the form opens with what was typed before
  useEffect(() => {
    if (trip) setDraft(phase === "failed" ? trip : undefined);
  }, [trip, phase]);

  // Signed in: the trip screen comes next, so its code may already load
  useEffect(() => {
    if (userEmail || shareToken) loadMission().catch(() => {}); // the trip screen reports it
  }, [userEmail, shareToken]);

  useEffect(() => {
    localStorage.setItem("parleyway-lang", lang);
    document.documentElement.lang = lang;
  }, [lang]);

  useEffect(() => {
    document.title = trip ? `${trip.city} — Parleyway` : t.pageTitle;
  }, [trip, t]);

  // Şəhərin mərkəzi ilk system mesajının payload-ından gəlir
  const cityCenter = useMemo<[number, number] | null>(() => {
    const m = messages.find((x) => x.agent === "system" && x.payload && "lat" in x.payload);
    if (m) return [m.payload!.lat as number, m.payload!.lon as number];
    // The city itself was not found, but the plan may still have places to show
    return itinerary && planCenter(itinerary);
  }, [messages, itinerary]);

  const loadingNote = <p className="py-10 text-center font-mono text-sm text-muted">{t.loadingTrip}</p>;

  const mission = trip && (
    <ErrorBoundary key={trip.id}>
      <Suspense fallback={loadingNote}>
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
            if (tripIdRef.current !== trip.id) return;
            setError("");
            dispatch({ type: "itinerary", itinerary: it });
          }}
          onError={(e) => {
            // A late error of a trip that is no longer on screen; an ended session always counts
            if (tripIdRef.current !== trip.id && !(e instanceof SessionExpiredError)) return;
            handleApiError(e);
          }}
          onSuccess={() => setError("")}
          // While the error message is open it has this button itself
          onRetry={phase === "waiting" && !error ? () => attachStream(trip.id) : undefined}
          readOnly={!!shareToken}
        />
      </Suspense>
    </ErrorBoundary>
  );

  const screen = loading ? (
    loadingNote
  ) : shareToken ? (
    <div className="flex min-h-0 flex-1 flex-col">{mission}</div>
  ) : !userEmail ? (
    <div className="-mx-4 min-h-0 flex-1 overflow-y-auto px-4">
      <Landing onStart={setAuthMode} />
    </div>
  ) : !trip && view === "myTrips" ? (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <MyTrips onOpen={loadTrip} onNew={() => goTo("planner")} onError={handleApiError} />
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
          <PlannerHome
            defaults={draft}
            onSubmit={start}
            busy={starting}
            onOpenTrip={loadTrip}
            onError={handleApiError}
          />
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
  );

  return (
    <LangContext.Provider value={lang}>
      <MotionConfig reducedMotion="user">
        {trip && itinerary && <PrintableItinerary trip={trip} itinerary={itinerary} />}
        {signingIn && (
          <AuthDialog
            key={authMode}
            initialMode={authMode}
            onClose={() => setAuthMode(null)}
            onAuthed={(email) => {
              setError("");
              setAuthMode(null);
              setLoading(!!tripInUrl());
              setUserEmail(email);
            }}
          />
        )}
        <div className="app-screen mx-auto flex h-dvh max-w-[1700px] flex-col px-4 py-5" inert={signingIn}>
          <Header
            userEmail={userEmail}
            shared={!!shareToken}
            tripOpen={!!trip}
            view={view}
            onLang={setLang}
            onGoTo={goTo}
            onSignIn={() => setAuthMode("login")}
            onLogout={logout}
          />

          {error && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-3 rounded-lg border border-alert/40 bg-alert/5 px-4 py-3 text-sm text-alert"
            >
              <span className="min-w-0 flex-1">{t.apiErrors[error] ?? t.apiErrors.request_failed}</span>
              {trip && phase === "waiting" && (
                <button
                  onClick={() => attachStream(trip.id)}
                  className="font-semibold underline underline-offset-2"
                >
                  {t.tryAgain}
                </button>
              )}
              <button onClick={() => setError("")} aria-label={t.close} className="-my-1 h-7 w-7 shrink-0">
                ✕
              </button>
            </div>
          )}

          {screen}
        </div>
      </MotionConfig>
    </LangContext.Provider>
  );
}
