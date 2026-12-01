"""Piecewise subscores. Bands come from config['scores']; first matching band wins, both ends inclusive."""
import math


def band(value, bands, default):
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return default
    for b in bands:
        if b["min"] <= value <= b["max"]:
            return b["points"]
    return default


def subscores(m, cfg):
    sc = cfg["scores"]
    aspect = band(m["mean_aspect_deg"], sc["aspect_bands"], sc["aspect_default"])
    slope = band(m["mean_slope_deg"], sc["slope_bands"], sc["slope_default"])
    water = band(m["dist_to_water_m"], sc["water_bands"], sc["water_default"])
    road = band(m["dist_to_road_m"], sc["road_bands"], sc["road_default"])
    bench = sc["bench_points_yes"] if m["bench_proxy_flag"] else sc["bench_points_no"]
    t, a = m["tpi_large"], cfg["valley_tpi_large_abs"]
    if m["valley_bottom_flag"]:
        valley = sc["valley_points_flagged"]
    elif t is None or math.isnan(t):
        valley = sc["valley_points_tpi_mild"]
    elif t >= 0:
        valley = sc["valley_points_tpi_nonneg"]
    elif t >= -a:
        valley = sc["valley_points_tpi_mild"]
    else:
        valley = sc["valley_points_tpi_deep"]
    total = min(sc["total_cap"], aspect + slope + water + road + bench + valley)
    return {"subscore_aspect_0_20": aspect, "subscore_slope_0_15": slope, "subscore_water_0_10": water,
            "subscore_road_0_20": road, "subscore_bench_0_15": bench, "subscore_valley_0_10": valley, "total_score_0_100": total}
