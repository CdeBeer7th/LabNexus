# Third-party licenses

LabNexus itself is licensed under the BSD 3-Clause License (see the top-level
[`LICENSE`](../LICENSE) file). This directory collects the licenses of the
third-party software LabNexus is built on. Nothing here modifies those
licenses — each component remains under its own terms, and anyone reusing or
redistributing LabNexus is responsible for complying with all of them.

## Contents

| File | Covers |
|------|--------|
| [`python-packages.md`](python-packages.md) | Every Python package installed in the backend environment (from `pyproject.toml` / `uv.lock`, including transitive and dev dependencies) — inventory table plus each package's bundled license text |
| [`node-packages.md`](node-packages.md) | Every npm package installed for the frontend (from `ui/package.json` / `ui/package-lock.json`, including transitive and dev dependencies) — same format |

Both files are generated from the installed packages' own metadata:

```bash
uv sync --group dev && (cd ui && npm install)
uv run python scripts/generate_third_party_licenses.py
```

Regenerate them whenever dependencies change.

## Vendored code

- **shadcn/ui** (`ui/src/components/ui/`) — component source vendored via the
  shadcn CLI; MIT, © shadcn. <https://github.com/shadcn-ui/ui>
- The shadcn/ui components build on **Radix UI** (MIT, © WorkOS) and **vaul**
  (MIT, © Emil Kowalski), which appear in `node-packages.md`.

## Infrastructure services (Docker images)

These run alongside LabNexus in the compose stacks but are not part of either
package manifest. License identifiers below are as published by each upstream
project — follow the links for the authoritative text.

| Service (compose) | Upstream project | License |
|-------------------|------------------|---------|
| `db` | [PostgreSQL](https://www.postgresql.org/about/licence/) | PostgreSQL License |
| `proxy` | [Traefik](https://github.com/traefik/traefik) | MIT |
| `cap` | [Cap](https://github.com/tiagorangel1/cap) (proof-of-work CAPTCHA) | Apache-2.0 |
| `cap-valkey` | [Valkey](https://github.com/valkey-io/valkey) | BSD-3-Clause |
| `postal-*` | [Postal](https://github.com/postalserver/postal) | MIT |
| `postal-mariadb` | [MariaDB Server](https://github.com/MariaDB/server) | GPL-2.0 |
| `postal-relay` | [boky/postfix](https://github.com/bokysan/docker-postfix) image (MIT), running [Postfix](https://www.postfix.org/license.html) | EPL-2.0 / IPL-1.0 |
| `traefik-certs-dumper` | [ldez/traefik-certs-dumper](https://github.com/ldez/traefik-certs-dumper) | Apache-2.0 |
| `mailserver` | [docker-mailserver](https://github.com/docker-mailserver/docker-mailserver) (bundles Postfix, Dovecot, and others under their own licenses) | MIT |

The GPL-2.0 (MariaDB) and other copyleft services run as separate,
unmodified container processes; no LabNexus code links against them.

## Scientific citations

License compliance is separate from scholarly attribution. Citations for the
scientific software and standards LabNexus builds on (EnzymeML, PyEnzyme,
3Dmol.js, and others) are listed on the service's `/refs` page.
