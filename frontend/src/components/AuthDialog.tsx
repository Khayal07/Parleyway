import { useDialog } from "../hooks/useDialog";
import { useT } from "../i18n";
import AuthForm from "./AuthForm";
import Glass from "./Glass";
import Icon from "./Icon";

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
      className="scrim print:hidden"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <Glass read role="dialog" aria-modal="true" aria-label={t.authTitle} className="dialog">
        <button type="button" onClick={onClose} aria-label={t.close} className="in-glass btn icon-btn shut">
          <Icon name="close" />
        </button>
        <AuthForm initialMode={initialMode} onAuthed={onAuthed} />
      </Glass>
    </div>
  );
}
