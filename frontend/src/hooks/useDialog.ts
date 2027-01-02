import { useEffect, useRef, useState } from "react";

/** Esc closes the dialog, and the focus goes back to where it was before the dialog opened. */
export function useDialog(onClose: () => void) {
  // Read while rendering: after that the dialog's own autoFocus has already moved the focus
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeRef.current();
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      opener?.focus();
    };
  }, [opener]);
}
