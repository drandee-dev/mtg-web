"""Scryfall bulk data downloader."""

from __future__ import annotations

import contextlib
import gzip
import itertools
import shutil
import time
from collections.abc import Iterable, Iterator
from pathlib import Path
from typing import IO

import click
import requests

from mtg_utils.bulk_loader import build_sidecar

SCRYFALL_BULK_URL = "https://api.scryfall.com/bulk-data"
USER_AGENT = "commander-utils/0.1.0"
FRESHNESS_SECONDS = 86400  # 24 hours
GZIP_MAGIC = b"\x1f\x8b"


def _find_existing(output_dir: Path) -> Path | None:
    candidates = sorted(output_dir.glob("default-cards*.json"))
    return candidates[-1] if candidates else None


def _is_fresh(path: Path) -> bool:
    age = time.time() - path.stat().st_mtime
    return age < FRESHNESS_SECONDS


def _bulk_download_uri(meta: dict) -> str:
    """Pick the default_cards download URI from the bulk-data index.

    Scryfall retired the plain ``download_uri`` (a JSON array) in favour of
    ``jsonl_download_uri`` (gzipped JSON Lines). Prefer whichever the API
    offers so this keeps working if the older field ever comes back.
    """
    for entry in meta.get("data", []):
        if entry.get("type") != "default_cards":
            continue
        uri = entry.get("download_uri") or entry.get("jsonl_download_uri")
        if uri:
            return uri
        break
    msg = "Could not find default_cards bulk data URI"
    raise RuntimeError(msg)


def _open_maybe_gzip(path: Path) -> IO[str]:
    """Open *path* as UTF-8 text, transparently decompressing gzip.

    Sniffs the magic bytes rather than trusting the URL suffix, since
    ``requests`` decompresses for us when the server sets Content-Encoding.
    """
    with path.open("rb") as probe:
        magic = probe.read(2)
    if magic == GZIP_MAGIC:
        return gzip.open(path, "rt", encoding="utf-8")
    return path.open("r", encoding="utf-8")


def _write_json_array(lines: Iterable[str], out: IO[str]) -> int:
    """Stream JSON Lines into a JSON array. Returns the record count.

    Each input line is already a complete JSON object, so this only has to
    add the array brackets and separators — no parsing, so a multi-GB
    payload never lands in memory.
    """
    out.write("[\n")
    count = 0
    for raw in lines:
        line = raw.strip()
        if not line:
            continue
        if count:
            out.write(",\n")
        out.write(line)
        count += 1
    out.write("\n]\n")
    return count


def _normalize_to_json_array(source: Path, destination: Path) -> None:
    """Write *source* to *destination* as a JSON array of card objects.

    Handles both payload shapes: a JSON array passes through untouched, and
    JSON Lines is converted. ``bulk_loader.load_bulk_cards`` calls
    ``json.load`` on the result, so the array form is what it must end up as.
    """
    with _open_maybe_gzip(source) as src:
        first = src.read(1)
        while first and first.isspace():
            first = src.read(1)
        if not first:
            msg = f"Bulk data download was empty: {source}"
            raise RuntimeError(msg)
        with destination.open("w", encoding="utf-8", newline="\n") as out:
            if first == "[":
                out.write(first)
                shutil.copyfileobj(src, out)
            else:
                rest = src.readline()
                lines: Iterator[str] = itertools.chain([first + rest], src)
                _write_json_array(lines, out)


def download_bulk(
    output_dir: Path | None = None,
    existing_path: Path | None = None,
    force: bool = False,
) -> Path:
    if existing_path is not None:
        if not existing_path.exists():
            msg = f"Bulk data file not found: {existing_path}"
            raise FileNotFoundError(msg)
        return existing_path

    if output_dir is None:
        output_dir = Path.cwd()

    output_dir.mkdir(parents=True, exist_ok=True)

    existing = _find_existing(output_dir)
    if existing and _is_fresh(existing) and not force:
        return existing

    session = requests.Session()
    session.headers["User-Agent"] = USER_AGENT

    meta_resp = session.get(SCRYFALL_BULK_URL)
    meta_resp.raise_for_status()
    download_uri = _bulk_download_uri(meta_resp.json())

    output_path = output_dir / "default-cards.json"
    raw_path = output_dir / "default-cards.download.tmp"
    staged_path = output_dir / "default-cards.json.tmp"

    try:
        with session.get(download_uri, stream=True) as resp:
            resp.raise_for_status()
            with raw_path.open("wb") as f:
                for chunk in resp.iter_content(chunk_size=1 << 20):
                    f.write(chunk)

        # Convert to the JSON-array shape load_bulk_cards expects, then swap
        # it in atomically so a failed run never leaves a truncated database
        # where the old good one used to be.
        _normalize_to_json_array(raw_path, staged_path)
        staged_path.replace(output_path)
    finally:
        for leftover in (raw_path, staged_path):
            if leftover.exists():
                with contextlib.suppress(OSError):
                    leftover.unlink()

    # Eagerly build the pickled sidecar so the first script call after
    # download doesn't pay the parse cost. Failures here are non-fatal —
    # the bulk JSON itself is already on disk and load_bulk_cards will
    # rebuild the sidecar lazily on next use.
    with contextlib.suppress(OSError):
        build_sidecar(output_path)

    return output_path


@click.command()
@click.option(
    "--output-dir",
    type=click.Path(path_type=Path),
    default=None,
    help="Directory to download bulk data to.",
)
@click.option(
    "--existing",
    type=click.Path(path_type=Path),
    default=None,
    help="Path to an existing bulk data file to reuse.",
)
@click.option(
    "--force",
    is_flag=True,
    default=False,
    help="Re-download even if the local copy is less than 24 hours old.",
)
def main(output_dir: Path | None, existing: Path | None, force: bool) -> None:
    """Download or locate Scryfall bulk data."""
    path = download_bulk(output_dir=output_dir, existing_path=existing, force=force)
    click.echo(str(path))


if __name__ == "__main__":
    main()
