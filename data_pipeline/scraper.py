import feedparser
import requests
from bs4 import BeautifulSoup
import time
from datetime import datetime, timezone, timedelta
import re
import hashlib
import nltk
import os
from nltk.corpus import stopwords
from nltk.tokenize import word_tokenize
from pymongo import MongoClient

# Download NLTK data on first run if missing
for resource in ['tokenizers/punkt', 'tokenizers/punkt_tab', 'corpora/stopwords']:
    try:
        nltk.data.find(resource)
    except (LookupError, OSError):
        res_name = resource.split('/')[-1]
        try:
            nltk.download(res_name, quiet=True)
        except Exception:
            pass

# Example RSS feeds for Bitcoin/Crypto news
RSS_FEEDS = [
    "https://cointelegraph.com/rss",
    "https://www.coindesk.com/arc/outboundfeeds/rss/",
    "https://cryptopanic.com/news/rss/",
    "https://news.google.com/rss/search?q=bitcoin+reuters",
    "https://news.google.com/rss/search?q=bitcoin+bloomberg"
]

import sys
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "nlp_engine")))
import news_relevance  # noqa: E402  (relevance filter: keep BTC / crypto / macro / historically market-moving news)

def normalize_title(title: str) -> str:
    """Normalize titles so syndicated copies share one event fingerprint."""
    value = re.sub(r"\[[^\]]*\]|\([^)]*\)|[^a-z0-9 ]", " ", (title or "").lower())
    value = re.sub(r"\b(latest|breaking|update|exclusive)\b", " ", value)
    return re.sub(r"\s+", " ", value).strip()

def article_fingerprint(title: str, published_at: datetime) -> str:
    """Use a title + 2-hour publication bucket to collapse syndication."""
    bucket = int(published_at.timestamp() // (2 * 3600))
    raw = f"{normalize_title(title)}|{bucket}".encode("utf-8")
    return hashlib.sha256(raw).hexdigest()

def is_relevant_story(title: str, summary: str) -> bool:
    """Kept for backwards compatibility; the pipeline uses news_relevance.assess() for decisions."""
    return news_relevance.assess(title, summary)["keep"]

def recent_btc_titles(hours: int = 48) -> list[str]:
    """Bitcoin headlines stored in the last `hours` (gives the filter the current market context)."""
    mongo_uri = os.getenv("MONGODB_URI")
    if not mongo_uri:
        return []
    client = None
    try:
        client = MongoClient(mongo_uri, serverSelectionTimeoutMS=2500)
        since = datetime.now(timezone.utc) - timedelta(hours=hours)
        docs = client["fintrack"]["news"].find({"published_at": {"$gte": since}, "relevance": "Bitcoin-Specific"}, {"title": 1}).limit(300)
        return [d.get("title", "") for d in docs]
    except Exception:
        return []
    finally:
        if client:
            client.close()

def log_filtered(rejected: list[dict]):
    """Store skipped articles (title, link, reasons) for 3 days so admins can audit the filter."""
    mongo_uri = os.getenv("MONGODB_URI")
    if not mongo_uri or not rejected:
        return
    client = None
    try:
        client = MongoClient(mongo_uri, serverSelectionTimeoutMS=2500)
        col = client["fintrack"]["filtered_news"]
        col.create_index("filteredAt", expireAfterSeconds=3 * 24 * 3600)
        for item in rejected:
            col.update_one({"link": item["link"] or item["title"]}, {"$setOnInsert": item}, upsert=True)
        client["fintrack"]["pipelinestats"].update_one(
            {"_id": "cumulative_stats"}, {"$inc": {"articlesFiltered": len(rejected)}}, upsert=True)
    except Exception as exc:
        print(f"Filtered-news log notice: {type(exc).__name__}")
    finally:
        if client:
            client.close()

def get_admin_scraping_settings():
    """Load admin-managed feeds and filters; use existing behavior on first setup."""
    defaults = {"feeds": [{"url": url, "name": url} for url in RSS_FEEDS], "keywords": []}
    mongo_uri = os.getenv("MONGODB_URI")
    if not mongo_uri:
        return defaults
    client = None
    try:
        client = MongoClient(mongo_uri, serverSelectionTimeoutMS=2500)
        config = client["fintrack"]["adminconfig"].find_one({"_id": "configuration"}, {"sources": 1, "watchKeywords": 1})
        if not config:
            return defaults
        feeds = [
            {"url": item["url"], "name": item.get("name", item["url"])} for item in config["sources"]
            if isinstance(item, dict) and item.get("enabled") is True
            and isinstance(item.get("url"), str)
            and item["url"].startswith(("https://", "http://"))
        ] if isinstance(config.get("sources"), list) else defaults["feeds"]
        keywords = config.get("watchKeywords", [])
        if not isinstance(keywords, list):
            keywords = []
        return {"feeds": feeds, "keywords": [word.lower() for word in keywords if isinstance(word, str) and word.strip()]}
    except Exception as exc:
        print(f"Could not load admin source settings; using defaults: {exc}")
        return defaults
    finally:
        if client:
            client.close()

_FEED_LINK_RX = re.compile(r"<link[^>]+type=[\"']application/(?:rss|atom)\+xml[\"'][^>]*>", re.I)
_HREF_RX = re.compile(r"href=[\"']([^\"']+)[\"']", re.I)


def resolve_feed(url: str):
    """Return (parsed feed, feed URL used, how) for any source URL an admin adds.

    1. the URL itself if it is an RSS/Atom feed;
    2. else the feed the web page advertises (<link rel="alternate" type="application/rss+xml">);
    3. else Google News' RSS search restricted to that site (site:<domain> bitcoin OR crypto),
       so plain home pages such as https://www.reuters.com/ still feed the pipeline.
    """
    feed = feedparser.parse(url, agent="Mozilla/5.0 (FinTrack news pipeline)")
    if feed.entries:
        return feed, url, "rss"
    try:
        from urllib.parse import urljoin, urlparse, quote_plus
        html = requests.get(url, timeout=10, headers={"User-Agent": "Mozilla/5.0 (FinTrack news pipeline)"}).text[:400000]
        for tag in _FEED_LINK_RX.findall(html):
            m = _HREF_RX.search(tag)
            if m:
                found = urljoin(url, m.group(1))
                f2 = feedparser.parse(found, agent="Mozilla/5.0 (FinTrack news pipeline)")
                if f2.entries:
                    return f2, found, "discovered"
    except Exception:
        pass
    from urllib.parse import urlparse, quote_plus
    host = (urlparse(url).hostname or "").removeprefix("www.")
    if host and "news.google.com" not in host:
        g = f"https://news.google.com/rss/search?q={quote_plus(f'site:{host} (bitcoin OR crypto OR btc)')}&hl=en-US&gl=US&ceid=US:en"
        f3 = feedparser.parse(g)
        if f3.entries:
            return f3, g, "google-news-site"
    return feed, url, "none"


def parse_published_date(published_str: str, now_utc: datetime) -> datetime:
    """Parses RSS published date string into UTC datetime object."""
    if not published_str:
        return now_utc
    try:
        # feedparser's *_parsed fields are time.struct_time already normalised to UTC
        if isinstance(published_str, time.struct_time):
            dt = datetime(*published_str[:6], tzinfo=timezone.utc)
            return dt if dt <= now_utc + timedelta(minutes=10) else now_utc
        if hasattr(published_str, 'timetuple'):
            dt = datetime.fromtimestamp(time.mktime(published_str.timetuple()), tz=timezone.utc)
            return dt
        # Use datetime parsing or email.utils format
        import email.utils
        parsed_tuple = email.utils.parsedate_tz(str(published_str))
        if parsed_tuple:
            timestamp = email.utils.mktime_tz(parsed_tuple)
            return datetime.fromtimestamp(timestamp, tz=timezone.utc)
    except Exception:
        pass
    return now_utc

def fetch_rss_news():
    """Fetches news from predefined RSS feeds and filters out items older than 48 hours."""
    articles = []
    now_utc = datetime.now(timezone.utc)
    forty_eight_hours_ago = now_utc - timedelta(hours=48)
    settings = get_admin_scraping_settings()
    watched_keywords = settings["keywords"]

    candidates = []
    for source in settings["feeds"]:
        feed_url = source["url"]
        try:
            feed, used_url, how = resolve_feed(feed_url)
            print(f"Fetching from {feed_url} ({how}{'' if used_url == feed_url else ' -> ' + used_url}): {len(feed.entries)} entries")
            for entry in feed.entries[:10]:
                title = entry.get("title", "")
                summary = entry.get("summary", "")
                if not title.strip():
                    continue
                if watched_keywords and not any(word in f"{title} {summary}".lower() for word in watched_keywords):
                    continue
                published_raw = entry.get("published_parsed") or entry.get("published") or entry.get("updated")
                published_at = parse_published_date(published_raw, now_utc)

                # Strict 48-Hour Filter at Scraper Level
                if published_at < forty_eight_hours_ago:
                    continue

                candidates.append({
                    "title": title,
                    "link": entry.get("link", ""),
                    "published": entry.get("published", ""),
                    "published_at": published_at,
                    "summary": summary,
                    "source": source["name"] or feed.feed.get("title", feed_url),
                    "scraped_at": now_utc
                })
        except Exception as e:
            print(f"Error fetching {feed_url}: {e}")

    # Relevance filter. Context = words repeated in the last 48 h of Bitcoin headlines (this batch + stored),
    # so e.g. an "AI threat to encryption" story is kept while encryption fears are moving BTC.
    btc_now = [a["title"] for a in candidates if news_relevance.BTC_RX.search(a["title"])] + recent_btc_titles()
    context = news_relevance.context_terms(btc_now)
    rejected = []
    for art in candidates:
        verdict = news_relevance.assess(art["title"], art["summary"], watched_keywords, context=context)
        art["relevance_category"] = verdict["category"]
        art["relevance_score"] = verdict["score"]
        art["relevance_reasons"] = verdict["reasons"]
        art["matched_past_event"] = verdict["matched_event"]
        if verdict["keep"]:
            articles.append(art)
        else:
            rejected.append({"title": art["title"], "link": art["link"], "source": art["source"],
                             "published_at": art["published_at"], "category": verdict["category"],
                             "score": verdict["score"], "reasons": verdict["reasons"], "filteredAt": now_utc})
    print(f"Relevance filter: kept {len(articles)}, skipped {len(rejected)} spare articles"
          + (f" | current context: {', '.join(sorted(context))}" if context else ""))
    log_filtered(rejected)
    return articles

def clean_html(html_content):
    """Basic HTML cleaner using BeautifulSoup"""
    if not html_content:
        return ""
    soup = BeautifulSoup(html_content, "html.parser")
    return soup.get_text(separator=" ").strip()

def clean_text_advanced(text):
    """Module 2: Advanced text cleaning using NLTK with robust fallback"""
    if not text:
        return ""
        
    text = text.lower()
    text = re.sub(r'[^a-z\s]', '', text)
    
    try:
        stop_words = set(stopwords.words('english'))
        tokens = word_tokenize(text)
        cleaned_tokens = [word for word in tokens if word not in stop_words]
        return " ".join(cleaned_tokens)
    except Exception:
        tokens = text.split()
        return " ".join(tokens)

def run_scraper():
    print("Starting news scraper with strict 48-hour publication filter...")
    raw_articles = fetch_rss_news()
    
    cleaned_articles = []
    seen_fingerprints = set()
    for article in raw_articles:
        fingerprint = article_fingerprint(article["title"], article["published_at"])
        if fingerprint in seen_fingerprints:
            continue
        seen_fingerprints.add(fingerprint)
        article["content_hash"] = fingerprint
        base_clean = clean_html(article["summary"])
        article["content_cleaned"] = clean_text_advanced(base_clean)
        cleaned_articles.append(article)
        
    print(f"Scraped {len(cleaned_articles)} active 48-hour articles.")
    return cleaned_articles

if __name__ == "__main__":
    run_scraper()
