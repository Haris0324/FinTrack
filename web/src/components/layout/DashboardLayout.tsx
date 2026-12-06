"use client";

import React, { useState, useEffect } from "react";
import Sidebar from "./Sidebar";
import HeaderActions from "./HeaderActions";
import SessionTimeout from "../auth/SessionTimeout";
import { Menu, Loader2, Compass, CircleHelp } from "lucide-react";
import { motion } from "framer-motion";
import OnboardingTour, { openOnboardingTour } from "../onboarding/OnboardingTour";
import { useSession, signOut } from "next-auth/react";
import { usePathname, useRouter } from "next/navigation";
import FeatureGuide, { openFeatureGuide } from "../guide/FeatureGuide";
import { guideKeyFor } from "../guide/guides";

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const { data: session, status } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const isBitcoinTradingPage = pathname?.startsWith("/dashboard/trade") || pathname?.startsWith("/dashboard/bitcoin-quote");
  const PAGE_TITLES: Array<[string, string]> = [
    ["/dashboard/sentiment", "Sentiment Analysis"],
    ["/dashboard/history", "Historical Patterns"],
    ["/dashboard/alerts", "Predictions & Alerts"],
    ["/dashboard/track-record", "Model Track Record"],
    ["/dashboard/watchlist", "Watchlist & Targets"],
    ["/dashboard/saved", "Saved News"],
    ["/dashboard/paper-trading", "Paper Trading"],
    ["/dashboard/exchange", "Exchange Account"],
    ["/dashboard/settings", "Settings"],
    ["/admin", "Admin Panel"],
  ];
  const hasGuide = guideKeyFor(pathname || "", "overview") !== null;
  const userKey = String((session?.user as any)?.id || session?.user?.email || "");
  const pageTitle = PAGE_TITLES.find(([p]) => pathname?.startsWith(p))?.[1] || "Overview";

  useEffect(() => {
    if (status === "unauthenticated") {
      router.push("/signin");
    }
    if ((session as any)?.error === "SessionRevoked") {
      signOut({ callbackUrl: '/signin' });
    }
  }, [session, status, router]);

  if (status === "loading" || status === "unauthenticated") {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-4">
        <motion.div
          initial={{ scale: 0.8, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          className="w-12 h-12 rounded-2xl bg-gradient-to-br from-primary via-orange-500 to-rose-500 flex items-center justify-center text-white font-bold text-2xl shadow-lg shadow-primary/30"
        >
          F
        </motion.div>
        <Loader2 className="w-5 h-5 text-primary animate-spin" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <SessionTimeout />
      <Sidebar isOpen={isSidebarOpen} setIsOpen={setIsSidebarOpen} />
      <div className="md:pl-64 flex flex-col min-h-screen">
        <header className="h-16 border-b border-card-border bg-background/50 backdrop-blur-md flex items-center justify-between gap-3 px-4 md:px-8 sticky top-0 z-40">
          <div className="flex min-w-0 items-center gap-4">
            <button 
              className="md:hidden p-2 -ml-2 text-muted hover:text-foreground transition-colors"
              onClick={() => setIsSidebarOpen(true)}
            >
              <Menu className="w-5 h-5" />
            </button>
            <h2 className={isBitcoinTradingPage ? "flex min-w-0 items-center gap-2 whitespace-nowrap text-sm font-semibold text-foreground" : "hidden truncate whitespace-nowrap text-sm font-medium text-muted sm:block"}>
              {isBitcoinTradingPage ? (
                <>
                  <span className="hidden text-primary lg:inline">FinTrack</span>
                  <span className="hidden text-muted lg:inline">/</span>
                  <span className="truncate">Bitcoin Trading</span>
                </>
              ) : pageTitle}
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-1.5 md:gap-2">
            <button
              onClick={openOnboardingTour}
              className="hidden sm:inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium text-muted hover:text-foreground hover:bg-card transition-colors"
              title="Replay the FinTrack introduction"
              aria-label="Replay the FinTrack introduction"
            >
              <Compass className="w-4 h-4" /> <span className="hidden xl:inline">Tour</span>
            </button>
            {hasGuide && (
              <button
                onClick={openFeatureGuide}
                data-testid="open-feature-guide"
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium text-muted hover:text-foreground hover:bg-card transition-colors"
                title="Show how to use this page"
                aria-label="Show how to use this page"
              >
                <CircleHelp className="w-4 h-4" /> <span className="hidden xl:inline">How to use</span>
              </button>
            )}
            <HeaderActions />
          </div>
        </header>
        <main className="flex-1 p-4 md:p-8 overflow-x-hidden">
          <motion.div
            key={pathname}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.35, ease: [0.2, 0.8, 0.2, 1] }}
          >
            {children}
          </motion.div>
        </main>
        <OnboardingTour userKey={userKey} />
        <FeatureGuide userKey={userKey} />
      </div>
    </div>
  );
}
