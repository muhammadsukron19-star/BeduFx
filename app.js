import myIndicator from './indicators/my-indicator.mjs';
import myIndicatorDefinitions from './indicators/my-indicator-inputs.json';
import { Capacitor } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';

(() => {
  'use strict';
  const IS_NATIVE=Capacitor.isNativePlatform();
  const WS_BASE = 'wss://ws.twelvedata.com/v1/quotes/price?apikey=';
  const REST_BASE = 'https://api.twelvedata.com/time_series';
  const WATCH = [
    {symbol:'XAU/USD', name:'Gold Spot / U.S. Dollar', icon:'✳', cls:'goldflag', precision:2},
    {symbol:'EUR/USD', name:'Euro / U.S. Dollar', icon:'€', precision:5},
    {symbol:'GBP/USD', name:'British Pound / U.S. Dollar', icon:'£', precision:5},
    {symbol:'USD/JPY', name:'U.S. Dollar / Japanese Yen', icon:'¥', precision:3},
    {symbol:'USD/CHF', name:'U.S. Dollar / Swiss Franc', icon:'₣', precision:5},
    {symbol:'AUD/USD', name:'Australian Dollar / U.S. Dollar', icon:'A', precision:5},
    {symbol:'BTC/USD', name:'Bitcoin / U.S. Dollar', icon:'₿', cls:'btcflag', precision:2},
  ];
  const TF_SECONDS = {'1min':60,'5min':300,'15min':900,'1h':3600,'4h':14400,'1day':86400};
  const WITA_OFFSET_SECONDS = 8 * 60 * 60;
  const WITA_TIME_ZONE = 'Asia/Makassar';
  const chartTimeDate = time => typeof time === 'number'
    ? new Date(time * 1000)
    : time && typeof time === 'object' && Number.isFinite(time.year)
      ? new Date(Date.UTC(time.year, time.month - 1, time.day)) : null;
  const witaFormatter = options => new Intl.DateTimeFormat('id-ID', {timeZone:WITA_TIME_ZONE, ...options});
  const chartTickFormatter = (time, tickMarkType) => {
    const date = chartTimeDate(time); if (!date) return '';
    if (tickMarkType === 0) return witaFormatter({year:'numeric'}).format(date);
    if (tickMarkType === 1) return witaFormatter({month:'short'}).format(date);
    if (tickMarkType === 2) return witaFormatter({day:'2-digit',month:'short'}).format(date);
    return witaFormatter({hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(date);
  };
  const chartHoverTimeFormatter = time => {
    const date = chartTimeDate(time); if (!date) return '';
    return witaFormatter({day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(date) + ' WITA';
  };
  const defaultMyIndicatorInputs=Object.fromEntries(myIndicatorDefinitions.map(item=>[item.id,item.defval]));
  let savedMyIndicatorInputs={};try{savedMyIndicatorInputs=JSON.parse(localStorage.getItem('bedufx.my-indicator.inputs')||'{}')}catch{}
  let indicatorDrawPending=false;
  const state = {key:localStorage.getItem('atlasfx.twelvedata.key')||'', pushToken:localStorage.getItem('bedufx.fcm.token')||'', pushListeners:false, socket:null, reconnect:0, retry:null, heartbeat:null, active:'XAU/USD', interval:'15min', chartType:'candles', indicator:localStorage.getItem('bedufx.indicator')||'user', indicatorInputs:{...defaultMyIndicatorInputs,...savedMyIndicatorInputs}, quotes:new Map(), chart:null, candles:null, closeLine:null, rangeHigh:null, rangeLow:null, stopLine:null, targetLine:null, bars:[], htf:[], liveBarTime:null, latestSignalIndex:-1, signalAlertBaseline:null, userIndicatorResults:null, loadId:0, toastTimer:null};
  const $ = id => document.getElementById(id);
  const itemFor = symbol => WATCH.find(item=>item.symbol===symbol);
  const fmt = (n, places=2) => Number.isFinite(n) ? n.toLocaleString('en-US',{minimumFractionDigits:places,maximumFractionDigits:places}) : '—';
  const price = (symbol,n) => fmt(n,itemFor(symbol)?.precision??5);

  function setConnection(status,label){const pill=$('connectionText').parentElement;pill.className='session-pill '+status;$('connectionText').textContent=label}
  function toast(message){const el=$('toast');el.textContent=message;el.classList.add('show');clearTimeout(state.toastTimer);state.toastTimer=setTimeout(()=>el.classList.remove('show'),3400)}
  function renderPushToken(){const panel=$('pushTokenPanel');if(!panel)return;panel.hidden=!IS_NATIVE||!state.pushToken;if(state.pushToken)$('pushTokenValue').value=state.pushToken}
  function syncAlertButton(){const button=$('enableAlerts');if(!button)return;if(IS_NATIVE){button.textContent=state.pushToken?'Notifikasi aktif':'Aktifkan alert';button.title=state.pushToken?'Perangkat ini terdaftar untuk push':'Izinkan notifikasi untuk mendaftarkan perangkat';renderPushToken();return}if(!('Notification'in window)){button.textContent='Alert aktif';button.disabled=true;button.title='Pemberitahuan dalam aplikasi tetap aktif';return}const permission=Notification.permission;button.textContent=permission==='granted'?'Notifikasi aktif':permission==='denied'?'Notifikasi diblokir':'Aktifkan alert';button.title=permission==='denied'?'Izinkan notifikasi BeduFX melalui pengaturan browser':'Tampilkan alert sinyal di browser'}
  async function activatePush(){
    if(!IS_NATIVE){
      if(!('Notification'in window)){toast('Alert sinyal dalam aplikasi sudah aktif.');return}
      if(Notification.permission==='granted'){toast('Notifikasi browser sudah aktif.');return}
      if(Notification.permission==='denied'){toast('Izinkan notifikasi BeduFX di pengaturan browser.');return}
      const permission=await Notification.requestPermission();syncAlertButton();toast(permission==='granted'?'Notifikasi browser diaktifkan.':'Alert tetap tampil di dalam BeduFX.');return;
    }
    try{
      if(!state.pushListeners){
        state.pushListeners=true;
        await PushNotifications.addListener('registration',token=>{state.pushToken=token.value;localStorage.setItem('bedufx.fcm.token',token.value);syncAlertButton();toast('Pendaftaran push selesai.');});
        await PushNotifications.addListener('registrationError',error=>{state.pushListeners=false;toast(`Pendaftaran push gagal: ${error.error||'periksa konfigurasi Firebase'}`);});
        await PushNotifications.addListener('pushNotificationReceived',notification=>toast(notification.title||'Sinyal BeduFX baru'));
      }
      let permission=await PushNotifications.checkPermissions();
      if(permission.receive==='prompt'||permission.receive==='prompt-with-rationale')permission=await PushNotifications.requestPermissions();
      if(permission.receive!=='granted'){toast('Izinkan notifikasi BeduFX di pengaturan Android.');return}
      await PushNotifications.register();
    }catch(error){state.pushListeners=false;toast(`Push belum siap: ${error.message||'lengkapi konfigurasi Firebase'}`)}
  }
  async function copyPushToken(){if(!state.pushToken)return;try{await navigator.clipboard.writeText(state.pushToken)}catch{const input=$('pushTokenValue');input.focus();input.select();document.execCommand('copy')}toast('Token FCM disalin. Tambahkan ke GitHub Actions secret FCM_DEVICE_TOKEN.')}
  function sendSignalAlert(marker,bar,source='My Indicator'){const side=marker.shape==='arrowUp'?'BUY':'SELL',value=price(state.active,bar.close),message=`${source} · ${side} ${state.active} · ${value}`;toast(message);if('Notification'in window&&Notification.permission==='granted'){try{new Notification(`BeduFX · ${side} ${state.active}`,{body:`${source} · Harga sinyal: ${value}`})}catch{}}}
  function showModal(){$('settingsModal').hidden=false;$('settingsError').textContent='';$('apiKey').value=state.key;setTimeout(()=>$('apiKey').focus(),40)}
  function closeModal(){$('settingsModal').hidden=true}
  function modalError(message){$('settingsError').textContent=message}
  function delta(value,reference){return Number.isFinite(reference)&&reference!==0?(value-reference)/reference*100:null}
  function changeClass(value){return value>0?'up':value<0?'down':'neutral'}
  function renderChange(node,value){node.className='change '+(value===null?'neutral':changeClass(value));node.textContent=value===null?'Menunggu data feed':`${value>0?'▲ ':value<0?'▼ ':'• '}${Math.abs(value).toFixed(2)}%`}
  function renderIndicatorSummary({title,bias,ob,sr,signal}){
    const panel=$('indicatorSummary');if(!panel)return;
    $('summaryIndicatorTitle').textContent=title;
    $('summaryInterval').textContent=intervalLabel();
    $('summaryBias').textContent=bias||'—';
    $('summaryBias').className=bias==='BULLISH'?'summary-bullish':bias==='BEARISH'?'summary-bearish':'';
    $('summaryOb').textContent=ob??'—';
    $('summarySr').textContent=sr??'—';
    $('summaryLastSignal').textContent=signal?`${signal.side} · ${signal.kind}`:'Belum ada sinyal';
    $('summaryLastSignal').className=signal?(signal.side==='BUY'?'summary-bullish':'summary-bearish'):'';
    $('summarySignalMeta').textContent=signal?`${state.active} · ${new Date(signal.time).toLocaleString('id-ID',{timeZone:'Asia/Makassar',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'})} WITA`:`${state.active} · ${intervalLabel()}`;
  }

  function initChart(){
    const lib=window.LightweightCharts;if(!lib){$('chartEmptyText').textContent='Library chart tidak termuat. Periksa koneksi internet lalu muat ulang halaman.';return}
    const host=$('priceChart');state.chart=lib.createChart(host,{width:host.clientWidth,height:host.clientHeight,layout:{background:{color:'#10131a'},textColor:'#7d8492',fontFamily:'DM Mono, monospace',fontSize:10},localization:{locale:'id-ID',timeFormatter:chartHoverTimeFormatter},grid:{vertLines:{color:'#20242c'},horzLines:{color:'#20242c'}},rightPriceScale:{borderColor:'#282d37',scaleMargins:{top:.12,bottom:.12}},timeScale:{borderColor:'#282d37',timeVisible:true,secondsVisible:false,rightOffset:5,tickMarkFormatter:chartTickFormatter},crosshair:{mode:lib.CrosshairMode.Normal,vertLine:{color:'#555d6c',width:1,style:2},horzLine:{color:'#555d6c',width:1,style:2}},handleScroll:{mouseWheel:true,pressedMouseMove:true},handleScale:{mouseWheel:true,pinch:true}});
    const candleOpts={upColor:'#26a69a',downColor:'#ef5350',borderUpColor:'#26a69a',borderDownColor:'#ef5350',wickUpColor:'#26a69a',wickDownColor:'#ef5350',lastValueVisible:true,priceLineVisible:true};
    state.candles=state.chart.addCandlestickSeries(candleOpts);
    state.closeLine=state.chart.addLineSeries({color:'#d4b06b',lineWidth:2,priceLineVisible:true,lastValueVisible:true,visible:false});
    state.rangeHigh=state.chart.addLineSeries({color:'rgba(239,83,80,.72)',lineWidth:1,lineStyle:2,lineType:lib.LineType.WithSteps,priceLineVisible:false,lastValueVisible:false});
    state.rangeLow=state.chart.addLineSeries({color:'rgba(38,166,154,.78)',lineWidth:1,lineStyle:2,lineType:lib.LineType.WithSteps,priceLineVisible:false,lastValueVisible:false});
    state.stopLine=state.chart.addLineSeries({color:'#ef5350',lineWidth:2,priceLineVisible:false,lastValueVisible:true});
    state.targetLine=state.chart.addLineSeries({color:'#45c6d5',lineWidth:2,priceLineVisible:false,lastValueVisible:true});
    state.chart.subscribeCrosshairMove(param=>{if(param.time){const bar=param.seriesData.get(state.candles);if(bar)showOhlc(bar)}scheduleMyIndicatorDraw()});
    state.chart.timeScale().subscribeVisibleLogicalRangeChange(scheduleMyIndicatorDraw);
    state.chart.timeScale().subscribeVisibleTimeRangeChange(scheduleMyIndicatorDraw);
    for(const event of ['pointermove','pointerup','wheel','touchmove','touchend'])host.addEventListener(event,scheduleMyIndicatorDraw,{passive:true});
    new ResizeObserver(()=>{if(state.chart)state.chart.applyOptions({width:host.clientWidth,height:host.clientHeight});scheduleMyIndicatorDraw()}).observe(host);
  }
  function showOhlc(bar){$('chartChange').textContent=`O ${fmt(bar.open,2)}  H ${fmt(bar.high,2)}  L ${fmt(bar.low,2)}  C ${fmt(bar.close,2)}`}
  function intervalSpec(interval){
    if(TF_SECONDS[interval])return {seconds:TF_SECONDS[interval],label:({'1min':'1m','5min':'5m','15min':'15m','1h':'1h','4h':'4h','1day':'1D'})[interval],sourceInterval:interval,multiplier:1};
    const match=/^custom:(\d+):(min|hour|day)$/.exec(interval);if(!match)return null;
    const amount=Number(match[1]),unit=match[2],seconds=amount*(unit==='min'?60:unit==='hour'?3600:86400);
    return {seconds,label:`${amount}${unit==='min'?'m':unit==='hour'?'h':'D'}`,sourceInterval:unit==='min'?'1min':unit==='hour'?'1h':'1day',multiplier:amount};
  }
  function intervalLabel(){return intervalSpec(state.interval)?.label||'15m'}
  function aggregateBars(bars,seconds){const grouped=new Map();for(const bar of bars){const time=Math.floor(bar.time/seconds)*seconds;const current=grouped.get(time);if(current){current.high=Math.max(current.high,bar.high);current.low=Math.min(current.low,bar.low);current.close=bar.close;current.volume=(current.volume||0)+(bar.volume||0)}else grouped.set(time,{...bar,time})}return [...grouped.values()]}
  function isWeekendInWita(time){const day=new Date((time+WITA_OFFSET_SECONDS)*1000).getUTCDay();return day===0||day===6}
  function filterClosedXauBars(symbol,bars){return symbol==='XAU/USD'?bars.filter(bar=>!isWeekendInWita(bar.time)):bars}
  function toBars(values){return values.map(x=>({time:Math.floor(Date.parse(x.datetime+'Z')/1000),open:+x.open,high:+x.high,low:+x.low,close:+x.close,volume:+x.volume||0})).filter(x=>Number.isFinite(x.time)&&Number.isFinite(x.close)).sort((a,b)=>a.time-b.time)}
  async function fetchBars(symbol,interval,outputsize=300){
    const url=new URL(REST_BASE);url.search=new URLSearchParams({symbol,interval,outputsize:String(outputsize),timezone:'UTC',apikey:state.key});
    const response=await fetch(url);const data=await response.json();if(!response.ok||data.status==='error'||!data.values)throw new Error(data.message||'Twelve Data tidak mengembalikan candle.');return filterClosedXauBars(symbol,toBars(data.values));
  }
  function setChartEmpty(show,text){$('chartEmpty').hidden=!show;if(text)$('chartEmptyText').textContent=text}
  async function loadChart(){
    const id=++state.loadId;const sym=state.active;state.bars=[];state.htf=[];state.liveBarTime=null;state.signalAlertBaseline=null;renderIndicatorSummary({title:state.indicator==='user'?'My Indicator · OB + S&R':'CRT SMC',bias:'—',ob:'—',sr:'—',signal:null});$('summarySignalMeta').textContent=state.key?'Memuat data indikator…':`Hubungkan feed · ${state.active} · ${intervalLabel()}`;setChartEmpty(true,state.key?'Memuat candle historis Twelve Data…':'Hubungkan Twelve Data untuk memuat candle historis dan harga live.');
    if(!state.chart)return;
    [state.candles,state.closeLine,state.rangeHigh,state.rangeLow,state.stopLine,state.targetLine].forEach(s=>s.setData([]));state.candles.setMarkers([]);
    if(!state.key)return;
    try{
      const spec=intervalSpec(state.interval);const chartLookback=state.indicator==='user'?Math.max(300,Number(state.indicatorInputs.Lookback)||1500):300;const sourceSize=Math.min(5000,chartLookback*spec.multiplier);const mainPromise=fetchBars(sym,spec.sourceInterval,sourceSize).then(bars=>filterClosedXauBars(sym,spec.multiplier>1?aggregateBars(bars,spec.seconds):bars));const parentPromise=spec.sourceInterval==='1h'&&spec.multiplier===1?mainPromise:fetchBars(sym,'1h',300);const [bars,parent]=await Promise.all([mainPromise,parentPromise]);if(id!==state.loadId)return;
      state.bars=bars;state.htf=parent;const sec=spec.seconds;const now=Math.floor(Date.now()/1000);const last=state.bars.at(-1);if(last&&last.time+sec>now)state.bars.pop();
      if(!state.bars.length)throw new Error('Belum ada candle untuk instrumen dan timeframe ini.');
      state.candles.setData(state.bars);state.closeLine.setData(state.bars.map(b=>({time:b.time,value:b.close})));setChartEmpty(false);renderIndicator();state.signalAlertBaseline=state.bars.at(-1)?.time??null;updateHeader();const visibleEnd=state.bars.length+5;const visibleStart=Math.max(0,state.bars.length-35);state.chart.timeScale().setVisibleLogicalRange({from:visibleStart,to:visibleEnd});$('candleTime').textContent=`${Math.min(35,state.bars.length)} candle · ${intervalLabel()} · WITA`;
    }catch(error){if(id!==state.loadId)return;setChartEmpty(true,error.message+' Periksa API key atau kuota Twelve Data.');$('summarySignalMeta').textContent=`Data indikator belum tersedia · ${intervalLabel()}`;$('candleTime').textContent='Data candle tidak tersedia';}
  }

  function scheduleMyIndicatorDraw(){if(indicatorDrawPending)return;indicatorDrawPending=true;requestAnimationFrame(()=>{indicatorDrawPending=false;if(state.indicator==='user')drawMyIndicator()})}
  function drawMyIndicator(){
    const canvas=$('myIndicatorOverlay'),host=$('priceChart');if(!canvas||!host)return;
    const width=host.clientWidth,height=host.clientHeight,dpr=window.devicePixelRatio||1;
    canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);canvas.style.width=`${width}px`;canvas.style.height=`${height}px`;
    const ctx=canvas.getContext('2d');ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,width,height);
    if(state.indicator!=='user'||!state.userIndicatorResults||!state.bars.length||!state.chart)return;
    const timeScale=state.chart.timeScale();const bars=state.bars;const center=i=>timeScale.logicalToCoordinate(i);
    const lastX=center(bars.length-1);const priorX=center(Math.max(0,bars.length-2));const step=Math.abs(lastX-priorX)||timeScale.options().barSpacing||6;
    const xAxis={convertToPixel:i=>{const x=center(i);return x==null?lastX+(i-bars.length+1)*step:x}};
    const range=timeScale.getVisibleLogicalRange();const barSpacing=state.chart.timeScale().options().barSpacing||step;
    const axisChart={getVisibleRange:()=>range?{from:range.from,to:range.to}:null,getBarSpace:()=>({halfBar:barSpacing/2,gapBar:barSpacing})};
    const drawResults={...state.userIndicatorResults,extendData:{...(state.userIndicatorResults.extendData||{}),inputs:{...state.indicatorInputs,ShowInfoPanel:false}}};
    myIndicator.draw({ctx,xAxis,yAxis:{convertToPixel:value=>state.candles.priceToCoordinate(value)},indicator:drawResults,chart:axisChart,visibleRange:axisChart.getVisibleRange(),barSpace:axisChart.getBarSpace()});
  }
  function renderMyIndicator(alertNew=false){
    const data=state.bars.map(bar=>({timestamp:bar.time*1000,open:bar.open,high:bar.high,low:bar.low,close:bar.close}));
    if(state.liveBarTime===null&&data.length)data.push({...data.at(-1)});
    const higherBars=state.htf.map(bar=>({timestamp:bar.time*1000,open:bar.open,high:bar.high,low:bar.low,close:bar.close}));
    const result={extendData:{inputs:state.indicatorInputs,higherBars}};const rows=myIndicator.calc(data,result);state.userIndicatorResults=result;
    state.rangeHigh.setData([]);state.rangeLow.setData([]);state.stopLine.setData([]);state.targetLine.setData([]);state.candles.setMarkers([]);
    const ob=result._ob||{},zones=ob.zones||[],context=ob.contextZones||{},poi=context.poi||[],swings=context.zones||[],signals=[...(ob.sigs||[])].sort((a,b)=>(b.confirmedTime??b.t)-(a.confirmedTime??a.t));
    const latest=signals[0],signal=latest?{side:latest.buy?'BUY':'SELL',kind:latest.sr?'S&R':'OB',time:latest.confirmedTime??latest.t}:null;
    const bias=ob.bias===1?'BULLISH':ob.bias===-1?'BEARISH':'NEUTRAL';
    const supportCount=swings.filter(zone=>zone.s<0).length,resistanceCount=swings.filter(zone=>zone.s>0).length;
    renderIndicatorSummary({title:'My Indicator · OB + S&R',bias,ob:`${poi.length} zona fresh`,sr:`S ${supportCount} · R ${resistanceCount}`,signal});
    state.latestSignalIndex=ob.sigs?.reduce((latestIndex,item)=>Math.max(latestIndex,item.i),-1)??-1;drawMyIndicator();
    const liveIndex=state.liveBarTime===null?-1:state.bars.findIndex(bar=>bar.time===state.liveBarTime);const confirmedCount=liveIndex<0?state.bars.length:liveIndex;const lastClosed=confirmedCount?state.bars[confirmedCount-1]:null;
    if(alertNew&&lastClosed&&lastClosed.time>(state.signalAlertBaseline??Infinity)){
      const row=rows[confirmedCount-1];const signals=[['alOBBuy','BUY','OB'],['alOBSell','SELL','OB'],['alSRBuy','BUY','S&R'],['alSRSell','SELL','S&R']].filter(([key])=>row&&row[key]>row.alBase);
      if(signals.length){const [key,side,kind]=signals[0];sendSignalAlert({shape:side==='BUY'?'arrowUp':'arrowDown'},lastClosed,`My Indicator ${kind}`)}
    }
    if(lastClosed)state.signalAlertBaseline=lastClosed.time;
  }
  function atrValues(bars,length=14){const tr=bars.map((b,i)=>i?Math.max(b.high-b.low,Math.abs(b.high-bars[i-1].close),Math.abs(b.low-bars[i-1].close)):b.high-b.low);const out=Array(bars.length).fill(null);if(bars.length<length)return out;let seed=tr.slice(0,length).reduce((a,b)=>a+b,0)/length;out[length-1]=seed;for(let i=length;i<tr.length;i++){seed=(seed*(length-1)+tr[i])/length;out[i]=seed}return out}
  function rangeFor(time){let i=-1;for(let n=0;n<state.htf.length;n++){if(state.htf[n].time<=time)i=n;else break}return i>0?{high:state.htf[i-1].high,low:state.htf[i-1].low}:null}
  function renderIndicator(alertNew=false){
    if(state.indicator==='user'){renderMyIndicator(alertNew);return}
    state.userIndicatorResults=null;const overlay=$('myIndicatorOverlay');if(overlay){const ctx=overlay.getContext('2d');ctx.clearRect(0,0,overlay.width,overlay.height)}
    const bars=state.bars;if(!bars.length)return;const atr=atrValues(bars);const highs=[],lows=[],stops=[],targets=[],markers=[];let pendingBull=null,pendingBear=null,lastTrade=null;const liveIndex=state.liveBarTime===null?-1:bars.findIndex(b=>b.time===state.liveBarTime);const confirmedCount=liveIndex<0?bars.length:liveIndex;
    for(let i=0;i<bars.length;i++){
      const b=bars[i],range=rangeFor(b.time);if(range){highs.push({time:b.time,value:range.high});lows.push({time:b.time,value:range.low})}
      if(i>=confirmedCount){if(lastTrade&&i-lastTrade.index<=20){stops.push({time:b.time,value:lastTrade.stop});targets.push({time:b.time,value:lastTrade.target})}else{stops.push({time:b.time});targets.push({time:b.time})}continue}
      const start=Math.max(0,i-5);const priorHigh=i>=5?Math.max(...bars.slice(start,i).map(x=>x.high)):NaN;const priorLow=i>=5?Math.min(...bars.slice(start,i).map(x=>x.low)):NaN;
      const bullSweep=range&&b.low<range.low&&b.close>range.low;const bearSweep=range&&b.high>range.high&&b.close<range.high;
      if(bullSweep){pendingBull={low:b.low,target:range.high,atr:atr[i],mss:priorHigh,index:i};pendingBear=null}
      if(bearSweep){pendingBear={high:b.high,target:range.low,atr:atr[i],mss:priorLow,index:i};pendingBull=null}
      if(pendingBull&&i-pendingBull.index>12)pendingBull=null;if(pendingBear&&i-pendingBear.index>12)pendingBear=null;
      const buy=!!pendingBull&&Number.isFinite(pendingBull.mss)&&b.close>pendingBull.mss;const sell=!!pendingBear&&Number.isFinite(pendingBear.mss)&&b.close<pendingBear.mss;
      if(buy&&!sell){lastTrade={index:i,stop:pendingBull.low-(pendingBull.atr||0)*.1,target:pendingBull.target,side:'buy'};markers.push({time:b.time,position:'belowBar',color:'#62d6a2',shape:'arrowUp',text:`BUY ${price(state.active,b.close)}`});pendingBull=null}
      if(sell&&!buy){lastTrade={index:i,stop:pendingBear.high+(pendingBear.atr||0)*.1,target:pendingBear.target,side:'sell'};markers.push({time:b.time,position:'aboveBar',color:'#fa7883',shape:'arrowDown',text:`SELL ${price(state.active,b.close)}`});pendingBear=null}
      if(lastTrade&&i-lastTrade.index<=20){stops.push({time:b.time,value:lastTrade.stop});targets.push({time:b.time,value:lastTrade.target})}else{stops.push({time:b.time});targets.push({time:b.time})}
    }
    state.rangeHigh.setData(highs);state.rangeLow.setData(lows);state.stopLine.setData(stops);state.targetLine.setData(targets);state.candles.setMarkers(markers);state.latestSignalIndex=markers.length?bars.findIndex(b=>b.time===markers[markers.length-1].time):-1;const lastClosed=confirmedCount?bars[confirmedCount-1]:null,lastMarker=markers.at(-1);const lastSignalBar=lastMarker?bars.find(b=>b.time===lastMarker.time):null;renderIndicatorSummary({title:'CRT SMC',bias:'—',ob:'—',sr:'—',signal:lastMarker&&lastSignalBar?{side:lastMarker.shape==='arrowUp'?'BUY':'SELL',kind:'CRT',time:lastMarker.time*1000}:null});if(lastClosed)state.signalAlertBaseline=lastClosed.time;
  }
  function updateHeader(){const q=state.quotes.get(state.active);const bar=state.bars.at(-1);const value=q?.price??bar?.close;if(Number.isFinite(value))$('chartPrice').textContent=price(state.active,value);if(q){const move=delta(q.price,q.reference);$('chartChange').textContent=move===null?'LIVE':`${move>=0?'+':''}${move.toFixed(2)}% · LIVE`;$('chartChange').className='delayed-note '+changeClass(move)}else if(bar){$('chartChange').textContent=`${intervalLabel()} · ${new Date(bar.time*1000).toLocaleTimeString('id-ID',{timeZone:'Asia/Makassar',hour:'2-digit',minute:'2-digit'})} WITA`;$('chartChange').className='delayed-note'}}
  function onLivePrice(symbol,quote){
    if(symbol!==state.active||!state.chart||!state.key)return;
    if(symbol==='XAU/USD'&&isWeekendInWita(quote.time))return;
    const sec=intervalSpec(state.interval)?.seconds||300;const time=Math.floor(quote.time/sec)*sec;
    let last=state.bars.at(-1);if(!last||time<last.time)return;
    if(time>last.time){last={time,open:quote.price,high:quote.price,low:quote.price,close:quote.price};state.bars.push(last);state.liveBarTime=time}
    else{last.high=Math.max(last.high,quote.price);last.low=Math.min(last.low,quote.price);last.close=quote.price;state.liveBarTime=time}
    if(state.bars.length>5000){
      const visible=state.chart.timeScale().getVisibleLogicalRange();state.bars.shift();
      state.candles.setData(state.bars);state.closeLine.setData(state.bars.map(bar=>({time:bar.time,value:bar.close})));
      if(visible){const from=Math.max(0,visible.from-1),to=Math.max(from+1,visible.to-1);state.chart.timeScale().setVisibleLogicalRange({from,to})}
    }else{state.candles.update(last);state.closeLine.update({time:last.time,value:last.close})}
    updateHeader();if(time!==state._lastIndicatorBucket){state._lastIndicatorBucket=time;renderIndicator(true)}
  }
  function selectInstrument(symbol){const instrument=itemFor(symbol);if(!instrument)return;state.active=symbol;$('chartTitle').textContent=instrument.name;$('chartSymbol').textContent=symbol;renderWatchlist();updateHeader();loadChart()}
  function selectInterval(interval){const spec=intervalSpec(interval);if(!spec)return;state.interval=interval;document.querySelectorAll('#timeframes .tf[data-interval]').forEach(b=>b.classList.toggle('active',b.dataset.interval===interval));$('customTimeframeToggle').classList.toggle('active',interval.startsWith('custom:'));$('customTimeframeToggle').textContent=interval.startsWith('custom:')?spec.label:'Custom';loadChart()}
  function toggleWatchlist(){const open=$('marketLayout').classList.toggle('show-watchlist');$('toggleWatchlist').setAttribute('aria-expanded',String(open));$('toggleWatchlist').textContent=open?'× Tutup watchlist':'☷ Watchlist';$('focusWatchlist').setAttribute('aria-expanded',String(open));if(open)$('watchlistPanel').scrollIntoView({behavior:'smooth',block:'nearest'})}

  function renderWatchlist(){
    $('watchlistRows').innerHTML=WATCH.map(instrument=>{const quote=state.quotes.get(instrument.symbol),move=quote?delta(quote.price,quote.reference):null;return `<div class="watch-row ${instrument.symbol===state.active?'selected':''}" data-symbol="${instrument.symbol}"><div class="watch-symbol"><span class="flag ${instrument.cls||''}">${instrument.icon}</span><span class="symbol-lines"><b>${instrument.symbol.replace('/',' / ')}</b><small>${instrument.name}</small></span></div><span class="watch-price">${quote?price(instrument.symbol,quote.price):'—'}</span><span class="watch-change ${move===null?'neutral':changeClass(move)}">${move===null?'—':`${move>0?'+':''}${move.toFixed(2)}%`}</span></div>`}).join('');
    $('watchlistRows').querySelectorAll('.watch-row').forEach(row=>row.addEventListener('click',()=>selectInstrument(row.dataset.symbol)));
  }
  function renderMovers(){const moves=[...state.quotes.entries()].map(([symbol,q])=>({symbol,move:delta(q.price,q.reference)})).filter(x=>x.move!==null);if(!moves.length)return;moves.sort((a,b)=>Math.abs(b.move)-Math.abs(a.move));const top=moves[0],stable=moves.slice().sort((a,b)=>Math.abs(a.move)-Math.abs(b.move))[0];$('topMover').textContent=top.symbol;$('topMoverMeta').innerHTML=`<span class="${changeClass(top.move)}">${top.move>0?'+':''}${top.move.toFixed(2)}%</span> · sejak live`;$('stablePair').textContent=stable.symbol;$('stableMeta').textContent=`${stable.move>0?'+':''}${stable.move.toFixed(2)}% sejak live`}
  function renderQuote(symbol,quote){const move=delta(quote.price,quote.reference);const cardPrice=$(`price-${symbol}`),cardChange=$(`change-${symbol}`);if(cardPrice)cardPrice.textContent=price(symbol,quote.price);if(cardChange)renderChange(cardChange,move);if(symbol==='XAU/USD'){$('goldPrice').textContent=price(symbol,quote.price);renderChange($('goldChange'),move)}renderWatchlist();renderMovers();$('liveCount').textContent=`${state.quotes.size} LIVE`;if(state.quotes.size)$('watchlistStatus').textContent='Quote watchlist: Twelve Data live';onLivePrice(symbol,quote)}
  function connect(){
    if(!state.key){showModal();return}clearTimeout(state.retry);if(state.socket){try{state.socket.close()}catch{}}
    setConnection('connecting','MENGHUBUNGKAN');$('watchlistStatus').textContent='Menghubungkan quote watchlist…';let ws;
    try{ws=new WebSocket(WS_BASE+encodeURIComponent(state.key));state.socket=ws}catch{setConnection('','GAGAL MENYAMBUNG');toast('Koneksi quote Twelve Data gagal.');return}
    ws.addEventListener('open',()=>{state.reconnect=0;setConnection('connected','MENUNGGU QUOTE');ws.send(JSON.stringify({action:'subscribe',params:{symbols:WATCH.map(x=>x.symbol).join(',')}}));clearInterval(state.heartbeat);state.heartbeat=setInterval(()=>{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({action:'heartbeat'}))},10000)});
    ws.addEventListener('message',event=>{let data;try{data=JSON.parse(event.data)}catch{return}if(data.event==='price'&&data.symbol&&Number.isFinite(Number(data.price))){const prior=state.quotes.get(data.symbol),value=Number(data.price),seed=Number(data.day_open??data.open??data.previous_close??value);const q={price:value,reference:prior?.reference??seed,time:Number(data.timestamp)||Date.now()/1000};state.quotes.set(data.symbol,q);setConnection('connected','LIVE');renderQuote(data.symbol,q)}else if(data.event==='subscribe-status'&&data.fails?.length){$('watchlistStatus').textContent=`Simbol terbatas oleh paket: ${data.fails.map(x=>x.symbol).join(', ')}`}});
    ws.addEventListener('error',()=>{setConnection('','KESALAHAN KONEKSI');$('watchlistStatus').textContent='Periksa API key atau kuota quote Twelve Data'});
    ws.addEventListener('close',()=>{clearInterval(state.heartbeat);if(state.socket!==ws)return;setConnection('','TERPUTUS');$('watchlistStatus').textContent='Quote watchlist terputus. Mencoba kembali…';if(state.key){const delay=Math.min(30000,1500*Math.pow(2,state.reconnect++));state.retry=setTimeout(connect,delay)}});
  }

  function renderIndicatorInputs(){
    $('indicatorInputs').innerHTML=myIndicatorDefinitions.map(def=>{
      const value=state.indicatorInputs[def.id]??def.defval;const id=`indicator-input-${def.id}`;
      if(def.type==='bool')return `<label class="indicator-input toggle-input" for="${id}"><span>${def.name}</span><input id="${id}" data-input-id="${def.id}" type="checkbox" ${value?'checked':''}></label>`;
      if(def.type==='color')return `<label class="indicator-input color-input" for="${id}"><span>${def.name}</span><input id="${id}" data-input-id="${def.id}" type="color" value="${value}"></label>`;
      const type=def.type==='int'||def.type==='float'?'number':'text';const step=def.type==='int'?'1':def.type==='float'?'any':null;
      return `<label class="indicator-input" for="${id}"><span>${def.name}</span><input id="${id}" data-input-id="${def.id}" type="${type}" value="${value}" ${def.min==null?'':`min="${def.min}"`} ${def.max==null?'':`max="${def.max}"`} ${step?`step="${step}"`:''}></label>`;
    }).join('');
  }
  $('indicatorPicker').value=state.indicator==='user'?'user':'crt';$('indicatorLegend').innerHTML=state.indicator==='user'?'My Indicator · OB + S&amp;R':'CRT SMC · <i></i> LIVE';
  $('indicatorPicker').addEventListener('change',event=>{state.indicator=event.target.value;localStorage.setItem('bedufx.indicator',state.indicator);$('indicatorLegend').innerHTML=state.indicator==='user'?'My Indicator · OB + S&amp;R':'CRT SMC · <i></i> LIVE';state.signalAlertBaseline=state.bars.at(-1)?.time??null;loadChart()});
  $('indicatorSettingsOpen').addEventListener('click',()=>{renderIndicatorInputs();$('indicatorSettingsDialog').showModal()});
  $('indicatorInputs').addEventListener('change',event=>{const input=event.target.closest('[data-input-id]');if(!input)return;const def=myIndicatorDefinitions.find(item=>item.id===input.dataset.inputId);let value=input.type==='checkbox'?input.checked:input.value;if(input.type==='number'&&value!=='')value=def.type==='int'?parseInt(value,10):Number(value);state.indicatorInputs[def.id]=value;localStorage.setItem('bedufx.my-indicator.inputs',JSON.stringify(state.indicatorInputs));if(state.indicator==='user')renderIndicator(false)});
  $('resetIndicatorInputs').addEventListener('click',()=>{state.indicatorInputs={...defaultMyIndicatorInputs};localStorage.removeItem('bedufx.my-indicator.inputs');renderIndicatorInputs();if(state.indicator==='user')renderIndicator(false)});
  $('connectButton').addEventListener('click',()=>{const key=$('apiKey').value.trim();if(!key){modalError('Masukkan API key Twelve Data terlebih dahulu.');return}state.key=key;localStorage.setItem('atlasfx.twelvedata.key',key);modalError('');closeModal();connect();loadChart();toast('API key tersimpan di browser ini.')});
  $('clearKey').addEventListener('click',()=>{localStorage.removeItem('atlasfx.twelvedata.key');state.key='';state.quotes.clear();if(state.socket)state.socket.close();setConnection('','QUOTE TIDAK AKTIF');$('watchlistStatus').textContent='Hubungkan feed untuk quote dan candle live';$('goldPrice').textContent='—';renderWatchlist();loadChart();toast('API key lokal dihapus.')});
  ['settingsOpen','settingsOpenTop','chartConnect'].forEach(id=>$(id).addEventListener('click',showModal));$('settingsClose').addEventListener('click',closeModal);$('settingsModal').addEventListener('click',event=>{if(event.target===$('settingsModal'))closeModal()});$('toggleKey').addEventListener('click',()=>{$('apiKey').type=$('apiKey').type==='password'?'text':'password'});
  document.querySelectorAll('#timeframes .tf').forEach(button=>button.addEventListener('click',()=>selectInterval(button.dataset.interval)));
  $('customTimeframeToggle').addEventListener('click',()=>{const form=$('customTimeframeForm');form.hidden=!form.hidden;$('customTimeframeToggle').setAttribute('aria-expanded',String(!form.hidden));if(!form.hidden)$('customIntervalValue').focus()});
  $('customTimeframeForm').addEventListener('submit',event=>{event.preventDefault();const value=Number($('customIntervalValue').value),unit=$('customIntervalUnit').value,max=unit==='min'?59:unit==='hour'?23:30;if(!Number.isInteger(value)||value<(unit==='min'?2:1)||value>max){toast(`Pilih ${unit==='min'?'2–59 menit':unit==='hour'?'1–23 jam':'1–30 hari'}.`);return}selectInterval(`custom:${value}:${unit}`);$('customTimeframeForm').hidden=true;$('customTimeframeToggle').setAttribute('aria-expanded','false')});
  $('enableAlerts').addEventListener('click',activatePush);$('copyPushToken').addEventListener('click',copyPushToken);syncAlertButton();if(IS_NATIVE&&state.pushToken)activatePush();
  document.querySelectorAll('[data-chart-type]').forEach(button=>button.addEventListener('click',()=>{state.chartType=button.dataset.chartType;document.querySelectorAll('[data-chart-type]').forEach(x=>x.classList.toggle('active',x===button));if(state.chart){state.candles.applyOptions({visible:state.chartType==='candles'});state.closeLine.applyOptions({visible:state.chartType==='line'})}}));
  $('fitChart').addEventListener('click',()=>{const end=state.latestSignalIndex>=0?state.latestSignalIndex:state.bars.length-1;state.chart?.timeScale().setVisibleLogicalRange({from:Math.max(0,end-34),to:Math.min(state.bars.length+5,end+6)})});$('toggleFullscreen').addEventListener('click',()=>$('chartPanel').classList.toggle('fullscreen-chart'));$('toggleWatchlist').addEventListener('click',toggleWatchlist);$('focusWatchlist').addEventListener('click',toggleWatchlist);$('focusChart').addEventListener('click',()=>$('chartPanel').scrollIntoView({behavior:'smooth'}));window.addEventListener('keydown',event=>{if(event.key==='Escape'){closeModal();$('chartPanel').classList.remove('fullscreen-chart')}});
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState!=='visible'||!state.key)return;loadChart();if(!state.socket||state.socket.readyState===WebSocket.CLOSED||state.socket.readyState===WebSocket.CLOSING)connect()});
  function tick(){const now=new Date();$('clockText').textContent=new Intl.DateTimeFormat('id-ID',{timeZone:'Asia/Makassar',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(now)+' WITA';$('dateText').textContent=new Intl.DateTimeFormat('id-ID',{timeZone:'Asia/Makassar',weekday:'long',day:'2-digit',month:'long',year:'numeric'}).format(now).toUpperCase()}
  initChart();$('chartTitle').textContent=itemFor(state.active).name;loadChart();renderWatchlist();tick();setInterval(tick,1000);if(state.key){connect()}else{setConnection('','QUOTE TIDAK AKTIF');$('watchlistStatus').textContent='Hubungkan feed Twelve Data untuk quote dan candle live'}
})();
