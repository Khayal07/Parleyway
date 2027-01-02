import { useEffect, useState } from "react";
import { useNarrow, useShortHeader } from "../hooks/useNarrow";
import { useLang, useT, type Lang } from "../i18n";
import Glass from "./Glass";
import Icon, { Logo } from "./Icon";

export type View = "planner" | "myTrips";

interface Props {
  userEmail: string | null;
  shared: boolean; // somebody else's trip, opened with a share link
  /** The name of the city of the open trip. */
  city: string | null;
  sample: boolean;
  view: View;
  /** A panel takes the right side of the window. */
  besidePanel: boolean;
  onLang: (lang: Lang) => void;
  onGoTo: (view: View) => void;
  onSignIn: () => void;
  onLogout: () => void;
}

const LANGS: [Lang, string][] = [["en", "English"], ["az", "Azərbaycanca"]];

export default function Header(props: Props) {
  const { userEmail, shared, city, sample, view, besidePanel, onLang, onGoTo, onSignIn, onLogout } = props;
  const t = useT();
  const lang = useLang();
  const narrow = useNarrow();
  const short = useShortHeader();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent | PointerEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !(e.target as Element).closest(".menu, .menu-button")) setOpen(false);
    };
    window.addEventListener("keydown", close);
    window.addEventListener("pointerdown", close);
    return () => {
      window.removeEventListener("keydown", close);
      window.removeEventListener("pointerdown", close);
    };
  }, [open]);

  const signedIn = !!userEmail && !shared;
  const go = (to: View) => () => {
    setOpen(false);
    onGoTo(to);
  };
  const here = (to: View) => (!city && !sample && view === to ? ("page" as const) : undefined);
  const languages = (
    <span className="langs" role="group" aria-label={t.language}>
      {LANGS.map(([code, name]) => (
        <button key={code} type="button" lang={code} aria-label={name} aria-pressed={lang === code} onClick={() => onLang(code)}>
          {code.toUpperCase()}
        </button>
      ))}
    </span>
  );
  const links = signedIn && (
    <>
      <button type="button" aria-current={here("planner")} onClick={go("planner")}>{t.newTrip}</button>
      <button type="button" aria-current={here("myTrips")} onClick={go("myTrips")}>{t.myTrips}</button>
    </>
  );
  const account = signedIn && (
    <>
      <span className="who xs soft" title={userEmail}>{userEmail}</span>
      <button type="button" onClick={onLogout}>{t.logout}</button>
    </>
  );

  return (
    <>
      <header className={`top ${besidePanel ? "beside-panel" : ""}`}>
        <button type="button" className="brand" onClick={go(view)} aria-label={t.home}>
          <Logo />
          <span>{narrow && city ? city : "Parleyway"}</span>
        </button>
        {short && signedIn ? (
          <Glass as="button" className="pill round menu-button" aria-expanded={open} aria-label={t.menu} onClick={() => setOpen(!open)}>
            <Icon name={open ? "close" : "menu"} />
          </Glass>
        ) : (
          <Glass as="nav" className="nav" aria-label={t.menu} data-avoid="">
            {links}
            {languages}
            {account}
            {!userEmail && !shared && !(narrow && sample) && (
              <button type="button" onClick={onSignIn}>{t.login}</button>
            )}
          </Glass>
        )}
      </header>
      {open && short && signedIn && (
        <Glass as="nav" read className={`menu ${besidePanel ? "beside-panel" : ""}`} aria-label={t.menu}>
          {links}
          {languages}
          {account}
        </Glass>
      )}
    </>
  );
}
