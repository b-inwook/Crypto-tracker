const formatPlanMoney = value => value===0?'₩0':fmtKrw(value);
const emptyStrategyPlan = () => ({version:1, after:'keep', feeMode:'cash', events:[]});
const planForStrategy = () => state.portfolio.strategyPlan || emptyStrategyPlan();
const reviewLedger = {events:[], reviewedUntil:{}}; // Reviewed primary-source bulletins only.
function initStrategyPlan() {
  const form = document.getElementById('plan-form'), p = planForStrategy();
  const fields = document.getElementById('plan-fields');
  const goals=document.getElementById('plan-goals'), advanced=document.getElementById('plan-advanced');
  for (const group of [fields,goals,advanced]) group.replaceChildren();
  for (const [name,[label,max]] of Object.entries(QuantV3.fields)) {
    const el = document.createElement('label'), input = document.createElement('input');
    el.textContent = label;
    input.type='number'; input.name=name; input.step='any'; input.min='0';
    if (max!=null) input.max=String(max);
    if(name==='monthlyCap') input.placeholder='비워두면 월 투자금과 동일';
    input.value=p[name]??'';
    if (name==='btcPct' && p.btcPct==null) input.value=50;
    if (name==='monthlyCap' && p.capFollowsMonthly) input.value='';
    if (name==='spent' && p.spentMonth!==QuantV3.month(Date.now())) input.value='';
    el.append(input);
    const group=['cash','monthly','btcPct'].includes(name)?fields:['btcGoal','ethGoal'].includes(name)?goals:advanced;
    group.append(el);
  }
  const preview=()=>{
    const monthly=Number(form.elements.monthly.value), share=form.elements.btcPct.valueAsNumber;
    const cap=form.elements.monthlyCap.value===''?monthly:Number(form.elements.monthlyCap.value);
    const text=Number.isFinite(share) && share>=0 && share<=100?'BTC '+share+'% · ETH '+(100-share)+'%':'BTC 비율을 0~100 사이로 입력하세요';
    document.getElementById('plan-preview').textContent=text+(monthly>0?' · 월 한도 '+formatPlanMoney(cap):'');
  };
  form.oninput=preview; preview();
  form.elements.exitDate.value=p.exitDate||'';
  form.elements.after.value=p.after; form.elements.feeMode.value=p.feeMode;
}
function saveStrategyPlan(event) {
  event.preventDefault();
  const form = event.target;
  const p = {...planForStrategy(), after:form.elements.after.value, feeMode:form.elements.feeMode.value, exitDate:form.elements.exitDate.value, spentMonth:QuantV3.month(Date.now())};
  for (const k of Object.keys(QuantV3.fields)) {
    const val=form.elements[k].value;
    p[k]=val===''?null:Number(val);
  }
  p.capFollowsMonthly=p.monthlyCap===null;
  if(p.capFollowsMonthly) p.monthlyCap=p.monthly;
  if (!QuantV3.validPlan(p)) {showToast('입력 범위와 원 단위 금액·횟수를 확인하세요');return;}
  try {
    const latest=JSON.parse(localStorage.getItem(LS_KEYS.PORTFOLIO)||'null');
    if (latest?.version>2 || JSON.stringify(latest?.strategyPlan)!==JSON.stringify(state.portfolio.strategyPlan)) {
      showToast('다른 탭에서 설정이 변경되었습니다. 새로고침 후 저장하세요');return;
    }
    const next={...(latest||state.portfolio),strategyPlan:p};
    localStorage.setItem(LS_KEYS.PORTFOLIO,JSON.stringify(next)); state.portfolio=next;
    state.pinnedBrief={};
    state.briefingCache={BTC:null,ETH:null};
    try { localStorage.removeItem(LS_KEYS.BRIEFING_CACHE); } catch {}
    renderStrategy();showToast('투자 계획을 저장했습니다');
  } catch {showToast('저장할 수 없습니다. 기존 값은 보존됩니다');}
}
async function useDipBudget() {
  if (!navigator.locks) return showToast('이 브라우저는 중복 방지 기록을 지원하지 않습니다');
  const sym=state.asset;
  try {
    await navigator.locks.request('cp-dip-ledger',() => {
      const next=JSON.parse(localStorage.getItem(LS_KEYS.PORTFOLIO)||'null');
      if (!QuantV3.validPlan(next?.strategyPlan)) return showToast('먼저 현금 계획을 저장하세요');
      state.portfolio=next;
      const res=computeMultiHorizonStrategy(sym);
      if (!res?.allocation.extra) return showToast('사용 가능한 신규 급락 예산이 없습니다');
      const p=next.strategyPlan, a=res.allocation;
      const entry={id:a.id,sym,at:Date.now(),price:state.prices[sym].usd,ref:res.ref,amount:a.extra};
      const updated={...next,strategyPlan:{...p,cash:p.cash-a.extra,events:[...p.events,entry]}};
      localStorage.setItem(LS_KEYS.PORTFOLIO,JSON.stringify(updated));state.portfolio=updated;
      initStrategyPlan();renderStrategy();showToast('사용 기록과 현금 잔고를 갱신했습니다');
    });
  } catch {showToast('급락 예산 사용을 기록하지 못했습니다');}
}
function evaluateStrategy(sym, res) {
  const now=Date.now(), s=res.sources, btc=sym==='BTC', network=state.autoNetwork||{};
  // An already open tab may still use the previous HTML shell.
  s.etf ??= etfSummary(sym, now);
  const pf=computePortfolioSummary(sym), other=sym==='BTC'?'ETH':'BTC';
  const qty={[sym]:pf.totalQty,[other]:computePortfolioSummary(other).totalQty};
  const m=QuantV3.model(sym,Math.min(100,Math.round(res.long.factors.slice(0,2).reduce((n,f)=>n+f.score,0)*100/60)),s.etfM,network,now);
  res.long.score=m.score;
  res.long.tag='가용 지표 '+m.coverage+'%';
  res.long.tagCls=m.score>=75?'green':m.score>=55?'blue':m.score>=40?'gold':'red';
  res.long.factors=m.groups.map(([name,max,x])=>{
    const factor={name,max,help:'multi_horizon',score:x===null?null:Math.round(x*max/100),desc:x===null?'자료 미지원 또는 지연':'실험 모델 · 영역 가중 기여'};
    if (name==='ETF 일간 수급') Object.assign(factor,{help:'etf_flow',desc:etfFactorText(s.etf),pendingLabel:'점수 제외'});
    if (name==='거시 유동성') Object.assign(factor,{desc:reserveFactorText(state.instSource.fedReserves,now),pendingLabel:'참고 지표'});
    return factor;
  });
  const missingShort=[false,false,s.funding===null,s.kimp===null,!s.news?.shortCnt];
  const missingMid=[false,s.etfM===null,s.fearGreed===null,false];
  for (const [key,missing] of [['short',missingShort],['mid',missingMid]]) {
    const list=res[key].factors;
    missing.forEach((absent,i)=>{if(absent) list[i].score=null;});
    const denom=list.reduce((t,f)=>t+(f.score==null?0:f.max),0);
    res[key].score=Math.round(100*list.reduce((t,f)=>t+(f.score??0),0)/denom);
    res[key].tag='가용 지표 '+denom+'%';
    res[key].tagCls=res[key].score>=75?'green':res[key].score>=55?'blue':res[key].score>=40?'gold':'red';
  }
  res.total=Math.round(.30*res.short.score+.35*res.mid.score+.35*m.score);
  const risk=QuantV3.risk(sym,reviewLedger,now);
  const newsOk=Object.values(dashboard.data?.sources||{}).filter(x=>x.ok && isFresh(x.lastSuccessAt,7200000)).length;
  const sourceNames={btcMining:'BTC 채굴',btcValuation:'BTC MVRV',ethValuation:'ETH MVRV',ethActivity:'ETH 네트워크 활동',ethFees:'ETH 수수료',ethTvl:'ETH 예치 자산'};
  const networkStatus=Object.entries(network).filter(([k])=>k.startsWith(sym.toLowerCase())).map(([k,v])=>(sourceNames[k]||k)+' '+(v.status==='ok'?(isFresh(Date.parse(v.rows?.at(-1)?.day),3*86400000)?'정상':'지연'):v.rows?.length?'마지막 정상값':v.status==='unsupported'?'미지원':'API 오류'));
  const confidence=Math.max(0,Math.round(25+20*m.coverage/100+(s.kimp!==null && Math.abs(s.kimp)<20?10:0)+(s.funding!==null && Math.abs(s.funding)<2?8:0)+(s.oi!==null?7:0)+(s.etfM===null?0:15)+(newsOk>=2?10:0)+(s.fearGreed!==null?5:0)-(networkStatus.some(x=>x.includes('마지막'))?5:0)));
  const v=QuantV3.verdict(res.total,confidence,risk,s.etfM!==null,m.coverage);
  const bars=state.horizonsData[sym].k1d, last=bars[bars.length-1], plan=planForStrategy();
  const allocation=QuantV3.allocate(sym,plan,v,qty,{ref:last.c,refAt:last.end,price:state.prices[sym].usd,bars:state.horizonsData[sym].k1h},now);
  const parts=['short','mid','long'], weights=parts.map(k=>Math.max(1,res[k].score-35));
  const sum=weights.reduce((a,b)=>a+b,0);
  const amounts=weights.map(w=>Math.floor(allocation.total*w/sum));
  amounts[2]=allocation.total-amounts[0]-amounts[1];
  const pct=won=>plan.cash?Math.floor(won*10000/plan.cash)/100:0;
  Object.assign(res,{model:m,confidence,risk,verdict:v,allocation,amounts,ref:last.c,networkStatus,tier:v.tier,badgeCls:v.extra?'green':'gold',
    allocLabel:'최대 '+formatPlanMoney(allocation.total),headline:v.reasons.join(' · ')||'현금 한도 내 검토',
    action:allocation.reason?'신규 배정 0원 · '+allocation.reason:'정기 배정 '+formatPlanMoney(allocation.regular)+' · 급락 추가 '+formatPlanMoney(allocation.extra),
    deployTotal:pct(allocation.total),allocShort:pct(amounts[0]),allocMid:pct(amounts[1]),allocLong:pct(amounts[2]),allocCash:Math.round((100-pct(allocation.total))*100)/100});
  const tr=bars.slice(-15).slice(1).map((b,i)=>Math.max(b.h-b.l,Math.abs(b.h-bars[bars.length-15+i].c),Math.abs(b.l-bars[bars.length-15+i].c)));
  const atr=tr.reduce((a,b)=>a+b,0)/14/last.c;
  const spacing=Math.max(.001, Math.min(.10,atr)*.45);
  let previous=0;
  parts.forEach((k,i)=>{
    const t=res[k].targets;
    const dist=Math.min(.75,Math.max(Number(t.t1Pct)/100,previous+spacing));
    const deep=Math.min(.85,Math.max(Number(t.t2Pct)/100,dist+spacing));
    for (const [n,d] of [[1,dist],[2,deep]]) {
      t['t'+n+'Usd']=state.prices[sym].usd*(1-d); t['t'+n+'Krw']=state.prices[sym].krw*(1-d);t['t'+n+'Pct']=(d*100).toFixed(1);
    }
    t.advice='해당 시간축 한도 '+formatPlanMoney(amounts[i])+' · 체결 여부와 미래 저점은 미확정입니다.';
    previous=deep;
  });
  res.long.targets.multiplier=formatPlanMoney(allocation.regular);
  return res;
}
function strategyDailyAverages(sym) {
  const candles=state.horizonsData[sym].k1d;
  return Object.fromEntries([20,50,200].map(days=>[days,candles.length>=days
    ? candles.slice(-days).reduce((sum,bar)=>sum+bar.c,0)/days : null]));
}
function strategyDetails(sym,res) {
  const p=planForStrategy(), pf=computePortfolioSummary(sym), price=state.prices[sym].krw, goal=p[sym.toLowerCase()+'Goal'];
  const money=n=>n==null?'미확인':formatPlanMoney(n);
  const n=(x,d=2)=>x==null?'미확인':Number(x).toFixed(d);
  const a=res.allocation, lines=[];
  lines.push('장기 자료 가중치 '+res.model.coverage+'% · 전체 가능 범위 '+res.model.low+'~'+res.model.high+'점 · 초기 가중치, 장기 성과 미검증',
    '일봉 SMA20/50/200 (USDT) '+Object.values(strategyDailyAverages(sym)).map(value=>n(value)).join(' / '),
    '펀딩·OI는 Binance USDT 무기한 기준 · OI 7일 변화 '+n(res.sources.oiChg7d)+'%'+(sym==='ETH'?' · ETH 심리는 일봉 RSI 기반 추정값':''),
    '시장 자료 '+(res.networkStatus.join(' · ')||'미확인'));
  const network=state.autoNetwork||{};
  const series=sym==='BTC'?[['btcMining','HashRate']]:[['ethActivity','SplyCur'],['ethActivity','TxCnt'],['ethActivity','AdrActCnt'],['ethFees','FeeTotNtv'],['ethTvl','tvlUsd']];
  for (const [key,metric] of series) lines.push(({HashRate:'해시레이트',SplyCur:'공급량',TxCnt:'거래 건수',AdrActCnt:'활성 주소',FeeTotNtv:'네트워크 수수료',tvlUsd:'DeFi 예치 자산'})[metric]+' 변화 7일 / 30일 '+[7,30].map(d=>n(QuantV3.observation(network[key],metric,d,Date.now()))+'%').join(' / '));
  if (sym==='ETH') {
    const ratios=[7,30].map(days=>{
      const eth=state.horizonsData.ETH.k1d, btc=state.horizonsData.BTC.k1d;
      const a=eth.at(-1),b=btc.at(-1),oldA=eth.at(-1-days),oldB=btc.at(-1-days);
      if (!a||!b||!oldA||!oldB||a.end!==b.end||oldA.end!==oldB.end||a.end-oldA.end!==days*86400000) return '미확인';
      return n(100*((a.c/b.c)/(oldA.c/oldB.c)-1))+'%';
    });
    lines.push('ETH/BTC 24h / 확정 종가 7일 / 30일 상대 변화 '+[isFresh(state.ethBtc.at)?n(state.ethBtc.chg)+'%':'미확인',...ratios].join(' / '));
  }
  const funding=state.fundingHistory?.[sym], oi=res.sources.oiChg24h;
  if (funding?.at) lines.push('최근 확인 정산 '+new Date(funding.at).toISOString().slice(0,16)+' UTC'+(funding.intervalHours!=null?' · 간격 '+funding.intervalHours+'h':'')+(funding.change24h!=null?' · 펀딩 변화 24h '+n(funding.change24h,4)+'%p':'')+(isFresh(funding.at,86400000)&&funding.status==='ok'?'':' · 마지막 정상값'));
  if(oi!=null) lines.push('24h 가격 '+(state.prices[sym].chg>=0?'상승':'하락')+' / OI '+(oi>=0?'증가':'감소'));
  const etf=res.sources.etf;
  if (etf.flow !== null) {
    const windows=[[5,etf.sum5],[20,etf.sum20]].filter(([,v])=>v!==null);
    lines.push('ETF '+etf.date+' · 일간 '+n(etf.flow)+' 백만 USD · '+etf.status+
      windows.map(([days,v])=>' · '+days+'거래일 누적 '+n(v)+' 백만 USD').join(''));
  }
  for (const e of res.risk.events) lines.push(e.scope+' · '+e.stage+' · '+e.score+'점 · '+e.source);
  const orderLines=[];
  let cumulative=0, cost=pf.knownCostBasis, qty=pf.totalQty;
  for (const [i,k] of ['short','mid','long'].entries()) {
    for (const [j,part] of [Math.floor(res.amounts[i]/2),res.amounts[i]-Math.floor(res.amounts[i]/2)].entries()) {
      if (!part) continue;
      const limit=res[k].targets['t'+(j+1)+'Krw'];
      const outcome=QuantV3.simulate(pf,part,limit,price,p.fee||0,p.feeMode);
      cost+=part; qty+=outcome.added;cumulative+=part;
      orderLines.push(['단기','중기','장기'][i]+(j+1)+' '+money(limit)+' · '+money(part)+' → +'+n(outcome.added,8)+' / 총 '+n(outcome.qty,8)+' '+sym+' · 평단 '+money(outcome.avg)+' · 평단 감소 '+n(pf.unifiedAvgKrw && outcome.avg?(1-outcome.avg/pf.unifiedAvgKrw)*100:null)+'% · 손익 '+n(outcome.pnl)+'% · 회복 '+n(outcome.recover)+'% · 잔액 '+money(a.cash-part)+' · 목표 '+n(goal?outcome.qty/goal*100:null)+'%');
    }
  }
  if (cumulative) orderLines.push('모두 체결 시 '+n(qty,8)+' '+sym+' · 평단 '+money(pf.isComplete||!pf.totalQty?cost/qty:null)+' · 잔액 '+money(a.cash-cumulative));
  else orderLines.push(res.action);
  const targetLines=[],staking=[];
  const earning=p.earning, active=pf.upbitStaking.stakedQty+pf.bithumbStaking.stakedQty;
  const rate=p.apr==null?null:p.apr*(1-(p.stakeFee||0)/100)/100;
  const annual=rate!=null && earning!=null && earning<=active?rate*earning:null;
  if (sym==='ETH') {
    const queue=state.validatorQueue;
    if (queue?.history) {
      const days=Object.entries(queue.history).sort(([a],[b])=>a.localeCompare(b));
      const prev=days.at(-2);
      if (prev) staking.push(prev[0]+' 대비 대기량 변화 · 진입 '+n(queue.entryEth-prev[1].entryEth,0)+' ETH / 출금 '+n(queue.exitEth-prev[1].exitEth,0)+' ETH');
    }
    if (queue?.collectedAt) {
      const queueRates=[['networkApr','네트워크 APR'],['stakingPercent','네트워크 예치 비율']]
        .filter(([key])=>Number.isFinite(queue[key])).map(([key,label])=>{
          const at=queue[key+'At']||queue.collectedAt;
          return label+' '+n(queue[key])+'%'+(at!==queue.collectedAt?' ('+at.slice(0,10)+' 확인)':'');
        });
      staking.push(['Validator Queue 수집 '+queue.collectedAt.slice(0,16)+' UTC',
        queue.status==='ok' && isFresh(Date.parse(queue.collectedAt),2*86400000)?'수집 정상':'마지막 정상값',
        '네트워크 진입 '+n(queue.entryEth,0)+' ETH ('+queue.entryWait+') / 출금 '+n(queue.exitEth,0)+' ETH ('+queue.exitWait+')',...queueRates].join(' · '));
    }
    const split=p.entryPending!=null && p.entryPending<=pf.totalPendingQty;
    staking.push('보유 '+n(pf.totalQty,6)+' ETH · 예치 '+n(active,6)+' ETH · 대기 합계 '+n(pf.totalPendingQty,6)+' ETH'+(pf.totalQty?' · 스테이킹 비율 '+n(active/pf.totalQty*100)+'%':''));
    if (split) staking.push('신청 대기 '+n(p.entryPending,6)+' ETH · 언스테이킹 대기 '+n(pf.totalPendingQty-p.entryPending,6)+' ETH');
    if (p.exitDate) staking.push('거래소 예상 완료일 '+p.exitDate);
    if (rate!=null) {
      staking.push('사용자 가정 순 APR '+n(rate*100)+'% · 10/20/30 ETH 전량 예치 시 연 단리 '+[10,20,30].map(x=>n(x*rate,5)).join(' / ')+' ETH'+(rate>0?' · 연 1 ETH에 필요한 예치량 '+n(1/rate)+' ETH':''));
    }
    if (annual!=null) {
      staking.push('보상 발생 '+n(earning,6)+' ETH · 예상 월/연 단리 '+n(annual/12,6)+' / '+n(annual,6)+' ETH · 연 '+money(annual*price),
        '연 1회 재예치 가정 1/3/5/10년 총량 '+[1,3,5,10].map(y=>n(pf.totalQty+earning*(Math.pow(1+rate,y)-1),5)).join(' / ')+' ETH');
    } else staking.push('내 예상 보상은 세부 설정에서 보상 발생 수량과 가정 연 수익률을 입력하면 계산됩니다. 보상 발생 수량은 예치 수량 이하여야 합니다.');
    if (p.rewards!=null) staking.push('보유량에 포함된 누적 보상 '+n(p.rewards,6)+' ETH');
    if (p.principal!=null) staking.push('순투자 원금 '+money(p.principal)+(pf.totalQty?' · 경제적 평단 '+money(p.principal/pf.totalQty)+' · 세무 취득단가 별도':''));
  }
  if (goal>0) {
    const need=Math.max(0,goal-pf.totalQty);
    targetLines.push('목표 '+goal+' '+sym+' · 달성 '+n(pf.totalQty/goal*100)+'% · 필요 '+n(need,8)+' '+sym+' / 현재가 '+money(need*price));
    const monthly=Math.min(p.monthly||0,p.monthlyCap||0)*a.weight;
    if (!need) targetLines.push('목표 수량에 도달했습니다.');
    else if (!monthly && !a.extra && !(annual>0)) targetLines.push('예상 기간은 월 투자금과 이 자산의 배분 비율을 설정하면 계산됩니다.');
    else for (const scenario of [price*.7,price,price*1.3,price*1.5,p.custom].filter(x=>x>0)) {
      const perMonth=QuantV3.simulate(pf,monthly,scenario,scenario,p.fee||0,p.feeMode).added;
      const months=(q,remaining=need)=>remaining<=0?'달성':q>0?Math.ceil(remaining/q)+'개월':'계산 대기';
      let line=money(scenario)+' 유지 · 정기매수 '+months(perMonth);
      if(a.extra>0) line+=' / 급락 예산 1회 포함 '+months(perMonth,Math.max(0,need-QuantV3.simulate(pf,a.extra,scenario,scenario,p.fee||0,p.feeMode).added));
      if(sym==='ETH' && annual>0) line+=' / 보상 포함 '+months(perMonth+annual/12);
      targetLines.push(line);
    }
  } else targetLines.push('목표 보유량 미설정');
  return {lines,orderLines,targetLines,staking};
}
function renderV3(sym,res) {
  document.getElementById('v3-summary').textContent=res?'최종 '+res.tier+' · 데이터 신뢰도 '+res.confidence+'/100 · 구조적 위험 '+(res.risk.score??'미확인')+' · '+res.allocLabel+' · 목표 '+(planForStrategy()[sym.toLowerCase()+'Goal']>0?(100*computePortfolioSummary(sym).totalQty/planForStrategy()[sym.toLowerCase()+'Goal']).toFixed(1)+'%':'미설정'):'판정 대기 · 공통 현금 계획은 시세 없이 설정할 수 있습니다.';
  const detail=res?strategyDetails(sym,res):null;
  document.getElementById('v3-dip').disabled=!res?.allocation.extra;
  for (const key of ['lines','orderLines','targetLines','staking']) {
    const el=document.getElementById('v3-'+key);el.textContent=detail?.[key].join('\n')||'';
    el.parentElement.hidden=!detail?.[key].length;
  }
}
function actionGuideSnapshot(sym, strat, now) {
  const etf=strat.sources.etf, news=strat.sources.news || {}, a=strat.allocation;
  const cases=[];
  const add=(id, caution, next)=>cases.push({id,caution,next});
  if (strat.risk.critical || strat.risk.score>=80)
    add('critical','공식 확인된 중대 위험이 있어 신규 매수는 보류하세요.','공식 복구 공지와 위험 판정이 바뀌었는지 확인하세요.');
  if (etf?.flow>0 && etf.sum5<0)
    add('flow_reversal','하루 순유입에도 최근 5거래일 합계는 순유출입니다.','새 ETF 집계에서 5거래일 합계도 순유입으로 돌아서는지 보세요.');
  if (etf?.usable==null)
    add('flow_pending','ETF 최신 거래일 수급이 비어 있어 기관 매수세를 단정하기 어렵습니다.','다음 ETF 집계가 들어오면 추가매수 한도를 다시 확인하세요.');
  if (strat.short.score < strat.mid.score && strat.short.score<=55)
    add('weak_short','중기 점수가 높아도 단기 반등 신호는 약합니다.','다음 일봉 마감 후 단기 신호도 개선되는지 확인하세요.');
  if (strat.sources.oiChg24h<0 && state.prices[sym].chg<0)
    add('oi','가격과 미결제약정이 함께 줄었습니다. 바닥 신호로 보긴 이릅니다.','다음 하루 가격과 미결제약정이 함께 회복되는지 보세요.');
  if (strat.confidence<75 || strat.tier==='보류')
    add('inputs','판단 자료가 부족합니다. 예정한 주문을 늘리기 전에 수신 상태를 확인하세요.','시세와 수급 자료가 갱신되면 계획을 다시 계산하세요.');
  if (strat.risk.score===null)
    add('risk_unknown','공식 위험 점검이 끝나지 않아 안전 여부는 아직 판단하기 어렵습니다.','보안 이슈가 보이면 해당 네트워크의 공식 공지를 확인하세요.');
  if (!cases.length) add('budget','여러 지정가 주문이 같은 현금을 중복 사용하지 않게 하세요.','주문이 체결되면 잔액과 미체결 예약금을 갱신하세요.');

  let action;
  if (strat.tier==='보류') action='신규 주문은 보류하고 판정이 풀리는지 확인하세요.';
  else if (!a.total) action=a.reason || '새로 배정된 금액이 없어 이번 주문은 보류하세요.';
  else {
    const parts=[];
    if (a.regular) parts.push('정기매수 '+formatPlanMoney(a.regular));
    if (a.extra) parts.push('급락 매수 '+formatPlanMoney(a.extra));
    action=parts.join(', ')+' 한도 안에서만 검토하세요.'+(a.extra?'':' 급락 추가매수 배정은 없습니다.');
  }

  const feed=dashboard.data, seen=new Set();
  const articles=(feed?.items||[]).filter(it=>{
    const relevant=it.kind!=='notice' && (it.assets.includes(sym)||it.assets.includes('COMMON'));
    if (!relevant || it.publishedAt>now || now-it.publishedAt>86400000 || seen.has(it.eventId)) return false;
    seen.add(it.eventId);return true;
  }).sort((a,b)=>b.publishedAt-a.publishedAt).slice(0,12);
  const fresh=Object.values(feed?.sources||{}).some(s=>s.ok && s.lastSuccessAt<=now && now-s.lastSuccessAt<6*3600000);
  const enough=fresh && articles.length>=2 && new Set(articles.map(it=>it.source)).size>=2;
  const outlook=!enough?'unknown':news.shortFactor>=7?'up':news.shortFactor<=3?'down':'mixed';
  const aggregate={events:news.shortCnt||0,positive:news.bull24h||0,negative:news.bear24h||0,macro:news.macro24h||0,score:news.shortCnt?news.shortFactor:null};
  const signature=JSON.stringify([aggregate,outlook,cases.map(c=>c.id),articles.map(it=>[it.id,it.title])]);
  return {at:now,sym,action,cases,articles,aggregate,enough,outlook,signature};
}
function validGuideReading(snap, reading) {
  if (!reading || !snap.cases.some(c=>c.id===reading.caution) ||
      !['up','down','mixed','unknown'].includes(reading.outlook) || !Array.isArray(reading.evidence)) return false;
  if (reading.evidence.some(i=>!Number.isInteger(i)||i<0||i>=snap.articles.length)) return false;
  if (!snap.enough && reading.outlook!=='unknown') return false;
  if (['up','down'].includes(reading.outlook))
    return new Set(reading.evidence.map(i=>snap.articles[i].source)).size>=2;
  return true;
}
function actionGuideLines(snap, reading) {
  const focus=snap.cases[0].id==='critical'?snap.cases[0]:snap.cases.find(c=>c.id===reading?.caution)||snap.cases[0];
  const outlook=reading?.outlook||snap.outlook;
  const mixed=snap.aggregate.positive && snap.aggregate.negative
    ?'호재와 악재가 섞여 단기 방향은 불분명합니다.':'최근 보도에서 단기 방향을 가를 신호가 약합니다.';
  const opinion={up:'최근 보도는 단기 상승 쪽에 무게를 싣습니다.',down:'최근 보도는 단기 하락 압력이 더 크다는 쪽입니다.',
    mixed,unknown:'최근 보도만으로는 단기 등락을 판단할 근거가 부족합니다.'}[outlook];
  const topics=new Set(['보안','ETF·수급','거시·규제','네트워크·스테이킹','기관·인물']);
  const topic=reading?.evidence.map(i=>snap.articles[i].topic).find(t=>topics.has(t));
  return [['뉴스 의견',topic && ['up','down'].includes(outlook)?topic+' 보도를 보면 '+opinion.replace('최근 보도는 ',''):opinion],
    ['지금 할 일',snap.action],['조심할 점',focus.caution],['다음 확인',focus.next]];
}
function captureBriefing(sym,strat,at) {
  const r=buildLocalQuantBriefing(sym,strat), d=strategyDetails(sym,strat);
  const strip=s=>s.replace(/<[^>]+>/g,'');
  const sections=[
    {title:'시장 및 수급',lines:r.marketBullets.map(strip)},
    {title:'시계열 분석',lines:r.quantBullets.map(strip)},
    {title:'구조적 위험·데이터 신뢰도',lines:['데이터 신뢰도 '+strat.confidence+'점 · '+(strat.verdict.reasons.join(' · ')||'등급 제한 없음'),...d.lines]},
    {title:'개인화 행동',lines:[strat.action,...r.portfolioBullets.map(strip),...(strat.allocation.total?d.orderLines:[]),...d.targetLines]},
    ...(sym==='ETH'?[{title:'ETH 스테이킹',lines:d.staking}]:[]),
    {title:'무효화 조건',lines:r.risks.map(strip)}
  ];
  const publicChoices=sections.map(sec=>({title:sec.title,lines:sec.lines.map(line=>line.replace(/[-+₩$]?[\d][\d,.]*/g,'[수치]'))}));
  const snapshot={at,sym,sections,publicChoices,prices:{...state.prices,[sym]:{...state.prices[sym],kimp:strat.sources.kimp}},fx:state.usdtKrw,
    rsi:[state.rsi1d[sym],state.rsi4h[sym]],mayer:state.mayer[sym],strat,portfolio:r.pf,
    indicators:{sma:strategyDailyAverages(sym),funding:state.fundingHistory?.[sym],network:state.autoNetwork,fedReserves:state.instSource.fedReserves,etf:strat.sources.etf,sentiment:strat.sources.fearGreed},
    fxAt:state.fxAt,portfolioOther:computePortfolioSummary(sym==='ETH'?'BTC':'ETH'),quoteTimes:state.quoteTimes,headlines:(dashboard.data?.items||[]).filter(it=>isFresh(it.publishedAt,7*86400000) && (it.assets.includes(sym)||it.assets.includes('COMMON'))).slice(0,5).map(it=>({source:it.source,title:it.title.slice(0,240)}))};
  return QuantV3.freeze(JSON.parse(JSON.stringify(snapshot)));
}
function reserveFactorText(series, now) {
  if (!series || !Number.isFinite(series.millionUsd) || !/^\d{4}-\d{2}-\d{2}$/.test(series.day)) return '연준 은행 준비금(WRESBAL) 주간 자료 수신 대기 · 점수 제외';
  const parts=[series.day+' 주간 평균 · 미국 은행 준비금 '+(series.millionUsd/1e6).toFixed(3)+'조 달러'];
  if (series.priorMillionUsd>0) {
    const change=(series.millionUsd/series.priorMillionUsd-1)*100;
    parts.push('4주 변화 '+(change>0?'+':'')+change.toFixed(2)+'%');
  }
  parts.push(series.status!=='ok' || now-Date.parse(series.day)>14*86400000?'마지막 확인값 (FRED)':'FRED WRESBAL');
  parts.push('점수 기준 미검증 · 배점 제외');
  return parts.join(' · ');
}
function etfFactorText(etf) {
  if (!etf || etf.flow===null) return etf?.status || '거래일별 수급 수신 대기';
  const direction=etf.flow>0?'순유입':etf.flow<0?'순유출':'순유입·순유출 균형';
  const value=Math.abs(etf.flow).toLocaleString('ko-KR',{maximumFractionDigits:1});
  const parts=[etf.date+' 미국 거래일',direction+' '+value+'백만 달러',etf.status];
  if (etf.usable===null && etf.latest && etf.latest!==etf.date) parts.push(etf.latest+' 집계 대기');
  return parts.join(' · ');
}
function etfSummary(sym, now=Date.now()) {
  const key=sym.toLowerCase(), src=state.instSource||{}, cal=state.usCalendar;
  const day=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
  const sessions=cal && day>=cal.from && day<=cal.through ? cal.sessions : [];
  const closed=sessions.filter(x=>x.close<=now);
  const latest=closed.at(-1)?.day;
  const holiday=sessions.length>0 && !sessions.some(x=>x.day===day);
  const values=src.etfStatus==='verified'?{...src.etfHistory?.[key]}:{};
  const dated=src[key+'EtfDate'] || src.etfDate;
  const amount=src[key+'EtfFlowM'];
  if (src.etfStatus==='verified' && dated && Number.isFinite(amount)) values[dated]=amount;
  const check=src.etfChecks?.[key];
  for (const day of check?.disputed || []) delete values[day];
  const item=[...closed].reverse().find(x=>Number.isFinite(values[x.day]));
  const dates=item?closed.filter(x=>x.day<=item.day).reverse():[];
  // A calendar outage affects scoring, but a previously verified dated amount is still displayable.
  const date=item?.day || (!sessions.length ? Object.keys(values).filter(d=>/^\d{4}-\d{2}-\d{2}$/.test(d) && d<day && Number.isFinite(values[d])).sort().at(-1) : null);
  const flow=date?values[date]:null;
  const sum=n=>dates.length>=n && dates.slice(0,n).every(x=>Number.isFinite(values[x.day]))?dates.slice(0,n).reduce((v,x)=>v+values[x.day],0):null;
  let streak=0;
  if (flow!==null && flow!==0) for (const date of dates) {
    if (Math.sign(values[date.day])!==Math.sign(flow)) break;
    streak++;
  }
  const status=check?.disputed?.includes(latest)?'최근 거래일 출처 불일치 · 점수 제외':check?.status==='error'?'수집 실패'+(flow===null?'':' · 마지막 확인값'):flow===null?(state.instFetchFailed?'자료 파일 갱신 실패':'검증된 일별 수급 미제공 · 점수 제외'):!sessions.length?'거래일 달력 확인 대기':date!==latest?'마지막 확인값':check?.status==='pending'?'재확인 대기 · 점수 제외':holiday?'휴장 · 직전 거래일':'출처 대조 · 잠정';
  return {flow,usable:item && item.day===latest && (!check || check.status==='ok')?flow:null,date,latest,holiday,status,sum5:sum(5),sum20:sum(20),streak};
}
