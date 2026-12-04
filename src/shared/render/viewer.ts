/**
 * Inline deck runtime (no dependencies). Handles scaling, keyboard/touch navigation, slide transitions
 * (Web Animations API, motion presets from the registry), count-up stats, optional Chart.js and Lottie,
 * and a postMessage API used by the studio preview. Honors prefers-reduced-motion.
 */
export function viewerScript(): string {
  return `(()=>{
const cfg=JSON.parse(document.getElementById('vellum-config').textContent);
const stage=document.querySelector('.stage');const slides=[...document.querySelectorAll('.slide')];
const bar=document.querySelector('.progress');const pn=document.querySelector('.pn b');
const reduce=matchMedia('(prefers-reduced-motion: reduce)').matches;
let cur=-1,busy=null;
function fit(){const s=Math.min(innerWidth/1920,innerHeight/1080);stage.style.transform='translate(-50%,-50%) scale('+s+')';}
addEventListener('resize',fit);fit();
function countUp(sl){sl.querySelectorAll('[data-count]').forEach(el=>{const to=+el.dataset.count,dec=+el.dataset.dec,pre=el.dataset.pre||'',suf=el.dataset.suf||'',sep=el.dataset.sep==='1';
 const fmt=v=>{let s=v.toFixed(dec);if(sep)s=Number(s).toLocaleString('en-US',{minimumFractionDigits:dec,maximumFractionDigits:dec});return pre+s+suf};
 if(reduce){el.textContent=fmt(to);return}const t0=performance.now(),D=1400;
 const step=t=>{const p=Math.min(1,(t-t0)/D),e=1-Math.pow(1-p,4);el.textContent=fmt(to*e);if(p<1)requestAnimationFrame(step)};requestAnimationFrame(step)})}
function charts(sl){if(!window.Chart)return;sl.querySelectorAll('canvas[data-chartjs]:not([data-done])').forEach(cv=>{cv.dataset.done=1;const c=JSON.parse(cv.dataset.chartjs);
 const css=getComputedStyle(sl);const col=i=>css.getPropertyValue('--c'+(i%6+1)).trim();const type={hbar:'bar',area:'line',donut:'doughnut'}[c.type]||c.type;
 Chart.defaults.color=css.getPropertyValue('--muted').trim();Chart.defaults.font.family=css.getPropertyValue('--font-b');Chart.defaults.font.size=22;
 new Chart(cv,{type,data:{labels:c.labels,datasets:c.series.map((s,i)=>({label:s.name,data:s.values,backgroundColor:type==='doughnut'?c.labels.map((_,j)=>col(j)):col(i),borderColor:col(i),fill:c.type==='area',tension:.35,borderRadius:8,borderWidth:type==='doughnut'?0:4}))},
 options:{indexAxis:c.type==='hbar'?'y':'x',responsive:true,maintainAspectRatio:false,animation:reduce?false:{duration:1200},plugins:{legend:{display:c.series.length>1||type==='doughnut'}},scales:type==='doughnut'?{}:{x:{grid:{display:false}},y:{grid:{color:css.getPropertyValue('--line').trim()}}}}})})}
function lotties(sl){if(!window.lottie)return;const data=cfg.lottie||{};sl.querySelectorAll('[data-lottie]:not([data-done])').forEach(el=>{el.dataset.done=1;const d=data[el.dataset.lottie];if(d)lottie.loadAnimation({container:el,renderer:'svg',loop:true,autoplay:!reduce,animationData:d})})}
function go(n,dir){n=Math.max(0,Math.min(slides.length-1,n));if(n===cur)return;const prev=slides[cur],next=slides[n];dir=dir||(n>cur?1:-1);
 if(busy){busy.forEach(a=>a.finish())}
 if(prev){prev.classList.remove('is-active');prev.classList.add('is-leaving')}
 next.classList.remove('is-active');void next.offsetWidth;next.classList.add('is-active');
 const preset=cfg.motion[next.dataset.transition]||cfg.motion[cfg.transition]||{in:[],out:[]};
 const dur=cfg.duration;const anims=[];
 if(!reduce&&prev&&dur>0&&preset.in.length){
  const fix=k=>k.map(f=>{const o={...f};if(o.transform)o.transform=o.transform.replace('var(--dir, 1) * 8%',(dir*8)+'%').replace('calc(','(');return o});
  anims.push(next.animate(fix(preset.in),{duration:dur,easing:'cubic-bezier(.2,.75,.15,1)',fill:'both'}));
  if(preset.out.length)anims.push(prev.animate(fix(preset.out),{duration:dur*.8,easing:'ease-in',fill:'both'}));
 }
 busy=anims;const done=()=>{if(prev)prev.classList.remove('is-leaving');anims.forEach(a=>a.cancel());busy=null};
 if(anims.length)Promise.all(anims.map(a=>a.finished)).then(done,done);else done();
 cur=n;if(bar)bar.style.width=((n+1)/slides.length*100)+'%';if(pn)pn.textContent=n+1;
 countUp(next);charts(next);lotties(next);
 if(cfg.mode!=='preview')history.replaceState(null,'','#'+(n+1));
 parent!==window&&parent.postMessage({type:'vellum:slide',index:n,id:next.dataset.id},'*');}
function nav(d){go(cur+d,d)}
addEventListener('keydown',e=>{if(e.target.closest&&e.target.closest('input,textarea'))return;const k=e.key;
 if(['ArrowRight','ArrowDown','PageDown',' ','Enter'].includes(k)){e.preventDefault();nav(1)}else if(['ArrowLeft','ArrowUp','PageUp','Backspace'].includes(k)){e.preventDefault();nav(-1)}
 else if(k==='Home')go(0);else if(k==='End')go(slides.length-1);else if(k==='f'||k==='F'){document.fullscreenElement?document.exitFullscreen():document.documentElement.requestFullscreen().catch(()=>{})}});
document.addEventListener('click',e=>{if(e.target.closest('a'))return;if(cfg.mode==='preview'&&!e.shiftKey)return;nav(e.clientX>innerWidth/2?1:-1)});
let tx=null;addEventListener('touchstart',e=>{tx=e.touches[0].clientX},{passive:true});addEventListener('touchend',e=>{if(tx==null)return;const dx=e.changedTouches[0].clientX-tx;if(Math.abs(dx)>40)nav(dx<0?1:-1);tx=null});
addEventListener('message',e=>{const m=e.data||{};if(m.type==='vellum:goto'){const i=typeof m.index==='number'?m.index:slides.findIndex(s=>s.dataset.id===m.id);if(i>=0)go(i)}else if(m.type==='vellum:nav')nav(m.dir)});
const h=parseInt(location.hash.slice(1),10);go(cfg.start!=null?cfg.start:(h>0?h-1:0));
})();`;
}
