# Elk Terrain Score Engine V1 — diagnostics

Run: 2026-12-01 02:39 UTC · runtime 124.2 s

## AOI

- Polygon from ./input/john_long_mountains.geojson (1 feature(s), 281,661 acres)
- Command: `python main.py --aoi ./input/john_long_mountains.geojson `
- Projected CRS: WGS 84 / UTM zone 12N (EPSG:32612); all distances and areas are computed in this CRS
- AOI area: 281,661 acres

## Data sources

- **DEM**: USGS 3DEP 1/3 arc-second (~10 m) DEM — tiles n47w114; warped to 10 m
  - https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/current/n47w114/USGS_13_n47w114.tif
- **Water (NHD flowlines)**: nhd — layer “Flowline - Large Scale”, ArcGIS server version 11.3 — 2,737 features; where ftype IN (460,558,336,334)
  - https://hydro.nationalmap.gov/arcgis/rest/services/nhd/MapServer/6
- **Roads (Census TIGERweb)**: TIGERweb/Transportation — layer “Primary Roads”, ArcGIS server version 11.5 — 0 features; where 1=1
  - https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer/2
- **Roads (Census TIGERweb)**: TIGERweb/Transportation — layer “Secondary Roads 72_1k scale”, ArcGIS server version 11.5 — 2 features; where 1=1
  - https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer/6
- **Roads (Census TIGERweb)**: TIGERweb/Transportation — layer “Local Roads”, ArcGIS server version 11.5 — 1,808 features; where 1=1
  - https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer/8
- **Public land (USGS PAD-US 4.1 Fee)**: PAD-US/PAD_US_4_1 — layer “PADUS4_1Fee”, ArcGIS server version 11.3 — 13 features; where Mang_Type IN ('FED','STAT','LOC','DIST','JNT') AND Pub_Access IN ('OA','RA','UK')
  - https://edits.nationalmap.gov/arcgis/rest/services/PAD-US/PAD_US_4_1/MapServer/0

## Counts after each step

| Step | Count | Note |
|---|---:|---|
| AOI | Polygon from ./input/john_long_mountains.geojson (1 feature(s), 281,661 acres) |  |
| DEM grid (rows × cols) | 5,466 × 2,673 | 100.0% valid |
| Water (NHD flowlines) features after clip | 2,309 |  |
| Roads (Census TIGERweb) features after clip | 1,336 |  |
| Public land (USGS PAD-US 4.1 Fee) features after clip | 8 |  |
| cells in AOI | 11,398,421 |  |
| … on public land | 6,277,845 |  |
| … slope 3–50° | 6,161,270 |  |
| … ≥ 300 m from roads (hard mask) | 3,813,136 |  |
| candidate cells (slope 3–45°, northness ≥ 0.2) | 2,717,048 |  |
| after sliver cleanup (opening) | 2,685,784 |  |
| polygons before area filter | 5,484 |  |
| polygons ≥ 0.25 acres | 4,804 |  |
| valley-bottom polygons | 152 |  |
| bench-proxy polygons | 533 |  |
| top score | 83 |  |
| invalid geometries after repair | 0 |  |

## Method notes

- **DEM**: 3DEP cloud-optimised GeoTIFF tiles read by window (GDAL /vsicurl/), mosaicked in NAD83 and warped with bilinear resampling to a 10 m UTM grid padded by the TPI-large radius + bench neighbourhood, so edge statistics are complete.
- **Slope/aspect**: Horn (1981) 3×3 finite differences on the UTM grid. Aspect is the compass direction the slope faces, corrected from grid north to true north (+1.79° at the AOI centre). Northness = (cos(aspect)+1)/2.
- **TPI**: elevation minus the mean elevation of all valid cells within a circular moving window (disk) of radius 250 m (small) and 1200 m (large), centre cell included; computed by NaN-aware FFT convolution.
- **Public land**: PAD-US Fee polygons with Mang_Type in FED, STAT, LOC, DIST, JNT and Pub_Access in OA, RA, UK. Easements and private land are excluded.
- **Roads**: TIGERweb primary, secondary and local roads (all MTFCC classes, including 4WD routes). Road exclusion uses a rasterised distance (≥ 300 m from any road cell); dist_to_road_m is the exact vector distance from polygon edge to the nearest road.
- **Water**: NHD flowlines where ftype IN (460,558,336,334) (streams/rivers, artificial paths, canals/ditches, connectors). dist_to_water_m is the exact vector distance from polygon edge to the nearest flowline.
- **Vector clipping**: roads, flowlines and public land are clipped to the AOI buffered by 2,001 m, so distances near the AOI edge see features just outside it. Candidate polygons themselves are clipped to the AOI.
- **Candidates**: hard mask (public ∧ 3–50° ∧ ≥300 m from roads) ∧ 3–45° ∧ northness ≥ 0.2; morphological opening of 1 px removes 1-cell slivers; regions are split on a 400 m grid (set segment_grid_m to 0 to keep whole regions) and pieces under 0.25 acres dropped.
- **Bench proxy (directional ring approximation)**: ring = cells within 180 m outside the polygon. Ring cells higher than the polygon's mean elevation are its upslope side, lower cells its downslope side. bench_upsteep_flag = ≥3 upslope ring cells with slope ≥ 20°; bench_downsteep_flag likewise with ≥ 15°. This uses elevation rather than flow direction to tell up from down, and the minimum cell count guards against single noisy cells.
- **Valley bottom**: tpi_large ≤ −10 m and mean slope ≤ 8°.
- **Score maximum**: the six subscores sum to at most 90 (20+15+10+20+15+10); the cap of 100 never binds with default bands.
