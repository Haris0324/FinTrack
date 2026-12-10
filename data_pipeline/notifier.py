"""
FinTrack Module 6 — Alert & Notification System (pipeline side, runs on Render).

What this module does every pipeline cycle:
  1. dispatch_new_article_alerts  – per-user alerts for freshly analysed news, honouring
     impact levels, minimum confidence, monitored topics, quiet hours (user time zone)
     and batching mode; delivers immediate alerts by Web Push (VAPID) and e-mail.
  2. broadcast_to_whatsapp_channel – posts HIGH IMPACT predictions into the official
     FinTrack WhatsApp Channel (admin-only broadcast; users follow it) via Whapi.Cloud,
     or a generic webhook as fallback.
  3. process_due_digests          – sends batched (hourly / daily / medium-low) digests and
     releases alerts held during quiet hours once quiet hours end.
  4. check_price_alerts           – "Price Alerts" toggle: BTC moves >= threshold within 1 h.
  5. send_weekly_reports          – "Weekly Report" e-mail and "System Updates" in-app notice
     (verified live prediction accuracy + pipeline health).

Environment (Render → Environment):
  NEXT_PUBLIC_VAPID_PUBLIC_KEY (or VAPID_PUBLIC_KEY), VAPID_PRIVATE_KEY, VAPID_SUBJECT
  WHAPI_TOKEN, WHATSAPP_CHANNEL_ID (…@newsletter), optional WHAPI_BASE_URL
  EMAIL_USER, EMAIL_PASS, optional EMAIL_HOST / EMAIL_PORT
  APP_URL (public web URL used in links, e.g. https://fin-track-nine-sigma.vercel.app)

Manual test from a shell:   python notifier.py --help
"""

from __future__ import annotations

import json
import os
import re
import smtplib
import ssl
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage

import requests

try:
    from zoneinfo import ZoneInfo
except ImportError:  # pragma: no cover
    ZoneInfo = None

try:
    from pywebpush import WebPushException, webpush
except ImportError:  # pywebpush missing → push is reported as not configured
    webpush = None
    WebPushException = Exception


DEFAULT_TOPICS = ["Bitcoin", "Regulation", "Adoption", "Market", "Technology", "Security"]
BINANCE_KLINE_HOSTS = ("https://data-api.binance.vision", "https://api.binance.com")


def app_url() -> str:
    return (os.getenv("APP_URL") or os.getenv("NEXTAUTH_URL") or "https://fin-track-nine-sigma.vercel.app").rstrip("/")


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def _aware(dt):
    if dt is None:
        return None
    if isinstance(dt, str):
        try:
            dt = datetime.fromisoformat(dt.replace("Z", "+00:00"))
        except ValueError:
            return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


# ----------------------------------------------------------------------------- prefs
def merged_prefs(user: dict) -> dict:
    """Same defaults as web/src/lib/notifications.ts (mergeNotificationPreferences)."""
    src = user.get("notificationPreferences") or {}
    imp = src.get("impactLevels") or {}
    ch = src.get("channels") or {}
    qh = src.get("quietHours") or {}
    cc = src.get("contentConfig") or {}
    has_phone = bool(user.get("phone") and user.get("phoneVerified"))
    topics = src.get("monitoredTopics")
    return {
        "impactLevels": {"high": imp.get("high", True), "medium": imp.get("medium", True), "low": imp.get("low", False)},
        "channels": {
            "webPush": ch.get("webPush", True),
            "email": ch.get("email", True),
            "whatsapp": bool(ch.get("whatsapp", False) and has_phone),
            "priceAlerts": ch.get("priceAlerts", True),
            "weeklyReport": ch.get("weeklyReport", True),
            "newsDigest": ch.get("newsDigest", False),
            "systemUpdates": ch.get("systemUpdates", True),
        },
        "monitoredTopics": topics if isinstance(topics, list) else list(DEFAULT_TOPICS),
        "minConfidence": float(src.get("minConfidence", 70) or 70),
        "batchingMode": src.get("batchingMode") or "immediate_high_batch_rest",
        "quietHours": {
            "enabled": bool(qh.get("enabled", False)),
            "start": qh.get("start") or "22:00",
            "end": qh.get("end") or "07:00",
            "allowCriticalOverride": qh.get("allowCriticalOverride", True),
            "timezone": qh.get("timezone") or "UTC",
        },
        "watchKeywords": [str(k).strip() for k in (src.get("watchKeywords") or []) if str(k).strip()][:20],
        "contentConfig": {
            "includeHeadline": cc.get("includeHeadline", True),
            "includeSentiment": cc.get("includeSentiment", True),
            "includePredictedImpact": cc.get("includePredictedImpact", True),
            "includeConfidence": cc.get("includeConfidence", True),
        },
    }


def in_quiet_hours(quiet: dict, at: datetime | None = None) -> bool:
    if not quiet.get("enabled"):
        return False
    at = at or now_utc()
    try:
        sh, sm = [int(x) for x in str(quiet.get("start", "22:00")).split(":")]
        eh, em = [int(x) for x in str(quiet.get("end", "07:00")).split(":")]
    except ValueError:
        return False
    tz = timezone.utc
    if ZoneInfo is not None:
        try:
            tz = ZoneInfo(quiet.get("timezone") or "UTC")
        except Exception:
            tz = timezone.utc
    local = at.astimezone(tz)
    now_m, start_m, end_m = local.hour * 60 + local.minute, sh * 60 + sm, eh * 60 + em
    if start_m == end_m:
        return False
    if start_m < end_m:
        return start_m <= now_m < end_m
    return now_m >= start_m or now_m < end_m


# ----------------------------------------------------------------------------- article helpers
_TOPIC_RULES = [
    ("Regulation", r"\b(sec|regulation|regulatory|regulator|lawsuit|ban|compliance|legal|court|policy|cftc|treasury)\b"),
    ("Macro Econ", r"\b(fed|federal reserve|fomc|inflation|cpi|interest rate|gdp|macro)\b"),
    ("Adoption", r"\b(adoption|etf|institutional|blackrock|microstrategy|saylor|reserve|fund|inflow|payment)\b"),
    ("Security", r"\b(hack|exploit|breach|scam|theft|stolen|vulnerability|drain|fraud|phishing)\b"),
    ("Technology", r"\b(upgrade|layer|protocol|lightning|mining|hashrate|node|network|software|ai)\b"),
    ("Bitcoin", r"\b(btc|bitcoin)\b"),
]


def detect_topic(title: str, entities=None) -> str:
    """Mirror of detectArticleTopic() in web/src/lib/notifications.ts."""
    ents = []
    for e in entities or []:
        ents.append(e.get("text", "") if isinstance(e, dict) else str(e))
    text = f"{title} {' '.join(ents)}".lower()
    for name, rx in _TOPIC_RULES:
        if re.search(rx, text, re.I):
            return name
    return "Market"


def match_watch_keyword(title: str, keywords) -> str | None:
    """Mirror of matchWatchKeyword() in web/src/lib/notifications.ts (whole word, case-insensitive)."""
    for k in keywords or []:
        if re.search(r"(^|[^A-Za-z0-9])" + re.escape(k) + r"($|[^A-Za-z0-9])", title or "", re.I):
            return k
    return None


def topic_allowed(prefs: dict, topic: str) -> bool:
    topics = [t.lower() for t in prefs["monitoredTopics"]]
    return not topics or topic.lower() in topics or topic == "Bitcoin"


def prediction_confidence(article: dict) -> int:
    """XGBoost direction probability of the predicted class (%), falling back to FinBERT score."""
    probs = article.get("direction_probabilities") or {}
    vals = [float(v) for v in probs.values() if isinstance(v, (int, float))]
    if vals:
        top = max(vals)
        return int(round(top * 100 if top <= 1.0 else top))
    raw = float(article.get("score", 0.8) or 0.8)
    return int(round(raw * 100 if raw <= 1.0 else raw))


def impact_tier(article: dict, admin: dict) -> str:
    """Same rule as classifyImpactTier() in the web app."""
    high = float(admin.get("highImpactThresholdPct", 2.0) or 2.0)
    med = float(admin.get("mediumImpactThresholdPct", 0.5) or 0.5)
    try:
        move = abs(float(str(article.get("estimated_price_change_pct", "0")).replace("%", "").replace("+", "")))
    except ValueError:
        move = 0.0
    if article.get("impact") == "HIGH IMPACT" or move >= high:
        return "HIGH IMPACT"
    if article.get("impact") == "MEDIUM IMPACT" or move >= med:
        return "MEDIUM IMPACT"
    return "LOW IMPACT"


def format_alert_text(alert: dict, content: dict) -> str:
    parts = []
    if content.get("includeHeadline", True):
        parts.append(alert.get("title", "Market signal"))
    if content.get("includePredictedImpact", True):
        parts.append(f"{alert.get('predictedDirection', 'NEUTRAL')} {alert.get('estimatedPriceChangePct', '')} (3h)".strip())
    if content.get("includeSentiment", True):
        parts.append(f"Sentiment {alert.get('sentiment', 'NEUTRAL')}")
    if content.get("includeConfidence", True):
        parts.append(f"{alert.get('confidence', 0)}% confidence")
    return " · ".join(p for p in parts if p)


def format_whatsapp_signal(article: dict, confidence: int, tier: str) -> str:
    direction = str(article.get("predicted_direction", "NEUTRAL")).upper()
    arrow = "📈" if direction == "BULLISH" else ("📉" if direction == "BEARISH" else "⚖️")
    lines = [
        f"*FinTrack BTC Intelligence* | {({'HIGH IMPACT': '🚨', 'MEDIUM IMPACT': '⚠️'}).get(tier, 'ℹ️')} {tier} SIGNAL",
        "",
        f"*News:* {article.get('title', 'Untitled')}",
        f"*Source:* {article.get('source', 'FinTrack Wire')}",
        f"*FinBERT Sentiment:* {str(article.get('sentiment', 'NEUTRAL')).upper()}",
        f"*XGBoost 3h Prediction:* {arrow} {direction} ({article.get('estimated_price_change_pct', '0.00%')})",
        f"*Model confidence:* {confidence}%",
    ]
    if article.get("price_at_news"):
        try:
            lines.append(f"*BTC price at news:* ${float(article['price_at_news']):,.2f}")
        except (TypeError, ValueError):
            pass
    if article.get("link"):
        lines.append(f"\nRead more: {article['link']}")
    lines.append("\n_Predictions are probabilistic and not financial advice._")
    return "\n".join(lines)


# ----------------------------------------------------------------------------- delivery channels
def push_configured() -> bool:
    return bool(
        webpush
        and os.getenv("VAPID_PRIVATE_KEY")
        and (os.getenv("NEXT_PUBLIC_VAPID_PUBLIC_KEY") or os.getenv("VAPID_PUBLIC_KEY"))
    )


def user_push_subscriptions(user: dict) -> list[dict]:
    subs = list(user.get("pushSubscriptions") or [])
    if isinstance(user.get("pushSubscription"), dict):
        subs.append(user["pushSubscription"])
    out, seen = [], set()
    for s in subs:
        if not isinstance(s, dict):
            continue
        ep, keys = s.get("endpoint"), s.get("keys") or {}
        if isinstance(ep, str) and ep.startswith("https://") and keys.get("p256dh") and keys.get("auth") and ep not in seen:
            seen.add(ep)
            out.append({"endpoint": ep, "keys": {"p256dh": keys["p256dh"], "auth": keys["auth"]}})
    return out


def send_push(db, user: dict, title: str, body: str, url: str = "/dashboard/alerts", tag: str = "fintrack-alert") -> int:
    """Returns number of devices reached; prunes expired subscriptions."""
    if not push_configured():
        return 0
    subs = user_push_subscriptions(user)
    if not subs:
        return 0
    payload = json.dumps({"title": title, "body": body[:240], "url": url, "tag": tag})
    delivered, expired = 0, []
    for sub in subs:
        try:
            webpush(
                subscription_info=sub,
                data=payload,
                vapid_private_key=os.getenv("VAPID_PRIVATE_KEY"),
                vapid_claims={"sub": os.getenv("VAPID_SUBJECT", "mailto:admin@fintrack.app")},
                ttl=3600,
                timeout=10,
            )
            delivered += 1
        except WebPushException as err:  # type: ignore[misc]
            status = getattr(getattr(err, "response", None), "status_code", None)
            if status in (404, 410):
                expired.append(sub["endpoint"])
            else:
                print(f"Web push notice: {status or type(err).__name__}")
        except Exception as err:
            print(f"Web push notice: {type(err).__name__}")
    if expired:
        db["users"].update_one({"_id": user["_id"]}, {"$pull": {"pushSubscriptions": {"endpoint": {"$in": expired}}}})
        if (user.get("pushSubscription") or {}).get("endpoint") in expired:
            db["users"].update_one({"_id": user["_id"]}, {"$set": {"pushSubscription": None}})
    return delivered


def email_ok(user: dict) -> bool:
    """Only e-mail addresses the user has verified. Unverified sign-ups (e.g. throw-away test accounts) get no mail."""
    return bool(user.get("email")) and user.get("isVerified") is not False


def email_configured() -> bool:
    return bool(os.getenv("EMAIL_USER") and os.getenv("EMAIL_PASS"))


def send_email(recipient: str, subject: str, text: str) -> bool:
    if not email_configured() or not recipient:
        return False
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = os.getenv("EMAIL_USER")
    msg["To"] = recipient
    msg.set_content(text + f"\n\n—\nManage notifications: {app_url()}/dashboard/settings\n")
    try:
        with smtplib.SMTP(os.getenv("EMAIL_HOST", "smtp.gmail.com"), int(os.getenv("EMAIL_PORT", "587")), timeout=15) as smtp:
            smtp.starttls(context=ssl.create_default_context())
            smtp.login(os.getenv("EMAIL_USER"), os.getenv("EMAIL_PASS"))
            smtp.send_message(msg)
        return True
    except Exception as err:
        print(f"Email notice: {type(err).__name__}")
        return False


def whatsapp_channel_ready() -> bool:
    return bool(os.getenv("WHAPI_TOKEN") and re.fullmatch(r"\d{10,18}@newsletter", os.getenv("WHATSAPP_CHANNEL_ID", "")))


def post_to_whatsapp_channel(text: str, webhook_url: str = "") -> tuple[bool, str]:
    """Whapi.Cloud channel post (preferred) or generic webhook. Returns (delivered, via)."""
    if whatsapp_channel_ready():
        base = (os.getenv("WHAPI_BASE_URL") or "https://gate.whapi.cloud").rstrip("/")
        try:
            r = requests.post(
                f"{base}/messages/text",
                headers={"Authorization": f"Bearer {os.getenv('WHAPI_TOKEN')}", "Content-Type": "application/json"},
                json={"to": os.getenv("WHATSAPP_CHANNEL_ID"), "body": text},
                timeout=15,
            )
            ok = r.ok and (r.json() or {}).get("sent", True) is not False
            return ok, "whapi"
        except Exception as err:
            print(f"WhatsApp channel notice: {type(err).__name__}")
            return False, "whapi"
    if webhook_url.startswith(("http://", "https://")):
        try:
            r = requests.post(webhook_url, json={"channel": "fintrack_official_btc", "text": text}, timeout=8)
            return r.ok, "webhook"
        except Exception as err:
            print(f"WhatsApp webhook notice: {type(err).__name__}")
            return False, "webhook"
    return False, "none"


# ----------------------------------------------------------------------------- 1+2: new articles
def broadcast_to_whatsapp_channel(db, articles: list[dict], admin: dict) -> int:
    if not admin.get("whatsappChannelEnabled", True) or not admin.get("whatsappAutoBroadcast", True):
        return 0
    posted = 0
    log = db["whatsapp_broadcasts"]
    # default: every new prediction goes to the channel (admin can narrow it to medium/high impact)
    level = str(admin.get("whatsappBroadcastLevel") or "all")
    allowed = {"high": {"HIGH IMPACT"}, "medium": {"HIGH IMPACT", "MEDIUM IMPACT"}}.get(level)  # None = every prediction
    for art in articles:
        tier = impact_tier(art, admin)
        if allowed is not None and tier not in allowed:
            continue
        art_id = str(art.get("_id", ""))
        if art_id and log.find_one({"articleId": art_id}):
            continue  # never post the same article twice
        conf = prediction_confidence(art)
        text = format_whatsapp_signal(art, conf, tier)
        delivered, via = post_to_whatsapp_channel(text, str(admin.get("whatsappWebhookUrl", "") or "").strip())
        log.insert_one({
            "articleId": art_id,
            "title": art.get("title", "Untitled"),
            "message": text,
            "channelName": admin.get("whatsappChannelName", "FinTrack Official BTC Signals"),
            "channelUrl": admin.get("whatsappChannelUrl", ""),
            "triggeredBy": "autonomous_pipeline",
            "deliveredVia": via,
            "webhookDelivered": delivered,
            "createdAt": now_utc(),
        })
        posted += int(delivered)
        if posted >= 10:  # flood guard per cycle
            break
    return posted


def dispatch_new_article_alerts(db, articles: list[dict], admin: dict) -> dict:
    stats = {"alerts": 0, "push": 0, "emails": 0, "whatsapp_posts": 0}
    if not articles:
        return stats
    try:
        stats["whatsapp_posts"] = broadcast_to_whatsapp_channel(db, articles, admin)
    except Exception as err:
        print(f"WhatsApp broadcast notice: {type(err).__name__}: {err}")

    now = now_utc()
    alerts = db["alertnotifications"]
    users = db["users"].find({"isActive": {"$ne": False}}, {
        "email": 1, "phone": 1, "phoneVerified": 1, "notificationPreferences": 1,
        "pushSubscription": 1, "pushSubscriptions": 1, "whatsappOptIn": 1, "isVerified": 1,
    })
    for user in users:
        try:
            prefs = merged_prefs(user)
            quiet = in_quiet_hours(prefs["quietHours"], now)
            immediate = []
            for art in articles:
                tier = impact_tier(art, admin)
                level = {"HIGH IMPACT": "high", "MEDIUM IMPACT": "medium"}.get(tier, "low")
                conf = prediction_confidence(art)
                topic = detect_topic(art.get("title", ""), art.get("entities"))
                watch_hit = match_watch_keyword(art.get("title", ""), prefs["watchKeywords"])
                if not watch_hit:  # watchlist keywords bypass impact / confidence / topic filters
                    if not prefs["impactLevels"].get(level):
                        continue
                    if conf < prefs["minConfidence"]:
                        continue
                    if not topic_allowed(prefs, topic):
                        continue
                art_id = str(art.get("_id", ""))
                if alerts.find_one({"userId": user["_id"], "articleId": art_id}, {"_id": 1}):
                    continue

                urgent = bool(art.get("urgency")) or tier == "HIGH IMPACT" or bool(watch_hit)
                priority = ("CRITICAL" if art.get("urgency") else "HIGH") if tier == "HIGH IMPACT" else (
                    "MEDIUM" if tier == "MEDIUM IMPACT" else "LOW")
                mode = prefs["batchingMode"]
                if quiet and not (urgent and prefs["quietHours"]["allowCriticalOverride"]):
                    delivery = "quiet_queued"
                elif not watch_hit and (mode in ("hourly_digest", "daily_digest") or (mode == "immediate_high_batch_rest" and tier != "HIGH IMPACT")):
                    delivery = "batched"
                else:
                    delivery = "immediate"

                doc = {
                    "userId": user["_id"],
                    "articleId": art_id,
                    "title": art.get("title", "Untitled"),
                    "source": art.get("source", "FinTrack Wire"),
                    "link": art.get("link", ""),
                    "sentiment": str(art.get("sentiment", "NEUTRAL")).upper(),
                    "confidence": conf,
                    "predictedDirection": str(art.get("predicted_direction", "NEUTRAL")).upper(),
                    "estimatedPriceChangePct": art.get("estimated_price_change_pct", "0.00%"),
                    "impactLevel": tier,
                    "priority": priority,
                    "topic": topic,
                    "watchKeyword": watch_hit or "",
                    "channelsDispatched": ["in_app"],
                    "deliveryMode": delivery,
                    "digestSent": delivery == "immediate",
                    "isRead": False,
                    "isDismissed": False,
                    "priceAtAlert": art.get("price_at_news"),
                    "historicalSimilarity": art.get("historical_pattern_similarity", ""),
                    "whatsappMessage": format_whatsapp_signal(art, conf, tier),
                    "publishedAt": art.get("published_at") or now,
                    "createdAt": now,
                    "updatedAt": now,
                }
                res = alerts.update_one({"userId": user["_id"], "articleId": art_id}, {"$setOnInsert": doc}, upsert=True)
                if res.upserted_id is None:
                    continue
                stats["alerts"] += 1
                if delivery == "immediate":
                    doc["_id"] = res.upserted_id
                    immediate.append(doc)

            for doc in immediate:
                channels = ["in_app"]
                # e-mail and web push carry HIGH IMPACT news and the user's own watchlist hits; the rest stays in-app / digest
                doc["_external"] = doc["impactLevel"] == "HIGH IMPACT" or bool(doc.get("watchKeyword"))
                if prefs["channels"]["webPush"] and doc["_external"]:
                    head = f"Watchlist: {doc['watchKeyword']}" if doc.get("watchKeyword") else f"{doc['impactLevel']} · {doc['topic']}"
                    n = send_push(db, user, f"FinTrack {head}",
                                  format_alert_text(doc, prefs["contentConfig"]), "/dashboard/alerts", f"alert-{doc['articleId']}")
                    if n:
                        channels.append("web_push")
                        stats["push"] += 1
                if prefs["channels"]["whatsapp"] and user.get("whatsappOptIn") and doc["impactLevel"] == "HIGH IMPACT":
                    channels.append("whatsapp_channel")
                doc["_channels"] = channels

            mail_items = [d for d in immediate if d.get("_external")]
            if mail_items and prefs["channels"]["email"] and email_ok(user):
                body = "\n\n".join(
                    f"[{'WATCHLIST: ' + d['watchKeyword'] if d.get('watchKeyword') else d['impactLevel']}] {format_alert_text(d, prefs['contentConfig'])}\n{d.get('link', '')}"
                    for d in mail_items[:10]
                )
                subject = (f"FinTrack watchlist alert: {mail_items[0]['watchKeyword']}" if all(d.get("watchKeyword") for d in mail_items)
                           else f"FinTrack high-impact alert: {len(mail_items)} new signal(s)")
                if send_email(user["email"], subject, body):
                    stats["emails"] += 1
                    for d in mail_items:
                        d["_channels"].append("email")
            for d in immediate:
                alerts.update_one({"_id": d["_id"]}, {"$set": {"channelsDispatched": d["_channels"], "updatedAt": now_utc()}})
        except Exception as err:
            print(f"User alert dispatch notice: {type(err).__name__}: {err}")
    return stats


# ----------------------------------------------------------------------------- 3: digests
def process_due_digests(db, admin: dict, force_user_email: str | None = None) -> dict:
    stats = {"digests": 0, "released_quiet": 0}
    now = now_utc()
    alerts = db["alertnotifications"]
    default_interval = int(admin.get("batchDigestIntervalMins", 60) or 60)
    user_ids = alerts.distinct("userId", {"digestSent": False, "isDismissed": False})
    for uid in user_ids:
        user = db["users"].find_one({"_id": uid})
        if not user or user.get("isActive") is False:
            continue
        if force_user_email and user.get("email") != force_user_email:
            continue
        prefs = merged_prefs(user)
        quiet = in_quiet_hours(prefs["quietHours"], now)
        mode = prefs["batchingMode"]
        interval = {"hourly_digest": 60, "daily_digest": 24 * 60}.get(mode, default_interval)
        last = _aware(user.get("lastDigestSentAt"))
        due = force_user_email is not None or last is None or now - last >= timedelta(minutes=interval)

        pending = list(alerts.find({"userId": uid, "digestSent": False, "isDismissed": False}).sort("createdAt", -1).limit(50))
        if quiet and not force_user_email:
            continue  # nothing leaves during quiet hours
        quiet_items = [a for a in pending if a.get("deliveryMode") == "quiet_queued"]
        batch_items = [a for a in pending if a.get("deliveryMode") != "quiet_queued"]
        to_send = quiet_items + (batch_items if due else [])
        if not to_send:
            continue

        channels = ["in_app"]
        if prefs["channels"]["webPush"]:
            title = f"FinTrack digest: {len(to_send)} signal(s)"
            top = sorted(to_send, key=lambda a: {"HIGH IMPACT": 0, "MEDIUM IMPACT": 1}.get(a.get("impactLevel"), 2))[0]
            if send_push(db, user, title, format_alert_text(top, prefs["contentConfig"]), "/dashboard/alerts", "fintrack-digest"):
                channels.append("web_push")
        wants_email = prefs["channels"]["email"] and (prefs["channels"]["newsDigest"] or mode in ("hourly_digest", "daily_digest") or quiet_items)
        if wants_email and email_ok(user):
            body = "\n\n".join(
                f"[{a.get('impactLevel')}] {format_alert_text(a, prefs['contentConfig'])}\n{a.get('link', '')}" for a in to_send[:25]
            )
            label = "Daily" if mode == "daily_digest" else "Hourly" if mode == "hourly_digest" else "News"
            if send_email(user["email"], f"FinTrack {label} Digest — {len(to_send)} signal(s)", body):
                channels.append("email")
        ids = [a["_id"] for a in to_send]
        alerts.update_many({"_id": {"$in": ids}}, {"$set": {"digestSent": True, "updatedAt": now},
                                                  "$addToSet": {"channelsDispatched": {"$each": channels}}})
        db["users"].update_one({"_id": uid}, {"$set": {"lastDigestSentAt": now}})
        stats["digests"] += 1
        stats["released_quiet"] += len(quiet_items)
    return stats


# ----------------------------------------------------------------------------- 4: price alerts
def fetch_btc_last_hour():
    for host in BINANCE_KLINE_HOSTS:
        try:
            r = requests.get(f"{host}/api/v3/klines", params={"symbol": "BTCUSDT", "interval": "1m", "limit": 61}, timeout=10)
            if r.ok:
                rows = r.json()
                if len(rows) >= 2:
                    return float(rows[0][1]), float(rows[-1][4]), int(rows[-1][6])
        except Exception:
            continue
    return None


def check_price_alerts(db, admin: dict, force: bool = False) -> dict:
    stats = {"price_alerts": 0}
    threshold = float(admin.get("priceAlertThresholdPct", 3.0) or 3.0)
    data = fetch_btc_last_hour()
    if not data:
        return stats
    open_60, last, close_ms = data
    change = (last - open_60) / open_60 * 100
    state_col = db["pipelinestats"]
    state = state_col.find_one({"_id": "price_alert_state"}) or {}
    last_at = _aware(state.get("lastAlertAt"))
    now = now_utc()
    if not force:
        if abs(change) < threshold:
            return stats
        if last_at and now - last_at < timedelta(hours=2) and (state.get("direction") == ("UP" if change > 0 else "DOWN")):
            return stats  # cooldown for repeated alerts in the same direction
    direction = "UP" if change > 0 else "DOWN"
    state_col.update_one({"_id": "price_alert_state"}, {"$set": {"lastAlertAt": now, "direction": direction, "changePct": round(change, 2)}}, upsert=True)

    key = f"price:{close_ms // 60000}"
    title = f"BTC {'surged' if change > 0 else 'dropped'} {change:+.2f}% in the last hour (now ${last:,.0f})"
    critical = abs(change) >= 2 * threshold
    for user in db["users"].find({"isActive": {"$ne": False}}):
        prefs = merged_prefs(user)
        if not prefs["channels"]["priceAlerts"]:
            continue
        doc = {
            "userId": user["_id"], "articleId": key, "title": title, "source": "Binance BTCUSDT",
            "link": "", "sentiment": "POSITIVE" if change > 0 else "NEGATIVE", "confidence": 100,
            "predictedDirection": "BULLISH" if change > 0 else "BEARISH",
            "estimatedPriceChangePct": f"{change:+.2f}%", "impactLevel": "HIGH IMPACT" if critical else "MEDIUM IMPACT",
            "priority": "CRITICAL" if critical else "HIGH", "topic": "Market", "channelsDispatched": ["in_app"],
            "deliveryMode": "immediate", "digestSent": True, "isRead": False, "isDismissed": False,
            "priceAtAlert": round(last, 2), "historicalSimilarity": "", "whatsappMessage": "",
            "publishedAt": now, "createdAt": now, "updatedAt": now,
        }
        res = db["alertnotifications"].update_one({"userId": user["_id"], "articleId": key}, {"$setOnInsert": doc}, upsert=True)
        if res.upserted_id is None:
            continue
        stats["price_alerts"] += 1
        quiet = in_quiet_hours(prefs["quietHours"], now)
        if prefs["channels"]["webPush"] and (not quiet or (critical and prefs["quietHours"]["allowCriticalOverride"])):
            if send_push(db, user, "FinTrack Price Alert", title, "/dashboard/alerts", "fintrack-price"):
                db["alertnotifications"].update_one({"_id": res.upserted_id}, {"$addToSet": {"channelsDispatched": "web_push"}})
    return stats


# ----------------------------------------------------------------------------- 4b: user price targets
def check_price_targets(db, price: float | None = None) -> dict:
    """Trigger users' 'BTC above/below X' targets. Same rule as web/src/lib/price-targets.ts."""
    stats = {"price_targets_triggered": 0}
    targets = list(db["pricetargets"].find({"status": "active"}))
    if not targets:
        return stats
    if price is None:
        data = fetch_btc_last_hour()
        if not data:
            return stats
        price = data[1]
    now = now_utc()
    for t in targets:
        hit = (t["direction"] == "above" and price >= t["targetPrice"]) or (t["direction"] == "below" and price <= t["targetPrice"])
        if not hit:
            continue
        res = db["pricetargets"].update_one({"_id": t["_id"], "status": "active"},
                                            {"$set": {"status": "triggered", "triggeredAt": now, "triggeredPrice": round(price, 2)}})
        if res.modified_count != 1:
            continue  # someone else (web request) already triggered it
        stats["price_targets_triggered"] += 1
        user = db["users"].find_one({"_id": t["userId"]})
        if not user:
            continue
        prefs = merged_prefs(user)
        title = f"Price target hit: BTC is {'above' if t['direction'] == 'above' else 'below'} ${t['targetPrice']:,.0f} (now ${price:,.0f})"
        key = f"target:{t['_id']}"
        db["alertnotifications"].update_one({"userId": t["userId"], "articleId": key}, {"$setOnInsert": {
            "userId": t["userId"], "articleId": key, "title": title + (f" — {t['note']}" if t.get("note") else ""),
            "source": "Your price target", "link": "", "sentiment": "NEUTRAL", "confidence": 100,
            "predictedDirection": "BULLISH" if t["direction"] == "above" else "BEARISH",
            "estimatedPriceChangePct": "0.00%", "impactLevel": "HIGH IMPACT", "priority": "CRITICAL", "topic": "Market",
            "channelsDispatched": ["in_app"], "deliveryMode": "immediate", "digestSent": True, "isRead": False,
            "isDismissed": False, "priceAtAlert": round(price, 2), "historicalSimilarity": "", "whatsappMessage": "",
            "publishedAt": now, "createdAt": now, "updatedAt": now}}, upsert=True)
        channels = []
        if prefs["channels"]["webPush"] and send_push(db, user, "FinTrack price target", title, "/dashboard/watchlist", key):
            channels.append("web_push")
        if prefs["channels"]["email"] and user.get("email") and send_email(user["email"], "FinTrack: your BTC price target was hit", title):
            channels.append("email")
        if channels:
            db["alertnotifications"].update_one({"userId": t["userId"], "articleId": key}, {"$addToSet": {"channelsDispatched": {"$each": channels}}})
    return stats


# ----------------------------------------------------------------------------- 5: weekly report + system updates
def record_prediction_outcome(db, doc: dict, actual: str, ret: float, directional=None):
    """Called by verify_pending_predictions so weekly accuracy survives the 24 h news purge."""
    try:
        db["prediction_outcomes"].update_one(
            {"articleId": str(doc["_id"])},
            {"$set": {
                "articleId": str(doc["_id"]),
                "title": doc.get("title", ""),
                "source": doc.get("source", ""),
                "impact": doc.get("impact", ""),
                "sentiment": str(doc.get("sentiment", "")).upper(),
                "confidence": prediction_confidence(doc) if (doc.get("direction_probabilities") or doc.get("score") is not None) else None,
                "estimatedChangePct": doc.get("estimated_price_change_pct"),
                "predicted": doc.get("predicted_direction"),
                "actual": actual,
                "return3hPct": ret,
                "engine": doc.get("prediction_engine") or "not recorded",
                "correct": (doc.get("predicted_direction") == actual) if doc.get("predicted_direction") else None,
                "publishedAt": _aware(doc.get("published_at")),
                "verifiedAt": now_utc(),
                "link": doc.get("link"),
                "relevance": doc.get("relevance") or doc.get("relevance_category"),
                "matchedPastEvent": doc.get("matched_past_event"),
                **({"directionalOutcome": directional[0], "directionalThresholdPct": directional[1],
                    "directionalMinutes": directional[2],
                    **({"bestMovePct": directional[3], "bestMoveMinutes": directional[4]} if len(directional) > 4 else {})}
                   if directional and directional[0] else {}),
            }},
            upsert=True,
        )
        # keep users' saved copies of this article in sync with the verified result
        db["savedarticles"].update_many(
            {"articleId": str(doc["_id"])},
            {"$set": {"actualDirection3h": actual, "actualReturn3hPct": ret}},
        )
    except Exception as err:
        print(f"Prediction outcome log notice: {type(err).__name__}")


def _weekly_due(last, now) -> bool:
    last = _aware(last)
    if last is None:
        return now.weekday() == 0 and now.hour >= 8  # first report on a Monday morning (UTC)
    return now - last >= timedelta(days=6, hours=20)


def weekly_summary(db, user_id, since) -> dict:
    alerts = list(db["alertnotifications"].find({"userId": user_id, "createdAt": {"$gte": since}},
                                                {"title": 1, "impactLevel": 1, "predictedDirection": 1, "estimatedPriceChangePct": 1}))
    outcomes = list(db["prediction_outcomes"].find({"verifiedAt": {"$gte": since}, "correct": {"$ne": None}}, {"correct": 1}))
    acc = (sum(1 for o in outcomes if o["correct"]) / len(outcomes) * 100) if outcomes else None
    return {
        "alerts": len(alerts),
        "high": sum(1 for a in alerts if a.get("impactLevel") == "HIGH IMPACT"),
        "bullish": sum(1 for a in alerts if a.get("predictedDirection") == "BULLISH"),
        "bearish": sum(1 for a in alerts if a.get("predictedDirection") == "BEARISH"),
        "top": [a for a in alerts if a.get("impactLevel") == "HIGH IMPACT"][:5],
        "accuracy": acc,
        "verified": len(outcomes),
    }


def btc_week_change():
    for host in BINANCE_KLINE_HOSTS:
        try:
            r = requests.get(f"{host}/api/v3/klines", params={"symbol": "BTCUSDT", "interval": "1d", "limit": 8}, timeout=10)
            if r.ok and len(r.json()) >= 8:
                rows = r.json()
                return float(rows[0][1]), float(rows[-1][4])
        except Exception:
            continue
    return None


def send_weekly_reports(db, force_user_email: str | None = None) -> dict:
    stats = {"weekly_reports": 0, "system_updates": 0}
    now = now_utc()
    since = now - timedelta(days=7)
    price = None
    runtime = db["pipelinestats"].find_one({"_id": "admin_runtime"}) or {}
    query = {"isActive": {"$ne": False}}
    if force_user_email:
        query["email"] = force_user_email
    for user in db["users"].find(query):
        prefs = merged_prefs(user)
        force = force_user_email is not None
        send_report = prefs["channels"]["weeklyReport"] and prefs["channels"]["email"] and (force or _weekly_due(user.get("lastWeeklyReportAt"), now))
        send_system = prefs["channels"]["systemUpdates"] and (force or _weekly_due(user.get("lastSystemUpdateAt"), now))
        if not (send_report or send_system):
            continue
        s = weekly_summary(db, user["_id"], since)
        acc_line = (f"Live 3h direction accuracy: {s['accuracy']:.1f}% on {s['verified']} verified predictions"
                    if s["accuracy"] is not None else "Live accuracy: not enough verified predictions this week")
        if send_report and email_ok(user):
            if price is None:
                price = btc_week_change() or (0, 0)
            p0, p1 = price
            week_line = f"BTC 7-day change: {(p1 - p0) / p0 * 100:+.2f}% (${p0:,.0f} → ${p1:,.0f})" if p0 else "BTC 7-day change: unavailable"
            body = "\n".join([
                "Your FinTrack weekly report", "",
                week_line,
                f"Alerts you received: {s['alerts']} ({s['high']} high impact; {s['bullish']} bullish / {s['bearish']} bearish)",
                acc_line, "",
                "Top high-impact signals:" if s["top"] else "No high-impact signals this week.",
                *[f" • {a['title']} → {a.get('predictedDirection')} {a.get('estimatedPriceChangePct', '')}" for a in s["top"]],
                "", f"Dashboard: {app_url()}/dashboard",
            ])
            if send_email(user["email"], "FinTrack Weekly Report", body):
                db["users"].update_one({"_id": user["_id"]}, {"$set": {"lastWeeklyReportAt": now}})
                stats["weekly_reports"] += 1
        if send_system:
            key = f"system:{now:%G-W%V}" if not force else f"system:test:{now:%Y%m%d%H%M%S}"
            status = runtime.get("status", "unknown")
            title = f"System update — pipeline {status}; {acc_line}"
            doc = {
                "userId": user["_id"], "articleId": key, "title": title, "source": "FinTrack System",
                "link": "", "sentiment": "NEUTRAL", "confidence": 100, "predictedDirection": "NEUTRAL",
                "estimatedPriceChangePct": "0.00%", "impactLevel": "LOW IMPACT", "priority": "LOW", "topic": "Technology",
                "channelsDispatched": ["in_app"], "deliveryMode": "immediate", "digestSent": True,
                "isRead": False, "isDismissed": False, "priceAtAlert": None, "historicalSimilarity": "",
                "whatsappMessage": "", "publishedAt": now, "createdAt": now, "updatedAt": now,
            }
            res = db["alertnotifications"].update_one({"userId": user["_id"], "articleId": key}, {"$setOnInsert": doc}, upsert=True)
            if res.upserted_id is not None:
                stats["system_updates"] += 1
            db["users"].update_one({"_id": user["_id"]}, {"$set": {"lastSystemUpdateAt": now}})
    return stats


# ----------------------------------------------------------------------------- per-cycle entry point
def run_periodic_jobs(db) -> dict:
    """Called once per pipeline cycle (every 5 minutes) — never raises."""
    admin = db["adminconfig"].find_one({"_id": "configuration"}) or {}
    out = {}
    for name, fn in (("digests", lambda: process_due_digests(db, admin)),
                     ("price", lambda: check_price_alerts(db, admin)),
                     ("targets", lambda: check_price_targets(db)),
                     ("weekly", lambda: send_weekly_reports(db))):
        try:
            out[name] = fn()
        except Exception as err:
            print(f"Notification job '{name}' notice: {type(err).__name__}: {err}")
    return out


def status() -> dict:
    return {
        "web_push": push_configured(),
        "email": email_configured(),
        "whatsapp_channel": whatsapp_channel_ready(),
        "whatsapp_provider_token": bool(os.getenv("WHAPI_TOKEN")),
    }


if __name__ == "__main__":  # manual testing helpers
    import argparse

    from pipeline import connect_to_db  # loads .env files

    ap = argparse.ArgumentParser(description="FinTrack notification jobs (manual run)")
    ap.add_argument("job", choices=["status", "digest", "price", "weekly", "all", "channel-test"])
    ap.add_argument("--email", help="only this user; forces digest/weekly even if not due")
    ap.add_argument("--force", action="store_true", help="price: send even below threshold")
    args = ap.parse_args()

    col = connect_to_db()
    if col is None:
        raise SystemExit("MongoDB not reachable (MONGODB_URI)")
    database = col.database
    admin_cfg = database["adminconfig"].find_one({"_id": "configuration"}) or {}
    if args.job == "status":
        print(json.dumps(status(), indent=2))
    elif args.job == "digest":
        print(process_due_digests(database, admin_cfg, args.email))
    elif args.job == "price":
        print(check_price_alerts(database, admin_cfg, force=args.force))
    elif args.job == "weekly":
        print(send_weekly_reports(database, args.email))
    elif args.job == "channel-test":
        print(post_to_whatsapp_channel("🧪 FinTrack channel connectivity test — ignore.",
                                       str(admin_cfg.get("whatsappWebhookUrl", "") or "")))
    else:
        print(run_periodic_jobs(database))
