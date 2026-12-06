(function(root){
  "use strict";
  var chart=null,candleSeries=null,volumeSeries=null,drawings=null,lastPair="",lastInterval="",refreshTimer=null,requestSeq=0,resizeHandler=null;
  function label(tf){return ({5:"5m",15:"15m",30:"30m",60:"1h",240:"4h",D:"1D",W:"1W"})[tf]||tf;}
  function stamp(raw){var value=String(raw||"").replace(" ","T");if(!/(Z|[+-]\d\d:\d\d)$/.test(value))value+="Z";return Math.floor(Date.parse(value)/1000);}
  function mount(pair,interval){
    var host=document.getElementById("tradingview_chart");if(!host||!root.LightweightCharts)return false;
    if(refreshTimer)clearInterval(refreshTimer);if(resizeHandler)root.removeEventListener("resize",resizeHandler);if(drawings&&drawings.destroy)drawings.destroy();drawings=null;if(chart&&chart.remove){chart.remove();chart=null;}
    lastPair=pair;lastInterval=interval;host.innerHTML="";
    chart=root.LightweightCharts.createChart(host,{width:host.clientWidth,height:host.clientHeight,layout:{background:{type:"solid",color:"#0d111b"},textColor:"#aeb7c6",fontFamily:"Inter, system-ui, sans-serif"},grid:{vertLines:{color:"#202735",style:1},horzLines:{color:"#202735",style:1}},rightPriceScale:{borderColor:"#30394a",minimumWidth:64},timeScale:{borderColor:"#30394a",timeVisible:true,secondsVisible:false},crosshair:{mode:1,vertLine:{color:"#7d8798",width:1,style:2,labelBackgroundColor:"#30394a"},horzLine:{color:"#7d8798",width:1,style:2,labelBackgroundColor:"#30394a"}},handleScroll:true,handleScale:true});
    candleSeries=chart.addSeries(root.LightweightCharts.CandlestickSeries,{upColor:"#26a69a",downColor:"#ef5350",borderUpColor:"#26a69a",borderDownColor:"#ef5350",wickUpColor:"#26a69a",wickDownColor:"#ef5350",priceLineVisible:true});
    volumeSeries=chart.addSeries(root.LightweightCharts.HistogramSeries,{priceFormat:{type:"volume"},priceScaleId:"volume",lastValueVisible:false,priceLineVisible:false});
    chart.priceScale("volume").applyOptions({scaleMargins:{top:.82,bottom:0},visible:false});
    resizeHandler=function(){if(chart)chart.applyOptions({width:host.clientWidth,height:host.clientHeight});};
    root.addEventListener("resize",resizeHandler);
    var loading=document.getElementById("chartLoading");loading.textContent="Loading "+pair+" · "+label(interval)+"…";loading.classList.remove("hidden");var quoteSymbol=document.getElementById("chartQuoteSymbol");if(quoteSymbol)quoteSymbol.textContent=pair+" · "+label(interval);var quotePrice=document.getElementById("chartLastPrice");if(quotePrice)quotePrice.textContent="—";var quoteChange=document.getElementById("chartChange");if(quoteChange)quoteChange.textContent="Updating market data";
    var providerTf=({D:"1day",W:"1week"}[interval]||interval),seq=++requestSeq,firstLoad=true;
    function refresh(){fetch("/api/market-data?pair="+encodeURIComponent(pair)+"&tf="+encodeURIComponent(providerTf),{cache:"no-store"})
      .then(function(r){return r.json().then(function(d){if(!r.ok||d.stale)throw new Error(d.error||"Market data unavailable");return d;});})
      .then(function(data){if(seq!==requestSeq)return;
        var bars=(data.values||[]).map(function(b){return {time:stamp(b.datetime),open:Number(b.open),high:Number(b.high),low:Number(b.low),close:Number(b.close),volume:Number(b.volume||0)};})
          .filter(function(b){return Number.isFinite(b.time)&&[b.open,b.high,b.low,b.close].every(Number.isFinite)&&b.open>0&&b.low>0&&b.high>=Math.max(b.open,b.close)&&b.low<=Math.min(b.open,b.close);})
          .sort(function(a,b){return a.time-b.time;}).filter(function(b,i,a){return !i||b.time>a[i-1].time;});
        if(!bars.length)throw new Error("No valid OHLC candles returned");
        candleSeries.setData(bars);volumeSeries.setData(bars.map(function(b){return {time:b.time,value:b.volume,color:b.close>=b.open?"rgba(38,166,154,.45)":"rgba(239,83,80,.45)"};}));
        if(firstLoad){chart.timeScale().fitContent();firstLoad=false;}loading.classList.add("hidden");
        var intervalMs=({5:300000,15:900000,30:1800000,60:3600000,240:14400000,D:86400000,W:604800000})[interval]||900000;
        var snap={pair:pair,interval:interval,source:data.provider||"DAGBO market-data service",marketDataType:data.assetType||(data.failover?"BACKUP":"DIRECT"),fetchedAt:new Date().toISOString(),timezone:"UTC",candles:bars.slice(-250).map(function(b){return Object.assign({},b,{isClosed:b.time*1000+intervalMs<=Date.now()});})};
        try{localStorage.setItem("dagbo_chart_candle_snapshot",JSON.stringify(snap));}catch(e){}
        var status=document.getElementById("dumChartStatus");if(status)status.textContent="Connected · "+bars.length+" candles loaded from "+snap.source+".";
        if(drawings)drawings.setMarket(pair,interval);
        var quote=document.getElementById("chartLastPrice"),change=document.getElementById("chartChange");if(quote){var last=bars[bars.length-1],previous=bars.length>1?bars[bars.length-2].close:last.open,delta=last.close-previous,pct=previous?delta/previous*100:0;quote.textContent=last.close.toFixed(last.close<10?5:2);quote.className=delta>=0?"positive":"negative";if(change){change.textContent=(delta>=0?"+":"")+delta.toFixed(last.close<10?5:2)+" ("+(pct>=0?"+":"")+pct.toFixed(2)+"%) · latest candle";change.style.color=delta>=0?"#26a69a":"#ef5350";}}
        var source=document.getElementById("chartSource");if(source)source.textContent=(data.provider||"DAGBO market data")+" · "+bars.length+" candles";
        root.DAGBO_NATIVE_CHART_INSTANCE={chart:chart,series:candleSeries,drawings:drawings,pair:pair,interval:interval};
      })
      .catch(function(e){if(seq!==requestSeq)return;loading.textContent="Chart data unavailable: "+e.message;var status=document.getElementById("dumChartStatus");if(status)status.textContent=e.message;});}
    refresh();refreshTimer=setInterval(refresh,60000);
    return true;
  }
  function tools(){
    var bar=document.getElementById("dagboDrawingToolbar");if(!bar)return;
    bar.addEventListener("click",function(e){var b=e.target.closest("button[data-tool]");if(!b||!drawings)return;bar.querySelectorAll("button").forEach(function(x){x.setAttribute("aria-pressed",String(x===b));});drawings.setTool(b.dataset.tool);});
  }
  function init(){tools();root.DAGBO_NATIVE_CHART={mount:function(pair,interval){var ok=mount(pair,interval);setTimeout(initDrawings,350);return ok;},getDrawings:function(){return drawings?drawings.list():[];},drawAnalysis:function(p){return drawings?drawings.drawAnalysis(p):[];},setTool:function(t){if(drawings)drawings.setTool(t);}};}
  function initDrawings(){var host=document.getElementById("tradingview_chart");if(!host||!root.DAGBO_CHART_DRAWINGS)return;var wait=setInterval(function(){if(candleSeries&&chart){clearInterval(wait);if(drawings&&drawings.destroy)drawings.destroy();drawings=root.DAGBO_CHART_DRAWINGS.create({chart:chart,series:candleSeries,container:host,pair:lastPair,interval:lastInterval});root.DAGBO_NATIVE_CHART_INSTANCE={chart:chart,series:candleSeries,drawings:drawings,pair:lastPair,interval:lastInterval};}},100);}
  root.DAGBO_NATIVE_CHART_READY=function(){init();};
})(typeof window!=="undefined"?window:this);
