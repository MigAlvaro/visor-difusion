#!/usr/bin/env python3
"""SRTM lat/lon -> relieve RGBA WebP + metadatos geográficos para CorrDiff Perú.

Uso (Windows): python scripts/preparar_relieve.py "C:/Users/angel/Downloads/dem/SRTM_1000m_recortado.nc" --out geo
Requiere numpy, Pillow con WebP y xarray+netCDF4, o GDAL (bindings Python).
No modifica el NetCDF ni publica las elevaciones; crea una capa de sombreado visual.
"""
import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image, features


def read_dem(path, variable):
    try:
        import xarray as xr
    except ImportError:
        xr = None

    if xr is not None:
        with xr.open_dataset(path, mask_and_scale=True) as ds:
            da = ds[variable].squeeze(drop=True)
            lat = next((k for k in ("lat", "latitude") if k in da.dims), None)
            lon = next((k for k in ("lon", "longitude") if k in da.dims), None)
            if not lat or not lon or da.ndim != 2:
                raise ValueError("Se requiere una matriz regular de latitud-longitud.")
            da = da.sortby(lat, ascending=False).sortby(lon).transpose(lat, lon)
            y, x = np.asarray(da[lat], float), np.asarray(da[lon], float)
            z = np.asarray(da.values, dtype=np.float32)
            mapping = da.attrs.get("grid_mapping", da.encoding.get("grid_mapping", "crs"))
            if mapping in ds:
                attr = ds[mapping].attrs
                if attr.get("grid_mapping_name", "latitude_longitude") != "latitude_longitude":
                    raise ValueError("El DEM no está en coordenadas geográficas WGS84.")
            if str(da[lat].attrs.get("units", "degrees_north")).lower() not in ("degrees_north", "degree_north", "degrees_n", "degree_n", "degrees", "degree"):
                raise ValueError("Latitud en unidades no compatibles.")
            if str(da[lon].attrs.get("units", "degrees_east")).lower() not in ("degrees_east", "degree_east", "degrees_e", "degree_e", "degrees", "degree"):
                raise ValueError("Longitud en unidades no compatibles.")
    else:
        from osgeo import gdal, osr

        gdal.UseExceptions()
        ds = gdal.Open(str(path))
        if ds.RasterCount != 1 or ds.GetRasterBand(1).GetMetadataItem("NETCDF_VARNAME") not in (None, variable):
            ds = gdal.Open(f'NETCDF:"{path}":{variable}')
        srs = ds.GetSpatialRef()
        if not srs or not srs.IsGeographic() or srs.GetAuthorityCode(None) != "4326":
            raise ValueError("El DEM debe estar en EPSG:4326.")
        west, dx, rx, north, ry, dy = ds.GetGeoTransform()
        if rx != 0 or ry != 0 or dx <= 0 or dy >= 0:
            raise ValueError("El raster debe orientarse norte-arriba.")
        band = ds.GetRasterBand(1)
        z = band.ReadAsArray().astype(np.float32)
        nodata = band.GetNoDataValue()
        if nodata is not None:
            z[z == nodata] = np.nan
        scale = band.GetScale()
        offset = band.GetOffset()
        z = z * (scale if scale is not None else 1) + (offset if offset is not None else 0)
        x = west + (np.arange(ds.RasterXSize) + .5) * dx
        y = north + (np.arange(ds.RasterYSize) + .5) * dy
        ds = None

    if min(z.shape) < 3 or not np.isfinite(z).any():
        raise ValueError("DEM vacío o demasiado pequeño.")
    dx, dy = float(np.median(np.diff(x))), float(-np.median(np.diff(y)))
    if not (dx > 0 and dy > 0 and np.allclose(np.diff(x), dx, rtol=1e-5, atol=1e-9) and
            np.allclose(np.diff(y), -dy, rtol=1e-5, atol=1e-9)):
        raise ValueError("La malla del DEM no es regular.")
    if np.max(np.abs(x)) > 180 or np.max(np.abs(y)) > 90:
        raise ValueError("Coordenadas fuera de WGS84.")
    return z, x, y, dx, dy


def hillshade_rgba(z, y, dx, dy, exaggeration):
    # Gradientes en metros: la distancia longitudinal varía con la latitud.
    valid = np.isfinite(z)
    east_m = dx * 111319.49 * np.cos(np.deg2rad(y))[:, None]
    south_m = dy * 110574.0
    gy = np.gradient(z, axis=0) / south_m * exaggeration
    gx = np.gradient(z, axis=1) / east_m * exaggeration
    length = np.sqrt(1.0 + gx * gx + gy * gy)
    altitude = np.deg2rad(42.0)
    base = np.sin(altitude)
    shade = np.zeros(z.shape, dtype=np.float32)
    for angle, weight in [(315.0, .82), (45.0, .18)]:
        az = np.deg2rad(angle)
        # Normal hacia el este/norte/arriba: (-gx, +gy, 1).
        incident = (-gx * np.sin(az) * np.cos(altitude) +
                    gy * np.cos(az) * np.cos(altitude) + base) / length
        shade += weight * np.clip(incident, 0, 1)
    delta = shade - base
    # Una superficie plana resulta transparente. Sombras negras y luces blancas
    # moduladas por alpha: deja visible la paleta meteorológica original.
    signal = np.where(delta < 0, -delta / base * .66, delta / (1 - base) * .47)
    signal = np.where(valid & np.isfinite(signal), np.clip(signal, 0, .78), 0)
    alpha = np.round(signal * 255 / 6) * 6  # cuantización solo de la iluminación
    alpha = np.clip(alpha, 0, 255).astype(np.uint8)
    light = np.where((delta > 0) & (alpha > 0), 255, 0).astype(np.uint8)
    rgba = np.empty((*z.shape, 4), dtype=np.uint8)
    rgba[:, :, :3] = light[:, :, None]
    rgba[:, :, 3] = alpha
    return rgba


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dem", type=Path)
    parser.add_argument("--out", type=Path, default=Path("geo"))
    parser.add_argument("--variable", default="Band1")
    parser.add_argument("--exaggeration", type=float, default=2.1)
    args = parser.parse_args()
    if not features.check("webp"):
        raise RuntimeError("Pillow no tiene soporte WebP.")
    if not 0.1 <= args.exaggeration <= 6:
        raise ValueError("--exaggeration debe estar entre 0.1 y 6.")
    z, x, y, dx, dy = read_dem(args.dem, args.variable)
    rgba = hillshade_rgba(z, y, dx, dy, args.exaggeration)
    args.out.mkdir(exist_ok=True, parents=True)
    image = args.out / "relieve_1km.webp"
    Image.fromarray(rgba, "RGBA").save(image, format="WEBP", lossless=True, method=6)
    with Image.open(image) as check:
        if check.size != (len(x), len(y)):
            raise RuntimeError("Dimensiones incorrectas en WebP.")
        # La cuantización está limitada al sombreado, no a los valores DEM.
        if not np.array_equal(np.asarray(check.convert("RGBA"))[:, :, 3], rgba[:, :, 3]):
            raise RuntimeError("Error de transparencia WebP.")
    info = {
        "schema_version": 1,
        "source": args.dem.name,
        "crs": "EPSG:4326",
        "image": image.name,
        "width": int(len(x)),
        "height": int(len(y)),
        "west": float(x[0] - dx / 2),
        "east": float(x[-1] + dx / 2),
        "north": float(y[0] + dy / 2),
        "south": float(y[-1] - dy / 2),
        "pixel_deg": [dx, dy],
        "nominal_resolution_m": 1000,
        "elevation_min_m": float(np.nanmin(z)),
        "elevation_max_m": float(np.nanmax(z)),
        "valid_cells": int(np.isfinite(z).sum()),
        "image_bytes": image.stat().st_size,
        "visual_exaggeration": args.exaggeration,
        "note": "Relieve de sombreado; no modifica valores ni resolución del pronóstico.",
    }
    (args.out / "relieve_1km.json").write_text(json.dumps(info, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(info, ensure_ascii=False, indent=2))
    print(f"NetCDF: {args.dem.stat().st_size / 1048576:.2f} MiB; WebP: {image.stat().st_size / 1048576:.2f} MiB")


if __name__ == "__main__":
    main()
