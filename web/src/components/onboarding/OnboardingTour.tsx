"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { Newspaper, Brain, LineChart, BellRing, FlaskConical, ArrowRight, X, Sparkles } from "lucide-react";

type Step = {
  icon: React.ComponentType<{ className?: string }>;
  accent: string;
  title: string;
  body: string;
  points: string[];
  cta?: { label: string; href: string };
};

const STEPS: Step[] = [
  {
    icon: Sparkles,
    accent: "from-orange-500 to-rose-500",
    title: "Welcome to FinTrack",
    body: "FinTrack reads Bitcoin-related news as it is published and estimates how BTC may react over the next 3 hours.",
    points: ["Only Bitcoin, crypto and macro news that can move BTC is kept", "Every prediction is checked against the real price 3 hours later"],
  },
  {
    icon: Newspaper,
    accent: "from-sky-500 to-indigo-500",
    title: "A filtered live news feed",
    body: "Articles from CoinDesk, Cointelegraph, Reuters and Bloomberg are collected every few minutes. Spare stories (sports, celebrity, unrelated companies) are skipped.",
    points: ["Each article shows why it was kept", "Similar past headlines and how BTC moved after them"],
  },
  {
    icon: Brain,
    accent: "from-violet-500 to-fuchsia-500",
    title: "FinBERT sentiment + XGBoost prediction",
    body: "A fine-tuned FinBERT model scores the headline's tone. An XGBoost model trained on 305,000 real news events then predicts the 3-hour BTC reaction.",
    points: ["Accuracy is always shown next to its baseline", "Pending = the 3-hour window is still open"],
  },
  {
    icon: BellRing,
    accent: "from-emerald-500 to-teal-500",
    title: "Alerts where you are",
    body: "Get high-impact signals as browser push notifications, e-mail digests or on the FinTrack WhatsApp channel, with quiet hours and your own topics.",
    points: ["Choose impact level and minimum confidence", "Watchlist keywords always alert you"],
    cta: { label: "Set up alerts", href: "/dashboard/alerts" },
  },
  {
    icon: FlaskConical,
    accent: "from-amber-500 to-orange-500",
    title: "Practise without risk",
    body: "Try ideas with paper trading, track price targets in your watchlist, or connect a Binance Testnet account for demo orders.",
    points: ["Paper trading uses the live BTC price", "Real-money trading stays switched off"],
    cta: { label: "Open paper trading", href: "/dashboard/paper-trading" },
  },
];

const storageKey = (userKey: string) => `fintrack_onboarded_v1_${userKey}`;

/** Opens the tour from anywhere: window.dispatchEvent(new Event("fintrack:open-tour")) */
export function openOnboardingTour() {
  window.dispatchEvent(new Event("fintrack:open-tour"));
}

export default function OnboardingTour({ userKey }: { userKey: string }) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const [dir, setDir] = useState(1);

  useEffect(() => {
    if (!userKey) return;
    try {
      if (!localStorage.getItem(storageKey(userKey))) {
        const t = setTimeout(() => setOpen(true), 700);
        return () => clearTimeout(t);
      }
    } catch {}
  }, [userKey]);

  useEffect(() => {
    const show = () => { setStep(0); setOpen(true); };
    window.addEventListener("fintrack:open-tour", show);
    return () => window.removeEventListener("fintrack:open-tour", show);
  }, []);

  const close = useCallback(() => {
    setOpen(false);
    try { localStorage.setItem(storageKey(userKey), new Date().toISOString()); } catch {}
  }, [userKey]);

  const go = useCallback((next: number) => {
    if (next < 0) return;
    if (next >= STEPS.length) return close();
    setDir(next > step ? 1 : -1);
    setStep(next);
  }, [step, close]);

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

  const s = STEPS[step];
  const Icon = s.icon;

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          role="dialog"
          aria-modal="true"
          aria-label="FinTrack introduction"
        >
          <motion.div
            className="relative w-full max-w-lg overflow-hidden rounded-3xl border border-card-border bg-card shadow-2xl"
            initial={{ y: 30, scale: 0.96, opacity: 0 }}
            animate={{ y: 0, scale: 1, opacity: 1 }}
            exit={{ y: 20, scale: 0.97, opacity: 0 }}
            transition={{ type: "spring", stiffness: 260, damping: 24 }}
          >
            <div className={`absolute inset-x-0 top-0 h-40 bg-gradient-to-br ${s.accent} opacity-20 transition-all duration-500`} />
            <button onClick={close} className="absolute right-4 top-4 z-10 rounded-full p-2 text-muted hover:text-foreground hover:bg-card-border/60 transition-colors" aria-label="Skip introduction">
              <X className="w-4 h-4" />
            </button>

            <div className="relative px-8 pt-10 pb-6 min-h-[360px]">
              <AnimatePresence mode="wait" custom={dir}>
                <motion.div
                  key={step}
                  custom={dir}
                  initial={{ opacity: 0, x: dir * 40 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: dir * -40 }}
                  transition={{ duration: 0.28, ease: "easeOut" }}
                >
                  <motion.div
                    initial={{ scale: 0.6, rotate: -10 }}
                    animate={{ scale: 1, rotate: 0 }}
                    transition={{ type: "spring", stiffness: 300, damping: 15 }}
                    className={`w-16 h-16 rounded-2xl bg-gradient-to-br ${s.accent} flex items-center justify-center text-white shadow-lg mb-6`}
                  >
                    <Icon className="w-8 h-8" />
                  </motion.div>
                  <p className="text-xs font-semibold uppercase tracking-[0.18em] text-muted mb-2">Step {step + 1} of {STEPS.length}</p>
                  <h2 className="text-2xl font-bold text-foreground mb-3">{s.title}</h2>
                  <p className="text-muted leading-relaxed mb-5">{s.body}</p>
                  <ul className="space-y-2">
                    {s.points.map((p, i) => (
                      <motion.li
                        key={p}
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: 0.15 + i * 0.08 }}
                        className="flex items-start gap-2 text-sm text-foreground"
                      >
                        <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
                        {p}
                      </motion.li>
                    ))}
                  </ul>
                  {s.cta && (
                    <Link href={s.cta.href} onClick={close} className="mt-5 inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">
                      {s.cta.label} <ArrowRight className="w-4 h-4" />
                    </Link>
                  )}
                </motion.div>
              </AnimatePresence>
            </div>

            <div className="flex items-center justify-between border-t border-card-border px-8 py-5">
              <div className="flex gap-1.5" aria-hidden>
                {STEPS.map((_, i) => (
                  <button
                    key={i}
                    onClick={() => go(i)}
                    className={`h-2 rounded-full transition-all duration-300 ${i === step ? "w-6 bg-primary" : "w-2 bg-card-border hover:bg-muted"}`}
                    tabIndex={-1}
                  />
                ))}
              </div>
              <div className="flex gap-2">
                {step > 0 && (
                  <button onClick={() => go(step - 1)} className="px-4 py-2 rounded-xl text-sm font-medium text-muted hover:text-foreground transition-colors">
                    Back
                  </button>
                )}
                <motion.button
                  whileTap={{ scale: 0.96 }}
                  onClick={() => go(step + 1)}
                  className="px-5 py-2 rounded-xl text-sm font-semibold bg-primary text-white hover:bg-primary-hover shadow-lg shadow-primary/25 transition-colors inline-flex items-center gap-1"
                >
                  {step === STEPS.length - 1 ? "Get started" : "Next"} <ArrowRight className="w-4 h-4" />
                </motion.button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
