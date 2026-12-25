'use strict';
const quant=require('../lib/dum-quant');
module.exports=function handler(req,res){
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  if(req.method!=='POST')return res.status(405).json({error:'Method not allowed'});
  try{
    const body=req.body&&typeof req.body==='object'?req.body:{};
    const pair=String(body.pair||'XAUUSD').toUpperCase().replace(/[^A-Z0-9]/g,'');
    const timeframe=String(body.timeframe||'30');
    if(!quant.TF_MS[timeframe])return res.status(400).json({error:'Unsupported timeframe.'});
    if(!['XAUUSD','GOLD','XAGUSD','EURUSD','GBPUSD','USDJPY','GBPJPY','AUDUSD','USDCHF','BTCUSD','ETHUSD'].includes(pair))return res.status(400).json({error:'Unsupported market.'});
    const candles=quant.normalizeCandles(body.candles);
    const latest=candles[candles.length-1],age=Date.now()-latest.time,interval=quant.TF_MS[timeframe];
    if(age< -interval || age>interval*2+120000)return res.status(422).json({error:'DATA UNAVAILABLE · The latest supplied candle is not fresh enough for a current analysis.',candleTime:latest.datetime,ageMs:age});
    const provider=String(body.provider||'Unknown').slice(0,80);
    const analysis=quant.analyze(candles,{pair,timeframe,provider,confidenceThreshold:65});
    const simulation=quant.backtest(candles);
    return res.status(200).json({analysis,backtest:simulation,generatedAt:new Date().toISOString(),timezone:'UTC'});
  }catch(error){
    return res.status(422).json({error:error.message||'Quant analysis could not be completed.'});
  }
};
