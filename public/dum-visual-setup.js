(function(root){
"use strict";
var STORAGE_KEY="dagbo_dum_visual_history_v1";
var TF_MS={"1":60000,"5":300000,"15":900000,"30":1800000,"60":3600000,"240":14400000,"1day":86400000,"1week":604800000};
var TF_LABEL={"1":"1M","5":"5M","15":"15M","30":"30M","60":"1H","240":"4H","1day":"1D","1week":"1W"};
var INDICATORS=["EMA 9","EMA 20","EMA 50","EMA 100","EMA 200","Bollinger Bands","Volume","RSI","MACD","ATR","ADX","Stochastic","VWAP"];
function num(v){if(v===null||v===undefined||v==="")return null;var n=Number(v);return Number.isFinite(n)?n:null;}
function validCandles(rows){
 if(!Array.isArray(rows)||rows.length<60)throw new Error("Not enough candles. At least 60 valid candles are required.");
 var out=rows.map(function(r){
  var t=Date.parse(String(r.datetime||r.date||r.time||"").replace(" ","T")+"Z");
  var o=num(r.open),h=num(r.high),l=num(r.low),c=num(r.close),v=num(r.volume);
  if(!Number.isFinite(t)||![o,h,l,c].every(Number.isFinite)||o<=0||h<=0||l<=0||c<=0||h<Math.max(o,c,l)||l>Math.min(o,c,h))return null;
  return {time:t,datetime:new Date(t).toISOString(),open:o,high:h,low:l,close:c,volume:v!==null&&v>=0?v:null};
 }).filter(Boolean).sort(function(a,b){return a.time-b.time;});
 var unique=[];out.forEach(function(c){if(!unique.length||unique[unique.length-1].time!==c.time)unique.push(c);});
 if(unique.length<60)throw new Error("Fewer than 60 valid unique candles were returned.");
 return unique;
}
function ema(values,period){var k=2/(period+1),v=values[0],out=[];values.forEach(function(x,i){v=i===0?x:x*k+v*(1-k);out.push(v);});return out;}
function sma(values,period){return values.map(function(_,i){var a=values.slice(Math.max(0,i-period+1),i+1);return a.reduce(function(x,y){return x+y;},0)/a.length;});}
function rsi(values,p){var out=values.map(function(){return null;}),g=0,l=0;if(values.length<=p)return out;for(var i=1;i<=p;i++){var d=values[i]-values[i-1];if(d>0)g+=d;else l-=d;}var ag=g/p,al=l/p;out[p]=al===0?100:100-100/(1+ag/al);for(var j=p+1;j<values.length;j++){var ch=values[j]-values[j-1];ag=(ag*(p-1)+Math.max(ch,0))/p;al=(al*(p-1)+Math.max(-ch,0))/p;out[j]=al===0?100:100-100/(1+ag/al);}return out;}
function atr(candles,p){var tr=candles.map(function(c,i){if(!i)return c.high-c.low;var prev=candles[i-1].close;return Math.max(c.high-c.low,Math.abs(c.high-prev),Math.abs(c.low-prev));});return sma(tr,p);}
function calc(candles){
 var c=candles.map(function(x){return x.close;}),e={};[9,20,50,100,200].forEach(function(p){e[p]=ema(c,p);});
 var mid=sma(c,20),variance=c.map(function(_,i){var w=c.slice(Math.max(0,i-19),i+1),m=mid[i];return w.reduce(function(s,x){return s+(x-m)*(x-m);},0)/w.length;}),sd=variance.map(Math.sqrt);
 var e12=ema(c,12),e26=ema(c,26),macd=e12.map(function(x,i){return x-e26[i];}),signal=ema(macd,9);
 var volumeAvailable=candles.some(function(x){return x.volume!==null&&x.volume>0;});
 var vw=[];var pv=0,vol=0;candles.forEach(function(x){if(x.volume!==null&&x.volume>0){pv+=((x.high+x.low+x.close)/3)*x.volume;vol+=x.volume;}vw.push(vol?pv/vol:null);});
 var adx=calcAdx(candles,14),stoch=candles.map(function(x,i){var w=candles.slice(Math.max(0,i-13),i+1),hi=Math.max.apply(null,w.map(function(z){return z.high;})),lo=Math.min.apply(null,w.map(function(z){return z.low;}));return hi===lo?50:(x.close-lo)/(hi-lo)*100;});
 return {ema:e,rsi:rsi(c,14),atr:atr(candles,14),bb:{mid:mid,upper:mid.map(function(x,i){return x+2*sd[i];}),lower:mid.map(function(x,i){return x-2*sd[i];})},macd:macd,macdSignal:signal,volumeAvailable:volumeAvailable,vwap:vw,adx:adx,stoch:stoch};
}
function calcAdx(candles,p){
 var plus=[],minus=[],trs=[];
 for(var i=0;i<candles.length;i++){if(!i){plus.push(0);minus.push(0);trs.push(candles[i].high-candles[i].low);continue;}
 var a=candles[i],b=candles[i-1],up=a.high-b.high,down=b.low-a.low;
 plus.push(up>down&&up>0?up:0);minus.push(down>up&&down>0?down:0);trs.push(Math.max(a.high-a.low,Math.abs(a.high-b.close),Math.abs(a.low-b.close)));}
 var tr=sma(trs,p),pdi=plus.map(function(x,i){return tr[i]?100*sma(plus,p)[i]/tr[i]:0;}),mdi=minus.map(function(x,i){return tr[i]?100*sma(minus,p)[i]/tr[i]:0;});
 var dx=pdi.map(function(x,i){return x+mdi[i]?100*Math.abs(x-mdi[i])/(x+mdi[i]):0;});return sma(dx,p);
}
function structure(candles){
 var n=candles.length,last=candles[n-1],prev=candles[n-2],window=candles.slice(Math.max(0,n-21),n-1);
 var high=Math.max.apply(null,window.map(function(x){return x.high;})),low=Math.min.apply(null,window.map(function(x){return x.low;}));
 var two=candles[n-3],fvg=last.low>two.high?{direction:"BULLISH",low:two.high,high:last.low}:last.high<two.low?{direction:"BEARISH",low:last.high,high:two.low}:null;
 var bos=last.close>high&&prev.close<=high?{direction:"BULLISH",level:high}:last.close<low&&prev.close>=low?{direction:"BEARISH",level:low}:null;
 var sweep=last.high>high&&last.close<high?{direction:"BEARISH",level:high}:last.low<low&&last.close>low?{direction:"BULLISH",level:low}:null;
 return {support:low,resistance:high,bos:bos,sweep:sweep,fvg:fvg};
}
function analyze(candles,pair,profile,enabled){
 var lib=root.DagboConfluence;
 if(!lib||typeof lib.analyze!=="function")throw new Error("DAGBO confluence engine is unavailable. No visual analysis was generated.");
 var result=lib.analyze(candles.map(function(c){return {datetime:c.datetime,open:String(c.open),high:String(c.high),low:String(c.low),close:String(c.close),volume:c.volume===null?"":String(c.volume)};}),pair,profile,{confidenceThreshold:65,minConfirmations:2});
 if(!result)throw new Error("Analysis could not be calculated from these candles.");
 var metrics=calc(candles),levels=structure(candles);
 var direction=result.direction==="BUY"||result.direction==="SELL"?result.direction:"NO TRADE";
 return {result:result,metrics:metrics,structure:levels,direction:direction};
}
function esc(s){return String(s).replace(/[&<>"']/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];});}
function historyRead(){try{var x=JSON.parse(localStorage.getItem(STORAGE_KEY)||"[]");return Array.isArray(x)?x:[];}catch(e){return [];}}
function historyWrite(item){var a=historyRead();a.unshift(item);a=a.slice(0,20);try{localStorage.setItem(STORAGE_KEY,JSON.stringify(a));}catch(e){}return a;}
function fmt(v,pair){if(!Number.isFinite(v))return "—";var d=/JPY/.test(pair)?3:/XAU|XAG|BTC|ETH/.test(pair)?2:5;return v.toFixed(d);}
function makeUI(){
 var rootEl=document.createElement("section");rootEl.id="dum-visual-setup";
 rootEl.innerHTML='<button type="button" id="dvs-open" class="dvs-open">◈ DUM VISUAL SETUP</button><div class="dvs-panel" id="dvs-panel" hidden><div class="dvs-head"><div><strong>DUM VISUAL SETUP</strong><small>Verified candles · separate analysis snapshot</small></div><button type="button" id="dvs-close" aria-label="Close">×</button></div><div class="dvs-request"><label for="dvs-request-input">Ask DUM for a chart setup</label><div><input id="dvs-request-input" type="text" placeholder="Example: XAUUSD 15M SMC sell setup"><button id="dvs-parse-request" type="button">Read request</button></div><small>Request is mapped to the controls below; only verified market data determines the result.</small></div><div class="dvs-controls"><label>Market<select id="dvs-pair"><option>XAUUSD</option><option>EURUSD</option><option>GBPUSD</option><option>USDJPY</option><option>GBPJPY</option><option>AUDUSD</option><option>USDCHF</option><option>XAGUSD</option><option>BTCUSD</option><option>ETHUSD</option><option>US30</option><option>US100</option><option>NAS100</option><option>US500</option></select></label><label>Timeframe<select id="dvs-tf"><option value="1">1M</option><option value="5">5M</option><option value="15">15M</option><option value="30" selected>30M</option><option value="60">1H</option><option value="240">4H</option><option value="1day">1D</option><option value="1week">1W</option></select></label><label>Strategy<select id="dvs-strategy"><option value="intraday">Intraday</option><option value="scalp">Scalping</option><option value="swing">Swing</option><option value="position">Positional</option><option value="contrarian">Reversal / Contrarian</option><option value="event">News / Event (technical only)</option></select></label></div><div class="dvs-indicators"><strong>Indicators</strong><div id="dvs-indicator-list"></div></div><div class="dvs-actions"><button id="dvs-generate" type="button">Generate setup</button><button id="dvs-redraw" type="button" disabled>Apply visual changes</button><button id="dvs-history-toggle" type="button">History</button></div><p id="dvs-status" role="status">Choose a market and generate a verified setup.</p><div id="dvs-result" hidden><div class="dvs-result-head"><strong id="dvs-title"></strong><span id="dvs-direction"></span></div><canvas id="dvs-canvas" width="1200" height="760" aria-label="DUM visual setup chart"></canvas><div class="dvs-meta" id="dvs-meta"></div><div class="dvs-actions"><button id="dvs-download" type="button">Save image</button><button id="dvs-save" type="button">Save to history</button></div></div><div id="dvs-history" hidden></div></div>';
 document.body.appendChild(rootEl);return rootEl;
}
function init(){
 if(document.getElementById("dum-visual-setup"))return;
 var ui=makeUI(),$=function(id){return document.getElementById(id);},candles=null,lastSetup=null,lastRequest=null;
 INDICATORS.forEach(function(name){var id="dvs-i-"+name.toLowerCase().replace(/[^a-z0-9]+/g,"-");var label=document.createElement("label");label.innerHTML='<input type="checkbox" id="'+id+'" '+(["EMA 20","EMA 50","Volume","RSI"].indexOf(name)>=0?"checked":"")+'><span>'+esc(name)+'</span>'; $("dvs-indicator-list").appendChild(label);});
 function selectedIndicators(){return INDICATORS.filter(function(n){var el=$("dvs-i-"+n.toLowerCase().replace(/[^a-z0-9]+/g,"-"));return el&&el.checked;});}
 function status(s,bad){$("dvs-status").textContent=s;$("dvs-status").className=bad?"error":"";}
 function setBusy(b){$("dvs-generate").disabled=b;$("dvs-generate").textContent=b?"Analysing…":"Generate setup";}
 $("dvs-parse-request").addEventListener("click",function(){
  var q=$("dvs-request-input").value.toUpperCase(),pairs=["XAUUSD","GOLD","XAGUSD","EURUSD","GBPUSD","USDJPY","GBPJPY","AUDUSD","USDCHF","BTCUSD","ETHUSD","US30","US100","NAS100","US500"];
  var pair=pairs.filter(function(p){return new RegExp("(^|[^A-Z0-9])"+p+"([^A-Z0-9]|$)").test(q);})[0];
  if(pair)$("dvs-pair").value=pair==="GOLD"?"XAUUSD":pair;
  var tm=q.match(/(?:^|\\s)(1|3|5|15|30|60|240)\\s*(M|MIN|H|HR|HOUR|D|DAY|W|WEEK)(?:\\b)/);
  if(tm){var unit=tm[2],tf=unit==="H"||unit==="HR"||unit==="HOUR"?String(Number(tm[1])*60):unit==="D"||unit==="DAY"?"1day":unit==="W"||unit==="WEEK"?"1week":tm[1];if(TF_MS[tf])$("dvs-tf").value=tf;}
  if(/SCALP/.test(q))$("dvs-strategy").value="scalp";
  else if(/SWING/.test(q))$("dvs-strategy").value="swing";
  else if(/POSITION|POSITIONAL/.test(q))$("dvs-strategy").value="position";
  else if(/CONTRARIAN|REVERSAL/.test(q))$("dvs-strategy").value="contrarian";
  else if(/NEWS|EVENT/.test(q))$("dvs-strategy").value="event";
  else if(/TREND|BREAKOUT|SMC|ICT/.test(q))$("dvs-strategy").value="intraday";
  if(/VWAP/.test(q)){$("dvs-i-vwap").checked=true;}
  if(/RSI/.test(q))$("dvs-i-rsi").checked=true;
  if(/MACD/.test(q))$("dvs-i-macd").checked=true;
  if(/BOLLINGER|\\bBB\\b/.test(q))$("dvs-i-bollinger-bands").checked=true;
  status("Request mapped. Review the selected market, timeframe and strategy, then generate. A BUY/SELL word in the request does not force a trade direction.");
 });
 $("dvs-open").addEventListener("click",function(){$("dvs-panel").hidden=false;});
 $("dvs-close").addEventListener("click",function(){$("dvs-panel").hidden=true;});
 $("dvs-history-toggle").addEventListener("click",renderHistory);
 $("dvs-generate").addEventListener("click",async function(){
  var pair=$("dvs-pair").value,tf=$("dvs-tf").value,profile=$("dvs-strategy").value;
  if(["US30","US100","NAS100","US500"].indexOf(pair)>=0){status("DATA UNAVAILABLE · The existing market-data API does not provide direct index candles. No ETF proxy will be substituted.",true);return;}
  setBusy(true);status("Requesting market candles from DAGBO’s existing data API…");
  try{
   var url="/api/market-data?pair="+encodeURIComponent(pair)+"&tf="+encodeURIComponent(tf);
   var response=await fetch(url,{method:"GET",cache:"no-store",headers:{"Accept":"application/json"}});
   var payload=await response.json();
   if(!response.ok||!Array.isArray(payload.values))throw new Error(payload.error||"Market data unavailable.");
   if(payload.stale||payload.marketDataType==="UNAVAILABLE")throw new Error("DATA UNAVAILABLE · Provider returned stale or unavailable candles.");
   var all=validCandles(payload.values),interval=TF_MS[tf],now=Date.now();
   // Remove the still-forming candle. The last closed candle must also be recent enough for this timeframe.
   var closed=all.filter(function(c){return c.time+interval<=now+5000;});
   if(closed.length<60)throw new Error("DATA UNAVAILABLE · Fewer than 60 closed candles are available.");
   var latest=closed[closed.length-1],age=now-latest.time;
   if(age>(interval*2+120000))throw new Error("DATA UNAVAILABLE · Latest closed candle is too old ("+Math.round(age/60000)+" minutes).");
   candles=closed.slice(-100);lastRequest={pair:pair,tf:tf,profile:profile,provider:payload.provider||"Unknown",generatedAt:new Date().toISOString(),candleTime:latest.datetime};
   lastSetup=analyze(candles,pair,profile,selectedIndicators());
   lastSetup.meta={pair:pair,tf:tf,profile:profile,provider:lastRequest.provider,cache:payload.cache||"unknown",candleTime:latest.datetime,generatedAt:lastRequest.generatedAt};
   renderSetup();status("Analysis complete. "+(lastSetup.direction==="NO TRADE"?"No valid trade setup was confirmed.":"Verified candle analysis rendered."),false);
   $("dvs-redraw").disabled=false;
  }catch(e){candles=null;lastSetup=null;$("dvs-result").hidden=true;status(e.message||"Setup generation failed.",true);}
  finally{setBusy(false);}
 });
 $("dvs-redraw").addEventListener("click",function(){if(!candles||!lastSetup)return;lastSetup=analyze(candles,lastRequest.pair,lastRequest.profile,selectedIndicators());lastSetup.meta=Object.assign({},lastRequest);renderSetup();status("Visual settings applied using the same fetched candles. No additional market-data request was made.");});
 function renderSetup(){
  var s=lastSetup,r=s.result,m=s.metrics,pair=lastRequest.pair;
  $("dvs-result").hidden=false;$("dvs-title").textContent=pair+" · "+TF_LABEL[lastRequest.tf]+" · "+lastRequest.profile.toUpperCase();
  $("dvs-direction").textContent=s.direction;$("dvs-direction").className="dvs-"+(s.direction==="BUY"?"buy":s.direction==="SELL"?"sell":"wait");
  $("dvs-meta").textContent="Provider: "+s.meta.provider+" · Closed candle: "+s.meta.candleTime+" · Generated: "+new Date(s.meta.generatedAt).toLocaleString("en-GB",{timeZone:"Africa/Lagos"})+" WAT · "+(m.volumeAvailable?"Provider volume available":"Volume unavailable from provider");
  drawChart($("dvs-canvas"),candles,s,selectedIndicators(),pair);
 }
 $("dvs-download").addEventListener("click",function(){var c=$("dvs-canvas");var a=document.createElement("a");a.download="DAGBO-"+lastRequest.pair+"-"+lastRequest.tf+"-DUM-SETUP.png";a.href=c.toDataURL("image/png");a.click();});
 $("dvs-save").addEventListener("click",function(){if(!lastSetup)return;var c=$("dvs-canvas"),item={id:Date.now(),meta:lastSetup.meta,direction:lastSetup.direction,result:lastSetup.result,indicators:selectedIndicators(),image:c.toDataURL("image/png")};historyWrite(item);status("Setup saved in this browser’s local history.");});
 function renderHistory(){
  var box=$("dvs-history"),items=historyRead();box.hidden=!box.hidden;
  if(box.hidden)return;
  box.innerHTML="<strong>Saved setups</strong>"+(items.length?items.map(function(x){return '<button type="button" class="dvs-history-item" data-id="'+x.id+'"><b>'+esc(x.meta.pair)+' · '+esc(TF_LABEL[x.meta.tf]||x.meta.tf)+'</b><span>'+esc(x.direction)+' · '+esc(x.meta.generatedAt)+'</span></button>';}).join(""):"<p>No saved setups yet.</p>");
  box.querySelectorAll("[data-id]").forEach(function(b){b.addEventListener("click",function(){var x=historyRead().filter(function(y){return String(y.id)===b.getAttribute("data-id");})[0];if(!x)return;var im=new Image();im.onload=function(){var c=$("dvs-canvas"),ctx=c.getContext("2d");ctx.clearRect(0,0,c.width,c.height);ctx.drawImage(im,0,0,c.width,c.height);$("dvs-result").hidden=false;$("dvs-title").textContent=x.meta.pair+" · "+(TF_LABEL[x.meta.tf]||x.meta.tf)+" · SAVED";$("dvs-direction").textContent=x.direction;$("dvs-meta").textContent="Saved setup · "+x.meta.generatedAt+" · "+x.meta.provider;};im.src=x.image;});});
 }
}
function drawChart(canvas,candles,setup,indicators,pair){
 var ctx=canvas.getContext("2d"),w=canvas.width,h=canvas.height,metrics=setup.metrics,levels=setup.structure;
 ctx.clearRect(0,0,w,h);ctx.fillStyle="#050607";ctx.fillRect(0,0,w,h);
 var left=72,right=1050,top=76,bottom=510,plotW=right-left,plotH=bottom-top;
 ctx.fillStyle="#f4f4f5";ctx.font="bold 27px Arial";ctx.fillText("DAGBO SIGNAL  /  DUM VISUAL SETUP",left,36);
 ctx.fillStyle="#9ca3af";ctx.font="16px Arial";ctx.fillText(pair+" · "+setup.meta.tf.toUpperCase()+" · "+setup.meta.profile.toUpperCase()+" · "+setup.meta.provider,left,60);
 var min=Math.min.apply(null,candles.map(function(c){return c.low;})),max=Math.max.apply(null,candles.map(function(c){return c.high;})),pad=(max-min)*.08||Math.abs(max)*.001;min-=pad;max+=pad;
 function y(v){return bottom-(v-min)/(max-min)*plotH;}function x(i){return left+(i+.5)*plotW/candles.length;}
 ctx.strokeStyle="#22272e";ctx.lineWidth=1;for(var g=0;g<=5;g++){var yy=top+g*plotH/5;ctx.beginPath();ctx.moveTo(left,yy);ctx.lineTo(right,yy);ctx.stroke();var price=max-(max-min)*g/5;ctx.fillStyle="#a1a1aa";ctx.font="14px Arial";ctx.fillText(fmt(price,pair),right+12,yy+5);}
 var step=plotW/candles.length,cw=Math.max(2,Math.min(11,step*.66));
 candles.forEach(function(c,i){var xx=x(i),up=c.close>=c.open;ctx.strokeStyle=up?"#e5e7eb":"#777d86";ctx.fillStyle=up?"#e5e7eb":"#777d86";ctx.beginPath();ctx.moveTo(xx,y(c.high));ctx.lineTo(xx,y(c.low));ctx.stroke();var yy=Math.min(y(c.open),y(c.close)),hh=Math.max(1,Math.abs(y(c.open)-y(c.close)));ctx.fillRect(xx-cw/2,yy,cw,hh);});
 function line(arr,label,dash){ctx.beginPath();var started=false;arr.forEach(function(v,i){if(v===null||!Number.isFinite(v))return;var xx=x(i),yy=y(v);if(!started){ctx.moveTo(xx,yy);started=true;}else ctx.lineTo(xx,yy);});if(started){ctx.strokeStyle="#cbd5e1";ctx.lineWidth=1.5;ctx.setLineDash(dash||[]);ctx.stroke();ctx.setLineDash([]);}}
 indicators.forEach(function(name){if(/^EMA /.test(name)){var p=Number(name.split(" ")[1]);line(metrics.ema[p],name);}else if(name==="Bollinger Bands"){line(metrics.bb.upper,"BB");line(metrics.bb.mid,"BB");line(metrics.bb.lower,"BB");}else if(name==="VWAP"&&metrics.vwap.some(function(v){return v!==null;}))line(metrics.vwap,"VWAP");});
 function level(v,label){if(!Number.isFinite(v))return;var yy=y(v);ctx.strokeStyle="#737373";ctx.setLineDash([8,6]);ctx.beginPath();ctx.moveTo(left,yy);ctx.lineTo(right,yy);ctx.stroke();ctx.setLineDash([]);ctx.fillStyle="#d4d4d8";ctx.font="14px Arial";ctx.fillText(label+" "+fmt(v,pair),left+8,yy-7);}
 level(levels.support,"SUPPORT");level(levels.resistance,"RESISTANCE");
 if(levels.bos)level(levels.bos.level,"BOS "+levels.bos.direction);
 if(levels.sweep)level(levels.sweep.level,"LIQUIDITY SWEEP");
 if(levels.fvg){ctx.fillStyle="rgba(148,163,184,.16)";ctx.fillRect(left,y(levels.fvg.high),plotW,Math.max(2,y(levels.fvg.low)-y(levels.fvg.high)));ctx.fillStyle="#cbd5e1";ctx.fillText("FVG "+levels.fvg.direction,left+12,y(levels.fvg.high)+18);}
 var r=setup.result,valid=setup.direction!=="NO TRADE"&&Number.isFinite(r.entry)&&Number.isFinite(r.stopLoss)&&Number.isFinite(r.takeProfit);
 if(valid){level(r.entry,"ENTRY");level(r.stopLoss,"STOP LOSS");level(r.takeProfit,"TP1");if(Number.isFinite(r.tp2))level(r.tp2,"TP2");}
 var panelNames=indicators.filter(function(n){return ["RSI","MACD","ATR","ADX","Stochastic","Volume"].indexOf(n)>=0;}).slice(0,3);
 var panelTop=535,panelHeight=48;
 panelNames.forEach(function(name,pi){
  var yy=panelTop+pi*panelHeight;ctx.strokeStyle="#252a31";ctx.beginPath();ctx.moveTo(left,yy);ctx.lineTo(right,yy);ctx.stroke();
  var values=name==="RSI"?metrics.rsi:name==="MACD"?metrics.macd:name==="ATR"?metrics.atr:name==="ADX"?metrics.adx:name==="Stochastic"?metrics.stoch:candles.map(function(z){return z.volume;});
  var usable=values.map(function(v){return num(v);}).filter(function(v){return v!==null;});
  ctx.fillStyle="#b8bec8";ctx.font="13px Arial";var lastValue=usable.length?usable[usable.length-1]:null;
  ctx.fillText(name+(lastValue===null?" · unavailable":" · "+lastValue.toFixed(2)),left+5,yy+15);
  if(usable.length>1){var lo=Math.min.apply(null,usable),hi=Math.max.apply(null,usable),range=hi-lo||1;ctx.strokeStyle="#d1d5db";ctx.lineWidth=1.3;ctx.beginPath();var started=false;values.forEach(function(v,i){v=num(v);if(v===null)return;var xx=x(i),py=yy+panelHeight-5-(v-lo)/range*(panelHeight-17);if(!started){ctx.moveTo(xx,py);started=true;}else ctx.lineTo(xx,py);});if(started)ctx.stroke();}
 });
 ctx.fillStyle="#9ca3af";ctx.font="12px Arial";ctx.fillText("Candles: "+candles.length+" · "+(metrics.volumeAvailable?"Provider volume available":"Provider volume unavailable")+" · Static analysis snapshot",left,705);
 ctx.fillText("Selected: "+(indicators.join(", ")||"No indicators"),left,725);
 var direction=setup.direction;ctx.fillStyle=direction==="BUY"?"#d4d4d8":direction==="SELL"?"#a1a1aa":"#facc15";ctx.font="bold 20px Arial";ctx.fillText(direction==="NO TRADE"?"NO TRADE":direction, right-180,735);

}
var api={validCandles:validCandles,calc:calc,structure:structure,analyze:analyze,drawChart:drawChart,init:init};
root.DagboVisualSetup=api;
if(typeof module!=="undefined"&&module.exports)module.exports=api;
if(typeof document!=="undefined"){if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init);else init();}
})(typeof globalThis!=="undefined"?globalThis:this);