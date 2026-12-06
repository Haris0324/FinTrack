"""
News relevance filter: decides whether a scraped article is worth a FinTrack prediction.

Design rule: important news must never be lost, so the filter is "keep unless clearly spare".
An article is KEPT when any of these holds:
  1. it is about Bitcoin (title or summary)                               -> "Bitcoin-Specific"
  2. it is about the crypto market (exchanges, ETFs, stablecoins, ...)    -> "General Cryptocurrency"
  3. it is a macro / regulatory story of the kind that moves BTC
     (Fed, rates, CPI, jobs, tariffs, SEC, sanctions, war, ...)           -> "Global Financial Markets"
  4. it closely matches a real past headline that was followed by a >= 2.5 % BTC move
     in 3 hours (relevance_kb.json, learned from the revised dataset)    -> "Historically Market-Moving"
  5. it contains one of the admin's watch keywords
It is DROPPED only when none of these hold, or when it is clearly not news (sponsored posts, price-
prediction listicles, casino / giveaway spam) and Bitcoin is not in the headline.

Every decision carries a 0-1 score and human-readable reasons, stored with the article.
"""
from __future__ import annotations

import json
import math
import os
import re
from functools import lru_cache

HERE = os.path.dirname(os.path.abspath(__file__))
KB_PATH = os.path.join(HERE, "relevance_kb.json")


def _rx(words: list[str]) -> re.Pattern:
    return re.compile(r"(?<![a-z0-9])(?:" + "|".join(words) + r")(?![a-z0-9])", re.I)


BTC_RX = _rx([r"bitcoins?", r"btc", r"satoshis?", r"sats", r"microstrategy", r"strategy inc", r"saylor",
              r"lightning network", r"halving", r"ibit", r"gbtc", r"spot etfs?", r"bitcoin etfs?", r"ordinals",
              r"taproot", r"brc-20", r"hashrate", r"hash rate"])
CRYPTO_RX = _rx([r"crypto\w*", r"blockchain", r"ethereum", r"eth", r"ether", r"solana", r"xrp", r"ripple",
                 r"binance", r"coinbase", r"kraken", r"ftx", r"tether", r"usdt", r"usdc", r"stablecoins?",
                 r"defi", r"nfts?", r"altcoins?", r"web3", r"dogecoin", r"doge", r"cardano", r"litecoin",
                 r"bnb", r"okx", r"bybit", r"bitfinex", r"digital assets?", r"cbdcs?", r"memecoins?",
                 r"bitcoin miners?", r"crypto miners?", r"tokeni[sz]\w*", r"hyperliquid", r"grayscale",
                 r"circle", r"mt\.? ?gox", r"on-chain", r"onchain", r"exchange hack", r"cold wallet",
                 r"hot wallet", r"liquidations?", r"funding rates?", r"open interest", r"tokens?", r"\w+-to-earn",
                 r"chainlink", r"kaspa", r"polkadot", r"avalanche", r"avax", r"polygon", r"matic", r"tron", r"trx",
                 r"toncoin", r"ton", r"sui", r"aptos", r"arbitrum", r"optimism", r"uniswap", r"aave", r"pepe",
                 r"shiba inu", r"shib", r"bonk", r"monero", r"zcash", r"stellar (?:lumens|network|xlm)", r"xlm", r"hedera", r"near protocol",
                 r"cosmos", r"filecoin", r"render token", r"bittensor", r"bitget", r"kucoin", r"gemini exchange",
                 r"crypto\.com", r"upbit", r"bithumb", r"huobi", r"htx", r"gate\.io", r"mexc", r"polymarket",
                 r"kalshi", r"metamask", r"ledger", r"trezor", r"pump\.fun", r"vitalik", r"buterin",
                 r"changpeng", r"cz", r"sam bankman-fried", r"sbf", r"do kwon", r"terra luna", r"celsius",
                 r"tokenomics", r"mainnet", r"testnet", r"layer[- ]?2", r"l2s?", r"dex", r"cex", r"dao",
                 r"rwa", r"real-world assets?", r"crypto wallets?", r"whales?", r"mining pool", r"altseason",
                 r"meme ?coins?", r"stak(?:e|ed|ing)", r"starknet", r"strk", r"sei", r"\w*daos?", r"protocols?",
                 r"mara holdings", r"marathon digital", r"riot platforms", r"cleanspark", r"core scientific",
                 r"hut 8", r"bitdeer", r"rug ?pull", r"post-quantum", r"quantum[- ]resistant"])
# hacks / exploits count only next to money or platform words ("Exchange suffers $11M hack"), not "hackers take your car"
HACK_RX = re.compile(r"(?<![a-z])(hack\w*|exploit\w*|drained|breach\w*)(?![a-z])", re.I)
HACK_CONTEXT_RX = re.compile(r"(\$\s?\d|million|billion|funds|exchange|protocol|bridge|wallet|platform|users?)", re.I)
# Macro / policy stories that historically move BTC (31.6 % of such events in the dataset were followed
# by a >= 1 % 3-hour move, more than Bitcoin-specific news at 24.6 %).
MACRO_STRONG_RX = _rx([r"federal reserve", r"the fed", r"fed", r"fomc", r"powell", r"interest rates?",
                       r"rate (?:hike|cut|decision)s?", r"inflation", r"cpi", r"ppi", r"pce", r"jobs report",
                       r"nonfarm", r"payrolls", r"unemployment rate", r"recession", r"gdp", r"treasury yields?",
                       r"bond yields?", r"10-year", r"dxy", r"dollar index", r"tariffs?", r"trade war",
                       r"sanctions?", r"debt ceiling", r"government shutdown", r"quantitative (?:easing|tightening)",
                       r"ecb", r"bank of japan", r"boj", r"yen carry", r"sec", r"securities and exchange commission",
                       r"cftc", r"gensler", r"atkins", r"etfs?", r"stimulus", r"bank (?:run|failure|collapse)s?",
                       r"liquidity crisis", r"default", r"capital controls?", r"money printing", r"jolts", r"jobless claims",
                       r"retail sales", r"pmi", r"consumer confidence", r"dollar", r"us dollar", r"greenback",
                       r"yields?", r"treasuries", r"rate path", r"war", r"geopolitical", r"iran", r"israel",
                       r"ukraine", r"russia", r"taiwan strait", r"oil (?:price|shock|spike)s?", r"opec",
                       r"bank of england", r"boe", r"pboc", r"people.s bank of china", r"yuan", r"devaluation",
                       r"imf", r"bailout", r"stagflation", r"risk-off", r"risk-on", r"market crash",
                       r"stock market crash", r"margin calls?", r"executive order", r"strategic reserve", r"labou?r market",
                       r"jobs data", r"job openings", r"layoffs", r"middle east", r"encryption", r"cryptograph\w*",
                       r"quantum comput\w*", r"(?:global|market|ai|tech|stock) sell-?off"])
MACRO_WEAK_RX = _rx([r"nasdaq", r"s&p ?500", r"dow jones", r"wall street", r"stock market", r"stocks?",
                     r"equities", r"gold", r"oil", r"war", r"invasion", r"missile", r"ceasefire", r"election",
                     r"trump", r"white house", r"congress", r"senate", r"treasury", r"central banks?", r"futures",
                     r"risk assets?", r"selloff", r"sell-off", r"volatility", r"hedge funds?", r"fintech",
                     r"payments?", r"banks?", r"ai bubble", r"tech stocks", r"nvidia", r"tesla", r"musk"])
NOT_NEWS_RX = re.compile(
    r"(sponsored|press release|\[pr\]|advertis\w+|promoted|partner content|paid post|presale|pre-sale|"
    r"casino|betting|bet on|giveaway|airdrop (?:alert|live)|free (?:crypto|tokens?)|"
    r"price predictions? (?:20[2-9]\d|for 20)|best (?:crypto|coins?|altcoins?) to buy|top \d+ (?:crypto|coins|altcoins)|"
    r"\d{3,5}x (?:gains?|potential)|next 100x|could make you (?:a )?millionaire|"
    r"how to buy|where to buy|sign up|subscribe|webinar|podcast:|quiz)", re.I)
STOP = set("""a an the and or but if of to in on for at by with from as is are was were be been being it its
this that these those than then there here into over under about after before up down out off new says
say said will would could can may might has have had do does did not no yes you your we our they their he
she his her them who what when where why how all any more most some such only own same so too very just
vs via per amid week weeks today day days year years month months amp news report reports update""".split())


PUBLISHER_SUFFIX_RX = re.compile(r"\s+[-|–—]\s+[^-|–—]{2,45}$")


PUBLISHERS = set("""reuters bloomberg yahoo investing coindesk cointelegraph decrypt cnbc forbes marketwatch wsj
barrons benzinga theblock blockworks magazine finance financial times nasdaq fortune insider business
cryptoslate cryptopolitan bitcoinist newsbtc u.today fxstreet kitco seeking alpha motley tradingview""".split())


def strip_publisher(title: str) -> str:
    """'Bitcoin falls below $60,000 - Reuters' -> 'Bitcoin falls below $60,000' (Google News style suffix)."""
    title = str(title or "").strip()
    m = PUBLISHER_SUFFIX_RX.search(title)
    if m:
        raw = m.group(0).strip(" -|–—")
        low = raw.lower()
        known = bool(re.search(r"\.(?:com|net|org|io|co|news)$", low)) or any(w in PUBLISHERS for w in low.split())
        short_name = len(raw.split()) <= 3 and raw.istitle() and not CRYPTO_RX.search(raw)
        mentions_btc = bool(BTC_RX.search(low.replace("bitcoin magazine", "").replace("bitcoinist", "")))
        if (known or short_name) and not mentions_btc:
            return title[:m.start()].strip()
    return title


def _tokens(text: str) -> list[str]:
    words = re.findall(r"[a-z][a-z0-9$&.-]*[a-z0-9]|[a-z]", str(text).lower())
    return [w for w in words if w not in STOP and len(w) > 1]


@lru_cache(maxsize=1)
def _kb() -> dict:
    try:
        with open(KB_PATH, encoding="utf-8") as f:
            kb = json.load(f)
    except (OSError, ValueError):
        return {"term_lift": {}, "events": [], "idf": {}, "index": {}}
    idf = kb.get("idf", {})
    vecs, index = [], {}
    for i, ev in enumerate(kb.get("events", [])):
        v = _vec(_tokens(ev["t"]), idf)
        vecs.append(v)
        for w in v:
            index.setdefault(w, []).append(i)
    kb["vecs"], kb["index"] = vecs, index
    return kb


def _vec(tok: list[str], idf: dict) -> dict:
    v = {w: idf.get(w, 0.0) for w in set(tok) if idf.get(w)}
    norm = math.sqrt(sum(x * x for x in v.values())) or 1.0
    return {w: x / norm for w, x in v.items()}


def closest_past_event(title: str) -> dict | None:
    """Most similar real past headline that preceded a >= 2.5 % 3-hour BTC move (cosine on tf-idf words)."""
    kb = _kb()
    q = _vec(_tokens(title), kb.get("idf", {}))
    if len(q) < 2:
        return None
    cand: dict[int, int] = {}
    for w in q:
        for i in kb["index"].get(w, ()):
            cand[i] = cand.get(i, 0) + 1
    best, best_sim = None, 0.0
    for i, shared in cand.items():
        if shared < 2:
            continue
        v = kb["vecs"][i]
        sim = sum(q[w] * v.get(w, 0.0) for w in q)
        if sim > best_sim:
            best, best_sim = i, sim
    if best is None:
        return None
    ev = kb["events"][best]
    return {"title": ev["t"], "date": ev["d"], "btc_move_3h_pct": ev["r"], "similarity": round(best_sim, 3)}


def historical_lift(text: str) -> tuple[float, list[str]]:
    """Highest learned lift among the article's words / phrases, and the matching terms."""
    lifts = _kb().get("term_lift", {})
    tok = _tokens(text)
    grams = set(tok) | {f"{a} {b}" for a, b in zip(tok, tok[1:])}
    hits = sorted(((lifts[g], g) for g in grams if g in lifts), reverse=True)
    return (hits[0][0] if hits else 1.0), [g for _, g in hits[:3]]


def context_terms(recent_btc_titles: list[str], min_count: int = 3) -> set[str]:
    """Words repeated in recent Bitcoin headlines (what is moving BTC right now), e.g. {'encryption'}.

    Generic words (bitcoin, price, market, ...) are excluded via the IDF table: only words that are
    uncommon in 400k historical headlines can become context words.
    """
    idf = _kb().get("idf", {})
    counts: dict[str, int] = {}
    for t in recent_btc_titles:
        for w in set(_tokens(strip_publisher(t))):
            if len(w) >= 5 and "." not in w and w not in PUBLISHERS and not BTC_RX.fullmatch(w) and idf.get(w, 99) >= 8.0:
                counts[w] = counts.get(w, 0) + 1
    return {w for w, c in counts.items() if c >= min_count}


def assess(title: str, summary: str = "", watch_keywords: list[str] | None = None,
           min_score: float | None = None, context: set[str] | None = None) -> dict:
    """{'keep', 'category', 'score', 'reasons', 'matched_event'} for one article."""
    title = strip_publisher(title)
    summary = re.sub(r"<[^>]+>", " ", summary or "")
    text = f"{title} {summary}"
    min_score = float(os.getenv("RELEVANCE_MIN_SCORE", "0.35")) if min_score is None else min_score
    reasons: list[str] = []

    btc_title, btc_body = bool(BTC_RX.search(title)), bool(BTC_RX.search(summary))
    crypto = bool(CRYPTO_RX.search(text)) or bool(HACK_RX.search(title) and HACK_CONTEXT_RX.search(title))
    macro_strong = bool(MACRO_STRONG_RX.search(title)) or bool(MACRO_STRONG_RX.search(summary) and crypto)
    macro_weak = bool(MACRO_WEAK_RX.search(title))
    ctx_hits = sorted(set(_tokens(title)) & (context or set()))
    watch = next((k for k in (watch_keywords or []) if k and k.lower() in text.lower()), None)
    lift, lift_terms = historical_lift(title)
    match = closest_past_event(title)
    strong_match = bool(match and match["similarity"] >= 0.55)

    score = 0.0
    if btc_title:
        score += 0.6; reasons.append("Bitcoin in headline")
    elif btc_body:
        score += 0.4; reasons.append("Bitcoin in summary")
    if crypto:
        score += 0.3; reasons.append("crypto-market topic")
    if macro_strong:
        score += 0.35; reasons.append("macro / regulatory driver of BTC")
    elif macro_weak:
        score += 0.15; reasons.append("broad market topic")
    if lift >= 1.15:
        score += min(0.2, (lift - 1.0) * 0.4); reasons.append(f"words historically before big BTC moves ({', '.join(lift_terms)})")
    if strong_match:
        score += 0.25; reasons.append("similar to a past market-moving headline")
    if ctx_hits:
        score += 0.3; reasons.append(f"matches what is moving BTC now ({', '.join(ctx_hits[:3])})")
    if watch:
        score += 0.5; reasons.append(f"admin watch keyword '{watch}'")
    score = round(min(score, 1.0), 3)

    if btc_title or btc_body:
        category = "Bitcoin-Specific"
    elif crypto:
        category = "General Cryptocurrency"
    elif macro_strong or macro_weak:
        category = "Global Financial Markets"
    elif strong_match or ctx_hits:
        category = "Historically Market-Moving"
    else:
        category = "Irrelevant Content"

    spam = bool(NOT_NEWS_RX.search(title))
    if spam and not btc_title and not watch:
        keep, reasons = False, reasons + ["not news (promotion / listicle / spam)"]
    elif btc_title or btc_body or crypto or macro_strong or watch or ctx_hits:
        keep = True                         # anything about BTC, crypto or a known BTC driver is never dropped
    elif macro_weak or strong_match:
        keep = score >= min_score           # broad-market stories need extra evidence
    else:
        keep = False
    if not keep and not reasons:
        reasons.append("no Bitcoin, crypto or macro connection")

    return {"keep": keep, "category": category, "score": score, "reasons": reasons,
            "matched_event": match if (match and match["similarity"] >= 0.45) else None}
