const formatPlanMoney = value => value===0?'₩0':fmtKrw(value);
const emptyStrategyPlan = () => ({version:1, after:'keep', feeMode:'cash', events:[]});
const planForStrategy = () => state.portfolio.strategyPlan || emptyStrategyPlan();
const reviewLedger = {events:[], reviewedUntil:{}}; // Reviewed primary-source bulletins only.
function initStrategyPlan() {
  const form = document.getElementById('plan-form'), p = planForStrategy();
  const fields = document.getElementById('plan-fields');
  fields.replaceChildren();
  for (const [name,[label,max]] of Object.entries(QuantV3.fields)) {
    const el = document.createElement('label'), input = document.createElement('input');
    el.textContent = label;
    input.type='number'; input.name=name; input.step='any'; input.min='0';
    if (max!=null) input.max=String(max);
    input.value = name==='spent' && p.spentMonth!==QuantV3.month(Date.now())?'':(p[name]??''); el.append(input); fields.append(el);
  }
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
  if (!QuantV3.validPlan(p)) {showToast('입력 범위와 원 단위 금액·횟수를 확인하세요');return;}
  try {
    const latest=JSON.parse(localStorage.getItem(LS_KEYS.PORTFOLIO)||'null');
    if (latest?.version>2 || JSON.stringify(latest?.strategyPlan)!==JSON.stringify(state.portfolio.strategyPlan)) {
      showToast('다른 탭에서 설정이 변경되었습니다. 새로고침 후 저장하세요');return;
    }
    const next={...(latest||state.portfolio),strategyPlan:p};
    localStorage.setItem(LS_KEYS.PORTFOLIO,JSON.stringify(next)); state.portfolio=next;
    renderStrategy();showToast('공통 현금 계획을 저장했습니다');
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
  const pf=computePortfolioSummary(sym), other=sym==='BTC'?'ETH':'BTC';
  const qty={[sym]:pf.totalQty,[other]:computePortfolioSummary(other).totalQty};
  const m=QuantV3.model(sym,Math.min(100,Math.round(res.long.factors.slice(0,2).reduce((n,f)=>n+f.score,0)*100/60)),s.etfM,network,now);
  res.long.score=m.score;
  res.long.tag='가용 지표 기준';
  res.long.factors=m.groups.map(([name,max,x])=>({name,max,help:'multi_horizon',score:x===null?null:Math.round(x*max/100),desc:x===null?'자료 미지원 또는 지연':'실험 모델 · 영역 가중 기여'}));
  const missingShort=[false,false,s.funding===null,s.kimp===null,!s.news?.shortCnt];
  const missingMid=[false,s.etfM===null,s.fearGreed===null,false];
  for (const [key,missing] of [['short',missingShort],['mid',missingMid]]) {
    const list=res[key].factors;
    missing.forEach((absent,i)=>{if(absent) list[i].score=null;});
    const denom=list.reduce((t,f)=>t+(f.score==null?0:f.max),0);
    res[key].score=Math.round(100*list.reduce((t,f)=>t+(f.score??0),0)/denom);
    res[key].tag='가용 지표 '+denom+'%';
  }
  res.total=Math.round(.30*res.short.score+.35*res.mid.score+.35*m.score);
  const risk=QuantV3.risk(sym,reviewLedger,now);
  const newsOk=Object.values(dashboard.data?.sources||{}).filter(x=>x.ok && isFresh(x.lastSuccessAt,7200000)).length;
  const networkStatus=Object.entries(network).filter(([k])=>k.startsWith(sym.toLowerCase())).map(([k,v])=>k+' '+(v.status==='ok'?(isFresh(Date.parse(v.rows?.at(-1)?.day),3*86400000)?'정상':'지연'):v.rows?.length?'마지막 정상값':v.status==='unsupported'?'미지원':'API 오류'));
  const confidence=Math.max(0,Math.round(25+20*m.coverage/100+(s.kimp!==null && Math.abs(s.kimp)<20?10:0)+(s.funding!==null && Math.abs(s.funding)<2?8:0)+(s.oi!==null?7:0)+(s.etfM===null?0:state.inst.isManual?7:15)+(newsOk>=2?10:0)+(s.fearGreed!==null?5:0)-(networkStatus.some(x=>x.includes('마지막'))?5:0)));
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
    action:'정기 예산 '+formatPlanMoney(allocation.regular)+' · 급락 추가 '+formatPlanMoney(allocation.extra)+' · 신규 사고, 시세 지연 또는 예약금 변경 시 재계산',
    deployTotal:pct(allocation.total),allocShort:pct(amounts[0]),allocMid:pct(amounts[1]),allocLong:pct(amounts[2]),allocCash:Math.round((100-pct(allocation.total))*100)/100});
  const tr=bars.slice(-15).slice(1).map((b,i)=>Math.max(b.h-b.l,Math.abs(b.h-bars[bars.length-15+i].c),Math.abs(b.l-bars[bars.length-15+i].c)));
  const atr=tr.reduce((a,b)=>a+b,0)/14/last.c;
  let previous=0;
  parts.forEach((k,i)=>{
    const t=res[k].targets;
    const dist=Math.min(.75,Math.max(Number(t.t1Pct)/100,previous+Math.min(.10,atr)*.45));
    const deep=Math.min(.85,Math.max(Number(t.t2Pct)/100,dist+Math.min(.10,atr)*.45));
    for (const [n,d] of [[1,dist],[2,deep]]) {
      t['t'+n+'Usd']=state.prices[sym].usd*(1-d); t['t'+n+'Krw']=state.prices[sym].krw*(1-d);t['t'+n+'Pct']=(d*100).toFixed(1);
    }
    t.advice='해당 시간축 한도 '+formatPlanMoney(amounts[i])+' · 체결 여부와 미래 저점은 미확정입니다.';
    previous=dist;
  });
  res.long.targets.multiplier='정기 예산 '+formatPlanMoney(allocation.regular);
  return res;
}
function strategyDetails(sym,res) {
  const p=planForStrategy(), pf=computePortfolioSummary(sym), price=state.prices[sym].krw, goal=p[sym.toLowerCase()+'Goal'];
  const money=n=>n==null?'미확인':formatPlanMoney(n);
  const n=(x,d=2)=>x==null?'미확인':Number(x).toFixed(d);
  const a=res.allocation, lines=[];
  lines.push('장기 자료 가중치 '+res.model.coverage+'% · 전체 가능 범위 '+res.model.low+'~'+res.model.high+'점 · 초기 가중치, 장기 성과 미검증',
    '일봉 SMA20/50/200 (USDT) '+[20,50,200].map(days=>n(state.horizonsData[sym].k1d.slice(-days).reduce((sum,b)=>sum+b.c,0)/days)).join(' / '),
    '펀딩·OI는 Binance USDT 무기한 기준 · OI 7일 변화 '+n(res.sources.oiChg7d)+'% · ETH 심리 지표는 자체 RSI Proxy',
    '시장 자료 '+(res.networkStatus.join(' · ')||'미확인'));
  const network=state.autoNetwork||{};
  const series=sym==='BTC'?[['btcMining','HashRate']]:[['ethActivity','SplyCur'],['ethActivity','TxCnt'],['ethActivity','AdrActCnt'],['ethFees','FeeTotNtv'],['ethTvl','tvlUsd']];
  for (const [key,metric] of series) lines.push(metric+' 변화 7일 / 30일 '+[7,30].map(d=>n(QuantV3.observation(network[key],metric,d,Date.now()))+'%').join(' / '));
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
  if (funding?.at) lines.push('최근 확인 정산 '+new Date(funding.at).toISOString().slice(0,16)+' UTC · 간격 '+funding.intervalHours+'h · 펀딩 변화 24h '+n(funding.change24h,4)+'%p'+(isFresh(funding.at,86400000)&&funding.status==='ok'?'':' · 마지막 정상값'));
  if(oi!=null) lines.push('24h 가격 '+(state.prices[sym].chg>=0?'상승':'하락')+' / OI '+(oi>=0?'증가':'감소')+' · 현물 매도량과 청산 규모는 미확인');
  const etf=etfSummary(sym);
  lines.push('ETF '+etf.status+' · 거래일 '+(etf.date||'미확인')+' · 5/20거래일 누적 '+n(etf.sum5)+' / '+n(etf.sum20)+' 백만 달러 · 연속 동일 방향 '+(etf.flow==null?'미확인':etf.streak+'거래일 이상')+' · '+(etf.manual?'사용자 입력, 확정 여부 미확인':'자동 수급 미지원'));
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
  else orderLines.push('신규 배정 0원 · 공통 현금, 월 한도, 배분 비율 및 판단 제한 확인');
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
    if (queue?.collectedAt) staking.push('Validator Queue 수집 '+queue.collectedAt.slice(0,16)+' UTC · '+(queue.status==='ok' && isFresh(Date.parse(queue.collectedAt),2*86400000)?'수집 정상':'마지막 정상값')+' · 네트워크 진입 '+n(queue.entryEth,0)+' ETH ('+queue.entryWait+') / 출금 '+n(queue.exitEth,0)+' ETH ('+queue.exitWait+') · 네트워크 APR '+n(queue.networkApr)+'% · 네트워크 예치 비율 '+n(queue.stakingPercent)+'%');
    const split=p.entryPending!=null && p.entryPending<=pf.totalPendingQty;
    staking.push('신청 대기 '+n(split?p.entryPending:null,6)+' ETH · 언스테이킹 대기 '+n(split?pf.totalPendingQty-p.entryPending:null,6)+' ETH · 거래소 예상 완료일 '+(p.exitDate||'미입력'));
    staking.push('보유 '+n(pf.totalQty,6)+' ETH · 예치 '+n(active,6)+' · 대기 합계 '+n(pf.totalPendingQty,6)+' · 스테이킹 비율 '+n(pf.totalQty?active/pf.totalQty*100:null)+'%',
      '사용자 가정 순 APR '+n(rate==null?null:rate*100)+'% · 보상 발생 '+n(earning,6)+' ETH · 월/연 단리 '+n(annual==null?null:annual/12,6)+' / '+n(annual,6)+' ETH · 연 '+money(annual==null?null:annual*price),
      '10/20/30 ETH 전량 예치 연 단리 '+[10,20,30].map(x=>n(rate==null?null:x*rate,5)).join(' / ')+' ETH · 연 1 ETH에 필요한 예치량 '+n(rate>0?1/rate:null),
      '연 1회 재예치 가정 1/3/5/10년 총량 '+[1,3,5,10].map(y=>n(annual==null?null:pf.totalQty+earning*(Math.pow(1+rate,y)-1),5)).join(' / '),
      '순투자 원금 '+money(p.principal)+' · 포함된 보상 '+n(p.rewards,6)+' ETH · 경제적 평단 '+money(p.principal!=null && pf.totalQty?p.principal/pf.totalQty:null)+' · 세무 취득단가 별도',
      '가정 APR과 네트워크 수익률은 계정 실제 지급 내역과 다를 수 있습니다');
  }
  if (goal>0) {
    const need=Math.max(0,goal-pf.totalQty);
    targetLines.push('목표 '+goal+' '+sym+' · 달성 '+n(pf.totalQty/goal*100)+'% · 필요 '+n(need,8)+' '+sym+' / 현재가 '+money(need*price));
    for (const scenario of [price*.7,price,price*1.3,price*1.5,p.custom].filter(x=>x>0)) {
      const monthly=Math.min(p.monthly||0,p.monthlyCap||0)*a.weight;
      const perMonth=QuantV3.simulate(pf,monthly,scenario,scenario,p.fee||0,p.feeMode).added;
      const months=(q,remaining=need)=>remaining<=0?'0':q>0?String(Math.ceil(remaining/q)):'산출 보류';
      targetLines.push(money(scenario)+' 유지 가정 · 정기 '+months(perMonth)+'개월 / 이번 급락 1회 '+months(perMonth,Math.max(0,need-QuantV3.simulate(pf,a.extra,scenario,scenario,p.fee||0,p.feeMode).added))+'개월'+(sym==='ETH'?' / 보상 포함 '+(annual==null?'미확인':months(perMonth+annual/12)+'개월'):''));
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
function captureBriefing(sym,strat,at) {
  const r=buildLocalQuantBriefing(sym,strat), d=strategyDetails(sym,strat);
  const strip=s=>s.replace(/<[^>]+>/g,'');
  const sections=[
    {title:'시장 및 수급',lines:r.marketBullets.map(strip)},
    {title:'시계열 분석',lines:r.quantBullets.map(strip)},
    {title:'구조적 위험·데이터 신뢰도',lines:[...d.lines,...strat.verdict.reasons]},
    {title:'개인화 행동',lines:[strat.action,...r.portfolioBullets.map(strip),...d.orderLines,...d.targetLines]},
    ...(sym==='ETH'?[{title:'ETH 스테이킹',lines:d.staking}]:[]),
    {title:'무효화 조건',lines:[...r.risks.map(strip),'시세 지연·공식 사고·포트폴리오 변경 시 다시 계산합니다.']}
  ];
  const publicChoices=sections.map(sec=>({title:sec.title,lines:sec.lines.map(line=>line.replace(/[-+₩$]?[\d][\d,.]*/g,'[수치]'))}));
  const snapshot={at,sym,sections,publicChoices,prices:{...state.prices,[sym]:{...state.prices[sym],kimp:strat.sources.kimp}},fx:state.usdtKrw,
    rsi:[state.rsi1d[sym],state.rsi4h[sym]],mayer:state.mayer[sym],strat,portfolio:r.pf,
    indicators:{sma:Object.fromEntries([20,50,200].map(days=>[days,state.horizonsData[sym].k1d.slice(-days).reduce((sum,b)=>sum+b.c,0)/days])),funding:state.fundingHistory?.[sym],network:state.autoNetwork,etf:etfSummary(sym),sentiment:strat.sources.fearGreed},
    fxAt:state.fxAt,portfolioOther:computePortfolioSummary(sym==='ETH'?'BTC':'ETH'),quoteTimes:state.quoteTimes,headlines:(dashboard.data?.items||[]).filter(it=>it.assets.includes(sym)||it.assets.includes('COMMON')).slice(0,5).map(it=>({source:it.source,title:it.title.slice(0,240)}))};
  return QuantV3.freeze(JSON.parse(JSON.stringify(snapshot)));
}
function etfSummary(sym, now=Date.now()) {
  const key=sym.toLowerCase(), src=state.instSource||{}, cal=state.usCalendar;
  const day=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
  const sessions=cal && day>=cal.from && day<=cal.through ? cal.sessions : [];
  const closed=sessions.filter(x=>x.close<=now);
  const latest=closed.at(-1)?.day;
  const holiday=sessions.length>0 && !sessions.some(x=>x.day===day);
  const values={...(src.etfHistory?.[key]||{})};
  const dated=src[key+'EtfDate'] || (!state.inst.isManual && src.etfDate);
  const amount=src[key+'EtfFlowM'];
  if ((state.inst.isManual||src.etfStatus==='verified') && dated && Number.isFinite(amount)) values[dated]=amount;
  const item=[...closed].reverse().find(x=>Number.isFinite(values[x.day]));
  const dates=item?closed.filter(x=>x.day<=item.day).reverse():[];
  const flow=dates.length?values[item.day]:null;
  const sum=n=>dates.length>=n && dates.slice(0,n).every(x=>Number.isFinite(values[x.day]))?dates.slice(0,n).reduce((v,x)=>v+values[x.day],0):null;
  let streak=0;
  if (flow!==null && flow!==0) for (const date of dates) {
    if (Math.sign(values[date.day])!==Math.sign(flow)) break;
    streak++;
  }
  const status=flow===null?(state.instFetchFailed?'API 오류':state.inst.isManual?'데이터 미확인':'자동 일별 자료 미지원'):item.day!==latest?'마지막 정상값 · 지연':holiday?'휴장 · 직전 거래일':'정상';
  return {flow,usable:item && item.day===latest?flow:null,date:item?.day,holiday,status,sum5:sum(5),sum20:sum(20),streak,manual:state.inst.isManual};
}
