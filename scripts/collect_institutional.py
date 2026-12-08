import json, re, urllib.request
from etf_flows import collect_etf
from fed_reserves import update_reserves
from html import unescape
from datetime import datetime, timezone, timedelta

HEADERS = {'User-Agent': 'CryptoPulsePro/3.4 (contact@github.com)'}

def get_json(url):
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read().decode('utf-8'))

def get_raw(url):
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=15) as r:
        return r.read().decode('utf-8', errors='ignore')

def parse_aggregate_btc(txt, data, fdate, url):
    # Distinguish this week's purchase from the aggregate holdings columns.
    aggregate = re.search(
        r'Aggregate BTC Holdings Aggregate Purchase Price \(in billions\)(?: \(\d+\))? '
        r'Average Purchase Price(?: \(\d+\))? [\d,]+ \$ [\d,.]+ \$ [\d,]+ '
        r'([\d,]+) \$ ([\d.]+) \$ ([\d,]+)', txt, re.I)
    if aggregate:
        qty, billions, avg = (float(value.replace(',', '')) for value in aggregate.groups())
        if qty>0 and avg>0 and abs(qty*avg/1e9-billions)<0.02:
            for key, value in [('mstrBtc', int(qty)), ('mstrAvgCost', avg)]:
                data[key] = value
                data.setdefault('fieldSources', {})[key] = {'date': fdate, 'url': url}

with open('inst_data.json', encoding='utf-8') as file:
    data = json.load(file)

# 1. Strategy (CIK: 0001050446) 최신 8-K 파싱
try:
    sub = get_json('https://data.sec.gov/submissions/CIK0001050446.json')
    recent = sub['filings']['recent']
    for i, form in enumerate(recent['form']):
        if form == '8-K':
            acc = recent['accessionNumber'][i].replace('-', '')
            doc = recent['primaryDocument'][i]
            fdate = recent['filingDate'][i]
            url = f"https://www.sec.gov/Archives/edgar/data/1050446/{acc}/{doc}"
            data.setdefault('latestFilings', {})['mstr'] = {'date': fdate, 'url': url}
            txt = re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', get_raw(url)))
            txt = ' '.join(unescape(txt).split())
            parse_aggregate_btc(txt, data, fdate, url)
            m_btc = re.search(r'(?:aggregate\s+bitcoin\s+holdings|held\s+an\s+aggregate\s+of)\s*([\d,]{6,9})\s*bitcoin', txt, re.I)
            if m_btc:
                val = int(m_btc.group(1).replace(',', ''))
                if 500000 < val < 2000000:
                    data['mstrBtc'] = val
                    data.setdefault('fieldSources', {})['mstrBtc'] = {'date': fdate, 'url': url}
            m_cost = re.search(r'(?:aggregate|total)\s+(?:bitcoin|btc)\s+holdings[^.]{0,360}?average\s+purchase\s+price\s+of\s+(?:approximately\s+)?\$([\d,]+)', txt, re.I)
            if m_cost:
                cval = int(m_cost.group(1).replace(',', ''))
                if 30000 < cval < 200000:
                    data['mstrAvgCost'] = cval
                    data.setdefault('fieldSources', {})['mstrAvgCost'] = {'date': fdate, 'url': url}
            m_cash = re.search(r'USD\s+Reserve\s+(?:was|of)\s+\$(\d+\.\d+)\s*billion', txt, re.I)
            if m_cash:
                data['mstrCashB'] = float(m_cash.group(1))
                data.setdefault('fieldSources', {})['mstrCashB'] = {'date': fdate, 'url': url}
            break
except Exception as e:
    print("MSTR parse warning:", e)

# 2. Bitmine Immersion (CIK: 0001829311) 최신 8-K 파싱
try:
    sub_b = get_json('https://data.sec.gov/submissions/CIK0001829311.json')
    recent_b = sub_b['filings']['recent']
    for i, form in enumerate(recent_b['form']):
        if form == '8-K':
            acc = recent_b['accessionNumber'][i].replace('-', '')
            doc = recent_b['primaryDocument'][i]
            fdate = recent_b['filingDate'][i]
            url = f"https://www.sec.gov/Archives/edgar/data/1829311/{acc}/{doc}"
            data.setdefault('latestFilings', {})['bmnr'] = {'date': fdate, 'url': url}
            raw = get_raw(url)
            exhibit = re.search(r'''href=["'](ex99[-_]?0?1\.htm[l]?)["']''', raw, re.I)
            if exhibit:
                url = url.rsplit('/',1)[0] + '/' + exhibit[1]
                raw = get_raw(url)
            txt = ' '.join(unescape(re.sub(r'<[^>]+>', ' ', raw)).split())
            m_eth_exact = re.search(r'(?:crypto holdings are comprised of|total ETH holdings|ETH holdings (?:of|reached))\s*[: ]*([\d,]{7,10})\s*ETH', txt, re.I)
            if m_eth_exact:
                eval_num = int(m_eth_exact.group(1).replace(',', ''))
                if 4000000 < eval_num < 15000000:
                    data['bmnrEth'] = eval_num
                    data.setdefault('fieldSources', {})['bmnrEth'] = {'date': fdate, 'url': url}
            break
except Exception as e:
    print("BMNR parse warning:", e)


# Keep source observation dates on failed refreshes. Never advance a value's date
# from the collector clock or derive daily ETF amounts from news headlines.
from math import isfinite
from pathlib import Path

def merge_series(previous, incoming):
    rows = {row['day']: row for row in previous}
    rows.update({row['day']: row for row in incoming})
    return [rows[day] for day in sorted(rows)[-32:]]


observations = data.setdefault('network', {})
series = {
    'btcMining': ('btc', ['HashRate']),
    'ethFees': ('eth', ['FeeTotNtv']),
    'ethActivity': ('eth', ['AdrActCnt', 'TxCnt', 'SplyCur']),
    'btcValuation': ('btc', ['CapMVRVCur']),
    'ethValuation': ('eth', ['CapMVRVCur']),
}
for key, (asset, metrics) in series.items():
    url = ('https://community-api.coinmetrics.io/v4/timeseries/asset-metrics'
           f'?assets={asset}&metrics={",".join(metrics)}&page_size=32&paging_from=end')
    observation = observations.setdefault(key, {})
    try:
        rows = sorted(get_json(url)['data'], key=lambda row: row['time'])
        parsed = []
        for row in rows:
            values = {m: float(row[m]) for m in metrics}
            if row['asset'] != asset or not all(isfinite(v) and v > 0 for v in values.values()):
                raise ValueError('invalid observation')
            parsed.append(dict(day=row['time'][:10], **values))
        if len(parsed) < 2:
            raise ValueError('incomplete series')
        observation.update(rows=merge_series(observation.get('rows', []), parsed), source=url, status='ok')
    except Exception as error:
        observation['status'] = 'unsupported' if getattr(error, 'code', None) in (401, 403) else 'error'
        print(key, observation['status'])

tvl = observations.setdefault('ethTvl', {})
try:
    tvl_url = 'https://api.llama.fi/v2/historicalChainTvl/Ethereum'
    rows = sorted(get_json(tvl_url), key=lambda row: row['date'])[-32:]
    values = {datetime.fromtimestamp(row['date'], timezone.utc).date().isoformat(): row['tvl']
              for row in rows if isfinite(row['tvl']) and row['tvl']>0}
    if len(values)<30:
        raise ValueError('incomplete TVL history')
    tvl.update(source=tvl_url, status='ok', rows=merge_series(tvl.get('rows', []), [{'day': day, 'tvlUsd': value} for day, value in values.items()]))
except Exception as error:
    tvl['status']='error'
    print('TVL:', type(error).__name__)

# XNYS includes US holidays, extraordinary closures and early close times.
try:
    import exchange_calendars as xc
    cal = xc.get_calendar('XNYS')
    today = datetime.now(timezone.utc).date()
    start, end = today - timedelta(days=75), today + timedelta(days=14)
    sessions = cal.schedule.loc[str(start):str(end), 'close']
    data['usCalendar'] = {'from': str(start), 'through': str(end), 'sessions': [
        {'day': session.date().isoformat(), 'close': int(closed.timestamp()*1000)}
        for session, closed in sessions.items()]}
except Exception as error:
    print('US calendar:', type(error).__name__)

queue = data.setdefault('validatorQueue', {})
try:
    url = 'https://www.validatorqueue.com/'
    page = unescape(re.sub(r'<[^>]*>', ' ', get_raw(url)))
    page = ' '.join(page.split())
    values = {}
    for side in ('Entry', 'Exit'):
        match = re.search(side + r' Queue ETH: ([\d,]+) Wait: (.{1,65}?) (?:Sweep Delay|Churn:)', page)
        if not match:
            raise ValueError(side + ' queue unavailable')
        values[side.lower()+'Eth'] = int(match[1].replace(',', ''))
        if not re.fullmatch(r'[\d,. a-zA-Z<>]+', match[2]):
            raise ValueError('unknown wait format')
        values[side.lower()+'Wait'] = match[2]
    apr = re.search(r'APR: ([\d.]+)%', page)
    stake = re.search(r'Staked ETH: [\d.,]+[MK]? \(([\d.]+)%\)', page)
    at = datetime.now(timezone.utc)
    for key, match in [('stakingPercent', stake), ('networkApr', apr)]:
        if match and 0 <= float(match[1]) <= 100:
            values[key] = float(match[1])
            values[key+'At'] = at.isoformat()
        elif queue.get(key) is not None:
            values[key] = queue[key]
            values[key+'At'] = queue.get(key+'At') or queue.get('collectedAt')
    history = queue.get('history', {})
    history[at.date().isoformat()] = values
    queue.update(values, history=dict(sorted(history.items())[-35:]), source=url,
                 collectedAt=at.isoformat(), status='ok')
except Exception as error:
    queue['status'] = 'error'
    print('validator queue:', error)

# Actual settlement history supplies observed intervals, including changes.
for asset in ('BTC', 'ETH'):
    source = f'https://fapi.binance.com/fapi/v1/fundingRate?symbol={asset}USDT&limit=40'
    obs = data.setdefault('fundingHistory', {}).setdefault(asset, {})
    try:
        rows = sorted(get_json(source), key=lambda row: row['fundingTime'])
        recent = rows[-1]
        cutoff = recent['fundingTime'] - 86400000
        base = next((row for row in reversed(rows[:-1]) if abs(row['fundingTime']-cutoff)<60000), None)
        if len(rows)<2 or not all(row['symbol']==asset+'USDT' for row in rows):
            raise ValueError('incomplete funding history')
        rate = float(recent['fundingRate'])*100
        obs.update(at=recent['fundingTime'], percent=rate,
                   intervalHours=round((recent['fundingTime']-rows[-2]['fundingTime'])/3600000, 2),
                   change24h=rate-float(base['fundingRate'])*100 if base else None,
                   status='ok', source=source)
    except Exception as error:
        obs['status'] = 'error'
        print(asset, 'funding history:', type(error).__name__)

update_reserves(data, get_raw, datetime.now(timezone.utc))
collect_etf(data, get_raw, datetime.now(timezone.utc))
data['updatedAt'] = datetime.now(timezone.utc).isoformat()
target = Path('inst_data.json')
temp = target.with_suffix('.tmp')
temp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
temp.replace(target)
