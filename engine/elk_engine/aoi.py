"""Area of interest: centre + radius or a GeoJSON polygon, projected to the local UTM zone."""
from dataclasses import dataclass

import geopandas as gpd
from pyproj import CRS, Transformer
from shapely.geometry import Point
import shapely

MILE_M = 1609.344


@dataclass
class AOI:
    geom_wgs: object      # shapely geometry, EPSG:4326
    geom_utm: object      # shapely geometry, UTM metres
    crs: CRS              # UTM CRS
    description: str

    def to_wgs(self):
        return Transformer.from_crs(self.crs, 4326, always_xy=True)

    def to_utm(self):
        return Transformer.from_crs(4326, self.crs, always_xy=True)


def utm_crs_for(lon, lat):
    zone = int((lon + 180) // 6) + 1
    return CRS.from_epsg((32600 if lat >= 0 else 32700) + zone)


def from_center(lat, lon, radius_miles):
    crs = utm_crs_for(lon, lat)
    fwd = Transformer.from_crs(4326, crs, always_xy=True)
    back = Transformer.from_crs(crs, 4326, always_xy=True)
    x, y = fwd.transform(lon, lat)
    circle = Point(x, y).buffer(radius_miles * MILE_M, resolution=64)
    return AOI(shapely.transform(circle, lambda x, y: back.transform(x, y), interleaved=False), circle, crs,
               f"Circle of radius {radius_miles} mi ({radius_miles * MILE_M:,.0f} m) centred on {lat:.5f}, {lon:.5f}")


def from_file(path):
    gdf = gpd.read_file(path)
    if gdf.crs is None:
        gdf = gdf.set_crs(4326)
    gdf = gdf.to_crs(4326)
    geom = gdf.geometry.union_all()
    if geom.is_empty or geom.geom_type not in ("Polygon", "MultiPolygon"):
        raise ValueError(f"{path} must contain at least one polygon")
    c = geom.centroid
    crs = utm_crs_for(c.x, c.y)
    utm = gpd.GeoSeries([geom], crs=4326).to_crs(crs).iloc[0]
    return AOI(geom, utm, crs, f"Polygon from {path} ({len(gdf)} feature(s), {utm.area / 4046.856:,.0f} acres)")
