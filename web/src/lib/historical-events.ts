/**
 * Landmark Bitcoin news events. Only the factual metadata (date, headline, description) is
 * curated by hand; every price, impact % and volatility label is computed from real Binance
 * BTCUSDT daily candles at request time (cached for 12 hours).
 */

export type HistoricalEventMeta = {
  id: string;
  category: "Regulatory" | "Macro Economics" | "Market Event" | "Bitcoin" | "Adoption";
  /** UTC calendar day of the event (YYYY-MM-DD) */
  day: string;
  title: string;
  description: string;
  /** horizon (days after the event) over which the impact is measured */
  horizonDays: number;
};

export type HistoricalEvent = Omit<HistoricalEventMeta, "day" | "horizonDays"> & {
  date: string;
  impact: string;
  timeframe: string;
  volatility: "High" | "Medium" | "Low";
  description: string;
  timeline: Array<{ day: string; price: number }>;
  priceSource: string;
};

export const HISTORICAL_EVENT_META: HistoricalEventMeta[] = [
  { id: "spot-etf-2024", category: "Regulatory", day: "2024-01-10", title: "SEC Approves First Spot Bitcoin ETFs", horizonDays: 7, description: "The SEC approved 11 spot Bitcoin ETFs at once, opening regulated institutional access to BTC." },
  { id: "halving-2024", category: "Bitcoin", day: "2024-04-20", title: "Bitcoin 4th Halving Complete", horizonDays: 60, description: "The block reward was cut from 6.25 BTC to 3.125 BTC at block 840,000." },
  { id: "fed-rate-cut-2024", category: "Macro Economics", day: "2024-09-18", title: "Federal Reserve Delivers 50bps Interest Rate Cut", horizonDays: 14, description: "The Federal Reserve began its easing cycle with a 50 basis-point rate cut." },
  { id: "ftx-collapse-2022", category: "Market Event", day: "2022-11-08", title: "FTX Exchange Liquidity Crisis & Collapse", horizonDays: 30, description: "FTX halted customer withdrawals and later filed for Chapter 11 bankruptcy, spreading contagion across crypto markets." },
  { id: "tesla-buy-2021", category: "Adoption", day: "2021-02-08", title: "Tesla Discloses $1.5B Bitcoin Treasury Purchase", horizonDays: 7, description: "An SEC filing showed Tesla bought $1.5 billion of Bitcoin and planned to accept BTC payments." },
  { id: "svb-collapse-2023", category: "Market Event", day: "2023-03-10", title: "Silicon Valley Bank Collapse & Banking Crisis", horizonDays: 14, description: "Silicon Valley Bank failed, triggering a US regional banking crisis and a depeg of the USDC stablecoin." },
];

const DAY_MS = 86400000;
const CACHE_MS = 12 * 3600 * 1000;
let cache: { at: number; events: HistoricalEvent[] } | null = null;

async function dailyCloses(startMs: number, days: number): Promise<Map<number, number> | null> {
  const qs = `symbol=BTCUSDT&interval=1d&startTime=${startMs}&limit=${Math.min(1000, days)}`;
  for (const host of ["https://data-api.binance.vision", "https://api.binance.com"]) {
    try {
      const res = await fetch(`${host}/api/v3/klines?${qs}`, { cache: "no-store", signal: AbortSignal.timeout(8000) });
      if (!res.ok) continue;
      const rows = (await res.json()) as Array<[number, string, string, string, string]>;
      if (!Array.isArray(rows) || !rows.length) continue;
      return new Map(rows.map((r) => [r[0], parseFloat(r[4])]));
    } catch {
      /* try next host */
    }
  }
  return null;
}

const label = (offset: number) => (offset === 0 ? "Event Day" : `${offset > 0 ? "+" : ""}${offset}d`);

async function buildEvent(meta: HistoricalEventMeta): Promise<HistoricalEvent | null> {
  const eventMs = Date.parse(`${meta.day}T00:00:00Z`);
  const before = 7;
  const closes = await dailyCloses(eventMs - before * DAY_MS, before + meta.horizonDays + 1);
  if (!closes) return null;
  const at = (offset: number) => closes.get(eventMs + offset * DAY_MS);

  const base = at(0);
  const end = at(meta.horizonDays);
  if (!base || !end) return null;

  const offsets = [-7, -3, -1, 0, 1, 3, 7, 14, 30, 45, 60].filter((o) => o <= meta.horizonDays);
  if (!offsets.includes(meta.horizonDays)) offsets.push(meta.horizonDays);
  const timeline = offsets
    .map((o) => ({ day: label(o), price: at(o) }))
    .filter((p): p is { day: string; price: number } => typeof p.price === "number")
    .map((p) => ({ day: p.day, price: Math.round(p.price) }));

  // realised volatility: std-dev of daily close-to-close returns across the window
  const series = [...closes.entries()].sort(([a], [b]) => a - b).map(([, c]) => c);
  const rets = series.slice(1).map((c, i) => (c - series[i]) / series[i]);
  const mean = rets.reduce((a, b) => a + b, 0) / Math.max(1, rets.length);
  const sd = Math.sqrt(rets.reduce((a, r) => a + (r - mean) ** 2, 0) / Math.max(1, rets.length - 1)) * 100;
  const volatility = sd >= 3.5 ? "High" : sd >= 2 ? "Medium" : "Low";

  const pct = ((end - base) / base) * 100;
  return {
    id: meta.id,
    category: meta.category,
    title: meta.title,
    description: meta.description,
    date: new Date(eventMs).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }),
    impact: `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`,
    timeframe: `${meta.horizonDays} days`,
    volatility,
    timeline,
    priceSource: "Binance BTCUSDT daily close (UTC)",
  };
}

export async function getHistoricalEvents(): Promise<HistoricalEvent[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.events;
  const built = await Promise.all(HISTORICAL_EVENT_META.map(buildEvent));
  const events = built.filter((e): e is HistoricalEvent => e !== null);
  if (events.length) cache = { at: Date.now(), events };
  return events;
}
