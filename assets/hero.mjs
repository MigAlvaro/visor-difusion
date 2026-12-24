// Fondo decorativo: difusión de un campo sintético (NO datos de pronóstico).
// Inspirado en el propio encabezado de metodologia.html:
// q(x_t|x_0) = sqrt(alpha_bar)*x_0 + sqrt(1-alpha_bar)*epsilon.
// El puntero reduce t localmente (ventana gaussiana), revelando la señal.
// Canvas de baja resolución; no ejecuta animación de forma permanente.

const hero = document.getElementById("forecastHero");
const canvas = document.getElementById("forecastNoise");

if (hero && canvas) {
    const ctx = canvas.getContext("2d");
    if (ctx) {
        const motion = matchMedia("(prefers-reduced-motion: reduce)");
        const palette = [[3,14,42],[8,52,128],[24,120,226],[110,196,255],[255,255,255]];
        const lut = new Uint8Array(256*3);
        for (let k=0;k<256;k++) {
            const v=k/255*4, j=Math.min(3,Math.floor(v)), f=v-j;
            for (let c=0;c<3;c++) lut[k*3+c]=Math.round(palette[j][c]*(1-f)+palette[j+1][c]*f);
        }

        const centers = [[.25,.35,.10,1],[.5,.62,.09,.9],[.4,.82,.12,.7],
                         [.75,.3,.07,.85],[.88,.7,.09,.6],[.62,.15,.08,.7]];
        const clamp = x=>Math.min(1,Math.max(0,x));
        const alphaBar = t=>Math.cos((t+.008)/1.008*Math.PI/2)**2;

        let w=0,h=0,im,signal,e1,e2,mask,aspect=1;
        let mx=-1,my=-1,active=false,raf=0,last=-Infinity,visible=true;
        let time=2, start=0;
        const maxFps=15;

        function makeField() {
            const rect=hero.getBoundingClientRect();
            aspect=Math.max(1,rect.width/Math.max(1,rect.height));
            const nw=Math.max(40,Math.min(192,Math.round(rect.width/7)));
            const nh=Math.max(24,Math.min(64,Math.round(rect.height/7)));
            if (nw===w && nh===h) return;
            w=nw;h=nh;canvas.width=w;canvas.height=h;
            im=ctx.createImageData(w,h);
            signal=new Float32Array(w*h);e1=new Float32Array(w*h);
            e2=new Float32Array(w*h);mask=new Uint8Array(w*h);
            let seed=7;
            function random() {
                seed=(seed+0x6D2B79F5)|0;
                let t=Math.imul(seed^seed>>>15,1|seed);
                t=t+Math.imul(t^t>>>7,61|t)^t;
                return ((t^t>>>14)>>>0)/4294967296;
            }
            function gaussian() {
                return Math.sqrt(-2*Math.log(Math.max(1e-9,random())))*Math.cos(2*Math.PI*random());
            }
            for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
                const u=x/(w-1),v=y/(h-1),i=y*w+x;
                mask[i]=u>.1+.08*Math.sin(v*5+1)?1:0;
                const topo=clamp(Math.exp(-(((u-.62-.1*Math.sin(v*5))/.15)**2))+.35*u+.06*Math.sin(u*25)*Math.cos(v*14));
                let p=0;
                for(const [cx,cy,r,a] of centers) p+=a*Math.exp(-((u-cx)**2+(v-cy)**2)/(2*r*r));
                signal[i]=clamp(p*(.5+.7*topo)*.78);
                e1[i]=gaussian();e2[i]=gaussian();
            }
        }

        function paint(t) {
            if(!im) return;
            const cycle=.35+.5*(.5-.5*Math.cos(t*.45));
            const ca=Math.cos(t*.6),sa=Math.sin(t*.6),d=im.data;
            const a0=alphaBar(cycle),s0=Math.sqrt(a0),n0=Math.sqrt(1-a0);
            for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
                const i=y*w+x,j=i*4;
                const dx=(x/(w-1)-mx)*aspect,dy=y/(h-1)-my;
                const f=active?Math.exp(-(dx*dx+dy*dy)/.16):0;
                let a=s0,b=n0;
                if(f>.005) {
                    const ab=alphaBar(cycle*(1-f));
                    a=Math.sqrt(ab);b=Math.sqrt(1-ab);
                }
                const z=(a*(2*signal[i]-1)+b*(e1[i]*ca+e2[i]*sa)*.9+1)/2;
                const k=Math.min(255,Math.round(clamp(z)*255))*3;
                const shade=1-.28*f;
                d[j]=mask[i]?lut[k]*shade:2;
                d[j+1]=mask[i]?lut[k+1]*shade:9;
                d[j+2]=mask[i]?lut[k+2]*shade:26;
                d[j+3]=255;
            }
            ctx.putImageData(im,0,0);
        }

        function stop() {
            if(raf) cancelAnimationFrame(raf);
            raf=0;active=false;mx=-1;my=-1;
            paint(2);
        }

        function tick(ts) {
            raf=0;
            if(!active || !visible || document.hidden || motion.matches) return;
            if(ts-last>=1000/maxFps) {
                last=ts;time=2+(ts-start)/1000;
                paint(time);
            }
            raf=requestAnimationFrame(tick);
        }

        function pointer(e) {
            if(e.pointerType==="touch" || motion.matches || !visible || document.hidden) return;
            const r=hero.getBoundingClientRect();
            mx=clamp((e.clientX-r.left)/Math.max(1,r.width));
            my=clamp((e.clientY-r.top)/Math.max(1,r.height));
            if(!active) {
                active=true;start=performance.now();last=-Infinity;
                paint(2);raf=requestAnimationFrame(tick);
            }
        }

        function resize() {
            makeField();
            paint(active?time:2);
        }

        resize();
        if(typeof ResizeObserver!=="undefined") new ResizeObserver(resize).observe(hero);
        if(typeof IntersectionObserver!=="undefined") {
            new IntersectionObserver(entries=>{
                visible=entries[0].isIntersecting;
                if(!visible) stop();
            }).observe(hero);
        }
        hero.addEventListener("pointerenter",pointer);
        hero.addEventListener("pointermove",pointer);
        hero.addEventListener("pointerleave",stop);
        hero.addEventListener("pointercancel",stop);
        document.addEventListener("visibilitychange",()=>{if(document.hidden)stop();});
        motion.addEventListener?.("change",()=>{if(motion.matches)stop();});
    }
}
