import {ForecastReader} from "./lector_visor_v2.mjs?v=perf1";
import {lineRecords,parseRegions,viewportFor,cellAtViewport,containsCell} from "./regiones.mjs?v=region1";
import {ReliefLayer} from "./relieve.mjs?v=relief1";
const $=id=>document.getElementById(id), pad=x=>String(x).padStart(2,"0");
const fields=[["diffusion_median","Mediana (P50)"],["diffusion_mean","Media"],["diffusion_p05","Percentil 05"],["diffusion_p95","Percentil 95"],["member","Miembro individual"],["prob","Probabilidad ≥ umbral"]];
const scales={
 pr:{unit:"mm",bounds:[0,.1,1,2.5,5,10,20,35,50,75,100,150],colors:["#fffefb","#dbf3f1","#b1e4dc","#77c9cc","#44a8c9","#2779b8","#2455a1","#634d97","#a94681","#da5448","#d48d3c","#a5222c"]},
 // Paleta térmica continua CorrDiff: fría (violeta/azul/cian) a cálida
 // (amarillo/naranja/carmesí/granate). Más anclajes entre 25 y 35 °C.
 tmax:{unit:"°C",continuous:true,ticks:[-5,0,5,10,15,20,25,30,35,40,45],
       bounds:[-5,0,5,10,15,20,23,25,27,29,31,33,35,38,40,45],
       colors:["#231054","#4630A8","#175DD4","#159FDD","#48D8D1","#AFE6B6","#F5F2A3","#FFE168","#FFBD3B","#FF8B26","#F44832","#D91F55","#AB1B6C","#811D58","#631C43","#360D2A"]},
 prob:{unit:"%",bounds:[0,25,50,75,100],colors:["#ffffff","#c8e6f3","#4f9bc5","#116399","#07396b"]}
};
const rgb=hex=>[parseInt(hex.slice(1,3),16),parseInt(hex.slice(3,5),16),parseInt(hex.slice(5,7),16)];
for(const s of Object.values(scales))s.rgb=s.colors.map(rgb);
// Tabla precalculada: una entrada cada 0.05 °C, no se interpola por píxel.
// Conserva los datos originales y la caché de raster de la versión anterior.
function continuousTable(s,step=0.05){
    const lo=s.bounds[0],hi=s.bounds.at(-1),count=Math.round((hi-lo)/step);
    const table=new Array(count+1);
    let j=0;
    for(let k=0;k<=count;k++){
        const v=lo+(hi-lo)*k/count;
        while(j<s.bounds.length-2 && v>s.bounds[j+1])j++;
        const f=(v-s.bounds[j])/(s.bounds[j+1]-s.bounds[j]);
        table[k]=s.rgb[j].map((c,i)=>Math.round(c+(s.rgb[j+1][i]-c)*f));
    }
    s.lookup=table;s.lo=lo;s.hi=hi;s.indexScale=count/(hi-lo);
}
continuousTable(scales.tmax);
let reader=null,catalog=[],variable="pr",lead=1,selectedField="diffusion_median",member=1,threshold=10;
let frame=null,point=null,series=null,requestId=0,seriesId=0,timer=null,loading=false;
const mapEls=[$("gfs"),$("unet"),$("corr")];
// Cachés de render: los campos invariables no se convierten otra vez.
let overlayCache=new WeakMap(), geoVersion=0;
let rasterCache=new WeakMap();
const lastDraw=new WeakMap();
let playing=false, animationId=0, warmId=0, warmTimer=null, selectionTimer=null;
let controlsKey="", legendKey="";
let selectedRegion=null, regionList=[], regionById=new Map();
const relief=new ReliefLayer("geo/relieve_1km.json");
let reliefOn=false,reliefOpacity=.70,reliefVersion=0,reliefRequest=0;
function refreshRelief(){
    reliefVersion++;redraw();
}
function reliefUI(message=""){
    $("reliefToggle").setAttribute("aria-pressed",String(reliefOn));
    $("reliefIntensity").hidden=!reliefOn;
    $("reliefOpacity").disabled=!reliefOn||!relief.ready;
    $("reliefStatus").textContent=message;
    $("reliefHint").hidden=!(reliefOn&&relief.ready);
}
$("reliefToggle").onclick=async()=>{
    reliefOn=!reliefOn;
    const request=++reliefRequest;
    reliefUI(reliefOn&&!relief.ready?"Cargando relieve…":"");
    if(!reliefOn){refreshRelief();return;}
    try{
        await relief.load();
        if(request!==reliefRequest||!reliefOn)return;
        reliefUI();refreshRelief();
    }catch(e){
        if(request!==reliefRequest)return;
        reliefOn=false;reliefUI("No se pudo cargar el relieve. Vuelve a intentarlo.");
        console.warn("Relieve:",e);refreshRelief();
    }
};
let reliefRaf=0;
$("reliefOpacity").oninput=e=>{
    reliefOpacity=Number(e.target.value)/100;
    $("reliefPercent").textContent=e.target.value+"%";
    if(!reliefRaf)reliefRaf=requestAnimationFrame(()=>{reliefRaf=0;refreshRelief();});
};

function status(text,error=false){$("notice").textContent=text;$("notice").classList.toggle("error",error);}
function enable(state){for(const el of [$("run"),$("day"),$("prev"),$("next"),$("play"),$("field"),...document.querySelectorAll("[data-var]")])el.disabled=!state;}
function cycleLabel(id){return /^\d{10}$/.test(id)?`${id.slice(6,8)}/${id.slice(4,6)}/${id.slice(0,4)} · ${id.slice(8,10)} UTC`:id;}
function dateLabel(entry){if(entry.time_bounds_netcdf?.length===2){return entry.time_bounds_netcdf.map(x=>x.slice(0,16).replace("T"," ")).join(" → ")+" (NetCDF)";}return (entry.valid_date_local??entry.valid_time_netcdf??"").slice(0,10)+" · fecha local";}
function updateFieldOptions(){const hasProb=variable==="pr";if(!hasProb&&selectedField==="prob")selectedField="diffusion_median";$("field").innerHTML="";for(const [v,l] of fields){if(v==="prob"&&!hasProb)continue;const o=new Option(l,v);$("field").add(o);}$("field").value=selectedField;$("memberWrap").hidden=selectedField!=="member";$("thresholdWrap").hidden=selectedField!=="prob";$("memberLabel").textContent=pad(member)+" / 20";$("threshold").innerHTML="";for(const t of reader.manifest.variables.pr?.probability?.thresholds_mm??[])$("threshold").add(new Option(t+" mm",String(t)));$("threshold").value=String(threshold);}
function legend(){
    const s=scales[variable],bar=$("legend"),ticks=$("legendTicks");
    $("legendTitle").textContent=variable==="pr"?"Precipitación acumulada (mm)":"Temperatura máxima (°C)";
    if(s.continuous){
        const lo=s.bounds[0],hi=s.bounds.at(-1);
        const stops=s.colors.map((c,i)=>c+" "+(100*(s.bounds[i]-lo)/(hi-lo))+"%");
        bar.replaceChildren();
        bar.style.background="linear-gradient(90deg,"+stops.join(",")+")";
        ticks.replaceChildren(...s.ticks.map((v,i)=>{
            const a=document.createElement("span");
            a.textContent=i===0?"≤"+v:i===s.ticks.length-1?"≥"+v:String(v);
            return a;
        }));
    }else{
        bar.style.background="";
        bar.replaceChildren(...s.colors.map(c=>{
            const i=document.createElement("i");i.style.background=c;return i;
        }));
        ticks.replaceChildren(...s.bounds.map((v,i)=>{
            const a=document.createElement("span");
            a.textContent=String(v)+(i===s.bounds.length-1?"+":"");return a;
        }));
    }
    $("probLegend").hidden=selectedField!=="prob";
}
let noDataColor=document.documentElement.dataset.theme==="light"?[230,237,243]:[43,59,79];
function themeUI(theme,persist=true){
    const dark=theme!=="light",root=document.documentElement;
    root.dataset.theme=dark?"dark":"light";
    $("themeColor").setAttribute("content",dark?"#0d1929":"#f1f5f8");
    $("themeIcon").textContent=dark?"☀":"☾";
    $("themeText").textContent=dark?"Claro":"Oscuro";
    $("themeToggle").setAttribute("aria-label",dark?"Cambiar a modo claro":"Cambiar a modo oscuro");
    $("themeToggle").title=dark?"Cambiar a modo claro":"Cambiar a modo oscuro";
    noDataColor=dark?[43,59,79]:[230,237,243];
    if(persist){
        try{localStorage.setItem("corrdiff-theme",root.dataset.theme);}catch(_){}
        // El color de celdas faltantes y la grilla se adaptan al tema.
        rasterCache=new WeakMap();overlayCache=new WeakMap();geoVersion++;
        redraw();drawSeries();
    }
}
$("themeToggle").onclick=()=>themeUI(document.documentElement.dataset.theme==="dark"?"light":"dark");
themeUI(document.documentElement.dataset.theme,false);
$("toggleControls").onclick=()=>{
    const collapsed=!$("configPanel").hidden;
    $("configPanel").hidden=collapsed;
    $("workspace").classList.toggle("is-collapsed",collapsed);
    $("toggleControls").setAttribute("aria-expanded",String(!collapsed));
    $("panelText").textContent=collapsed?"Mostrar configuración":"Ocultar configuración";
    $("panelIcon").textContent=collapsed?"▸":"▥";
    requestAnimationFrame(drawSeries);
};
function color(value,s){
    if(!Number.isFinite(value))return noDataColor;
    if(s.lookup){
        const k=Math.max(0,Math.min(s.lookup.length-1,Math.round((value-s.lo)*s.indexScale)));
        return s.lookup[k];
    }
    let i=0;
    while(i+1<s.bounds.length&&value>=s.bounds[i+1])i++;
    return s.rgb[i];
}


// ======================================================
// Departamento: extensión geográfica y contorno de referencia.
// Se conserva el GeoJSON de límites originales sin reemplazarlo.
// ======================================================
let departmentLines=[], referenceLines=[];
function refreshGeo(){
    geoVersion++;overlayCache=new WeakMap();redraw();
}
fetch("geo/departamentos.geojson")
    .then(r=>{if(!r.ok)throw Error("GeoJSON de límites no disponible");return r.json();})
    .then(fc=>{
        departmentLines=(fc.features||[]).flatMap(f=>lineRecords(f.geometry));
        refreshGeo();
        console.log("Límites departamentales cargados:",departmentLines.length);
    }).catch(e=>console.warn("Límites originales:",e));

fetch("geo/regiones_departamentales.geojson")
    .then(r=>{if(!r.ok)throw Error("Capa nominada no disponible");return r.json();})
    .then(fc=>{
        regionList=parseRegions(fc);
        if(regionList.length!==25)throw Error("Se esperaban 25 departamentos/regiones");
        regionById=new Map(regionList.map(r=>[r.id,r]));
        referenceLines=regionList.flatMap(r=>r.lines);
        const select=$("department");
        select.replaceChildren(new Option("Dominio completo",""),...regionList.map(r=>new Option(r.name,r.id)));
        select.disabled=false;
        $("regionStatus").textContent="";
        refreshGeo();
    }).catch(e=>{
        $("department").disabled=true;
        $("regionStatus").textContent="No se pudo cargar la capa de departamentos.";
        console.warn("Departamentos:",e);
    });

function clearSelectedPoint(){
    point=null;series=null;seriesId++;
    $("pointLabel").textContent="Selecciona un punto en el mapa.";
    $("emptyChart").hidden=false;
    $("emptyChart").textContent="El meteograma aparecerá al seleccionar una coordenada válida.";
    $("download").disabled=true;
    for(const k of ["gfs","unet","corr"])$(k+"Value").textContent="—";
    drawSeries();
}
function applyRegion(id){
    selectedRegion=regionById.get(String(id))||null;
    $("department").value=selectedRegion?.id||"";
    $("regionTag").textContent=selectedRegion?.name||"Dominio completo";
    $("resetRegion").hidden=!selectedRegion;
    $("regionHint").hidden=!selectedRegion;
    // Si el punto no entra en el nuevo recorte, eliminarlo y cancelar su serie.
    hoverPending=null;
    if(reader&&point){
        const g=reader.variable(variable).grid,v=viewportFor(g,selectedRegion);
        const cell=reader.nearestCell(variable,point.lat,point.lon);
        if(!containsCell(v,cell))clearSelectedPoint();
    }
    refreshGeo();
}
$("department").onchange=e=>applyRegion(e.target.value);
$("resetRegion").onclick=()=>applyRegion("");

function pathLines(ctx,lines,view,W,H){
    ctx.beginPath();
    for(const l of lines){
        if(l.east<view.west||l.west>view.east||l.north<view.south||l.south>view.north)continue;
        let first=true;
        for(const q of l.coords){
            const x=(q[0]-view.west)/(view.east-view.west)*W;
            const y=(view.north-q[1])/(view.north-view.south)*H;
            if(!Number.isFinite(x)||!Number.isFinite(y)){first=true;continue;}
            if(first){ctx.moveTo(x,y);first=false;}else ctx.lineTo(x,y);
        }
    }
}
function drawDepartments(ctx,view,W,H){
    const lines=departmentLines.length?departmentLines:referenceLines;
    if(lines.length){
        ctx.save();pathLines(ctx,lines,view,W,H);
        ctx.lineJoin="round";ctx.lineCap="round";
        ctx.strokeStyle="rgba(255,255,255,.68)";ctx.lineWidth=2.2;ctx.stroke();
        ctx.strokeStyle="rgba(20,32,45,.92)";ctx.lineWidth=1.0;ctx.stroke();ctx.restore();
    }
    if(selectedRegion){
        // Resalte del contorno aproximado: no se aplica una máscara administrativa.
        ctx.save();pathLines(ctx,selectedRegion.lines,view,W,H);
        ctx.lineJoin="round";ctx.lineCap="round";
        ctx.strokeStyle="rgba(6,31,41,.95)";ctx.lineWidth=4.1;ctx.stroke();
        ctx.strokeStyle="#28e5cd";ctx.lineWidth=2.1;ctx.stroke();
        ctx.restore();
    }
}

function rasterFor(a,g,scale) {
    let byScale=rasterCache.get(a);
    if(!byScale){byScale=new Map();rasterCache.set(a,byScale);}
    if(byScale.has(scale))return byScale.get(scale);
    const w=g.shape[1],h=g.shape[0],off=document.createElement("canvas");
    off.width=w;off.height=h;
    const ctx=off.getContext("2d"),im=ctx.createImageData(w,h),pix=im.data;
    for(let i=0,j=0;i<a.length;i++,j+=4){
        const c=color(a[i],scale);
        pix[j]=c[0];pix[j+1]=c[1];pix[j+2]=c[2];pix[j+3]=Number.isFinite(a[i])?255:0;
    }
    ctx.putImageData(im,0,0);byScale.set(scale,off);return off;
}

function overlayFor(g,view,W,H){
    const cached=overlayCache.get(g);
    if(cached&&cached.key===view.key&&cached.canvas.width===W&&cached.canvas.height===H)return cached.canvas;
    const off=document.createElement("canvas");off.width=W;off.height=H;
    const ctx=off.getContext("2d"),span=Math.max(view.east-view.west,view.north-view.south);
    const step=span>10?4:span>6?2:span>3?1:span>1.5?.5:.25;
    ctx.strokeStyle=document.documentElement.dataset.theme==="dark"?"#b1c6de26":"#17364b23";
    ctx.lineWidth=1;ctx.beginPath();
    for(let x=Math.ceil(view.west/step)*step;x<view.east;x+=step){
        const px=(x-view.west)/(view.east-view.west)*W;ctx.moveTo(px,0);ctx.lineTo(px,H);
    }
    for(let y=Math.ceil(view.south/step)*step;y<view.north;y+=step){
        const py=(view.north-y)/(view.north-view.south)*H;ctx.moveTo(0,py);ctx.lineTo(W,py);
    }
    ctx.stroke();drawDepartments(ctx,view,W,H);
    overlayCache.set(g,{key:view.key,canvas:off});return off;
}
function drawMap(canvas,a,g,scale,view){
    const f=680/Math.max(view.cols,view.rows);
    const W=Math.max(1,Math.round(view.cols*f)),H=Math.max(1,Math.round(view.rows*f));
    const markerKey=point?point.lat+"|"+point.lon:"";
    const old=lastDraw.get(canvas);
    if(old&&old.a===a&&old.g===g&&old.scale===scale&&old.viewKey===view.key&&
       old.geoVersion===geoVersion&&old.reliefVersion===reliefVersion&&old.markerKey===markerKey)return;
    if(canvas.width!==W)canvas.width=W;
    if(canvas.height!==H)canvas.height=H;
    canvas.parentElement.style.setProperty("--map-aspect",view.cols+" / "+view.rows);
    const ctx=canvas.getContext("2d");ctx.clearRect(0,0,W,H);ctx.imageSmoothingEnabled=false;
    // El raster completo se conserva en caché. Solo se pinta la ventana seleccionada.
    ctx.fillStyle="rgb("+noDataColor.join(",")+")";ctx.fillRect(0,0,W,H);
    const raster=rasterFor(a,g,scale);
    ctx.drawImage(raster,view.x0,view.y0,view.cols,view.rows,0,0,W,H);
    if(reliefOn&&relief.ready)relief.paint(ctx,raster,view,W,H,reliefOpacity);
    ctx.drawImage(overlayFor(g,view,W,H),0,0);
    if(point){
        const cell=reader.nearestCell(variable,point.lat,point.lon);
        if(containsCell(view,cell)){
            const x=(cell.col-view.x0+.5)/view.cols*W,y=(cell.row-view.y0+.5)/view.rows*H;
            ctx.beginPath();ctx.arc(x,y,5,0,Math.PI*2);
            ctx.fillStyle="#ffffff";ctx.fill();ctx.strokeStyle="#122b45";ctx.lineWidth=2;ctx.stroke();
        }
    }
    lastDraw.set(canvas,{a,g,scale,geoVersion,reliefVersion,markerKey,viewKey:view.key});
}
function redraw(){
    if(!frame||frame.variable!==variable||frame.reader!==reader)return;
    const g=reader.variable(variable).grid,view=viewportFor(g,selectedRegion);
    drawMap(mapEls[0],frame.gfs,g,scales[variable],view);
    drawMap(mapEls[1],frame.unet,g,scales[variable],view);
    drawMap(mapEls[2],frame.corr,g,scales[frame.field==="prob"?"prob":variable],view);
}

// Obtiene el bloque de cinco miembros que contiene el miembro elegido.
function memberMeta(rr,v,l,m){
    const n="member_"+pad(m);
    return rr.lead(v,l).members.find(b=>b.fields.some(f=>f.name===n));
}

function cancelWarm(){
    warmId++;clearTimeout(warmTimer);warmTimer=null;
}

// Precarga acotada; prioriza la próxima imagen y el plazo actual.
// Los datos del resto de la corrida se solicitan en segundo plano.
function scheduleWarm(){
    cancelWarm();if(!reader)return;
    const id=warmId,rr=reader,v=variable,l=lead,f=selectedField,m=member,anim=playing;
    warmTimer=setTimeout(async()=>{
        if(id!==warmId)return;
        const tasks=[],seen=new Set();
        const add=meta=>{if(meta && !seen.has(meta.path)){seen.add(meta.path);tasks.push(meta);}};
        const order=Array.from({length:14},(_,i)=>(l+i)%15+1);
        if(f==="member" && !anim){
            for(const meta of rr.lead(v,l).members)add(meta);
        }
        // Colchón inmediato para la animación o un cambio de plazo.
        for(const k of order.slice(0,3)){
            add(rr.lead(v,k).summary);
            if(f==="member"&&anim)add(memberMeta(rr,v,k,m));
        }
        if(f==="member"&&anim){
            // Solo se precarga el bloque activo por los demás plazos.
            for(const k of order.slice(3)){add(rr.lead(v,k).summary);add(memberMeta(rr,v,k,m));}
        }else{
            for(const k of order.slice(3))add(rr.lead(v,k).summary);
        }
        let next=0;
        const worker=async()=>{
            while(id===warmId && reader===rr && next<tasks.length){
                const meta=tasks[next++];
                try{
                    await rr.chunk(meta);
                }catch(e){console.debug("Precarga omitida:",meta.path);}
            }
        };
        await Promise.all([worker(),worker()]);
    },80);
}
function syncUI(){const v=reader.variable(variable),e=reader.lead(variable,lead);$("day").value=lead;$("dayLabel").textContent="D"+pad(lead);$("gridLabel").textContent=v.grid.shape.join(" × ")+" · "+(variable==="pr"?"0.10°":"0.05°");$("dateLabel").textContent=dateLabel(e);$("subtitle").textContent="D"+pad(lead)+" · "+dateLabel(e);$("coverage").textContent="15 plazos · 20 miembros";document.querySelectorAll("[data-var]").forEach(b=>b.classList.toggle("on",b.dataset.var===variable));$("corrTitle").replaceChildren(document.createTextNode("CorrDiff "));const s=document.createElement("small");s.textContent=selectedField==="member"?"M"+pad(member):selectedField==="prob"?"≥ "+threshold+" mm":fields.find(f=>f[0]===selectedField)?.[1]??"";$("corrTitle").append(s);const ck=[reader.manifest.cycle,variable,selectedField].join("|");
if(controlsKey!==ck){updateFieldOptions();controlsKey=ck;}
$("memberLabel").textContent=pad(member)+" / 20";
$("threshold").value=String(threshold);
const lk=variable+"|"+(selectedField==="prob");
if(legendKey!==lk){legend();legendKey=lk;}
}
async function loadFrame(){
    if(!reader)return;
    const t=++requestId;loading=true;
    const v=variable,l=lead,f=selectedField,m=member,th=threshold,rr=reader;
    syncUI();
    const first=rr.summary(v,l);
    // Descarga simultánea, no secuencial, de las estadísticas y el bloque.
    const second=f==="member"?rr.member(v,l,m):null;
    status("Cargando D"+pad(l)+"…");
    try{
        const [summary,memberData]=await Promise.all([first,second]);
        if(t!==requestId)return;
        let corr;
        if(f==="member")corr=memberData;
        else if(f==="prob"){
            const counts=summary["prob_ge_"+th+"mm_count"];
            corr=Float32Array.from(counts,n=>Number.isFinite(n)?100*n/rr.variable("pr").probability.denominator:NaN);
        }else corr=summary[f];
        if(!corr)throw Error("Campo no disponible");
        frame={gfs:summary.gfs,unet:summary.unet,corr,variable:v,field:f,reader:rr};
        redraw();
        status("Datos reales · corrida "+rr.manifest.cycle+" · verificación SHA-256 correcta.");
        $("dataTag").textContent="Datos reales";
        if(point)showPoint(point.lat,point.lon);
        drawSeries();scheduleWarm();
    }catch(e){
        if(t===requestId){
            frame=null;
            for(const c of mapEls){
                c.getContext("2d").clearRect(0,0,c.width,c.height);
                lastDraw.delete(c);
            }
            for(const k of ["gfs","unet","corr"])$(k+"Value").textContent="—";
            status("No se pudo cargar el campo: "+e.message,true);
        }
    }finally{if(t===requestId)loading=false;}
}
function showPoint(lat,lon){if(!frame||!reader||frame.variable!==variable||frame.reader!==reader)return;const cell=reader.nearestCell(variable,lat,lon);if(!cell)return;for(const key of ["gfs","unet","corr"]){const val=frame[key][cell.index],u=key==="corr"&&frame.field==="prob"?"%":scales[variable].unit;$(key+"Value").textContent=(Number.isFinite(val)?val.toFixed(variable==="pr"?1:2)+" "+u:"Sin dato")+" · "+cell.latitude.toFixed(2)+", "+cell.longitude.toFixed(2);}}
function locate(e,canvas){
    if(!frame||!reader||frame.variable!==variable||frame.reader!==reader)return null;
    const r=canvas.getBoundingClientRect();
    if(r.width<=0||r.height<=0)return null;
    const g=reader.variable(variable).grid,v=viewportFor(g,selectedRegion);
    return cellAtViewport(g,v,(e.clientX-r.left)/r.width,(e.clientY-r.top)/r.height);
}
let hoverPending=null,hoverRaf=0;
for(const c of mapEls){c.addEventListener("pointermove",e=>{
    hoverPending=locate(e,c);
    if(!hoverRaf)hoverRaf=requestAnimationFrame(()=>{hoverRaf=0;const p=hoverPending;if(p)showPoint(p.lat,p.lon);});
});c.addEventListener("click",e=>{const p=locate(e,c);if(p){point=p;redraw();loadSeries();}});}
function drawSeries(){const c=$("series"),ctx=c.getContext("2d"),r=c.getBoundingClientRect(),dpr=devicePixelRatio||1;c.width=Math.max(1,Math.round(r.width*dpr));c.height=Math.max(1,Math.round(r.height*dpr));ctx.scale(dpr,dpr);const W=r.width,H=r.height,left=45,right=15,top=14,bottom=32;const css=getComputedStyle(document.documentElement),cc=n=>css.getPropertyValue(n).trim();ctx.clearRect(0,0,W,H);if(!series||!series.length)return;const vals=series.flatMap(s=>[s.gfs,s.unet,s.median,s.p05,s.p95]).filter(Number.isFinite);if(!vals.length){$("emptyChart").hidden=false;$("emptyChart").textContent="Sin datos válidos en el punto seleccionado.";return;}$("emptyChart").hidden=true;let lo=variable==="pr"?0:Math.floor(Math.min(...vals)-1),hi=Math.ceil(Math.max(...vals)+1);if(hi<=lo)hi=lo+1;const X=i=>left+i/(series.length-1)*(W-left-right),Y=v=>top+(hi-v)/(hi-lo)*(H-top-bottom);ctx.font="10px system-ui";ctx.fillStyle=cc("--chart-text");ctx.strokeStyle=cc("--chart-grid");ctx.lineWidth=1;for(let j=0;j<=4;j++){const a=lo+(hi-lo)*j/4,y=Y(a);ctx.beginPath();ctx.moveTo(left,y);ctx.lineTo(W-right,y);ctx.stroke();ctx.textAlign="right";ctx.fillText(a.toFixed(1),left-6,y+3);}ctx.textAlign="center";series.forEach((s,i)=>{if(i%2===0||i===series.length-1)ctx.fillText("D"+pad(s.lead),X(i),H-12);});
 let start=0;while(start<series.length){while(start<series.length&&(!Number.isFinite(series[start].p05)||!Number.isFinite(series[start].p95)))start++;let end=start;while(end<series.length&&Number.isFinite(series[end].p05)&&Number.isFinite(series[end].p95))end++;if(end>start){ctx.beginPath();for(let i=start;i<end;i++)i===start?ctx.moveTo(X(i),Y(series[i].p95)):ctx.lineTo(X(i),Y(series[i].p95));for(let i=end-1;i>=start;i--)ctx.lineTo(X(i),Y(series[i].p05));ctx.closePath();ctx.fillStyle=cc("--chart-band");ctx.fill();}start=end+1;}
 for(const [key,col] of [["gfs",cc("--chart-gfs")],["unet",cc("--chart-unet")],["median",cc("--chart-corr")]]){ctx.beginPath();let open=false;for(let i=0;i<series.length;i++){const v=series[i][key];if(!Number.isFinite(v)){open=false;continue;}if(open)ctx.lineTo(X(i),Y(v));else{ctx.moveTo(X(i),Y(v));open=true;}}ctx.strokeStyle=col;ctx.lineWidth=key==="median"?2.8:1.8;ctx.stroke();}
 const k=series.findIndex(s=>s.lead===lead);if(k>=0){ctx.strokeStyle=cc("--chart-focus");ctx.setLineDash([3,3]);ctx.beginPath();ctx.moveTo(X(k),top);ctx.lineTo(X(k),H-bottom);ctx.stroke();ctx.setLineDash([]);}}
async function loadSeries(){
    if(!point||!reader)return;
    const id=++seriesId,v=variable,rr=reader,cell=rr.nearestCell(v,point.lat,point.lon);
    if(!cell)return;
    $("pointLabel").textContent=cell.latitude.toFixed(3)+"°, "+cell.longitude.toFixed(3)+"° · Cargando 15 plazos…";
    $("emptyChart").hidden=false;$("emptyChart").textContent="Cargando evolución temporal…";
    $("download").disabled=true;series=null;
    try{
        const leads=Object.keys(rr.variable(v).leads).map(Number).sort((a,b)=>a-b),next=new Array(leads.length);
        let i=0;
        const worker=async()=>{
            while(id===seriesId && i<leads.length){
                const j=i++,l=leads[j],s=await rr.summary(v,l),e=rr.lead(v,l);
                next[j]={lead:l,date:e.valid_date_local??e.valid_time_netcdf,gfs:s.gfs[cell.index],unet:s.unet[cell.index],median:s.diffusion_median[cell.index],p05:s.diffusion_p05[cell.index],p95:s.diffusion_p95[cell.index]};
            }
        };
        await Promise.all([worker(),worker(),worker()]);
        if(id!==seriesId)return;
        series=next;$("pointLabel").textContent=cell.latitude.toFixed(3)+"°, "+cell.longitude.toFixed(3)+"° · "+scales[v].unit;
        $("download").disabled=false;drawSeries();
    }catch(e){if(id===seriesId){$("emptyChart").hidden=false;$("emptyChart").textContent=e.message;}}
}
$("download").onclick=()=>{if(!series)return;const csv=["lead,date,gfs,unet,corrdiff_p50,p05,p95",...series.map(s=>[s.lead,s.date,s.gfs,s.unet,s.median,s.p05,s.p95].map(x=>typeof x==="number"&&!Number.isFinite(x)?"":x).join(","))].join("\n");const url=URL.createObjectURL(new Blob([csv],{type:"text/csv"})),a=document.createElement("a");a.href=url;a.download=variable+"_meteograma_"+reader.manifest.cycle+".csv";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
function stop(){
    playing=false;animationId++;clearTimeout(timer);timer=null;
    $("play").textContent="▶ Animar";
    cancelWarm();
}
function cancelSelection(){clearTimeout(selectionTimer);selectionTimer=null;}
function go(l){
    cancelSelection();lead=Math.min(15,Math.max(1,l));
    return loadFrame();
}
async function animateStep(id){
    if(!playing || id!==animationId)return;
    if(loading){timer=setTimeout(()=>animateStep(id),100);return;}
    await go(lead%15+1);
    if(playing && id===animationId)timer=setTimeout(()=>animateStep(id),750);
}
$("play").onclick=()=>{
    if(playing){stop();scheduleWarm();return;}
    cancelSelection();playing=true;$("play").textContent="❚❚ Pausar";
    const id=++animationId;
    scheduleWarm();timer=setTimeout(()=>animateStep(id),400);
};
$("prev").onclick=()=>{stop();go(lead-1);};
$("next").onclick=()=>{stop();go(lead+1);};
function queueSelection(){
    // Evitar solicitudes por cada pixel de movimiento del deslizador.
    clearTimeout(selectionTimer);
    requestId++; loading=false;cancelWarm();
    selectionTimer=setTimeout(()=>{selectionTimer=null;loadFrame();},110);
}
function flushSelection(){
    cancelSelection();loadFrame();
}
$("day").oninput=e=>{
    stop();lead=+e.target.value;$("dayLabel").textContent="D"+pad(lead);
    queueSelection();
};
$("day").onchange=flushSelection;
$("field").onchange=e=>{
    stop();cancelSelection();selectedField=e.target.value;loadFrame();
};
$("member").oninput=e=>{
    stop();member=+e.target.value;$("memberLabel").textContent=pad(member)+" / 20";
    queueSelection();
};
$("member").onchange=flushSelection;
$("threshold").onchange=e=>{
    stop();cancelSelection();threshold=+e.target.value;loadFrame();
};
document.querySelectorAll("[data-var]").forEach(b=>b.onclick=()=>{
    if(b.dataset.var===variable)return;
    stop();cancelSelection();variable=b.dataset.var;
    reader.setPreferredVariable(variable);
    selectedField="diffusion_median";seriesId++;series=null;
    frame=null;for(const c of mapEls){c.getContext("2d").clearRect(0,0,c.width,c.height);lastDraw.delete(c);}
    if(point&&!containsCell(viewportFor(reader.variable(variable).grid,selectedRegion),reader.nearestCell(variable,point.lat,point.lon)))clearSelectedPoint();
    loadFrame();if(point)loadSeries();
});
new ResizeObserver(drawSeries).observe($("series"));
async function useReader(r){stop();cancelSelection();requestId++;seriesId++;reader=r;controlsKey='';legendKey='';variable=r.manifest.variables.pr?"pr":Object.keys(r.manifest.variables)[0];lead=1;point=null;frame=null;series=null;selectedField="diffusion_median";reader.setPreferredVariable(variable);$("emptyChart").hidden=false;$("emptyChart").textContent="Selecciona un punto en el mapa.";$("pointLabel").textContent="Selecciona un punto en el mapa.";$("download").disabled=true;$("runLabel").textContent=cycleLabel(r.manifest.cycle);enable(true);updateFieldOptions();await loadFrame();}
async function openRun(id){try{const r=await ForecastReader.open(new URL("data/"+id+"/manifest.json",location.href));await useReader(r);}catch(e){status("No se pudo abrir esta corrida: "+e.message,true);}}
$("run").onchange=e=>openRun(e.target.value);
(async()=>{try{const response=await fetch("data/runs.json",{cache:"no-cache"});if(!response.ok)throw Error("Sin catálogo publicado");const c=await response.json();catalog=c.runs??[];if(!catalog.length)throw Error("No hay corridas");$("run").replaceChildren(...catalog.map(e=>new Option(cycleLabel(e.id),e.id)));await openRun(catalog[0].id);}catch(e){try{const r=await ForecastReader.open(new URL("data/2026122400/manifest.json",location.href));$("run").replaceChildren(new Option(cycleLabel(r.manifest.cycle),r.manifest.cycle));await useReader(r);}catch{status("No hay corridas publicadas disponibles. Intenta actualizar la página más tarde. No se presentan datos sintéticos.",true);enable(false);}}})();
