"""Download real public datasets for the AOI: USGS 3DEP DEM, USGS NHD flowlines, Census TIGER roads, USGS PAD-US."""
import math
import time

import numpy as np
import rasterio
import requests
from rasterio.merge import merge
from rasterio.warp import Resampling, reproject
from shapely.geometry import LinearRing, LineString, MultiLineString, MultiPolygon, Polygon

UA = {"User-Agent": "elk-terrain-score-engine/1.0"}


class SourceError(Exception):
    pass


# ---------------------------------------------------------------- DEM (USGS 3DEP)
def dem_tiles(bounds_wgs):
    """3DEP staged-product tile names (1x1 degree, named by NW corner) covering a lon/lat bbox."""
    w, s, e, n = bounds_wgs
    tiles = []
    for lat in range(math.floor(s) + 1, math.floor(n - 1e-9) + 2):
        for lon in range(math.floor(w), math.floor(e - 1e-9) + 1):
            tiles.append(f"{'n' if lat >= 0 else 's'}{abs(lat):02d}{'w' if lon < 0 else 'e'}{abs(lon):03d}")
    return tiles


def load_dem(cfg, bounds_wgs, dst_crs, dst_bounds, log):
    """Read only the needed window of each cloud-optimised 3DEP tile, mosaic, and warp to a UTM grid."""
    res = cfg["dem_resolution_m"]
    env = dict(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif", GDAL_HTTP_MAX_RETRY="3", GDAL_HTTP_RETRY_DELAY="2")
    tiles = dem_tiles(bounds_wgs)
    last_err = None
    for product in cfg["dem_products"]:
        urls = [cfg["dem_url_template"].format(product=product, tile=t) for t in tiles]
        try:
            with rasterio.Env(**env):
                srcs = [rasterio.open("/vsicurl/" + u) for u in urls]
                try:
                    mosaic, transform = merge(srcs, bounds=bounds_wgs, nodata=np.nan, dtype="float32")
                    src_crs = srcs[0].crs
                finally:
                    for s in srcs:
                        s.close()
        except Exception as e:  # missing tile or network failure -> try the next product
            last_err = e
            log.warn(f"3DEP product {product} unavailable for tiles {tiles}: {e}")
            continue
        x0, y0, x1, y1 = dst_bounds
        x0, y0 = math.floor(x0 / res) * res, math.floor(y0 / res) * res
        x1, y1 = math.ceil(x1 / res) * res, math.ceil(y1 / res) * res
        width, height = int(round((x1 - x0) / res)), int(round((y1 - y0) / res))
        dst_transform = rasterio.transform.from_origin(x0, y1, res, res)
        dem = np.full((height, width), np.nan, dtype="float32")
        reproject(mosaic[0], dem, src_transform=transform, src_crs=src_crs, src_nodata=np.nan,
                  dst_transform=dst_transform, dst_crs=dst_crs, dst_nodata=np.nan, resampling=Resampling.bilinear)
        dem[(dem < -500) | (dem > 9000)] = np.nan
        name = {"13": "USGS 3DEP 1/3 arc-second (~10 m) DEM", "1": "USGS 3DEP 1 arc-second (~30 m) DEM"}.get(product, product)
        return dem, dst_transform, {"name": name, "product": product, "tiles": tiles, "urls": urls, "source_crs": str(src_crs),
                                     "source_res_deg": None, "grid_res_m": res, "shape": dem.shape}
    raise SourceError(f"No 3DEP DEM could be read for tiles {tiles}: {last_err}")


# ---------------------------------------------------------------- ArcGIS REST feature services
def _esri_to_shape(g):
    if not g:
        return None
    if "paths" in g:
        lines = [LineString(p) for p in g["paths"] if len(p) >= 2]
        return lines[0] if len(lines) == 1 else MultiLineString(lines) if lines else None
    if "rings" in g:
        outers, holes = [], []
        for r in g["rings"]:
            if len(r) < 4:
                continue
            p = Polygon(r)
            (holes if LinearRing(r).is_ccw else outers).append(p)  # Esri: outer rings clockwise, holes counter-clockwise
        polys = [Polygon(o.exterior, [h.exterior for h in holes if o.contains(h.representative_point())]) for o in outers]
        polys = [p.buffer(0) if not p.is_valid else p for p in polys]
        return polys[0] if len(polys) == 1 else MultiPolygon([q for p in polys for q in (p.geoms if p.geom_type == "MultiPolygon" else [p])]) if polys else None
    if "x" in g:
        from shapely.geometry import Point
        return Point(g["x"], g["y"])
    return None


def layer_info(url, cfg):
    try:
        r = requests.get(url, params={"f": "json"}, timeout=cfg["sources"]["timeout_s"], headers=UA)
        j = r.json()
        return {"name": j.get("name"), "type": j.get("geometryType"), "version": j.get("currentVersion"),
                "copyright": (j.get("copyrightText") or "").strip()[:200], "max_record_count": j.get("maxRecordCount")}
    except Exception as e:
        return {"name": None, "error": str(e)}


def arcgis_features(url, bounds_wgs, cfg, where="1=1", out_fields="*", log=None):
    """All features intersecting the bbox, paged. Returns (list of (shapely geom in WGS84, attrs), layer info)."""
    sc = cfg["sources"]
    w, s, e, n = bounds_wgs
    base = {"where": where, "geometry": f"{w},{s},{e},{n}", "geometryType": "esriGeometryEnvelope", "inSR": 4326, "outSR": 4326,
            "spatialRel": "esriSpatialRelIntersects", "outFields": out_fields, "returnGeometry": "true", "f": "json",
            "resultRecordCount": sc["page_size"], "maxAllowableOffset": sc["max_allowable_offset_deg"]}
    out, offset = [], 0
    for page in range(sc["max_pages"]):
        params = dict(base, resultOffset=offset)
        for attempt in range(sc["retries"]):
            try:
                r = requests.get(url + "/query", params=params, timeout=sc["timeout_s"], headers=UA)
                r.raise_for_status()
                j = r.json()
                if "error" in j:
                    raise SourceError(j["error"].get("message", "service error"))
                break
            except Exception as ex:
                if attempt == sc["retries"] - 1:
                    raise SourceError(f"{url}: {ex}")
                if log:
                    log.warn(f"retrying {url} page {page} after: {ex}")
                time.sleep(2 * (attempt + 1))
        feats = j.get("features", [])
        for f in feats:
            g = _esri_to_shape(f.get("geometry"))
            if g is not None and not g.is_empty:
                out.append((g, f.get("attributes") or {}))
        offset += len(feats)
        if not j.get("exceededTransferLimit") or not feats:
            break
    else:
        if log:
            log.warn(f"{url}: stopped after {sc['max_pages']} pages; results may be incomplete")
    return out, layer_info(url, cfg)


def attr(a, k):
    if k in a:
        return a[k]
    lk = k.lower()
    for x, v in a.items():
        if x.lower() == lk:
            return v
    return None
