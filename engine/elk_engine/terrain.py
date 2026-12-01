"""Terrain rasters from a projected DEM: slope, aspect, northness, TPI (circular moving-window mean)."""
import numpy as np
from pyproj import Transformer
from scipy.signal import fftconvolve


def grid_north_offset_deg(crs, lon, lat):
    """Angle (deg, clockwise) from grid north to true north at a point. true_azimuth = grid_azimuth - offset."""
    t = Transformer.from_crs(4326, crs, always_xy=True)
    x0, y0 = t.transform(lon, lat)
    x1, y1 = t.transform(lon, lat + 0.01)
    return float(np.degrees(np.arctan2(x1 - x0, y1 - y0)))


def slope_aspect(dem, res, north_offset_deg=0.0):
    """Horn (1981) 3x3 gradient. slope in degrees; aspect = compass direction the slope faces (0=N, 90=E), NaN where flat."""
    z = np.pad(dem, 1, mode="edge")
    a, b, c = z[:-2, :-2], z[:-2, 1:-1], z[:-2, 2:]
    d, f = z[1:-1, :-2], z[1:-1, 2:]
    g, h, i = z[2:, :-2], z[2:, 1:-1], z[2:, 2:]
    dzdx = ((c + 2 * f + i) - (a + 2 * d + g)) / (8 * res)      # toward east (grid)
    dzdn = ((a + 2 * b + c) - (g + 2 * h + i)) / (8 * res)      # toward north (grid; row 0 is north)
    slope = np.degrees(np.arctan(np.hypot(dzdx, dzdn))).astype("float32")
    aspect = (np.degrees(np.arctan2(-dzdx, -dzdn)) - north_offset_deg) % 360
    aspect = np.where((dzdx == 0) & (dzdn == 0), np.nan, aspect).astype("float32")
    return slope, aspect


def northness(aspect):
    return ((np.cos(np.radians(aspect)) + 1) / 2).astype("float32")


def disk(radius_px):
    r = int(round(radius_px))
    y, x = np.mgrid[-r:r + 1, -r:r + 1]
    return (x * x + y * y <= r * r).astype("float32")


def tpi(dem, res, radius_m):
    """TPI = elevation - mean elevation within a circular window of the given radius (cell included).
    NaN-aware: the mean uses only valid cells (normalised convolution, computed with FFT)."""
    k = disk(radius_m / res)
    valid = np.isfinite(dem).astype("float32")
    z = np.where(valid > 0, dem, 0).astype("float64")
    s = fftconvolve(z, k, mode="same")
    n = fftconvolve(valid.astype("float64"), k, mode="same")
    with np.errstate(invalid="ignore", divide="ignore"):
        mean = s / np.where(n > 0.5, n, np.nan)
    return (dem - mean).astype("float32")
