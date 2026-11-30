"""Append Steady coach photos and dated quotes from the supplied Drive exports."""

import argparse
from datetime import datetime
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path, PurePosixPath
import re
from zipfile import ZipFile

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
CATALOG = ROOT / "lib/coach-moment-content.json"
ASSETS = ROOT / "public/assets/coach-moments"
TEAMS = ("oppa", "noona")
ROLES = ("diet", "exercise")
POOLS = ("morning", "endearing")
QUOTE_BLOCK = re.compile(
    r"Daily Morning Quotes\s*—\s*(?:[A-Za-z]+\s+)?(\d{1,2} [A-Za-z]+ \d{4})"
    r"\s+Morning motivation\s+(.+?)"
    r"\s+Well done, flirtatious\s*—\s*for a man\s+(.+?)"
    r"\s+Well done, flirtatious\s*—\s*for a woman\s+(.+?)"
    r"(?=\s*\n---|\s*\Z)", re.DOTALL,
)


def add_photos(catalog, team, archive):
    with ZipFile(archive) as source:
        for name in sorted(source.namelist()):
            parts = PurePosixPath(name).parts
            if len(parts) != 4 or PurePosixPath(name).suffix.lower() not in {".jpg", ".jpeg", ".png", ".webp"}:
                continue
            folder, role, pool = (part.strip().lower() for part in parts[:3])
            if folder != team or role not in ROLES or pool not in POOLS:
                continue
            raw = source.read(name)
            filename = f"{team}-{role}-{pool}-{sha256(raw).hexdigest()[:16]}.webp"
            url = f"/assets/coach-moments/{filename}"
            entries = catalog["photos"][team][role][pool]
            if url not in entries:
                with Image.open(BytesIO(raw)) as original:
                    image = ImageOps.exif_transpose(original).convert("RGB")
                    image.thumbnail((920, 920), Image.Resampling.LANCZOS)
                    image.save(ASSETS / filename, "WEBP", quality=87)
                entries.append(url)


def add_quotes(catalog, path):
    text = path.read_text(encoding="utf-8-sig")
    matches = list(QUOTE_BLOCK.findall(text))
    if not matches or len(matches) != text.count("Daily Morning Quotes"):
        raise ValueError(f"Could not read every dated quote block in {path.name}")
    for stamp, morning, for_man, for_woman in matches:
        date = datetime.strptime(stamp, "%d %B %Y").date().isoformat()
        quote = {"date": date, **{
            key: value.strip().strip('"“”') for key, value in
            zip(("morning", "forMan", "forWoman"), (morning, for_man, for_woman))
        }}
        if quote not in catalog["quotes"]:
            catalog["quotes"].append(quote)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for team in TEAMS:
        parser.add_argument(f"--{team}", type=Path, action="append", default=[])
    parser.add_argument("--quotes", type=Path, action="append", default=[])
    args = parser.parse_args()
    catalog = json.loads(CATALOG.read_text()) if CATALOG.exists() else {
        "photos": {team: {role: {pool: [] for pool in POOLS} for role in ROLES} for team in TEAMS},
        "quotes": [],
    }
    ASSETS.mkdir(parents=True, exist_ok=True)
    for team in TEAMS:
        for archive in getattr(args, team):
            add_photos(catalog, team, archive)
    for path in args.quotes:
        add_quotes(catalog, path)
    catalog["quotes"].sort(key=lambda row: row["date"])
    CATALOG.write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
