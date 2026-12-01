#!/usr/bin/env python3
"""Elk Terrain Score Engine V1.

  python main.py --lat 46.02973 --lon -113.16674 --radius_miles 8
  python main.py --aoi ./input/aoi.geojson
"""
import argparse
import csv
import json
import math
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import geopandas as gpd
import numpy as np
from pyproj import Transformer
from rasterio.warp import transform_bounds
from scipy import ndimage
from shapely import STRtree
import shapely

from elk_engine import aoi as aoi_mod
from elk_engine import candidates as cand
from elk_engine import scoring, sources, terrain

HERE = Path(__file__).resolve().parent
FIELDS = ["id", "rank", "centroid_lat", "centroid_lon", "area_acres", "total_score_0_100",
          "subscore_aspect_0_20", "subscore_slope_0_15", "subscore_water_0_10", "subscore_road_0_20",
          "subscore_bench_0_15", "subscore_valley_0_10", "mean_slope_deg", "mean_aspect_deg", "mean_northness_0_1",
          "dist_to_water_m", "dist_to_road_m", "tpi_small", "tpi_large", "valley_bottom_flag", "bench_proxy_flag",
          "bench_upsteep_flag", "bench_downsteep_flag", "mean_elev_m", "land_unit", "land_manager"]


class Log:
    def __init__(self):
        self.t0 = time.time()
        self.steps, self.warnings, self.sources, self.missing = [], [], [], []

    def step(self, name, value, note=""):
        self.steps.append((name, value, note))
        print(f"  {name}: {value:,}" if isinstance(value, (int, np.integer)) else f"  {name}: {value}", note, flush=True)

    def warn(self, msg):
        self.warnings.append(msg)
        print("  WARNING:", msg, flush=True)


def r(v, nd=2):
    return None if v is None or (isinstance(v, float) and (math.isnan(v) or math.isinf(v))) else round(float(v), nd)


def write_diagnostics(path, args, cfg, aoi, log, extra):
    L = ["# Elk Terrain Score Engine V1 — diagnostics", "",
         f"Run: {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')} · runtime {time.time() - log.t0:,.1f} s", "",
         "## AOI", "", f"- {aoi.description if aoi else 'not built'}",
         f"- Command: `python main.py {' '.join(sys.argv[1:])}`"]
    if aoi:
        L += [f"- Projected CRS: {aoi.crs.name} (EPSG:{aoi.crs.to_epsg()}); all distances and areas are computed in this CRS",
              f"- AOI area: {aoi.geom_utm.area / cand.ACRE_M2:,.0f} acres"]
    L += ["", "## Data sources", ""]
    for s in log.sources:
        L.append(f"- **{s['role']}**: {s['name']}" + (f" — layer “{s['layer']}”" if s.get("layer") else "") +
                 (f", ArcGIS server version {s['version']}" if s.get("version") else "") + (f" — {s['detail']}" if s.get("detail") else ""))
        for u in s.get("urls", []):
            L.append(f"  - {u}")
    if log.missing:
        L += ["", "## Missing layers", ""] + [f"- {m}" for m in log.missing]
    L += ["", "## Counts after each step", "", "| Step | Count | Note |", "|---|---:|---|"]
    for name, v, note in log.steps:
        L.append(f"| {name} | {v:,} | {note} |" if isinstance(v, (int, np.integer)) else f"| {name} | {v} | {note} |")
    L += ["", "## Method notes", "",
          "- **DEM**: 3DEP cloud-optimised GeoTIFF tiles read by window (GDAL /vsicurl/), mosaicked in NAD83 and warped with bilinear resampling "
          f"to a {cfg['dem_resolution_m']} m UTM grid padded by the TPI-large radius + bench neighbourhood, so edge statistics are complete.",
          "- **Slope/aspect**: Horn (1981) 3×3 finite differences on the UTM grid. Aspect is the compass direction the slope faces, "
          f"corrected from grid north to true north ({extra.get('north_offset', 0):+.2f}° at the AOI centre). Northness = (cos(aspect)+1)/2.",
          f"- **TPI**: elevation minus the mean elevation of all valid cells within a circular moving window (disk) of radius "
          f"{cfg['tpi_small_radius_m']} m (small) and {cfg['tpi_large_radius_m']} m (large), centre cell included; computed by NaN-aware FFT convolution.",
          "- **Public land**: PAD-US Fee polygons with Mang_Type in " + ", ".join(cfg["public_land"]["manager_types"]) +
          " and Pub_Access in " + ", ".join(cfg["public_land"]["public_access_allowed"]) + ". Easements and private land are excluded.",
          f"- **Roads**: TIGERweb primary, secondary and local roads (all MTFCC classes, including 4WD routes). Road exclusion uses a rasterised "
          f"distance (≥ {cfg['road_exclusion_min_m']} m from any road cell); dist_to_road_m is the exact vector distance from polygon edge to the nearest road.",
          "- **Water**: NHD flowlines where " + cfg["sources"]["nhd_flowlines_where"] + " (streams/rivers, artificial paths, canals/ditches, connectors). "
          "dist_to_water_m is the exact vector distance from polygon edge to the nearest flowline.",
          f"- **Vector clipping**: roads, flowlines and public land are clipped to the AOI buffered by {extra.get('vector_buffer_m', 0):,} m, so distances near the AOI edge "
          "see features just outside it. Candidate polygons themselves are clipped to the AOI.",
          f"- **Candidates**: hard mask (public ∧ {cfg['slope_hard_min_deg']}–{cfg['slope_hard_max_deg']}° ∧ ≥{cfg['road_exclusion_min_m']} m from roads) ∧ "
          f"{cfg['slope_candidate_min_deg']}–{cfg['slope_candidate_max_deg']}° ∧ northness ≥ {cfg['northness_candidate_min']}; morphological opening of "
          f"{cfg['clean_open_px']} px removes 1-cell slivers; regions are split on a {cfg['segment_grid_m']} m grid (set segment_grid_m to 0 to keep whole regions) "
          f"and pieces under {cfg['min_area_acres']} acres dropped.",
          f"- **Bench proxy (directional ring approximation)**: ring = cells within {cfg['bench_neighborhood_m']} m outside the polygon. Ring cells higher than the "
          f"polygon's mean elevation are its upslope side, lower cells its downslope side. bench_upsteep_flag = ≥{cfg['bench_min_steep_cells']} upslope ring cells with slope ≥ "
          f"{cfg['bench_adjacent_up_slope_min_deg']}°; bench_downsteep_flag likewise with ≥ {cfg['bench_adjacent_down_slope_min_deg']}°. This uses elevation rather than "
          "flow direction to tell up from down, and the minimum cell count guards against single noisy cells.",
          f"- **Valley bottom**: tpi_large ≤ −{cfg['valley_tpi_large_abs']} m and mean slope ≤ {cfg['valley_slope_max_deg']}°.",
          "- **Score maximum**: the six subscores sum to at most 90 (20+15+10+20+15+10); the cap of 100 never binds with default bands."]
    if log.warnings:
        L += ["", "## Warnings", ""] + [f"- {w}" for w in log.warnings]
    Path(path).write_text("\n".join(L) + "\n")


def main():
    ap = argparse.ArgumentParser(description="Elk Terrain Score Engine V1")
    ap.add_argument("--lat", type=float)
    ap.add_argument("--lon", type=float)
    ap.add_argument("--radius_miles", type=float)
    ap.add_argument("--aoi", help="AOI polygon GeoJSON")
    ap.add_argument("--config", default=str(HERE / "config" / "config.json"))
    ap.add_argument("--out", default="output")
    args = ap.parse_args()
    if not args.aoi and None in (args.lat, args.lon, args.radius_miles):
        ap.error("give --lat, --lon and --radius_miles, or --aoi")
    cfg = json.loads(Path(args.config).read_text())
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    log, extra = Log(), {}
    diag = out / "diagnostics.md"

    print("1. AOI", flush=True)
    a = aoi_mod.from_file(args.aoi) if args.aoi else aoi_mod.from_center(args.lat, args.lon, args.radius_miles)
    log.step("AOI", a.description)
    res = cfg["dem_resolution_m"]
    pad = cfg["tpi_large_radius_m"] + cfg["bench_neighborhood_m"] + 4 * res
    x0, y0, x1, y1 = a.geom_utm.bounds
    grid_bounds = (x0 - pad, y0 - pad, x1 + pad, y1 + pad)
    dem_wgs = transform_bounds(a.crs, 4326, *grid_bounds, densify_pts=21)
    dem_wgs = (dem_wgs[0] - 0.002, dem_wgs[1] - 0.002, dem_wgs[2] + 0.002, dem_wgs[3] + 0.002)
    vbuf = max(b["min"] for b in cfg["scores"]["road_bands"] if b["min"] < 1e9)
    vbuf = int(math.ceil(max(vbuf, cfg["road_exclusion_min_m"], 1000)))
    extra["vector_buffer_m"] = vbuf
    clip_utm = a.geom_utm.buffer(vbuf)
    vec_wgs = transform_bounds(a.crs, 4326, *clip_utm.bounds, densify_pts=21)

    print("2. Data", flush=True)
    to_utm = Transformer.from_crs(4326, a.crs, always_xy=True).transform
    try:
        dem, transform, dinfo = sources.load_dem(cfg, dem_wgs, a.crs, grid_bounds, log)
        log.sources.append({"role": "DEM", "name": dinfo["name"], "detail": f"tiles {', '.join(dinfo['tiles'])}; warped to {res} m",
                            "urls": dinfo["urls"]})
        log.step("DEM grid (rows × cols)", f"{dem.shape[0]:,} × {dem.shape[1]:,}", f"{np.isfinite(dem).mean() * 100:.1f}% valid")
    except Exception as e:
        log.missing.append(f"DEM (USGS 3DEP): {e}")
        dem = None

    def fetch(role, urls, where="1=1", fields="*"):
        items = []
        for u in urls:
            try:
                feats, info = sources.arcgis_features(u, vec_wgs, cfg, where=where, out_fields=fields, log=log)
                items += feats
                log.sources.append({"role": role, "name": u.split("/services/")[1].split("/MapServer")[0], "layer": info.get("name"),
                                    "version": info.get("version"), "detail": f"{len(feats):,} features; where {where}", "urls": [u]})
            except Exception as e:
                log.missing.append(f"{role} — {u}: {e}")
                return None
        geoms = []
        for g, at in items:
            gu = shapely.transform(g, lambda x, y: to_utm(x, y), interleaved=False)
            if not gu.is_valid:
                gu = gu.buffer(0)
            gi = gu.intersection(clip_utm)
            if not gi.is_empty:
                geoms.append((gi, at))
        log.step(f"{role} features after clip", len(geoms))
        return geoms

    sc = cfg["sources"]
    water = fetch("Water (NHD flowlines)", [sc["nhd_flowlines_url"]], where=sc["nhd_flowlines_where"], fields="ftype,gnis_name")
    roads = fetch("Roads (Census TIGERweb)", sc["tiger_roads_urls"], fields="MTFCC,NAME")
    pl = cfg["public_land"]
    where_pub = "Mang_Type IN (%s) AND Pub_Access IN (%s)" % (",".join(f"'{t}'" for t in pl["manager_types"]), ",".join(f"'{t}'" for t in pl["public_access_allowed"]))
    public = fetch("Public land (USGS PAD-US 4.1 Fee)", [sc["padus_url"]], where=where_pub, fields="Unit_Nm,Mang_Name,Mang_Type,Pub_Access,Des_Tp")

    if dem is None or water is None or roads is None or public is None:
        log.warn("Required layer(s) missing; no candidates produced. See 'Missing layers'.")
        write_diagnostics(diag, args, cfg, a, log, extra)
        print(f"FAILED: missing data. See {diag}", flush=True)
        return 2

    print("3. Terrain", flush=True)
    c = a.geom_wgs.centroid
    extra["north_offset"] = terrain.grid_north_offset_deg(a.crs, c.x, c.y)
    slope, aspect = terrain.slope_aspect(dem, res, extra["north_offset"])
    north = terrain.northness(aspect)
    tpi_s = terrain.tpi(dem, res, cfg["tpi_small_radius_m"])
    tpi_l = terrain.tpi(dem, res, cfg["tpi_large_radius_m"])

    print("4. Masks and candidates", flush=True)
    shp_ = dem.shape
    in_aoi = cand.rasterize([a.geom_utm], shp_, transform) & np.isfinite(dem)
    pub = cand.rasterize([g for g, _ in public], shp_, transform)
    road_dist = cand.distance_raster(cand.rasterize([g for g, _ in roads], shp_, transform, all_touched=True), res)
    log.step("cells in AOI", int(in_aoi.sum()))
    m = in_aoi & pub
    log.step("… on public land", int(m.sum()))
    m &= (slope >= cfg["slope_hard_min_deg"]) & (slope <= cfg["slope_hard_max_deg"])
    log.step(f"… slope {cfg['slope_hard_min_deg']}–{cfg['slope_hard_max_deg']}°", int(m.sum()))
    m &= road_dist >= cfg["road_exclusion_min_m"]
    log.step(f"… ≥ {cfg['road_exclusion_min_m']} m from roads (hard mask)", int(m.sum()))
    cm = m & (slope >= cfg["slope_candidate_min_deg"]) & (slope <= cfg["slope_candidate_max_deg"]) & (north >= cfg["northness_candidate_min"])
    log.step(f"candidate cells (slope {cfg['slope_candidate_min_deg']}–{cfg['slope_candidate_max_deg']}°, northness ≥ {cfg['northness_candidate_min']})", int(cm.sum()))
    if cfg.get("clean_open_px"):
        cm = ndimage.binary_opening(cm, structure=np.ones((3, 3), bool), iterations=int(cfg["clean_open_px"]))
        log.step("after sliver cleanup (opening)", int(cm.sum()))

    lab, n = cand.segment(cm, res, cfg["segment_grid_m"], cfg["connectivity"])
    log.step("polygons before area filter", n)
    counts = np.bincount(lab.ravel(), minlength=n + 1)
    keep = counts * res * res >= cfg["min_area_acres"] * cand.ACRE_M2
    keep[0] = False
    remap = np.zeros(n + 1, dtype="int32")
    remap[np.nonzero(keep)[0]] = np.arange(1, keep.sum() + 1)
    lab, n = remap[lab], int(keep.sum())
    log.step(f"polygons ≥ {cfg['min_area_acres']} acres", n)
    if n == 0:
        log.warn("No candidate polygons survived the filters.")
        write_diagnostics(diag, args, cfg, a, log, extra)
        gpd.GeoDataFrame(columns=FIELDS, geometry=[], crs=4326).to_file(out / "candidates.geojson", driver="GeoJSON")
        (out / "candidates.csv").write_text(",".join(FIELDS) + "\n")
        return 0

    print(f"5. Measures for {n:,} polygons", flush=True)
    polys = cand.polygons_from_labels(lab, transform)
    rad = np.radians(aspect)
    means = cand.labeled_means(lab, n, {"slope": slope, "north": north, "tpi_s": tpi_s, "tpi_l": tpi_l, "elev": dem,
                                        "sin": np.sin(rad), "cos": np.cos(rad)})
    asp = (np.degrees(np.arctan2(means["sin"], means["cos"])) + 360) % 360
    dw = cand.min_distance(polys, [g for g, _ in water])
    dr = cand.min_distance(polys, [g for g, _ in roads])
    up, dn = cand.bench_flags(lab, n, dem, slope, means["elev"], res, cfg)
    pub_geoms = [g for g, _ in public]
    pub_tree = STRtree(pub_geoms)
    to_wgs = Transformer.from_crs(a.crs, 4326, always_xy=True)

    rows = []
    for i in range(1, n + 1):
        g = polys[i]
        k = i - 1
        valley = int(means["tpi_l"][k] <= -cfg["valley_tpi_large_abs"] and means["slope"][k] <= cfg["valley_slope_max_deg"])
        bench = int(means["slope"][k] <= cfg["bench_mean_slope_max_deg"] and up[k] == 1 and dn[k] == 1 and valley == 0)
        cen = g.centroid
        lon, lat = to_wgs.transform(cen.x, cen.y)
        hit = pub_tree.query(g.representative_point(), predicate="within")
        at = public[int(hit[0])][1] if len(hit) else {}
        meas = {"id": i, "centroid_lat": round(lat, 6), "centroid_lon": round(lon, 6), "area_acres": round(g.area / cand.ACRE_M2, 2),
                "mean_slope_deg": r(means["slope"][k]), "mean_aspect_deg": r(asp[k], 1), "mean_northness_0_1": r(means["north"][k], 3),
                "dist_to_water_m": r(dw[i], 1), "dist_to_road_m": r(dr[i], 1), "tpi_small": r(means["tpi_s"][k]), "tpi_large": r(means["tpi_l"][k]),
                "valley_bottom_flag": valley, "bench_proxy_flag": bench, "bench_upsteep_flag": int(up[k]), "bench_downsteep_flag": int(dn[k]),
                "mean_elev_m": r(means["elev"][k], 1), "land_unit": sources.attr(at, "Unit_Nm") or "", "land_manager": sources.attr(at, "Mang_Name") or ""}
        meas.update(scoring.subscores({**meas, "dist_to_water_m": dw[i], "dist_to_road_m": dr[i],
                                       "mean_aspect_deg": asp[k], "mean_slope_deg": means["slope"][k], "tpi_large": means["tpi_l"][k]}, cfg))
        rows.append((meas, g))

    rows.sort(key=lambda t: (-t[0]["total_score_0_100"], t[0]["id"]))
    for rank, (mm, _) in enumerate(rows, start=1):
        mm["rank"] = rank
    log.step("valley-bottom polygons", sum(mm["valley_bottom_flag"] for mm, _ in rows))
    log.step("bench-proxy polygons", sum(mm["bench_proxy_flag"] for mm, _ in rows))
    log.step("top score", rows[0][0]["total_score_0_100"])

    print("6. Outputs", flush=True)
    gdf = gpd.GeoDataFrame([{f: mm[f] for f in FIELDS} for mm, _ in rows], geometry=[g for _, g in rows], crs=a.crs).to_crs(4326)
    gdf["geometry"] = gdf.geometry.make_valid()
    n_bad = int((~gdf.geometry.is_valid).sum())
    log.step("invalid geometries after repair", n_bad)
    gj = out / "candidates.geojson"
    gj.unlink(missing_ok=True)
    gdf.to_file(gj, driver="GeoJSON", COORDINATE_PRECISION=6)
    with open(out / "candidates.csv", "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=FIELDS)
        w.writeheader()
        for mm, _ in rows:
            w.writerow({f: ("" if mm[f] is None else mm[f]) for f in FIELDS})
    write_diagnostics(diag, args, cfg, a, log, extra)
    print(f"Done: {n:,} candidates → {out}/candidates.geojson, candidates.csv, diagnostics.md ({time.time() - log.t0:,.0f} s)", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
