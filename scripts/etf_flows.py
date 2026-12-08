"""Cross-check published US spot ETF totals. Amounts in the tracker are USD millions."""
import csv
import io
import json
from datetime import datetime
from math import isfinite

BASE = "https://raw.githubusercontent.com"
NOTE = "Farside 및 CryptoETF.today 공개 자료 대조 · 백만 USD · 잠정 집계"


def number(raw):
    return type(raw) in (int, float) and isfinite(raw)


def compare_rows(asset, csv_text, reference, sessions):
    if reference.get('asset') != asset or reference.get('unit') != 'USD' or reference.get('source') != 'CryptoETF.today':
        raise ValueError('unexpected comparison dataset')
    rows = csv.DictReader(io.StringIO(csv_text))
    if not rows.fieldnames or rows.fieldnames[0] != 'Date' or rows.fieldnames[-1] != 'Total' or len(rows.fieldnames) < 4:
        raise ValueError('unexpected ETF columns')
    matching, disputed = {}, set()
    for row in rows:
        try:
            day = datetime.strptime(row['Date'], '%d %b %Y').date().isoformat()
        except (ValueError, TypeError):
            continue
        if day not in sessions:
            continue
        components = [row[key] for key in rows.fieldnames[1:-1]]
        reported = [float(value) for value in components if value not in ('', None)]
        # Sources can publish blank or partial fund rows and a placeholder total of zero.
        if not reported or not row['Total'] or not all(isfinite(x) for x in reported):
            continue
        total = float(row['Total'])
        other = reference['rows'].get(day, {}).get('netFlowUsd')
        if not number(other) or not isfinite(total):
            continue
        if total == 0 and len(reported) != len(components):
            continue
        # Per-fund figures round to 0.1M. Compare the two totals within 0.2M.
        if (abs(sum(reported)-total) > .05*(len(reported)+1) or
                abs(total-other/1e6) > .200001 or (total > 0)-(total < 0) != (other > 0)-(other < 0)):
            disputed.add(day)
            continue
        matching[day] = total
    return matching, disputed


def collect_etf(data, get_raw, now):
    sessions = {s['day'] for s in data.get('usCalendar', {}).get('sessions', [])
                if s['close'] <= now.timestamp()*1000}
    checks = data.setdefault('etfChecks', {})
    history = data.setdefault('etfHistory', {})
    for asset in ('BTC', 'ETH'):
        key = asset.lower()
        sources = [f'{BASE}/haturatu/crypto-etf-flow/main/etf_{key}.csv',
                   f'{BASE}/bsw4271-creator/crypto-etf-data/main/data/flows/{asset}.json']
        check = checks.setdefault(key, {})
        check.update(attemptAt=now.isoformat(), sources=sources)
        saved = history.setdefault(key, {})
        prev_day, prev_flow = data.get(key+'EtfDate') or data.get('etfDate'), data.get(key+'EtfFlowM')
        if data.get('etfStatus') == 'verified' and prev_day and number(prev_flow):
            saved.setdefault(prev_day, prev_flow)
        try:
            if not sessions:
                raise ValueError('no completed exchange sessions')
            matches, disputed = compare_rows(asset, get_raw(sources[0]), json.loads(get_raw(sources[1])), sessions)
            if not matches and not disputed:
                raise ValueError('no comparable daily totals')
            saved.update(matches)
            held = (set(check.get('disputed', [])) | disputed) - matches.keys()
            check.update(disputed=sorted(held & sessions), status='ok' if max(sessions) in matches else 'pending')
        except (OSError, ValueError, TypeError, KeyError, AttributeError) as error:
            check['status'] = 'error'
            print(asset, 'ETF:', type(error).__name__, str(error)[:120])
        history[key] = dict(sorted(saved.items())[-90:])
        eligible = [day for day in history[key] if day not in check.get('disputed', [])]
        last = max(eligible, default=None)
        data[key+'EtfDate'] = last
        data[key+'EtfFlowM'] = history[key].get(last)
    btc_date, eth_date = data['btcEtfDate'], data['ethEtfDate']
    data.update(etfDate=btc_date if btc_date == eth_date else None,
                etfStatus='verified' if btc_date or eth_date else 'unavailable', etfNote=NOTE)
