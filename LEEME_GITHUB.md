# CorrDiff Perú — visor web v2

## Contenido
La interfaz usa HTML, CSS y JavaScript modular, sin compilación ni dependencias externas.
`index.html` abre el pronóstico real; `metodologia.html` preserva la explicación previa,
cuya animación es ilustrativa. El lector valida SHA-256 y descomprime GZIP en el navegador.

## Instalación en el repositorio existente
1. Clonar https://github.com/MigAlvaro/visor-difusion con GitHub Desktop.
2. Copiar el contenido de este paquete dentro de la carpeta clonada, reemplazando `index.html` cuando se solicite. Conservar `img/`, `README.md` y `LICENSE` originales.
3. Si se descargó solo el código, copiar los tres elementos de la carpeta visor_datos_v2 (`manifest.json`, `pr/` y `tmax/`) a `data/2026122400/`.
4. Comprobar que `data/2026122400/manifest.json` existe. No subir RAR ni NetCDF, ni anidar otra carpeta.
5. En GitHub Desktop escribir un mensaje de commit, seleccionar Commit to main y después Push origin.
6. Mantener Settings > Pages > Deploy from a branch > main > /(root).

## Prueba local
En una terminal abierta dentro de la carpeta del repositorio, ejecutar:
```bash
python -m http.server 8000
```
Abrir http://localhost:8000. No abrir el HTML con doble clic (file://).

## Actualizaciones
El catálogo `data/runs.json` enumera las corridas, en orden de más reciente a más antigua.
Cada nueva corrida debe tener su manifiesto y las carpetas pr/tmax en data/YYYYMMDDHH/.
Las fechas de PP se muestran como intervalos NetCDF; Tmax usa valid_date_local.
El mapa dibuja las grillas georreferenciadas en Canvas, sin límites administrativos ni
un mapa base externo. No se pretende sustituir productos oficiales.

## Notas
El paquete validado de la corrida 2026122400 contiene 151 binarios.
Percentiles de PP y Tmax se conservan desde las estadísticas originales.
No se cambian las resoluciones ni las unidades del producto. No se publican credenciales.
