const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname,'..',name),'utf8');
const context = vm.createContext({URL,Intl});
const run = code => vm.runInContext(code, context);
run(read('quant-v3.js'));
const engine = run('QuantV3');
const now = Date.UTC(2026,0,15,18);
const plan = {version:1,feeMode:'cash',after:'keep',cash:1000000,btcPct:50,monthly:200000,monthlyCap:300000,events:[]};
assert(engine.validPlan(plan));
const qty = {BTC:0,ETH:0}, market={price:90,ref:100,refAt:now-1000,bars:[]};
const allocate = (sym,p,v) => engine.allocate(sym,p,v,qty,market,now);
const action={pct:18,extra:true};
const combined=allocate('BTC',plan,action).total+allocate('ETH',plan,action).total;
assert.equal(combined,180000);
assert.equal(plan.cash-combined,820000);
assert.equal(allocate('BTC',{...plan,reserved:1000000},action).total,0);
const dropPlan={...plan,monthly:0,dip:80000,count:2,drop:5,rearm:4};
const dip=allocate('BTC',dropPlan,action);
assert.equal(dip.extra,80000);
const event={id:dip.id,sym:'BTC',at:now-500,price:90,amount:dip.extra};
assert.equal(allocate('BTC',{...dropPlan,events:[event]},action).extra,0);
const evidence={id:'fixture',scope:'protocol',stage:'confirmed damage',sym:'BTC',source:'https://bitcoincore.org/',reviewed:true,verifiedAt:now-1000,expiresAt:now+1000,severity:95};
const risk=events=>engine.risk('BTC',{events},now);
assert(risk([evidence]).critical);
assert.equal(engine.verdict(97,97,risk([evidence]),true,100).pct,0);
assert.equal(risk([{...evidence,scope:'defi'}]).critical,false);
assert.equal(risk([{...evidence,stage:'research'}]).score,null);
assert.equal(risk([evidence,{...evidence,stage:'resolved',verifiedAt:now-1}]).critical,false);
assert.equal(engine.verdict(97,90,{score:0},false,100).tier,'B');
const model=engine.model('BTC',90,null,{},now);
assert.equal(model.coverage,25);assert.equal(model.groups[2][2],null);
for(const mode of ['cash','coin']){
 const result=engine.simulate({totalQty:1,isComplete:true,knownCostBasis:120},101,100,100,1,mode);
 assert.equal(result.avg,221/result.qty);
}
assert.equal(engine.observation({rows:[{day:'2020-01-01',x:4}]},'x',0,now),null);
const app=read('index.html').split('<script>')[1].split('(async function initApp()')[0];
for (const [key,data,sym,qty,avg] of [
 ['cp_positions_v4',{BTC:{avg:123,qty:.25}},'BTC',.25,178350],
 ['cp_positions_v5',{BTC:{avgKrw:12345,qty:.25}},'BTC',.25,12345],
 ['cp_portfolio_v6',{version:1,ETH:{staking:{stakedQty:2,pendingQty:.5,avgKrw:2500}}},'ETH',2.5,2500],
 ['cp_portfolio_v6',{version:2,strategyPlan:plan,ETH:{bithumbStaking:{stakedQty:1,pendingQty:.3,avgKrw:3500}}},'ETH',1.3,3500]
]){
 const mem=new Map([[key,JSON.stringify(data)]]);
 const ctx=vm.createContext({URL,Intl,localStorage:{getItem:k=>mem.get(k),setItem:(k,v)=>mem.set(k,v)},window:{confirm:()=>true,addEventListener(){}},document:{addEventListener(){},getElementById:()=>({})},sym});
 const evaluate=s=>vm.runInContext(s,ctx);
 for (const src of [read('quant-v3.js'),read('strategy-v3.js'),app]) evaluate(src);
 for (const f of ['loadGeminiSettings','initStrategyPlan','syncPositionInputs','renderDashboardAssets','renderDashboardNews','renderPositionPnL','runDcaSimulation','renderStrategy','drawProChart','showToast']) evaluate(f+'=()=>{}');
 evaluate('loadSavedSettings()');
 const summary=evaluate('computePortfolioSummary(sym)');
 assert.equal(summary.totalQty,qty);assert.equal(summary.unifiedAvgKrw,avg);
 evaluate('const back=buildPortfolioExportPayload();state.portfolio[sym]=createEmptyPortfolioBucket(sym);applyImportedJsonString(JSON.stringify(back))');
 const restored=JSON.parse(mem.get('cp_portfolio_v6'));
 assert.deepEqual(restored[sym],JSON.parse(evaluate('JSON.stringify(back.portfolio[sym])')));
 if (data.strategyPlan) assert.deepEqual(restored.strategyPlan,plan);
 const before=mem.get('cp_portfolio_v6');
 evaluate('applyImportedJsonString(JSON.stringify({...back,schemaVersion:99}))');
 assert.equal(mem.get('cp_portfolio_v6'),before);
 assert(!evaluate('JSON.stringify(back)').includes('api_key'));
}
console.log('PASS allocation, event replay, evidence gates, coverage, fees, stale data and four legacy storage/backup formats');

assert.equal(engine.verdict(72,67,{score:null},false,60).priceTier,'A');
assert.equal(engine.verdict(72,67,{score:null},false,60).tier,'B');
assert.match(allocate('BTC',{...plan,cash:null},action).reason,/현금/);
assert.match(allocate('BTC',{...plan,reserved:plan.cash},action).reason,/예약금/);
assert.match(allocate('ETH',{...plan,btcPct:100},action).reason,/배분 비율/);
assert.equal(allocate('BTC',plan,action).reason,'');


// The score gate can close before the next daily total is published.
{
 const ctx=vm.createContext({Intl,state:{instSource:{etfStatus:'verified',btcEtfDate:'2026-01-05',btcEtfFlowM:0},
   usCalendar:{from:'2026-01-01',through:'2026-01-08',sessions:[
     {day:'2026-01-05',close:Date.parse('2026-01-05T21:00Z')},{day:'2026-01-06',close:Date.parse('2026-01-06T21:00Z')}]}}});
 const run=s=>vm.runInContext(s,ctx);
 run(read('strategy-v3.js'));
 assert.equal(run("etfSummary('BTC',Date.parse('2026-01-06T20:00Z')).usable"),0);
 const pending=run("etfSummary('BTC',Date.parse('2026-01-06T22:00Z'))");
 assert.equal(pending.usable,null);
 assert.equal(pending.flow,0);
 ctx.etf=pending;
 assert.match(run('etfFactorText(etf)'),/2026-01-05 미국 거래일.*0백만 달러.*2026-01-06 집계 대기/);
 run('state.usCalendar=null');
 assert.equal(run("etfSummary('BTC',Date.parse('2026-01-06T22:00Z')).flow"),0);
}

{
 const ctx=vm.createContext({});
 vm.runInContext(read('strategy-v3.js'),ctx);
 const snap={enough:true,action:'정기매수 한도를 확인하세요.',aggregate:{positive:3,negative:2},outlook:'mixed',
  articles:[{source:'A',topic:'ETF·수급'},{source:'B',topic:'거시·규제'}],
  cases:[{id:'flow_pending',caution:'수급 집계 대기',next:'집계 후 재확인'}]};
 const reading={outlook:'up',evidence:[0,1],caution:'flow_pending'};
 const valid=(s,r)=>ctx.validGuideReading(s,r);
 assert(valid(snap,reading));
 assert(!valid(snap,{...reading,evidence:[0,0]}));
 assert(!valid(snap,{...reading,evidence:[0,20]}));
 assert(!valid({...snap,enough:false},reading));
 assert(!valid(snap,{...reading,caution:'buy'}));
 for (const outlook of ['up','down','mixed','unknown']) {
   const lines=ctx.actionGuideLines(snap,{...reading,outlook});
   assert.equal(lines.length,4);
   assert.deepEqual(Array.from(lines,row=>row[0]),['뉴스 의견','지금 할 일','조심할 점','다음 확인']);
   assert.equal(lines[1][1],snap.action);
 }
 assert.match(ctx.actionGuideLines(snap,null)[0][1],/불분명/);
}
