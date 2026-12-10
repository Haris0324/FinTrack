"use client";

import DashboardLayout from "@/components/layout/DashboardLayout";
import { TrendingUp, Activity, BarChart3, ArrowUpRight, Search, Filter, Bell, Loader2, Cpu, CheckCircle2, XCircle, Clock, X, ExternalLink, ShieldCheck, Info, Bookmark, BookmarkCheck } from "lucide-react";
import toast from "react-hot-toast";
import { useState, useEffect, useRef, useMemo } from "react";
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer, LineChart, Line, CartesianGrid, BarChart, Bar, Cell } from 'recharts';
import { motion, AnimatePresence } from "framer-motion";
import { useTheme } from "@/components/providers/ThemeProvider";
import CandlestickChart, { CandlePoint } from "@/components/dashboard/CandlestickChart";
import UserTradingViewHub from "@/components/dashboard/UserTradingViewHub";


export default function Dashboard() {
  const { isDark } = useTheme();
  const [newsData, setNewsData] = useState<any[]>([]);
  const [metrics, setMetrics] = useState<any>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [filter, setFilter] = useState('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [visibleCount, setVisibleCount] = useState(10);
  const [savedIds, setSavedIds] = useState<Set<string>>(new Set());
  useEffect(() => {
    fetch("/api/saved", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d?.ids && setSavedIds(new Set(d.ids)))
      .catch(() => {});
  }, []);
  const toggleSaved = async (articleId: string) => {
    const isSaved = savedIds.has(articleId);
    const r = isSaved
      ? await fetch(`/api/saved?articleId=${encodeURIComponent(articleId)}`, { method: "DELETE" })
      : await fetch("/api/saved", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ articleId }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return void toast.error(d.error || "Could not update saved news");
    setSavedIds((prev) => {
      const next = new Set(prev);
      if (isSaved) next.delete(articleId);
      else next.add(articleId);
      return next;
    });
    toast.success(isSaved ? "Removed from Saved News" : "Saved to your library");
  };

  // Reset pagination when filter or search changes
  useEffect(() => {
    setVisibleCount(10);
  }, [filter, searchQuery]);
  
  // Modals state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedPrediction, setSelectedPrediction] = useState<any>(null);

  // Live BTC States
  const [btcPrice, setBtcPrice] = useState<number | null>(null);
  const [btcChange, setBtcChange] = useState<string>("");
  const [chartData, setChartData] = useState<any[]>([]);
  
  // Chart Display Modes & Candlestick Data
  const [btcChartMode, setBtcChartMode] = useState<"line" | "candle">("line");
  const [candleData, setCandleData] = useState<CandlePoint[]>([]);
  const [sentimentChartMode, setSentimentChartMode] = useState<"trend" | "net">("trend");
  
  const newsSectionRef = useRef<HTMLDivElement>(null);

  // WebSocket for Live BTC Price
  useEffect(() => {
    const ws = new WebSocket('wss://stream.binance.com:9443/ws/btcusdt@ticker');
    
    ws.onmessage = (event) => {
      const data = JSON.parse(event.data);
      if (data.c) setBtcPrice(parseFloat(data.c));
      if (data.P) {
        const change = parseFloat(data.P);
        setBtcChange(`${change >= 0 ? '+' : ''}${change.toFixed(2)}%`);
      }
    };

    return () => ws.close();
  }, []);

  // Fetch Historical BTC Data for Chart
  useEffect(() => {
    const fetchChartData = async () => {
      try {
        const res = await fetch("https://api.coingecko.com/api/v3/coins/bitcoin/market_chart?vs_currency=usd&days=1");
        if (res.ok) {
          const data = await res.json();
          const prices = data.prices;
          
          const formatted = prices.filter((_: any, i: number) => i % 12 === 0).map((point: [number, number]) => {
            const date = new Date(point[0]);
            return {
              time: `${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`,
              price: parseFloat(point[1].toFixed(2))
            };
          });
          
          setChartData(formatted);
        }
      } catch (error) {
        console.error("Failed to fetch BTC chart data", error);
      }
    };
    
    fetchChartData();
  }, []);

  // Fetch 24-Hour Candlesticks (30m intervals) from Binance
  useEffect(() => {
    const fetchCandles = async () => {
      try {
        let res = await fetch("https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=30m&limit=48").catch(() => null);
        if (!res?.ok) res = await fetch("https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=30m&limit=48").catch(() => null);
        if (res?.ok) {
          const raw = await res.json();
          const parsed: CandlePoint[] = raw.map((item: any) => {
            const date = new Date(item[0]);
            return {
              time: `${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`,
              open: parseFloat(item[1]),
              high: parseFloat(item[2]),
              low: parseFloat(item[3]),
              close: parseFloat(item[4]),
              volume: parseFloat(item[5]),
            };
          });
          setCandleData(parsed);
        }
      } catch (e) {
        console.warn("Binance klines fetch fallback", e);
      }
    };
    fetchCandles();
  }, []);

  // Only real OHLC candles are shown; if Binance is unreachable the chart shows its empty state.
  const effectiveCandles = candleData;

  // Fetch Metrics from MongoDB Atlas
  useEffect(() => {
    const fetchMetrics = async () => {
      try {
        const res = await fetch('/api/metrics', { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          setMetrics(data);
        }
      } catch (err) {
        console.error("Failed to fetch metrics:", err);
      }
    };
    fetchMetrics();
  }, []);

  const fetchNews = async (pageNum: number, isInitial = false) => {
    try {
      if (isInitial) setIsLoading(true);
      else setIsLoadingMore(true);

      // Fetch up to 100 news items with cache: no-store to dynamically capture all daily news
      const response = await fetch(`/api/news?page=${pageNum}&limit=100`, { cache: 'no-store' });
      if (response.ok) {
        const data = await response.json();
        const fetchedNews = data.news || [];
        if (fetchedNews.length < 100) setHasMore(false);
        
        if (isInitial) {
          setNewsData(fetchedNews);
        } else {
          setNewsData(prev => {
            const existingIds = new Set(prev.map(item => item._id));
            const newItems = fetchedNews.filter((item: any) => !existingIds.has(item._id));
            return [...prev, ...newItems];
          });
        }
      }
    } catch (error) {
      console.error("Failed to fetch news:", error);
    } finally {
      setIsLoading(false);
      setIsLoadingMore(false);
    }
  };

  useEffect(() => {
    fetchNews(1, true);
  }, []);

  const handleLoadMore = () => {
    if (!hasMore || isLoadingMore) return;
    const nextPage = page + 1;
    setPage(nextPage);
    fetchNews(nextPage, false);
  };

  // Sort Chronologically: Most recent published/scraped first
  const sortedNews = useMemo(() => {
    return [...newsData].sort((a, b) => {
      const dateA = new Date(a.published_at || a.published || a.scraped_at || a.createdAt || 0).getTime();
      const dateB = new Date(b.published_at || b.published || b.scraped_at || b.createdAt || 0).getTime();
      return dateB - dateA;
    });
  }, [newsData]);

  const filteredNews = useMemo(() => {
    return sortedNews.filter(news => {
      const matchesSearch = news.title.toLowerCase().includes(searchQuery.toLowerCase()) || 
                            (news.summary && news.summary.toLowerCase().includes(searchQuery.toLowerCase()));
      
      if (!matchesSearch) return false;
      if (filter === 'All') return true;
      if (filter === 'High Impact') return news.impact === 'HIGH IMPACT';
      if (filter === 'Positive') return news.sentiment === 'POSITIVE';
      if (filter === 'Negative') return news.sentiment === 'NEGATIVE';
      if (filter === 'Bitcoin') return (news.entities || []).includes('Bitcoin') || news.title.toLowerCase().includes('bitcoin');
      
      return true;
    });
  }, [sortedNews, filter, searchQuery]);

  // All XGBoost Predictions derived from news articles in live feed
  const activeXGBoostPredictions = useMemo(() => {
    return sortedNews.filter(n => n.predicted_direction);
  }, [sortedNews]);

  // 12-Hour Time Formatter Helper
  const format12HourTime = (dateInput: any) => {
    if (!dateInput) return "Just now";
    const date = new Date(dateInput);
    if (isNaN(date.getTime())) return "Just now";
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) + 
           ' at ' + 
           date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
  };

  const formatAgeDuration = (dateInput: any) => {
    if (!dateInput) return "0m";
    const date = new Date(dateInput);
    const diffMs = Date.now() - date.getTime();
    if (diffMs <= 0) return "Just now";
    const totalMin = Math.floor(diffMs / (60 * 1000));
    const hours = Math.floor(totalMin / 60);
    const mins = totalMin % 60;
    if (hours > 0) return `${hours}h ${mins}m ago`;
    return `${mins}m ago`;
  };

  // 3-hour verification: the pipeline's stored result is authoritative (BTC price at news vs 3h later,
  // +-1% neutral band for v3 predictions, +-0.5% for older engines). Before that, show live tracking from the real release price - no assumed prices.
  const evaluateVerification = (item: any) => {
    const itemTime = new Date(item.published_at || item.scraped_at || item.createdAt || item.published || Date.now()).getTime();
    const ageMinutes = Math.floor((Date.now() - itemTime) / (60 * 1000));
    const direction = String(item.predicted_direction || 'NEUTRAL').toUpperCase();
    const fmt = (n: number) => `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

    // Directional rule (shown in the UI): Correct as soon as BTC moves the threshold in the predicted direction
    // at any point within 3 h, Missed if it never gets there and moved the other way, Flat if neither. Computed only from real prices.
    const strictNote = item.prediction_verified && item.actual_direction_3h && typeof item.actual_return_3h_pct === 'number'
      ? ` Strict 3-hour check: BTC ${Number(item.actual_return_3h_pct) >= 0 ? '+' : ''}${Number(item.actual_return_3h_pct).toFixed(2)}% at the 3-hour mark (${item.actual_direction_3h}, ±${typeof item.verification_band_pct === 'number' ? item.verification_band_pct : 0.5}% neutral band) - ${item.prediction_correct_3h ? 'matches' : 'does not match'} the prediction.`
      : '';
    if (item.directional_outcome) {
      const thr = typeof item.directional_threshold_pct === 'number' ? item.directional_threshold_pct : 0.01;
      const best = typeof item.directional_best_move_pct === 'number' && direction !== 'NEUTRAL'
        ? ` Best move so far in the predicted direction: ${item.directional_best_move_pct.toFixed(2)}%${typeof item.directional_best_move_minutes === 'number' ? ` (${item.directional_best_move_minutes} min after release)` : ''}${item.directional_final ? '' : ', still updating until the 3-hour mark'}.`
        : '';
      const mins = typeof item.directional_minutes === 'number' ? item.directional_minutes : null;
      const initialPrice = Number(item.price_at_news_verified || item.price_at_news) || 0;
      const outcome = String(item.directional_outcome);
      const ruleLine = direction === 'NEUTRAL'
        ? `Neutral call: correct only if BTC stays inside ±${typeof item.verification_band_pct === 'number' ? item.verification_band_pct : 1}% for 3 hours.`
        : `Directional rule: correct the first time BTC moves ${thr}% ${direction === 'BULLISH' ? 'up' : 'down'} at any point within 3 hours, even after moving the other way first; missed only if it never gets there in 3 hours.${item.directional_opposite_reached ? ` (BTC also moved ${thr}% the other way in this window.)` : ''}`;
      const what = outcome === 'HIT'
        ? `Correct${mins !== null && mins < 180 ? ` after ${mins} min` : ''}.`
        : outcome === 'MISS'
        ? `Missed: BTC did not move ${thr}% ${direction === 'BULLISH' ? 'up' : 'down'} at any point in the 3 hours.`
        : `Flat: BTC did not move ${thr}% either way within 3 hours, so this is not counted as a hit.`;
      return {
        status: outcome === 'HIT' ? 'Verified' : outcome === 'MISS' ? 'Unverified' : 'Flat',
        isVerified: outcome === 'HIT',
        ageMinutes,
        initialPrice,
        currentPrice: Number(item.btc_price_3h_after) || btcPrice || 0,
        actualPct: typeof item.actual_return_3h_pct === 'number' ? Number(item.actual_return_3h_pct) : 0,
        priceLabel: item.btc_price_3h_after ? 'BTC 3h after news' : 'Live BTC price',
        explanation: `${what}${best} ${ruleLine}${strictNote}${item.restored_from ? ' (Restored to the feed from the stored FinTrack record of this prediction after the 48-hour clean-up.)' : ''}`,
      };
    }

    if (item.prediction_verified && item.actual_direction_3h && typeof item.actual_return_3h_pct === 'number') {
      const initialPrice = Number(item.price_at_news_verified || item.price_at_news) || 0;
      const currentPrice = Number(item.btc_price_3h_after) || 0;
      const actualPct = Number(item.actual_return_3h_pct);
      const correct = typeof item.prediction_correct_3h === 'boolean' ? item.prediction_correct_3h : direction === item.actual_direction_3h;
      return {
        status: correct ? 'Verified' : 'Unverified',
        isVerified: correct,
        ageMinutes,
        initialPrice,
        currentPrice,
        actualPct,
        priceLabel: 'BTC 3h after news',
        explanation: `${correct ? 'Prediction confirmed' : 'Prediction missed'}: predicted ${direction}, BTC actually moved ${actualPct >= 0 ? '+' : ''}${actualPct.toFixed(2)}% (${item.actual_direction_3h}) in the 3 hours after publication${initialPrice && currentPrice ? ` (${fmt(initialPrice)} ➔ ${fmt(currentPrice)})` : ''}. Moves within ±${typeof item.verification_band_pct === 'number' ? item.verification_band_pct : 0.5}% count as NEUTRAL${item.verification_price_source ? ` (prices: ${item.verification_price_source})` : ''}. This is the prediction made when the article was published; it is never re-predicted.`,
      };
    }

    const initialPrice = typeof item.price_at_news === 'number' && item.price_at_news > 0 ? item.price_at_news : 0;
    const currentPrice = btcPrice || 0;
    const actualPct = initialPrice && currentPrice ? ((currentPrice - initialPrice) / initialPrice) * 100 : 0;
    const explanation = !initialPrice
      ? 'The BTC price at publication was not recorded for this article, so it cannot be verified.'
      : !currentPrice
      ? 'Waiting for the live BTC price…'
      : ageMinutes >= 180
      ? `The 3-hour window has closed; the pipeline will verify it against Binance's historical price on its next run (every 5 minutes). Live move so far: ${actualPct >= 0 ? '+' : ''}${actualPct.toFixed(2)}%.`
      : `Tracking ${Math.max(0, 180 - ageMinutes)} more minutes. Release price ${fmt(initialPrice)} · live ${fmt(currentPrice)} (${actualPct >= 0 ? '+' : ''}${actualPct.toFixed(2)}%).`;
    return { status: 'Pending', isVerified: false, ageMinutes, initialPrice, currentPrice, actualPct, priceLabel: 'Live BTC price', explanation };
  };

  const CustomPriceTooltip = ({ active, payload, label }: any) => {
    if (active && payload && payload.length) {
      return (
        <div className="bg-card border border-card-border p-3 rounded-lg shadow-xl min-w-[120px]">
          <p className="text-sm font-bold text-foreground mb-2">{label}</p>
          <p className="text-sm text-primary font-semibold">price : ${payload[0]?.value?.toLocaleString()}</p>
        </div>
      );
    }
    return null;
  };

  const CustomSentimentTooltip = ({ active, payload, label }: any) => {
    if (active && payload && payload.length) {
      return (
        <div className="bg-card border border-card-border p-4 rounded-xl shadow-xl min-w-[140px]">
          <p className="text-sm font-bold text-foreground mb-3">{label}</p>
          <p className="text-sm text-success font-medium mb-1.5">positive : {payload[0]?.payload?.pos || 0}</p>
          <p className="text-sm text-danger font-medium mb-1.5">negative : {payload[0]?.payload?.neg || 0}</p>
          <p className="text-sm text-muted font-medium">neutral : {payload[0]?.payload?.neu || 0}</p>
        </div>
      );
    }
    return null;
  };

  const sentimentGraphData = useMemo(() => {
    if (metrics?.sentiment7Days && metrics.sentiment7Days.length > 0) {
      return metrics.sentiment7Days;
    }
    return [];
  }, [metrics]);

  // real 7-day bias: (positive - negative) / all analysed headlines
  const sentimentBias = useMemo(() => {
    const t = sentimentGraphData.reduce((a: any, d: any) => ({ pos: a.pos + (d.pos || 0), neg: a.neg + (d.neg || 0), all: a.all + (d.pos || 0) + (d.neg || 0) + (d.neu || 0) }), { pos: 0, neg: 0, all: 0 });
    return t.all ? Math.round(((t.pos - t.neg) / t.all) * 100) : null;
  }, [sentimentGraphData]);

  // model confidence = top class probability (v3) or the stored similarity field (older engines)
  const confidenceOf = (item: any): string => {
    const probs = Object.values(item.direction_probabilities || {}).filter((v): v is number => typeof v === 'number');
    if (probs.length) { const top = Math.max(...probs); return `${(top <= 1 ? top * 100 : top).toFixed(1)}%`; }
    return item.historical_pattern_similarity || '—';
  };

  return (
    <DashboardLayout>
      <motion.div 
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5 }}
        className="flex flex-col gap-6"
      >
        
        {/* Top Stats Cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
          <div className="p-6 rounded-xl bg-card border border-card-border card-hover fade-up">
            <div className="flex items-center justify-between mb-4">
              <p className="text-xs font-medium text-muted">Bitcoin Price</p>
              <TrendingUp className={`w-4 h-4 ${btcChange.startsWith('+') ? 'text-success' : 'text-danger'}`} />
            </div>
            <h3 className="text-2xl 2xl:text-3xl font-bold text-foreground mb-1 tabular-nums truncate" title={btcPrice ? `$${btcPrice}` : undefined}>
              {btcPrice ? `$${btcPrice.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}` : 'Loading...'}
            </h3>
            <p className={`text-xs flex items-center gap-1 ${btcChange.startsWith('+') ? 'text-success' : 'text-danger'}`}>
              <ArrowUpRight className={`w-3 h-3 ${btcChange.startsWith('-') && 'rotate-180'}`} /> {btcChange || "—"} (24h)
            </p>
          </div>

          <div className="p-6 rounded-xl bg-card border border-card-border card-hover fade-up">
            <div className="flex items-center justify-between mb-4">
              <p className="text-xs font-medium text-muted">Overall Sentiment</p>
              <Activity className="w-4 h-4 text-success" />
            </div>
            <h3 className="text-3xl font-bold text-success mb-1">
              {metrics?.overallSentimentLabel || '—'}
            </h3>
            <p className="text-xs text-muted">
              Score: {metrics?.overallSentimentScore ?? '—'}
            </p>
          </div>

          <div className="p-6 rounded-xl bg-card border border-card-border card-hover fade-up">
            <div className="flex items-center justify-between mb-4">
              <p className="text-xs font-medium text-muted">Articles Scraped Today</p>
              <BarChart3 className="w-4 h-4 text-primary" />
            </div>
            <h3 className="text-3xl font-bold text-foreground mb-1">
              {metrics?.articlesToday ? metrics.articlesToday.toLocaleString() : newsData.length}
            </h3>
            <p className="text-xs text-muted">Active last 48 hours</p>
          </div>

          <div className="p-6 rounded-xl bg-card border border-card-border card-hover fade-up">
            <div className="flex items-center justify-between mb-4">
              <p className="text-xs font-medium text-muted">High Impact News</p>
              <Bell className="w-4 h-4 text-danger" />
            </div>
            <h3 className="text-3xl font-bold text-danger mb-1">
              {metrics?.highImpactCount !== undefined ? metrics.highImpactCount : newsData.filter(n => n.impact === 'HIGH IMPACT').length}
            </h3>
            <p className="text-xs text-danger">Real-time alerts</p>
          </div>
        </div>

        {/* Clean Redesigned XGBoost ML Impact & Price Direction Card */}
        <div className="p-6 rounded-xl bg-card border border-card-border flex flex-col gap-5 shadow-lg">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-card-border pb-4">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-lg bg-orange-500/10 border border-orange-500/20 text-orange-400">
                <Cpu className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-foreground">XGBoost ML Price Direction & Impact Engine</h3>
                <p className="text-xs text-muted">Active 3-hour market predictions derived from FinBERT classified news events</p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-xs font-medium px-3 py-1 rounded-md bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                Checked against real BTC price after 3h
              </span>
              {activeXGBoostPredictions.length > 3 && (
                <button
                  onClick={() => setIsModalOpen(true)}
                  className="text-xs font-semibold px-3 py-1 rounded-md bg-primary/10 text-primary border border-primary/20 hover:bg-primary/20 transition-colors cursor-pointer"
                >
                  View All Predictions ({activeXGBoostPredictions.length})
                </button>
              )}
            </div>
          </div>

          {/* Active 3h Predictions Display (Synchronized with Top Live Scraped News) */}
          {activeXGBoostPredictions.length === 0 ? (
            <div className="p-6 text-center text-xs text-muted">No active ML predictions in the 3-hour window. Scraper running...</div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {activeXGBoostPredictions.slice(0, 3).map((item, idx) => {
                const evalRes = evaluateVerification(item);

                return (
                  <div key={item._id || idx} style={{ ["--d" as any]: `${idx * 90}ms` }} className="fade-up card-hover p-4 rounded-lg bg-background border border-card-border flex flex-col justify-between gap-3">
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-sm ${
                          item.sentiment === 'POSITIVE' ? 'bg-success/10 text-success' :
                          item.sentiment === 'NEGATIVE' ? 'bg-danger/10 text-danger' :
                          (isDark ? 'bg-blue-500/15 text-blue-400 border border-blue-500/30' : 'bg-blue-50 text-blue-700 border border-blue-200')
                        }`}>
                          {item.sentiment || 'NEUTRAL'}
                        </span>
                        <span className="text-[10px] text-muted flex items-center gap-1">
                          <Clock className="w-3 h-3 text-muted" /> {formatAgeDuration(item.published_at || item.scraped_at || item.createdAt || item.published)}
                        </span>
                      </div>
                      <h4 className="text-xs font-semibold text-foreground line-clamp-2 leading-snug">{item.title}</h4>
                    </div>

                    <div className="grid grid-cols-3 gap-2 pt-3 border-t border-card-border/60 text-center">
                      <div>
                        <span className="text-[9px] font-medium text-muted block uppercase tracking-wider">Direction</span>
                        <span className={`text-xs font-extrabold ${
                          item.predicted_direction === 'BULLISH' ? (isDark ? 'text-emerald-400' : 'text-emerald-600') :
                          item.predicted_direction === 'BEARISH' ? (isDark ? 'text-rose-400' : 'text-rose-600') :
                          (isDark ? 'text-slate-300' : 'text-slate-700')
                        }`}>
                          {item.predicted_direction || 'NEUTRAL'}
                        </span>
                        <span className="text-[10px] font-bold text-orange-400 block">
                          {item.estimated_price_change_pct || '+0.00%'}
                        </span>
                      </div>

                      <div>
                        <span className="text-[9px] font-medium text-muted block uppercase tracking-wider">Confidence</span>
                        <span className="text-xs font-extrabold text-purple-400">
                          {confidenceOf(item)}
                        </span>
                        <span className="text-[9px] text-muted block">model</span>
                      </div>

                      {/* Clickable Status Badge for Detail Breakdown */}
                      <div 
                        onClick={() => setSelectedPrediction({ ...item, evalRes })}
                        className="cursor-pointer group hover:bg-card-border/30 rounded p-1 transition-colors"
                        title="Click to view price validation details"
                      >
                        <span className="text-[9px] font-medium text-muted block uppercase tracking-wider group-hover:text-foreground">Status</span>
                        {evalRes.status === 'Verified' ? (
                          <span className="text-[10px] font-bold text-emerald-400 flex items-center justify-center gap-0.5 mt-0.5">
                            <CheckCircle2 className="w-3 h-3 text-emerald-400" /> Correct
                          </span>
                        ) : evalRes.status === 'Unverified' ? (
                          <span className="text-[10px] font-bold text-rose-400 flex items-center justify-center gap-0.5 mt-0.5">
                            <XCircle className="w-3 h-3 text-rose-400" /> Missed
                          </span>
                        ) : (
                          evalRes.status === 'Flat' ? (
                          <span className="text-[10px] font-bold text-muted flex items-center justify-center gap-0.5 mt-0.5">Flat</span>
                          ) : (
                          <span className="text-[10px] font-bold text-amber-400 flex items-center justify-center gap-1 mt-0.5">
                            <span className="live-dot w-1.5 h-1.5 rounded-full bg-amber-400" /> {evalRes.ageMinutes < 180 ? `${Math.ceil((180 - evalRes.ageMinutes) / 60)}h left` : 'Checking'}
                          </span>
                          )
                        )}
                        <span className="text-[9px] text-muted block underline decoration-dashed">3h Target</span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Modal Popup for Detailed Verification Breakdown on Click */}
        <AnimatePresence>
          {selectedPrediction && (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm">
              <motion.div 
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.95 }}
                className="bg-card border border-card-border rounded-xl max-w-lg w-full p-6 space-y-5 shadow-2xl relative"
              >
                <button 
                  onClick={() => setSelectedPrediction(null)}
                  className="absolute top-4 right-4 p-1.5 rounded-lg hover:bg-card-border/50 text-muted hover:text-foreground transition-colors cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>

                <div className="flex items-center gap-2 text-orange-400 text-xs font-bold uppercase tracking-wider">
                  <Info className="w-4 h-4" /> XGBoost Price Prediction Verification
                </div>

                <h3 className="text-sm font-bold text-foreground leading-snug">{selectedPrediction.title}</h3>

                <div className="p-4 rounded-lg bg-background border border-card-border space-y-3">
                  <div className="flex justify-between items-center text-xs border-b border-card-border/50 pb-2">
                    <span className="text-muted">News Release Time:</span>
                    <span className="font-semibold text-foreground">{format12HourTime(selectedPrediction.published_at || selectedPrediction.scraped_at || selectedPrediction.createdAt || selectedPrediction.published)}</span>
                  </div>

                  <div className="flex justify-between items-center text-xs border-b border-card-border/50 pb-2">
                    <span className="text-muted">Price at News Release:</span>
                    <span className="font-bold text-foreground">{selectedPrediction.evalRes.initialPrice ? `$${selectedPrediction.evalRes.initialPrice.toLocaleString(undefined, {minimumFractionDigits:2})}` : "Not recorded"}</span>
                  </div>

                  <div className="flex justify-between items-center text-xs border-b border-card-border/50 pb-2">
                    <span className="text-muted">{selectedPrediction.evalRes.priceLabel}:</span>
                    <span className="font-bold text-foreground">
                      {selectedPrediction.evalRes.currentPrice ? `$${selectedPrediction.evalRes.currentPrice.toLocaleString(undefined, {minimumFractionDigits:2})}` : "—"}
                      <strong className={`ml-1 ${selectedPrediction.evalRes.actualPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                        ({selectedPrediction.evalRes.actualPct >= 0 ? '+' : ''}{selectedPrediction.evalRes.actualPct.toFixed(2)}%)
                      </strong>
                    </span>
                  </div>

                  <div className="flex justify-between items-center text-xs border-b border-card-border/50 pb-2">
                    <span className="text-muted">Predicted Target Direction:</span>
                    <span className="font-extrabold text-orange-400">
                      {selectedPrediction.predicted_direction} ({selectedPrediction.estimated_price_change_pct})
                    </span>
                  </div>

                  <div className="flex justify-between items-center text-xs">
                    <span className="text-muted">Verification Result:</span>
                    <span className={`font-bold ${selectedPrediction.evalRes.status === 'Verified' ? 'text-emerald-400' : (selectedPrediction.evalRes.status === 'Unverified' ? 'text-rose-400' : 'text-amber-400')}`}>
                      {selectedPrediction.evalRes.status === 'Verified' ? 'Correct' : selectedPrediction.evalRes.status === 'Unverified' ? 'Missed' : selectedPrediction.evalRes.status === 'Flat' ? 'Flat (no clear move)' : 'Pending'}
                    </span>
                  </div>
                </div>

                <p className="text-xs text-muted leading-relaxed bg-primary/5 p-3 rounded-lg border border-primary/10">
                  {selectedPrediction.evalRes.explanation}
                </p>

                {(selectedPrediction.relevance_reasons?.length > 0 || selectedPrediction.matched_past_event) && (
                  <div className="space-y-2 text-xs">
                    {selectedPrediction.relevance_reasons?.length > 0 && (
                      <p className="text-muted"><span className="font-semibold text-foreground">Why this article was kept:</span> {selectedPrediction.relevance_reasons.join(' · ')}</p>
                    )}
                    {selectedPrediction.matched_past_event && (
                      <div className="p-3 rounded-lg border border-purple-500/20 bg-purple-500/5">
                        <p className="font-semibold text-purple-400 mb-1">Closest past market-moving headline ({Math.round(selectedPrediction.matched_past_event.similarity * 100)}% word similarity)</p>
                        <p className="text-foreground">“{selectedPrediction.matched_past_event.title}”</p>
                        <p className="text-muted mt-1">{selectedPrediction.matched_past_event.date} · BTC moved {selectedPrediction.matched_past_event.btc_move_3h_pct > 0 ? '+' : ''}{selectedPrediction.matched_past_event.btc_move_3h_pct}% in the next 3 hours</p>
                      </div>
                    )}
                  </div>
                )}

                <div className="flex justify-end">
                  <button 
                    onClick={() => setSelectedPrediction(null)}
                    className="px-4 py-2 rounded-lg bg-primary text-white text-xs font-semibold hover:bg-primary/90 transition-colors cursor-pointer"
                  >
                    Close Breakdown
                  </button>
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>

        {/* Modal Popup for All Active 3-Hour Predictions */}
        <AnimatePresence>
          {isModalOpen && (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm">
              <motion.div 
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.95 }}
                className="bg-card border border-card-border rounded-xl max-w-4xl w-full max-h-[85vh] flex flex-col overflow-hidden shadow-2xl"
              >
                <div className="p-5 border-b border-card-border flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Cpu className="w-5 h-5 text-orange-400" />
                    <h3 className="text-base font-bold text-foreground">Active 3-Hour XGBoost Price Predictions ({activeXGBoostPredictions.length})</h3>
                  </div>
                  <button 
                    onClick={() => setIsModalOpen(false)}
                    className="p-1 rounded-lg hover:bg-card-border/50 text-muted hover:text-foreground transition-colors cursor-pointer"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <div className="p-5 overflow-y-auto space-y-4 divide-y divide-card-border/50">
                  {activeXGBoostPredictions.map((item, idx) => {
                    const evalRes = evaluateVerification(item);

                    return (
                      <div key={item._id || idx} className="pt-4 first:pt-0 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                        <div className="flex-1 space-y-1.5">
                          <div className="flex items-center gap-2">
                            <span className={`text-[10px] font-bold px-2 py-0.5 rounded-sm ${
                              item.sentiment === 'POSITIVE' ? 'bg-success/10 text-success' :
                              item.sentiment === 'NEGATIVE' ? 'bg-danger/10 text-danger' :
                              (isDark ? 'bg-blue-500/15 text-blue-400 border border-blue-500/30' : 'bg-blue-50 text-blue-700 border border-blue-200')
                            }`}>
                              {item.sentiment || 'NEUTRAL'}
                            </span>
                            <span className="text-[10px] text-muted">{formatAgeDuration(item.published_at || item.scraped_at || item.createdAt || item.published)}</span>
                            <span className="text-[10px] text-muted">• {item.source}</span>
                          </div>
                          <h4 className="text-xs font-semibold text-foreground">{item.title}</h4>
                        </div>

                        <div className="flex items-center gap-6 shrink-0 bg-background p-3 rounded-lg border border-card-border">
                          <div className="text-center">
                            <span className="text-[9px] font-medium text-muted block uppercase">Direction</span>
                            <span className={`text-xs font-extrabold ${
                              item.predicted_direction === 'BULLISH' ? (isDark ? 'text-emerald-400' : 'text-emerald-600') :
                              item.predicted_direction === 'BEARISH' ? (isDark ? 'text-rose-400' : 'text-rose-600') :
                              (isDark ? 'text-slate-300' : 'text-slate-700')
                            }`}>
                              {item.predicted_direction || 'NEUTRAL'} ({item.estimated_price_change_pct || '+0.00%'})
                            </span>
                          </div>

                          <div className="text-center">
                            <span className="text-[9px] font-medium text-muted block uppercase">Confidence</span>
                            <span className="text-xs font-extrabold text-purple-400">
                              {confidenceOf(item)}
                            </span>
                          </div>

                          <div 
                            onClick={() => { setIsModalOpen(false); setSelectedPrediction({ ...item, evalRes }); }}
                            className="text-center cursor-pointer hover:opacity-80 transition-opacity"
                          >
                            <span className="text-[9px] font-medium text-muted block uppercase">Status</span>
                            {evalRes.status === 'Verified' ? (
                              <span className="text-[10px] font-bold text-emerald-400 flex items-center justify-center gap-0.5">
                                <CheckCircle2 className="w-3.5 h-3.5" /> Correct
                              </span>
                            ) : evalRes.status === 'Unverified' ? (
                              <span className="text-[10px] font-bold text-rose-400 flex items-center justify-center gap-0.5">
                                <XCircle className="w-3.5 h-3.5" /> Missed
                              </span>
                            ) : (
                              <span className={`text-[10px] font-bold block ${evalRes.status === 'Flat' ? 'text-muted' : 'text-amber-400'}`}>
                                {evalRes.status === 'Flat' ? 'Flat' : 'Pending'}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>

        {/* Charts: Bitcoin Price (Line / Candlesticks Toggle) & Advanced Sentiment Distribution */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          
          {/* Bitcoin Price 24h Card with Line vs Candlestick Toggle */}
          <div className="p-6 rounded-xl bg-card border border-card-border flex flex-col h-[380px] min-h-[380px] shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                <TrendingUp className="w-4 h-4 shrink-0 text-orange-500" />
                <h3 className="whitespace-nowrap text-sm font-bold text-foreground">Bitcoin Price (24h)</h3>
                {btcPrice && (
                  <span className="text-xs font-bold text-foreground ml-1">
                    ${btcPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                )}
              </div>

              {/* Mode Toggle: Line Area vs Candlestick */}
              <div className="flex items-center gap-1 bg-background p-1 rounded-lg border border-card-border shrink-0">
                <button
                  type="button"
                  onClick={() => setBtcChartMode("line")}
                  className={`px-3 py-1 rounded text-xs font-semibold transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                    btcChartMode === "line"
                      ? "bg-primary text-white shadow-xs"
                      : "text-muted hover:text-foreground"
                  }`}
                >
                  Line Area
                </button>
                <button
                  type="button"
                  onClick={() => setBtcChartMode("candle")}
                  className={`px-3 py-1 rounded text-xs font-semibold transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                    btcChartMode === "candle"
                      ? "bg-primary text-white shadow-xs"
                      : "text-muted hover:text-foreground"
                  }`}
                >
                  Candlesticks
                </button>
              </div>
            </div>

            <div className="flex-1 w-full h-full -ml-2">
              {btcChartMode === "line" ? (
                chartData.length === 0 ? <div className="skeleton h-full w-full" /> :
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={chartData}>
                    <defs>
                      <linearGradient id="colorPrice" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor={isDark ? "#F97316" : "#EA580C"} stopOpacity={isDark ? 0.35 : 0.25}/>
                        <stop offset="95%" stopColor={isDark ? "#F97316" : "#EA580C"} stopOpacity={0}/>
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke={isDark ? "#1F2937" : "#E2E8F0"} vertical={false} />
                    <XAxis dataKey="time" stroke={isDark ? "#9CA3AF" : "#64748B"} fontSize={10} axisLine={false} tickLine={false} />
                    <YAxis stroke={isDark ? "#9CA3AF" : "#64748B"} fontSize={10} axisLine={false} tickLine={false} domain={['dataMin - 100', 'dataMax + 100']} />
                    <Tooltip content={<CustomPriceTooltip />} cursor={{ stroke: isDark ? "#9CA3AF" : "#64748B", strokeWidth: 1, strokeDasharray: '0' }} />
                    <Area type="monotone" dataKey="price" stroke={isDark ? "#F97316" : "#EA580C"} strokeWidth={2} fillOpacity={1} fill="url(#colorPrice)" animationDuration={900} activeDot={{ r: 5, strokeWidth: 2, stroke: isDark ? '#0B0F19' : '#fff' }} />
                  </AreaChart>
                </ResponsiveContainer>
              ) : (
                <CandlestickChart 
                  data={effectiveCandles} 
                  height={290} 
                  isDark={isDark} 
                />
              )}
            </div>
          </div>

          {/* Upgraded Advanced Sentiment Distribution (7 Days) */}
          <div className="p-6 rounded-xl bg-card border border-card-border flex flex-col h-[380px] min-h-[380px] shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
              <div className="flex min-w-0 flex-1 basis-56 items-start gap-2.5">
                <BarChart3 className="w-4 h-4 text-primary shrink-0 mt-0.5" />
                <div className="flex flex-col gap-1">
                  <h3 className="text-sm font-bold text-foreground">Sentiment Distribution (7 Days)</h3>
                  <p className="text-[11px] text-muted">Daily breakdown of positive, negative, and neutral headlines</p>
                  <div className="mt-0.5">
                    {sentimentBias !== null && (
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border inline-flex items-center ${sentimentBias >= 0 ? 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20' : 'bg-rose-500/10 text-rose-500 border-rose-500/20'}`}>
                        {sentimentBias >= 0 ? '+' : ''}{sentimentBias}% {sentimentBias >= 0 ? 'Bullish' : 'Bearish'} bias (positive − negative share, 7 days)
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1 bg-background p-1 rounded-lg border border-card-border shrink-0">
                <button
                  type="button"
                  onClick={() => setSentimentChartMode("trend")}
                  className={`px-3 py-1 rounded text-xs font-semibold transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                    sentimentChartMode === "trend"
                      ? "bg-primary text-white shadow-xs"
                      : "text-muted hover:text-foreground"
                  }`}
                >
                  Multi-Area
                </button>
                <button
                  type="button"
                  onClick={() => setSentimentChartMode("net")}
                  className={`px-3 py-1 rounded text-xs font-semibold transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                    sentimentChartMode === "net"
                      ? "bg-primary text-white shadow-xs"
                      : "text-muted hover:text-foreground"
                  }`}
                >
                  Net Momentum
                </button>
              </div>
            </div>

            <div className="flex-1 w-full h-full -ml-2">
              {sentimentGraphData.length === 0 ? (
                <div className="flex h-full items-center justify-center text-xs text-muted">
                  {metrics ? "No analysed articles in the last 7 days yet." : "Loading sentiment history…"}
                </div>
              ) : sentimentChartMode === "trend" ? (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={sentimentGraphData}>
                    <defs>
                      <linearGradient id="posGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#10b981" stopOpacity={0.35}/>
                        <stop offset="95%" stopColor="#10b981" stopOpacity={0}/>
                      </linearGradient>
                      <linearGradient id="negGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#ef4444" stopOpacity={0.35}/>
                        <stop offset="95%" stopColor="#ef4444" stopOpacity={0}/>
                      </linearGradient>
                      <linearGradient id="neuGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#64748b" stopOpacity={0.25}/>
                        <stop offset="95%" stopColor="#64748b" stopOpacity={0}/>
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke={isDark ? "#1F2937" : "#E2E8F0"} vertical={false} />
                    <XAxis dataKey="day" stroke={isDark ? "#9CA3AF" : "#64748B"} fontSize={10} tickLine={false} axisLine={false} />
                    <YAxis stroke={isDark ? "#9CA3AF" : "#64748B"} fontSize={10} tickLine={false} axisLine={false} />
                    <Tooltip content={<CustomSentimentTooltip />} cursor={{ stroke: isDark ? "#9CA3AF" : "#64748B", strokeWidth: 1 }} />
                    <Area type="monotone" dataKey="pos" stroke="#10b981" strokeWidth={2} fillOpacity={1} fill="url(#posGrad)" name="Positive" />
                    <Area type="monotone" dataKey="neg" stroke="#ef4444" strokeWidth={2} fillOpacity={1} fill="url(#negGrad)" name="Negative" />
                    <Area type="monotone" dataKey="neu" stroke="#64748b" strokeWidth={1.5} fillOpacity={1} fill="url(#neuGrad)" name="Neutral" />
                  </AreaChart>
                </ResponsiveContainer>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={sentimentGraphData.map((d: any) => ({ ...d, net: (d.pos || 0) - (d.neg || 0) }))}>
                    <CartesianGrid strokeDasharray="3 3" stroke={isDark ? "#1F2937" : "#E2E8F0"} vertical={false} />
                    <XAxis dataKey="day" stroke={isDark ? "#9CA3AF" : "#64748B"} fontSize={10} tickLine={false} axisLine={false} />
                    <YAxis stroke={isDark ? "#9CA3AF" : "#64748B"} fontSize={10} tickLine={false} axisLine={false} />
                    <Tooltip 
                      formatter={(val: any) => [`${val > 0 ? '+' : ''}${val} Net Sentiment`, 'Score']}
                      contentStyle={{ 
                        backgroundColor: isDark ? '#1e293b' : '#ffffff', 
                        borderColor: isDark ? '#334155' : '#e2e8f0', 
                        borderRadius: '0.5rem', 
                        color: isDark ? '#f8fafc' : '#0f172a',
                        fontSize: '12px'
                      }} 
                    />
                    <Bar dataKey="net" radius={[4, 4, 0, 0]}>
                      {sentimentGraphData.map((d: any, index: number) => {
                        const net = (d.pos || 0) - (d.neg || 0);
                        return <Cell key={`bar-${index}`} fill={net >= 0 ? "#10b981" : "#ef4444"} />;
                      })}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>
        </div>

        {/* User TradingView Market Intelligence Hub (Distinct Format with Timeframes & Horizon) */}
        <UserTradingViewHub 
          btcPrice={btcPrice} 
          btcChange={btcChange} 
          activePredictionsCount={activeXGBoostPredictions.length}
        />

        {/* Live News Feed */}
        <div id="live-news" ref={newsSectionRef} className="rounded-xl bg-card border border-card-border overflow-hidden flex flex-col scroll-mt-24">
          <div className="p-4 border-b border-card-border flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <h3 className="text-sm font-semibold text-foreground">Live News Feed</h3>
              <span className="flex items-center gap-1 text-[10px] bg-success/10 text-success px-2 py-0.5 rounded-full font-medium">
                <span className="w-1.5 h-1.5 rounded-full bg-success animate-pulse"></span>
                Live
              </span>
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-primary/10 text-primary border border-primary/20">
                {filteredNews.length} {filteredNews.length === 1 ? 'Article' : 'Articles'}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {['All', 'High Impact', 'Positive', 'Negative', 'Bitcoin'].map((f, i) => (
                <button 
                  key={i} 
                  onClick={() => setFilter(f)}
                  className={`px-3 py-1 rounded-full text-xs font-medium border cursor-pointer ${filter === f ? 'bg-primary border-primary text-white' : 'bg-background border-card-border text-muted hover:text-foreground transition-colors'}`}>
                  {f}
                </button>
              ))}
              <div className="relative ml-2 w-full sm:w-auto mt-2 sm:mt-0">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted" />
                <input 
                  type="text" 
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search news..." 
                  className="bg-background border border-card-border rounded-full py-1.5 pl-8 pr-3 text-xs w-full sm:w-48 focus:outline-none focus:border-primary" 
                />
              </div>
            </div>
          </div>

          <div className="divide-y divide-card-border">
            {isLoading ? (
              <div className="p-8 text-center text-muted flex items-center justify-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-primary" /> Loading live news feed...
              </div>
            ) : filteredNews.length === 0 ? (
              <div className="p-8 text-center text-muted">No news articles found matching your criteria.</div>
            ) : (
              filteredNews.slice(0, visibleCount).map((news) => {
                const rawScore = news.score !== undefined && news.score !== null ? parseFloat(news.score) : NaN;
                const scorePct = Number.isFinite(rawScore) ? `${(rawScore > 1.0 ? rawScore : rawScore * 100).toFixed(1)}%` : "—";
                
                return (
                  <div key={news._id} className="p-5 hover:bg-card-border/30 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex-1">
                      <div className="flex flex-wrap items-center gap-2 mb-2">
                        {/* FinBERT Sentiment Badge */}
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-sm ${
                          news.sentiment === 'POSITIVE' ? 'bg-success/10 text-success border border-success/20' : 
                          news.sentiment === 'NEGATIVE' ? 'bg-danger/10 text-danger border border-danger/20' : 
                          (isDark ? 'bg-blue-500/15 text-blue-400 border border-blue-500/30' : 'bg-blue-50 text-blue-700 border border-blue-200')
                        }`}>
                          {news.sentiment || 'NEUTRAL'}
                        </span>

                        {/* XGBoost Impact Badge */}
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-sm ${
                          news.impact === 'HIGH IMPACT' ? 'bg-danger/20 text-danger border border-danger/30' : 'bg-primary/20 text-primary border border-primary/30'
                        }`}>
                          {news.impact || 'LOW IMPACT'}
                        </span>

                        {/* XGBoost Predicted Market Direction Badge */}
                        {news.predicted_direction && (
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-sm ${
                            news.predicted_direction === 'BULLISH' ? (isDark ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' : 'bg-emerald-50 text-emerald-700 border border-emerald-200') :
                            news.predicted_direction === 'BEARISH' ? (isDark ? 'bg-rose-500/20 text-rose-400 border border-rose-500/30' : 'bg-rose-50 text-rose-700 border border-rose-200') :
                            (isDark ? 'bg-slate-700/60 text-slate-200 border border-slate-600/50' : 'bg-slate-100 text-slate-800 border border-slate-300')
                          }`}>
                            {news.predicted_direction} {news.estimated_price_change_pct ? `(${news.estimated_price_change_pct})` : ''}
                          </span>
                        )}

                        {/* FinBERT Relevance Pill */}
                        {news.relevance && news.relevance !== 'Pending Classification' && (
                          <span className="text-[10px] font-medium px-2 py-0.5 rounded-sm bg-primary/10 text-primary border border-primary/20">
                            {news.relevance}
                          </span>
                        )}

                        {/* Extracted Entities */}
                        {(news.entities && news.entities.length > 0 ? news.entities : news.tags || []).map((entity: string, i: number) => (
                          <span key={i} className="text-[10px] font-medium px-2 py-0.5 rounded-sm bg-background border border-card-border text-muted">
                            {entity}
                          </span>
                        ))}
                      </div>

                      <h4 className="text-sm font-semibold text-foreground mb-1">{news.title}</h4>
                      <div className="flex flex-wrap items-center gap-2 md:gap-3 text-xs text-muted">
                        {/* 12-Hour Clock Format */}
                        <span>{format12HourTime(news.published_at || news.published || news.scraped_at || news.createdAt)}</span>
                        <span className="w-1 h-1 rounded-full bg-card-border"></span>
                        <span>{news.source}</span>
                      </div>
                    </div>

                    <div className="flex flex-col items-end gap-1 mt-2 sm:mt-0 shrink-0">
                      <div className="text-right">
                        <span className="text-sm font-bold text-success">
                          {scorePct}
                        </span>
                        <span className="text-[10px] text-muted block">FinBERT Confidence</span>
                      </div>
                      <div className="flex items-center gap-3 mt-1">
                        <button
                          type="button"
                          onClick={() => void toggleSaved(String(news._id))}
                          title={savedIds.has(String(news._id)) ? "Remove from Saved News" : "Save to library"}
                          className={`text-xs flex items-center gap-1 transition-colors cursor-pointer ${savedIds.has(String(news._id)) ? "text-primary" : "text-muted hover:text-primary"}`}
                        >
                          {savedIds.has(String(news._id)) ? <BookmarkCheck className="w-3.5 h-3.5" /> : <Bookmark className="w-3.5 h-3.5" />}
                          {savedIds.has(String(news._id)) ? "Saved" : "Save"}
                        </button>
                        <a href={news.link} target="_blank" rel="noopener noreferrer" className="text-xs text-muted hover:text-primary transition-colors flex items-center gap-1 cursor-pointer">
                          Read More <ArrowUpRight className="w-3 h-3" />
                        </a>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
          
          {visibleCount < filteredNews.length ? (
            <div className="p-4 border-t border-card-border flex justify-center">
              <button 
                onClick={() => setVisibleCount(prev => Math.min(prev + 10, filteredNews.length))}
                className="px-5 py-2 rounded-lg bg-card border border-card-border hover:bg-card-border/60 text-xs font-semibold text-foreground transition-all cursor-pointer flex items-center gap-1.5 shadow-sm hover:border-primary/40"
              >
                Load More News ({filteredNews.length - visibleCount} remaining)
              </button>
            </div>
          ) : (hasMore && filteredNews.length > 0 && filter === 'All' && searchQuery === '' && (
            <div className="p-4 border-t border-card-border flex justify-center">
              <button 
                onClick={handleLoadMore}
                disabled={isLoadingMore}
                className="text-xs font-medium text-muted hover:text-foreground transition-colors disabled:opacity-50 cursor-pointer"
              >
                {isLoadingMore ? "Loading..." : "Load Older Articles from Database"}
              </button>
            </div>
          ))}
        </div>
      </motion.div>
    </DashboardLayout>
  );
}
