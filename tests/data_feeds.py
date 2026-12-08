"""Regression checks for the two published JSON collectors. No network required."""
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from unittest import TestCase, main

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from etf_flows import collect_etf
from fed_reserves import update_reserves
from collect_news import DAY, update


class FeedTests(TestCase):
    def test_weekly_reserves_and_failed_refresh(self):
        data = {}
        now = datetime(2026, 1, 10, tzinfo=timezone.utc)
        weekly = 'observation_date,WRESBAL\n2025-12-10,100\n2026-01-07,102\n2026-01-14,200\n'
        update_reserves(data, lambda _: weekly, now)
        series = data['fedReserves']
        self.assertEqual((series['day'], series['priorMillionUsd']), ('2026-01-07', 100))
        update_reserves(data, lambda _: 'invalid', now)
        self.assertEqual((series['status'], series['millionUsd']), ('error', 102))

    def test_etf_dates_partial_rows_disagreement_and_outage(self):
        now = datetime(2026, 12, 8, 12, tzinfo=timezone.utc)
        dates = ['2026-12-04','2026-12-07','2026-12-08']
        data = {'usCalendar': {'sessions': [
            {'day': day, 'close': int(datetime.fromisoformat(day+'T21:00:00+00:00').timestamp()*1000)}
            for day in dates]}}
        def source(url):
            if url.endswith('.csv'):
                return 'Date,A,B,Total\n04 Dec 2026,2,2,4\n07 Dec 2026,0,0,0\n08 Dec 2026,,,0\n'
            asset = url.split('/')[-1].split('.')[0]
            return json.dumps({'unit':'USD','source':'CryptoETF.today','asset':asset,
                               'rows':{day:{'netFlowUsd':flow} for day,flow in zip(dates,[4000000,0,0])}})
        collect_etf(data, source, now)
        self.assertEqual(data['ethEtfFlowM'], 0)
        self.assertEqual(data['btcEtfDate'], dates[1])
        self.assertNotIn(dates[2], data['etfHistory']['btc'])
        def partial(url):
            if url.endswith('etf_btc.csv'):
                raise OSError('offline')
            return source(url).replace('07 Dec 2026,0,0,0', '07 Dec 2026,3,1,4')
        collect_etf(data, partial, now)
        self.assertEqual((data['btcEtfFlowM'],data['etfChecks']['btc']['status']),(0,'error'))
        self.assertEqual(data['ethEtfDate'],dates[0])
        self.assertEqual(data['etfChecks']['eth']['disputed'],[dates[1]])
        self.assertIsNone(data['etfDate'])
        collect_etf(data,source,now)
        self.assertEqual(data['etfChecks']['eth']['disputed'],[])
        self.assertEqual(data['ethEtfDate'],dates[1])

    def test_news_outage_keeps_original_dates_and_expires_after_recovery(self):
        now = 20*DAY
        old = {'id':'a','source':'test','publishedAt':DAY,'modifiedAt':DAY,'changedAt':DAY,
               'title':'one','eventId':'a','kind':'media'}
        snapshot = {'items':[old],'sources':{'test':{'lastSuccessAt':DAY}}}
        lost = update(snapshot,[('test', [], 'offline')],now)
        self.assertEqual(lost['items'],[old])
        self.assertEqual(lost['sources']['test']['lastSuccessAt'],DAY)
        self.assertEqual(update(lost,[('test', [], '')],now+1)['items'],[])


if __name__ == '__main__':
    main()
