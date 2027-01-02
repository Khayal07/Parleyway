import { Component, type ReactNode } from "react";
import { useT } from "../i18n";

function CrashNote() {
  const t = useT();
  return (
    <div role="alert" className="crash">
      <p className="l">{t.crashed}</p>
      <button onClick={() => window.location.reload()} className="in-glass btn">
        {t.reload}
      </button>
    </div>
  );
}

interface Props {
  children: ReactNode;
  /** Shown instead of the note with the reload button. */
  fallback?: ReactNode;
}

/** A note with a reload button instead of a blank page. It also covers code that is loaded later
 * and is gone from the server after a new release. */
export default class ErrorBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return this.props.fallback ?? <CrashNote />;
  }
}
