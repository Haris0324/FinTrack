"use client";

/**
 * Themed replacement for window.confirm / window.alert.
 *   const ok = await confirmDialog({ title: "Reset account?", message: "...", confirmLabel: "Reset", tone: "danger" });
 *   await alertDialog({ title: "Saved", message: "..." });
 * <ConfirmHost /> is mounted once in the root layout.
 */
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, Info } from "lucide-react";

type Tone = "default" | "danger";
type Request = {
  id: number;
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string | null;
  tone: Tone;
  resolve: (ok: boolean) => void;
};

let nextId = 1;
const listeners = new Set<(r: Request) => void>();

function open(opts: { title?: string; message: string; confirmLabel?: string; cancelLabel?: string | null; tone?: Tone }) {
  return new Promise<boolean>((resolve) => {
    const req: Request = {
      id: nextId++,
      title: opts.title || "Please confirm",
      message: opts.message,
      confirmLabel: opts.confirmLabel || "Confirm",
      cancelLabel: opts.cancelLabel === undefined ? "Cancel" : opts.cancelLabel,
      tone: opts.tone || "default",
      resolve,
    };
    if (!listeners.size) {
      // host not mounted (should not happen): fall back to the browser dialog rather than hang
      resolve(typeof window !== "undefined" ? window.confirm(opts.message) : false);
      return;
    }
    listeners.forEach((l) => l(req));
  });
}

export function confirmDialog(opts: { title?: string; message: string; confirmLabel?: string; cancelLabel?: string; tone?: Tone }) {
  return open(opts);
}

export function alertDialog(opts: { title?: string; message: string; confirmLabel?: string }) {
  return open({ ...opts, confirmLabel: opts.confirmLabel || "OK", cancelLabel: null }).then(() => undefined);
}

export function ConfirmHost() {
  const [queue, setQueue] = useState<Request[]>([]);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const current = queue[0];

  useEffect(() => {
    const add = (r: Request) => setQueue((q) => [...q, r]);
    listeners.add(add);
    return () => {
      listeners.delete(add);
    };
  }, []);

  useEffect(() => {
    if (!current) return;
    confirmRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close(false); // Enter is handled by the focused confirm button
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id]);

  function close(ok: boolean) {
    if (!current) return;
    current.resolve(current.cancelLabel === null ? true : ok);
    setQueue((q) => q.slice(1));
  }

  const danger = current?.tone === "danger";
  return (
    <AnimatePresence>
      {current && (
        <motion.div
          key={current.id}
          className="fixed inset-0 z-[200] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onMouseDown={(e) => e.target === e.currentTarget && close(false)}
        >
          <motion.div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby={`dlg-title-${current.id}`}
            aria-describedby={`dlg-msg-${current.id}`}
            className="w-full max-w-md rounded-2xl border border-card-border bg-card p-6 shadow-2xl"
            initial={{ opacity: 0, y: 16, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.98 }}
            transition={{ duration: 0.18, ease: [0.2, 0.8, 0.2, 1] }}
          >
            <div className="flex items-start gap-3">
              <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${danger ? "bg-danger/15 text-danger" : "bg-primary/15 text-primary"}`}>
                {danger ? <AlertTriangle className="h-5 w-5" /> : <Info className="h-5 w-5" />}
              </span>
              <div className="min-w-0">
                <h2 id={`dlg-title-${current.id}`} className="text-base font-bold text-foreground">{current.title}</h2>
                <p id={`dlg-msg-${current.id}`} className="mt-1.5 whitespace-pre-line text-sm leading-relaxed text-muted">{current.message}</p>
              </div>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              {current.cancelLabel !== null && (
                <button type="button" onClick={() => close(false)}
                  className="rounded-xl border border-card-border px-4 py-2 text-sm font-semibold text-muted transition-colors hover:bg-card-border/30 hover:text-foreground">
                  {current.cancelLabel}
                </button>
              )}
              <button ref={confirmRef} type="button" onClick={() => close(true)}
                className={`rounded-xl px-4 py-2 text-sm font-bold text-white shadow-lg transition-all hover:-translate-y-0.5 ${danger ? "bg-danger shadow-danger/20 hover:brightness-110" : "bg-gradient-to-r from-orange-500 to-amber-500 shadow-orange-500/20 hover:brightness-110"}`}>
                {current.confirmLabel}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
