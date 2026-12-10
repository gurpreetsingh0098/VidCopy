// VidCopy content script
// Workflow: pause video -> click Live Text -> drag a visible rectangle -> OCR ONLY that crop
// -> show recognized text -> copy automatically (with a manual Copy action in the result panel).
(() => {
  const VIDCOPY_VERSION = '2.0.0';
  if (window.__vidcopyVersion === VIDCOPY_VERSION) return;
  try { if (typeof window.__vidcopyCleanup === 'function') window.__vidcopyCleanup(); } catch (_) {}
  window.__vidcopyVersion = VIDCOPY_VERSION;
  window.__vidcopyLoaded = true;
  document.querySelectorAll('.vc-layer,style[data-vidcopy]').forEach((n) => n.remove());

  const ac = new AbortController();
  const sig = ac.signal;
  const on = (target, type, fn, capture = false) => target.addEventListener(type, fn, { capture, signal: sig });
  const alive = () => { try { return !!(chrome.runtime && chrome.runtime.id); } catch (_) { return false; } };

  const DEFAULTS = { copyMode: 'normal', accuracy: 'fast', language: 'eng', sparse: false, timeoutSeconds: 120 };
  let settings = { ...DEFAULTS };
  function loadSettings() { try { chrome.storage.sync.get(DEFAULTS, (s) => { settings = { ...DEFAULTS, ...s }; }); } catch (_) {} }
  loadSettings();
  const handleSettingsLoaded = (changes) => {
    if (!changes) { loadSettings(); return; }
    for (const key of Object.keys(DEFAULTS)) if (changes[key]) settings[key] = changes[key].newValue;
    if (changes.accuracy || changes.language) { preparedKey = ''; if (video) prepareEngines(); }
  };
  try { chrome.storage.onChanged.addListener(handleSettingsLoaded); } catch (_) {}

  let video = null;
  let active = false;
  let busy = false;
  let requestSeq = 0;
  const cancelled = new Set();
  let runToken = 0;
  let pointerDrag = null;
  let rafId = 0;
  let lastRectKey = '';
  let toastTimer = 0;
  let statusTimer = 0;
  let busySince = 0;
  let stage = 'starting';
  let selectionSurface = null;
  let marquee = null;
  let resultPanel = null;
  let resultTextarea = null;
  let preparedKey = '';
  let preparingKey = '';

  const FONT = '-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif';
  const css = `
    .vc-layer{all:initial;position:fixed;z-index:2147483647;pointer-events:none;display:none;left:0;top:0;width:0;height:0;font-family:${FONT};-webkit-font-smoothing:antialiased}
    .vc-btn{all:initial;box-sizing:border-box;position:absolute;z-index:8;top:12px;left:12px;width:36px;height:36px;border-radius:11px;display:flex;align-items:center;justify-content:center;color:#fff;cursor:pointer;pointer-events:auto;background:rgba(24,24,28,.78);backdrop-filter:blur(14px);box-shadow:inset 0 0 0 1px rgba(255,255,255,.16),0 4px 14px rgba(0,0,0,.28)}
    .vc-btn.vc-on{background:rgba(10,132,255,.94)}.vc-btn.vc-busy{animation:vc-pulse 1s ease-in-out infinite}
    .vc-ico{display:block;width:20px;height:20px;pointer-events:none}.vc-ico svg{display:block;width:100%;height:100%}
    .vc-tip{position:absolute;left:calc(100% + 8px);top:50%;white-space:nowrap;padding:6px 9px;border-radius:8px;background:rgba(24,24,28,.9);color:#fff;font:500 12px/1 ${FONT};opacity:0;transform:translate(-4px,-50%);pointer-events:none;transition:opacity .15s,transform .15s}
    @media(hover:hover) and (pointer:fine){.vc-btn:hover .vc-tip{opacity:1;transform:translate(0,-50%)}}
    @keyframes vc-pulse{0%,100%{box-shadow:0 4px 14px rgba(0,0,0,.28)}50%{box-shadow:0 0 0 5px rgba(10,132,255,.28),0 5px 18px rgba(10,132,255,.42)}}
    .vc-toast{all:initial;box-sizing:border-box;position:absolute;z-index:9;top:14px;left:50%;display:flex;align-items:center;gap:8px;max-width:calc(100% - 120px);padding:7px 12px;border-radius:999px;color:#fff;font:500 13px/1.25 ${FONT};background:rgba(24,24,28,.88);backdrop-filter:blur(14px);box-shadow:0 5px 18px rgba(0,0,0,.3);pointer-events:none;white-space:nowrap;opacity:0;transform:translate(-50%,-5px);transition:opacity .14s,transform .14s}
    .vc-toast.vc-show{opacity:1;transform:translate(-50%,0)}.vc-toast.vc-error{white-space:normal;border-radius:12px}.vc-toast .vc-dim{color:rgba(255,255,255,.65);font-variant-numeric:tabular-nums}
    .vc-toast .vc-spin{width:15px;height:15px;border:2px solid rgba(255,255,255,.25);border-top-color:#fff;border-radius:50%;animation:vc-rotate .7s linear infinite;flex:none}
    @keyframes vc-rotate{to{transform:rotate(360deg)}}
    .vc-select-surface{position:absolute;z-index:2;inset:0;pointer-events:auto;cursor:crosshair;touch-action:none;background:rgba(0,0,0,.015);user-select:none;-webkit-user-select:none}
    .vc-marquee{position:absolute;z-index:3;box-sizing:border-box;border:2px solid #1689ff;background:rgba(22,137,255,.23);outline:1px solid rgba(255,255,255,.92);box-shadow:0 0 0 1px rgba(0,70,160,.8),0 2px 12px rgba(0,80,180,.32);pointer-events:none;min-width:1px;min-height:1px}
    .vc-result{all:initial;box-sizing:border-box;position:absolute;z-index:7;top:58px;left:50%;transform:translateX(-50%);width:min(620px,calc(100% - 32px));max-height:min(48%,330px);padding:12px;border-radius:12px;background:rgba(20,22,27,.96);color:#fff;font:13px/1.4 ${FONT};box-shadow:0 8px 30px rgba(0,0,0,.42);pointer-events:auto;display:flex;flex-direction:column;gap:8px}
    .vc-result-head{display:flex;align-items:center;justify-content:space-between;gap:10px;font:600 13px/1.2 ${FONT}}
    .vc-result-status{font:11px/1.2 ${FONT};color:#8fe3a1}
    .vc-result textarea{all:initial;display:block;box-sizing:border-box;width:100%;min-height:80px;max-height:220px;resize:vertical;overflow:auto;padding:9px;border:1px solid rgba(255,255,255,.15);border-radius:7px;background:#0e1014;color:#f5f5f7;font:13px/1.5 ui-monospace,Consolas,monospace;white-space:pre-wrap;user-select:text;-webkit-user-select:text}
    .vc-result-actions{display:flex;justify-content:flex-end;gap:7px}
    .vc-result button{all:initial;box-sizing:border-box;padding:7px 11px;border-radius:7px;background:rgba(255,255,255,.12);color:#fff;font:600 12px/1 ${FONT};cursor:pointer}
    .vc-result button.vc-primary{background:#1689ff}.vc-result button:active{transform:scale(.98)}
    @media(prefers-reduced-motion:reduce){.vc-btn,.vc-toast,.vc-tip{transition:none!important;animation:none!important}}
  `;
  const styleEl = document.createElement('style');
  styleEl.dataset.vidcopy = '1';
  styleEl.textContent = css;

  const SVGNS = 'http://www.w3.org/2000/svg';
  function iconSvg(kind) {
    const paths = kind === 'scan'
      ? ['M3 7V5a2 2 0 0 1 2-2h2','M17 3h2a2 2 0 0 1 2 2v2','M21 17v2a2 2 0 0 1-2 2h-2','M7 21H5a2 2 0 0 1-2-2v-2','M7 8h8','M7 12h10','M7 16h6']
      : ['M5 12.5l4.5 4.5L19 7.5'];
    const svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('viewBox','0 0 24 24'); svg.setAttribute('fill','none'); svg.setAttribute('stroke','currentColor'); svg.setAttribute('stroke-width','1.8'); svg.setAttribute('stroke-linecap','round'); svg.setAttribute('stroke-linejoin','round');
    for (const d of paths) { const p=document.createElementNS(SVGNS,'path'); p.setAttribute('d',d); svg.appendChild(p); }
    return svg;
  }
  const h = (tag, cls) => { const el = document.createElement(tag); if (cls) el.className = cls; return el; };

  const layer = h('div','vc-layer');
  const btn = h('button','vc-btn'); btn.type='button'; btn.setAttribute('aria-label','Select an area to read text');
  const ico = h('span','vc-ico'); ico.appendChild(iconSvg('scan'));
  const tip = h('span','vc-tip'); tip.textContent='Select text from video'; btn.append(ico,tip);
  const toastEl = h('div','vc-toast');
  const toastIcon = h('span'); const toastText = h('span'); const toastDim = h('span','vc-dim');
  toastEl.append(toastIcon,toastText,toastDim);
  layer.append(btn,toastEl);
  ['click','dblclick','mousedown','mouseup','pointerdown','pointerup','touchstart','contextmenu'].forEach((type)=>layer.addEventListener(type,(e)=>e.stopPropagation()));

  function mount() {
    if (!styleEl.isConnected) (document.head || document.documentElement).appendChild(styleEl);
    const fullscreenHost = document.fullscreenElement instanceof HTMLVideoElement ? null : document.fullscreenElement;
    const host = fullscreenHost || document.documentElement;
    if (layer.parentNode !== host) host.appendChild(layer);
  }
  function syncButton() {
    btn.classList.toggle('vc-on',active); btn.classList.toggle('vc-busy',busy);
    btn.replaceChildren(); const icon=h('span','vc-ico'); icon.appendChild(iconSvg('scan'));
    const label=h('span','vc-tip'); label.textContent=busy?'Reading…':active?'Cancel selection':'Select text from video'; btn.append(icon,label);
    btn.setAttribute('aria-label',busy?'Cancel text recognition':active?'Cancel area selection':'Select an area to read text');
  }
  function toast(message,kind='info',seconds=2,stageText='') {
    clearTimeout(toastTimer); toastEl.className='vc-toast vc-show'+(kind==='error'?' vc-error':'');
    toastIcon.replaceChildren();
    if (kind==='busy') { const spin=h('span','vc-spin'); toastIcon.appendChild(spin); }
    else if (kind==='error') { toastIcon.textContent='⚠'; }
    else if (kind==='success') { toastIcon.textContent='✓'; }
    toastText.textContent=message; toastDim.textContent=stageText;
    if (seconds>0) toastTimer=setTimeout(()=>toastEl.classList.remove('vc-show'),seconds*1000);
  }
  function hideToast(){clearTimeout(toastTimer);toastEl.classList.remove('vc-show');}

  function visibleEnough(v) {
    if (!v || !v.isConnected) return false;
    const r=v.getBoundingClientRect();
    return r.width>=150 && r.height>=80 && r.bottom>0 && r.right>0 && r.top<innerHeight && r.left<innerWidth;
  }
  function videoMap(v) {
    const r = v.getBoundingClientRect();
    const geometry = globalThis.VidCopyRegionGeometry;
    if (!geometry) throw new Error('Video region geometry helper is unavailable. Reload VidCopy.');
    return geometry.createVideoMap({
      left: r.left, top: r.top, width: r.width, height: r.height,
      videoWidth: v.videoWidth, videoHeight: v.videoHeight,
      objectFit: getComputedStyle(v).objectFit || 'contain',
      objectPosition: getComputedStyle(v).objectPosition || '50% 50%'
    });
  }
  const clampClientRect = (rect, map) => globalThis.VidCopyRegionGeometry.clampClientRect(rect, map);
  const clientRectToSource = (rect, map) => globalThis.VidCopyRegionGeometry.clientRectToSource(rect, map);

  // The selection surface exists only after the user clicks the Live Text button.
  // It captures a rectangle; no full-frame OCR or text overlay is built.
  function createSelectionSurface() {
    removeSelectionSurface();
    selectionSurface=h('div','vc-select-surface');
    marquee=h('div','vc-marquee'); marquee.style.display='none';
    selectionSurface.appendChild(marquee);
    layer.insertBefore(selectionSurface,btn);
    on(selectionSurface,'pointerdown',onPointerDown);
  }
  function removeResultPanel(){ if(resultPanel){resultPanel.remove();resultPanel=null;resultTextarea=null;} }
  function removeSelectionSurface(){ if(selectionSurface){selectionSurface.remove();selectionSurface=null;} marquee=null; pointerDrag=null; }
  function deactivate() {
    cancelCurrentOcr(); runToken++; busy=false; active=false; pointerDrag=null;
    clearInterval(statusTimer); statusTimer=0; removeSelectionSurface(); removeResultPanel(); hideToast(); syncButton();
  }
  function updateMarquee(rect) {
    if(!marquee)return;
    const r=video.getBoundingClientRect();
    marquee.style.left=(rect.left-r.left)+'px'; marquee.style.top=(rect.top-r.top)+'px';
    marquee.style.width=rect.width+'px'; marquee.style.height=rect.height+'px'; marquee.style.display='block';
  }
  function onPointerDown(e) {
    if(!active||busy||(e.button!=null&&e.button!==0)) return;
    let map; try{map=videoMap(video);}catch(_){return;}
    if(e.clientX<map.visible.left||e.clientX>map.visible.right||e.clientY<map.visible.top||e.clientY>map.visible.bottom)return;
    e.preventDefault(); e.stopPropagation(); removeResultPanel(); hideToast();
    pointerDrag={pointerId:e.pointerId,startX:e.clientX,startY:e.clientY,currentX:e.clientX,currentY:e.clientY};
    try{selectionSurface.setPointerCapture(e.pointerId);}catch(_){}
    updateMarquee({left:e.clientX,top:e.clientY,right:e.clientX,bottom:e.clientY,width:0,height:0});
  }
  function onPointerMove(e) {
    if(!pointerDrag||e.pointerId!==pointerDrag.pointerId)return;
    try {
      const map=videoMap(video), p=clampClientRect({left:pointerDrag.startX,top:pointerDrag.startY,right:e.clientX,bottom:e.clientY},map);
      pointerDrag.currentX=e.clientX; pointerDrag.currentY=e.clientY;
      updateMarquee(p);
    } catch (_) {}
  }
  async function onPointerUp(e) {
    if(!pointerDrag||e.pointerId!==pointerDrag.pointerId)return;
    const p=pointerDrag; pointerDrag=null;
    const raw={left:p.startX,top:p.startY,right:e.clientX,bottom:e.clientY};
    let map,rect;
    try{map=videoMap(video);rect=clampClientRect(raw,map);}catch(err){toast(err.message,'error',3);return;}
    if(rect.width<8||rect.height<8){toast('Drag a larger rectangle around the text','info',2);return;}
    updateMarquee(rect);
    await recognizeSelection(video,rect);
  }
  on(document,'pointermove',onPointerMove,true);
  on(document,'pointerup',onPointerUp,true);
  on(document,'pointercancel',()=>{pointerDrag=null;if(marquee)marquee.style.display='none';},true);

  function ensureResultPanel() {
    removeResultPanel();
    resultPanel=h('section','vc-result');
    const head=h('div','vc-result-head'); const title=h('span'); title.textContent='Recognized text';
    const status=h('span','vc-result-status'); status.textContent='Copied to clipboard'; head.append(title,status);
    resultTextarea=document.createElement('textarea'); resultTextarea.readOnly=true; resultTextarea.setAttribute('aria-label','Recognized text');
    const actions=h('div','vc-result-actions');
    const another=h('button'); another.type='button'; another.textContent='Select another area';
    another.addEventListener('click',(e)=>{e.preventDefault();e.stopPropagation();removeResultPanel();toast('Drag around another text area','info',2);});
    const copy=h('button','vc-primary'); copy.type='button'; copy.textContent='Copy'; copy.style.display='none';
    copy.addEventListener('click',async(e)=>{e.preventDefault();e.stopPropagation();const ok=await writeClipboard(resultTextarea.value);status.textContent=ok?'Copied to clipboard':'Clipboard unavailable';toast(ok?'Copied text':'Could not access clipboard',ok?'success':'error',2);});
    actions.append(another,copy); resultPanel.append(head,resultTextarea,actions); layer.appendChild(resultPanel);
    return {status,copy};
  }
  function linesToText(res) {
    const lines=Array.isArray(res.lines)?res.lines:[];
    const blocks=Array.isArray(res.blocks)&&res.blocks.length?res.blocks.map(b=>({from:b.from,to:b.to})): [{from:0,to:lines.length}];
    const out=[];
    for(const block of blocks){
      const blockLines=[];
      for(let i=Math.max(0,block.from);i<Math.min(lines.length,block.to);i++){
        const ws=(lines[i]||[]).filter(w=>w&&String(w.t||'').trim()).sort((a,b)=>(a.x0||0)-(b.x0||0));
        if(ws.length)blockLines.push(ws.map(w=>String(w.t)).join(' '));
      }
      if(blockLines.length)out.push(blockLines.join('\n'));
    }
    let text=out.join('\n');
    if(settings.copyMode==='oneline')text=text.replace(/\s*\n\s*/g,' ').replace(/\s{2,}/g,' ');
    return text.trim();
  }
  async function writeClipboard(text){
    try{await navigator.clipboard.writeText(text);return true;}catch(_){}
    const ta=document.createElement('textarea');ta.value=text;ta.style.cssText='position:fixed;left:-9999px;top:0;opacity:0';document.body.appendChild(ta);ta.select();let ok=false;try{ok=document.execCommand('copy');}catch(_){}ta.remove();return ok;
  }

  function currentTimeout(){const n=Number.parseInt(settings.timeoutSeconds,10);return Number.isFinite(n)?Math.max(10,Math.min(600,n)):120;}
  function showBusy(){const s=Math.floor((Date.now()-busySince)/1000);toast('Reading selected area','busy',0,`${stage} · ${s}s`);}
  function setStage(s){stage=s;if(busy)showBusy();}
  const handleProgressMessage = (m) => { if (m && m.type === 'vc-progress' && busy) setStage(m.stage); };
  try { chrome.runtime.onMessage.addListener(handleProgressMessage); } catch (_) {}
  function startBusy(){busy=true;busySince=Date.now();stage='cropping selected area';showBusy();clearInterval(statusTimer);statusTimer=setInterval(showBusy,1000);syncButton();}
  function stopBusy(){busy=false;clearInterval(statusTimer);statusTimer=0;syncButton();}
  function saveDiag(extra){try{chrome.storage.local.set({lastRun:Object.assign({when:new Date().toISOString(),version:chrome.runtime.getManifest().version,host:location.hostname,video:video?{w:video.videoWidth,h:video.videoHeight}:null,ua:navigator.userAgent},extra)});}catch(_){}}

  const nextFrames=(n)=>new Promise((resolve)=>{const step=()=>--n<=0?resolve():requestAnimationFrame(step);requestAnimationFrame(step);});
  async function captureSelectedCrop(v,screenRect){
    const map=videoMap(v),srcRect=clientRectToSource(screenRect,map);
    try{
      const c=document.createElement('canvas');c.width=srcRect.width;c.height=srcRect.height;
      const ctx=c.getContext('2d',{willReadFrequently:true});
      ctx.drawImage(v,srcRect.x,srcRect.y,srcRect.width,srcRect.height,0,0,srcRect.width,srcRect.height);
      const dataUrl=c.toDataURL('image/png');
      return {dataUrl,width:c.width,height:c.height,captureMethod:'video-canvas-region',sourceRect:srcRect};
    }catch(videoCaptureError){
      if(window!==window.top)throw new Error('This embedded video blocks direct frame access; region screenshot fallback is unavailable inside this frame');
      // Cross-origin video fallback: capture the visible tab, then crop the selected rectangle
      // immediately. Only the selected crop is sent to OCR; the rest of the screenshot is discarded.
      const oldVisibility=layer.style.visibility;layer.style.visibility='hidden';await nextFrames(2);
      let response;
      try{response=await chrome.runtime.sendMessage({type:'capture-tab'});}finally{layer.style.visibility=oldVisibility;}
      if(!response||response.error)throw new Error(response&&response.error||'Could not capture selected video region');
      const img=new Image();img.src=response.dataUrl;await img.decode();
      const ratioX=img.naturalWidth/innerWidth,ratioY=img.naturalHeight/innerHeight;
      const sx=Math.max(0,Math.floor(srcRect.screenRect.left*ratioX)),sy=Math.max(0,Math.floor(srcRect.screenRect.top*ratioY));
      const sw=Math.min(img.naturalWidth-sx,Math.ceil(srcRect.screenRect.width*ratioX));
      const sh=Math.min(img.naturalHeight-sy,Math.ceil(srcRect.screenRect.height*ratioY));
      if(sw<2||sh<2)throw new Error('Selected region is outside the captured viewport');
      const c=document.createElement('canvas');c.width=sw;c.height=sh;c.getContext('2d',{willReadFrequently:true}).drawImage(img,sx,sy,sw,sh,0,0,sw,sh);
      return {dataUrl:c.toDataURL('image/png'),width:sw,height:sh,captureMethod:'tab-screenshot-region',sourceRect:srcRect,videoCaptureError:String(videoCaptureError&&videoCaptureError.message||videoCaptureError)};
    }
  }

  let currentOperationId='';
  function cancelCurrentOcr(){if(!currentOperationId)return;const id=currentOperationId;currentOperationId='';cancelled.add(id);try{chrome.runtime.sendMessage({type:'ocr-cancel',requestId:id}).catch(()=>{});}catch(_){}}
  async function recognizeSelection(v,rect){
    const token=++runToken;const requestId=`${Date.now()}-${++requestSeq}`;currentOperationId=requestId;
    startBusy();
    const timeoutSeconds=currentTimeout();let timeoutHandle=0;let timedOut=false;
    const operation=(async()=>{
      setStage('cropping selected area');
      const crop=await captureSelectedCrop(v,rect);
      if(cancelled.has(requestId))throw new Error('aborted');
      setStage('recognizing selected text');
      const response=await chrome.runtime.sendMessage({type:'ocr',requestId,image:crop.dataUrl,sparse:!!settings.sparse,accurate:settings.accuracy==='best'||(settings.language&&settings.language!=='eng'),language:settings.language||'eng',timeoutSeconds});
      return {crop,response};
    })();
    const timed=new Promise((_,reject)=>{timeoutHandle=setTimeout(()=>{timedOut=true;cancelled.add(requestId);try{chrome.runtime.sendMessage({type:'ocr-cancel',requestId}).catch(()=>{});}catch(_){}reject(new Error(`OCR timed out after ${timeoutSeconds}s`));},timeoutSeconds*1000+15000);});
    try{
      const {crop,response}=await Promise.race([operation,timed]);
      if(token!==runToken)return;
      if(!response||response.error)throw new Error(response&&response.error||'OCR returned no response');
      const text=linesToText(response);
      const elapsed=Math.max(1,Math.ceil((Date.now()-busySince)/1000));
      saveDiag({ok:!!text,workflow:'region-only',selectedRegion:{left:rect.left,top:rect.top,width:rect.width,height:rect.height},crop:{width:crop.width,height:crop.height,captureMethod:crop.captureMethod,sourceRect:crop.sourceRect},accuracy:settings.accuracy,timeoutSeconds,elapsedSeconds:elapsed,engines:response.info,recognizedLines:(response.lines||[]).length,recognizedCharacters:text.length});
      if(text){
        const ok=await writeClipboard(text);
        const panel=ensureResultPanel();resultTextarea.value=text;panel.copy.style.display='block';panel.status.textContent=ok?'Copied to clipboard': 'Copy manually';
        toast(ok?`Copied selected text · ${elapsed}s`:`Text recognized · clipboard unavailable · ${elapsed}s`,ok?'success':'error',4);
      }else{
        const panel=ensureResultPanel();resultTextarea.value='';panel.copy.style.display='none';panel.status.textContent='No readable text found in this area';
        toast(`No readable text in selected area · ${elapsed}s`,'error',5);
      }
    }catch(error){
      if(token!==runToken)return;
      if(/aborted/i.test(String(error&&error.message)))return;
      saveDiag({ok:false,workflow:'region-only',error:String(error&&error.message||error),stage,timeoutSeconds});
      toast(`Could not read selected area · ${error.message}`,'error',7);
    }finally{
      clearTimeout(timeoutHandle);if(currentOperationId===requestId)currentOperationId='';
      if(token===runToken) stopBusy();
      if(timedOut) setTimeout(()=>cancelled.delete(requestId),60000);
      else cancelled.delete(requestId);
    }
  }

  async function activate(){
    if(active||busy||!video)return;
    if(!alive()){toast('VidCopy was updated. Reload this page.','error',5);return;}
    if(!video.paused)video.pause();
    active=true;startLoop();createSelectionSurface();syncButton();
    toast('Drag a rectangle around the text to recognize','info',4);
  }
  btn.addEventListener('click',()=>{if(active||busy)deactivate();else activate();});
  on(document,'keydown',(e)=>{if(e.key==='Escape'&&(active||busy)){e.preventDefault();deactivate();}},true);

  // Position the controls on the video while paused. The selection surface is the only OCR interaction.
  function tick(){
    rafId=0;
    if(!video||!visibleEnough(video)){if(active)deactivate();hideLayer();return;}
    mount();const r=video.getBoundingClientRect();const key=[r.left,r.top,r.width,r.height,video.videoWidth,video.videoHeight].join(',');
    if(key!==lastRectKey){lastRectKey=key;layer.style.left=r.left+'px';layer.style.top=r.top+'px';layer.style.width=r.width+'px';layer.style.height=r.height+'px';}
    rafId=requestAnimationFrame(tick);
  }
  function startLoop(){layer.style.display='block';mount();lastRectKey='';if(!rafId)rafId=requestAnimationFrame(tick);}
  function hideLayer(){layer.style.display='none';if(rafId){cancelAnimationFrame(rafId);rafId=0;}}

  function pickBestVideo(){const candidates=[...document.querySelectorAll('video')].filter(visibleEnough);if(!candidates.length)return null;return candidates.sort((a,b)=>{const ra=a.getBoundingClientRect(),rb=b.getBoundingClientRect();return rb.width*rb.height-ra.width*ra.height;})[0];}
  function prepareEngines(){
    const language=settings.language||'eng';const accurate=settings.accuracy==='best'||language!=='eng';const key=`${accurate?'best':'fast'}:${language}`;
    if(preparedKey===key||preparingKey===key)return;preparingKey=key;
    try{chrome.runtime.sendMessage({type:'ocr-prepare',accurate,language}).then((r)=>{if(r&&r.ready)preparedKey=key;}).catch((e)=>console.info('[VidCopy] OCR engine will initialize on selection:',e&&e.message||e)).finally(()=>{if(preparingKey===key)preparingKey='';});}catch(_){preparingKey='';}
  }
  function showFor(v){if(active||busy)return;video=v;startLoop();prepareEngines();}
  on(document,'pause',(e)=>{if(!(e.target instanceof HTMLVideoElement)||e.target.ended||!visibleEnough(e.target))return;showFor(e.target);},true);
  const onPlay=(e)=>{if(!(e.target instanceof HTMLVideoElement)||!visibleEnough(e.target))return;if(!video||!video.isConnected||e.target===video){video=e.target;prepareEngines();}if(e.target!==video)return;if(active||busy)deactivate();hideLayer();};
  on(document,'play',onPlay,true);on(document,'playing',onPlay,true);on(document,'emptied',onPlay,true);
  on(document,'seeking',(e)=>{if(e.target===video&&(active||busy))deactivate();},true);
  on(document,'fullscreenchange',()=>{lastRectKey='';if(layer.style.display!=='none')mount();},true);

  // Make extension updates safe in already-open tabs. All document/window listeners
  // registered through `on()` share this AbortController; explicit Chrome listeners,
timers and overlay nodes are detached here as well.
  function cleanupVidCopy() {
    try { cancelCurrentOcr(); } catch (_) {}
    runToken++; active = false; busy = false; pointerDrag = null;
    try { ac.abort(); } catch (_) {}
    clearTimeout(toastTimer); clearInterval(statusTimer);
    if (rafId) cancelAnimationFrame(rafId);
    try { chrome.runtime.onMessage.removeListener(handleProgressMessage); } catch (_) {}
    try { chrome.storage.onChanged.removeListener(handleSettingsLoaded); } catch (_) {}
    try { layer.remove(); styleEl.remove(); } catch (_) {}
    if (window.__vidcopyVersion === VIDCOPY_VERSION) {
      delete window.__vidcopyCleanup;
      window.__vidcopyLoaded = false;
      window.__vidcopyVersion = '';
    }
  }
  window.__vidcopyCleanup = cleanupVidCopy;

  const initial=pickBestVideo();
  if(initial){ video=initial; if(initial.paused) showFor(initial); else prepareEngines(); }
})();

  function cleanupVidCopy() {
    try { cancelCurrentOcr(); } catch (_) {}
    runToken++; active = false; busy = false; pointerDrag = null;
    try { ac.abort(); } catch (_) {}
    clearTimeout(toastTimer); clearInterval(statusTimer);
    if (rafId) cancelAnimationFrame(rafId);
    try { chrome.runtime.onMessage.removeListener(handleProgressMessage); } catch (_) {}
    try { chrome.storage.onChanged.removeListener(handleSettingsLoaded); } catch (_) {}
    try { layer.remove(); styleEl.remove(); } catch (_) {}
    if (window.__vidcopyVersion === VIDCOPY_VERSION) {
      delete window.__vidcopyCleanup;
      window.__vidcopyLoaded = false;
      window.__vidcopyVersion = '';
    }
  }
  window.__vidcopyCleanup = cleanupVidCopy;

  const initial=pickBestVideo();
  if(initial){ video=initial; if(initial.paused) showFor(initial); else prepareEngines(); }
})();
