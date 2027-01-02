import { MotionConfig } from "motion/react";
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
import Landing from "./components/home/Landing";
import MyTrips from "./components/home/MyTrips";
import SharedGone from "./components/home/SharedGone";
import PlannerHome from "./components/home/PlannerHome";
import Icon from "./components/Icon";
import PrintableItinerary from "./components/PrintableItinerary";
import { LangContext, getInitialLang, translations, type Lang } from "./i18n";
import { planCenter } from "./lib/lodging";
import { derivePhase, initialStreamState, streamReducer } from "./streamState";
import { sampleItinerary, sampleTrip } from "./sample/sample";
import type { Trip, TripDetail, TripInput } from "./types";

// The trip screen is a big part of the code and the landing page does not need it
const loadTripScreen = () => import("./components/trip/TripScreen");
const TripScreen = lazy(loadTripScreen);
const SampleTrip = lazy(() => import("./components/home/SampleTrip"));

// The open trip is in the address (/?trip=<id>), so back, reload and bookmarks work
const tripInUrl = () => new URLSearchParams(window.location.search).get("trip");

const sampleInUrl = () => new URLSearchParams(window.location.search).has("sample");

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
  const [sharedGone, setSharedGone] = useState(false); // the share link itself is the problem, not the connection
  const [starting, setStarting] = useState(false);
  const [draft, setDraft] = useState<TripInput>(); // what the form starts with
  const [error, setError] = useState(""); // an apiErrors code
  const [sample, setSample] = useState(sampleInUrl); // the sample run of the landing page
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
    setSample(false);
    if (window.location.search) window.history.pushState(null, "", "/");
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

  // Every wish to load the shared trip is a new number
  const [sharedTry, setSharedTry] = useState(0);
  useEffect(() => {
    if (!shareToken) return;
    let alive = true;
    setLoading(true);
    setError("");
    getSharedTrip(shareToken)
      .then((detail) => alive && showTrip(detail))
      .catch((e) => {
        if (!alive) return;
        setError(errorCode(e));
        setSharedGone(errorCode(e) === "share_link_invalid");
      })
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [shareToken, sharedTry]);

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

  useEffect(() => {
    const follow = () => setSample(sampleInUrl());
    window.addEventListener("popstate", follow);
    return () => window.removeEventListener("popstate", follow);
  }, []);

  // After a failed run the form opens with what was typed before
  useEffect(() => {
    if (trip) setDraft(phase === "failed" ? trip : undefined);
  }, [trip, phase]);

  // Signed in: the trip screen comes next, so its code may already load
  useEffect(() => {
    if (userEmail || shareToken) loadTripScreen().catch(() => {}); // the trip screen reports it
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

  const loadingNote = (
    <div className="middle" role="status">
      <p className="l">{t.loadingTrip}</p>
      <span className="dots" aria-hidden="true"><i /><i /><i /></span>
    </div>
  );

  // An answer that comes late belongs to the trip it was asked for, not to the one on screen now
  const onTripError = (e: unknown) => {
    if (e instanceof SessionExpiredError || tripIdRef.current === trip?.id) handleApiError(e);
  };

  const openSample = (on: boolean) => {
    window.history.pushState(null, "", on ? "/?sample" : "/");
    setSample(on);
  };

  // The screen itself says these two in bigger letters
  const known = (shareToken && !trip && error === "share_link_invalid") || (phase === "failed" && error === "planning_failed");

  const shownSample = sample && !trip && !shareToken;
  const screen = loading ? (
    loadingNote
  ) : trip ? (
    <ErrorBoundary key={trip.id}>
      <Suspense fallback={loadingNote}>
        <TripScreen
          trip={trip}
          phase={phase}
          messages={messages}
          itinerary={itinerary}
          cityCenter={cityCenter}
          onItineraryChange={(it) => {
            if (tripIdRef.current !== trip.id) return;
            setError("");
            dispatch({ type: "itinerary", itinerary: it });
          }}
          onError={onTripError}
          onSuccess={() => setError("")}
          onRetry={() => attachStream(trip.id)}
          onEdit={shareToken ? undefined : () => goTo("planner")}
          readOnly={!!shareToken}
        />
      </Suspense>
    </ErrorBoundary>
  ) : shareToken ? (
    <SharedGone onRetry={sharedGone ? undefined : () => setSharedTry(sharedTry + 1)} />
  ) : shownSample ? (
    <ErrorBoundary>
      <Suspense fallback={loadingNote}>
        <SampleTrip />
      </Suspense>
    </ErrorBoundary>
  ) : !userEmail ? (
    <Landing onStart={() => setAuthMode("register")} onWatch={() => openSample(true)} covered={signingIn} />
  ) : view === "myTrips" ? (
    <MyTrips onOpen={loadTrip} onNew={() => goTo("planner")} onError={handleApiError} />
  ) : (
    <PlannerHome defaults={draft} onSubmit={start} busy={starting} onOpenTrip={loadTrip} onError={handleApiError} />
  );

  return (
    <LangContext.Provider value={lang}>
      <MotionConfig reducedMotion="user">
        {trip && itinerary && <PrintableItinerary trip={trip} itinerary={itinerary} />}
        {shownSample && <PrintableItinerary trip={sampleTrip} itinerary={sampleItinerary} />}
        {signingIn && (
          <AuthDialog
            key={authMode}
            initialMode={authMode}
            onClose={() => setAuthMode(null)}
            onAuthed={(email) => {
              setError("");
              setAuthMode(null);
              setLoading(!!tripInUrl());
              if (sample) {
                window.history.replaceState(null, "", "/");
                setSample(false);
              }
              setUserEmail(email);
            }}
          />
        )}
        <div className="app-screen" inert={signingIn}>
          <Header
            userEmail={userEmail}
            shared={!!shareToken}
            city={trip?.city ?? null}
            sample={shownSample}
            view={view}
            besidePanel={!!trip || shownSample || !!userEmail}
            onLang={setLang}
            onGoTo={(next) => (shareToken ? window.location.assign("/") : goTo(next))}
            onSignIn={() => setAuthMode("login")}
            onLogout={logout}
          />
          {error && !known && (
            <div role="alert" className="notice">
              <p>{t.apiErrors[error] ?? t.apiErrors.request_failed}</p>
              {trip && phase === "waiting" && (
                <button type="button" onClick={() => attachStream(trip.id)}>
                  {t.tryAgain}
                </button>
              )}
              <button type="button" onClick={() => setError("")} aria-label={t.close}>
                <Icon name="close" />
              </button>
            </div>
          )}
          {screen}
        </div>
      </MotionConfig>
    </LangContext.Provider>
  );
}
