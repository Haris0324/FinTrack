"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, ArrowRight, Lightbulb, MousePointerClick, X } from "lucide-react";
import { GUIDES, guideKeyFor, guideStorageKey, type GuideStep } from "./guides";

const OPEN_EVENT = "fintrack:open-guide";
const CONTEXT_EVENT = "fintrack:guide-context";

/** Opens the walkthrough for the current page (used by the header button). */
export function openFeatureGuide() {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

/** Pages with sub-sections (admin tabs) report which section is visible. */
export function setGuideContext(context: string) {
  window.dispatchEvent(new CustomEvent(CONTEXT_EVENT, { detail: context }));
}

/** Whether the current page has a walkthrough (so the header can show the button). */
export function useHasGuide(): boolean {
  const pathname = usePathname() || "";
  return guideKeyFor(pathname, "overview") !== null;
}

function ownText(el: Element): string {
  let text = "";
  el.childNodes.forEach((n) => { if (n.nodeType === Node.TEXT_NODE) text += n.textContent || ""; });
  return text.replace(/\s+/g, " ").trim();
}

function visible(el: Element): boolean {
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  const cs = getComputedStyle(el);
  return cs.visibility !== "hidden" && cs.display !== "none";
}

export function findGuideTarget(step: GuideStep): HTMLElement | null {
  if (!step.target) return null;
  const root = document.querySelector("main") || document.body;
  let el: Element | null = null;
  if (step.target.startsWith("text=")) {
    const wanted = step.target.slice(5).toLowerCase();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const e = n as Element;
      if (e.closest("[data-guide-overlay]")) continue;
      if (ownText(e).toLowerCase().startsWith(wanted) && visible(e)) { el = e; break; }
    }
    if (el && !step.card) el = el.closest("button, a, label") || el;
  } else {
    try {
      el = Array.from(root.querySelectorAll(step.target)).find(visible) || null;
    } catch {
      el = null;
    }
  }
  if (el && step.card) {
    let p: Element | null = el.parentElement;
    while (p && p !== root) {
      const cls = typeof p.className === "string" ? p.className : "";
      if (/\brounded-(xl|2xl|3xl)\b/.test(cls) && /\bborder\b/.test(cls)) { el = p; break; }
      p = p.parentElement;
    }
  }
  return el as HTMLElement | null;
}

type Box = { top: number; left: number; width: number; height: number };
const PAD = 8;

export default function FeatureGuide({ userKey }: { userKey: string }) {
  const pathname = usePathname() || "";
  const [context, setContext] = useState("overview");
  // The guide is open for one page/tab key; navigating elsewhere closes it automatically.
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [step, setStep] = useState(0);
  const [box, setBox] = useState<Box | null>(null);
  const [vw, setVw] = useState(1280);
  const [vh, setVh] = useState(800);
  const [cardH, setCardH] = useState(260);
  const cardRef = useRef<HTMLDivElement>(null);

  const key = guideKeyFor(pathname, context);
  const open = openKey !== null && openKey === key;
  const setOpen = useCallback((v: boolean) => setOpenKey(v ? key : null), [key]);
  const guide = key ? GUIDES[key] : null;
  const steps = guide?.steps || [];
  const current: GuideStep | undefined = steps[step];

  // Admin tabs report their context.
  useEffect(() => {
    const onCtx = (e: Event) => setContext(String((e as CustomEvent).detail || "overview"));
    window.addEventListener(CONTEXT_EVENT, onCtx);
    return () => window.removeEventListener(CONTEXT_EVENT, onCtx);
  }, []);

  // Manual open from the header button.
  useEffect(() => {
    const show = () => { if (guide) { setStep(0); setOpen(true); } };
    window.addEventListener(OPEN_EVENT, show);
    return () => window.removeEventListener(OPEN_EVENT, show);
  }, [guide, setOpen]);

  // First visit to a page (per user, per guide): show it automatically once the page has rendered.
  useEffect(() => {
    if (!guide || !userKey) return;
    let seen = true;
    try { seen = Boolean(localStorage.getItem(guideStorageKey(userKey, guide.id))) || !localStorage.getItem(`fintrack_onboarded_v1_${userKey}`); } catch {}
    // Wait until the general introduction tour has been completed, so two overlays never stack.
    if (seen) return;
    const t = setTimeout(() => { setStep(0); setOpen(true); }, 1500);
    return () => clearTimeout(t);
  }, [guide, userKey, setOpen]);

  const close = useCallback(() => {
    setOpen(false);
    if (guide && userKey) {
      try { localStorage.setItem(guideStorageKey(userKey, guide.id), new Date().toISOString()); } catch {}
    }
  }, [guide, userKey, setOpen]);

  // Position the spotlight around the current step's target.
  const measure = useCallback(() => {
    setVw(window.innerWidth);
    setVh(window.innerHeight);
    if (cardRef.current) setCardH(cardRef.current.offsetHeight);
    if (!open || !current) { setBox(null); return; }
    const el = findGuideTarget(current);
    if (!el) { setBox(null); return; }
    const r = el.getBoundingClientRect();
    setBox({ top: r.top - PAD, left: r.left - PAD, width: r.width + PAD * 2, height: r.height + PAD * 2 });
  }, [open, current]);

  useLayoutEffect(() => {
    if (!open || !current) return;
    const el = findGuideTarget(current);
    if (el) {
      const r = el.getBoundingClientRect();
      const fits = r.top >= 80 && r.bottom <= window.innerHeight - 40;
      if (!fits) el.scrollIntoView({ block: r.height > window.innerHeight * 0.6 ? "start" : "center", behavior: "smooth" });
    }
    const raf = requestAnimationFrame(measure);
    const t1 = setTimeout(measure, 350);
    const t2 = setTimeout(measure, 800);
    return () => { cancelAnimationFrame(raf); clearTimeout(t1); clearTimeout(t2); };
  }, [open, current, measure]);

  useEffect(() => {
    if (!open) return;
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    // Content that loads after the guide opened (charts, admin data) is picked up on the next tick.
    const tick = setInterval(measure, 1000);
    return () => { clearInterval(tick); window.removeEventListener("resize", measure); window.removeEventListener("scroll", measure, true); };
  }, [open, measure]);

  const go = useCallback((n: number) => {
    if (n < 0) return;
    if (n >= steps.length) return close();
    setStep(n);
  }, [steps.length, close]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      if (e.key === "ArrowRight") go(step + 1);
      if (e.key === "ArrowLeft") go(step - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, step, go, close]);

  if (!guide) return null;

  // Card placement: below the target, else above, else beside it, else a corner — always fully on screen.
  const cardW = Math.min(360, vw - 24);
  const clampTop = (t: number) => Math.max(12, Math.min(t, vh - cardH - 12));
  const clampLeft = (l: number) => Math.max(12, Math.min(l, vw - cardW - 12));
  let cardStyle: React.CSSProperties;
  if (box && vw >= 640) {
    const visTop = Math.max(box.top, 0);
    const visBottom = Math.min(box.top + box.height, vh);
    if (visBottom + 12 + cardH <= vh - 12) cardStyle = { top: clampTop(visBottom + 12), left: clampLeft(box.left), width: cardW };
    else if (visTop - 12 - cardH >= 12) cardStyle = { top: clampTop(visTop - 12 - cardH), left: clampLeft(box.left), width: cardW };
    else if (box.left + box.width + 12 + cardW <= vw - 12) cardStyle = { top: clampTop(visTop + 12), left: box.left + box.width + 12, width: cardW };
    else if (box.left - 12 - cardW >= 12) cardStyle = { top: clampTop(visTop + 12), left: box.left - 12 - cardW, width: cardW };
    else cardStyle = { top: clampTop(vh - cardH - 16), left: clampLeft(vw - cardW - 16), width: cardW };
  } else {
    cardStyle = vw < 640
      ? { left: 12, right: 12, bottom: 12 }
      : { top: clampTop((vh - cardH) / 2), left: clampLeft((vw - cardW) / 2), width: cardW };
  }

  return (
    <AnimatePresence>
      {open && current && (
        <motion.div data-guide-overlay className="fixed inset-0 z-[110]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          {/* Dim everything except the spotlight */}
          {box ? (
            <motion.div
              aria-hidden
              className="pointer-events-none fixed rounded-2xl ring-2 ring-primary"
              initial={false}
              animate={{ top: box.top, left: box.left, width: box.width, height: box.height }}
              transition={{ type: "spring", stiffness: 260, damping: 30 }}
              style={{ boxShadow: "0 0 0 9999px rgba(0,0,0,0.62)" }}
            >
              <motion.span
                className="absolute inset-0 rounded-2xl ring-4 ring-primary/40"
                animate={{ opacity: [0.9, 0.2, 0.9], scale: [1, 1.02, 1] }}
                transition={{ duration: 1.8, repeat: Infinity }}
              />
            </motion.div>
          ) : (
            <div aria-hidden className="fixed inset-0 bg-black/60" />
          )}
          {/* Click-catcher (outside the card) closes nothing by accident; Escape or X closes. */}
          <div className="fixed inset-0" onClick={(e) => e.stopPropagation()} />

          <motion.div
            key={step}
            role="dialog"
            aria-modal="true"
            aria-label={`${guide.title} walkthrough`}
            ref={cardRef}
            data-testid="feature-guide"
            className="fixed z-[111] rounded-2xl border border-card-border bg-card p-5 shadow-2xl"
            style={cardStyle}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22 }}
          >
            <button onClick={close} aria-label="Close walkthrough" className="absolute right-3 top-3 rounded-full p-1.5 text-muted hover:bg-card-border/60 hover:text-foreground">
              <X className="h-4 w-4" />
            </button>
            {step === 0 && (
              <div className="mb-3 flex items-start gap-2 rounded-xl bg-primary/10 p-3 pr-6 text-xs text-foreground">
                <Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                <span><b>{guide.title}:</b> {guide.purpose}</span>
              </div>
            )}
            <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted" data-testid="feature-guide-progress">
              Step {step + 1} of {steps.length}
            </p>
            <h3 className="mt-1 pr-6 text-base font-bold text-foreground">{current.title}</h3>
            <p className="mt-1.5 text-sm leading-relaxed text-muted">{current.body}</p>
            {current.action && (
              <p className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-primary/30 bg-primary/5 px-2.5 py-1.5 text-xs font-semibold text-primary">
                <MousePointerClick className="h-3.5 w-3.5" /> Try it: {current.action}
              </p>
            )}
            {!box && current.target && (
              <p className="mt-2 text-[11px] italic text-muted">This part is not on screen right now (it may need data or a different tab).</p>
            )}
            <div className="mt-4 flex items-center justify-between gap-2">
              <div className="flex gap-1" aria-hidden>
                {steps.map((_, i) => (
                  <span key={i} className={`h-1.5 rounded-full transition-all ${i === step ? "w-5 bg-primary" : "w-1.5 bg-card-border"}`} />
                ))}
              </div>
              <div className="flex shrink-0 gap-2">
                {step > 0 && (
                  <button onClick={() => go(step - 1)} className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium text-muted hover:text-foreground">
                    <ArrowLeft className="h-3.5 w-3.5" /> Back
                  </button>
                )}
                <button onClick={() => go(step + 1)} data-testid="feature-guide-next" className="inline-flex items-center gap-1 rounded-lg bg-primary px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-primary-hover">
                  {step === steps.length - 1 ? "Done" : "Next"} <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
