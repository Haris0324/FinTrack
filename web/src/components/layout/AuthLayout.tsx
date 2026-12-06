"use client";

import React from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { CheckCircle2, Newspaper, Brain, LineChart, BellRing } from "lucide-react";

const PIPELINE = [
  { icon: Newspaper, label: "Live news" },
  { icon: Brain, label: "FinBERT" },
  { icon: LineChart, label: "XGBoost 3h" },
  { icon: BellRing, label: "Alerts" },
];

function Logo() {
  return (
    <Link href="/" className="flex items-center gap-3 group">
      <motion.div
        initial={{ rotate: -12, scale: 0.8, opacity: 0 }}
        animate={{ rotate: 0, scale: 1, opacity: 1 }}
        transition={{ type: "spring", stiffness: 260, damping: 18 }}
        className="w-11 h-11 rounded-2xl bg-gradient-to-br from-primary via-orange-500 to-rose-500 flex items-center justify-center text-white font-bold text-2xl shadow-lg shadow-primary/30 group-hover:scale-105 transition-transform"
      >
        F
      </motion.div>
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-foreground leading-none">FinTrack</h1>
        <p className="text-[11px] uppercase tracking-[0.18em] text-muted mt-1">AI-powered market intelligence</p>
      </div>
    </Link>
  );
}

/** Animated "how it works" strip: news -> FinBERT -> XGBoost -> alerts (illustration only, no data). */
function PipelineStrip() {
  return (
    <div className="relative mt-10 rounded-2xl border border-card-border bg-card/60 backdrop-blur p-5">
      <p className="text-[11px] uppercase tracking-[0.18em] text-muted mb-4">How FinTrack works</p>
      <div className="relative flex items-center justify-between">
        <div className="absolute left-6 right-6 top-5 h-px bg-card-border" />
        <motion.div
          className="absolute top-[18px] h-[5px] w-10 rounded-full bg-gradient-to-r from-transparent via-primary to-transparent"
          initial={{ left: "4%" }}
          animate={{ left: ["4%", "86%"] }}
          transition={{ duration: 2.6, repeat: Infinity, ease: "easeInOut" }}
        />
        {PIPELINE.map(({ icon: Icon, label }, i) => (
          <motion.div
            key={label}
            className="relative z-10 flex flex-col items-center gap-2"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.35 + i * 0.12 }}
          >
            <motion.div
              className="w-10 h-10 rounded-xl bg-background border border-card-border flex items-center justify-center text-primary"
              animate={{ boxShadow: ["0 0 0 0 rgba(249,115,22,0)", "0 0 0 6px rgba(249,115,22,0.12)", "0 0 0 0 rgba(249,115,22,0)"] }}
              transition={{ duration: 2.6, repeat: Infinity, delay: i * 0.65 }}
            >
              <Icon className="w-5 h-5" />
            </motion.div>
            <span className="text-[11px] font-medium text-muted">{label}</span>
          </motion.div>
        ))}
      </div>
    </div>
  );
}

export default function AuthLayout({
  children,
  title,
  subtitle,
  features,
}: {
  children: React.ReactNode;
  title: string;
  subtitle: string;
  features: { title: string; description: string; icon?: React.ReactNode }[];
}) {
  return (
    <div className="aurora min-h-screen flex flex-col items-center justify-center p-6 bg-background">
      <div className="absolute inset-0 grid-texture opacity-40 -z-10" />

      <div className="lg:hidden w-full flex justify-center mb-8">
        <Logo />
      </div>

      <div className="w-full max-w-6xl grid lg:grid-cols-2 gap-12 lg:gap-20 items-center">
        <div className="hidden lg:flex flex-col max-w-md">
          <div className="mb-12">
            <Logo />
          </div>

          <motion.h2
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5 }}
            className="text-4xl font-bold mb-4 leading-tight"
          >
            {title.split(" ").map((word, i) =>
              ["smarter", "trading", "intelligence", "bitcoin"].includes(word.toLowerCase().replace(/[^a-z]/g, "")) ? (
                <span key={i} className="text-gradient">{word} </span>
              ) : (
                <span key={i}>{word} </span>
              ),
            )}
          </motion.h2>

          <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.15 }} className="text-muted text-lg mb-10">
            {subtitle}
          </motion.p>

          <div className="space-y-6">
            {features.map((feature, i) => (
              <motion.div
                key={i}
                className="flex gap-4"
                initial={{ opacity: 0, x: -16 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: 0.25 + i * 0.1, duration: 0.45 }}
              >
                <div className="mt-0.5 w-9 h-9 shrink-0 rounded-xl bg-success/10 flex items-center justify-center">
                  {feature.icon || <CheckCircle2 className="w-5 h-5 text-success" />}
                </div>
                <div>
                  <h3 className="font-semibold text-foreground mb-0.5">{feature.title}</h3>
                  <p className="text-sm text-muted">{feature.description}</p>
                </div>
              </motion.div>
            ))}
          </div>

          <PipelineStrip />
        </div>

        <motion.div
          initial={{ opacity: 0, y: 24, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.5, ease: [0.2, 0.8, 0.2, 1] }}
          className="gradient-border w-full max-w-md mx-auto lg:mx-0 rounded-3xl p-8 md:p-10 shadow-2xl shadow-black/20"
        >
          {children}
        </motion.div>
      </div>
    </div>
  );
}
