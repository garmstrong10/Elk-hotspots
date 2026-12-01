# Elk Terrain Score Engine V1

A repeatable Python GIS pipeline that ranks candidate elk hunting locations on public land by terrain. It returns polygons with centroid waypoints, a 0–100 score and six transparent subscores: aspect, slope, water, roads, bench and valley.

V1 is built to catch **benches** (flat shelves inside steep country) without lighting up **river bottoms and floodplains**. It does this with a bench proxy plus a valley-bottom penalty based on large-scale TPI.

All inputs are real public datasets, fetched live for your area:

| Layer | Source |
|---|---|
| DEM | USGS 3DEP 1/3 arc-second (~10 m) cloud-optimised GeoTIFFs; falls back to 1 arc-second (~30 m) |
| Water | USGS National Hydrography Dataset, flowlines (“Flowline – Large Scale”) |
| Roads | US Census TIGERweb: primary, secondary and local roads, including 4WD routes |
| Public land | USGS PAD-US 4.1 Fee: federal, state, local, district and joint lands open or restricted to public access |

## Install

Python 3.10 or newer.

```bash
cd engine
python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt
```

`rasterio` and `geopandas` ship wheels with GDAL built in for Windows, macOS and Linux, so no separate GDAL install is needed.

## Run

```bash
# centre + radius
python main.py --lat 46.02973 --lon -113.16674 --radius_miles 8

# AOI polygon
python main.py --aoi ./input/john_long_mountains.geojson
```

Options:
- `--out DIR`: output folder (default `./output`)
- `--config FILE`: settings file (default `config/config.json`)

A run takes about 1–3 minutes for an 8-mile radius. Most of that time is downloading.

## Outputs (`./output`)

| File | Contents |
|---|---|
| `candidates.geojson` | Candidate polygons (WGS84) with every score and measure as properties |
| `candidates.csv` | The same fields, one row per polygon, sorted by `total_score_0_100` (highest first) |
| `diagnostics.md` | Data sources with URLs and versions, AOI, CRS, counts after each step, method notes, warnings |

Both files open in onX, Gaia GPS, CalTopo, Google Earth (via GeoJSON import), QGIS or ArcGIS. Use `centroid_lat` / `centroid_lon` as waypoints.

Extra fields beyond the spec:
- `rank`
- `mean_elev_m`
- `land_unit` and `land_manager`: the PAD-US unit and agency for the polygon.

## How it works

1. **AOI.** A circle (centre + radius) or GeoJSON polygon, projected to its UTM zone. All distances and areas are computed in metres in that CRS.
2. **Data.** The DEM is read by window from the 3DEP tiles and warped to a 10 m UTM grid. The grid is padded so that edge TPI and bench statistics are complete. Vectors are queried from the agency services, reprojected and clipped to the AOI plus 2 km, so a road just outside the AOI still counts.
3. **Terrain.** Slope and aspect use Horn's method, with aspect corrected to true north. Northness = (cos(aspect)+1)/2. TPI = elevation minus the mean elevation in a circular window, at 250 m and 1,200 m radius.
4. **Hard mask.** Keeps cells that are on public land, have a slope of 3–50° and are at least 300 m from any road.
5. **Candidates.**
   - Selects cells with a slope of 3–45° and northness ≥ 0.20, then removes one-cell slivers.
   - Splits regions on a 400 m grid into huntable units of up to about 40 acres (`segment_grid_m`, set 0 to disable) and drops pieces under 0.25 acres.
6. **Measures.** For each polygon: mean slope, aspect (circular mean), northness and TPI, plus the exact distance to the nearest flowline and road.
7. **Valley bottom.** TPI-large ≤ −10 m and mean slope ≤ 8°.
8. **Bench proxy.** Mean slope ≤ 12°, steep ground (≥ 20°) upslope and steep ground (≥ 15°) downslope within 180 m, and not a valley bottom. Up and down are decided by comparing ring cells to the polygon's mean elevation. See `diagnostics.md`.
9. **Score.** Sum of six banded subscores, capped at 100. With the default bands the maximum possible is 90.

## Tuning

Every threshold and score band is in `config/config.json`. Score bands are checked top to bottom, and the first band containing the value wins (both ends inclusive). Examples:

- **Favour east and west slopes more:** raise the `points` of the 270–315 and 45–90 aspect bands.
- **Keep whole connected regions instead of 40-acre units:** set `segment_grid_m` to 0.
- **Public land:** change `public_land.manager_types` and `public_land.public_access_allowed`, using PAD-US codes (`FED`, `STAT`, `LOC`…; `OA` open, `RA` restricted, `UK` unknown, `XA` closed).

## Limits

- **Terrain only:** V1 ignores elk sightings, vegetation, burns, security cover and hunting pressure from trails.
- **Road coverage:** TIGER roads may include closed forest roads, and may miss some routes.
- **Public land:** PAD-US is not a legal land-status survey. Check boundaries and hunting regulations before you go.
- **Bench detection:** benches narrower than about 30 m (3 DEM cells) are below what a 10 m DEM can resolve.
