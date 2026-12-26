(function(root,factory){if(typeof module==="object"&&module.exports)module.exports=factory();else root.DagboConfluence=factory();})(typeof globalThis!=="undefined"?globalThis:this,function(){
"use strict";
function n(v){var x=Number(v);return Number.isFinite(x)?x:null;}
function ema(a,p){if(!a.length)return 0;var k=2/(p+1),v=a[0];for(var i=1;i<a.length;i++)v=a[i]*k+v*(1-k);return v;}
function rsi(a,p){if(!Array.isArray(a)||a.length<=p)return 50;var g=0,l=0;for(var i=1;i<=p;i++){var d=a[i]-a[i-1];if(d>0)g+=d;else l-=d;}var ag=g/p,al=l/p;for(var j=p+1;j<a.length;j++){var ch=a[j]-a[j-1],gain=ch>0?ch:0,loss=ch<0?-ch:0;ag=((ag*(p-1))+gain)/p;al=((al*(p-1))+loss)/p;}if(al===0)return ag===0?50:100;return 100-100/(1+ag/al);}
function pivots(candles,radius){var out=[];for(var i=radius;i<candles.length-radius;i++){var hi=n(candles[i].high),lo=n(candles[i].low),isH=true,isL=true;for(var j=i-radius;j<=i+radius;j++){if(j===i)continue;if(n(candles[j].high)>=hi)isH=false;if(n(candles[j].low)<=lo)isL=false;}if(isH)out.push({i,type:"H",price:hi});if(isL)out.push({i,type:"L",price:lo});}return out.sort(function(a,b){return a.i-b.i;});}
function patternScan(candles,closes){candles=candles.slice(-100);closes=closes.slice(-100);var p=pivots(candles,3),last=closes[closes.length-1],prior=closes[closes.length-2],out={direction:"WAIT",name:"No confirmed chart pattern",confirmed:false};
function near(a,b,t){return Math.abs(a-b)/Math.max(Math.abs(a),Math.abs(b),1e-9)<=t;}
for(var i=Math.max(0,p.length-9);i<=p.length-5;i++){var q=p.slice(i,i+5);if(q.length<5)continue;
if(q[0].type==="H"&&q[1].type==="L"&&q[2].type==="H"&&q[3].type==="L"&&q[4].type==="H"&&q[2].price>q[0].price*1.002&&q[2].price>q[4].price*1.002&&near(q[0].price,q[4].price,0.012)){var neck=(q[1].price+q[3].price)/2;if(prior>=neck&&last<neck){out={direction:"SELL",name:"Head and Shoulders neckline breakdown",confirmed:true};}}
if(q[0].type==="L"&&q[1].type==="H"&&q[2].type==="L"&&q[3].type==="H"&&q[4].type==="L"&&q[2].price<q[0].price*.998&&q[2].price<q[4].price*.998&&near(q[0].price,q[4].price,.012)){var neck2=(q[1].price+q[3].price)/2;if(prior<=neck2&&last>neck2){out={direction:"BUY",name:"Inverse Head and Shoulders neckline breakout",confirmed:true};}}
}
var hs=p.filter(function(x){return x.type==="H"}),ls=p.filter(function(x){return x.type==="L"});
if(out.direction==="WAIT"&&hs.length>=2){var a=hs[hs.length-2],b=hs[hs.length-1],mid= Math.min.apply(null,candles.slice(a.i+1,b.i).map(function(x){return n(x.low)}));if(near(a.price,b.price,.004)&&Number.isFinite(mid)&&last<mid&&prior>=mid)out={direction:"SELL",name:"Double Top confirmed breakdown",confirmed:true};}
if(out.direction==="WAIT"&&ls.length>=2){var c=ls[ls.length-2],d=ls[ls.length-1],peak=Math.max.apply(null,candles.slice(c.i+1,d.i).map(function(x){return n(x.high)}));if(near(c.price,d.price,.004)&&Number.isFinite(peak)&&last>peak&&prior<=peak)out={direction:"BUY",name:"Double Bottom confirmed breakout",confirmed:true};}
if(out.direction==="WAIT"&&hs.length>=3&&ls.length>=3){var h3=hs.slice(-3),l3=ls.slice(-3),fall=h3[2].price<h3[0].price*.998,rise=l3[2].price>l3[0].price*1.002;if(fall&&rise){var ceiling=(h3[2].price+h3[1].price)/2,floor=(l3[2].price+l3[1].price)/2;if(last>ceiling&&prior<=ceiling)out={direction:"BUY",name:"Symmetrical Triangle upside breakout",confirmed:true};else if(last<floor&&prior>=floor)out={direction:"SELL",name:"Symmetrical Triangle downside breakout",confirmed:true};}}
if(out.direction==="WAIT"&&hs.length>=3&&ls.length>=3){var ah=hs.slice(-3),al=ls.slice(-3),flatHigh=near(ah[0].price,ah[2].price,.004),flatLow=near(al[0].price,al[2].price,.004);if(flatHigh&&al[2].price>al[0].price*1.002&&last>ah[2].price&&prior<=ah[2].price)out={direction:"BUY",name:"Ascending Triangle resistance breakout",confirmed:true};else if(flatLow&&ah[2].price<ah[0].price*.998&&last<al[2].price&&prior>=al[2].price)out={direction:"SELL",name:"Descending Triangle support breakdown",confirmed:true};}
if(out.direction==="WAIT"&&hs.length>=3&&ls.length>=3){var wh=hs.slice(-3),wl=ls.slice(-3),hslope=wh[2].price-wh[0].price,lslope=wl[2].price-wl[0].price;if(hslope>0&&lslope>hslope*1.15&&last<wl[2].price&&prior>=wl[2].price)out={direction:"SELL",name:"Rising Wedge downside breakdown",confirmed:true};else if(lslope<0&&hslope<lslope*1.15&&last>wh[2].price&&prior<=wh[2].price)out={direction:"BUY",name:"Falling Wedge upside breakout",confirmed:true};}
if(out.direction==="WAIT"&&hs.length>=3&&ls.length>=3){var hh=hs.slice(-3),ll=ls.slice(-3);if(hh[2].price<hh[1].price&&hh[1].price<hh[0].price&&ll[2].price<ll[1].price&&ll[1].price<ll[0].price&&last>hh[2].price&&prior<=hh[2].price)out={direction:"BUY",name:"Bull Flag / channel breakout",confirmed:true};else if(hh[2].price>hh[1].price&&hh[1].price>hh[0].price&&ll[2].price>ll[1].price&&ll[1].price>ll[0].price&&last<ll[2].price&&prior>=ll[2].price)out={direction:"SELL",name:"Bear Flag / channel breakdown",confirmed:true};}
return out;}
function stochastic(candles,period,kSmooth){
var raw=[];for(var i=Math.max(period-1,candles.length-5);i<candles.length;i++){var win=candles.slice(i-period+1,i+1),hi=Math.max.apply(null,win.map(function(x){return n(x.high)})),lo=Math.min.apply(null,win.map(function(x){return n(x.low)})),cl=n(candles[i].close);raw.push(hi===lo?50:(cl-lo)/(hi-lo)*100);}
var slowKs=[];for(var j=0;j<raw.length;j++){var part=raw.slice(Math.max(0,j-kSmooth+1),j+1);slowKs.push(part.reduce(function(a,b){return a+b},0)/part.length);}
var k=slowKs[slowKs.length-1],tail=slowKs.slice(-3),d=tail.reduce(function(a,b){return a+b},0)/tail.length;return {k:k,d:d};
}
function analyze(candles,pair,profile,options){
profile=["scalp","day","intraday","swing","position","event","h4","contrarian","verlos"].indexOf(profile)>=0?profile:"intraday";
var isScalp=profile==="scalp",isPosition=profile==="position",isH4=profile==="h4",isContrarian=profile==="contrarian",isVerlos=profile==="verlos",rsiPeriod=isScalp?7:14,emaFast=isPosition?50:20,emaSlow=isPosition?100:50;
if(!Array.isArray(candles)||candles.length<(isScalp?30:60))return null;
var cs=candles.map(function(x){return n(x.close)}),hs=candles.map(function(x){return n(x.high)}),ls=candles.map(function(x){return n(x.low)});
if(cs.some(function(x){return x===null})||hs.some(function(x){return x===null})||ls.some(function(x){return x===null}))return null;
var last=candles[candles.length-1],prev=candles[candles.length-2],close=cs[cs.length-1],open=n(last.open),high=hs[hs.length-1],low=ls[ls.length-1];if(open===null)return null;
var e20=ema(cs,emaFast),e50=ema(cs,emaSlow),e12=ema(cs,isScalp?6:12),e26=ema(cs,isScalp?13:26),macd=e12-e26,macdPrev=ema(cs.slice(0,-1),isScalp?6:12)-ema(cs.slice(0,-1),isScalp?13:26),rv=rsi(cs,rsiPeriod);
var trendDir=e20>e50&&close>e20&&macd>macdPrev?"BUY":e20<e50&&close<e20&&macd<macdPrev?"SELL":"WAIT";
var stoch=stochastic(candles,isScalp?5:14,3),prevStoch=stochastic(candles.slice(0,-1),isScalp?5:14,3);
var momentumDir=isScalp?((rv>=52&&stoch.k>=50&&stoch.k>=stoch.d-10)?"BUY":(rv<=48&&stoch.k<=50&&stoch.k<=stoch.d+10)?"SELL":"WAIT"):(rv>=55?"BUY":rv<=45?"SELL":"WAIT");
var bbPeriod=isScalp?12:20,recent=cs.slice(-bbPeriod),mean=recent.reduce(function(s,x){return s+x},0)/recent.length,sd=Math.sqrt(recent.reduce(function(s,x){return s+(x-mean)*(x-mean)},0)/recent.length),bbDir=close<mean-2*sd&&close>open?"BUY":close>mean+2*sd&&close<open?"SELL":"WAIT";
var atrPeriod=14,tr=0;for(var i=cs.length-atrPeriod;i<cs.length;i++)tr+=Math.max(hs[i]-ls[i],Math.abs(hs[i]-cs[i-1]),Math.abs(ls[i]-cs[i-1]));var atr=tr/atrPeriod,atrPct=atr/Math.max(Math.abs(close),1e-9)*100,atrOk=atrPct>=(isScalp?0.008:0.004);
var vols=candles.slice(-21,-1).map(function(x){return n(x.volume)}).filter(function(x){return x!==null&&x>0}),v=n(last.volume),avg=vols.length?vols.reduce(function(s,x){return s+x},0)/vols.length:0,volumeDir=avg>0&&v!==null&&v>=avg*1.2?(close>open?"BUY":close<open?"SELL":"WAIT"):"WAIT";
var prior=candles.slice(-(isScalp?7:21),-1),sHigh=Math.max.apply(null,prior.map(function(x){return n(x.high)})),sLow=Math.min.apply(null,prior.map(function(x){return n(x.low)})),structureDir=close>sHigh?"BUY":close<sLow?"SELL":"WAIT";
var sweepDir=high>sHigh&&close<sHigh?"SELL":low<sLow&&close>sLow?"BUY":"WAIT",twoBack=candles[candles.length-3],fvgDir=low>n(twoBack.high)?"BUY":high<n(twoBack.low)?"SELL":"WAIT";
// Dealing range (Premium / Discount / Equilibrium / OTE) from prior closed candles
var drWindow=candles.slice(-Math.min(41,candles.length),-1);
var drHigh=Math.max.apply(null,drWindow.map(function(x){return n(x.high);}));
var drLow=Math.min.apply(null,drWindow.map(function(x){return n(x.low);}));
var drSpan=Math.max(drHigh-drLow,1e-9);
var drEq=(drHigh+drLow)/2;
var rangePct=Math.max(0,Math.min(100,((close-drLow)/drSpan)*100));
var zone=rangePct<48?"DISCOUNT":rangePct>52?"PREMIUM":"EQUILIBRIUM";
var oteBuy=rangePct>=21&&rangePct<=38.2;
var oteSell=rangePct>=61.8&&rangePct<=79;
// Scan recent 10 closed candles for fresh unmitigated FVG + displacement and liquidity sweeps
var recentFvgDir="WAIT",recentFvgLow=null,recentFvgHigh=null,recentSweepDir="WAIT",displacementDir="WAIT";
var fvgStart=Math.max(2,candles.length-10);
for(var fi=candles.length-1;fi>=fvgStart;fi--){
  var c0=candles[fi-2],c1=candles[fi-1],c2=candles[fi];
  var c0h=n(c0.high),c0l=n(c0.low),c2h=n(c2.high),c2l=n(c2.low),c1b=Math.abs(n(c1.close)-n(c1.open)),c1r=Math.max(n(c1.high)-n(c1.low),1e-9);
  if(recentFvgDir==="WAIT"&&c2l>c0h&&n(c1.close)>n(c1.open)){
    if(close>=c0h&&close<=c2l*1.003||fi===candles.length-1){recentFvgDir="BUY";recentFvgLow=c0h;recentFvgHigh=c2l;if(c1b/c1r>=0.55)displacementDir="BUY";}
  }else if(recentFvgDir==="WAIT"&&c2h<c0l&&n(c1.close)<n(c1.open)){
    if(close<=c0l&&close>=c2h*0.997||fi===candles.length-1){recentFvgDir="SELL";recentFvgLow=c2h;recentFvgHigh=c0l;if(c1b/c1r>=0.55)displacementDir="SELL";}
  }
}
for(var si=candles.length-1;si>=Math.max(1,candles.length-8);si--){
  var sc=candles[si],swPrior=candles.slice(Math.max(0,si-20),si);
  if(swPrior.length<5)continue;
  var pHi=Math.max.apply(null,swPrior.map(function(x){return n(x.high);})),pLo=Math.min.apply(null,swPrior.map(function(x){return n(x.low);}));
  if(n(sc.low)<pLo&&n(sc.close)>pLo){recentSweepDir="BUY";break;}
  if(n(sc.high)>pHi&&n(sc.close)<pHi){recentSweepDir="SELL";break;}
}
var effSweep=sweepDir!=="WAIT"?sweepDir:recentSweepDir;
var effFvg=fvgDir!=="WAIT"?fvgDir:recentFvgDir;
var dealingRange={high:drHigh,low:drLow,equilibrium:drEq,rangePct:Math.round(rangePct),zone:zone,ote:oteBuy||oteSell,oteSide:oteBuy?"BUY":oteSell?"SELL":null};
var structureVotes=[structureDir,sweepDir,fvgDir],structureBuys=structureVotes.filter(function(x){return x==="BUY";}).length,structureSells=structureVotes.filter(function(x){return x==="SELL";}).length,structureDirFinal=structureBuys>=2?"BUY":structureSells>=2?"SELL":"WAIT";
if(isVerlos){
  var vBuyOk=zone==="DISCOUNT"&&(effSweep==="BUY"||effFvg==="BUY"||structureDir==="BUY");
  var vSellOk=zone==="PREMIUM"&&(effSweep==="SELL"||effFvg==="SELL"||structureDir==="SELL");
  var vBuyConf=(effSweep==="BUY"?1:0)+(effFvg==="BUY"?1:0)+(structureDir==="BUY"||displacementDir==="BUY"?1:0)+(oteBuy?1:0);
  var vSellConf=(effSweep==="SELL"?1:0)+(effFvg==="SELL"?1:0)+(structureDir==="SELL"||displacementDir==="SELL"?1:0)+(oteSell?1:0);
  structureDirFinal=vBuyOk&&vBuyConf>=2?"BUY":vSellOk&&vSellConf>=2?"SELL":"WAIT";
}
var pattern=patternScan(candles,cs);
var indicatorComboDir=(e20>e50&&rv>=55&&macd>0&&macd>=macdPrev)?"BUY":(e20<e50&&rv<=45&&macd<0&&macd<=macdPrev)?"SELL":"WAIT";
var body=Math.abs(close-open),range=Math.max(high-low,1e-9),upperWick=high-Math.max(open,close),lowerWick=Math.min(open,close)-low;
var prevOpen=n(prev.open),prevClose=n(prev.close),prevBody=Math.abs(prevClose-prevOpen);
var candleDir="WAIT",candleName="No confirmed candle pattern";
if(close>open&&prevClose<prevOpen&&open<=prevClose&&close>=prevOpen&&body>prevBody*.9){candleDir="BUY";candleName="Bullish Engulfing";}
else if(close<open&&prevClose>prevOpen&&open>=prevClose&&close<=prevOpen&&body>prevBody*.9){candleDir="SELL";candleName="Bearish Engulfing";}
else if(lowerWick>=body*2&&upperWick<=body*.8&&close>open){candleDir="BUY";candleName="Bullish Hammer";}
else if(upperWick>=body*2&&lowerWick<=body*.8&&close<open){candleDir="SELL";candleName="Bearish Shooting Star";}
var levelWindow=candles.slice(-21,-1),resistance=Math.max.apply(null,levelWindow.map(function(x){return n(x.high)})),support=Math.min.apply(null,levelWindow.map(function(x){return n(x.low)}));
var levelDir=close>resistance&&n(prev.close)<=resistance?"BUY":close<support&&n(prev.close)>=support?"SELL":"WAIT";
var trendGroupDir=trendDir===indicatorComboDir?trendDir:(trendDir==="WAIT"?indicatorComboDir:(indicatorComboDir==="WAIT"?trendDir:"WAIT"));
var patternGroupDir=pattern.direction!=="WAIT"&&candleDir!=="WAIT"?(pattern.direction===candleDir?pattern.direction:"WAIT"):(pattern.direction!=="WAIT"?pattern.direction:candleDir);
var structureGroupDir=structureDirFinal!=="WAIT"&&levelDir!=="WAIT"?(structureDirFinal===levelDir?structureDirFinal:"WAIT"):(structureDirFinal!=="WAIT"?structureDirFinal:levelDir);
var groups=[{name:"Trend",dir:trendGroupDir,detail:"EMA"+emaFast+"/"+emaSlow+" + MACD · indicator combo RSI("+rsiPeriod+") "+rv.toFixed(1)+" "+indicatorComboDir},{name:"Momentum",dir:momentumDir,detail:"RSI("+rsiPeriod+")"+(isScalp?" + Stochastic(5,3,3)":"")},{name:"Volatility",dir:bbDir,detail:"Bollinger Bands("+bbPeriod+",2) · ATR "+(atrOk?"active":"too quiet")},{name:"Volume",dir:volumeDir,detail:avg>0&&v!==null?(v/avg).toFixed(2)+"x average volume":"volume unavailable"},{name:"Chart pattern",dir:patternGroupDir,detail:"Chart: "+pattern.name+" · Candle: "+candleName},{name:"Market structure",dir:structureGroupDir,detail:"BOS "+structureDir+" · sweep "+sweepDir+" · FVG "+fvgDir+" · 20-bar level "+levelDir}];

// Seven-method BOSS1 audit. Only methods backed by this scan's actual inputs
// may be marked ACTIVE; missing feeds are explicitly UNAVAILABLE.
function methodReport(name,direction,status,detail,source){
  return {name:name,direction:direction||"WAIT",status:status,detail:detail,source:source||"OHLC candles"};
}
var methodReports=[];
var technicalDirection=(trendGroupDir!=="WAIT"&&momentumDir===trendGroupDir)?trendGroupDir:"WAIT";
methodReports.push(methodReport("Technical Analysis",technicalDirection,
  technicalDirection!=="WAIT"?"ACTIVE":"NEUTRAL",
  "EMA "+emaFast+"/"+emaSlow+", RSI("+rsiPeriod+") "+rv.toFixed(1)+", MACD and Bollinger/ATR checks."));
var priceDirection=patternGroupDir;
var priceStatus=priceDirection!=="WAIT"?"ACTIVE":"NEUTRAL";
methodReports.push(methodReport("Pure Price Action",priceDirection,priceStatus,
  priceDirection!=="WAIT"?"A closed-candle chart pattern or candle pattern has confirmed a direction.":"No confirmed chart or candle pattern."));
methodReports.push(methodReport("Volume Analysis",volumeDir,
  avg>0&&v!==null?"ACTIVE":"UNAVAILABLE",
  avg>0&&v!==null?"Latest volume is "+(v/avg).toFixed(2)+"x its 20-bar average.":"Provider did not supply usable volume; volume confirmation is unavailable.",
  "Provider volume"));
methodReports.push(methodReport("Fundamental Analysis","WAIT","UNAVAILABLE",
  "Verified GDP, CPI, NFP, rate decisions and economic-surprise data are not connected to this candle scan.","Economic data feed"));
methodReports.push(methodReport("Sentiment Analysis","WAIT","UNAVAILABLE",
  "Verified retail positioning or market-wide positioning data is not connected. Headlines alone are not treated as positioning.","Positioning data feed"));
methodReports.push(methodReport("ICT / SMC",structureDirFinal,
  structureDirFinal!=="WAIT"?"ACTIVE":"NEUTRAL",
  "BOS: "+structureDir+" · liquidity sweep: "+sweepDir+" · FVG: "+fvgDir+". A direction is reported only when at least two of these three structure checks agree.","Closed-candle structure data"));
var logReturns=[];
for(var qi=Math.max(1,cs.length-21);qi<cs.length-1;qi++)logReturns.push(Math.log(cs[qi]/cs[qi-1]));
var latestReturn=Math.log(cs[cs.length-1]/cs[cs.length-2]);
var qMean=logReturns.length?logReturns.reduce(function(a,b){return a+b;},0)/logReturns.length:0;
var qVariance=logReturns.length>1?logReturns.reduce(function(a,b){return a+(b-qMean)*(b-qMean);},0)/(logReturns.length-1):0;
var qStd=Math.sqrt(qVariance),qZ=qStd>0?(latestReturn-qMean)/qStd:0;
var quantDirection=logReturns.length>=20&&qZ>=1.5&&close>e20?"BUY":logReturns.length>=20&&qZ<=-1.5&&close<e20?"SELL":"WAIT";
methodReports.push(methodReport("Quantitative / Algorithmic",quantDirection,"RESEARCH",
  "Latest log return compared with the prior 20-return baseline: z-score "+qZ.toFixed(2)+". Requires 20 baseline returns; research-only, not machine learning, back-tested performance, or a trade vote.","Closed-candle statistical baseline"));

var requestedGroups=options&&Array.isArray(options.enabledGroups)?options.enabledGroups:null;
if(requestedGroups)groups=groups.filter(function(g){return requestedGroups.indexOf(g.name)>=0;});
// Contrarian entries need reversal structure and chart-pattern agreement. The
// established trend is a countertrend filter, not a vote that cancels reversals.
if(isContrarian)groups=groups.filter(function(g){return g.name!=="Trend";});
// Missing provider volume must not count as a failed vote or dilute confidence.
if(avg<=0||v===null)groups=groups.filter(function(g){return g.name!=="Volume";});
if(!groups.length)return null;
// Independent department results are computed AFTER profile detector filtering,
// so a disabled strategy cannot appear to have produced active evidence.
function departmentVote(names,minVotes){
  var votes=groups.filter(function(g){return names.indexOf(g.name)>=0&&(g.dir==="BUY"||g.dir==="SELL");});
  var buys=votes.filter(function(g){return g.dir==="BUY";}).length;
  var sells=votes.filter(function(g){return g.dir==="SELL";}).length;
  return {direction:buys>sells&&buys>=minVotes?"BUY":sells>buys&&sells>=minVotes?"SELL":"WAIT",
    status:buys&&sells&&buys===sells?"CONFLICT":(Math.max(buys,sells)>=minVotes)?"ACTIVE":"NEUTRAL",
    buys:buys,sells:sells};
}
var technicalDept=departmentVote(["Trend","Momentum","Volatility","Volume"],2);
var priceDept=departmentVote(["Chart pattern","Market structure"],1);
var departmentReports=[
  {name:"Technical Intelligence",direction:technicalDept.direction,status:technicalDept.status,
   methods:["Trend","Momentum","Volatility","Volume"].filter(function(name){return groups.some(function(g){return g.name===name;});}),
   detail:"EMA/MACD trend, RSI/Stochastic momentum, Bollinger/ATR volatility and provider volume where supplied. Direction requires at least two aligned active technical checks.",
   source:"Verified closed OHLC candles"},
  {name:"Price Action & Market Structure",direction:priceDept.direction,status:priceDept.status,
   methods:["Chart pattern","Market structure"].filter(function(name){return groups.some(function(g){return g.name===name;});}),
   detail:"Closed-candle patterns, engulfing/pin bars, BOS, liquidity sweeps, FVG and key-level breaks. Conflicting active checks remain WAIT.",
   source:"Verified closed OHLC candles"},
  {name:"Fundamental & Market Intelligence",direction:"WAIT",status:"UNAVAILABLE",
   methods:[],detail:"A verified pair-matched economic calendar, actual-versus-forecast surprise, central-bank data and synchronized DXY/yield feeds are not available inside this candle-analysis call. No fundamental direction is guessed.",
   source:"External verified macro/news feeds"}
];
var score={BUY:0,SELL:0},active={BUY:0,SELL:0},evidence=[];groups.forEach(function(g){if(g.dir==="BUY"||g.dir==="SELL"){score[g.dir]+=2;active[g.dir]++;evidence.push(g.name+": "+g.detail+" ("+g.dir+")");}});
// Flexible confluence: two independent analysis groups may qualify a setup.
// Confidence is directional consensus among methods that actually voted, not
// the percentage of every possible group (WAIT/unavailable groups are neutral).
var totalVotes = active.BUY + active.SELL;
var confidence = {
  BUY: totalVotes ? Math.round((active.BUY / totalVotes) * 100) : 0,
  SELL: totalVotes ? Math.round((active.SELL / totalVotes) * 100) : 0
};
var defaultThreshold = isScalp ? 65 : (profile === "swing" || profile === "position" || isH4) ? 75 : 70;
var threshold = options && Number.isFinite(Number(options.confidenceThreshold))
  ? Math.max(50, Math.min(100, Number(options.confidenceThreshold))) : defaultThreshold;
var minGroups = options && Number.isFinite(Number(options.minConfirmations))
  ? Math.max(2, Math.min(groups.length, Math.floor(Number(options.minConfirmations)))) : 2;
var lead = score.BUY > score.SELL ? "BUY" : score.SELL > score.BUY ? "SELL" : "WAIT";
var leadScore = lead === "WAIT" ? 0 : score[lead], leadGroups = lead === "WAIT" ? 0 : active[lead], leadConfidence = lead === "WAIT" ? 0 : confidence[lead];
// An opposing market-structure vote is a veto; WAIT/unavailable structure is neutral.
var structureVote = groups.filter(function(g){ return g.name === "Market structure"; })[0];
var structureConflict = !!(structureVote && structureVote.dir !== "WAIT" && lead !== "WAIT" && structureVote.dir !== lead);
var dir = atrOk && lead !== "WAIT" && leadGroups >= minGroups && leadConfidence >= threshold && !structureConflict ? lead : "WAIT";
if (isContrarian && (trendDir === "WAIT" || trendDir === dir)) dir = "WAIT";
var source = "MAIN CONFLUENCE", momentumTrigger = null, wrNow = null, wrPrev = null;
if (dir === "WAIT" && isScalp && atrOk) {
  function williams(idx){ var w = candles.slice(idx - 13, idx + 1), hh = Math.max.apply(null, w.map(function(x){ return n(x.high); })), ll = Math.min.apply(null, w.map(function(x){ return n(x.low); })); return hh === ll ? -50 : (hh - n(w[w.length - 1].close)) / (hh - ll) * -100; }
  wrNow = williams(candles.length - 1); wrPrev = williams(candles.length - 2);
  var breakoutHigh = Math.max.apply(null, candles.slice(-4, -1).map(function(x){ return n(x.high); })), breakoutLow = Math.min.apply(null, candles.slice(-4, -1).map(function(x){ return n(x.low); }));
  if (wrPrev <= -80 && wrNow > -80 && close > breakoutHigh && close > open) { dir = "BUY"; source = "FAST MOMENTUM CHANNEL"; momentumTrigger = "Williams %R crossed up from oversold with 3-candle price breakout"; }
  else if (wrPrev >= -20 && wrNow < -20 && close < breakoutLow && close < open) { dir = "SELL"; source = "FAST MOMENTUM CHANNEL"; momentumTrigger = "Williams %R crossed down from overbought with 3-candle price breakdown"; }
}
if (isVerlos) {
  // Strict Verlos-style SMC execution rule:
  // 1) Never BUY in Premium (>50%) and never SELL in Discount (<50%).
  // 2) Require sweep or BOS/displacement PLUS an FVG/OTE alignment in the zone.
  var vLongScore = (zone === "DISCOUNT" ? 2 : 0) + (effSweep === "BUY" ? 2 : 0) + (effFvg === "BUY" ? 2 : 0) + ((structureDir === "BUY" || displacementDir === "BUY" || trendDir === "BUY") ? 2 : 0) + (oteBuy ? 2 : 0);
  var vShortScore = (zone === "PREMIUM" ? 2 : 0) + (effSweep === "SELL" ? 2 : 0) + (effFvg === "SELL" ? 2 : 0) + ((structureDir === "SELL" || displacementDir === "SELL" || trendDir === "SELL") ? 2 : 0) + (oteSell ? 2 : 0);
  var vAllowBuy = atrOk && zone === "DISCOUNT" && effFvg === "BUY" && (effSweep === "BUY" || structureDir === "BUY" || displacementDir === "BUY");
  var vAllowSell = atrOk && zone === "PREMIUM" && effFvg === "SELL" && (effSweep === "SELL" || structureDir === "SELL" || displacementDir === "SELL");
  score.BUY = vLongScore; score.SELL = vShortScore;
  if (vAllowBuy && vLongScore >= vShortScore) {
    dir = "BUY"; source = "VERLOS STYLE · SMC"; leadConfidence = Math.min(95, 65 + (effSweep === "BUY" ? 10 : 0) + (oteBuy ? 10 : 0) + (trendDir === "BUY" ? 5 : 0) + (candleDir === "BUY" ? 5 : 0));
    evidence = [
      "Dealing Range: Discount zone at " + Math.round(rangePct) + "% (below 50% equilibrium " + drEq.toFixed(5) + ")" + (oteBuy ? " · inside OTE (62%–79%)" : "") + ".",
      "Liquidity & Structure: " + (effSweep === "BUY" ? "Sell-side liquidity swept and reclaimed" : "Bullish structure / displacement confirmed") + " (BOS " + structureDir + ").",
      "Fair Value Gap: Bullish FVG active" + (recentFvgLow !== null ? " (" + recentFvgLow.toFixed(5) + "–" + recentFvgHigh.toFixed(5) + ")" : "") + " targeting external range high " + drHigh.toFixed(5) + "."
    ];
  } else if (vAllowSell && vShortScore >= vLongScore) {
    dir = "SELL"; source = "VERLOS STYLE · SMC"; leadConfidence = Math.min(95, 65 + (effSweep === "SELL" ? 10 : 0) + (oteSell ? 10 : 0) + (trendDir === "SELL" ? 5 : 0) + (candleDir === "SELL" ? 5 : 0));
    evidence = [
      "Dealing Range: Premium zone at " + Math.round(rangePct) + "% (above 50% equilibrium " + drEq.toFixed(5) + ")" + (oteSell ? " · inside OTE (62%–79%)" : "") + ".",
      "Liquidity & Structure: " + (effSweep === "SELL" ? "Buy-side liquidity swept and rejected" : "Bearish structure / displacement confirmed") + " (BOS " + structureDir + ").",
      "Fair Value Gap: Bearish FVG active" + (recentFvgLow !== null ? " (" + recentFvgLow.toFixed(5) + "–" + recentFvgHigh.toFixed(5) + ")" : "") + " targeting external range low " + drLow.toFixed(5) + "."
    ];
  } else {
    dir = "WAIT"; source = "VERLOS STYLE · SMC"; leadConfidence = Math.round(Math.max(vLongScore, vShortScore) * 6);
    evidence = [
      "Dealing Range: " + zone + " zone at " + Math.round(rangePct) + "% (Eq " + drEq.toFixed(5) + "). Rule: BUY only in Discount, SELL only in Premium.",
      "SMC Check: Sweep " + effSweep + " · FVG " + effFvg + " · BOS " + structureDir + " · Displacement " + displacementDir + "."
    ];
  }
}
if (!dir) dir = "WAIT";
var signal = dir === "WAIT" ? "NO TRADE" : (leadConfidence >= 85 && (source === "MAIN CONFLUENCE" || source === "VERLOS STYLE · SMC") ? "HIGH CONFIDENCE " : "") + dir;
var confidenceValue = source === "FAST MOMENTUM CHANNEL" ? 65 : leadConfidence;
var quality = confidenceValue >= 85 ? "HIGH" : confidenceValue >= 70 ? "MEDIUM" : "LOW";
var buy = dir === "BUY";
return {pair: pair, profile: profile, signal: signal, direction: dir, source: source, confidence: confidenceValue, quality: quality, threshold: threshold, minConfirmations: minGroups, confirmationCount: leadGroups, opposingCount: lead === "WAIT" ? 0 : active[lead === "BUY" ? "SELL" : "BUY"], directionalConsensus: leadConfidence, structureConflict: structureConflict, departmentReports: departmentReports, methodReports: methodReports, entry: close, stopLoss: buy ? close - atr * 1.5 : close + atr * 1.5, takeProfit: buy ? close + atr * 2 : close - atr * 2, tp2: buy ? close + atr * 3.5 : close - atr * 3.5, atr: atr, atrPct: atrPct, atrOk: atrOk, rsi: Number(rv.toFixed(1)), stochasticK: Number(stoch.k.toFixed(1)), williamsR: wrNow === null ? null : Number(wrNow.toFixed(1)), momentumTrigger: momentumTrigger, evidence: evidence, buyScore: score.BUY, sellScore: score.SELL, totalMethods: isVerlos ? 10 : groups.length * 2, groups: groups, pattern: pattern.name, patternDirection: pattern.direction, patternConfirmed: pattern.confirmed, candlePattern: candleName, candleDirection: candleDir, indicatorCombo: indicatorComboDir, keyLevel: levelDir, structure: structureDir, sweep: effSweep, fvg: effFvg, bb: bbDir, volume: volumeDir, candleHigh: high, candleLow: low, candleTime: last.datetime || null, macd: macd, emaTrend: trendDir, dealingRange: dealingRange, smcDetail: {fvgLow: recentFvgLow, fvgHigh: recentFvgHigh, displacement: displacementDir, oteAligned: buy ? oteBuy : oteSell}};}
return {analyze:analyze,patternScan:patternScan};
});