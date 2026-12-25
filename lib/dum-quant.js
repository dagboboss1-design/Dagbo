'use strict';

const TF_MS = { '1':60000, '5':300000, '15':900000, '30':1800000, '60':3600000, '240':14400000, '1day':86400000, '1week':604800000 };

function number(value) { const n=Number(value); return Number.isFinite(n)?n:null; }
function normalizeCandles(rows) {
  if (!Array.isArray(rows) || rows.length < 80) throw new Error('At least 80 candles are required for Quant analysis.');
  const out=rows.map(row=>{
    const raw=String(row.datetime||row.date||row.time||'');
    const time=Date.parse(raw.includes('T')?raw:raw.replace(' ','T')+'Z');
    const open=number(row.open), high=number(row.high), low=number(row.low), close=number(row.close), volume=number(row.volume);
    if(!Number.isFinite(time)||![open,high,low,close].every(Number.isFinite)||open<=0||low<=0||high<low||high<Math.max(open,close)||low>Math.min(open,close)) return null;
    return {time,datetime:new Date(time).toISOString(),open,high,low,close,volume:volume!==null&&volume>=0?volume:null};
  }).filter(Boolean).sort((a,b)=>a.time-b.time);
  const unique=[]; for(const candle of out) if(!unique.length||unique[unique.length-1].time!==candle.time) unique.push(candle);
  if(unique.length<80) throw new Error('Fewer than 80 valid unique candles were supplied.');
  return unique.slice(-500);
}
function ema(values,period) {
  const k=2/(period+1),out=[]; let value=values[0];
  values.forEach((x,i)=>{value=i===0?x:x*k+value*(1-k);out.push(value);});
  return out;
}
function rsi(values,period) {
  const out=Array(values.length).fill(null); if(values.length<=period)return out;
  let gain=0,loss=0;
  for(let i=1;i<=period;i++){const d=values[i]-values[i-1];if(d>0)gain+=d;else loss-=d;}
  let ag=gain/period,al=loss/period;out[period]=al===0?100:100-100/(1+ag/al);
  for(let i=period+1;i<values.length;i++){const d=values[i]-values[i-1];ag=(ag*(period-1)+Math.max(d,0))/period;al=(al*(period-1)+Math.max(-d,0))/period;out[i]=al===0?100:100-100/(1+ag/al);}
  return out;
}
function atr(candles,period) {
  const tr=candles.map((c,i)=>i===0?c.high-c.low:Math.max(c.high-c.low,Math.abs(c.high-candles[i-1].close),Math.abs(c.low-candles[i-1].close)));
  return tr.map((_,i)=>{const start=Math.max(0,i-period+1),w=tr.slice(start,i+1);return w.reduce((a,b)=>a+b,0)/w.length;});
}
function analyze(rows, options) {
  const candles=normalizeCandles(rows), closes=candles.map(c=>c.close), lastIndex=candles.length-1,last=candles[lastIndex];
  const e9=ema(closes,9),e20=ema(closes,20),e50=ema(closes,50),r=rsi(closes,14),a=atr(candles,14);
  const macdFast=ema(closes,12),macdSlow=ema(closes,26),macd=macdFast.map((v,i)=>v-macdSlow[i]),macdSignal=ema(macd,9);
  const lookback=candles.slice(Math.max(0,lastIndex-20),lastIndex);
  const rangeHigh=Math.max(...lookback.map(c=>c.high)),rangeLow=Math.min(...lookback.map(c=>c.low));
  const prev=candles[lastIndex-1],prior=candles[lastIndex-2];
  const bos=last.close>rangeHigh&&prev.close<=rangeHigh?'BULLISH':last.close<rangeLow&&prev.close>=rangeLow?'BEARISH':null;
  const sweep=last.high>rangeHigh&&last.close<rangeHigh?'BEARISH':last.low<rangeLow&&last.close>rangeLow?'BULLISH':null;
  const fvg=last.low>prior.high?{direction:'BULLISH',low:prior.high,high:last.low}:last.high<prior.low?{direction:'BEARISH',low:last.high,high:prior.low}:null;
  const trend=e20[lastIndex]>e50[lastIndex]?'BULLISH':e20[lastIndex]<e50[lastIndex]?'BEARISH':'NEUTRAL';
  const momentum=macd[lastIndex]>macdSignal[lastIndex]&&r[lastIndex]>=50?'BULLISH':macd[lastIndex]<macdSignal[lastIndex]&&r[lastIndex]<=50?'BEARISH':'NEUTRAL';
  const volumeAvailable=candles.some(c=>c.volume!==null&&c.volume>0);
  const avgVolume=volumeAvailable?candles.slice(-21,-1).reduce((s,c)=>s+(c.volume||0),0)/20:null;
  const volumeConfirmed=volumeAvailable&&last.volume!==null&&avgVolume>0&&last.volume>avgVolume*1.15;
  const votes={BULLISH:0,BEARISH:0};
  if(trend!=='NEUTRAL')votes[trend]++;
  if(momentum!=='NEUTRAL')votes[momentum]++;
  if(bos)votes[bos]++;
  if(sweep)votes[sweep]++;
  if(fvg)votes[fvg.direction]++;
  if(volumeConfirmed&&trend!=='NEUTRAL')votes[trend]++;
  const direction=votes.BULLISH>votes.BEARISH?'BUY':votes.BEARISH>votes.BULLISH?'SELL':'NO TRADE';
  const winningVotes=Math.max(votes.BULLISH,votes.BEARISH),opposingVotes=Math.min(votes.BULLISH,votes.BEARISH);
  const score=Math.round(Math.min(100,winningVotes/6*100));
  const threshold=Number(options&&options.confidenceThreshold)||65;
  const confirmations=direction==='BUY'?votes.BULLISH:direction==='SELL'?votes.BEARISH:0;
  const blockers=[];
  if(confirmations<3)blockers.push('Fewer than three independent confirmations.');
  if(score<threshold)blockers.push('Confluence score is below the configured threshold.');
  if(r[lastIndex]!==null&&(r[lastIndex]>75||r[lastIndex]<25))blockers.push('RSI is in an extreme zone; wait for confirmation.');
  if(direction==='NO TRADE')blockers.push('Bullish and bearish evidence is tied or inconclusive.');
  const atrNow=a[lastIndex],valid=direction!=='NO TRADE'&&confirmations>=3&&score>=threshold&&Number.isFinite(atrNow)&&atrNow>0&&!(r[lastIndex]>75||r[lastIndex]<25);
  const signal=valid?direction:'NO TRADE';
  const entry=valid?last.close:null,stop=valid?entry+(signal==='BUY'?-1:1)*atrNow*1.5:null;
  const risk=valid?Math.abs(entry-stop):null;
  const targets=valid?[1,2,3].map(mult=>entry+(signal==='BUY'?1:-1)*risk*mult):[];
  const evidence=[
    {name:'EMA trend',value:trend,detail:'EMA 20 versus EMA 50'},
    {name:'Momentum',value:momentum,detail:'MACD versus signal line and RSI'},
    {name:'Market structure',value:bos||'NO BREAK',detail:'20-candle breakout check'},
    {name:'Liquidity sweep',value:sweep||'NONE',detail:'Wick beyond prior range and close back inside'},
    {name:'Fair value gap',value:fvg?fvg.direction:'NONE',detail:'Three-candle imbalance check'},
    {name:'Volume',value:volumeAvailable?(volumeConfirmed?'CONFIRMED':'NOT CONFIRMED'):'UNAVAILABLE',detail:'Current volume versus prior 20-candle average'}
  ];
  return {
    pair:String(options&&options.pair||'UNKNOWN').toUpperCase(),timeframe:String(options&&options.timeframe||'UNKNOWN'),
    status:valid?'SETUP CANDIDATE':'NO TRADE',direction:signal,score,confirmations,opposingVotes,
    candleTime:last.datetime,latestClose:last.close,provider:String(options&&options.provider||'Unspecified'),
    indicators:{ema9:e9[lastIndex],ema20:e20[lastIndex],ema50:e50[lastIndex],rsi14:r[lastIndex],atr14:atrNow,macd:macd[lastIndex],macdSignal:macdSignal[lastIndex]},
    structure:{rangeHigh,rangeLow,bos,sweep,fvg},evidence,levels:valid?{entry,stopLoss:stop,takeProfit1:targets[0],takeProfit2:targets[1],takeProfit3:targets[2],riskReward:[1,2,3]}:null,
    blockers,limitations:['Single-timeframe analysis only; higher-timeframe candles were not supplied.','Provider volume may be tick volume or unavailable; it is not centralized exchange volume for spot gold.','A setup candidate is not an order or a prediction of guaranteed profit.']
  };
}
function backtest(rows) {
  const candles=normalizeCandles(rows),closes=candles.map(c=>c.close),e20=ema(closes,20),e50=ema(closes,50),r=rsi(closes,14),a=atr(candles,14);
  const trades=[];let nextAllowed=0;
  for(let i=60;i<candles.length-21;i++){
    if(i<nextAllowed)continue;
    const prior=candles.slice(i-20,i),high=Math.max(...prior.map(c=>c.high)),low=Math.min(...prior.map(c=>c.low));
    let side=null;
    if(candles[i].close>high&&e20[i]>e50[i]&&r[i]>=50&&r[i]<=70)side='BUY';
    if(candles[i].close<low&&e20[i]<e50[i]&&r[i]<=50&&r[i]>=30)side='SELL';
    if(!side||!Number.isFinite(a[i])||a[i]<=0)continue;
    const entry=candles[i+1].open,stop=entry+(side==='BUY'?-1:1)*a[i]*1.5,target=entry+(side==='BUY'?1:-1)*a[i]*3;
    let outcome='TIMEOUT',exit= candles[Math.min(i+20,candles.length-1)].close,exitIndex=Math.min(i+20,candles.length-1);
    for(let j=i+1;j<=Math.min(i+20,candles.length-1);j++){
      const c=candles[j],hitStop=side==='BUY'?c.low<=stop:c.high>=stop,hitTarget=side==='BUY'?c.high>=target:c.low<=target;
      if(hitStop&&hitTarget){outcome='LOSS';exit=stop;exitIndex=j;break;}
      if(hitStop){outcome='LOSS';exit=stop;exitIndex=j;break;}
      if(hitTarget){outcome='WIN';exit=target;exitIndex=j;break;}
    }
    const rMultiple=side==='BUY'?(exit-entry)/(entry-stop):(entry-exit)/(stop-entry);
    trades.push({side,entryTime:candles[i+1].datetime,exitTime:candles[exitIndex].datetime,outcome,rMultiple:Number(rMultiple.toFixed(2))});
    nextAllowed=exitIndex+1;
  }
  const wins=trades.filter(t=>t.outcome==='WIN').length,losses=trades.filter(t=>t.outcome==='LOSS').length;
  const totalR=trades.reduce((s,t)=>s+t.rMultiple,0);
  return {method:'20-candle breakout + EMA20/50 trend + RSI 30–70; next-candle-open entry; ATR 1.5R stop / 3R target; max 20-candle hold.',trades:trades.length,wins,losses,timeouts:trades.length-wins-losses,winRate:trades.length?Number((wins/trades.length*100).toFixed(1)):null,netR:Number(totalR.toFixed(2)),averageR:trades.length?Number((totalR/trades.length).toFixed(2)):null,limitations:['Historical candle simulation only; excludes spread, commission, slippage, swaps and broker execution differences.','If stop and target are both touched in one candle, the test assumes the stop was hit first.','This is a simple baseline strategy, not Vela parity or proof of future profitability.'],recentTrades:trades.slice(-10)};
}
module.exports={TF_MS,normalizeCandles,analyze,backtest};
