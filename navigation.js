(function(){
  if(document.getElementById('dagboSideMenu')) return;
  var items=[
    ['⌂','Home','index.html'],['↗','Signals','signals.html'],['⌁','Chart','chart.html'],
    ['↺','Trade Replay','replay.html'],['⌁','DUM Quant Lab','quant.html'],['▤','Market News','news.html'],['◈','BOSS1','boss1.html'],
    ['✳','AI Commander','ai.html'],['▧','Journal','journal.html'],['◫','Market Heatmap','market-heatmap.html'],
    ['🔔','Smart Alerts','alerts.html'],['⚙','Settings','settings.html']
  ];
  var style=document.createElement('style');
  style.textContent=`
  #dagboMenuButton{position:fixed;top:calc(10px + env(safe-area-inset-top,0px));left:12px;z-index:9900;width:38px;height:38px;border:1px solid #222;border-radius:10px;background:#0D0D0D;color:#FFFFFF;display:flex;align-items:center;justify-content:center;box-shadow:none;cursor:pointer;-webkit-tap-highlight-color:transparent;transition:border-color .15s ease,background .15s ease}
  #dagboMenuButton:hover{border-color:#00FF88;background:#111}
  #dagboMenuButton svg{width:20px;height:20px}
  #dagboMenuShade{position:fixed;inset:0;z-index:9901;background:rgba(0,0,0,.72);backdrop-filter:blur(4px);opacity:0;visibility:hidden;transition:opacity .22s,visibility .22s}
  #dagboSideMenu{position:fixed;z-index:9902;left:0;top:0;bottom:0;width:min(80vw,290px);padding:calc(16px + env(safe-area-inset-top,0px)) 0 calc(14px + env(safe-area-inset-bottom,0px));background:#0D0D0D;color:#FFFFFF;border-right:1px solid #222;box-shadow:16px 0 48px rgba(0,0,0,.85);transform:translateX(-103%);transition:transform .24s cubic-bezier(.16,1,.3,1);display:flex;flex-direction:column;overflow:hidden}
  body.dagbo-menu-open #dagboMenuShade{opacity:1;visibility:visible}
  body.dagbo-menu-open #dagboSideMenu{transform:translateX(0)}
  #dagboSideMenu .dm-head{display:flex;align-items:center;justify-content:space-between;padding:0 16px 14px;border-bottom:1px solid #222;font-size:15px;font-weight:700;letter-spacing:.3px}
  #dagboSideMenu .dm-brand{display:flex;align-items:center;gap:10px}
  #dagboSideMenu .dm-mark{width:26px;height:26px;display:block;border-radius:50%;overflow:hidden;border:1px solid #222}#dagboSideMenu .dm-mark img{width:100%;height:100%;display:block}
  #dagboSideMenu .dm-close{width:34px;height:34px;border:1px solid #222;border-radius:10px;background:#111;color:#fff;font-size:20px;line-height:1;cursor:pointer}
  #dagboSideMenu .dm-close:hover{border-color:#00FF88;color:#00FF88}
  #dagboSideMenu .dm-list{overflow-y:auto;padding:8px;overscroll-behavior:contain}
  #dagboSideMenu .dm-link{min-height:44px;display:flex;align-items:center;gap:12px;padding:0 12px;border-radius:10px;color:#AAAAAA;text-decoration:none;font-size:14px;font-weight:500;transition:background .15s ease,color .15s ease}
  #dagboSideMenu .dm-link:hover{background:#111;color:#FFFFFF}
  #dagboSideMenu .dm-link.dm-current{background:rgba(0,255,136,.12);color:#00FF88;font-weight:600}
  #dagboSideMenu .dm-icon{width:22px;flex:none;text-align:center;font-size:16px;color:inherit}
  #dagboSideMenu .dm-separator{height:1px;background:#222;margin:10px 16px}
  #dagboSideMenu .dm-foot{margin-top:auto;padding:12px 18px 0;color:#666666;font-size:11px;letter-spacing:.08em;text-transform:uppercase}
  @media(min-width:700px){#dagboSideMenu{width:290px}}
  `;
  document.head.appendChild(style);
  var button=document.createElement('button');button.id='dagboMenuButton';button.type='button';button.setAttribute('aria-label','Open navigation');
  button.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h10"/></svg>';
  var shade=document.createElement('div');shade.id='dagboMenuShade';
  var panel=document.createElement('aside');panel.id='dagboSideMenu';panel.setAttribute('aria-label','Main navigation');
  var current=location.pathname.split('/').pop()||'index.html';
  var links=items.map(function(item){return '<a class="dm-link '+(current===item[2]?'dm-current':'')+'" href="'+item[2]+'"><span class="dm-icon">'+item[0]+'</span><span>'+item[1]+'</span></a>'}).join('');
  panel.innerHTML='<div class="dm-head"><div class="dm-brand"><span class="dm-mark"><img src="icons/dagbo-orbit.svg" alt=""></span><span>DAGBO SIGNAL</span></div><button class="dm-close" type="button" aria-label="Close navigation">×</button></div><nav class="dm-list">'+links+'</nav><div class="dm-separator"></div><div class="dm-foot">SIGNAL WEY NO DEY LIE</div>';
  var closeButton=panel.querySelector('.dm-close');
  function open(){try{document.body.classList.add('dagbo-menu-open');button.setAttribute('aria-expanded','true');if(closeButton)closeButton.focus();}catch(_){}}
  function close(){try{var wasOpen=document.body.classList.contains('dagbo-menu-open');document.body.classList.remove('dagbo-menu-open');button.setAttribute('aria-expanded','false');if(wasOpen&&button)button.focus();}catch(_){}}
  button.setAttribute('aria-controls','dagboSideMenu');button.setAttribute('aria-expanded','false');
  panel.setAttribute('role','dialog');panel.setAttribute('aria-modal','true');
  button.addEventListener('click',open);shade.addEventListener('click',close);closeButton.addEventListener('click',close);
  panel.querySelectorAll('.dm-link').forEach(function(link){link.addEventListener('click',close)});
  document.addEventListener('keydown',function(e){
    if(e.key==='Escape'&&document.body.classList.contains('dagbo-menu-open'))close();
    if(e.key==='Tab'&&document.body.classList.contains('dagbo-menu-open')){
      var focusable=panel.querySelectorAll('button:not([disabled]),a[href]');
      if(!focusable.length)return;
      var first=focusable[0],last=focusable[focusable.length-1];
      if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus()}
      else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus()}
    }
  });
  document.body.appendChild(button);document.body.appendChild(shade);document.body.appendChild(panel);
  document.querySelectorAll(".dg-brand").forEach(function(el){if(!el.querySelector(".dagbo-inline-mark")){var img=document.createElement("img");img.className="dagbo-inline-mark";img.src="icons/dagbo-orbit.svg";img.alt="";img.style.cssText="width:24px;height:24px;vertical-align:middle;margin-right:8px;border-radius:50%";el.prepend(img)}});
  /* DAGBO orbit loading mark: brief non-blocking fade-out once DOM is ready. */
  if(document.readyState==="loading"&&!document.getElementById("dagboOrbitLoader")){
    var loaderStyle=document.createElement("style");
    loaderStyle.textContent="@keyframes dagboOrbitSpin{to{transform:rotate(360deg)}}#dagboOrbitLoader{position:fixed;inset:0;z-index:10050;background:#000;display:grid;place-items:center;opacity:1;transition:opacity .18s ease;pointer-events:none}#dagboOrbitLoader .orbit{width:68px;height:68px;border:1.5px solid #292a2d;border-radius:50%;position:relative;animation:dagboOrbitSpin 1.2s linear infinite}#dagboOrbitLoader .orbit:before{content:'';position:absolute;width:9px;height:9px;background:#fff;border-radius:50%;left:50%;top:50%;transform:translate(-50%,-50%)}#dagboOrbitLoader .orbit:after{content:'';position:absolute;width:7px;height:7px;background:#fff;border-radius:50%;left:50%;top:-4px;transform:translateX(-50%)}@media(prefers-reduced-motion:reduce){#dagboOrbitLoader .orbit{animation:none}}";
    document.head.appendChild(loaderStyle);
    var loader=document.createElement("div");loader.id="dagboOrbitLoader";loader.setAttribute("aria-label","Loading DAGBO");loader.innerHTML='<div class="orbit" role="img" aria-label="DAGBO loading"></div>';
    document.body.appendChild(loader);
    function hideDagboLoader(){loader.style.opacity="0";setTimeout(function(){if(loader.parentNode)loader.parentNode.removeChild(loader)},200)}
    document.addEventListener("DOMContentLoaded",hideDagboLoader,{once:true});
    window.addEventListener("load",hideDagboLoader,{once:true});
    window.addEventListener("pageshow",hideDagboLoader);
    setTimeout(hideDagboLoader,600);
  }

})();