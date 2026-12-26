// Capa estática de sombreado geográfico. No modifica los campos meteorológicos.
// Un único WebP se descarga bajo demanda y se comparte entre los tres mapas.
export function intersectionRect(meta,view,W,H){
    const west=Math.max(meta.west,view.west),east=Math.min(meta.east,view.east);
    const north=Math.min(meta.north,view.north),south=Math.max(meta.south,view.south);
    if(!(east>west&&north>south))return null;
    const mw=meta.east-meta.west,mh=meta.north-meta.south;
    const vw=view.east-view.west,vh=view.north-view.south;
    return {
        sx:(west-meta.west)/mw*meta.width,sy:(meta.north-north)/mh*meta.height,
        sw:(east-west)/mw*meta.width,sh:(north-south)/mh*meta.height,
        dx:(west-view.west)/vw*W,dy:(view.north-north)/vh*H,
        dw:(east-west)/vw*W,dh:(north-south)/vh*H
    };
}

function makeCanvas(w,h){
    const c=document.createElement("canvas");c.width=w;c.height=h;return c;
}

export class ReliefLayer{
    constructor(url){
        this.url=url;this.meta=null;this.image=null;this.pending=null;
        this.views=new Map();this.scratch=null;
    }

    get ready(){return !!this.image;}

    async load(){
        if(this.ready)return;
        if(this.pending)return this.pending;
        this.pending=(async()=>{
            const url=new URL(this.url,document.baseURI);
            const r=await fetch(url);
            if(!r.ok)throw Error("Metadatos del relieve no disponibles.");
            const m=await r.json();
            if(m.schema_version!==1||m.crs!=="EPSG:4326"||
                ![m.west,m.east,m.south,m.north].every(Number.isFinite)||
                m.east<=m.west||m.north<=m.south||
                !Number.isInteger(m.width)||m.width<1||
                !Number.isInteger(m.height)||m.height<1||
                m.image!=="relieve_1km.webp")throw Error("Metadatos geográficos inválidos.");
            const img=new Image();
            img.decoding="async";
            await new Promise((resolve,reject)=>{
                img.onload=resolve;img.onerror=()=>reject(Error("No se pudo cargar el sombreado."));
                img.src=new URL(m.image,url).href;
            });
            if(img.decode)await img.decode();
            if(img.naturalWidth!==m.width||img.naturalHeight!==m.height)
                throw Error("Dimensiones del relieve no coinciden.");
            this.meta=m;this.image=img;
        })();
        try{await this.pending;}finally{this.pending=null;}
    }

    // Recorte espacial por coordenadas y bordes de píxel, no por estiramiento
    // del DEM al dominio GFS/CorrDiff. Cache LRU de vistas: hasta seis canvases.
    viewFor(view,W,H){
        const k=[view.west,view.east,view.south,view.north,W,H].join("|");
        if(this.views.has(k)){
            const c=this.views.get(k);this.views.delete(k);this.views.set(k,c);return c;
        }
        const r=intersectionRect(this.meta,view,W,H);
        if(!r)return null;
        const c=makeCanvas(W,H),ctx=c.getContext("2d");
        ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality="high";
        ctx.drawImage(this.image,r.sx,r.sy,r.sw,r.sh,r.dx,r.dy,r.dw,r.dh);
        this.views.set(k,c);
        while(this.views.size>6)this.views.delete(this.views.keys().next().value);
        return c;
    }

    // Conserva las celdas ausentes sin sombrear. El raster meteorológico
    // tiene alpha=0 donde no hay datos; se utiliza exclusivamente como máscara.
    paint(ctx,weather,view,W,H,opacity){
        if(!this.ready||opacity<=0)return;
        const relief=this.viewFor(view,W,H);
        if(!relief)return;
        const c=this.scratch||(this.scratch=makeCanvas(W,H));
        if(c.width!==W)c.width=W;
        if(c.height!==H)c.height=H;
        const s=c.getContext("2d");
        s.globalCompositeOperation="source-over";s.globalAlpha=1;
        s.clearRect(0,0,W,H);s.drawImage(relief,0,0);
        s.globalCompositeOperation="destination-in";
        s.imageSmoothingEnabled=false;
        s.drawImage(weather,view.x0,view.y0,view.cols,view.rows,0,0,W,H);
        s.globalCompositeOperation="source-over";
        ctx.save();ctx.globalAlpha=opacity;ctx.drawImage(c,0,0);ctx.restore();
    }
}
