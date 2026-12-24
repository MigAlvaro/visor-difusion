/**
 * Lector del paquete CorrDiff v2 para navegador moderno.
 * Compatible con HTTPS o localhost.
 *
 * Sin dependencias externas.
 * Compatible con JavaScript y React/TypeScript.
 *
 * Los valores se devuelven en unidades físicas.
 * Faltantes = NaN.
 */

const codecs = {
    "<u2": [2, "getUint16"],
    "<i2": [2, "getInt16"],
    "u1": [1, "getUint8"],
    "|u1": [1, "getUint8"],
    "<f4": [4, "getFloat32"]
};

const fail = message => {
    throw new Error(message);
};

const check = (condition, message) => {
    if (!condition) fail(message);
};

const hex = bytes => Array.from(
    new Uint8Array(bytes),
    v => v.toString(16).padStart(2, "0")
).join("");


// ======================================================
// DESCOMPRESIÓN Y DECODIFICACIÓN DE ARCHIVOS BINARIOS
// ======================================================

export async function decodeChunk(
    buffer,
    metadata,
    { verifyHash = true } = {}
) {

    const isGzip =
        buffer.byteLength >= 2 &&
        new Uint8Array(buffer, 0, 2)[0] === 31 &&
        new Uint8Array(buffer, 0, 2)[1] === 139;

    let raw;

    if (isGzip) {

        check(
            buffer.byteLength === metadata.compressed_bytes,
            "Tamaño comprimido incorrecto: " + metadata.path
        );

        if (verifyHash) {

            check(
                globalThis.crypto?.subtle,
                "SHA-256 requiere HTTPS o localhost"
            );

            const hash = hex(
                await crypto.subtle.digest("SHA-256", buffer)
            );

            check(
                hash === metadata.sha256,
                "SHA-256 incorrecto: " + metadata.path
            );
        }

        const stream = new Blob([buffer])
            .stream()
            .pipeThrough(
                new DecompressionStream("gzip")
            );

        raw = await new Response(stream).arrayBuffer();

    } else {

        // Algunos servidores descomprimen automáticamente
        // mediante Content-Encoding.
        // En ese caso no se puede verificar el hash
        // del GZIP original.

        check(
            !verifyHash,
            "El servidor no entregó el gzip original: " +
            metadata.path
        );

        raw = buffer;
    }

    check(
        raw.byteLength === metadata.uncompressed_bytes,
        "Tamaño descomprimido incorrecto: " +
        metadata.path
    );

    const dv = new DataView(raw);
    const result = Object.create(null);

    let pos = 0;

    for (const f of metadata.fields) {

        const codec = codecs[f.dtype];

        check(
            codec,
            "Tipo binario no admitido: " + f.dtype
        );

        const [w, read] = codec;

        const n = f.shape.reduce(
            (p, x) => p * x,
            1
        );

        check(
            Number.isSafeInteger(n) &&
            n > 0 &&
            f.byte_offset === pos &&
            f.nbytes === n * w &&
            pos + f.nbytes <= raw.byteLength,
            "Layout inválido: " + f.name
        );

        const a = new Float32Array(n);

        for (let i = 0; i < n; i++) {

            const v = dv[read](
                pos + i * w,
                true
            );

            a[i] = v === f.nodata
                ? NaN
                : v * f.scale + f.offset;
        }

        result[f.name] = a;

        pos += f.nbytes;
    }

    check(
        pos === raw.byteLength,
        "Bytes sin descriptor: " + metadata.path
    );

    return result;
}


// ======================================================
// CLASE PRINCIPAL DEL LECTOR METEOROLÓGICO
// ======================================================

export class ForecastReader {

    constructor(
        manifestURL,
        manifest,
        {
            fetcher = globalThis.fetch,
            cacheEntries = 80,
            cacheMaxBytes = 96 * 1024 * 1024,
            verifyHash = true
        } = {}
    ) {

        check(
            manifest.schema_version === 2,
            "Esquema distinto de v2"
        );

        this.url = new URL(manifestURL);

        this.manifest = manifest;
        this.fetcher = fetcher.bind(globalThis);

        this.cacheEntries = Math.max(
            1,
            cacheEntries
        );

        this.verifyHash = verifyHash;

        this.cache = new Map();
        // Memoria estimada de los Float32Array decodificados.
        this.cacheMaxBytes = Math.max(8 * 1024 * 1024, cacheMaxBytes);
        this.cacheSizes = new Map();
        this.pending = new Set();
        this.pinned = new Set();


        // Verificar dimensiones y coordenadas
        // de cada variable meteorológica.

        for (const [name, v] of Object.entries(
            manifest.variables
        )) {

            const g = v.grid;

            check(
                g.shape[0] === g.latitude.length &&
                g.shape[1] === g.longitude.length,
                "Dimensiones incorrectas: " + name
            );

            check(
                g.latitude.every(
                    (x, i) =>
                        Number.isFinite(x) &&
                        (!i || x < g.latitude[i - 1])
                ) &&

                g.longitude.every(
                    (x, i) =>
                        Number.isFinite(x) &&
                        (!i || x > g.longitude[i - 1])
                ),

                "Coordenadas mal ordenadas: " + name
            );
        }
    }


    // ==================================================
    // ABRIR MANIFIESTO
    // ==================================================

    static async open(manifestURL, options = {}) {

        const url = new URL(
            manifestURL,
            globalThis.location?.href
        );

        const fetcher =
            options.fetcher ?? globalThis.fetch.bind(globalThis);

        const r = await fetcher(
            url,
            { cache: "no-cache" }
        );

        check(
            r.ok,
            "No se pudo cargar el manifiesto: " +
            r.status
        );

        return new ForecastReader(
            url,
            await r.json(),
            options
        );
    }


    // ==================================================
    // SELECCIONAR VARIABLE
    // ==================================================

    variable(name) {

        const v = this.manifest.variables[name];

        check(
            v,
            "Variable no disponible: " + name
        );

        return v;
    }


    // ==================================================
    // SELECCIONAR PLAZO DE PRONÓSTICO
    // ==================================================

    lead(variable, lead) {

        const v = this.variable(variable);

        const e = v.leads[String(lead)];

        check(
            e,
            "Plazo no disponible: " +
            variable + "/" + lead
        );

        return e;
    }


    // ==================================================
    // CARGA DE ARCHIVOS Y GESTIÓN DE CACHÉ
    // ==================================================

    // Mantener en memoria las estadísticas de la variable activa.
    setPreferredVariable(variable) {
        this.pinned = new Set(
            Object.values(this.variable(variable).leads).map(e => e.summary.path)
        );
        this.trimCache();
    }

    trimCache() {
        let bytes = [...this.cacheSizes.values()].reduce((a,b)=>a+b,0);
        while (this.cache.size > this.cacheEntries || bytes > this.cacheMaxBytes) {
            const victim = [...this.cache.keys()].find(
                k => !this.pending.has(k) && !this.pinned.has(k)
            );
            if (victim === undefined) break;
            bytes -= this.cacheSizes.get(victim) || 0;
            this.cache.delete(victim);
            this.cacheSizes.delete(victim);
        }
    }

    async chunk(meta) {
        const key = meta.path;
        if (this.cache.has(key)) {
            const p = this.cache.get(key);
            this.cache.delete(key);
            this.cache.set(key, p);
            return p;
        }
        const url = new URL(meta.path, this.url);
        const folder = new URL(".", this.url);
        check(
            url.origin === folder.origin &&
            url.pathname.startsWith(folder.pathname),
            "Ruta de chunk no válida"
        );
        const p = (async () => {
            const r = await this.fetcher(url);
            check(r.ok, "Error cargando " + key + ": " + r.status);
            return decodeChunk(await r.arrayBuffer(), meta, {
                verifyHash: this.verifyHash
            });
        })();
        this.cache.set(key, p);
        this.cacheSizes.set(key, meta.fields.reduce(
            (n,f)=>n+4*f.shape.reduce((a,b)=>a*b,1),0
        ));
        this.pending.add(key);
        this.trimCache();
        try {
            return await p;
        } catch (e) {
            if (this.cache.get(key) === p) {
                this.cache.delete(key);
                this.cacheSizes.delete(key);
                this.pending.delete(key);
            }
            throw e;
        } finally {
            if (this.cache.get(key) === p) {
                this.pending.delete(key);
                this.trimCache();
            }
        }
    }

    // ==================================================
    // CARGAR MAPAS Y ESTADÍSTICAS
    // ==================================================

    summary(variable, lead) {

        return this.chunk(
            this.lead(variable, lead).summary
        );
    }


    // ==================================================
    // CARGAR UN MIEMBRO DEL ENSAMBLE
    // ==================================================

    async member(variable, lead, id) {

        const name =
            "member_" +
            String(id).padStart(2, "0");

        const meta = this.lead(
            variable,
            lead
        ).members.find(

            m => m.fields.some(
                f => f.name === name
            )
        );

        check(
            meta,
            "Miembro no disponible: " + id
        );

        return (
            await this.chunk(meta)
        )[name];
    }


    // ==================================================
    // PROBABILIDAD DE PRECIPITACIÓN
    // ==================================================

    async probability(lead, threshold) {

        const v = this.variable("pr");

        check(
            v.probability.thresholds_mm.includes(
                threshold
            ),
            "Umbral no precalculado"
        );

        const key =
            "prob_ge_" +
            threshold +
            "mm_count";

        const count = (
            await this.summary("pr", lead)
        )[key];

        check(
            count,
            "No se encontró el campo " + key
        );

        return Float32Array.from(

            count,

            n => Number.isFinite(n)

                ? n * 100 /
                    v.probability.denominator

                : NaN
        );
    }


    // ==================================================
    // ENCONTRAR EL PUNTO DE GRILLA MÁS CERCANO
    // ==================================================

    nearestCell(
        variable,
        latitude,
        longitude
    ) {

        const g = this.variable(variable).grid;

        const ys = g.latitude;
        const xs = g.longitude;


        // Límites considerando los bordes
        // de las celdas de la grilla.

        const minY =
            ys.at(-1) -
            (ys.at(-2) - ys.at(-1)) / 2;

        const maxY =
            ys[0] +
            (ys[0] - ys[1]) / 2;

        const minX =
            xs[0] -
            (xs[1] - xs[0]) / 2;

        const maxX =
            xs.at(-1) +
            (xs.at(-1) - xs.at(-2)) / 2;


        // Verificar que las coordenadas
        // se encuentren dentro del dominio.

        if (

            !Number.isFinite(latitude) ||
            !Number.isFinite(longitude) ||

            latitude < minY ||
            latitude > maxY ||

            longitude < minX ||
            longitude > maxX

        ) {

            return null;
        }


        // Buscar la celda más cercana

        const nearest = (a, x) => a.reduce(

            (best, v, i) =>

                Math.abs(v - x) <
                Math.abs(a[best] - x)

                    ? i
                    : best,

            0
        );

        const y = nearest(ys, latitude);
        const x = nearest(xs, longitude);

        return {

            row: y,

            col: x,

            index: y * xs.length + x,

            latitude: ys[y],

            longitude: xs[x]
        };
    }


    // ==================================================
    // EXTRAER SERIE TEMPORAL PARA METEOGRAMAS
    // ==================================================

    async pointSeries(

        variable,

        latitude,

        longitude,

        field = "diffusion_median"

    ) {

        const cell = this.nearestCell(
            variable,
            latitude,
            longitude
        );

        if (!cell) {

            return null;
        }

        const v = this.variable(variable);

        const series = [];


        // Recorrer los plazos disponibles

        const leads = Object.keys(v.leads)
            .map(Number)
            .sort((a, b) => a - b);


        for (const lead of leads) {

            const e = this.lead(
                variable,
                lead
            );

            const summary = await this.summary(
                variable,
                lead
            );

            check(
                summary[field],
                "Campo no disponible: " + field
            );

            const val =
                summary[field][cell.index];


            series.push({

                lead,

                value: Number.isFinite(val)
                    ? val
                    : null,

                date:
                    e.valid_date_local ??
                    e.valid_time_netcdf,

                time_bounds:
                    e.time_bounds_netcdf ??
                    null
            });
        }


        return {

            cell,

            series
        };
    }


    // ==================================================
    // LIMPIAR MEMORIA CACHÉ
    // ==================================================

    clearCache() {

        this.cache.clear();
        this.cacheSizes.clear();
        this.pending.clear();
        this.pinned.clear();
    }
}