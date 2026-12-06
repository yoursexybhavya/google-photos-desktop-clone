#!/usr/bin/env -S uv run
# /// script
# requires-python = ">=3.11,<3.13"
# dependencies = [
#   "pmtiles>=3.3.1",
#   "mapbox-vector-tile>=2.1.0",
#   "shapely>=2.0.4",
#   "mercantile>=1.2.1",
# ]
# ///
"""
Offline Geospatial Asset Builder (Phase 5):
1. Downloads GeoNames cities1000 + admin1 + countryInfo and builds gazetteer.sqlite (with R-Tree + name index).
2. Downloads Natural Earth 50m admin_0_countries GeoJSON and builds basemap-z0-6.pmtiles (zoom 0..6 MVT).
3. Downloads offline MapLibre PBF font glyphs ('Open Sans Semibold').
4. Writes assets/manifest.json with SHA-256 checksums.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import sqlite3
import urllib.request
import zipfile
from pathlib import Path

import mapbox_vector_tile
import mercantile
from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import Writer
from shapely.geometry import box, shape

GEONAMES_CITIES_URL = "https://download.geonames.org/export/dump/cities1000.zip"
GEONAMES_ADMIN1_URL = "https://download.geonames.org/export/dump/admin1CodesASCII.txt"
GEONAMES_COUNTRY_URL = "https://download.geonames.org/export/dump/countryInfo.txt"
NE_COUNTRIES_URL = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_countries.geojson"
GLYPH_BASE_URL = "https://demotiles.maplibre.org/font/Open%20Sans%20Semibold"
GLYPH_RANGES = ["0-255.pbf", "256-511.pbf", "512-767.pbf", "768-1023.pbf", "1024-1279.pbf", "2304-2559.pbf"]


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def download_cached(url: str, cache_path: Path) -> Path:
    if cache_path.exists() and cache_path.stat().st_size > 0:
        return cache_path
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(url, headers={"User-Agent": "GooglePhotosCloneAssetBuilder/1.0"})
    tmp = cache_path.with_suffix(".tmp")
    with urllib.request.urlopen(req, timeout=60) as resp, tmp.open("wb") as out:
        out.write(resp.read())
    tmp.replace(cache_path)
    return cache_path


def build_gazetteer(cache_dir: Path, db_out: Path) -> int:
    cities_zip = download_cached(GEONAMES_CITIES_URL, cache_dir / "cities1000.zip")
    admin1_path = download_cached(GEONAMES_ADMIN1_URL, cache_dir / "admin1CodesASCII.txt")
    country_path = download_cached(GEONAMES_COUNTRY_URL, cache_dir / "countryInfo.txt")

    countries: dict[str, str] = {}
    for line in country_path.read_text("utf-8", errors="replace").splitlines():
        if not line or line.startswith("#"):
            continue
        parts = line.split("\t")
        if len(parts) >= 5:
            countries[parts[0]] = parts[4]

    admin1: dict[str, str] = {}
    for line in admin1_path.read_text("utf-8", errors="replace").splitlines():
        if not line:
            continue
        parts = line.split("\t")
        if len(parts) >= 2:
            admin1[parts[0]] = parts[1]

    tmp_db = db_out.with_suffix(".tmp.sqlite")
    if tmp_db.exists():
        tmp_db.unlink()

    conn = sqlite3.connect(tmp_db)
    conn.execute("PRAGMA journal_mode = DELETE;")
    conn.execute("PRAGMA synchronous = OFF;")
    conn.execute(
        """
        CREATE TABLE cities (
            geoname_id INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            ascii_name TEXT NOT NULL,
            lat REAL NOT NULL,
            lon REAL NOT NULL,
            country_code TEXT NOT NULL,
            country_name TEXT NOT NULL,
            admin1_name TEXT NOT NULL,
            population INTEGER NOT NULL
        );
        """
    )
    conn.execute(
        """
        CREATE VIRTUAL TABLE cities_rtree USING rtree(
            id,
            min_lat, max_lat,
            min_lon, max_lon
        );
        """
    )

    batch_cities = []
    batch_rtree = []
    with zipfile.ZipFile(cities_zip) as zf, zf.open("cities1000.txt") as f:
        for raw in io.TextIOWrapper(f, encoding="utf-8", errors="replace"):
            parts = raw.rstrip("\n").split("\t")
            if len(parts) < 15:
                continue
            gid = int(parts[0])
            name = parts[1]
            ascii_name = parts[2] or name
            lat = float(parts[4])
            lon = float(parts[5])
            cc = parts[8]
            a1_code = f"{cc}.{parts[10]}" if parts[10] else ""
            pop = int(parts[14]) if parts[14] else 0
            country_name = countries.get(cc, cc)
            admin1_name = admin1.get(a1_code, "")
            batch_cities.append((gid, name, ascii_name, lat, lon, cc, country_name, admin1_name, pop))
            batch_rtree.append((gid, lat, lat, lon, lon))

    conn.executemany("INSERT INTO cities VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", batch_cities)
    conn.executemany("INSERT INTO cities_rtree VALUES (?, ?, ?, ?, ?)", batch_rtree)
    conn.execute("CREATE INDEX idx_cities_ascii ON cities(lower(ascii_name), population DESC);")
    conn.execute("CREATE INDEX idx_cities_name ON cities(lower(name), population DESC);")
    conn.commit()
    conn.close()
    tmp_db.replace(db_out)
    return len(batch_cities)


def build_pmtiles_basemap(cache_dir: Path, pmtiles_out: Path, max_zoom: int = 6) -> int:
    ne_path = download_cached(NE_COUNTRIES_URL, cache_dir / "ne_50m_admin_0_countries.geojson")
    geojson = json.loads(ne_path.read_text("utf-8"))

    countries_geom = []
    for feat in geojson.get("features", []):
        props = feat.get("properties", {})
        name = props.get("NAME") or props.get("ADMIN") or ""
        iso = props.get("ISO_A2") or ""
        geom = shape(feat["geometry"])
        if not geom.is_valid:
            geom = geom.buffer(0)
        if not geom.is_empty:
            countries_geom.append((geom, {"name": name, "iso_a2": iso}))

    pmtiles_out.parent.mkdir(parents=True, exist_ok=True)
    tmp_out = pmtiles_out.with_suffix(".tmp.pmtiles")
    tile_count = 0

    with tmp_out.open("wb") as f:
        writer = Writer(f)
        for z in range(0, max_zoom + 1):
            tol = 0.35 / (2**z)
            simplified = []
            for geom, props in countries_geom:
                sg = geom.simplify(tol, preserve_topology=True) if z < 5 else geom
                if not sg.is_empty:
                    simplified.append((sg, props, sg.bounds))

            for tile in mercantile.tiles(-180.0, -85.0, 180.0, 85.0, z):
                b = mercantile.bounds(tile)
                tbox = box(b.west, b.south, b.east, b.north)
                feats = []
                for sg, props, (minx, miny, maxx, maxy) in simplified:
                    if maxx < b.west or minx > b.east or maxy < b.south or miny > b.north:
                        continue
                    clipped = sg.intersection(tbox)
                    if clipped.is_empty:
                        continue
                    feats.append({"geometry": clipped, "properties": props})

                if not feats:
                    continue

                mvt_bytes = mapbox_vector_tile.encode(
                    [{"name": "countries", "features": feats}],
                    default_options={
                        "quantize_bounds": (b.west, b.south, b.east, b.north),
                        "extents": 4096,
                    },
                )
                writer.write_tile(zxy_to_tileid(z, tile.x, tile.y), gzip.compress(mvt_bytes))
                tile_count += 1

        writer.finalize(
            header={
                "tile_type": TileType.MVT,
                "tile_compression": Compression.GZIP,
                "min_zoom": 0,
                "max_zoom": max_zoom,
                "min_lon_e7": -1800000000,
                "min_lat_e7": -850000000,
                "max_lon_e7": 1800000000,
                "max_lat_e7": 850000000,
                "center_zoom": 2,
                "center_lon_e7": 730000000,
                "center_lat_e7": 250000000,
            },
            metadata={
                "name": "Natural Earth 50m Offline Basemap",
                "format": "pbf",
                "vector_layers": [{"id": "countries", "fields": {"name": "String", "iso_a2": "String"}}],
            },
        )

    tmp_out.replace(pmtiles_out)
    return tile_count


def download_glyphs(assets_dir: Path) -> list[Path]:
    glyph_dir = assets_dir / "glyphs" / "Open Sans Semibold"
    glyph_dir.mkdir(parents=True, exist_ok=True)
    paths: list[Path] = []
    for rng in GLYPH_RANGES:
        out = download_cached(f"{GLYPH_BASE_URL}/{rng}", glyph_dir / rng)
        paths.append(out)
    return paths


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=Path.home() / "Library" / "Application Support" / "GooglePhotosClone",
        help="Target AppSupport directory for gazetteer.sqlite and assets/",
    )
    parser.add_argument("--cache-dir", type=Path, default=None, help="Raw download cache directory")
    parser.add_argument("--max-zoom", type=int, default=6)
    args = parser.parse_args()

    out_dir: Path = args.out_dir.expanduser().resolve()
    assets_dir = out_dir / "assets"
    cache_dir = (args.cache_dir or (out_dir / ".geo-download-cache")).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    assets_dir.mkdir(parents=True, exist_ok=True)

    gaz_path = out_dir / "gazetteer.sqlite"
    pmtiles_path = assets_dir / "basemap-z0-6.pmtiles"

    city_count = build_gazetteer(cache_dir, gaz_path)
    tile_count = build_pmtiles_basemap(cache_dir, pmtiles_path, max_zoom=args.max_zoom)
    glyph_paths = download_glyphs(assets_dir)

    manifest = {
        "gazetteer.sqlite": {"sha256": sha256_file(gaz_path), "cities": city_count},
        "assets/basemap-z0-6.pmtiles": {"sha256": sha256_file(pmtiles_path), "tiles": tile_count, "maxZoom": args.max_zoom},
        "glyphs": {f"Open Sans Semibold/{p.name}": sha256_file(p) for p in glyph_paths},
    }
    manifest_path = assets_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2), "utf-8")
    print(json.dumps({"geoAssets": "READY", "outDir": str(out_dir), "cities": city_count, "pmtilesTiles": tile_count}))


if __name__ == "__main__":
    main()
