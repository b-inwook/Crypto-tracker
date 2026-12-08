"""Build the public news catalog used by GitHub Pages and the daily briefing."""
import json
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from hashlib import sha256
from html import unescape
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from urllib.request import Request, urlopen
from xml.etree import ElementTree

SOURCES = {
    "CoinDesk": ("https://www.coindesk.com/arc/outboundfeeds/rss/", "media"),
    "Cointelegraph": ("https://cointelegraph.com/rss", "media"),
    "Decrypt": ("https://decrypt.co/feed", "media"),
    "The Block": ("https://www.theblock.co/rss.xml", "media"),
    "토큰포스트": ("https://www.tokenpost.kr/rss", "media"),
    "블루밍비트": ("https://bloomingbit.io/rss.xml", "media"),
    "디지털애셋": ("https://www.digitalasset.works/rss/allArticle.xml", "media"),
    "Bitcoin Core": ("https://bitcoincore.org/en/rss.xml", "primary"),
    "Ethereum Foundation": ("https://blog.ethereum.org/feed.xml", "primary"),
    "빗썸": ("https://api.bithumb.com/v1/notices?count=20", "notice"),
}
HOUR = 3600000
DAY = HOUR * 24
KST = timezone(timedelta(hours=9))
ASSET_PATTERNS = {
    "BTC": r"(?<![a-z])(?:btc|bitcoin)(?![a-z])|비트코인",
    "ETH": r"(?<![a-z])(?:eth|ethereum|ether)(?![a-z])|이더리움|(?<![가-힣])이더(?![가-힣])",
}
MARKET = r"fomc|federal reserve|\bfed\b|\bcpi\b|interest rates?|연준|기준금리|소비자물가|미국 금리|암호학|cryptograph|quantum|양자컴"
TOPICS = {
    "보안": r"cryptograph|quantum|암호학|암호체계|양자|취약|해킹|hack|security|보안",
    "ETF·수급": r"\betfs?\b|순유입|순유출",
    "거시·규제": MARKET + r"|regulat|규제|법안|\bsec\b",
    "네트워크·스테이킹": r"staking|스테이킹|upgrade|업그레이드|mainnet|메인넷",
    "기관·인물": r"\bmstr\b|microstrategy|\bsaylor\b|세일러|스트래티지|비트마인|bitmine|tom lee|톰 리|vitalik|비탈릭",
}


def stamp(value, default_zone=timezone.utc):
    try:
        try:
            date = datetime.fromisoformat(value)
        except ValueError:
            date = parsedate_to_datetime(value)
        return int((date if date.tzinfo else date.replace(tzinfo=default_zone)).timestamp() * 1000)
    except (ValueError, TypeError, OverflowError, AttributeError):
        return 0


def canonical_url(value):
    url = urlsplit(value.strip())
    if url.scheme not in {"http", "https"} or not url.hostname or url.username or url.password:
        return ""
    query = [(k, v) for k, v in parse_qsl(url.query) if not k.lower().startswith("utm_") and k.lower() not in {"fbclid", "gclid"}]
    return urlunsplit((url.scheme, url.netloc.lower(), url.path.rstrip("/") or "/", urlencode(sorted(query)), ""))


def clean(value):
    return " ".join(unescape(re.sub(r"<[^>]*>", " ", value or "")).split())


def subjects(title, description="", allow_common=True):
    # Use the title first. Feed descriptions can contain boilerplate tickers.
    result = [sym for sym, pattern in ASSET_PATTERNS.items() if re.search(pattern, title, re.I)]
    if result:
        return result
    if allow_common and re.search(MARKET, title, re.I):
        return ["COMMON"]
    return [sym for sym, pattern in ASSET_PATTERNS.items() if re.search(pattern, description, re.I)]


def record(source, kind, title, url, published, modified=0, description="", categories=()):
    if not (title and url and published):
        return None
    assets = subjects(title, description, allow_common=kind != "notice")
    if not assets and source in {"Bitcoin Core", "Ethereum Foundation"}:
        assets = ["BTC" if source == "Bitcoin Core" else "ETH"]
    if not assets and kind != "notice":
        return None
    topic = next((label for label, pattern in TOPICS.items() if re.search(pattern, title, re.I)), "시장")
    return {
        "id": sha256(url.encode()).hexdigest()[:20],
        "source": source, "kind": kind, "title": title, "url": url, "assets": assets,
        "publishedAt": published, "modifiedAt": max(published, modified),
        "topic": topic, "categories": list(categories),
    }


def parse_rss(raw, source, kind):
    root = ElementTree.fromstring(raw)
    for element in root.iter():
        element.tag = element.tag.rsplit("}", 1)[-1]
    entries = root.findall(".//item") or root.findall(".//entry")
    if not entries:
        raise ValueError("RSS feed has no entries")
    valid = 0
    result = []
    for entry in entries:
        links = entry.findall("link")
        link = next((e.attrib.get("href") or e.text for e in links
                     if e.attrib.get("rel", "alternate") == "alternate" and (e.attrib.get("href") or e.text)), "")
        title = clean(entry.findtext("title"))[:350]
        pub = stamp(entry.findtext("pubDate") or entry.findtext("published") or entry.findtext("updated") or entry.findtext("date"))
        url = canonical_url(link)
        valid += bool(title and pub and url)
        description = clean(entry.findtext("description") or entry.findtext("summary"))[:220]
        item = record(source, kind, title, url, pub, stamp(entry.findtext("updated")), description)
        if item:
            result.append(item)
    if not valid:
        raise ValueError("RSS feed has no valid dated entries")
    return result


def parse_notices(raw):
    entries = json.loads(raw)
    if not isinstance(entries, list) or not entries:
        raise ValueError("Notice API has no entries")
    result = []
    for entry in entries:
        item = record("빗썸", "notice", clean(entry.get("title")), canonical_url(entry.get("pc_url", "")),
                      stamp(entry.get("published_at"), KST), stamp(entry.get("modified_at"), KST),
                      categories=entry.get("categories") or [])
        if item:
            result.append(item)
    if not result:
        raise ValueError("Notice API has no valid dated entries")
    return result


def fetch(source, config):
    url, kind = config
    request = Request(url, headers={"User-Agent": "Mozilla/5.0 (compatible; CryptoTrackerRSS/1.0)"})
    try:
        with urlopen(request, timeout=15) as response:
            raw = response.read(3_000_001)
        if len(raw) > 3_000_000:
            raise ValueError("Feed exceeds size limit")
        data = parse_notices(raw) if kind == "notice" else parse_rss(raw, source, kind)
        return source, data, ""
    except (OSError, ValueError, TypeError, AttributeError, ElementTree.ParseError) as error:
        return source, [], str(error)


def event_key(title):
    """Only group cross-language stories with a shared, identifiable subject."""
    title = title.casefold()
    if re.search(r"claude|클로드|anthropic|앤트로픽|앤스로픽", title) and re.search(TOPICS["보안"], title, re.I):
        return ""  # A shared technology or company does not identify an incident.
    if re.search(r"strategy|mstr|세일러|saylor|스트래티지|비트마인|bitmine", title) and re.search(r"매입|매수|acquir|purchas|buys?|buying", title):
        institution = "bitmine" if re.search(r"bitmine|비트마인", title) else "strategy"
        amounts = re.findall(r"(\d[\d,]*)\s*(?:btc|eth|비트코인|이더리움)\b", title)
        return f"{institution}-purchase-{amounts[0].replace(',', '')}" if amounts else ""
    return ""


def assign_events(items):
    recent = []
    for item in sorted(items, key=lambda item: (item["publishedAt"], item["id"])):
        if item["kind"] == "notice":
            item["eventId"] = item["id"]
            continue
        if item.get("eventId"):
            recent.append(item)
            continue
        key = event_key(item["title"])
        words = set(re.findall(r"[a-z0-9가-힣]{3,}", item["title"].lower()))
        for other in reversed(recent):
            if item["publishedAt"] - other["publishedAt"] > 48 * HOUR:
                break
            other_words = set(re.findall(r"[a-z0-9가-힣]{3,}", other["title"].lower()))
            shared = words & other_words
            if (key and key == event_key(other["title"])) or (len(shared) >= 4 and len(shared) / len(words | other_words) >= 0.76):
                item["eventId"] = other["eventId"]
                break
        item.setdefault("eventId", item["id"])
        recent.append(item)


def update(previous, results, now):
    statuses = dict(previous.get("sources", {}))
    items = {item["id"]: item for item in previous.get("items", [])}
    for source, found, error in results:
        last_success = statuses.get(source, {}).get("lastSuccessAt")
        if error:
            print(f"{source}: {error}", file=sys.stderr)
        statuses[source] = {"ok": not error, "attemptAt": now, "lastSuccessAt": last_success if error else now}
        for item in found:
            if item["publishedAt"] > now:
                continue
            old = items.get(item["id"])
            modified = old and item["kind"] == "notice" and item["modifiedAt"] > old["modifiedAt"]
            topic = item.get("topic", "")
            item["primaryClass"] = ("거래소 운영 공지" if item["kind"] == "notice" else
                                    "구조적 리스크" if topic == "보안" else
                                    "거시경제" if topic == "거시·규제" else
                                    "호재" if re.search(r"approval|승인|순유입", item["title"], re.I) else
                                    "악재" if re.search(r"outflow|순유출|손실", item["title"], re.I) else
                                    "중립" if topic != "시장" else "미분류")
            item["sourceRole"] = "공식 원문" if item["kind"] in ("primary","notice") else "언론 보도"
            item["occurredAt"] = old.get("occurredAt") if old else None
            if old:
                item.update({key: old[key] for key in ("firstSeenAt", "eventId") if key in old})
            item.setdefault("firstSeenAt", now)
            item["changedAt"] = now if modified else (old or {}).get("changedAt", now)
            items[item["id"]] = item
    failed_sources = {source for source, _, error in results if error}
    retained = [item for item in items.values()
                if item["source"] in failed_sources or max(item["publishedAt"], item["modifiedAt"]) >= now - 14 * DAY]
    assign_events(retained)
    return {"version": 1, "attemptAt": now, "sources": statuses,
            "items": sorted(retained, key=lambda item: (-item["changedAt"], -item["publishedAt"], item["id"]))}


def main():
    target = Path(sys.argv[1] if len(sys.argv) > 1 else "market_news.json")
    previous = json.loads(target.read_text()) if target.exists() else {}
    with ThreadPoolExecutor(max_workers=6) as executor:
        results = list(executor.map(lambda pair: fetch(*pair), SOURCES.items()))
    now = int(datetime.now(timezone.utc).timestamp() * 1000)
    snapshot = update(previous, results, now)
    temp = target.with_suffix(".tmp")
    temp.write_text(json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    temp.replace(target)
    print(f'{len(snapshot["items"])} entries from {sum(not error for _, _, error in results)}/{len(SOURCES)} available sources')


if __name__ == "__main__":
    main()
