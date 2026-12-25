// Cálculos de vista geográfica y coordenadas de celdas.
// La capa nominada es una referencia simplificada; no reemplaza el límite original.
// Fuente: https://github.com/juaneladio/peru-geojson (MPL-2.0).
const clamp=(x,a,b)=>Math.min(b,Math.max(a,x));
const accents={
    "ANCASH":"Áncash","APURIMAC":"Apurímac","HUANUCO":"Huánuco",
    "JUNIN":"Junín","SAN MARTIN":"San Martín","LA LIBERTAD":"La Libertad",
    "MADRE DE DIOS":"Madre de Dios"
};
function labelName(name){
    return accents[name]||name.toLocaleLowerCase("es").replace(/(^|\s)\p{L}/gu,c=>c.toLocaleUpperCase("es"));
}
export function geometryLines(g){
    if(!g)return [];
    if(g.type==="LineString")return [g.coordinates];
    if(g.type==="MultiLineString"||g.type==="Polygon")return g.coordinates;
    if(g.type==="MultiPolygon")return g.coordinates.flat();
    if(g.type==="GeometryCollection")return (g.geometries||[]).flatMap(geometryLines);
    return [];
}
export function lineRecords(geometry){
    const out=[];
    for(const coords of geometryLines(geometry)){
        if(!Array.isArray(coords)||coords.length<2)continue;
        let west=Infinity,south=Infinity,east=-Infinity,north=-Infinity;
        for(const p of coords){
            if(!Array.isArray(p)||!Number.isFinite(p[0])||!Number.isFinite(p[1]))continue;
            west=Math.min(west,p[0]);east=Math.max(east,p[0]);
            south=Math.min(south,p[1]);north=Math.max(north,p[1]);
        }
        if(![west,east,south,north].every(Number.isFinite))continue;
        out.push({coords,west,south,east,north});
    }
    return out;
}
export function parseRegions(fc){
    const regions=[],ids=new Set();
    for(const f of fc.features||[]){
        const props=f.properties||{},id=String(props.FIRST_IDDP??"").padStart(2,"0");
        const raw=String(props.NOMBDEP??"").trim().toUpperCase();
        if(!/^\d{2}$/.test(id)||!raw||ids.has(id))continue;
        const lines=lineRecords(f.geometry);
        if(!lines.length)continue;
        const bounds={
            west:Math.min(...lines.map(l=>l.west)),south:Math.min(...lines.map(l=>l.south)),
            east:Math.max(...lines.map(l=>l.east)),north:Math.max(...lines.map(l=>l.north))
        };
        if(bounds.west>=bounds.east||bounds.south>=bounds.north)continue;
        regions.push({id,name:labelName(raw),lines,bounds});
        ids.add(id);
    }
    return regions.sort((a,b)=>a.name.localeCompare(b.name,"es"));
}
export function fullBounds(g){
    const lon=g.longitude,lat=g.latitude,dx=lon[1]-lon[0],dy=lat[0]-lat[1];
    return {west:lon[0]-dx/2,east:lon.at(-1)+dx/2,south:lat.at(-1)-dy/2,north:lat[0]+dy/2,dx,dy};
}
// Recorte alineado a bordes de celdas: conserva los índices y los datos reales.
// El relleno permite contexto y evita un acercamiento exagerado a Callao.
export function viewportFor(g,region=null){
    const [h,w]=g.shape,b=fullBounds(g);
    let x0=0,y0=0,x1=w,y1=h;
    if(region){
        const r=region.bounds,margin=Math.max(.15,.085*Math.max(r.east-r.west,r.north-r.south));
        let west=r.west-margin,east=r.east+margin,south=r.south-margin,north=r.north+margin;
        // Agregar espacio (no recortar el departamento) si la relación de aspecto es extrema.
        const cw=east-west,ch=north-south;
        if(cw/ch<.64){const extra=(.64*ch-cw)/2;west-=extra;east+=extra;}
        if(cw/ch>1.75){const extra=(cw/1.75-ch)/2;south-=extra;north+=extra;}
        if(east>b.west&&west<b.east&&north>b.south&&south<b.north){
            x0=clamp(Math.floor((west-b.west)/b.dx+1e-8),0,w-1);
            x1=clamp(Math.ceil((east-b.west)/b.dx-1e-8),x0+1,w);
            y0=clamp(Math.floor((b.north-north)/b.dy+1e-8),0,h-1);
            y1=clamp(Math.ceil((b.north-south)/b.dy-1e-8),y0+1,h);
        }
    }
    const cols=x1-x0,rows=y1-y0;
    const west=b.west+x0*b.dx,east=b.west+x1*b.dx,north=b.north-y0*b.dy,south=b.north-y1*b.dy;
    return {x0,y0,x1,y1,cols,rows,west,east,north,south,key:[region?.id||"all",x0,y0,x1,y1].join(":")};
}
export function cellAtViewport(g,v,fx,fy){
    if(!Number.isFinite(fx)||!Number.isFinite(fy))return null;
    const col=v.x0+clamp(Math.floor(fx*v.cols),0,v.cols-1);
    const row=v.y0+clamp(Math.floor(fy*v.rows),0,v.rows-1);
    return {col,row,lat:g.latitude[row],lon:g.longitude[col],index:row*g.shape[1]+col};
}
export function containsCell(v,cell){
    return !!cell&&cell.col>=v.x0&&cell.col<v.x1&&cell.row>=v.y0&&cell.row<v.y1;
}
