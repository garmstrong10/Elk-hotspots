"""Hard mask, candidate polygons, per-polygon measures, valley-bottom and bench-proxy flags."""
import numpy as np
from rasterio import features
from scipy import ndimage
from shapely import STRtree, make_valid
from shapely.geometry import shape

from .terrain import disk

ACRE_M2 = 4046.8564224


def rasterize(geoms, out_shape, transform, all_touched=False):
    geoms = [g for g in geoms if g is not None and not g.is_empty]
    if not geoms:
        return np.zeros(out_shape, dtype=bool)
    return features.rasterize(((g, 1) for g in geoms), out_shape=out_shape, transform=transform,
                              fill=0, all_touched=all_touched, dtype="uint8").astype(bool)


def distance_raster(line_mask, res):
    """Euclidean distance (m) from every cell to the nearest rasterised feature cell (inf if none)."""
    if not line_mask.any():
        return np.full(line_mask.shape, np.inf, dtype="float32")
    return (ndimage.distance_transform_edt(~line_mask) * res).astype("float32")


def segment(mask, res, grid_m, connectivity):
    """Connected components of the candidate mask, split into grid blocks so each polygon is a huntable unit.
    Labels are assigned in row-major scan order, so ids are deterministic for the same inputs."""
    struct = ndimage.generate_binary_structure(2, 2 if connectivity == 8 else 1)
    if not grid_m:
        lab, n = ndimage.label(mask, structure=struct)
        return lab, n
    b = max(1, int(round(grid_m / res)))
    lab = np.zeros(mask.shape, dtype="int32")
    n = 0
    for r0 in range(0, mask.shape[0], b):
        for c0 in range(0, mask.shape[1], b):
            blk = mask[r0:r0 + b, c0:c0 + b]
            if not blk.any():
                continue
            l, k = ndimage.label(blk, structure=struct)
            sub = lab[r0:r0 + b, c0:c0 + b]
            sub[l > 0] = l[l > 0] + n
            n += k
    # renumber in row-major order of first cell for stable ids independent of block traversal
    flat = lab.ravel()
    ids, first = np.unique(flat, return_index=True)
    order = ids[1:][np.argsort(first[1:])] if ids[0] == 0 else ids[np.argsort(first)]
    remap = np.zeros(n + 1, dtype="int32")
    remap[order] = np.arange(1, len(order) + 1)
    return remap[lab], len(order)


def polygons_from_labels(lab, transform):
    polys = {}
    for geom, val in features.shapes(lab, mask=lab > 0, transform=transform, connectivity=8):
        g = shape(geom)
        v = int(val)
        polys[v] = g if v not in polys else polys[v].union(g)
    # cells touching only at a corner give self-touching rings; make_valid splits them into valid multipolygons
    return {k: (g if g.is_valid else make_valid(g)) for k, g in polys.items()}


def labeled_means(lab, n, arrays):
    idx = np.arange(1, n + 1)
    out = {}
    for name, a in arrays.items():
        valid = np.isfinite(a)
        s = ndimage.sum(np.where(valid, a, 0), lab, idx)
        c = ndimage.sum(valid, lab, idx)
        with np.errstate(invalid="ignore", divide="ignore"):
            out[name] = np.where(c > 0, s / c, np.nan)
    return out


def min_distance(polys, lines):
    """Exact projected distance (m) from each polygon to the nearest line feature."""
    lines = [g for g in lines if g is not None and not g.is_empty]
    if not lines:
        return {k: float("inf") for k in polys}
    tree = STRtree(lines)
    ids = list(polys)
    geoms = [polys[i] for i in ids]
    (_, _), dist = tree.query_nearest(geoms, return_distance=True, all_matches=False)
    return dict(zip(ids, (float(d) for d in dist)))


def bench_flags(lab, n, dem, slope, poly_mean_elev, res, cfg):
    """Directional ring test. Ring = cells within bench_neighborhood_m of the polygon (outside it).
    Upslope side = ring cells higher than the polygon's mean elevation; downslope side = lower.
    upsteep / downsteep = at least bench_min_steep_cells ring cells on that side at or above the slope threshold."""
    r = max(1, int(round(cfg["bench_neighborhood_m"] / res)))
    st = disk(r).astype(bool)
    up_t, dn_t, need = cfg["bench_adjacent_up_slope_min_deg"], cfg["bench_adjacent_down_slope_min_deg"], cfg["bench_min_steep_cells"]
    up = np.zeros(n + 1, dtype="uint8")
    dn = np.zeros(n + 1, dtype="uint8")
    H, W = lab.shape
    for i, sl in enumerate(ndimage.find_objects(lab), start=1):
        if sl is None:
            continue
        r0, r1 = max(0, sl[0].start - r), min(H, sl[0].stop + r)
        c0, c1 = max(0, sl[1].start - r), min(W, sl[1].stop + r)
        m = lab[r0:r1, c0:c1] == i
        ring = ndimage.binary_dilation(m, structure=st) & ~m
        e, s = dem[r0:r1, c0:c1][ring], slope[r0:r1, c0:c1][ring]
        ok = np.isfinite(e) & np.isfinite(s)
        e, s = e[ok], s[ok]
        me = poly_mean_elev[i - 1]
        up[i] = int(np.count_nonzero((e > me) & (s >= up_t)) >= need)
        dn[i] = int(np.count_nonzero((e < me) & (s >= dn_t)) >= need)
    return up[1:], dn[1:]
