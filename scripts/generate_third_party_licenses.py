"""Generate the "third-party licenses" notice files from installed packages.

Walks the backend virtualenv's dist-info metadata and ui/node_modules,
collecting each package's name, version, declared license, and bundled
license text, and writes one concatenated notices file per ecosystem into
the "third-party licenses" directory.

Run from the repository root after `uv sync` and `npm install`:

    uv run python scripts/generate_third_party_licenses.py
"""

# ruff: noqa: T201, C901, PLR0911, PLR0912 — standalone CLI script: prints
# are its output, and the metadata parsers are naturally branchy.

import json
import re
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
OUT = REPO / "third-party licenses"
SITE = REPO / ".venv/lib/python3.13/site-packages"
NODE = REPO / "ui/node_modules"

# The project itself is first-party — see the top-level LICENSE file.
SELF_NAMES = {"labnexus_server", "labnexus-server"}

# Packages that ship neither license metadata nor a license file.
# mdmodels is the Python wrapper around mdmodels-core (same upstream project
# and author, Jan Range), which bundles an MIT license text.
LICENSE_OVERRIDES = {
    "mdmodels": "MIT (no metadata in wheel; per companion package mdmodels-core)",
}

LICENSE_FILE_RE = re.compile(
    r"^(LICEN[CS]E|COPYING|NOTICE)([-._].*)?(\.(txt|md|rst|APACHE|BSD|MIT))?$", re.I
)


def infer_license_from_text(text: str) -> str | None:
    """Best-effort SPDX-ish identifier from a license text's opening lines."""
    head = text[:600].lower()
    if "permission is hereby granted, free of charge" in head or "mit license" in head:
        return "MIT"
    if "apache license" in head:
        return "Apache-2.0"
    if "redistribution and use in source and binary forms" in head:
        return "BSD-3-Clause" if "neither the name" in text.lower() else "BSD-2-Clause"
    if "mozilla public license" in head:
        return "MPL-2.0"
    if "gnu lesser general public license" in head:
        return "LGPL"
    if "gnu general public license" in head:
        return "GPL"
    return None


def parse_metadata(path: Path) -> dict[str, str]:
    """Extract name, version, license, and author from a dist-info METADATA."""
    meta: dict[str, str] = {"classifiers": ""}
    for line in path.read_text(errors="replace").splitlines():
        if not line.strip():
            break  # end of headers
        if line.startswith("Name:"):
            meta["name"] = line.split(":", 1)[1].strip()
        elif line.startswith("Version:"):
            meta["version"] = line.split(":", 1)[1].strip()
        elif line.startswith("License-Expression:"):
            meta["license_expr"] = line.split(":", 1)[1].strip()
        elif line.startswith("License:"):
            val = line.split(":", 1)[1].strip()
            if val and len(val) < 100:
                meta["license_field"] = val
        elif line.startswith("Classifier: License ::"):
            lic = line.split("::")[-1].strip()
            if lic != "OSI Approved":
                meta["classifiers"] += ("; " if meta["classifiers"] else "") + lic
        elif line.startswith(("Author:", "Author-email:")) and "author" not in meta:
            meta["author"] = line.split(":", 1)[1].strip()
    return meta


def python_packages() -> list[dict]:
    """Collect license info for every package in the backend virtualenv."""
    pkgs = []
    for di in sorted(SITE.glob("*.dist-info"), key=lambda p: p.name.lower()):
        metadata = di / "METADATA"
        if not metadata.exists():
            continue
        meta = parse_metadata(metadata)
        name = meta.get("name", di.name)
        if name.lower().replace("-", "_") in SELF_NAMES:
            continue
        texts = []
        lic_dir = di / "licenses"
        candidates = list(lic_dir.rglob("*")) if lic_dir.is_dir() else []
        candidates += [p for p in di.iterdir() if LICENSE_FILE_RE.match(p.name)]
        for f in sorted(set(candidates)):
            if f.is_file() and f.stat().st_size < 200_000:
                texts.append((f.name, f.read_text(errors="replace").strip()))
        lic = (
            meta.get("license_expr")
            or meta.get("classifiers")
            or meta.get("license_field")
            or (infer_license_from_text(texts[0][1]) if texts else None)
            or LICENSE_OVERRIDES.get(name.lower())
            or "UNKNOWN"
        )
        pkgs.append(
            {
                "name": name,
                "version": meta.get("version", "?"),
                "license": lic,
                "author": meta.get("author", ""),
                "texts": texts,
            }
        )
    return pkgs


def node_packages() -> list[dict]:
    """Collect license info for every package under ui/node_modules."""
    pkgs = []
    pkg_dirs = []
    for entry in sorted(NODE.iterdir()):
        if entry.name.startswith("."):
            continue
        if entry.name.startswith("@"):
            pkg_dirs += sorted(p for p in entry.iterdir() if p.is_dir())
        elif entry.is_dir():
            pkg_dirs.append(entry)
    for d in pkg_dirs:
        pj = d / "package.json"
        if not pj.exists():
            continue
        try:
            data = json.loads(pj.read_text(errors="replace"))
        except json.JSONDecodeError:
            continue
        lic = data.get("license") or data.get("licenses") or None
        if isinstance(lic, list):
            lic = " OR ".join(
                x.get("type", "?") if isinstance(x, dict) else str(x) for x in lic
            )
        elif isinstance(lic, dict):
            lic = lic.get("type")
        author = data.get("author")
        if isinstance(author, dict):
            author = author.get("name", "")
        texts = []
        for f in sorted(d.iterdir()):
            if (
                f.is_file()
                and LICENSE_FILE_RE.match(f.name)
                and f.stat().st_size < 200_000
            ):
                texts.append((f.name, f.read_text(errors="replace").strip()))
        if not lic and texts:
            lic = infer_license_from_text(texts[0][1])
        pkgs.append(
            {
                "name": data.get("name", d.name),
                "version": data.get("version", "?"),
                "license": str(lic) if lic else "UNKNOWN",
                "author": author or "",
                "texts": texts,
            }
        )
    return pkgs


def write_notices(
    pkgs: list[dict], out_path: Path, title: str, manifest_note: str
) -> int:
    """Write one concatenated notices file; return the package count."""
    lines = [
        f"# {title}",
        "",
        manifest_note,
        "",
        "This file is generated from the installed packages' own metadata and",
        "bundled license files. Regenerate with",
        "`uv run python scripts/generate_third_party_licenses.py`.",
        "",
        "## Package inventory",
        "",
        "| Package | Version | License |",
        "|---------|---------|---------|",
    ]
    for p in pkgs:
        lines.append(f"| {p['name']} | {p['version']} | {p['license']} |")
    lines += ["", "---", "", "## License texts", ""]
    for p in pkgs:
        lines.append(f"### {p['name']} {p['version']} — {p['license']}")
        if p["author"]:
            lines.append(f"*Author/publisher: {p['author']}*")
        lines.append("")
        if p["texts"]:
            for fname, text in p["texts"]:
                lines.append(f"**{fname}**")
                lines.append("")
                lines.append("```text")
                lines.append(text.replace("```", "` ` `"))
                lines.append("```")
                lines.append("")
        else:
            lines.append(
                "_No license text bundled with the package; see the declared "
                "license identifier above and the package's homepage._"
            )
            lines.append("")
        lines.append("---")
        lines.append("")
    out_path.write_text("\n".join(lines))
    return len(pkgs)


def main() -> None:
    """Generate both notices files and report packages without a license."""
    OUT.mkdir(exist_ok=True)
    py = python_packages()
    js = node_packages()
    n_py = write_notices(
        py,
        OUT / "python-packages.md",
        "Third-party licenses — Python packages",
        "All Python packages installed in the backend environment "
        "(declared in `pyproject.toml` / locked in `uv.lock`, including "
        "transitive and development dependencies).",
    )
    n_js = write_notices(
        js,
        OUT / "node-packages.md",
        "Third-party licenses — Node packages",
        "All npm packages installed for the frontend build "
        "(declared in `ui/package.json` / locked in `ui/package-lock.json`, "
        "including transitive and development dependencies).",
    )
    print(f"python: {n_py} packages, node: {n_js} packages")
    unknown = [p["name"] for p in py + js if p["license"] == "UNKNOWN"]
    print("unknown licenses:", unknown or "none")


if __name__ == "__main__":
    main()
