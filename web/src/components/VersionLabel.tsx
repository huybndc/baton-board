import { useEffect, useState } from "react";
import { versionLabel } from "../lib/appVersion";
import type { BuildInfo } from "../lib/buildInfo";

/** Build time of the bundle this tab runs; "Bản cũ" when the server already has a newer one. */
export function VersionLabel() {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    const running = document.querySelector('script[type="module"][src^="/assets/"]')?.getAttribute("src");
    if (!running) return;
    void fetch("/api/build-info", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<BuildInfo>) : null))
      .then((info) => {
        if (!info) return;
        setText(info.entry === running ? versionLabel(info.builtAt) : "Bản cũ, tải lại trang");
      })
      .catch(() => {});
  }, []);
  if (!text) return null;
  return <div className="ln-mono px-3 pt-1.5 text-[12px] text-[var(--k-mute)]">{text}</div>;
}
