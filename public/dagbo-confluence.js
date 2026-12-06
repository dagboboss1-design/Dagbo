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
profile=["scalp","day","intraday","swing","position","event","h4","contrarian"].indexOf(profile)>=0?profile:"intraday";
var isScalp=profile==="scalp",isPosition=profile==="position",isH4=profile==="h4",isContrarian=profile==="contrarian",rsiPeriod=isScalp?7:14,emaFast=isPosition?50:20,emaSlow=isPosition?100:50;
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
var structureVotes=[structureDir,sweepDir,fvgDir],structureBuys=structureVotes.filter(function(x){return x==="BUY"}).length,structureSells=structureVotes.filter(function(x){return x==="SELL"}).length,structureDirFinal=structureBuys>=2?"BUY":structureSells>=2?"SELL":"WAIT";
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
var maxScore=groups.length*2,confidence={BUY:Math.min(100,Math.round(score.BUY/maxScore*100+(isScalp&&active.BUY>=3?15:active.BUY>=4?4:0))),SELL:Math.min(100,Math.round(score.SELL/maxScore*100+(isScalp&&active.SELL>=3?15:active.SELL>=4?4:0)))};
var threshold=(profile==="swing"||profile==="position"||isH4)?55:50,
minGroups=Math.min(2,groups.length);
var lead=score.BUY>score.SELL?"BUY":score.SELL>score.BUY?"SELL":"WAIT";
var leadScore=lead==="WAIT"?0:score[lead],leadGroups=lead==="WAIT"?0:active[lead],leadConfidence=lead==="WAIT"?0:confidence[lead];
var dir=atrOk&&lead!=="WAIT"&&leadConfidence>=threshold&&leadGroups>=minGroups?lead:"WAIT";
if(isContrarian&&(trendDir==="WAIT"||trendDir===dir))dir="WAIT";
var source="MAIN CONFLUENCE",momentumTrigger=null,wrNow=null,wrPrev=null;
if(!dir&&isScalp&&atrOk){
function williams(idx){var w=candles.slice(idx-13,idx+1),hh=Math.max.apply(null,w.map(function(x){return n(x.high)})),ll=Math.min.apply(null,w.map(function(x){return n(x.low)}));return hh===ll?-50:(hh-n(w[w.length-1].close))/(hh-ll)*-100;}
wrNow=williams(candles.length-1);wrPrev=williams(candles.length-2);
var breakoutHigh=Math.max.apply(null,candles.slice(-4,-1).map(function(x){return n(x.high)})),breakoutLow=Math.min.apply(null,candles.slice(-4,-1).map(function(x){return n(x.low)}));
if(wrPrev<=-80&&wrNow>-80&&close>breakoutHigh&&close>open){dir="BUY";source="FAST MOMENTUM CHANNEL";momentumTrigger="Williams %R crossed up from oversold with 3-candle price breakout";}
else if(wrPrev>=-20&&wrNow<-20&&close<breakoutLow&&close<open){dir="SELL";source="FAST MOMENTUM CHANNEL";momentumTrigger="Williams %R crossed down from overbought with 3-candle price breakdown";}
}
if(!dir)dir="WAIT";
var signal=dir==="WAIT"?"NO TRADE":(leadConfidence>=85&&source==="MAIN CONFLUENCE"?"HIGH CONFIDENCE ":"")+dir;
var confidenceValue=source==="FAST MOMENTUM CHANNEL"?65:leadConfidence;
var quality=confidenceValue>=85?"HIGH":confidenceValue>=70?"MEDIUM":"LOW";
var buy=dir==="BUY";
return {pair:pair,profile:profile,signal:signal,direction:dir,source:source,confidence:confidenceValue,quality:quality,threshold:threshold,departmentReports:departmentReports,methodReports:methodReports,entry:close,stopLoss:buy?close-atr*1.5:close+atr*1.5,takeProfit:buy?close+atr*2:close-atr*2,tp2:buy?close+atr*3.5:close-atr*3.5,atr:atr,atrPct:atrPct,atrOk:atrOk,rsi:Number(rv.toFixed(1)),stochasticK:Number(stoch.k.toFixed(1)),williamsR:wrNow===null?null:Number(wrNow.toFixed(1)),momentumTrigger:momentumTrigger,evidence:evidence,buyScore:score.BUY,sellScore:score.SELL,totalMethods:groups.length*2,groups:groups,pattern:pattern.name,patternDirection:pattern.direction,patternConfirmed:pattern.confirmed,candlePattern:candleName,candleDirection:candleDir,indicatorCombo:indicatorComboDir,keyLevel:levelDir,structure:structureDir,sweep:sweepDir,fvg:fvgDir,bb:bbDir,volume:volumeDir,candleHigh:high,candleLow:low,candleTime:last.datetime||null,macd:macd,emaTrend:trendDir};}


function analyzeStrategy(candles,pair,strategy){
  var name=String(strategy||"").toLowerCase();
  var allowed=["trend","smc","vwap"];
  if(allowed.indexOf(name)<0)return {strategy:name,status:"UNSUPPORTED",direction:"WAIT",signal:"NO TRADE",reasons:["Requested strategy is not supported by this strategy runner."]};
  if(!Array.isArray(candles)||candles.length<60)return {strategy:name,status:"INSUFFICIENT_DATA",direction:"WAIT",signal:"NO TRADE",reasons:["At least 60 fully closed candles are required."]};
  var bars=candles.slice(-100),closes=bars.map(function(x){return n(x.close)}),highs=bars.map(function(x){return n(x.high)}),lows=bars.map(function(x){return n(x.low)}),opens=bars.map(function(x){return n(x.open)}),volumes=bars.map(function(x){return n(x.volume)});
  if(closes.concat(highs,lows,opens).some(function(x){return x===null||x<=0;}))return {strategy:name,status:"INVALID_DATA",direction:"WAIT",signal:"NO TRADE",reasons:["Candle OHLC data failed validation."]};
  var last=bars[bars.length-1],prev=bars[bars.length-2],close=closes[closes.length-1],open=opens[opens.length-1];
  var trs=[];
  for(var i=1;i<bars.length;i++)trs.push(Math.max(highs[i]-lows[i],Math.abs(highs[i]-closes[i-1]),Math.abs(lows[i]-closes[i-1])));
  var atr=trs.slice(-14).reduce(function(a,b){return a+b;},0)/Math.min(14,trs.length);
  if(!Number.isFinite(atr)||atr<=0)return {strategy:name,status:"INVALID_DATA",direction:"WAIT",signal:"NO TRADE",reasons:["ATR could not be calculated from supplied candles."]};
  var direction="WAIT",reasons=[],metrics={},source="Closed OHLC candles";
  if(name==="trend"){
    var e20=ema(closes,20),e50=ema(closes,50),e200=closes.length>=200?ema(closes,200):null;
    var prior20=ema(closes.slice(0,-1),20);
    var upStructure=highs[highs.length-1]>Math.max.apply(null,highs.slice(-7,-1))&&lows[lows.length-1]>Math.min.apply(null,lows.slice(-7,-1));
    var downStructure=lows[lows.length-1]<Math.min.apply(null,lows.slice(-7,-1))&&highs[highs.length-1]<Math.max.apply(null,highs.slice(-7,-1));
    var bull=e20>e50&&close>e20&&e20>=prior20&&upStructure&&close>open&&lows[lows.length-1]<=e20+atr*.25;
    var bear=e20<e50&&close<e20&&e20<=prior20&&downStructure&&close<open&&highs[highs.length-1]>=e20-atr*.25;
    if(e200!==null){bull=bull&&close>e200;bear=bear&&close<e200;}
    direction=bull?"BUY":bear?"SELL":"WAIT";
    metrics={ema20:e20,ema50:e50,ema200:e200,atr:atr};
    reasons.push("Trend setup requires EMA20/EMA50 alignment, EMA20 slope, recent swing continuation and a confirmed pullback rejection.");
    if(e200===null)reasons.push("EMA200 context unavailable: fewer than 200 candles were supplied; no EMA200 filter applied.");
    if(direction==="WAIT")reasons.push("No fully confirmed trend pullback entry on the latest closed candle.");
  }else if(name==="smc"){
    var priorHigh=Math.max.apply(null,highs.slice(-21,-1)),priorLow=Math.min.apply(null,lows.slice(-21,-1));
    var bos=close>priorHigh?"BUY":close<priorLow?"SELL":"WAIT";
    var sweep=highs[highs.length-1]>priorHigh&&close<priorHigh?"SELL":lows[lows.length-1]<priorLow&&close>priorLow?"BUY":"WAIT";
    var twoBack=bars[bars.length-3],fvg= lows[lows.length-1]>n(twoBack.high)?"BUY":highs[highs.length-1]<n(twoBack.low)?"SELL":"WAIT";
    var votes=[bos,sweep,fvg],buyVotes=votes.filter(function(x){return x==="BUY"}).length,sellVotes=votes.filter(function(x){return x==="SELL"}).length;
    direction=buyVotes>=2?"BUY":sellVotes>=2?"SELL":"WAIT";
    metrics={bos:bos,liquiditySweep:sweep,fvg:fvg,buyVotes:buyVotes,sellVotes:sellVotes,referenceHigh:priorHigh,referenceLow:priorLow};
    reasons.push("BOS: "+bos+"; liquidity sweep: "+sweep+"; three-candle fair-value-gap displacement: "+fvg+".");
    reasons.push("SMC direction requires at least two of BOS, sweep/reclaim and FVG displacement to agree; an isolated signal is not enough.");
    if(direction==="WAIT")reasons.push("SMC conditions are incomplete or conflicting; no entry is confirmed.");
  }else{
    var weighted=0,total=0,volumeAvailable=true;
    for(var v=0;v<bars.length;v++){var vol=volumes[v];if(vol===null||vol<=0){volumeAvailable=false;break;}var typical=(highs[v]+lows[v]+closes[v])/3;weighted+=typical*vol;total+=vol;}
    if(!volumeAvailable||total<=0)return {strategy:name,status:"UNAVAILABLE_DATA",direction:"WAIT",signal:"NO TRADE",reasons:["VWAP requires valid positive provider volume on the full calculation window. Volume is missing or unreliable; no VWAP setup can be confirmed."]};
    var vwap=weighted/total;
    var prevWeighted=0,prevTotal=0;
    for(var q=0;q<bars.length-1;q++){var qtyp=(highs[q]+lows[q]+closes[q])/3;prevWeighted+=qtyp*volumes[q];prevTotal+=volumes[q];}
    var prevVwap=prevWeighted/prevTotal,prevClose=closes[closes.length-2];
    var reclaim=prevClose<=prevVwap&&close>vwap&&close>open;
    var reject=prevClose>=prevVwap&&close<vwap&&close<open;
    direction=reclaim?"BUY":reject?"SELL":"WAIT";
    metrics={vwap:vwap,previousVwap:prevVwap,volumeWindow:bars.length};
    reasons.push("VWAP calculated from provider volume and typical price across the latest "+bars.length+" closed candles.");
    reasons.push("Entry requires a confirmed close reclaim above VWAP or rejection below VWAP; merely being above/below VWAP is not enough.");
    if(direction==="WAIT")reasons.push("No confirmed VWAP reclaim or rejection on the latest closed candle.");
  }
  var buy=direction==="BUY",hasTrade=buy||direction==="SELL";
  return {pair:pair,strategy:name.toUpperCase(),status:hasTrade?"SETUP_FOUND":"NO_TRADE",signal:hasTrade?direction:"NO TRADE",direction:direction,
    entry:hasTrade?close:null,stopLoss:hasTrade?(buy?close-atr*1.5:close+atr*1.5):null,
    takeProfit:hasTrade?(buy?close+atr*2:close-atr*2):null,tp2:hasTrade?(buy?close+atr*3.5:close-atr*3.5):null,
    riskReward:hasTrade?"1:1.33 / 1:2.33":null,atr:atr,metrics:metrics,reasons:reasons,candleTime:last.datetime||null,source:source};
}

return {analyze:analyze,patternScan:patternScan,analyzeStrategy:analyzeStrategy};
});