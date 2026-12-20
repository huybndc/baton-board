import { Glyph } from "./Glyph";

interface PermissionProps {
  who: string;
  tool: string;
  command: string;
  busy?: boolean;
  onAnswer: (allow: boolean) => void;
}

export function PermissionCard({ who, tool, command, busy, onAnswer }: PermissionProps) {
  return (
    <div className="ch-perm" role="alertdialog" aria-label={who + " muốn chạy " + tool}>
      <div className="ch-perm-title">{who} muốn chạy {tool}</div>
      <code className="ch-cmd"><Glyph name="Terminal" />{command}</code>
      <div className="ch-perm-actions">
        <button type="button" disabled={busy} onClick={() => onAnswer(true)}>Cho phép</button>
        <button type="button" disabled={busy} onClick={() => onAnswer(false)}>Từ chối</button>
      </div>
    </div>
  );
}
