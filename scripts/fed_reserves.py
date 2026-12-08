import csv
import io
from datetime import date, timedelta
from math import isfinite


SOURCE = 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=WRESBAL'


def update_reserves(data, fetch, now):
    series = data.setdefault('fedReserves', {})
    try:
        reader = csv.DictReader(io.StringIO(fetch(SOURCE).lstrip('\ufeff')))
        if reader.fieldnames != ['observation_date', 'WRESBAL']:
            raise ValueError('unexpected WRESBAL columns')
        rows = {}
        for row in reader:
            day = date.fromisoformat(row['observation_date'])
            if day > now.date() or row['WRESBAL'] in ('', '.'):
                continue
            value = float(row['WRESBAL'])
            if not isfinite(value) or value <= 0:
                raise ValueError('invalid WRESBAL amount')
            rows[day] = value
        last = max(rows)
        if series.get('day', '') > last.isoformat():
            raise ValueError('older release')
        base = last - timedelta(weeks=4)
        series.update(day=last.isoformat(), millionUsd=rows[last], priorDay=base.isoformat(),
                      priorMillionUsd=rows.get(base), source=SOURCE, status='ok')
    except (OSError, ValueError, KeyError, TypeError) as error:
        series['status'] = 'error'
        print('WRESBAL:', type(error).__name__, str(error)[:120])
