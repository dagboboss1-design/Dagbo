(function(){
'use strict';
if(document.getElementById('dum-quant-launch'))return;
var css=`
#dum-quant-launch{position:fixed;right:12px;top:calc(58px + env(safe-area-inset-top,0px));z-index:80;border:1px solid #444;background:#111;color:#fff;border-radius:9px;padding:10px 13px;font:700 12px Arial;letter-spacing:.5px}
#dum-quant-panel{position:fixed;z-index:85;right:10px;top:calc(104px + env(safe-area-inset-top,0px));width:min(430px,calc(100vw - 20px));max-height:calc(100dvh - 200px);overflow:auto;background:#0c0d0f;color:#f5f5f5;border:1px solid #303238;border-radius:15px;padding:15px;box-shadow:0 18px 60px #000b;font:13px Arial}
#dum-quant-panel[hidden]{display:none}#dum-quant-panel .dq-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:12px}
#dum-quant-panel .dq-head strong{font-size:15px;letter-spacing:.4px}#dum-quant-panel button,#dum-quant-panel select{background:#17191d;color:#fff;border:1px solid #393d44;border-radius:8px;padding:9px}
#dum-quant-panel .dq-controls{display:grid;grid-template-columns:1fr 1fr;gap:8px}#dum-quant-panel label{display:grid;gap:5px;color:#aeb3bd;font-size:11px}
#dum-quant-panel .dq-actions{display:flex;gap:8px;margin:12px 0}#dum-quant-panel .dq-actions button{flex:1}
#dum-quant-panel #dq-status{color:#aeb3bd;line-height:1.5}#dum-quant-panel #dq-status.error{color:#ff9292}
#dum-quant-panel .dq-card{border:1px solid #303238;border-radius:10px;padding:11px;margin-top:10px}
#dum-quant-panel .dq-direction{font-size:22px;font-weight:800;margin:5px 0}#dum-quant-panel .dq-buy{color:#e5e7eb}#dum-quant-panel .dq-sell{color:#aeb3bd}#dum-quant-panel .dq-wait{color:#f0c674}
#dum-quant-panel .dq-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px}#dum-quant-panel .dq-grid span{display:block;color:#9298a2;font-size:10px}#dum-quant-panel .dq-grid b{display:block;margin-top:3px;font-variant-numeric:tabular-nums}
#dum-quant-panel ul{padding-left:18px;line-height:1.55;color:#c6cad1}#dum-quant-panel .dq-muted{color:#9096a0;font-size:11px;line-height:1.5}
@media(max-width:560px){#dum-quant-panel{left:8px;right:8px;top:calc(100px + env(safe-area-inset-top,0px));width:auto;max-height:calc(100dvh - 190px)}}
`;
var style=document.createElement('style');style.textContent=css;document.head.appendChild(style);
var launch=document.createElement('button');launch.id='dum-quant-launch';launch.type='button';launch.textContent='◈ DUM QUANT';
var panel=document.createElement('section');panel.id='dum-quant-panel';panel.hidden=true;
panel.innerHTML='<div class="dq-head"><strong>DUM QUANT ENGINE</strong><button type="button" id="dq-close" aria-label="Close">×</button></div><div class="dq-controls"><label>Market<select id="dq-pair"><option value="XAUUSD">XAUUSD · GOLD</option><option>EURUSD</option><option>GBPUSD</option><option>USDJPY</option><option>GBPJPY</option><option>AUDUSD</option><option>USDCHF</option><option>XAGUSD</option><option>BTCUSD</option><option>ETHUSD</option></select></label><label>Timeframe<select id="dq-tf"><option value="5">5M</option><option value="15">15M</option><option value="30" selected>30M</option><option value="60">1H</option><option value="240">4H</option><option value="1day">1D</option></select></label></div><div class="dq-actions"><button type="button" id="dq-run">Analyse + backtest</button></div><p id="dq-status" role="status">Uses DAGBO candle data. Analysis is separate from the TradingView embed.</p><div id="dq-output" hidden></div><p class="dq-muted">Quant is an evidence tool, not an auto-trader. No broker orders are placed. Backtests exclude spread, fees and slippage.</p>';
document.body.appendChild(launch);document.body.appendChild(panel);
var $=id=>document.getElementById(id);
launch.addEventListener('click',()=>{panel.hidden=!panel.hidden;});
$('dq-close').addEventListener('click',()=>{panel.hidden=true;});
$('dq-run').addEventListener('click',async()=>{
 var pair=$('dq-pair').value,tf=$('dq-tf').value,button=$('dq-run'),status=$('dq-status'),out=$('dq-output');
 button.disabled=true;button.textContent='Analysing…';status.className='';status.textContent='Fetching verified closed candles…';out.hidden=true;
 try{
  const response=await fetch('/api/market-data?pair='+encodeURIComponent(pair)+'&tf='+encodeURIComponent(tf),{cache:'no-store',headers:{Accept:'application/json'}});
  const data=await response.json();
  if(!response.ok||!Array.isArray(data.values)||data.stale||data.marketDataType==='UNAVAILABLE')throw new Error(data.error||'Market data unavailable. No analysis generated.');
  const interval=({'1':60000,'5':300000,'15':900000,'30':1800000,'60':3600000,'240':14400000,'1day':86400000})[tf],now=Date.now();
  const candles=data.values.filter(c=>{const t=Date.parse(String(c.datetime||'').replace(' ','T')+'Z');return Number.isFinite(t)&&t+interval<=now+5000;});
  if(candles.length<80)throw new Error('DATA UNAVAILABLE · Fewer than 80 closed candles.');
  const latest=Date.parse(String(candles[candles.length-1].datetime).replace(' ','T')+'Z');
  if(now-latest>interval*2+120000)throw new Error('DATA UNAVAILABLE · Latest closed candle is stale.');
  const analysisResponse=await fetch('/api/chart',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({pair,timeframe:tf,provider:data.provider||'Unknown',candles:candles.slice(-500)})});
  const result=await analysisResponse.json();if(!analysisResponse.ok)throw new Error(result.error||'Quant analysis failed.');
  const a=result.analysis,b=result.backtest,dir=a.direction==='BUY'?'buy':a.direction==='SELL'?'sell':'wait';
  const fmt=v=>Number.isFinite(Number(v))?Number(v).toFixed(pair==='XAUUSD'||pair==='XAGUSD'?2:5):'—';const esc=v=>String(v==null?'':v).replace(/[&<>]/g,function(c){return c==='&'?'&amp;':c==='<'?'&lt;':'&gt;'});','<':'&lt;','>':'&gt;','\"':'&quot;',\"'\":'&#39;'}[c];});
  out.innerHTML='<div class="dq-card"><div class="dq-muted">'+esc(a.pair)+' · '+esc(a.timeframe)+' · '+esc(a.provider)+'</div><div class="dq-direction dq-'+dir+'">'+a.direction+'</div><div class="dq-grid"><div><span>Confluence</span><b>'+a.score+'/100</b></div><div><span>Confirmations</span><b>'+a.confirmations+' · Opposing '+a.opposingVotes+'</b></div><div><span>RSI 14</span><b>'+fmt(a.indicators.rsi14)+'</b></div><div><span>ATR 14</span><b>'+fmt(a.indicators.atr14)+'</b></div></div><p class="dq-muted">Last closed candle: '+new Date(a.candleTime).toLocaleString('en-GB',{timeZone:'Africa/Lagos'})+' WAT</p></div>'+
  (a.levels?'<div class="dq-card"><b>Setup candidate · not an order</b><div class="dq-grid"><div><span>Entry</span><b>'+fmt(a.levels.entry)+'</b></div><div><span>Stop loss</span><b>'+fmt(a.levels.stopLoss)+'</b></div><div><span>TP1 · 1R</span><b>'+fmt(a.levels.takeProfit1)+'</b></div><div><span>TP2 · 2R</span><b>'+fmt(a.levels.takeProfit2)+'</b></div><div><span>TP3 · 3R</span><b>'+fmt(a.levels.takeProfit3)+'</b></div></div></div>':'')+
  '<div class="dq-card"><b>Evidence audit</b><ul>'+a.evidence.map(e=>'<li><b>'+e.name+':</b> '+e.value+' — '+e.detail+'</li>').join('')+'</ul>'+(a.blockers.length?'<b>Why no trade / caution</b><ul>'+a.blockers.map(x=>'<li>'+x+'</li>').join('')+'</ul>':'')+'</div>'+
  '<div class="dq-card"><b>Historical baseline backtest</b><div class="dq-grid"><div><span>Trades</span><b>'+b.trades+'</b></div><div><span>Win rate</span><b>'+(b.winRate===null?'—':b.winRate+'%')+'</b></div><div><span>Net R</span><b>'+b.netR+'</b></div><div><span>Average R</span><b>'+(b.averageR===null?'—':b.averageR)+'</b></div></div><p class="dq-muted">'+b.method+'</p></div>'+
  '<p class="dq-muted">'+a.limitations.join(' ')+'</p>';
  out.hidden=false;status.textContent='Quant audit complete. This is a research result, not a live execution signal.';
 }catch(error){status.className='error';status.textContent=error.message||'Quant analysis unavailable.';out.hidden=true;}
 finally{button.disabled=false;button.textContent='Analyse + backtest';}
});
})();