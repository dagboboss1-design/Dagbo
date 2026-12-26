/* DUM Chart Studio UI + Natural-Language Command Router
 * Connects Direct Chart Interaction, Auto Indicator/Strategy Coding,
 * Historical Strategy Testing, Editable Chart Drawings, and
 * Live Chart Monitoring + Paper-Trade Proposals directly into DUM AI (ai.html).
 */
(function (root) {
  'use strict';

  var S = root.DagboDumStudio;
  if (!S) return;

  var PAIRS = ['XAUUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'GBPJPY', 'AUDUSD', 'USDCAD', 'USDCHF', 'NZDUSD', 'EURJPY', 'EURGBP', 'XAGUSD', 'BTCUSD', 'ETHUSD', 'US100', 'US30', 'US500'];
  var activePair = 'BTCUSD';
  var activeTf = '15';
  var activeStrategy = S.getStrategies()[0];
  var activeCandles = [];
  var activeBacktest = null;
  var activeMeta = { source: '', historicalOnly: false };
  var selectedDrawing = null;
  var chartWidget = null;
  var monitorTimer = null;
  var monitorBusy = false;
  var lastCrossPrice = null;

  function el(id) { return document.getElementById(id); }

  function readAppSettings() {
    try { return JSON.parse(localStorage.getItem('dagbo_settings') || '{}') || {}; } catch (_) { return {}; }
  }

  function showStudioPanel(open, tabName) {
    var panel = el('dumStudioPanel');
    var btn = el('toggleDumStudioBtn');
    if (!panel) return;
    if (open) {
      panel.hidden = false;
      if (btn) btn.classList.add('is-active');
      initChartWidgetIfNeeded();
      if (!activeCandles.length) loadActiveChart(false);
      else if (chartWidget) setTimeout(function () { chartWidget.render(); }, 30);
    } else {
      panel.hidden = true;
      if (btn) btn.classList.remove('is-active');
    }
    if (tabName) switchTab(tabName);
  }

  function switchTab(tabName) {
    var panel = el('dumStudioPanel');
    if (!panel) return;
    panel.querySelectorAll('[data-studio-tab]').forEach(function (b) {
      b.classList.toggle('is-active', b.getAttribute('data-studio-tab') === tabName);
    });
    panel.querySelectorAll('[data-studio-pane]').forEach(function (pane) {
      pane.hidden = pane.getAttribute('data-studio-pane') !== tabName;
    });
    if (tabName === 'chart' && chartWidget) setTimeout(function () { chartWidget.render(); }, 20);
    if (tabName === 'drawings') renderDrawingsPane();
    if (tabName === 'code') renderCodePane();
    if (tabName === 'backtest') renderBacktestPane();
    if (tabName === 'monitor') renderMonitorPane();
  }

  function initChartWidgetIfNeeded() {
    var canvas = el('dumStudioCanvas');
    if (!canvas || chartWidget) return;
    chartWidget = S.createChartWidget(canvas, {
      pair: activePair,
      tf: activeTf,
      onChange: function () { renderDrawingsPane(); },
      onSelectDrawing: function (d) { selectedDrawing = d; renderDrawingsPane(); },
      onCrosshair: function (info) {
        if (!info || !info.candle) return;
        lastCrossPrice = info.price;
        var dp = S.decimalsFor(activePair);
        var ohlc = el('dumStudioOhlc');
        if (ohlc) {
          var c = info.candle;
          ohlc.textContent = S.fmtWat(c.time) + ' · O ' + c.open.toFixed(dp) + ' · H ' + c.high.toFixed(dp) + ' · L ' + c.low.toFixed(dp) + ' · C ' + c.close.toFixed(dp);
        }
      },
      onPriceClick: function (price) {
        lastCrossPrice = price;
        var qBtn = el('dumStudioUsePrice');
        if (qBtn) {
          qBtn.textContent = '+ Alert @ ' + price.toFixed(S.decimalsFor(activePair));
          qBtn.hidden = false;
        }
      }
    });
    if (activeStrategy) chartWidget.setIndicators(activeStrategy.indicators || []);
  }

  async function loadActiveChart(force) {
    initChartWidgetIfNeeded();
    var badge = el('dumStudioFeedBadge');
    if (badge) { badge.textContent = 'Loading…'; badge.className = 'dum-st-badge'; }
    try {
      var data = await S.fetchCandles(activePair, activeTf, 280);
      activeCandles = data.candles || [];
      activeMeta = { source: data.source || '', historicalOnly: Boolean(data.historicalOnly) };
      var pairSel = el('dumStudioPair');
      var tfSel = el('dumStudioTf');
      if (pairSel) pairSel.value = activePair;
      if (tfSel) tfSel.value = activeTf;
      if (badge) {
        badge.textContent = activeMeta.historicalOnly ? 'Historical · Closed' : ('LIVE · ' + (activeCandles.length) + ' bars');
        badge.className = 'dum-st-badge ' + (activeMeta.historicalOnly ? 'is-hist' : 'is-live');
        badge.title = activeMeta.source || '';
      }
      if (chartWidget) {
        chartWidget.setIndicators((activeStrategy && activeStrategy.indicators) || []);
        chartWidget.setData(activePair, activeTf, activeCandles, activeMeta);
        if (force) chartWidget.resetView();
      }
      var lastBar = activeCandles[activeCandles.length - 1];
      var ohlc = el('dumStudioOhlc');
      if (ohlc && lastBar) {
        var dp = S.decimalsFor(activePair);
        ohlc.textContent = activePair + ' ' + (S.TF_LABELS[activeTf] || activeTf) + ' · O ' + lastBar.open.toFixed(dp) + ' · H ' + lastBar.high.toFixed(dp) + ' · L ' + lastBar.low.toFixed(dp) + ' · C ' + lastBar.close.toFixed(dp);
      }
      return data;
    } catch (err) {
      if (badge) { badge.textContent = 'Feed Error'; badge.className = 'dum-st-badge is-err'; }
      throw err;
    }
  }

  function renderDrawingsPane() {
    var listEl = el('dumDrawingsList');
    var editEl = el('dumDrawingEditor');
    if (!listEl || !editEl) return;
    var list = S.getDrawings(activePair);
    var dp = S.decimalsFor(activePair);

    listEl.innerHTML = '';
    if (!list.length) {
      listEl.innerHTML = '<div class="dum-st-muted">No drawings on ' + activePair + ' yet. Use the toolbar or ask DUM: "Draw support at 2640" or "Auto plot OB and FVG".</div>';
    } else {
      list.forEach(function (d, idx) {
        var row = document.createElement('div');
        row.className = 'dum-st-row' + (selectedDrawing && selectedDrawing.id === d.id ? ' is-selected' : '');
        var summary = d.type === 'hline'
          ? Number(d.price).toFixed(dp)
          : (d.type === 'text' ? (d.label || 'Note') : (Number(d.p1).toFixed(dp) + ' → ' + Number(d.p2).toFixed(dp)));
        var btnSel = document.createElement('button');
        btnSel.type = 'button';
        btnSel.className = 'dum-st-row-main';
        btnSel.innerHTML = '<span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:' + (d.color || '#00FF88') + ';margin-right:6px"></span><b>#' + (idx + 1) + ' ' + d.type.toUpperCase() + '</b> · ' + (d.label || '') + ' <span class="dum-st-muted">' + summary + '</span>';
        btnSel.onclick = function () {
          selectedDrawing = d;
          if (chartWidget) chartWidget.selectDrawing(d.id);
          renderDrawingsPane();
        };
        var delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'dum-st-mini-btn is-del';
        delBtn.textContent = '✕';
        delBtn.onclick = function () {
          S.removeDrawing(activePair, d.id);
          if (selectedDrawing && selectedDrawing.id === d.id) selectedDrawing = null;
          if (chartWidget) chartWidget.render();
          renderDrawingsPane();
        };
        row.appendChild(btnSel);
        row.appendChild(delBtn);
        listEl.appendChild(row);
      });
    }

    if (!selectedDrawing) {
      editEl.innerHTML = '<div class="dum-st-muted">Select a drawing on the chart or list above to edit its label, exact price, color, style, or lock state.</div>';
      return;
    }
    var cur = S.getDrawings(activePair).find(function (x) { return x.id === selectedDrawing.id; });
    if (!cur) { selectedDrawing = null; editEl.innerHTML = ''; return; }
    selectedDrawing = cur;

    editEl.innerHTML =
      '<div class="dum-st-edit-grid">' +
        '<label>Label<input id="edDrwLabel" class="dum-st-input" value="' + String(cur.label || '').replace(/"/g, '&quot;') + '"></label>' +
        (cur.type === 'hline'
          ? '<label>Price<input id="edDrwPrice" class="dum-st-input" type="number" step="any" value="' + Number(cur.price).toFixed(dp) + '"></label>'
          : '<label>Price 1<input id="edDrwP1" class="dum-st-input" type="number" step="any" value="' + Number(cur.p1).toFixed(dp) + '"></label>' +
            (cur.type !== 'text' ? '<label>Price 2<input id="edDrwP2" class="dum-st-input" type="number" step="any" value="' + Number(cur.p2).toFixed(dp) + '"></label>' : '')) +
        '<label>Style<select id="edDrwStyle" class="dum-st-input"><option value="solid"' + (cur.style !== 'dashed' ? ' selected' : '') + '>Solid</option><option value="dashed"' + (cur.style === 'dashed' ? ' selected' : '') + '>Dashed</option></select></label>' +
      '</div>' +
      '<div class="dum-st-colors">' + S.COLOR_PALETTE.map(function (hex) {
        return '<button type="button" class="dum-st-swatch' + (cur.color === hex ? ' is-active' : '') + '" data-hex="' + hex + '" style="background:' + hex + '" aria-label="Color ' + hex + '"></button>';
      }).join('') + '</div>' +
      '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">' +
        '<button type="button" class="dum-st-btn is-primary" id="btnSaveDrwEdit">Save Edit</button>' +
        '<button type="button" class="dum-st-btn" id="btnLockDrwEdit">' + (cur.locked ? 'Unlock' : 'Lock') + '</button>' +
        '<button type="button" class="dum-st-btn" id="btnDupDrwEdit">Duplicate</button>' +
        '<button type="button" class="dum-st-btn is-del" id="btnDelDrwEdit">Delete</button>' +
      '</div>';

    editEl.querySelectorAll('.dum-st-swatch').forEach(function (sw) {
      sw.onclick = function () {
        selectedDrawing = S.updateDrawing(activePair, cur.id, { color: sw.getAttribute('data-hex') });
        if (chartWidget) chartWidget.render();
        renderDrawingsPane();
      };
    });
    el('btnSaveDrwEdit').onclick = function () {
      var patch = { label: el('edDrwLabel').value.trim(), style: el('edDrwStyle').value };
      if (cur.type === 'hline' && el('edDrwPrice')) patch.price = Number(el('edDrwPrice').value);
      if (cur.type !== 'hline' && el('edDrwP1')) patch.p1 = Number(el('edDrwP1').value);
      if (cur.type !== 'hline' && cur.type !== 'text' && el('edDrwP2')) patch.p2 = Number(el('edDrwP2').value);
      selectedDrawing = S.updateDrawing(activePair, cur.id, patch);
      if (chartWidget) chartWidget.render();
      renderDrawingsPane();
    };
    el('btnLockDrwEdit').onclick = function () {
      selectedDrawing = S.updateDrawing(activePair, cur.id, { locked: !cur.locked });
      renderDrawingsPane();
    };
    el('btnDupDrwEdit').onclick = function () {
      var copy = Object.assign({}, cur);
      delete copy.id;
      if (copy.type === 'hline') copy.price = Number(copy.price) * 1.001;
      else { copy.p1 = Number(copy.p1) * 1.001; if (copy.p2 != null) copy.p2 = Number(copy.p2) * 1.001; }
      selectedDrawing = S.addDrawing(activePair, copy);
      if (chartWidget) chartWidget.selectDrawing(selectedDrawing.id);
      renderDrawingsPane();
    };
    el('btnDelDrwEdit').onclick = function () {
      S.removeDrawing(activePair, cur.id);
      selectedDrawing = null;
      if (chartWidget) chartWidget.render();
      renderDrawingsPane();
    };
  }

  function renderCodePane() {
    var sel = el('dumStratSelect');
    var codeOut = el('dumStratCodeOut');
    var promptIn = el('dumStratPrompt');
    var modeSel = el('dumStratCodeMode');
    if (!sel || !codeOut) return;
    var list = S.getStrategies();
    sel.innerHTML = list.map(function (st) {
      return '<option value="' + st.id + '"' + (activeStrategy && activeStrategy.id === st.id ? ' selected' : '') + '>' + st.name + '</option>';
    }).join('');
    if (!activeStrategy || !list.some(function (x) { return x.id === activeStrategy.id; })) {
      activeStrategy = list[0];
    }
    if (promptIn && !promptIn.value && activeStrategy) promptIn.value = activeStrategy.prompt || '';
    var mode = (modeSel && modeSel.value) || 'pine';
    codeOut.value = activeStrategy
      ? (mode === 'js' ? (activeStrategy.jsCode || S.generateJsRuleCode(activeStrategy)) : (activeStrategy.pineCode || S.generatePineScript(activeStrategy)))
      : '';
  }

  function renderBacktestPane() {
    var sumEl = el('dumBtSummary');
    var listEl = el('dumBtTrades');
    var eqCanvas = el('dumBtEquityCanvas');
    if (!sumEl || !listEl) return;
    if (!activeBacktest) {
      sumEl.innerHTML = '<div class="dum-st-muted">Pick a strategy and tap <b>Run Backtest</b> to simulate it bar-by-bar on real historical OHLC candles (zero lookahead, worst-case SL-before-TP).</div>';
      listEl.innerHTML = '';
      return;
    }
    var bt = activeBacktest;
    sumEl.innerHTML =
      '<div class="dum-st-kpis">' +
        '<div><span>Strategy</span><b>' + bt.strategyName + '</b></div>' +
        '<div><span>Bars Tested</span><b>' + bt.barsTested + ' (' + bt.pair + ' ' + bt.timeframe + ')</b></div>' +
        '<div><span>Win Rate</span><b class="' + (bt.winRatePct >= 50 ? 'dg-pos' : 'dg-neg') + '">' + bt.winRatePct + '% (' + bt.wins + 'W/' + bt.losses + 'L)</b></div>' +
        '<div><span>Profit Factor</span><b class="' + (bt.profitFactor >= 1 ? 'dg-pos' : 'dg-neg') + '">' + bt.profitFactor + '</b></div>' +
        '<div><span>Net Return</span><b class="' + (bt.netR >= 0 ? 'dg-pos' : 'dg-neg') + '">' + (bt.netR >= 0 ? '+' : '') + bt.netR + 'R (' + (bt.netUsd >= 0 ? '+$' : '-$') + Math.abs(bt.netUsd).toFixed(2) + ')</b></div>' +
        '<div><span>Max Drawdown</span><b class="dg-neg">-' + bt.maxDdR + 'R (-' + bt.maxDdPct + '%)</b></div>' +
      '</div>';
    if (eqCanvas) S.renderEquityCanvas(eqCanvas, bt.equityCurve);

    listEl.innerHTML = '';
    bt.trades.slice().reverse().slice(0, 40).forEach(function (t) {
      var row = document.createElement('button');
      row.type = 'button';
      row.className = 'dum-st-row dum-st-row-btn';
      row.innerHTML =
        '<span><b>' + t.dir + '</b> · ' + t.entry + ' → ' + t.exitPrice + ' <span class="dum-st-muted">(' + t.reason + ')</span></span>' +
        '<span class="' + (t.result === 'WIN' ? 'dg-pos' : 'dg-neg') + '" style="font-weight:800">' + t.result + ' ' + (t.r >= 0 ? '+' : '') + t.r + 'R</span>';
      row.onclick = function () {
        switchTab('chart');
        if (chartWidget) chartWidget.jumpToIdx(t.entryIdx);
      };
      listEl.appendChild(row);
    });
  }

  function renderMonitorPane() {
    var cfg = S.getMonitorCfg();
    var mToggle = el('dumMonEnabled');
    var mPair = el('dumMonPair');
    var mTf = el('dumMonTf');
    var mStrat = el('dumMonStrat');
    var mBal = el('dumMonBalance');
    var mRisk = el('dumMonRisk');
    var propEl = el('dumProposalsList');
    var ptEl = el('dumPaperList');
    var statsEl = el('dumPaperStats');

    if (mToggle) mToggle.checked = Boolean(cfg.enabled);
    if (mPair) mPair.value = cfg.pair || activePair;
    if (mTf) mTf.value = cfg.tf || activeTf;
    if (mStrat) {
      var sList = S.getStrategies();
      mStrat.innerHTML = sList.map(function (st) {
        return '<option value="' + st.id + '"' + (st.id === cfg.strategyId ? ' selected' : '') + '>' + st.name + '</option>';
      }).join('');
    }
    if (mBal) mBal.value = cfg.accountSize || 1000;
    if (mRisk) mRisk.value = cfg.riskPct || 1;

    var pStats = S.getPaperStats();
    if (statsEl) {
      statsEl.innerHTML =
        '<span>Open: <b>' + pStats.open + '</b></span>' +
        '<span>Record: <b>' + pStats.wins + 'W / ' + pStats.losses + 'L</b></span>' +
        '<span>WR: <b>' + (pStats.winRatePct != null ? (pStats.winRatePct + '%') : '—') + '</b></span>' +
        '<span class="' + (pStats.netR >= 0 ? 'dg-pos' : 'dg-neg') + '">Net: <b>' + (pStats.netR >= 0 ? '+' : '') + pStats.netR + 'R</b></span>';
    }

    if (propEl) {
      var pending = S.getProposals().filter(function (x) { return x && x.status === 'PENDING'; });
      propEl.innerHTML = '';
      if (!pending.length) {
        propEl.innerHTML = '<div class="dum-st-muted">No pending paper-trade proposals. Turn Monitor ON or tap <b>Scan Now</b> to evaluate the active strategy.</div>';
      } else {
        pending.forEach(function (p) {
          var card = document.createElement('div');
          card.className = 'dum-st-prop-card';
          card.innerHTML =
            '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap">' +
              '<b>' + p.pair + ' · ' + p.direction + ' (' + p.tf + ')</b>' +
              '<span class="dum-st-badge ' + (p.direction === 'BUY' ? 'is-live' : 'is-err') + '">' + p.rr + ' · $' + p.riskUsd + ' risk</span>' +
            '</div>' +
            '<div class="dum-st-muted" style="font-size:11px;margin:4px 0">Entry ' + p.entry + ' · SL ' + p.sl + ' · TP1 ' + p.tp1 + ' · TP2 ' + p.tp2 + '</div>' +
            '<div class="dum-st-muted" style="font-size:11px;margin-bottom:6px">' + p.strategyName + ' — ' + p.reason + '</div>';
          var acts = document.createElement('div');
          acts.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap';
          var bApp = document.createElement('button');
          bApp.type = 'button'; bApp.className = 'dum-st-btn is-primary'; bApp.textContent = 'Approve Paper';
          bApp.onclick = function () { S.approveProposal(p.id); renderMonitorPane(); };
          var bPlot = document.createElement('button');
          bPlot.type = 'button'; bPlot.className = 'dum-st-btn'; bPlot.textContent = 'Plot';
          bPlot.onclick = function () { plotLevelsOnChart(p); };
          var bWa = document.createElement('a');
          bWa.className = 'dum-st-btn'; bWa.href = S.formatProposalShareUrl(p); bWa.target = '_blank'; bWa.rel = 'noopener noreferrer'; bWa.textContent = 'WhatsApp';
          var bDis = document.createElement('button');
          bDis.type = 'button'; bDis.className = 'dum-st-btn is-del'; bDis.textContent = 'Dismiss';
          bDis.onclick = function () { S.dismissProposal(p.id); renderMonitorPane(); };
          acts.appendChild(bApp); acts.appendChild(bPlot); acts.appendChild(bWa); acts.appendChild(bDis);
          card.appendChild(acts);
          propEl.appendChild(card);
        });
      }
    }

    if (ptEl) {
      var papers = S.getPaperTrades();
      ptEl.innerHTML = '';
      if (!papers.length) {
        ptEl.innerHTML = '<div class="dum-st-muted">No paper trades logged yet. Approve a proposal above to start tracking paper performance.</div>';
      } else {
        papers.slice(0, 20).forEach(function (t) {
          var row = document.createElement('div');
          row.className = 'dum-st-prop-card';
          row.innerHTML =
            '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap">' +
              '<b>' + t.pair + ' · ' + t.direction + ' (' + t.tf + ')</b>' +
              '<span class="dum-st-badge ' + (t.status === 'WIN' ? 'is-live' : t.status === 'LOSS' ? 'is-err' : 'is-hist') + '">' + t.status + (t.status !== 'OPEN' ? (' ' + (t.pnlR >= 0 ? '+' : '') + t.pnlR + 'R') : '') + '</span>' +
            '</div>' +
            '<div class="dum-st-muted" style="font-size:11px;margin-top:3px">Entry ' + t.entry + ' · SL ' + t.sl + ' · TP1 ' + t.tp1 + ' · ' + t.strategyName + '</div>';
          if (t.status === 'OPEN') {
            var cActs = document.createElement('div');
            cActs.style.cssText = 'display:flex;gap:6px;margin-top:6px;flex-wrap:wrap';
            ['WIN', 'LOSS', 'BE'].forEach(function (res) {
              var b = document.createElement('button');
              b.type = 'button';
              b.className = 'dum-st-btn' + (res === 'WIN' ? ' is-primary' : res === 'LOSS' ? ' is-del' : '');
              b.textContent = 'Close ' + res;
              b.onclick = function () { S.closePaperTrade(t.id, res); renderMonitorPane(); };
              cActs.appendChild(b);
            });
            row.appendChild(cActs);
          }
          ptEl.appendChild(row);
        });
      }
    }
  }

  function plotLevelsOnChart(p) {
    activePair = p.pair;
    S.addDrawing(p.pair, { type: 'hline', price: p.entry, color: '#38BDF8', label: p.direction + ' Entry' });
    S.addDrawing(p.pair, { type: 'hline', price: p.sl, color: '#FF4444', label: 'SL', style: 'dashed' });
    S.addDrawing(p.pair, { type: 'hline', price: p.tp1, color: '#00FF88', label: 'TP1' });
    showStudioPanel(true, 'chart');
    loadActiveChart(false);
  }

  async function runMonitorCheck(manual) {
    if (monitorBusy) return null;
    var cfg = S.getMonitorCfg();
    var statusEl = el('dumMonStatus');
    monitorBusy = true;
    try {
      var pair = S.normPair(cfg.pair || activePair);
      var tf = S.normTf(cfg.tf || activeTf);
      var data = await S.fetchCandles(pair, tf, 180);
      if (data.historicalOnly && !manual) {
        if (statusEl) statusEl.textContent = 'Market closed (' + pair + '). Live monitor paused — no fake proposals generated.';
        return null;
      }
      var strat = S.getStrategies().find(function (x) { return x.id === cfg.strategyId; }) || activeStrategy;
      var candles = data.candles || [];
      if (candles.length < 30) return null;
      var evalRes = S.computeSignals(candles, strat);
      // Inspect last 3 closed bars for manual scan, latest closed bar for auto monitor
      var checkFrom = manual ? Math.max(0, candles.length - 12) : Math.max(0, candles.length - 2);
      var created = null;
      for (var i = candles.length - 1; i >= checkFrom; i--) {
        if (evalRes.signals[i]) {
          created = S.createProposalFromTrigger(pair, tf, strat, candles[i], evalRes.atr[i], evalRes.signals[i], cfg);
          if (created) break;
        }
      }
      if (statusEl) {
        statusEl.textContent = (data.historicalOnly ? '[Historical] ' : '') + 'Checked ' + pair + ' ' + (S.TF_LABELS[tf] || tf) + ' @ ' +
          new Date().toLocaleTimeString('en-GB', { timeZone: 'Africa/Lagos', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) +
          ' WAT — ' + (created ? ('New ' + created.direction + ' proposal!') : 'No new trigger');
      }
      renderMonitorPane();
      if (created && typeof root.addMessage === 'function') {
        root.addMessage('ai',
          '📡 Live Monitor Proposal · ' + created.pair + ' (' + created.tf + ') ' + created.direction +
          '\nStrategy: ' + created.strategyName +
          '\nEntry: ' + created.entry + ' · SL: ' + created.sl + ' · TP1: ' + created.tp1 + ' · TP2: ' + created.tp2 +
          '\nR:R: ' + created.rr + ' · Paper Risk: $' + created.riskUsd +
          '\nReason: ' + created.reason +
          '\nApprove or dismiss below (DUM never executes without your approval).',
          { studioProposal: created }
        );
      }
      return created;
    } catch (err) {
      if (statusEl) statusEl.textContent = 'Monitor error: ' + (err && err.message ? err.message : 'Feed unavailable');
      return null;
    } finally {
      monitorBusy = false;
    }
  }

  function syncMonitorTimer() {
    clearInterval(monitorTimer);
    var cfg = S.getMonitorCfg();
    var pill = el('dumMonitorTopPill');
    if (pill) {
      pill.textContent = cfg.enabled ? ('● MON ' + cfg.pair) : 'MON OFF';
      pill.className = 'dum-st-badge ' + (cfg.enabled ? 'is-live' : '');
    }
    if (cfg.enabled) {
      monitorTimer = setInterval(function () {
        if (!document.hidden) runMonitorCheck(false);
      }, 30000);
    }
  }

  // ── Natural-Language DUM Command Handler (called from ai.html) ────────────
  function handleChatCommand(rawText) {
    var text = String(rawText || '').trim();
    if (!text) return false;
    var lower = text.toLowerCase();

    var pairMatch = text.match(/\b(XAUUSD|GOLD|EURUSD|GBPUSD|USDJPY|GBPJPY|AUDUSD|USDCAD|USDCHF|NZDUSD|EURJPY|EURGBP|XAGUSD|BTCUSD|ETHUSD|US100|US30|US500)\b/i);
    if (pairMatch) {
      var pRaw = pairMatch[1].toUpperCase();
      activePair = pRaw === 'GOLD' ? 'XAUUSD' : pRaw;
    }
    var tfMatch = text.match(/\b(5m|15m|30m|1h|4h|1d|daily)\b/i);
    if (tfMatch) activeTf = S.normTf(tfMatch[1]);

    // 1. Open / switch / interact with interactive chart
    if (/^(open|show|switch|load)\s+(?:the\s+)?(?:interactive\s+)?(?:studio|chart)\b|\bzoom\s+(in|out|reset)\b|\breset\s+chart\b/i.test(lower)) {
      showStudioPanel(true, 'chart');
      loadActiveChart(true).then(function (data) {
        if (typeof root.addMessage === 'function') {
          root.addMessage('ai', 'Opened interactive ' + activePair + ' (' + (S.TF_LABELS[activeTf] || activeTf) + ') chart — ' + (data.candles ? data.candles.length : 0) + ' candles loaded (' + (data.historicalOnly ? 'Historical · Market Closed' : 'Live') + '). Click/drag to pan, scroll to zoom, or pick a drawing tool.');
        }
      }).catch(function (e) {
        if (typeof root.addMessage === 'function') root.addMessage('ai', 'Could not load chart: ' + (e && e.message || 'Feed unavailable'));
      });
      return true;
    }

    // 2. Auto indicator / strategy coding
    if (/\b(code|write|generate|create|build)\s+(?:me\s+)?(?:an?\s+)?(?:[\w/+.-]+\s+){0,8}?(?:indicator|strategy|pine\s*script|script|rule)\b|\bpine\s*script\b/i.test(lower)) {
      var strat = S.compileStrategyFromPrompt(text);
      S.saveStrategy(strat);
      activeStrategy = strat;
      if (chartWidget) chartWidget.setIndicators(strat.indicators || []);
      showStudioPanel(true, 'code');
      renderCodePane();
      if (typeof root.addMessage === 'function') {
        root.addMessage('ai',
          '⚡ Coded Strategy: ' + strat.name +
          '\nIndicators overlaid on chart: ' + (strat.indicators || []).map(function (i) { return i.type.toUpperCase() + (i.period ? '(' + i.period + ')' : ''); }).join(', ') +
          '\nRisk Rules: SL ' + strat.params.slAtr + ' ATR · TP ' + strat.params.rr + 'R (zero lookahead, SL checked before TP).' +
          '\nSaved to DUM Studio — use the buttons below to copy Pine Script v5, copy JS, or run a backtest right now.',
          { studioStrategy: strat }
        );
      }
      return true;
    }

    // 3. Historical strategy backtesting
    if (/\b(backtest|historical\s+test|test\s+(?:this\s+|my\s+|the\s+)?strategy|run\s+backtest)\b/i.test(lower)) {
      if (/ema|sma|bollinger|macd|breakout|vwap|verlos|smc|rsi/.test(lower) && /\d/.test(lower)) {
        activeStrategy = S.saveStrategy(S.compileStrategyFromPrompt(text));
      }
      showStudioPanel(true, 'backtest');
      loadActiveChart(false).then(function () {
        var stCfg = readAppSettings();
        activeBacktest = S.runBacktest(activeCandles, activeStrategy, {
          pair: activePair,
          tf: activeTf,
          accountSize: Number(stCfg.accountSize) || 1000,
          riskPct: Number(stCfg.risk) || 1,
          spreadBps: 1
        });
        if (chartWidget) chartWidget.setBacktest(activeBacktest);
        renderBacktestPane();
        if (typeof root.addMessage === 'function') {
          var bt = activeBacktest;
          root.addMessage('ai',
            '📊 Historical Backtest · ' + bt.strategyName + ' on ' + bt.pair + ' (' + bt.timeframe + ', ' + bt.barsTested + ' bars' + (activeMeta.historicalOnly ? ' · Historical/Closed' : '') + ')' +
            '\nTrades: ' + bt.totalTrades + ' (' + bt.wins + 'W / ' + bt.losses + 'L) · Win Rate: ' + bt.winRatePct + '%' +
            '\nProfit Factor: ' + bt.profitFactor + ' · Net: ' + (bt.netR >= 0 ? '+' : '') + bt.netR + 'R (' + (bt.netUsd >= 0 ? '+$' : '-$') + Math.abs(bt.netUsd).toFixed(2) + ')' +
            '\nMax Drawdown: -' + bt.maxDdR + 'R · Expectancy: ' + bt.expectancyR + 'R/trade' +
            '\nMarkers plotted directly on the DUM chart above. Past results do not guarantee future returns.',
            { studioBacktest: bt }
          );
        }
      }).catch(function (e) {
        if (typeof root.addMessage === 'function') root.addMessage('ai', 'Backtest failed: ' + (e && e.message || 'Could not load historical candles'));
      });
      return true;
    }

    // 4. Editable chart drawings
    if (/\b(clear|remove\s+all|delete\s+all)\s+(?:my\s+|chart\s+)?drawings\b/i.test(lower)) {
      S.setDrawings(activePair, []);
      selectedDrawing = null;
      if (chartWidget) chartWidget.render();
      renderDrawingsPane();
      if (typeof root.addMessage === 'function') root.addMessage('ai', 'Cleared all drawings on ' + activePair + '.');
      return true;
    }
    if (/\b(auto\s*plot|plot\s+(?:ob|fvg|order\s*block)|draw\s+(?:ob|fvg|order\s*block))\b/i.test(lower)) {
      showStudioPanel(true, 'chart');
      loadActiveChart(false).then(function () {
        var added = S.autoPlotZones(activePair, activeCandles);
        if (chartWidget) chartWidget.render();
        renderDrawingsPane();
        if (typeof root.addMessage === 'function') {
          root.addMessage('ai', added.length
            ? ('Plotted ' + added.length + ' editable zone(s) on ' + activePair + ': ' + added.map(function (a) { return a.label; }).join(', ') + '. Drag handles on the chart or edit them in the Drawings tab.')
            : ('No fresh OB/FVG zones found in the last 60 candles of ' + activePair + '.'));
        }
      });
      return true;
    }
    var delMatch = lower.match(/\b(?:delete|remove)\s+(?:drawing|line|box|zone)\s*#?(\d+|last)\b/);
    if (delMatch) {
      var dList = S.getDrawings(activePair);
      var target = delMatch[1] === 'last' ? dList[dList.length - 1] : dList[Number(delMatch[1]) - 1];
      if (!target) {
        if (typeof root.addMessage === 'function') root.addMessage('ai', 'Drawing not found on ' + activePair + '.');
      } else {
        S.removeDrawing(activePair, target.id);
        if (selectedDrawing && selectedDrawing.id === target.id) selectedDrawing = null;
        if (chartWidget) chartWidget.render();
        renderDrawingsPane();
        if (typeof root.addMessage === 'function') root.addMessage('ai', 'Deleted drawing "' + (target.label || target.type) + '" on ' + activePair + '.');
      }
      return true;
    }
    var moveMatch = text.match(/\bmove\s+(?:drawing|line|level)\s*#?(\d+)\s+to\s+(\d+(?:\.\d+)?)/i);
    if (moveMatch) {
      var mList = S.getDrawings(activePair);
      var mTarget = mList[Number(moveMatch[1]) - 1];
      if (mTarget) {
        var nextP = Number(moveMatch[2]);
        if (mTarget.type === 'hline') S.updateDrawing(activePair, mTarget.id, { price: nextP });
        else S.updateDrawing(activePair, mTarget.id, { p1: nextP });
        showStudioPanel(true, 'drawings');
        if (chartWidget) chartWidget.selectDrawing(mTarget.id);
        if (typeof root.addMessage === 'function') root.addMessage('ai', 'Moved drawing #' + moveMatch[1] + ' on ' + activePair + ' to ' + nextP + '.');
      } else if (typeof root.addMessage === 'function') {
        root.addMessage('ai', 'Drawing #' + moveMatch[1] + ' not found on ' + activePair + '.');
      }
      return true;
    }
    var colorMatch = text.match(/\b(?:recolor|change\s+color|color)\s+(?:of\s+)?(?:drawing|line|box|zone)\s*#?(\d+)\s+(?:to\s+)?(green|emerald|red|crimson|amber|yellow|gold|blue|cyan|purple|white)/i);
    if (colorMatch) {
      var cList = S.getDrawings(activePair);
      var cTarget = cList[Number(colorMatch[1]) - 1];
      if (cTarget) {
        S.updateDrawing(activePair, cTarget.id, { color: S.colorNameToHex(colorMatch[2]) });
        if (chartWidget) chartWidget.render();
        renderDrawingsPane();
        if (typeof root.addMessage === 'function') root.addMessage('ai', 'Updated drawing #' + colorMatch[1] + ' color to ' + colorMatch[2] + '.');
      }
      return true;
    }
    var boxMatch = text.match(/\bdraw\s+(?:a\s+)?(demand|supply|zone|box|rectangle|ob|fvg)\b[^\d]*(\d+(?:\.\d+)?)\s*(?:to|-|–)\s*(\d+(?:\.\d+)?)/i);
    if (boxMatch) {
      var p1 = Number(boxMatch[2]), p2 = Number(boxMatch[3]);
      var isSup = /supply/i.test(boxMatch[1]);
      showStudioPanel(true, 'chart');
      loadActiveChart(false).then(function () {
        var n = activeCandles.length;
        var t1 = n > 25 ? activeCandles[n - 25].time : (n ? activeCandles[0].time : Math.floor(Date.now() / 1000));
        var t2 = n ? activeCandles[n - 1].time : t1;
        var addedBox = S.addDrawing(activePair, {
          type: 'box',
          t1: t1, t2: t2, p1: Math.min(p1, p2), p2: Math.max(p1, p2),
          color: isSup ? '#FF4444' : '#00FF88',
          label: boxMatch[1].toUpperCase() + ' Zone'
        });
        if (chartWidget) chartWidget.selectDrawing(addedBox.id);
        renderDrawingsPane();
        if (typeof root.addMessage === 'function') root.addMessage('ai', 'Added editable ' + addedBox.label + ' (' + Math.min(p1, p2) + ' – ' + Math.max(p1, p2) + ') on ' + activePair + '. Drag handles directly on the chart to resize or edit it.');
      });
      return true;
    }
    var hlineMatch = text.match(/\bdraw\s+(?:a\s+)?(support|resistance|h-?line|horizontal\s+line|level|line)\s+(?:at\s+)?(\d+(?:\.\d+)?)/i);
    if (hlineMatch) {
      var hPrice = Number(hlineMatch[2]);
      var isRes = /resistance/i.test(hlineMatch[1]);
      var addedLine = S.addDrawing(activePair, {
        type: 'hline',
        price: hPrice,
        color: isRes ? '#FF4444' : '#00FF88',
        label: hlineMatch[1].charAt(0).toUpperCase() + hlineMatch[1].slice(1)
      });
      showStudioPanel(true, 'chart');
      if (chartWidget) chartWidget.selectDrawing(addedLine.id);
      renderDrawingsPane();
      if (typeof root.addMessage === 'function') root.addMessage('ai', 'Drew editable ' + addedLine.label + ' at ' + hPrice + ' on ' + activePair + '. Drag it on the chart or open the Drawings tab to edit color, label, or exact price.');
      return true;
    }
    if (/\bdraw\s+(?:a\s+)?fib(?:onacci)?\b/i.test(lower)) {
      showStudioPanel(true, 'chart');
      loadActiveChart(false).then(function () {
        var recent = activeCandles.slice(-60);
        if (!recent.length) {
          if (typeof root.addMessage === 'function') root.addMessage('ai', 'Could not draw Fib on ' + activePair + ' because no candle data is available right now.');
          return;
        }
        var hi = -Infinity, lo = Infinity;
        recent.forEach(function (c) { if (c.high > hi) hi = c.high; if (c.low < lo) lo = c.low; });
        var fib = S.addDrawing(activePair, {
          type: 'fib',
          t1: recent[0].time, t2: recent[recent.length - 1].time,
          p1: hi, p2: lo,
          color: '#A78BFA', style: 'dashed', label: 'Fib / OTE'
        });
        if (chartWidget) chartWidget.selectDrawing(fib.id);
        renderDrawingsPane();
        if (typeof root.addMessage === 'function') root.addMessage('ai', 'Added editable Fib Retracement (with 61.8%–78.6% OTE) on ' + activePair + ' from ' + lo.toFixed(S.decimalsFor(activePair)) + ' to ' + hi.toFixed(S.decimalsFor(activePair)) + '.');
      }).catch(function (e) {
        if (typeof root.addMessage === 'function') root.addMessage('ai', 'Could not load chart for Fib: ' + (e && e.message || 'Feed unavailable'));
      });
      return true;
    }

    // 5. Chart Monitoring & Paper-Trade Proposals
    if (/\b(stop|pause|disable)\s+(?:chart\s+)?monitor/i.test(lower)) {
      S.saveMonitorCfg({ enabled: false });
      syncMonitorTimer();
      renderMonitorPane();
      if (typeof root.addMessage === 'function') root.addMessage('ai', 'Chart monitoring paused.');
      return true;
    }
    if (/\b(start|enable|turn\s+on|monitor|watch)\b.*\b(monitor|chart|paper|proposal|signal|cross|ema|btc|xau|eur|gbp)/i.test(lower) && /\b(monitor|watch|propos|paper)\b/i.test(lower)) {
      var monCfg = S.saveMonitorCfg({ enabled: true, pair: activePair, tf: activeTf, strategyId: activeStrategy.id });
      syncMonitorTimer();
      showStudioPanel(true, 'monitor');
      runMonitorCheck(true);
      if (typeof root.addMessage === 'function') {
        root.addMessage('ai', 'Live chart monitor started for ' + monCfg.pair + ' (' + (S.TF_LABELS[monCfg.tf] || monCfg.tf) + ') using "' + activeStrategy.name + '". Checking every 30s — any triggered setup appears as a Paper-Trade Proposal for your approval.');
      }
      return true;
    }
    if (/\b(paper\s*trade|paper\s*proposal|paper\s*stats|show\s+paper|open\s+paper)\b/i.test(lower)) {
      showStudioPanel(true, 'monitor');
      var ps = S.getPaperStats();
      if (typeof root.addMessage === 'function') {
        root.addMessage('ai', 'Paper Trades: ' + ps.open + ' open · ' + ps.wins + 'W / ' + ps.losses + 'L' + (ps.winRatePct != null ? (' (' + ps.winRatePct + '% WR)') : '') + ' · Net ' + (ps.netR >= 0 ? '+' : '') + ps.netR + 'R. Manage proposals & trades in the Monitor & Paper tab above.');
      }
      return true;
    }

    return false;
  }

  function renderChatStudioCard(msg, bubble) {
    if (msg.studioStrategy) {
      var st = msg.studioStrategy;
      var box = document.createElement('div');
      box.className = 'dum-st-chat-card';
      var codeEl = document.createElement('pre');
      codeEl.className = 'dum-st-code-pre';
      codeEl.textContent = st.pineCode || S.generatePineScript(st);
      var bar = document.createElement('div');
      bar.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin-top:8px';
      var bPine = document.createElement('button');
      bPine.type = 'button'; bPine.className = 'dum-st-btn is-primary'; bPine.textContent = 'Pine v5';
      var bJs = document.createElement('button');
      bJs.type = 'button'; bJs.className = 'dum-st-btn'; bJs.textContent = 'JS Rule';
      var bCopy = document.createElement('button');
      bCopy.type = 'button'; bCopy.className = 'dum-st-btn'; bCopy.textContent = 'Copy Code';
      var bBt = document.createElement('button');
      bBt.type = 'button'; bBt.className = 'dum-st-btn'; bBt.textContent = 'Backtest Now';
      bPine.onclick = function () { codeEl.textContent = st.pineCode || S.generatePineScript(st); bPine.classList.add('is-primary'); bJs.classList.remove('is-primary'); };
      bJs.onclick = function () { codeEl.textContent = st.jsCode || S.generateJsRuleCode(st); bJs.classList.add('is-primary'); bPine.classList.remove('is-primary'); };
      bCopy.onclick = function () {
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(codeEl.textContent).catch(function () {});
        bCopy.textContent = 'Copied!';
        setTimeout(function () { bCopy.textContent = 'Copy Code'; }, 1500);
      };
      bBt.onclick = function () {
        activeStrategy = st;
        handleChatCommand('backtest ' + activePair + ' ' + (S.TF_LABELS[activeTf] || activeTf));
      };
      bar.appendChild(bPine); bar.appendChild(bJs); bar.appendChild(bCopy); bar.appendChild(bBt);
      box.appendChild(codeEl); box.appendChild(bar);
      bubble.appendChild(box);
    }

    if (msg.studioProposal) {
      var prop = msg.studioProposal;
      var pBox = document.createElement('div');
      pBox.className = 'dum-st-chat-card';
      var pBar = document.createElement('div');
      pBar.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap';
      var bpApp = document.createElement('button');
      bpApp.type = 'button'; bpApp.className = 'dum-st-btn is-primary'; bpApp.textContent = 'Approve Paper Trade';
      bpApp.onclick = function () {
        var tr = S.approveProposal(prop.id);
        bpApp.textContent = tr ? '✓ Paper Trade Opened' : 'Already Processed';
        bpApp.disabled = true;
        renderMonitorPane();
      };
      var bpPlot = document.createElement('button');
      bpPlot.type = 'button'; bpPlot.className = 'dum-st-btn'; bpPlot.textContent = 'Plot on Chart';
      bpPlot.onclick = function () { plotLevelsOnChart(prop); };
      var bpWa = document.createElement('a');
      bpWa.className = 'dum-st-btn'; bpWa.href = S.formatProposalShareUrl(prop); bpWa.target = '_blank'; bpWa.rel = 'noopener noreferrer'; bpWa.textContent = 'Share WhatsApp';
      var bpDis = document.createElement('button');
      bpDis.type = 'button'; bpDis.className = 'dum-st-btn is-del'; bpDis.textContent = 'Dismiss';
      bpDis.onclick = function () {
        S.dismissProposal(prop.id);
        bpDis.textContent = 'Dismissed';
        bpDis.disabled = true;
        renderMonitorPane();
      };
      pBar.appendChild(bpApp); pBar.appendChild(bpPlot); pBar.appendChild(bpWa); pBar.appendChild(bpDis);
      pBox.appendChild(pBar);
      bubble.appendChild(pBox);
    }
  }

  function bindUI() {
    var topBtn = el('toggleDumStudioBtn');
    if (topBtn) topBtn.onclick = function () {
      var panel = el('dumStudioPanel');
      showStudioPanel(panel ? panel.hidden : true, 'chart');
    };
    var closeBtn = el('closeDumStudioBtn');
    if (closeBtn) closeBtn.onclick = function () { showStudioPanel(false); };

    var panel = el('dumStudioPanel');
    if (!panel) return;

    panel.querySelectorAll('[data-studio-tab]').forEach(function (b) {
      b.onclick = function () { switchTab(b.getAttribute('data-studio-tab')); };
    });

    var pairSel = el('dumStudioPair');
    var mPair = el('dumMonPair');
    PAIRS.forEach(function (p) {
      [pairSel, mPair].forEach(function (s) {
        if (!s) return;
        var opt = document.createElement('option');
        opt.value = p; opt.textContent = p;
        s.appendChild(opt);
      });
    });
    if (pairSel) {
      pairSel.value = activePair;
      pairSel.onchange = function () { activePair = pairSel.value; selectedDrawing = null; activeBacktest = null; loadActiveChart(true); renderDrawingsPane(); };
    }
    var tfSel = el('dumStudioTf');
    if (tfSel) {
      tfSel.value = activeTf;
      tfSel.onchange = function () { activeTf = tfSel.value; activeBacktest = null; loadActiveChart(true); };
    }
    var reloadBtn = el('dumStudioReload');
    if (reloadBtn) reloadBtn.onclick = function () { loadActiveChart(false); };
    var zIn = el('dumStudioZoomIn'), zOut = el('dumStudioZoomOut'), zReset = el('dumStudioZoomReset');
    if (zIn) zIn.onclick = function () { if (chartWidget) chartWidget.zoom(-18); };
    if (zOut) zOut.onclick = function () { if (chartWidget) chartWidget.zoom(18); };
    if (zReset) zReset.onclick = function () { if (chartWidget) chartWidget.resetView(); };

    var usePriceBtn = el('dumStudioUsePrice');
    if (usePriceBtn) {
      usePriceBtn.onclick = function () {
        if (!Number.isFinite(lastCrossPrice)) return;
        S.addDrawing(activePair, { type: 'hline', price: lastCrossPrice, color: '#F59E0B', label: 'Alert Level', style: 'dashed' });
        if (root.DagboAppControl && typeof root.DagboAppControl.savePriceAlert === 'function') {
          root.DagboAppControl.savePriceAlert({ pair: activePair, condition: 'ABOVE', targetPrice: lastCrossPrice, note: 'Placed from DUM chart' });
        }
        if (chartWidget) chartWidget.render();
        renderDrawingsPane();
        usePriceBtn.textContent = '✓ Alert @ ' + lastCrossPrice.toFixed(S.decimalsFor(activePair));
      };
    }

    panel.querySelectorAll('[data-draw-tool]').forEach(function (tb) {
      tb.onclick = function () {
        var tool = tb.getAttribute('data-draw-tool');
        panel.querySelectorAll('[data-draw-tool]').forEach(function (x) { x.classList.toggle('is-active', x === tb); });
        if (tool === 'auto') {
          S.autoPlotZones(activePair, activeCandles);
          if (chartWidget) chartWidget.render();
          renderDrawingsPane();
        } else if (tool === 'clear') {
          S.setDrawings(activePair, []);
          selectedDrawing = null;
          if (chartWidget) chartWidget.render();
          renderDrawingsPane();
        } else if (chartWidget) {
          chartWidget.setTool(tool);
        }
      };
    });

    // Code tab events
    var bGen = el('btnDumGenCode'), bApply = el('btnDumApplyStrat'), bDlPine = el('btnDumDlPine'), bCopyCode = el('btnDumCopyCode');
    var stratSel = el('dumStratSelect'), modeSel = el('dumStratCodeMode');
    if (stratSel) stratSel.onchange = function () {
      var found = S.getStrategies().find(function (x) { return x.id === stratSel.value; });
      if (found) { activeStrategy = found; if (chartWidget) chartWidget.setIndicators(found.indicators || []); renderCodePane(); }
    };
    if (modeSel) modeSel.onchange = renderCodePane;
    if (bGen) bGen.onclick = function () {
      var p = el('dumStratPrompt').value.trim();
      var st = S.saveStrategy(S.compileStrategyFromPrompt(p));
      activeStrategy = st;
      if (chartWidget) chartWidget.setIndicators(st.indicators || []);
      renderCodePane();
    };
    if (bApply) bApply.onclick = function () {
      if (activeStrategy && chartWidget) chartWidget.setIndicators(activeStrategy.indicators || []);
      switchTab('chart');
    };
    if (bCopyCode) bCopyCode.onclick = function () {
      var out = el('dumStratCodeOut');
      if (out && navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(out.value).catch(function () {});
      bCopyCode.textContent = 'Copied!';
      setTimeout(function () { bCopyCode.textContent = 'Copy'; }, 1400);
    };
    if (bDlPine) bDlPine.onclick = function () {
      if (!activeStrategy) return;
      var content = activeStrategy.pineCode || S.generatePineScript(activeStrategy);
      var blob = new Blob([content], { type: 'text/plain' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = activeStrategy.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.pine';
      document.body.appendChild(a); a.click(); a.remove();
    };

    // Backtest tab events
    var bRunBt = el('btnDumRunBacktest');
    if (bRunBt) bRunBt.onclick = async function () {
      bRunBt.disabled = true; bRunBt.textContent = 'Running…';
      try {
        if (!activeCandles.length) await loadActiveChart(false);
        var spread = Number((el('dumBtSpread') && el('dumBtSpread').value) || 1);
        var risk = Number((el('dumBtRisk') && el('dumBtRisk').value) || 1);
        var bal = Number((el('dumBtBalance') && el('dumBtBalance').value) || 1000);
        activeBacktest = S.runBacktest(activeCandles, activeStrategy, {
          pair: activePair, tf: activeTf, spreadBps: spread, riskPct: risk, accountSize: bal
        });
        if (chartWidget) chartWidget.setBacktest(activeBacktest);
        renderBacktestPane();
      } finally {
        bRunBt.disabled = false; bRunBt.textContent = 'Run Backtest';
      }
    };

    // Monitor tab events
    var bSaveMon = el('btnDumSaveMonitor'), bScanNow = el('btnDumScanMonitor');
    if (bSaveMon) bSaveMon.onclick = function () {
      S.saveMonitorCfg({
        enabled: Boolean(el('dumMonEnabled').checked),
        pair: el('dumMonPair').value,
        tf: el('dumMonTf').value,
        strategyId: el('dumMonStrat').value,
        accountSize: Number(el('dumMonBalance').value) || 1000,
        riskPct: Number(el('dumMonRisk').value) || 1
      });
      syncMonitorTimer();
      renderMonitorPane();
    };
    if (bScanNow) bScanNow.onclick = function () {
      S.saveMonitorCfg({
        pair: el('dumMonPair').value,
        tf: el('dumMonTf').value,
        strategyId: el('dumMonStrat').value,
        accountSize: Number(el('dumMonBalance').value) || 1000,
        riskPct: Number(el('dumMonRisk').value) || 1
      });
      bScanNow.disabled = true; bScanNow.textContent = 'Scanning…';
      runMonitorCheck(true).finally(function () { bScanNow.disabled = false; bScanNow.textContent = 'Scan Now'; });
    };

    syncMonitorTimer();
  }

  root.DumStudioUI = {
    open: function (tab) { showStudioPanel(true, tab || 'chart'); },
    handleChatCommand: handleChatCommand,
    renderChatStudioCard: renderChatStudioCard,
    loadActiveChart: loadActiveChart
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindUI);
  else bindUI();
})(typeof window !== 'undefined' ? window : globalThis);
