"""Headline cleaning, language/relevance/event-type tagging and deduplication."""

from __future__ import annotations

import hashlib
import html
import re
import unicodedata

import numpy as np
import pandas as pd

import config as C

# ── Normalisation ────────────────────────────────────────────────────────────
TAG_RE = re.compile(r"<[^>]+>")
WS_RE = re.compile(r"\s+")
URL_RE = re.compile(r"https?://\S+")
SUFFIX_RE = re.compile(r"\s+[|\-–—]\s+(coindesk|cointelegraph|reuters|bloomberg|decrypt|the block|"
                       r"bitcoin magazine|cnbc|yahoo finance|newsbtc|bitcoinist|u\.today)\s*$", re.I)


# Google-News style " - Bloomberg.com" / " - marketscreener.com" publisher tails
DOMAIN_SUFFIX_RE = re.compile(r"\s+[-|–—]\s+[\w.\- ]{2,40}\.(com|net|org|io|co|news|info|co\.uk)\s*$", re.I)


def clean_title(s: pd.Series) -> pd.Series:
    """Unicode NFKC, HTML entities/tags, whitespace, trailing 'publisher' suffixes."""
    def one(t: str) -> str:
        t = html.unescape(html.unescape(t or ""))
        t = unicodedata.normalize("NFKC", t)
        t = TAG_RE.sub(" ", t)
        t = URL_RE.sub(" ", t)
        t = t.replace("​", " ").replace("\xa0", " ")
        t = WS_RE.sub(" ", t).strip().strip('"').strip()
        t = SUFFIX_RE.sub("", t)
        t = DOMAIN_SUFFIX_RE.sub("", t)
        return t
    return s.astype("string").fillna("").map(one).astype("string")


STOP = set("""a an the of to in on for and or but is are was were be been with at by from as it its this that
these those into over after before about up down out new says said will may can could would than amid
via vs just now how why what when who""".split())


def normalized_title(s: pd.Series) -> pd.Series:
    t = s.str.lower().str.replace(r"[^a-z0-9$%\s]", " ", regex=True)
    t = t.str.replace(r"\b(breaking|update|updated|exclusive|live|watch|video|opinion)\b", " ", regex=True)
    return t.str.replace(r"\s+", " ", regex=True).str.strip()


def title_signature(norm: pd.Series) -> pd.Series:
    """Order-insensitive content-word signature for near-duplicate detection."""
    return norm.map(lambda t: " ".join(sorted({w for w in t.split() if w not in STOP and len(w) > 1})))


def canonical_url(u: pd.Series) -> pd.Series:
    x = u.astype("string").fillna("").str.strip().str.lower()
    x = x.str.replace(r"^https?://(www\.)?", "", regex=True)
    x = x.str.replace(r"[?#].*$", "", regex=True).str.rstrip("/")
    return x


# ── Language (headline-level heuristic, no external dependency) ─────────────
NON_EN_WORDS = {
    "es": {"el", "la", "los", "las", "del", "que", "por", "para", "una", "con", "precio", "cómo"},
    "pt": {"o", "os", "da", "do", "das", "dos", "não", "para", "uma", "com", "preço"},
    "fr": {"le", "les", "des", "une", "est", "pour", "avec", "sur", "du", "à"},
    "de": {"der", "die", "das", "und", "ist", "mit", "für", "auf", "nicht", "ein", "eine"},
    "tr": {"ve", "bir", "için", "ile", "bu", "da", "de", "fiyatı", "oldu"},
    "it": {"il", "di", "che", "per", "una", "sono", "della"},
    "id": {"dan", "yang", "untuk", "dengan", "ini", "itu", "harga"},
}
EN_HINT = {"the", "to", "of", "in", "for", "and", "on", "is", "as", "with", "after", "price", "bitcoin"}


def detect_language(title: pd.Series, hint: pd.Series) -> pd.Series:
    def one(t: str, h: str) -> str:
        if not t:
            return "und"
        letters = [c for c in t if c.isalpha()]
        if not letters:
            return "und"
        non_latin = sum(1 for c in letters if ord(c) > 0x24F) / len(letters)
        if non_latin > 0.3:
            if any("぀" <= c <= "ヿ" for c in t):
                return "ja"
            if any("가" <= c <= "힯" for c in t):
                return "ko"
            if any("一" <= c <= "鿿" for c in t):
                return "zh"
            if any("Ѐ" <= c <= "ӿ" for c in t):
                return "ru"
            return "other"
        words = set(re.findall(r"[a-zà-ÿğüşıöç]+", t.lower()))
        best, best_n = "en", len(words & EN_HINT)
        for lang, vocab in NON_EN_WORDS.items():
            n = len(words & vocab)
            if n >= 2 and n > best_n:
                best, best_n = lang, n
        if best == "en" and h and h not in ("en", "und", ""):
            return h if best_n == 0 else "en"
        return best
    return pd.Series([one(t, h) for t, h in zip(title.fillna(""), hint.fillna(""))], index=title.index)


# ── Relevance, entities, event types ────────────────────────────────────────
def _rx(words: list[str]) -> re.Pattern:
    return re.compile(r"\b(" + "|".join(words) + r")\b", re.I)


BTC_RX = _rx([r"bitcoin", r"btc", r"satoshi", r"sats", r"microstrategy", r"strategy inc", r"saylor",
              r"lightning network", r"halving", r"ibit", r"gbtc", r"spot etf", r"bitcoin etf"])
CRYPTO_RX = _rx([r"crypto\w*", r"blockchain", r"ethereum", r"\beth\b", r"ether", r"solana", r"xrp", r"ripple",
                 r"binance", r"coinbase", r"kraken", r"ftx", r"tether", r"usdt", r"usdc", r"stablecoins?",
                 r"defi", r"nft\w*", r"altcoins?", r"token\w*", r"web3", r"dogecoin", r"doge", r"cardano",
                 r"litecoin", r"bnb", r"okx", r"bybit", r"bitfinex", r"digital assets?", r"cbdc", r"miners?",
                 r"mining", r"hashrate", r"wallets?", r"exchanges?"])
MACRO_RX = _rx([r"federal reserve", r"the fed", r"fed", r"fomc", r"powell", r"interest rates?", r"rate (hike|cut)s?",
                r"inflation", r"cpi", r"ppi", r"jobs report", r"nonfarm", r"payrolls", r"unemployment",
                r"recession", r"gdp", r"treasury", r"treasuries", r"yields?", r"dollar", r"dxy", r"nasdaq",
                r"s&p ?500", r"dow jones", r"stocks?", r"equities", r"gold", r"oil", r"tariffs?",
                r"sanctions?", r"war", r"ecb", r"bank of japan", r"boj", r"debt ceiling", r"liquidity",
                r"quantitative", r"sec", r"etf"])

ENTITY_PATTERNS = {
    "has_bitcoin": [r"bitcoin", r"btc"],
    "has_ethereum": [r"ethereum", r"ether", r"eth"],
    "has_sec": [r"sec", r"securities and exchange commission", r"gensler", r"atkins"],
    "has_cftc": [r"cftc"],
    "has_federal_reserve": [r"federal reserve", r"fed", r"fomc", r"powell"],
    "has_blackrock": [r"blackrock", r"ibit"],
    "has_grayscale": [r"grayscale", r"gbtc"],
    "has_fidelity": [r"fidelity"],
    "has_binance": [r"binance", r"cz", r"changpeng zhao"],
    "has_coinbase": [r"coinbase"],
    "has_ftx": [r"ftx", r"bankman[- ]fried", r"sbf"],
    "has_tether": [r"tether", r"usdt"],
    "has_microstrategy": [r"microstrategy", r"saylor", r"strategy inc"],
    "has_elon_musk": [r"elon musk", r"musk", r"tesla"],
    "has_trump": [r"trump"],
    "has_china": [r"china", r"chinese", r"pboc", r"beijing"],
    "has_number": [r"\d"],
}
ENTITY_RX = {k: re.compile(r"(?<![a-z])(" + "|".join(v) + r")(?![a-z])", re.I) for k, v in ENTITY_PATTERNS.items()}
ENTITY_RX["has_number"] = re.compile(r"\d")

EVENT_TYPES = [  # first match wins (ordered by specificity)
    ("security_hack", [r"hack\w*", r"exploit\w*", r"stolen", r"breach\w*", r"drained", r"vulnerabilit\w+",
                       r"ransomware", r"scam\w*", r"rug ?pull"]),
    ("etf_institutional", [r"etf\w*", r"exchange[- ]traded", r"blackrock", r"fidelity", r"grayscale",
                           r"inflows?", r"outflows?", r"institutional\w*", r"treasury company"]),
    ("regulation_legal", [r"sec", r"cftc", r"regulat\w+", r"lawsuit\w*", r"sues?", r"sued", r"court",
                          r"judge", r"ban\w*", r"legal\w*", r"law", r"bill", r"senate", r"congress",
                          r"compliance", r"license\w*", r"charged", r"indict\w*", r"settle\w*", r"fine[sd]?",
                          r"tax\w*", r"sanction\w*", r"crackdown"]),
    ("macro_policy", [r"federal reserve", r"fed", r"fomc", r"powell", r"interest rates?", r"rate (hike|cut)s?",
                      r"inflation", r"cpi", r"ppi", r"jobs report", r"payrolls", r"recession", r"gdp",
                      r"treasury yields?", r"dollar", r"tariffs?", r"ecb", r"central bank\w*"]),
    ("exchange_operations", [r"binance", r"coinbase", r"kraken", r"ftx", r"bitfinex", r"okx", r"bybit",
                             r"listing", r"delist\w*", r"withdrawals?", r"outage", r"insolven\w+",
                             r"bankrupt\w*", r"halt\w*"]),
    ("adoption_payments", [r"adopt\w*", r"payments?", r"merchants?", r"accepts?", r"legal tender",
                           r"reserve", r"buys?", r"bought", r"purchase\w*", r"partnership", r"invest\w*"]),
    ("mining_network", [r"min(er|ers|ing)", r"hash ?rate", r"halving", r"difficulty", r"lightning",
                        r"taproot", r"upgrade", r"fork", r"segwit", r"ordinals", r"mempool"]),
    ("stablecoin", [r"stablecoins?", r"tether", r"usdt", r"usdc", r"depeg\w*"]),
    ("market_commentary", [r"price", r"rall(y|ies)", r"surg\w+", r"plung\w+", r"drops?", r"jumps?",
                           r"falls?", r"rises?", r"soars?", r"tumbl\w+", r"crash\w*", r"slump\w*",
                           r"liquidat\w+", r"bull\w*", r"bear\w*", r"support", r"resistance",
                           r"\$\d", r"technical analysis", r"analysts?", r"traders?", r"whales?"]),
    ("price_prediction", [r"prediction", r"forecast\w*", r"could reach", r"will hit", r"targets?"]),
]
EVENT_RX = [(name, _rx(words)) for name, words in EVENT_TYPES]

# Rows that are not news: ads, sponsored posts, navigation, price widgets, digests.
NOT_NEWS_RX = re.compile(
    r"(sponsored|press release|\[pr\]|advertis\w+|promoted|partner content|paid post|"
    r"^(home|news|markets|latest news|all news|page \d+)$|subscribe|newsletter sign|sign up|"
    r"cookie|privacy policy|terms of service|"
    r"^(bitcoin|btc|ethereum|eth)\s*(price|/usd|usd)?\s*(today|live|chart|index)?\s*$|"
    r"price (today|live|chart|ticker)|live price|price index$|"
    r"^\s*(podcast|video|watch|listen)\s*[:|]|presale|airdrop guide|best crypto to buy|"
    r"top \d+ (crypto|coins|altcoins) to buy|casino|sportsbook|betting)",
    re.I,
)


def tag_relevance(title: pd.Series, hint: pd.Series) -> tuple[pd.Series, pd.Series]:
    t = title.fillna("")
    h = hint.fillna("").str.lower()
    btc = t.str.count(BTC_RX).clip(upper=3)
    cry = t.str.count(CRYPTO_RX).clip(upper=3)
    mac = t.str.count(MACRO_RX).clip(upper=3)
    hint_btc = h.str.contains(r"\bbtc\b|bitcoin|direct", regex=True)
    hint_crypto = h.str.contains(r"crypto|eth|sol|xrp|indirect|general_crypto", regex=True)
    score = (0.45 * (btc > 0) + 0.10 * (btc - 1).clip(lower=0) + 0.20 * (cry > 0)
             + 0.15 * (mac > 0) + 0.10 * hint_btc + 0.05 * hint_crypto).clip(upper=1.0)
    cat = np.select(
        [btc > 0, (cry > 0) | hint_btc | hint_crypto, mac > 0],
        ["Bitcoin-Specific", "General Cryptocurrency", "Global Financial Markets"],
        default="Irrelevant Content",
    )
    return pd.Series(cat, index=t.index), score.round(3)


def tag_event_type(title: pd.Series) -> pd.Series:
    t = title.fillna("")
    out = pd.Series("other", index=t.index, dtype="object")
    unset = pd.Series(True, index=t.index)
    for name, rx in EVENT_RX:
        hit = unset & t.str.contains(rx)
        out[hit] = name
        unset &= ~hit
    return out


def entity_flags(title: pd.Series) -> pd.DataFrame:
    t = title.fillna("")
    df = pd.DataFrame({k: t.str.contains(rx).astype("int8") for k, rx in ENTITY_RX.items()})
    df["entity_count"] = df.drop(columns=["has_number"]).sum(axis=1).astype("int16")
    return df


# ── Timezone inference for naive-timestamp sources ──────────────────────────
TZ_CANDIDATES = ["UTC", "America/New_York", "Europe/London", "Europe/Berlin", "Europe/Moscow",
                 "Asia/Kolkata", "Asia/Shanghai", "Asia/Tokyo", "America/Los_Angeles"]


def infer_timezone(naive: pd.DataFrame, reference: pd.DataFrame, tol_min: int = 20) -> dict:
    """Match naive rows to tz-aware reference rows by normalized title and pick
    the candidate zone under which most matches agree within tol_min minutes."""
    ref = reference[["normalized_title", "published_at_utc"]].dropna()
    ref = ref.sort_values("published_at_utc").drop_duplicates("normalized_title")
    m = naive[["normalized_title", "published_at_utc"]].dropna().merge(ref, on="normalized_title",
                                                                        suffixes=("_naive", "_ref"))
    m = m[m["normalized_title"].str.len() >= 25]
    if len(m) < 30:
        return {"tz": None, "matches": int(len(m)), "agreement": None, "candidates": {}}
    scores = {}
    for tz in TZ_CANDIDATES:
        loc = m["published_at_utc_naive"].dt.tz_localize(tz, ambiguous="NaT", nonexistent="shift_forward")
        diff = (loc.dt.tz_convert("UTC") - m["published_at_utc_ref"]).abs().dt.total_seconds() / 60
        scores[tz] = round(float((diff <= tol_min).mean()), 4)
    best = max(scores, key=scores.get)
    return {"tz": best, "matches": int(len(m)), "agreement": scores[best], "candidates": scores}


# ── Deduplication ────────────────────────────────────────────────────────────
def _groups_within_window(keys: pd.Series, times: pd.Series, window: pd.Timedelta) -> pd.Series:
    """Assign a group id per key, starting a new group when an occurrence is
    more than `window` after the group's first (earliest) member."""
    order = np.lexsort((times.values.astype("int64"), keys.values.astype(str)))
    k = keys.values[order]
    t = times.values.astype("int64")[order]
    gid = np.empty(len(order), dtype=np.int64)
    w = window.value
    g, start = -1, None
    for i in range(len(order)):
        if i == 0 or k[i] != k[i - 1] or t[i] - start > w:
            g += 1
            start = t[i]
        gid[i] = g
    out = np.empty(len(order), dtype=np.int64)
    out[order] = gid
    return pd.Series(out, index=keys.index)


def deduplicate(df: pd.DataFrame, window_hours: int) -> pd.DataFrame:
    """Union of three duplicate relations, resolved with union-find:
       exact canonical URL (any time), identical normalized title within the
       window, identical content-word signature within the window."""
    n = len(df)
    parent = np.arange(n)

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def union_by(group: pd.Series):
        labels = group.index.to_numpy()
        for _, ipos in group.groupby(group.values).indices.items():
            idx = labels[ipos]          # row positions in df
            if len(idx) > 1:
                r = find(idx[0])
                for j in idx[1:]:
                    rj = find(j)
                    if rj != r:
                        parent[rj] = r

    pos = pd.Series(np.arange(n), index=df.index)
    url = df["canonical_url"]
    has_url = url.str.len() > 8
    union_by(pd.Series(url[has_url].values, index=pos[has_url].values))
    win = pd.Timedelta(hours=window_hours)
    g1 = _groups_within_window(df["normalized_title"], df["published_at_utc"], win)
    union_by(pd.Series(g1.values, index=pos.values))
    sig = df["title_signature"]
    ok = sig.str.count(" ") >= 3   # only signatures with >= 4 content words
    g2 = _groups_within_window(sig[ok], df.loc[ok, "published_at_utc"], win)
    union_by(pd.Series(g2.values, index=pos[ok].values))

    roots = np.array([find(i) for i in range(n)])
    out = df.copy()
    out["_root"] = roots
    # Representative = earliest valid timestamp; ties -> best timestamp quality.
    q_rank = out["timestamp_quality"].map({"high": 0, "medium": 1, "low": 2}).fillna(3)
    out["_q"] = q_rank.values
    out = out.sort_values(["_root", "published_at_utc", "_q"])
    first = ~out["_root"].duplicated()
    rep_key = out.loc[first].set_index("_root")
    gid_map = {r: hashlib.sha1(f"{rep_key.at[r, 'normalized_title']}|{rep_key.at[r, 'published_at_utc']}".encode())
               .hexdigest()[:16] for r in rep_key.index}
    out["duplicate_group_id"] = out["_root"].map(gid_map)
    out["is_duplicate"] = ~first
    sizes = out.groupby("_root")["_root"].transform("size")
    out["duplicate_group_size"] = sizes.astype("int32")
    # earliest time any member of the group was seen anywhere
    out["first_seen_at_utc"] = out.groupby("_root")["first_seen_at_utc"].transform("min")
    srcs = out.groupby("_root")["source_id"].agg(lambda s: "|".join(sorted(set(s))))
    out["group_sources"] = out["_root"].map(srcs)
    return out.drop(columns=["_root", "_q"]).sort_index()
