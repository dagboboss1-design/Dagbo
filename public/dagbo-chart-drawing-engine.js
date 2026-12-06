(function(root){
  "use strict";
  function create(options){
    options=options||{};
    var chart=options.chart,series=options.series,container=options.container;
    if(!chart||!series||!container)throw new Error("DAGBO drawing engine requires chart, candle series and container");
    var key="dagbo_drawings_v1",activeTool="cursor",pending=[],drawings=[],svg,uid=0;
    var pair=options.pair||"XAUUSD",interval=options.interval||"15";
    function read(){try{var all=JSON.parse(localStorage.getItem(key)||"{}");drawings=Array.isArray(all[pair+"_"+interval])?all[pair+"_"+interval]:[];}catch(e){drawings=[];}}
    function save(){try{var all=JSON.parse(localStorage.getItem(key)||"{}");all[pair+"_"+interval]=drawings;localStorage.setItem(key,JSON.stringify(all));}catch(e){}}
    function point(x,y){var rect=container.getBoundingClientRect(),time=chart.timeScale().coordinateToTime(x-rect.left),price=series.coordinateToPrice(y-rect.top);if(time==null||!Number.isFinite(price))return null;var ts=typeof time==="object"?(time.timestamp||Math.floor(Date.UTC(time.year,time.month-1,time.day)/1000)):Number(time);if(!Number.isFinite(ts))return null;return {time:ts,price:Number(price)};}
    function xy(p){var x=chart.timeScale().timeToCoordinate(p.time),y=series.priceToCoordinate(p.price);if(x==null||y==null)return null;return {x:x,y:y};}
    function node(name,attrs){var el=document.createElementNS("http://www.w3.org/2000/svg",name);Object.keys(attrs||{}).forEach(function(k){el.setAttribute(k,attrs[k]);});return el;}
    function render(){
      if(!svg)return;svg.innerHTML="";
      drawings.forEach(function(d){var a=xy(d.points[0]),b=d.points[1]?xy(d.points[1]):null;if(!a)return;var color=d.color||"#d6d9e0",g=node("g",{"data-id":d.id});
        if(d.type==="hline"){g.appendChild(node("line",{x1:0,y1:a.y,x2:container.clientWidth,y2:a.y,stroke:color,"stroke-width":1.5,"stroke-dasharray":"5 4"}));}
        else if(b&&d.type==="rectangle"){g.appendChild(node("rect",{x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(b.x-a.x),height:Math.abs(b.y-a.y),fill:color,"fill-opacity":".10",stroke:color,"stroke-width":1.5}));}
        else if(b&&d.type==="fib"){[0,0.236,0.382,0.5,0.618,0.786,1].forEach(function(level){var y=a.y+(b.y-a.y)*level,line=node("line",{x1:Math.min(a.x,b.x),y1:y,x2:Math.max(a.x,b.x),y2:y,stroke:color,"stroke-width":1,"stroke-opacity":level===0||level===1?"1":".7"});g.appendChild(line);var tx=node("text",{x:Math.max(a.x,b.x)+5,y:y-3,fill:color,"font-size":"10"});tx.textContent=(level*100).toFixed(1)+"%";g.appendChild(tx);});}else if(b){g.appendChild(node("line",{x1:a.x,y1:a.y,x2:b.x,y2:b.y,stroke:color,"stroke-width":2}));}
        if(d.label){var t=node("text",{x:(b?b.x:a.x)+6,y:(b?b.y:a.y)-7,fill:color,"font-size":"12","font-family":"Arial"});t.textContent=d.label;g.appendChild(t);}
        svg.appendChild(g);
      });
    }
    function add(type,points,label,color){var d={id:"dg"+(++uid)+"_"+Date.now(),type:type,points:points,label:label||"",color:color||"#d6d9e0",createdAt:new Date().toISOString()};drawings.push(d);save();render();return d;}
    function setTool(tool){activeTool=tool;pending=[];container.dataset.dagboTool=tool;}
    function onDown(e){if(activeTool==="cursor")return;var p=point(e.clientX,e.clientY);if(!p)return;pending.push(p);if(activeTool==="hline"){add("hline",[p],"");pending=[];}else if(pending.length===2){add(activeTool,pending,activeTool==="fib"?"Fibonacci":"");pending=[];}}
    function makeSvg(){svg=node("svg",{width:"100%",height:"100%",style:"position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible;z-index:8"});container.appendChild(svg);}
    container.style.position="relative";makeSvg();read();render();container.addEventListener("pointerdown",onDown);
    chart.timeScale().subscribeVisibleTimeRangeChange(render);window.addEventListener("resize",render);
    return {
      setTool:setTool,
      add:add,
      clear:function(){drawings=[];save();render();},
      remove:function(id){drawings=drawings.filter(function(d){return d.id!==id;});save();render();},
      list:function(){return JSON.parse(JSON.stringify(drawings));},
      drawAnalysis:function(payload){
        payload=payload||{};var made=[];
        [["entry","ENTRY"],["stopLoss","STOP LOSS"],["tp1","TP1"],["tp2","TP2"],["tp3","TP3"],["invalidation","INVALIDATION"]].forEach(function(pair){var v=Number(payload[pair[0]]);if(Number.isFinite(v)&&v>0)made.push(add("hline",[{time:payload.time||Math.floor(Date.now()/1000),price:v}],pair[1],pair[0]==="stopLoss"||pair[0]==="invalidation"?"#ef5350":pair[0]==="entry"?"#d6d9e0":"#26a69a"));});
        (Array.isArray(payload.annotations)?payload.annotations:[]).forEach(function(a){if(a&&a.type&&Array.isArray(a.points)&&a.points.length)made.push(add(a.type,a.points,a.label||"",a.color));});
        return made;
      },
      setMarket:function(nextPair,nextInterval){pair=nextPair||pair;interval=nextInterval||interval;pending=[];read();render();},
      destroy:function(){container.removeEventListener("pointerdown",onDown);window.removeEventListener("resize",render);if(svg&&svg.parentNode)svg.parentNode.removeChild(svg);}
    };
  }
  root.DAGBO_CHART_DRAWINGS={create:create};
})(typeof window!=="undefined"?window:this);
