import {ForecastReader} from "./lector_visor_v2.mjs";
const $=id=>document.getElementById(id), pad=x=>String(x).padStart(2,"0");
const fields=[["diffusion_median","Mediana (P50)"],["diffusion_mean","Media"],["diffusion_p05","Percentil 05"],["diffusion_p95","Percentil 95"],["member","Miembro individual"],["prob","Probabilidad ≥ umbral"]];
const scales={
 pr:{unit:"mm",bounds:[0,.1,1,2.5,5,10,20,35,50,75,100,150],colors:["#fffefb","#dbf3f1","#b1e4dc","#77c9cc","#44a8c9","#2779b8","#2455a1","#634d97","#a94681","#da5448","#d48d3c","#a5222c"]},
 tmax:{unit:"°C",bounds:[-5,0,5,10,15,20,25,30,35,40,45],colors:["#301452","#413a91","#416ac5","#338fbf","#29b7c4","#6ed4a3","#c4df65","#f4c446","#ee963b","#df5031","#a41626"]},
 prob:{unit:"%",bounds:[0,25,50,75,100],colors:["#ffffff","#c8e6f3","#4f9bc5","#116399","#07396b"]}
};
const rgb=hex=>[parseInt(hex.slice(1,3),16),parseInt(hex.slice(3,5),16),parseInt(hex.slice(5,7),16)];
for(const s of Object.values(scales))s.rgb=s.colors.map(rgb);
let reader=null,catalog=[],variable="pr",lead=1,selectedField="diffusion_median",member=1,threshold=10;
let frame=null,point=null,series=null,requestId=0,seriesId=0,timer=null,localMode=false,loading=false;
const mapEls=[$("gfs"),$("unet"),$("corr")];

function status(text,error=false){$("notice").textContent=text;$("notice").classList.toggle("error",error);}
function enable(state){for(const el of [$("run"),$("day"),$("prev"),$("next"),$("play"),$("field"),...document.querySelectorAll("[data-var]")])el.disabled=!state;}
function cycleLabel(id){return /^\d{10}$/.test(id)?`${id.slice(6,8)}/${id.slice(4,6)}/${id.slice(0,4)} · ${id.slice(8,10)} UTC`:id;}
function dateLabel(entry){if(entry.time_bounds_netcdf?.length===2){return entry.time_bounds_netcdf.map(x=>x.slice(0,16).replace("T"," ")).join(" → ")+" (NetCDF)";}return (entry.valid_date_local??entry.valid_time_netcdf??"").slice(0,10)+" · fecha local";}
function updateFieldOptions(){const hasProb=variable==="pr";if(!hasProb&&selectedField==="prob")selectedField="diffusion_median";$("field").innerHTML="";for(const [v,l] of fields){if(v==="prob"&&!hasProb)continue;const o=new Option(l,v);$("field").add(o);}$("field").value=selectedField;$("memberWrap").hidden=selectedField!=="member";$("thresholdWrap").hidden=selectedField!=="prob";$("memberLabel").textContent=pad(member)+" / 20";$("threshold").innerHTML="";for(const t of reader.manifest.variables.pr?.probability?.thresholds_mm??[])$("threshold").add(new Option(t+" mm",String(t)));$("threshold").value=String(threshold);}
function legend(){const s=scales[variable];$("legendTitle").textContent=variable==="pr"?"Precipitación acumulada (mm)":"Temperatura máxima (°C)";$("legend").replaceChildren(...s.colors.map(c=>{const i=document.createElement("i");i.style.background=c;return i;}));$("legendTicks").replaceChildren(...s.bounds.map((v,i)=>{const a=document.createElement("span");a.textContent=String(v)+(i===s.bounds.length-1?"+":"");return a;}));$("probLegend").hidden=selectedField!=="prob";}
function color(value,s){if(!Number.isFinite(value))return [230,237,243];let i=0;while(i+1<s.bounds.length&&value>=s.bounds[i+1])i++;return s.rgb[i];}


// ======================================================
// LÍMITES DEPARTAMENTALES DEL PERÚ
// ======================================================

let departmentLines = [];

function collectDepartmentLines(geometry) {

    if (!geometry) return;

    if (geometry.type === "LineString") {

        departmentLines.push(
            geometry.coordinates
        );

    } else if (
        geometry.type === "MultiLineString"
    ) {

        departmentLines.push(
            ...geometry.coordinates
        );

    } else if (
        geometry.type === "GeometryCollection"
    ) {

        geometry.geometries.forEach(
            collectDepartmentLines
        );
    }
}


// Cargar límites departamentales una sola vez

fetch("geo/departamentos.geojson")
    .then(response => {

        if (!response.ok) {

            throw new Error(
                "No se encontró el GeoJSON departamental"
            );
        }

        return response.json();
    })

    .then(data => {

        departmentLines = [];

        data.features.forEach(feature => {

            collectDepartmentLines(
                feature.geometry
            );
        });

        console.log(
            "Límites departamentales cargados:",
            departmentLines.length
        );

        redraw();
    })

    .catch(error => {

        console.warn(
            "Error cargando departamentos:",
            error
        );
    });


// Dibujar los límites en cada mapa meteorológico

function drawDepartments(
    ctx,
    canvas,
    x0,
    x1,
    y0,
    y1
) {

    if (!departmentLines.length) return;

    ctx.save();

    ctx.beginPath();

    departmentLines.forEach(line => {

        line.forEach((coord, i) => {

            const lon = coord[0];
            const lat = coord[1];

            const x =
                (lon - x0) /
                (x1 - x0) *
                canvas.width;

            const y =
                (y1 - lat) /
                (y1 - y0) *
                canvas.height;

            if (i === 0) {

                ctx.moveTo(x, y);

            } else {

                ctx.lineTo(x, y);
            }
        });
    });

    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    // Halo blanco para mejorar el contraste

    ctx.strokeStyle = "rgba(255,255,255,0.85)";
    ctx.lineWidth = 2.4;
    ctx.stroke();

    // Línea departamental principal

    ctx.strokeStyle = "rgba(25,35,45,0.90)";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.restore();
}

// ======================================================

function drawMap(canvas,a,g,scale){
 const w=g.shape[1],h=g.shape[0],off=document.createElement("canvas");off.width=w;off.height=h;const oc=off.getContext("2d"),im=oc.createImageData(w,h);
 for(let i=0;i<a.length;i++){const c=color(a[i],scale);im.data[i*4]=c[0];im.data[i*4+1]=c[1];im.data[i*4+2]=c[2];im.data[i*4+3]=255;}
 oc.putImageData(im,0,0);
 canvas.width=480;canvas.height=Math.round(480*h/w);
 const ctx=canvas.getContext("2d");ctx.imageSmoothingEnabled=false;ctx.drawImage(off,0,0,canvas.width,canvas.height);
 // Graticulado geográfico, preservando los puntos de la malla.
 ctx.strokeStyle="#17364b23";ctx.lineWidth=1;ctx.font="11px system-ui";ctx.fillStyle="#243c4c";ctx.textBaseline="middle";
 const x0=g.longitude[0]-(g.longitude[1]-g.longitude[0])/2,x1=g.longitude.at(-1)+(g.longitude.at(-1)-g.longitude.at(-2))/2;
 const y1=g.latitude[0]+(g.latitude[0]-g.latitude[1])/2,y0=g.latitude.at(-1)-(g.latitude.at(-2)-g.latitude.at(-1))/2;
 ctx.beginPath();for(let x=Math.ceil(x0/4)*4;x<x1;x+=4){const px=(x-x0)/(x1-x0)*canvas.width;ctx.moveTo(px,0);ctx.lineTo(px,canvas.height);}for(let y=Math.ceil(y0/4)*4;y<y1;y+=4){const py=(y1-y)/(y1-y0)*canvas.height;ctx.moveTo(0,py);ctx.lineTo(canvas.width,py);}ctx.stroke();
 
        drawDepartments(
            ctx,
            canvas,
            x0,
            x1,
            y0,
            y1
        );

        if(point){const cell=reader.nearestCell(variable,point.lat,point.lon);if(cell){const x=(cell.col+.5)/w*canvas.width,y=(cell.row+.5)/h*canvas.height;ctx.beginPath();ctx.arc(x,y,5,0,Math.PI*2);ctx.fillStyle="#ffffff";ctx.fill();ctx.strokeStyle="#122b45";ctx.lineWidth=2;ctx.stroke();}}
}
function redraw(){if(!frame)return;const g=reader.variable(variable).grid;drawMap(mapEls[0],frame.gfs,g,scales[variable]);drawMap(mapEls[1],frame.unet,g,scales[variable]);drawMap(mapEls[2],frame.corr,g,scales[selectedField==="prob"?"prob":variable]);}
function syncUI(){const v=reader.variable(variable),e=reader.lead(variable,lead);$("day").value=lead;$("dayLabel").textContent="D"+pad(lead);$("gridLabel").textContent=v.grid.shape.join(" × ")+" · "+(variable==="pr"?"0.10°":"0.05°");$("dateLabel").textContent=dateLabel(e);$("subtitle").textContent="D"+pad(lead)+" · "+dateLabel(e);$("coverage").textContent="15 plazos · 20 miembros";document.querySelectorAll("[data-var]").forEach(b=>b.classList.toggle("on",b.dataset.var===variable));$("corrTitle").replaceChildren(document.createTextNode("CorrDiff "));const s=document.createElement("small");s.textContent=selectedField==="member"?"M"+pad(member):selectedField==="prob"?"≥ "+threshold+" mm":fields.find(f=>f[0]===selectedField)?.[1]??"";$("corrTitle").append(s);updateFieldOptions();legend();}
async function loadFrame(){if(!reader)return;const t=++requestId;loading=true;const v=variable,l=lead,f=selectedField,rr=reader;syncUI();status("Cargando D"+pad(l)+"…");try{let summary=await rr.summary(v,l);let corr=f==="member"?await rr.member(v,l,member):f==="prob"?await rr.probability(l,threshold):summary[f];if(t!==requestId)return;if(!corr)throw Error("Campo no disponible");frame={gfs:summary.gfs,unet:summary.unet,corr};redraw();status(localMode?"Datos reales abiertos localmente.":"Datos reales · corrida "+rr.manifest.cycle+" · verificación SHA-256 correcta.");$("dataTag").textContent=localMode?"Local":"Datos reales";if(point)showPoint(point.lat,point.lon);}
 catch(e){if(t===requestId){frame=null;for(const c of mapEls)c.getContext("2d").clearRect(0,0,c.width,c.height);for(const k of ["gfs","unet","corr"])$(k+"Value").textContent="—";status("No se pudo cargar el campo: "+e.message,true);}}finally{if(t===requestId)loading=false;}}
function showPoint(lat,lon){if(!frame||!reader)return;const cell=reader.nearestCell(variable,lat,lon);if(!cell)return;for(const key of ["gfs","unet","corr"]){const val=frame[key][cell.index],u=key==="corr"&&selectedField==="prob"?"%":scales[variable].unit;$(key+"Value").textContent=(Number.isFinite(val)?val.toFixed(variable==="pr"?1:2)+" "+u:"Sin dato")+" · "+cell.latitude.toFixed(2)+", "+cell.longitude.toFixed(2);}}
function locate(e,canvas){if(!frame||!reader)return null;const r=canvas.getBoundingClientRect(),g=reader.variable(variable).grid,ix=Math.max(0,Math.min(g.shape[1]-1,Math.floor((e.clientX-r.left)/r.width*g.shape[1]))),iy=Math.max(0,Math.min(g.shape[0]-1,Math.floor((e.clientY-r.top)/r.height*g.shape[0])));return {lat:g.latitude[iy],lon:g.longitude[ix]};}
for(const c of mapEls){c.addEventListener("pointermove",e=>{const p=locate(e,c);if(p)showPoint(p.lat,p.lon);});c.addEventListener("click",e=>{const p=locate(e,c);if(p){point=p;redraw();loadSeries();}});}
function drawSeries(){const c=$("series"),ctx=c.getContext("2d"),r=c.getBoundingClientRect(),dpr=devicePixelRatio||1;c.width=Math.max(1,Math.round(r.width*dpr));c.height=Math.max(1,Math.round(r.height*dpr));ctx.scale(dpr,dpr);const W=r.width,H=r.height,left=45,right=15,top=14,bottom=32;ctx.clearRect(0,0,W,H);if(!series||!series.length)return;const vals=series.flatMap(s=>[s.gfs,s.unet,s.median,s.p05,s.p95]).filter(Number.isFinite);if(!vals.length){$("emptyChart").hidden=false;$("emptyChart").textContent="Sin datos válidos en el punto seleccionado.";return;}$("emptyChart").hidden=true;let lo=variable==="pr"?0:Math.floor(Math.min(...vals)-1),hi=Math.ceil(Math.max(...vals)+1);if(hi<=lo)hi=lo+1;const X=i=>left+i/(series.length-1)*(W-left-right),Y=v=>top+(hi-v)/(hi-lo)*(H-top-bottom);ctx.font="10px system-ui";ctx.fillStyle="#63778a";ctx.strokeStyle="#e0e8ee";ctx.lineWidth=1;for(let j=0;j<=4;j++){const a=lo+(hi-lo)*j/4,y=Y(a);ctx.beginPath();ctx.moveTo(left,y);ctx.lineTo(W-right,y);ctx.stroke();ctx.textAlign="right";ctx.fillText(a.toFixed(1),left-6,y+3);}ctx.textAlign="center";series.forEach((s,i)=>{if(i%2===0||i===series.length-1)ctx.fillText("D"+pad(s.lead),X(i),H-12);});
 let start=0;while(start<series.length){while(start<series.length&&(!Number.isFinite(series[start].p05)||!Number.isFinite(series[start].p95)))start++;let end=start;while(end<series.length&&Number.isFinite(series[end].p05)&&Number.isFinite(series[end].p95))end++;if(end>start){ctx.beginPath();for(let i=start;i<end;i++)i===start?ctx.moveTo(X(i),Y(series[i].p95)):ctx.lineTo(X(i),Y(series[i].p95));for(let i=end-1;i>=start;i--)ctx.lineTo(X(i),Y(series[i].p05));ctx.closePath();ctx.fillStyle="#56a7d538";ctx.fill();}start=end+1;}
 for(const [key,col] of [["gfs","#82909c"],["unet","#e68a36"],["median","#1769a4"]]){ctx.beginPath();let open=false;for(let i=0;i<series.length;i++){const v=series[i][key];if(!Number.isFinite(v)){open=false;continue;}if(open)ctx.lineTo(X(i),Y(v));else{ctx.moveTo(X(i),Y(v));open=true;}}ctx.strokeStyle=col;ctx.lineWidth=key==="median"?2.8:1.8;ctx.stroke();}
 const k=series.findIndex(s=>s.lead===lead);if(k>=0){ctx.strokeStyle="#1769a477";ctx.setLineDash([3,3]);ctx.beginPath();ctx.moveTo(X(k),top);ctx.lineTo(X(k),H-bottom);ctx.stroke();ctx.setLineDash([]);}}
async function loadSeries(){if(!point||!reader)return;const id=++seriesId,v=variable,rr=reader,cell=rr.nearestCell(v,point.lat,point.lon);if(!cell)return;$("pointLabel").textContent=cell.latitude.toFixed(3)+"°, "+cell.longitude.toFixed(3)+"° · Cargando 15 plazos…";$("emptyChart").hidden=false;$("emptyChart").textContent="Cargando evolución temporal…";$("download").disabled=true;series=null;try{const next=[];for(const l of Object.keys(rr.variable(v).leads).map(Number).sort((a,b)=>a-b)){if(id!==seriesId)return;const s=await rr.summary(v,l),e=rr.lead(v,l);next.push({lead:l,date:e.valid_date_local??e.valid_time_netcdf,gfs:s.gfs[cell.index],unet:s.unet[cell.index],median:s.diffusion_median[cell.index],p05:s.diffusion_p05[cell.index],p95:s.diffusion_p95[cell.index]});}if(id!==seriesId)return;series=next;$("pointLabel").textContent=cell.latitude.toFixed(3)+"°, "+cell.longitude.toFixed(3)+"° · "+scales[v].unit;$("download").disabled=false;drawSeries();}catch(e){if(id===seriesId){$("emptyChart").hidden=false;$("emptyChart").textContent=e.message;}}}
$("download").onclick=()=>{if(!series)return;const csv=["lead,date,gfs,unet,corrdiff_p50,p05,p95",...series.map(s=>[s.lead,s.date,s.gfs,s.unet,s.median,s.p05,s.p95].map(x=>typeof x==="number"&&!Number.isFinite(x)?"":x).join(","))].join("\n");const url=URL.createObjectURL(new Blob([csv],{type:"text/csv"})),a=document.createElement("a");a.href=url;a.download=variable+"_meteograma_"+reader.manifest.cycle+".csv";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
function stop(){if(timer){clearInterval(timer);timer=null;}$("play").textContent="▶ Animar";}
function go(l){lead=Math.min(15,Math.max(1,l));loadFrame();drawSeries();}
$("play").onclick=()=>{if(timer){stop();return;}$("play").textContent="❚❚ Pausar";timer=setInterval(()=>{if(!loading)go(lead%15+1);},1400);};
$("prev").onclick=()=>{stop();go(lead-1);};$("next").onclick=()=>{stop();go(lead+1);};$("day").oninput=e=>{stop();go(+e.target.value);};
$("field").onchange=e=>{selectedField=e.target.value;loadFrame();};$("member").oninput=e=>{member=+e.target.value;loadFrame();};$("threshold").onchange=e=>{threshold=+e.target.value;loadFrame();};
document.querySelectorAll("[data-var]").forEach(b=>b.onclick=()=>{if(b.dataset.var===variable)return;stop();variable=b.dataset.var;selectedField="diffusion_median";seriesId++;series=null;loadFrame();if(point)loadSeries();});
new ResizeObserver(drawSeries).observe($("series"));
async function useReader(r,local=false){stop();requestId++;seriesId++;reader=r;localMode=local;variable=r.manifest.variables.pr?"pr":Object.keys(r.manifest.variables)[0];lead=1;point=null;frame=null;series=null;selectedField="diffusion_median";$("emptyChart").hidden=false;$("emptyChart").textContent="Selecciona un punto en el mapa.";$("pointLabel").textContent="Selecciona un punto en el mapa.";$("download").disabled=true;$("runLabel").textContent=cycleLabel(r.manifest.cycle);enable(true);updateFieldOptions();await loadFrame();}
async function openRun(id){try{const r=await ForecastReader.open(new URL("data/"+id+"/manifest.json",location.href));await useReader(r,false);}catch(e){status("No se pudo abrir esta corrida: "+e.message,true);}}
$("run").onchange=e=>openRun(e.target.value);
$("local").onchange=async(e)=>{const list=[...e.target.files],m=list.find(f=>f.name==="manifest.json");if(!m){status("Selecciona la carpeta que contiene manifest.json.",true);return;}try{const prefix=m.webkitRelativePath.slice(0,-"manifest.json".length),files=new Map(list.filter(f=>f.webkitRelativePath.startsWith(prefix)).map(f=>[f.webkitRelativePath.slice(prefix.length),f]));const fetcher=async url=>{const key=decodeURIComponent(new URL(url).pathname.slice(1)),f=files.get(key);return f?new Response(f):new Response("",{status:404});};const r=await ForecastReader.open("https://local.invalid/manifest.json",{fetcher});$("run").replaceChildren(new Option(cycleLabel(r.manifest.cycle)+" (local)",r.manifest.cycle));$("run").onchange=null;await useReader(r,true);}catch(err){status("No se pudo abrir la carpeta: "+err.message,true);}finally{e.target.value="";}};
(async()=>{try{const response=await fetch("data/runs.json",{cache:"no-cache"});if(!response.ok)throw Error("Sin catálogo publicado");const c=await response.json();catalog=c.runs??[];if(!catalog.length)throw Error("No hay corridas");$("run").replaceChildren(...catalog.map(e=>new Option(cycleLabel(e.id),e.id)));await openRun(catalog[0].id);}catch(e){try{const r=await ForecastReader.open(new URL("data/2026122400/manifest.json",location.href));$("run").replaceChildren(new Option(cycleLabel(r.manifest.cycle),r.manifest.cycle));await useReader(r,false);}catch{status("Las corridas todavía no están publicadas. Puedes consultar tus archivos con «Abrir carpeta local». No se presentan datos sintéticos.",true);enable(false);}}})();
