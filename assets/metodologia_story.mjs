// CorrDiff Perú: narrativa de temperatura con datos reales y transiciones didácticas.
import {ForecastReader} from "./lector_visor_v2.mjs?v=perf1";
import {fullBounds,lineRecords} from "./regiones.mjs?v=region1";
import {ReliefLayer} from "./relieve.mjs?v=relief1";

export const CASE=Object.freeze({cycle:"2026122400",lead:4,member:1});
const clamp=(v,a=0,b=1)=>Math.max(a,Math.min(b,v));
const ease=t=>{t=clamp(t);return t*t*(3-2*t)};
const mix=(a,b,t)=>a+(b-a)*t;
const TB=[-5,0,5,10,15,20,23,25,27,29,31,33,35,38,40,45];
const TC=["#231054","#4630A8","#175DD4","#159FDD","#48D8D1","#AFE6B6","#F5F2A3","#FFE168","#FFBD3B","#FF8B26","#F44832","#D91F55","#AB1B6C","#811D58","#631C43","#360D2A"];
const RB=[-3,-2,-1,0,1,2,3],RC=["#16285c","#2d69b7","#7bbce0","#f4f5ef","#f5c17b","#d96b40","#881c3f"];
const SB=[0,1,2,4,6,8,10],SC=["#f7fbfc","#bfe7ed","#6abfd7","#386ea9","#6c4b9a","#ab3c7a","#9c1f3b"];
export const PALETTES={temp:{bounds:TB,colors:TC,title:"Temperatura máxima (°C)",ticks:["−5","5","15","25","35","45"]},res:{bounds:RB,colors:RC,title:"Residuo normalizado / ruido (adimensional)",ticks:["≤ −3","−2","−1","0","1","2","≥ 3"]},spread:{bounds:SB,colors:SC,title:"Amplitud P95−P05 (°C)",ticks:["0","2","4","6","8","≥ 10"]}};
const rgb=h=>[parseInt(h.slice(1,3),16),parseInt(h.slice(3,5),16),parseInt(h.slice(5,7),16)];
for(const p of Object.values(PALETTES)){
    p.lo=p.bounds[0];p.hi=p.bounds.at(-1);p.lut=new Uint8Array(1024*3);
    const cs=p.colors.map(rgb);let j=0;
    for(let k=0;k<1024;k++){
        const v=mix(p.lo,p.hi,k/1023);while(j<p.bounds.length-2&&v>p.bounds[j+1])j++;
        const t=(v-p.bounds[j])/(p.bounds[j+1]-p.bounds[j]);for(let c=0;c<3;c++)p.lut[k*3+c]=Math.round(mix(cs[j][c],cs[j+1][c],t));
    }
}

export function blockMean(a,h,w,k=5){
    const result=new Float32Array(a.length);result.fill(NaN);
    for(let y=0;y<h;y+=k)for(let x=0;x<w;x+=k){
        let sum=0,n=0;
        for(let j=y;j<Math.min(y+k,h);j++)for(let i=x;i<Math.min(x+k,w);i++){const q=a[j*w+i];if(Number.isFinite(q)){sum+=q;n++;}}
        if(!n)continue;
        for(let j=y;j<Math.min(y+k,h);j++)for(let i=x;i<Math.min(x+k,w);i++)if(Number.isFinite(a[j*w+i]))result[j*w+i]=sum/n;
    }
    return result;
}
export function seededGaussian(seed=20261224){
    let s=seed>>>0,second=null;
    const uniform=()=>{s=(Math.imul(1664525,s)+1013904223)>>>0;return (s+.5)/4294967296;};
    return ()=>{if(second!==null){const out=second;second=null;return out;}const a=Math.sqrt(-2*Math.log(uniform())),b=2*Math.PI*uniform();second=a*Math.sin(b);return a*Math.cos(b);};
}
export function prepare(grid,summary,member){
    const [h,w]=grid.shape,n=h*w,fields=[summary.gfs,summary.unet,member,summary.diffusion_median,summary.diffusion_p05,summary.diffusion_p95];
    if(fields.some(v=>!v||v.length!==n))throw Error("Campos Tmax incompletos o grilla incompatible.");
    const residual=new Float32Array(n),normalized=new Float32Array(n),noise=new Float32Array(n),spread=new Float32Array(n),work=new Float32Array(n);
    for(const a of [residual,normalized,noise,spread,work])a.fill(NaN);
    const gaussian=seededGaussian();let ss=0,count=0;
    for(let i=0;i<n;i++){
        if(Number.isFinite(member[i])&&Number.isFinite(summary.unet[i])){
            const r=member[i]-summary.unet[i];residual[i]=r;noise[i]=gaussian();ss+=r*r;count++;
        }
        if(Number.isFinite(summary.diffusion_p05[i])&&Number.isFinite(summary.diffusion_p95[i]))spread[i]=Math.max(0,summary.diffusion_p95[i]-summary.diffusion_p05[i]);
    }
    if(!count)throw Error("No hay celdas comunes entre U-Net y el miembro.");
    const rms=Math.sqrt(ss/count)||1;
    for(let i=0;i<n;i++)if(Number.isFinite(residual[i]))normalized[i]=residual[i]/rms;
    const coarse=blockMean(summary.gfs,h,w,5);
    const cx=grid.longitude.reduce((best,v,i)=>Math.abs(v+72)<Math.abs(grid.longitude[best]+72)?i:best,0);
    const cy=grid.latitude.reduce((best,v,i)=>Math.abs(v+13.25)<Math.abs(grid.latitude[best]+13.25)?i:best,0);
    // La celda resaltada es un bloque de la malla didáctica (no un índice GFS nativo).
    const fx=Math.floor(cx/5)*5,fy=Math.floor(cy/5)*5;
    return {grid,h,w,gfs:summary.gfs,unet:summary.unet,member,median:summary.diffusion_median,spread,coarse,residual,normalized,noise,work,rms,count,focus:{x:fx,y:fy}};
}
export function blend(a,b,t,work){
    t=clamp(t);if(t<=0)return a;if(t>=1)return b;
    for(let i=0;i<work.length;i++)work[i]=Number.isFinite(a[i])&&Number.isFinite(b[i])?mix(a[i],b[i],t):NaN;
    return work;
}
export function noised(d,t){
    t=clamp(t);if(t<=0)return d.normalized;if(t>=1)return d.noise;
    const a=Math.sqrt(1-t),b=Math.sqrt(t);
    for(let i=0;i<d.work.length;i++)d.work[i]=Number.isFinite(d.normalized[i])?a*d.normalized[i]+b*d.noise[i]:NaN;
    return d.work;
}
function area(d,cx,cy,w){
    w=clamp(w,1,d.w);const h=w*d.h/d.w,x0=clamp(cx-w/2,0,d.w-w),y0=clamp(cy-h/2,0,d.h-h),g=fullBounds(d.grid);
    return {x0,y0,cols:w,rows:h,west:g.west+x0*g.dx,east:g.west+(x0+w)*g.dx,north:g.north-y0*g.dy,south:g.north-(y0+h)*g.dy};
}
function zoom(d,a,b,t){
    t=ease(t);if(t===0)return a;if(t===1)return b;return area(d,mix(a.x0+a.cols/2,b.x0+b.cols/2,t),mix(a.y0+a.rows/2,b.y0+b.rows/2,t),Math.exp(mix(Math.log(a.cols),Math.log(b.cols),t)));
}
export function scene(d,s,p,ensemble="member"){
    p=clamp(p);const focusX=d.focus.x+2.5,focusY=d.focus.y+2.5;
    const full=area(d,d.w/2,d.h/2,d.w),region=area(d,focusX,focusY,94),cell=area(d,focusX,focusY,15);
    const out={view:region,field:d.coarse,palette:"temp",coarseGrid:0,fineGrid:0,focus:0,area:"Andes · Cusco",resolution:"0,05°",noise:null,metric:"5",unit:"km nominales"};
    if(s===0)Object.assign(out,{view:zoom(d,full,region,clamp((p-.18)/.82)),coarseGrid:.55,field:d.coarse,area:p<.4?"Perú":"Andes · Cusco",resolution:"0,25° (esquema)",metric:"25",unit:"km nominales"});
    if(s===1)Object.assign(out,{view:zoom(d,region,cell,clamp(p/.76)),coarseGrid:.68,fineGrid:ease((p-.25)/.6),focus:ease(p/.65),resolution:"0,25° → 0,05°",metric:"25",unit:"subceldas"});
    if(s===2)Object.assign(out,{view:zoom(d,cell,region,clamp(p/.52)),field:blend(d.coarse,d.unet,ease((p-.15)/.75),d.work),fineGrid:.12*(1-ease(p)),focus:1-ease(p/.55),coarseGrid:.35*(1-ease(p)),metric:"5",unit:"km nominales"});
    if(s===3){const t=ease(p);Object.assign(out,{field:noised(d,t),palette:"res",noise:t,metric:Math.round(t*100)+"%",unit:"ruido (t)"});}
    if(s===4){const t=1-ease(p);Object.assign(out,{field:noised(d,t),palette:"res",noise:t,metric:Math.round(t*100)+"%",unit:"ruido (t)"});}
    if(s===5)Object.assign(out,{field:blend(d.unet,d.member,ease(p),d.work),metric:"M01",unit:"miembro real"});
    if(s===6)Object.assign(out,{view:zoom(d,region,full,clamp(p/.65)),field:d[ensemble]||d.member,palette:ensemble==="spread"?"spread":"temp",area:p<.2?"Andes · Cusco":"Perú",metric:"20",unit:"miembros"});
    return out;
}

function makeCanvas(w,h){const c=document.createElement("canvas");c.width=w;c.height=h;return c;}
export function paintRaster(canvas,a,pal){
    const ctx=canvas.getContext("2d"),im=ctx.createImageData(canvas.width,canvas.height),px=im.data;
    for(let i=0;i<a.length;i++){const v=a[i];if(!Number.isFinite(v))continue;const k=3*Math.round(1023*clamp((v-pal.lo)/(pal.hi-pal.lo))),j=4*i;px[j]=pal.lut[k];px[j+1]=pal.lut[k+1];px[j+2]=pal.lut[k+2];px[j+3]=255;}
    ctx.putImageData(im,0,0);return canvas;
}
export class StoryRenderer{
    constructor(canvas,d){
        this.canvas=canvas;this.d=d;this.staticCache=new WeakMap();this.dynamic=makeCanvas(d.w,d.h);this.lines=[];this.relief=null;this.reliefEnabled=false;this.nodata="#2b3b4f";
    }
    raster(a,palette){
        const p=PALETTES[palette];if(a===this.d.work)return paintRaster(this.dynamic,a,p);
        let cache=this.staticCache.get(a);if(!cache){cache=new Map();this.staticCache.set(a,cache);}
        if(!cache.has(palette))cache.set(palette,paintRaster(makeCanvas(this.d.w,this.d.h),a,p));
        return cache.get(palette);
    }
    base(ctx,state,W,H){
        const r=this.raster(state.field,state.palette),v=state.view;
        ctx.clearRect(0,0,W,H);ctx.fillStyle=this.nodata;ctx.fillRect(0,0,W,H);ctx.imageSmoothingEnabled=false;
        ctx.drawImage(r,v.x0,v.y0,v.cols,v.rows,0,0,W,H);
        if(this.reliefEnabled&&state.palette==="temp"&&this.relief?.ready)this.relief.paint(ctx,r,v,W,H,.60);
    }
    draw(state){
        const {canvas:c,d}=this,ctx=c.getContext("2d"),W=c.width,H=c.height,v=state.view;this.base(ctx,state,W,H);
        const X=x=>(x-v.x0)/v.cols*W,Y=y=>(y-v.y0)/v.rows*H;
        if(state.coarseGrid>0){
            ctx.save();ctx.strokeStyle="rgba(235,249,255,"+state.coarseGrid+")";ctx.lineWidth=.75;ctx.beginPath();
            for(let i=Math.ceil(v.x0/5)*5;i<v.x0+v.cols;i+=5){ctx.moveTo(X(i),0);ctx.lineTo(X(i),H);}
            for(let i=Math.ceil(v.y0/5)*5;i<v.y0+v.rows;i+=5){ctx.moveTo(0,Y(i));ctx.lineTo(W,Y(i));}
            ctx.stroke();ctx.restore();
        }
        // Contornos departamentales ligeros, no la geometría de 8 MB.
        if(this.lines.length){
            ctx.save();ctx.strokeStyle="rgba(17,27,39,.73)";ctx.lineWidth=1.10;ctx.beginPath();
            for(const l of this.lines){
                if(l.east<v.west||l.west>v.east||l.north<v.south||l.south>v.north)continue;
                let first=true;for(const p of l.coords){const x=(p[0]-v.west)/(v.east-v.west)*W,y=(v.north-p[1])/(v.north-v.south)*H;if(first){ctx.moveTo(x,y);first=false;}else ctx.lineTo(x,y);}
            }
            ctx.stroke();ctx.restore();
        }
        if(state.focus>0){
            const {x,y}=d.focus;ctx.save();ctx.globalAlpha=state.focus;ctx.strokeStyle="#fff3b0";ctx.lineWidth=2.2;ctx.strokeRect(X(x),Y(y),X(x+5)-X(x),Y(y+5)-Y(y));
            if(state.fineGrid>0){ctx.globalAlpha=state.fineGrid;ctx.strokeStyle="#fff9d4";ctx.lineWidth=1.1;ctx.beginPath();for(let i=1;i<5;i++){ctx.moveTo(X(x+i),Y(y));ctx.lineTo(X(x+i),Y(y+5));ctx.moveTo(X(x),Y(y+i));ctx.lineTo(X(x+5),Y(y+i));}ctx.stroke();}
            ctx.restore();
        }
    }
    thumbnails(gfs,unet){
        for(const [c,f] of [[gfs,this.d.gfs],[unet,this.d.unet]]){
            const ctx=c.getContext("2d"),state={field:f,palette:"temp",view:area(this.d,this.d.w/2,this.d.h/2,this.d.w)};
            const enabled=this.reliefEnabled;this.reliefEnabled=false;this.base(ctx,state,c.width,c.height);this.reliefEnabled=enabled;
        }
    }
}
const INFO=[
    {title:"GFS · escala global",kind:"Representación didáctica de datos reales",caption:"Agrupación 5×5 del GFS ya remuestreado; no es el GFS nativo.",flow:[["GFS","0,25° nominal"],["Grilla publicada","0,05°"]]},
    {title:"De una celda a 25",kind:"Comparación de resoluciones",caption:"El recuadro amarillo muestra una celda idealizada y su subdivisión 5×5.",flow:[["0,25°","1 celda"],["0,05°","25 subceldas"]]},
    {title:"U-Net · estimación determinista",kind:"Entrenamiento conceptual · campo real al final",caption:"Transición ilustrativa del GFS agrupado a la salida U-Net real. PISCOt es la referencia, no se muestra como si fuera conocida.",flow:null},
    {title:"Difusión · proceso directo",kind:"Residuo real de ejemplo + ruido sintético",caption:"M01 − U-Net, dividido por su RMS. Se aumenta la componente gaussiana de forma ilustrativa.",flow:[["PISCOt − μ","objetivo real de entrenamiento"],["r + ruido","esquema"],["Red condicionada","aprender corrección"]]},
    {title:"Difusión · proceso inverso",kind:"Eliminación de ruido ilustrativa",caption:"La condición permanece fija; el estado converge al residuo de ejemplo, no a una trayectoria real del sampler.",flow:[["ε","ruido gaussiano"],["Dθ(c)","corrección condicionada"],["r̂ₘ","residuo"]]},
    {title:"CorrDiff · reconstrucción",kind:"Mezcla didáctica · resultado real al final",caption:"La U-Net más la diferencia del miembro recupera exactamente M01 cuando se completa la escena.",flow:[["μ","U-Net 5 km"],["+"],["r̂ₘ","residuo"],["="],["T̂ₘ","CorrDiff M01"]]},
    {title:"CorrDiff · ensamble probabilístico",kind:"Productos reales publicados",caption:"Elige M01, P50 o amplitud P95−P05. El valor de la grilla no cambia con el sombreado.",flow:[["Condición","GFS / U-Net"],["20 realizaciones","ruido independiente"],["P50 y P05–P95","estadísticas"]]}
];
function setFlow(el,s){
    el.replaceChildren();
    if(s===2){
        el.classList.add("unet-flow");
        const nodes=[["GFS",23],["Encoder",36],["Cuello",16],["Decoder",36],["μ",23]];
        for(let i=0;i<nodes.length;i++){
            if(i){const arrow=document.createElement("span");arrow.className="flow-arrow";arrow.textContent="→";el.append(arrow);}
            const n=document.createElement("div");n.className="net-node";const bar=document.createElement("i");bar.style.height=nodes[i][1]+"px";n.append(bar,document.createTextNode(nodes[i][0]));el.append(n);
        }
        el.setAttribute("aria-label","GFS, encoder, cuello, decoder y estimación U-Net; conexiones de salto esquemáticas");
        const skip=document.createElement("span");skip.className="skip-note";skip.textContent="↗ conexiones de salto ↘";el.append(skip);const loss=document.createElement("div");loss.className="net-loss";loss.textContent="PISCOt (referencia de entrenamiento) ↔ μ · pérdida";el.append(loss);return;
    }
    el.classList.remove("unet-flow");el.setAttribute("aria-label","Flujo metodológico");
    INFO[s].flow.forEach((a,i)=>{
        if(i&&s!==5){const arr=document.createElement("span");arr.className="flow-arrow";arr.textContent="→";el.append(arr);}
        if(a[0]==="+"||a[0]==="="){const sym=document.createElement("span");sym.className="flow-arrow";sym.textContent=a[0];el.append(sym);return;}
        const n=document.createElement("div");n.className="flow-node"+(i===INFO[s].flow.length-1?" active":"");n.textContent=a[0];if(a[1]){const small=document.createElement("small");small.textContent=a[1];n.append(small);}el.append(n);
    });
}

async function setup(){
    const $=id=>document.getElementById(id),steps=[...document.querySelectorAll(".scene-step")],buttons=[...document.querySelectorAll("[data-go]")];
    const prefersReduced=window.matchMedia("(prefers-reduced-motion: reduce)");
    const root=document.documentElement,visual=$("storyVisual"),header=document.querySelector(".header"),nav=document.querySelector(".chapter-nav");
    let d=null,renderer=null,active=-1,lastKey="",paletteKey="",raf=0,reliefRevision=0,ensemble="member",reliefOn=false,reliefRequest=0;
    let previous=null,transitionStart=0,force=true,relief=new ReliefLayer("geo/relieve_1km.json");
    const overlay=makeCanvas($("storyMap").width,$("storyMap").height);
    function theme(theme,persist=true){
        const light=theme==="light";root.dataset.theme=light?"light":"dark";
        $("themeColor").content=light?"#f1f5f8":"#0d1929";
        $("themeIcon").textContent=light?"☾":"☀";$("themeText").textContent=light?"Oscuro":"Claro";
        $("themeToggle").setAttribute("aria-label",light?"Cambiar a modo oscuro":"Cambiar a modo claro");
        if(persist)try{localStorage.setItem("corrdiff-theme",root.dataset.theme);}catch(_){}
        if(renderer){renderer.nodata=light?"#e6edf3":"#2b3b4f";renderer.thumbnails($("gfsCondition"),$("unetCondition"));force=true;queue();}
    }
    $("themeToggle").onclick=()=>theme(root.dataset.theme==="light"?"dark":"light");theme(root.dataset.theme,false);
    function offsets(){
        root.style.setProperty("--story-header",header.offsetHeight+"px");
        root.style.setProperty("--story-nav",nav.offsetHeight+"px");force=true;queue();
    }
    function anchor(){
        if(window.innerWidth<=650){
            const stickyTop=header.offsetHeight+nav.offsetHeight+12;
            return clamp(stickyTop+visual.offsetHeight+Math.max(28,(window.innerHeight-stickyTop-visual.offsetHeight)*.35),window.innerHeight*.60,window.innerHeight-10);
        }
        return window.innerHeight*.56;
    }
    function position(){
        const at=anchor();let s=0,p=0;
        for(let i=0;i<steps.length;i++){
            const b=steps[i].getBoundingClientRect();if(b.top<=at){s=i;p=clamp((at-b.top)/Math.max(1,b.height));}else break;
        }
        if(prefersReduced.matches)p=[0,1,1,.65,1,1,1][s];
        return {s,p};
    }
    function go(i){
        const e=steps[i],at=anchor(),rect=e.getBoundingClientRect();
        // Ir a la entrada de la escena dejando parte de la explicación visible.
        const y=window.scrollY+rect.top-at+Math.min(rect.height*.16,100);
        window.scrollTo({top:Math.max(0,y),behavior:prefersReduced.matches?"auto":"smooth"});
    }
    buttons.forEach((b,i)=>b.onclick=()=>go(i));
    function updateLegend(kind){
        if(kind===paletteKey)return;paletteKey=kind;
        const p=PALETTES[kind];$("storyLegendTitle").textContent=p.title;
        $("storyLegendBar").style.background="linear-gradient(90deg,"+p.colors.map((c,i)=>c+" "+(100*(p.bounds[i]-p.lo)/(p.hi-p.lo))+"%").join(",")+")";
        $("storyLegendTicks").replaceChildren(...p.ticks.map(t=>{const e=document.createElement("span");e.textContent=t;return e;}));
    }
    function stageUI(s){
        steps.forEach((e,i)=>e.classList.toggle("is-active",i===s));
        buttons.forEach((e,i)=>{if(i===s)e.setAttribute("aria-current","step");else e.removeAttribute("aria-current");});
        $("chapterCount").textContent=String(s+1).padStart(2,"0")+" / 07";
        const row=buttons[s].parentElement,b=buttons[s].getBoundingClientRect(),r=row.getBoundingClientRect();
        if(b.left<r.left)row.scrollLeft-=r.left-b.left+8;
        else if(b.right>r.right)row.scrollLeft+=b.right-r.right+8;
        $("visualKind").textContent=INFO[s].kind;$("visualTitle").textContent=INFO[s].title;
        $("visualCaption").textContent=INFO[s].caption;
        $("ensembleSelector").hidden=s!==6;$("noiseMeter").hidden=s!==3&&s!==4;
        setFlow($("visualFlow"),s);
    }
    function update(t){
        raf=0;const {s,p}=position();
        if(s!==active){
            if(active>=0&&renderer&&!prefersReduced.matches){const c=$("storyMap");overlay.getContext("2d").clearRect(0,0,overlay.width,overlay.height);overlay.getContext("2d").drawImage(c,0,0);previous=overlay;transitionStart=t;}
            active=s;stageUI(s);force=true;
        }
        $("chapterProgress").style.width=((s+p)/7*100)+"%";
        if(!renderer)return;
        const q=Math.round(p*120)/120,key=[s,q,ensemble,reliefRevision,root.dataset.theme].join("|");
        const crossing=previous&&t-transitionStart<250;
        if(force||key!==lastKey||crossing||previous){
            const state=scene(d,s,q,ensemble);renderer.draw(state);
            if(crossing){const ctx=$("storyMap").getContext("2d");ctx.save();ctx.globalAlpha=1-ease((t-transitionStart)/250);ctx.drawImage(previous,0,0);ctx.restore();}
            else previous=null;
            $("mapResolution").textContent=state.resolution;$("mapArea").textContent=state.area;$("sceneMetric").textContent=state.metric;$("sceneMetricUnit").textContent=state.unit;
            if(state.noise!==null){$("noiseFill").style.width=Math.round(state.noise*100)+"%";$("noisePercent").textContent=Math.round(state.noise*100)+"%";$("sceneMetric").textContent=Math.round(state.noise*100)+"%";}
            if(s===2){
                const k=Math.min(4,Math.floor(q*5));
                $("visualFlow").querySelectorAll(".net-node").forEach((n,i)=>n.classList.toggle("is-current",i===k));
            }
            updateLegend(state.palette);lastKey=key;force=false;
        }
        if(crossing)queue();
    }
    function queue(){if(!raf)raf=requestAnimationFrame(update);}
    window.addEventListener("scroll",queue,{passive:true});window.addEventListener("resize",offsets,{passive:true});
    if(typeof ResizeObserver!=="undefined"){const ro=new ResizeObserver(offsets);ro.observe(header);ro.observe(nav);}
    prefersReduced.addEventListener?.("change",()=>{force=true;queue();});
    $("ensembleField").onchange=e=>{ensemble=e.target.value;force=true;queue();};
    $("storyRelief").onclick=async()=>{
        reliefOn=!reliefOn;const id=++reliefRequest;
        $("storyRelief").setAttribute("aria-pressed",String(reliefOn));$("storyRelief").setAttribute("aria-label",(reliefOn?"Desactivar":"Activar")+" topografía de 1 km");
        $("reliefMessage").textContent=reliefOn&&!relief.ready?"Cargando relieve SRTM…":"";
        if(!reliefOn){if(renderer)renderer.reliefEnabled=false;reliefRevision++;queue();return;}
        try{
            await relief.load();if(id!==reliefRequest)return;
            if(renderer){renderer.relief=relief;renderer.reliefEnabled=true;}
            $("reliefMessage").textContent="Relieve visual de 1 km; no modifica los datos. Solo se aplica a mapas en °C.";
            reliefRevision++;queue();
        }catch(e){if(id!==reliefRequest)return;reliefOn=false;$("storyRelief").setAttribute("aria-pressed","false");$("storyRelief").setAttribute("aria-label","Activar topografía de 1 km");$("reliefMessage").textContent="Relieve no disponible; vuelve a intentar.";}
    };
    offsets();queue();
    try{
        const reader=await ForecastReader.open(new URL("data/"+CASE.cycle+"/manifest.json",document.baseURI));
        const [summary,member]=await Promise.all([reader.summary("tmax",CASE.lead),reader.member("tmax",CASE.lead,CASE.member)]);
        d=prepare(reader.variable("tmax").grid,summary,member);renderer=new StoryRenderer($("storyMap"),d);
        renderer.relief=relief;renderer.reliefEnabled=reliefOn&&relief.ready;
        theme(root.dataset.theme,false);$("storyLoading").hidden=true;
        const date=reader.lead("tmax",CASE.lead).valid_date_local?.slice(0,10)||"";
        $("storyCase").textContent="Corrida 24/12/2026 · 00 UTC · D04 · "+date+" · SHA-256 verificado";
        force=true;queue();
        fetch("geo/regiones_departamentales.geojson").then(r=>{if(!r.ok)throw Error("Capa no disponible");return r.json();}).then(fc=>{renderer.lines=(fc.features||[]).flatMap(f=>lineRecords(f.geometry));force=true;queue();}).catch(e=>console.warn("Contornos metodología:",e));
    }catch(e){$("storyLoading").textContent="No se pudo cargar el caso real. "+e.message;$("storyCase").textContent="La explicación sigue disponible; no se sustituyen los campos por datos sintéticos.";console.warn("CorrDiff historia:",e);}
}
if(typeof document!=="undefined"&&document.getElementById("storyMap"))setup();
