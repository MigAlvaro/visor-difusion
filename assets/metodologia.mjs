// Demostración de difusión con extremos reales y estados intermedios ilustrativos.
// Solo lectura de los binarios existentes y verificación SHA-256 del lector.
import {ForecastReader} from "./lector_visor_v2.mjs?v=perf1";

export const CASE = Object.freeze({cycle:"2026122400",variable:"pr",lead:4,member:1});
export const T=50;
export const EDGES=Object.freeze([0,.12,.24,.35,.54,.60,.88,1]);
const clamp=(x,a=0,b=1)=>Math.max(a,Math.min(b,x));
const PR_BOUNDS=[0,.1,1,2.5,5,10,20,35,50,75,100,150];
const PR_COLORS=["#fffefb","#dbf3f1","#b1e4dc","#77c9cc","#44a8c9","#2779b8","#2455a1","#634d97","#a94681","#da5448","#d48d3c","#a5222c"];
const RES_COLORS=["#173774","#3b8cc4","#ecf2f5","#f0a843","#ac2839"];
const HERO_COLORS=["#061332","#123b7c","#226fb5","#5ebdff","#cfe9ff"];
const NODATA=[230,237,243];
const rgb=hex=>[parseInt(hex.slice(1,3),16),parseInt(hex.slice(3,5),16),parseInt(hex.slice(5,7),16)];
const PR_RGB=PR_COLORS.map(rgb);
function makeLut(colors,n=601){
    const anchors=colors.map(rgb);
    return Array.from({length:n},(_,i)=>{
        const x=i/(n-1)*(anchors.length-1),k=Math.min(anchors.length-2,Math.floor(x)),f=x-k;
        return anchors[k].map((c,j)=>Math.round(c+(anchors[k+1][j]-c)*f));
    });
}
const RES_LUT=makeLut(RES_COLORS),HERO_LUT=makeLut(HERO_COLORS,256);

export function alphaBar(t){
    if(t<=0)return 1;
    if(t>=T)return 0;
    const a=Math.cos((t/T+.008)/1.008*Math.PI/2)**2;
    return clamp(a/(Math.cos(.008/1.008*Math.PI/2)**2));
}
export function seededGaussian(seed=20261224){
    let s=seed|0;
    function uniform(){
        s=(s+0x6D2B79F5)|0;
        let z=Math.imul(s^s>>>15,1|s);
        z=z+Math.imul(z^z>>>7,61|z)^z;
        return ((z^z>>>14)>>>0)/4294967296;
    }
    return ()=>Math.sqrt(-2*Math.log(Math.max(1e-10,uniform())))*Math.cos(2*Math.PI*uniform());
}
function maskedBlur(field,mask,w,h,r=3){
    const temp=new Float32Array(field.length),out=new Float32Array(field.length);
    temp.fill(NaN);out.fill(NaN);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const i=y*w+x;if(!mask[i])continue;
        let sum=0,n=0;
        for(let k=-r;k<=r;k++){const xx=x+k,j=y*w+xx;if(xx>=0&&xx<w&&mask[j]&&Number.isFinite(field[j])){sum+=field[j];n++;}}
        if(n)temp[i]=sum/n;
    }
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const i=y*w+x;if(!mask[i])continue;
        let sum=0,n=0;
        for(let k=-r;k<=r;k++){const yy=y+k,j=yy*w+x;if(yy>=0&&yy<h&&mask[j]&&Number.isFinite(temp[j])){sum+=temp[j];n++;}}
        if(n)out[i]=sum/n;
    }
    return out;
}

// r = log1p(P_m) - log1p(P_U), P0=1 mm. La escala RMS es solo del ejemplo.
// No es el residuo objetivo observado de entrenamiento ni su normalización.
export function prepareFields(grid,gfs,unet,member,validDomain){
    const [h,w]=grid.shape,n=h*w;
    if([gfs,unet,member,validDomain].some(a=>a.length!==n))throw Error("Dimensiones del caso incompatibles.");
    const mask=new Uint8Array(n),residual=new Float32Array(n),noise=new Float32Array(n);
    residual.fill(NaN);noise.fill(NaN);
    let energy=0,count=0;
    const gaussian=seededGaussian();
    for(let i=0;i<n;i++){
        if(!(validDomain[i]>0)||![gfs[i],unet[i],member[i]].every(v=>Number.isFinite(v)&&v>=0))continue;
        mask[i]=1;const r=Math.log1p(member[i])-Math.log1p(unet[i]);
        residual[i]=r;energy+=r*r;count++;
        noise[i]=gaussian();
    }
    if(!count)throw Error("No hay celdas válidas comunes en el caso.");
    const rms=Math.sqrt(energy/count)||1;
    for(let i=0;i<n;i++)if(mask[i])residual[i]/=rms;
    const coarse=maskedBlur(residual,mask,w,h,3);
    return {grid,w,h,gfs,unet,member,mask,residual,coarse,noise,rms,count,buffer:new Float32Array(n)};
}
export async function readCase(reader,config=CASE){
    const v=reader.variable(config.variable),lead=reader.lead(config.variable,config.lead);
    const [summary,member,mask]=await Promise.all([
        reader.summary(config.variable,config.lead),
        reader.member(config.variable,config.lead,config.member),
        reader.chunk(v.mask)
    ]);
    return {...prepareFields(v.grid,summary.gfs,summary.unet,member,mask.valid_domain),lead,cycle:reader.manifest.cycle};
}
export function stageAt(progress){
    const p=clamp(progress);
    let stage=0;
    while(stage<6&&p>=EDGES[stage+1])stage++;
    let t=null;
    if(stage===2)t=0;
    if(stage===3)t=Math.round(T*(p-EDGES[3])/(EDGES[4]-EDGES[3]));
    if(stage===4)t=T;
    if(stage===5)t=Math.round(T*(1-(p-EDGES[5])/(EDGES[6]-EDGES[5])));
    if(stage===6)t=0;
    return {stage,t:t===null?null:clamp(t,0,T)};
}
// La trayectoria inversa es una interpolación explicativa hacia el residuo
// conocido, no una ejecución del score/denoiser ni de DDIM.
export function frameAt(data,stage,t){
    if(stage===0)return {kind:"rain",a:data.gfs};
    if(stage===1)return {kind:"rain",a:data.unet};
    if(stage===2)return {kind:"latent",a:data.residual};
    if(stage===4)return {kind:"latent",a:data.noise};
    if(stage===6)return {kind:"rain",a:data.member};
    const a=Math.sqrt(alphaBar(t)),b=Math.sqrt(1-alphaBar(t));
    const k=stage===5?a:1,buf=data.buffer;
    for(let i=0;i<buf.length;i++){
        if(!data.mask[i]){buf[i]=NaN;continue;}
        const r=stage===5?(1-k)*data.coarse[i]+k*data.residual[i]:data.residual[i];
        buf[i]=a*r+b*data.noise[i];
    }
    return {kind:"latent",a:buf};
}

const UI=[
 {title:"GFS · precipitación",subtitle:"Condición real · grilla del producto",caption:"GFS publicado, en mm por 24 horas.",equation:"GFS → U-Net"},
 {title:"U-Net · precipitación",subtitle:"Primera etapa · campo determinista",caption:"Estimación U-Net real, en mm por 24 horas.",equation:"GFS + condiciones → U-Net"},
 {title:"Residuo del miembro real",subtitle:"Diferencia logarítmica · escala RMS",caption:"x₀ del ejemplo, adimensional; no es el residuo PISCOp observado.",equation:"x₀ = [ln(1 + Pₘ/P₀) − ln(1 + Pᵤ/P₀)] / RMS"},
 {title:"Proceso directo · ruido creciente",subtitle:"Trayectoria construida para explicar el método",caption:"El campo residual pierde estructura a medida que aumenta t.",equation:"xₜ = √α̅ₜ x₀ + √(1 − α̅ₜ) ε"},
 {title:"Ruido gaussiano",subtitle:"Punto de partida ilustrativo del proceso inverso",caption:"ε ∼ N(0,1), adimensional. La condición permanece fija.",equation:"xₜ = ε  cuando t = T"},
 {title:"Proceso inverso · señal recuperada",subtitle:"Reconstrucción didáctica hacia el residuo conocido",caption:"Se recupera primero la estructura gruesa y después el detalle.",equation:"xₜ → x₀  |  condicionado por GFS y U-Net"},
 {title:"CorrDiff · miembro 01",subtitle:"Resultado real · grilla de 0.10°",caption:"Miembro 01 publicado, en mm por 24 horas.",equation:"Pₘ = P₀ · [exp(ln(1 + Pᵤ/P₀) + r) − 1]"}
];
function cRain(v){
    let k=0;while(k+1<PR_BOUNDS.length&&v>=PR_BOUNDS[k+1])k++;return PR_RGB[k];
}
function cLatent(v){
    return RES_LUT[Math.round(clamp((v+3)/6)*(RES_LUT.length-1))];
}
function createRenderer(data,doc){
    const raster=doc.createElement("canvas");raster.width=data.w;raster.height=data.h;
    const ctx=raster.getContext("2d"),image=ctx.createImageData(data.w,data.h);
    const overlay=doc.createElement("canvas");overlay.width=data.w*3;overlay.height=data.h*3;
    let hasOverlay=false;
    function paint(canvas,a,kind){
        const d=image.data;
        for(let i=0,j=0;i<a.length;i++,j+=4){
            const c=!data.mask[i]||!Number.isFinite(a[i])?NODATA:(kind==="rain"?cRain(a[i]):cLatent(a[i]));
            d[j]=c[0];d[j+1]=c[1];d[j+2]=c[2];d[j+3]=255;
        }
        ctx.putImageData(image,0,0);
        const w=data.w*3,h=data.h*3;
        if(canvas.width!==w)canvas.width=w;if(canvas.height!==h)canvas.height=h;
        const target=canvas.getContext("2d");
        target.imageSmoothingEnabled=false;target.clearRect(0,0,w,h);target.drawImage(raster,0,0,w,h);
        if(hasOverlay)target.drawImage(overlay,0,0);
    }
    function setGeo(geo){
        const lines=[];
        function collect(g){
            if(!g)return;
            if(g.type==="LineString")lines.push(g.coordinates);
            else if(g.type==="MultiLineString"||g.type==="Polygon")lines.push(...g.coordinates);
            else if(g.type==="MultiPolygon")for(const p of g.coordinates)lines.push(...p);
            else if(g.type==="GeometryCollection")for(const x of g.geometries)collect(x);
        }
        for(const f of geo.features||[])collect(f.geometry);
        if(!lines.length)return;
        const lon=data.grid.longitude,lat=data.grid.latitude,dx=lon[1]-lon[0],dy=lat[0]-lat[1];
        const x0=lon[0]-dx/2,x1=lon.at(-1)+dx/2,y1=lat[0]+dy/2,y0=lat.at(-1)-dy/2;
        const c=overlay.getContext("2d");c.clearRect(0,0,overlay.width,overlay.height);c.beginPath();
        for(const line of lines){
            let first=true;
            for(const pos of line){
                const x=(pos[0]-x0)/(x1-x0)*overlay.width,y=(y1-pos[1])/(y1-y0)*overlay.height;
                if(!Number.isFinite(x)||!Number.isFinite(y)){first=true;continue;}
                if(first){c.moveTo(x,y);first=false;}else c.lineTo(x,y);
            }
        }
        c.lineJoin="round";c.lineCap="round";c.strokeStyle="rgba(255,255,255,.67)";c.lineWidth=2.0;c.stroke();
        c.strokeStyle="rgba(15,38,62,.8)";c.lineWidth=.85;c.stroke();hasOverlay=true;
    }
    return {paint,setGeo};
}

function paintHero(data,doc){
    const canvas=doc.getElementById("heroNoise"),hero=doc.getElementById("metodologia"),ctx=canvas.getContext("2d");
    const w=canvas.width,h=canvas.height,im=ctx.createImageData(w,h),n=w*h;
    const field=new Float32Array(n),noise=new Float32Array(n),mask=new Uint8Array(n),g=seededGaussian(734);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const i=y*w+x,j=Math.min(data.h-1,Math.floor(y/h*data.h))*data.w+Math.min(data.w-1,Math.floor(x/w*data.w));
        mask[i]=data.mask[j];field[i]=2*clamp(Math.log1p(Math.max(0,data.gfs[j]))/Math.log1p(100))-1;noise[i]=g();
    }
    let mx=-1,my=-1,aspect=1,pending=0;
    const rm=matchMedia("(prefers-reduced-motion: reduce)");
    function draw(){
        pending=0;
        for(let y=0;y<h;y++)for(let x=0;x<w;x++){
            const i=y*w+x,j=i*4,dx=(x/w-mx)*aspect,dy=y/h-my,f=mx<0?0:Math.exp(-(dx*dx+dy*dy)/.19);
            const a=alphaBar(T*.67*(1-f)),v=clamp((Math.sqrt(a)*field[i]+Math.sqrt(1-a)*noise[i]*.85+1)/2);
            const c=mask[i]?HERO_LUT[Math.round(v*255)]:HERO_LUT[0];im.data[j]=c[0];im.data[j+1]=c[1];im.data[j+2]=c[2];im.data[j+3]=255;
        }
        ctx.putImageData(im,0,0);
    }
    function queue(){if(!pending)pending=requestAnimationFrame(draw);}
    hero.addEventListener("pointermove",e=>{
        if(rm.matches||e.pointerType==="touch")return;
        const r=hero.getBoundingClientRect();aspect=r.width/Math.max(1,r.height);mx=(e.clientX-r.left)/r.width;my=(e.clientY-r.top)/r.height;queue();
    });
    hero.addEventListener("pointerleave",()=>{mx=-1;queue();});
    hero.addEventListener("pointercancel",()=>{mx=-1;queue();});
    draw();
}

function drawSchedule(canvas,t){
    const c=canvas.getContext("2d"),W=canvas.width,H=canvas.height,x=10,y=H-10;
    c.clearRect(0,0,W,H);
    c.beginPath();c.moveTo(x,8);c.lineTo(x,y);c.lineTo(W-8,y);c.strokeStyle="#aac8e04f";c.lineWidth=1;c.stroke();
    c.beginPath();
    for(let k=0;k<=T;k++){const X=x+(W-x-8)*k/T,Y=y-alphaBar(k)*(H-22);if(k===0)c.moveTo(X,Y);else c.lineTo(X,Y);}
    c.strokeStyle="#6cc4ff";c.lineWidth=2.5;c.stroke();
    if(t!==null){
        c.beginPath();c.arc(x+(W-x-8)*t/T,y-alphaBar(t)*(H-22),5,0,Math.PI*2);c.fillStyle="#fff";c.fill();
    }
}
function dateText(s){
    if(!s)return "—";
    return s.slice(8,10)+"/"+s.slice(5,7)+"/"+s.slice(0,4)+" "+s.slice(11,16);
}
function setup(doc,win){
    const $=id=>doc.getElementById(id),story=$("story"),sticky=story.querySelector(".sticky");
    const stepButtons=[...doc.querySelectorAll("#steps .st")];
    const control=$("progressControl"),status=$("caseStatus");
    let data=null,renderer=null,lastFrame="",lastKind="",lastStage=-1,progress=0,queued=0,failed=false;
    function legend(kind){
        const bar=$("legendBar"),ticks=$("legendTicks");
        $("legendTitle").textContent=kind==="rain"?"Precipitación acumulada (mm)":"Estado latente normalizado (adimensional; colores saturados en ±3)";
        bar.style.background=kind==="rain"?"":"linear-gradient(90deg,"+RES_COLORS.join(",")+")";
        bar.replaceChildren(...(kind==="rain"?PR_COLORS.map(c=>{const i=doc.createElement("i");i.style.background=c;return i;}):[]));
        const labels=kind==="rain"?["0",".1","1","2.5","5","10","20","35","50","75","100","150+"]:["−3","−2","−1","0","1","2","+3"];
        ticks.style.gridTemplateColumns="repeat("+labels.length+",minmax(0,1fr))";
        ticks.replaceChildren(...labels.map(v=>{const s=doc.createElement("span");s.textContent=v;return s;}));
        lastKind=kind;
    }
    function render(p,force=false){
        progress=clamp(p);
        const {stage,t}=stageAt(progress),ui=UI[stage],kind=stage===0||stage===1||stage===6?"rain":"latent";
        control.value=String(Math.round(progress*100));$("progressValue").textContent=control.value+" %";$("bar").style.width=control.value+"%";
        if(stage!==lastStage||force){
            for(const [i,b] of stepButtons.entries()){
                b.classList.toggle("on",i===stage);
                if(i===stage)b.setAttribute("aria-current","step");else b.removeAttribute("aria-current");
            }
            $("mapTitle").textContent=ui.title;$("mapSubtitle").textContent=ui.subtitle;
            $("mapCaption").textContent=ui.caption;$("equationText").textContent=ui.equation;
            $("mapKind").textContent=failed?"Sin datos":!data?"Cargando":kind==="rain"?"Dato real":"Ilustración";
            $("mapKind").classList.toggle("illustration",kind==="latent");lastStage=stage;
        }
        if(kind!==lastKind||force)legend(kind);
        const key=stage+"|"+t;
        if(key!==lastFrame||force){
            if(data&&renderer){const frame=frameAt(data,stage,t);renderer.paint($("storyCanvas"),frame.a,frame.kind);}
            drawSchedule($("scheduleCanvas"),t);
            $("timeText").textContent=t===null?"Campos de condición · t no aplica":
                (stage===6?"Resultado final publicado":("t/T = "+t+" / "+T+" · fracción de señal α̅ₜ = "+Math.round(alphaBar(t)*100)+" %"));
            lastFrame=key;
        }
    }
    function scrollMetrics(){
        const rect=story.getBoundingClientRect(),sr=sticky.getBoundingClientRect();
        const top=parseFloat(win.getComputedStyle(sticky).top)||0;
        return {progress:clamp((top-rect.top)/Math.max(1,rect.height-sr.height)),origin:win.scrollY+rect.top-top,travel:Math.max(1,rect.height-sr.height)};
    }
    function update(){queued=0;render(scrollMetrics().progress);}
    function queue(){if(!queued)queued=win.requestAnimationFrame(update);}
    function move(p,smooth){
        const m=scrollMetrics();const top=m.origin+clamp(p)*m.travel;
        if(!smooth)render(p);
        win.scrollTo({top,behavior:smooth&&!win.matchMedia("(prefers-reduced-motion: reduce)").matches?"smooth":"instant"});
    }
    win.addEventListener("scroll",queue,{passive:true});
    win.addEventListener("resize",queue,{passive:true});
    control.addEventListener("input",()=>move(Number(control.value)/100,false));
    for(const b of stepButtons)b.addEventListener("click",()=>{
        const i=Number(b.dataset.stage);
        move(i===0?0:i===6?1:(EDGES[i]+EDGES[i+1])/2,true);
    });
    render(scrollMetrics().progress,true);

    // No se requiere una librería cartográfica ni se descargan todas las corridas.
    const geo=fetch("geo/departamentos.geojson").then(r=>{
        if(!r.ok)throw Error("GeoJSON no disponible");
        return r.json();
    }).catch(()=>null);
    (async()=>{
        try{
            const reader=await ForecastReader.open(new URL("data/"+CASE.cycle+"/manifest.json",win.location.href));
            data=await readCase(reader);renderer=createRenderer(data,doc);
            const b=data.lead.time_bounds_netcdf;
            $("caseTitle").textContent="Corrida 24/12/2026 · 00 UTC · D"+String(CASE.lead).padStart(2,"0");
            $("caseWindow").textContent=b?.length===2?dateText(b[0])+" → "+dateText(b[1])+" (NetCDF) · Miembro 01":"Miembro 01 · "+dateText(data.lead.valid_time_netcdf);
            $("caseGrid").textContent=data.h+" × "+data.w+" · 0.10°";
            $("loadingOverlay").hidden=true;control.disabled=false;
            renderer.paint($("gfsThumb"),data.gfs,"rain");renderer.paint($("unetThumb"),data.unet,"rain");
            status.textContent="Datos verificados por SHA-256 · "+data.count.toLocaleString("es-PE")+" celdas válidas.";
            render(progress,true);
            try{paintHero(data,doc);}catch(e){console.warn("Fondo de metodología:",e);}
            const boundaries=await geo;
            if(boundaries)try{
                renderer.setGeo(boundaries);
                renderer.paint($("gfsThumb"),data.gfs,"rain");renderer.paint($("unetThumb"),data.unet,"rain");
                render(progress,true);
            }catch(e){console.warn("Límites de metodología:",e);}
        }catch(e){
            failed=true;status.classList.add("error");status.textContent="No se pudo cargar el caso real: "+e.message;
            $("loadingOverlay").textContent="Caso meteorológico no disponible. No se sustituyen los datos por campos sintéticos.";
            $("mapKind").textContent="Sin datos";control.disabled=true;
            console.warn("CorrDiff metodología:",e);
        }
    })();
}
if(typeof document!=="undefined"&&document.getElementById("story"))setup(document,window);
