// Deterministic browser calculations. No credentials, storage or network access.
const QuantV3 = (() => {
  const DAY = 86400000;
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  const finite = n => typeof n === 'number' && Number.isFinite(n);
  const positive = n => finite(n) && n > 0;
  const fields = {
    cash:['투자에 쓸 현금 (원)'], reserved:['기존 미체결 예약금 (원)'],
    reservePct:['최소 현금 (%)',100], monthly:['매달 투자할 금액 (원)'],
    monthlyCap:['월 최대 투자금 (원)'], spent:['이번 달 이미 집행한 정기매수 (원)'],
    btcPct:['비트코인에 나눌 비율 (%)',100], btcGoal:['BTC 목표 수량'],
    ethGoal:['ETH 목표 수량'], dip:['급락 추가 예산 (원)'], drop:['전일 종가 대비 급락 (%)',100],
    count:['월 급락 최대 횟수'], rearm:['마지막 사용가 대비 재활성화 상승률 (%)',100],
    fee:['가정 매수 수수료 (%)',10], apr:['가정 스테이킹 연 APR (%)',100],
    stakeFee:['보상 수수료 (%)',100], rewards:['총 보유량에 이미 포함된 누적 ETH 보상'],
    principal:['ETH 순투자 원금 (원)'], earning:['실제 보상 발생 ETH 수량'], entryPending:['대기 합계 중 신청 대기 ETH'],
    custom:['목표 시뮬레이션 가격 (선택 자산, 원)']
  };
  function validPlan(plan) {
    return plan?.version === 1 && Object.keys(fields).every(k =>
      plan[k] == null || (finite(plan[k]) && plan[k] >= 0 && plan[k] <= (fields[k][1] ?? Number.MAX_SAFE_INTEGER))) &&
      ['count','cash','reserved','monthly','monthlyCap','spent','dip'].every(k => plan[k] == null || Number.isSafeInteger(plan[k])) &&
      (plan.exitDate==null || plan.exitDate==='' || /^\d{4}-\d{2}-\d{2}$/.test(plan.exitDate)) &&
      ['keep','redirect','stop'].includes(plan.after) && ['cash','coin'].includes(plan.feeMode) &&
      Array.isArray(plan.events) && plan.events.every(e => ['BTC','ETH'].includes(e?.sym) && positive(e.at) && positive(e.price) && positive(e.amount) && typeof e.id === 'string');
  }
  function observation(series, key, days, now) {
    const rows = series?.rows || [];
    const last = rows[rows.length-1];
    if (!last || !positive(last[key])) return null;
    const stamp = Date.parse(last.day);
    if (!Number.isFinite(stamp) || stamp > now || now-stamp > 3*DAY) return null;
    if (!days) return last[key];
    const prev = rows.find(row => Date.parse(row.day) === stamp-days*DAY);
    return positive(prev?.[key]) ? (last[key]/prev[key]-1)*100 : null;
  }
  function model(sym, technical, etf, network, now) {
    const btc = sym === 'BTC';
    const mvrv = observation(network?.[btc?'btcValuation':'ethValuation'],'CapMVRVCur',0,now);
    const trend = (series,key,days) => observation(network?.[series],key,days,now);
    const supply = trend('ethActivity','SplyCur',30);
    const tx = trend('ethActivity','TxCnt',30), addresses = trend('ethActivity','AdrActCnt',30);
    const hash = trend('btcMining','HashRate',30);
    const groups = [
      ['기술 가격',btc?25:20,technical],
      ['온체인 MVRV',btc?25:15,mvrv === null?null:clamp(100-32*mvrv,0,100)],
      ['ETF 일간 수급',btc?20:15,etf === null?null:50+35*Math.tanh(etf/(btc?250:80))],
      ['거시 유동성',btc?20:10,null]
    ];
    if (btc) groups.push(['채굴 해시레이트',10,hash === null?null:clamp(50+hash,0,100)]);
    else groups.push(['공급 변화',20,supply === null?null:clamp(50-25*supply,0,100)],
      ['네트워크 활동',20,tx === null || addresses === null?null:clamp(50+(tx+addresses)/2,0,100)]);
    const coverage = groups.reduce((s,[,w,x])=>s+(x===null?0:w),0);
    const contribution = groups.reduce((s,[,w,x])=>s+(x??0)*w/100,0);
    return {groups,coverage,score:coverage?Math.round(contribution*100/coverage):null,
      low:Math.floor(contribution),high:Math.ceil(contribution+100-coverage)};
  }
  // This ledger is populated only through reviewed releases with primary evidence.
  // Absence of a reviewed bulletin is unknown coverage.
  function risk(sym, ledger, now) {
    const base=sym==='BTC'?['bitcoincore.org','bitcoin.org']:['ethereum.org','blog.ethereum.org'];
    const sources={
      protocol:base, signature:base, validator:['ethereum.org','blog.ethereum.org'],
      exchange:['upbit.com','www.upbit.com','feed.bithumb.com','www.binance.com'],
      bridge:[], l2:[], defi:[], institution:['www.sec.gov','www.strategy.com'],
      regulatory:['www.sec.gov','www.cftc.gov'], liquidity:['www.federalreserve.gov']
    };
    const stages={claim:0,opinion:0,research:0,warning:.45,validated:.7,exploited:.9,
      'confirmed damage':1,'network outage':1,mitigation:.75,patched:.25,resolved:0};
    const current=new Map();
    for(const e of ledger?.events||[]) {
      if(e.sym!==sym || !e.id || e.reviewed!==true || !(e.verifiedAt>0 && e.verifiedAt<=now) ||
         !Object.hasOwn(stages,e.stage) || !Object.hasOwn(sources,e.scope) ||
         !finite(e.severity) || e.severity<0 || e.severity>100) continue;
      let url;
      try {url=new URL(e.source);} catch {continue;}
      // For application-specific incidents the reviewed ledger declares the project's official host.
      const hosts=sources[e.scope].length?sources[e.scope]:ledger.officialProjects?.[e.project]||[];
      if(url.protocol!=='https:' || !hosts.includes(url.hostname)) continue;
      if(!current.has(e.id)||current.get(e.id).verifiedAt<e.verifiedAt) current.set(e.id,e);
    }
    const active=[...current.values()].filter(e=>e.expiresAt>now && stages[e.stage]>0);
    const points=e=>Math.round(e.severity*stages[e.stage]);
    const critical=active.some(e=>['protocol','signature'].includes(e.scope) &&
      ['exploited','confirmed damage','network outage'].includes(e.stage) && points(e)>=80);
    const audited=ledger?.reviewedUntil?.[sym]>now;
    return {score:active.length?Math.max(...active.map(points)):audited?0:null,critical,
      events:active.map(e=>({scope:e.scope,stage:e.stage,source:e.source,score:points(e)}))};
  }

  function verdict(total, confidence, risk, hasEtf, coverage) {
    const tier = total>=90?'SS':total>=80?'S':total>=67?'A':total>=50?'B':total>=36?'C':'D';
    const reasons=[];
    if (!hasEtf) reasons.push('ETF 일별 수급 미확인');
    if (confidence<75) reasons.push('데이터 신뢰도 주의');
    if (coverage<75) reasons.push('장기 모델 자료 부족');
    if (risk.score===null) reasons.push('구조적 위험 검토 자료 미확인');
    if (risk.score>=40) reasons.push('구조적 위험 주의');
    if (risk.critical || risk.score>=80 || confidence<40) return {priceTier:tier,tier:'보류',pct:0,extra:false,reasons:[...reasons,'중대 위험 또는 데이터 불충분']};
    const grade = reasons.length && ['SS','S','A'].includes(tier)?'B':tier;
    return {priceTier:tier,tier:grade,pct:({SS:35,S:25,A:18,B:10,C:0,D:0})[grade],extra:!reasons.length && total>=67,reasons};
  }
  const month = at => new Date(at+9*3600000).toISOString().slice(0,7);
  function allocate(sym, plan, v, qty, market, now) {
    const events = plan.events.filter(e => month(e.at)===month(now));
    const used = events.reduce((s,e)=>s+e.amount,0);
    const spent = plan.spentMonth===month(now)?plan.spent||0:0;
    const cash = plan.cash||0;
    const available = Math.max(0,cash-(plan.reserved||0)-cash*(plan.reservePct||0)/100);
    const budget = Math.max(0,Math.min(available,cash*v.pct/100,(plan.monthlyCap||0)-spent-used));
    let weight = plan.btcPct==null?0:(sym==='BTC'?plan.btcPct:100-plan.btcPct)/100;
    const achieved = k => positive(plan[k.toLowerCase()+'Goal']) && qty[k]>=plan[k.toLowerCase()+'Goal'];
    if (plan.after!=='keep' && achieved(sym)) weight=0;
    else if (plan.after==='redirect' && achieved(sym==='BTC'?'ETH':'BTC') && plan.btcPct!=null) weight=1;
    const event = [...plan.events].reverse().find(e=>e.sym===sym);
    const dropped = positive(market.ref) && positive(plan.drop) && market.price <= market.ref*(1-plan.drop/100);
    const rearmed = !event || (positive(plan.rearm) && market.bars.some(b=>b.t>event.at && b.c>=event.price*(1+plan.rearm/100)));
    const id = sym+'-'+market.refAt;
    const ready = v.extra && dropped && rearmed && !plan.events.some(e=>e.id===id) && events.length<(plan.count||0);
    const regular = Math.floor(Math.min(budget,Math.max(0,(plan.monthly||0)-spent))*weight);
    const extra = ready?Math.floor(Math.min(Math.max(0,(plan.dip||0)),Math.max(0,budget*weight-regular))):0;
    let reason='';
    if (!regular && !extra) {
      const missing=[];
      if (plan.cash==null) missing.push('투자에 쓸 현금');
      if (plan.monthly==null && !plan.dip) missing.push('매달 투자할 금액');
      if (plan.btcPct==null) missing.push('BTC 배분 비율');
      if (plan.monthlyCap==null) missing.push('월 한도');
      if (missing.length) reason='내 투자 계획에서 '+missing.join(' · ')+' 설정 필요';
      else if (!cash) reason='투자에 쓸 현금이 0원입니다';
      else if (!available) reason='예약금과 최소 보유 현금을 제외하면 가용 현금이 없습니다';
      else if (plan.monthlyCap<=spent+used) reason='이번 달 투자 한도를 모두 사용했습니다';
      else if (!weight) reason='목표 또는 배분 설정에 따라 이 자산의 배분 비율이 0%입니다';
      else if (!v.pct) reason='현재 전략 판정으로 신규 배정을 보류합니다';
      else if ((plan.monthly||0)<=spent) reason='남은 정기 예산이 없고 급락 예산도 배정되지 않았습니다';
      else reason='계산된 배정액이 1원 미만입니다';
    }
    return {id,regular,extra,total:regular+extra,weight,budget,cash,ready,reason};
  }
  function simulate(pf,amount,price,mark,fee,feeMode) {
    const rate = fee/100;
    const principal = feeMode==='coin'?amount:amount/(1+rate);
    const added = principal/price*(feeMode==='coin'?1-rate:1);
    const qty = pf.totalQty+added;
    const avg = qty && (!pf.totalQty || pf.isComplete)?(pf.knownCostBasis+amount)/qty:null;
    return {added,qty,avg,pnl:avg?100*(mark/avg-1):null,recover:avg?Math.max(0,100*(avg/mark-1)):null};
  }
  function freeze(value) {
    if (value && typeof value==='object' && !Object.isFrozen(value)) {
      Object.values(value).forEach(freeze); Object.freeze(value);
    }
    return value;
  }
  return {fields,validPlan,observation,model,risk,verdict,allocate,simulate,freeze,month};
})();
