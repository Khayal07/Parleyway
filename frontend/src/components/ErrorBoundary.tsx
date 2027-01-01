import { Component, type ReactNode } from "react";
import { useT } from "../i18n";

function CrashNote() {
  const t = useT();
  return (
    <div role="alert" className="flex flex-col items-center gap-4 px-4 py-10 text-center text-sm text-muted">
      {t.crashed}
      <button
        onClick={() => window.location.reload()}
        className="rounded-lg border border-line px-3 py-1.5 text-ink transition-all hover:border-muted hover:bg-surface active:translate-y-px"
      >
        {t.reload}
      </button>
    </div>
  );
}

/** A note with a reload button instead of a blank page. It also covers code that is loaded later
 * and is gone from the server after a new release. */
export default class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? <CrashNote /> : this.props.children;
  }
}
