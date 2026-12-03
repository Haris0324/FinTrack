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
    except LookupError:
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

# Broad enough to keep macro/regulatory stories that move BTC, but rejects
# generic crypto noise before it reaches the NLP and XGBoost stages.
RELEVANCE_TERMS = (
    "bitcoin", "btc", "crypto", "cryptocurrency", "digital asset", "blockchain",
    "ethereum", "etf", "sec", "federal reserve", "fed", "interest rate",
    "inflation", "cpi", "jobs report", "treasury", "binance", "coinbase",
    "blackrock", "microstrategy", "mining", "halving", "stablecoin", "tether",
    "hack", "exploit", "regulation", "sanction", "tariff", "recession"
)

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
    text = f"{title} {summary}".lower()
    return any(term in text for term in RELEVANCE_TERMS)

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

def parse_published_date(published_str: str, now_utc: datetime) -> datetime:
    """Parses RSS published date string into UTC datetime object."""
    if not published_str:
        return now_utc
    try:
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

    for source in settings["feeds"]:
        feed_url = source["url"]
        try:
            print(f"Fetching from {feed_url}...")
            feed = feedparser.parse(feed_url)
            for entry in feed.entries[:10]:
                title = entry.get("title", "")
                summary = entry.get("summary", "")
                if not title.strip() or not is_relevant_story(title, summary):
                    continue
                if watched_keywords and not any(word in f"{title} {summary}".lower() for word in watched_keywords):
                    continue
                published_raw = entry.get("published_parsed") or entry.get("published") or entry.get("updated")
                published_at = parse_published_date(published_raw, now_utc)

                # Strict 48-Hour Filter at Scraper Level
                if published_at < forty_eight_hours_ago:
                    continue

                articles.append({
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
