export const ALL_MONITORED_TOPICS = [
  'Bitcoin',
  'Regulation',
  'Adoption',
  'Market',
  'Technology',
  'Security',
  'Macro Econ',
] as const;

export type BatchingMode =
  | 'immediate_high_batch_rest'
  | 'all_immediate'
  | 'hourly_digest'
  | 'daily_digest';

export interface NotificationPreferences {
  impactLevels: {
    high: boolean;
    medium: boolean;
    low: boolean;
  };
  channels: {
    webPush: boolean;
    email: boolean;
    whatsapp: boolean;
    priceAlerts: boolean;
    weeklyReport: boolean;
    newsDigest: boolean;
    systemUpdates: boolean;
  };
  monitoredTopics: string[];
  minConfidence: number;
  batchingMode: BatchingMode;
  quietHours: {
    enabled: boolean;
    start: string;
    end: string;
    allowCriticalOverride: boolean;
    /** IANA zone the start/end times are expressed in, e.g. "Asia/Karachi". */
    timezone: string;
  };
  /** Headlines containing any of these words always alert (bypass topic/impact filters). */
  watchKeywords: string[];
  contentConfig: {
    includeHeadline: boolean;
    includeSentiment: boolean;
    includePredictedImpact: boolean;
    includeConfidence: boolean;
  };
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  impactLevels: {
    high: true,
    medium: true,
    low: false,
  },
  channels: {
    webPush: true,
    email: true,
    whatsapp: false,
    priceAlerts: true,
    weeklyReport: true,
    newsDigest: false,
    systemUpdates: true,
  },
  monitoredTopics: ['Bitcoin', 'Regulation', 'Adoption', 'Market', 'Technology', 'Security'],
  minConfidence: 70,
  batchingMode: 'immediate_high_batch_rest',
  quietHours: {
    enabled: false,
    start: '22:00',
    end: '07:00',
    allowCriticalOverride: true,
    timezone: 'UTC',
  },
  watchKeywords: [],
  contentConfig: {
    includeHeadline: true,
    includeSentiment: true,
    includePredictedImpact: true,
    includeConfidence: true,
  },
};

export function mergeNotificationPreferences(
  raw?: Partial<NotificationPreferences> | null,
  hasVerifiedPhone = false
): NotificationPreferences {
  const def = DEFAULT_NOTIFICATION_PREFERENCES;
  const src = raw || {};
  const whatsappEnabled = hasVerifiedPhone ? Boolean(src.channels?.whatsapp) : false;

  return {
    impactLevels: {
      high: src.impactLevels?.high ?? def.impactLevels.high,
      medium: src.impactLevels?.medium ?? def.impactLevels.medium,
      low: src.impactLevels?.low ?? def.impactLevels.low,
    },
    channels: {
      webPush: src.channels?.webPush ?? def.channels.webPush,
      email: src.channels?.email ?? def.channels.email,
      whatsapp: whatsappEnabled,
      priceAlerts: src.channels?.priceAlerts ?? def.channels.priceAlerts,
      weeklyReport: src.channels?.weeklyReport ?? def.channels.weeklyReport,
      newsDigest: src.channels?.newsDigest ?? def.channels.newsDigest,
      systemUpdates: src.channels?.systemUpdates ?? def.channels.systemUpdates,
    },
    monitoredTopics:
      Array.isArray(src.monitoredTopics) && src.monitoredTopics.length > 0
        ? src.monitoredTopics
        : [...def.monitoredTopics],
    minConfidence:
      typeof src.minConfidence === 'number' && Number.isFinite(src.minConfidence)
        ? Math.min(95, Math.max(50, src.minConfidence))
        : def.minConfidence,
    batchingMode: src.batchingMode || def.batchingMode,
    quietHours: {
      enabled: src.quietHours?.enabled ?? def.quietHours.enabled,
      start: src.quietHours?.start || def.quietHours.start,
      end: src.quietHours?.end || def.quietHours.end,
      allowCriticalOverride:
        src.quietHours?.allowCriticalOverride ?? def.quietHours.allowCriticalOverride,
      timezone: isValidTimeZone(src.quietHours?.timezone) ? (src.quietHours?.timezone as string) : def.quietHours.timezone,
    },
    watchKeywords: sanitizeWatchKeywords(src.watchKeywords),
    contentConfig: {
      includeHeadline: src.contentConfig?.includeHeadline ?? def.contentConfig.includeHeadline,
      includeSentiment: src.contentConfig?.includeSentiment ?? def.contentConfig.includeSentiment,
      includePredictedImpact:
        src.contentConfig?.includePredictedImpact ?? def.contentConfig.includePredictedImpact,
      includeConfidence:
        src.contentConfig?.includeConfidence ?? def.contentConfig.includeConfidence,
    },
  };
}

export function detectArticleTopic(title: string, entities: string[] = []): string {
  const text = `${title} ${entities.join(' ')}`.toLowerCase();
  if (/\b(sec|regulation|regulatory|regulator|lawsuit|ban|compliance|legal|court|policy|cftc|treasury)\b/i.test(text)) {
    return 'Regulation';
  }
  if (/\b(fed|federal reserve|fomc|inflation|cpi|interest rate|gdp|macro)\b/i.test(text)) {
    return 'Macro Econ';
  }
  if (/\b(adoption|etf|institutional|blackrock|microstrategy|saylor|reserve|fund|inflow|payment)\b/i.test(text)) {
    return 'Adoption';
  }
  if (/\b(hack|exploit|breach|scam|theft|stolen|vulnerability|drain|fraud|phishing)\b/i.test(text)) {
    return 'Security';
  }
  if (/\b(upgrade|layer|protocol|lightning|mining|hashrate|node|network|software|ai)\b/i.test(text)) {
    return 'Technology';
  }
  if (/\b(btc|bitcoin)\b/i.test(text)) {
    return 'Bitcoin';
  }
  return 'Market';
}

export function classifyImpactTier(
  rawImpact?: string,
  estimatedMoveStr?: string,
  highThresholdPct = 2.0,
  mediumThresholdPct = 0.5
): 'HIGH IMPACT' | 'MEDIUM IMPACT' | 'LOW IMPACT' {
  const numericMove = Math.abs(
    parseFloat(String(estimatedMoveStr || '0').replace('%', '').replace('+', '')) || 0
  );
  if (rawImpact === 'HIGH IMPACT' || numericMove >= highThresholdPct) {
    return 'HIGH IMPACT';
  }
  if (rawImpact === 'MEDIUM IMPACT' || numericMove >= mediumThresholdPct) {
    return 'MEDIUM IMPACT';
  }
  return 'LOW IMPACT';
}

export function isValidTimeZone(tz?: string | null): boolean {
  if (!tz || typeof tz !== 'string' || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Minutes since local midnight in the given IANA zone. */
export function minutesInZone(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: isValidTimeZone(timeZone) ? timeZone : 'UTC',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const h = Number(parts.find((p) => p.type === 'hour')?.value || 0);
  const m = Number(parts.find((p) => p.type === 'minute')?.value || 0);
  return h * 60 + m;
}

export function isWithinQuietHours(
  quietHours: NotificationPreferences['quietHours'],
  now: Date = new Date()
): boolean {
  if (!quietHours?.enabled) return false;
  const [sh, sm] = (quietHours.start || '22:00').split(':').map(Number);
  const [eh, em] = (quietHours.end || '07:00').split(':').map(Number);
  if ([sh, sm, eh, em].some((v) => Number.isNaN(v))) return false;

  const nowMins = minutesInZone(now, quietHours.timezone || 'UTC');
  const startMins = sh * 60 + sm;
  const endMins = eh * 60 + em;

  if (startMins <= endMins) {
    return nowMins >= startMins && nowMins < endMins;
  }
  // Overnight range e.g. 22:00 -> 07:00
  return nowMins >= startMins || nowMins < endMins;
}

export function formatWhatsAppPredictionMessage(
  alert: {
    title: string;
    source?: string;
    sentiment?: string;
    confidence?: number;
    predictedDirection?: string;
    estimatedPriceChangePct?: string;
    impactLevel?: string;
    link?: string;
    priceAtAlert?: number | null;
  },
  contentConfig: NotificationPreferences['contentConfig'] = DEFAULT_NOTIFICATION_PREFERENCES.contentConfig
): string {
  const dir = (alert.predictedDirection || 'NEUTRAL').toUpperCase();
  const arrow = dir === 'BULLISH' ? '📈' : dir === 'BEARISH' ? '📉' : '⚖️';
  const badge = alert.impactLevel === 'HIGH IMPACT' ? '🚨 HIGH IMPACT SIGNAL' : '⚡ MARKET ALERT';

  const lines: string[] = [`*FinTrack BTC Intelligence* | ${badge}`];
  if (contentConfig.includeHeadline !== false) {
    lines.push(`\n*News:* ${alert.title}`);
  }
  if (alert.source) {
    lines.push(`*Source:* ${alert.source}`);
  }
  if (contentConfig.includeSentiment !== false) {
    lines.push(`*FinBERT Sentiment:* ${(alert.sentiment || 'NEUTRAL').toUpperCase()}`);
  }
  if (contentConfig.includePredictedImpact !== false) {
    lines.push(
      `*XGBoost 3h Prediction:* ${arrow} ${dir} (${alert.estimatedPriceChangePct || '0.00%'})`
    );
  }
  if (contentConfig.includeConfidence !== false && alert.confidence) {
    lines.push(`*Confidence:* ${alert.confidence}%`);
  }
  if (alert.priceAtAlert) {
    lines.push(`*BTC Price at News:* $${Number(alert.priceAtAlert).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
  }
  if (alert.link) {
    lines.push(`\nRead more: ${alert.link}`);
  }
  return lines.join('\n');
}

export async function dispatchWhatsAppWebhook(
  webhookUrl: string,
  payload: { message: string; title: string; impactLevel: string; estimatedPriceChangePct: string }
): Promise<boolean> {
  if (!webhookUrl || !/^https?:\/\//i.test(webhookUrl)) return false;
  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'fintrack_official_btc',
        text: payload.message,
        ...payload,
        timestamp: new Date().toISOString(),
      }),
    });
    return res.ok;
  } catch (err) {
    console.warn('WhatsApp webhook dispatch error:', err);
    return false;
  }
}

/**
 * Confidence shown on alerts: probability (%) of the XGBoost-predicted direction,
 * falling back to the FinBERT score. Mirrors prediction_confidence() in
 * data_pipeline/notifier.py so web and pipeline alerts agree.
 */
export function predictionConfidence(article: {
  direction_probabilities?: Record<string, unknown> | null;
  score?: unknown;
}): number {
  const vals = Object.values(article.direction_probabilities || {}).filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v)
  );
  if (vals.length) {
    const top = Math.max(...vals);
    return Math.round(top <= 1 ? top * 100 : top);
  }
  const raw = typeof article.score === 'number' ? article.score : parseFloat(String(article.score ?? '0.8')) || 0.8;
  return Math.round(raw <= 1 ? raw * 100 : raw);
}

export function sanitizeWatchKeywords(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input) {
    const k = String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (k.length < 2 || seen.has(k.toLowerCase())) continue;
    seen.add(k.toLowerCase());
    out.push(k);
    if (out.length >= 20) break;
  }
  return out;
}

/** Whole-word, case-insensitive keyword match; returns the first matching keyword. */
export function matchWatchKeyword(title: string, keywords: string[]): string | null {
  for (const k of keywords) {
    const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(^|[^A-Za-z0-9])${escaped}($|[^A-Za-z0-9])`, 'i').test(title)) return k;
  }
  return null;
}
