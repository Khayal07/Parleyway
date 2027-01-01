import { useDialog } from "../hooks/useDialog";
import { useT } from "../i18n";
import AuthForm from "./AuthForm";

interface Props {
  initialMode: "login" | "register";
  onAuthed: (email: string) => void;
  onClose: () => void;
}

export default function AuthDialog({ initialMode, onAuthed, onClose }: Props) {
  const t = useT();
  useDialog(onClose);

  return (
    <div
      className="fixed inset-0 z-[2000] flex items-start justify-center overflow-y-auto bg-ink/40 p-4 pt-16 sm:items-center sm:pt-4 print:hidden"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div role="dialog" aria-modal="true" aria-label={t.authTitle} className="relative w-full max-w-md">
        <button
          onClick={onClose}
          aria-label={t.close}
          className="absolute right-3 top-3 z-10 flex h-10 w-10 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface hover:text-ink"
        >
          ✕
        </button>
        <AuthForm initialMode={initialMode} onAuthed={onAuthed} />
      </div>
    </div>
  );
}
