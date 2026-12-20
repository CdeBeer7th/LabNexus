# Auto-deploy on push to master

The server redeploys the app tier by itself after a commit lands on `master`
and that commit's **CI** workflow has passed.

```mermaid
flowchart LR
    push["push / merge to master"] --> ci["GitHub Actions: CI<br/>(tests, ui build, docker images + /health smoke test)"]
    timer["server: labnexus-deploy timer<br/>every 2 min"] --> fetch["git fetch"]
    fetch -->|master moved| gate{"CI run for that commit"}
    ci -.-> gate
    gate -->|running| wait["try again next tick"]
    gate -->|failed| skip["skip that commit"]
    gate -->|passed| deploy["fast-forward checkout<br/>compose build → up -d<br/>wait for /health"]
    deploy -->|unhealthy| rollback["roll back to previous commit<br/>(unless it added a migration)"]
```

## Why pull, not push

The server is a single host on a residential connection behind DDNS, and this
repository is public. The usual push-based options each need something risky
or fragile there:

- **GitHub Actions SSHing in** needs SSH open to the internet and a private key
  that can reach the server stored in GitHub.
- **A self-hosted runner** on a public repository can be made to run code from
  a fork's pull request on the server.

Polling from the server needs none of that: no open port, no secret in GitHub,
nothing new installed but two systemd units. The cost is up to ~2 minutes of
delay after CI finishes.

## What a run does

[`labnexus-deploy.sh`](labnexus-deploy.sh), started by the timer:

1. `git fetch`. If the checkout already is at `origin/master`, stop (this is
   almost every run, and costs one fetch).
2. Ask GitHub's public API for the **CI** workflow run of that commit. Still
   running → try again next tick. Failed or cancelled → skip the commit until
   master moves again. A re-run that passes is picked up.
3. Refuse to continue if someone edited tracked files in the checkout (ignored
   files such as `.env` and `letsencrypt/` are fine).
4. Fast-forward the checkout (it stays on the `master` branch) and the
   `labnexus_plate_parsers` submodule.
5. `docker compose -f compose.yml build`. The running site is untouched until
   this succeeds; a failed build just leaves the old version up.
6. `docker compose -f compose.yml up -d`. Only the app tier: Traefik and the
   mail stack are never touched, and `--remove-orphans` is never passed.
   Images are tagged with the commit (`LABNEXUS_SERVER_VERSION`), and the last
   two releases' images are kept.
7. Wait up to 3 minutes for the api's `/health`. If it never answers, roll the
   code and containers back to the previous commit, **unless the new commit
   added a migration**: startup has then already upgraded the database, and
   the old code cannot start on the newer schema, so it stops and logs instead
   of making things worse.

Every step is logged: `journalctl -u labnexus-deploy@<user> -f`.

## One-time setup on the server

Replace `coenraad` with the Unix user that owns the checkout and is in the
`docker` group, and `/opt/labnexus` with where the checkout lives.

1. **Put the checkout on `master`**, with the submodule, and nothing edited:

   ```bash
   cd /opt/labnexus
   git switch master && git pull --ff-only
   git submodule update --init labnexus_plate_parsers
   git status   # should show no modified tracked files
   ```

2. **Settings** (optional; defaults shown in the example):

   ```bash
   sudo cp deploy/autodeploy/labnexus-deploy.env.example /etc/labnexus-deploy.env
   sudoedit /etc/labnexus-deploy.env    # at least LABNEXUS_DEPLOY_DIR if not /opt/labnexus
   ```

   If the checkout is not at `/opt/labnexus`, also point the unit at it:
   `sudo systemctl edit labnexus-deploy@coenraad.service` and add

   ```ini
   [Service]
   ExecStart=
   ExecStart=/path/to/checkout/deploy/autodeploy/labnexus-deploy.sh
   ```

3. **Install the units** and try a dry run first:

   ```bash
   sudo cp deploy/autodeploy/labnexus-deploy@.service deploy/autodeploy/labnexus-deploy@.timer /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo -u coenraad LABNEXUS_DEPLOY_STATE_DIR=/tmp/lnx-deploy-test \
     /opt/labnexus/deploy/autodeploy/labnexus-deploy.sh --dry-run
   sudo systemctl enable --now labnexus-deploy@coenraad.timer
   systemctl list-timers 'labnexus-deploy*'
   ```

The units are copied, not linked, so a change to them on `master` needs the
copy step again; the script itself always runs from the checkout.

## Day to day

| Want to | Do |
|---|---|
| Watch a deploy | `journalctl -u labnexus-deploy@coenraad -f` |
| Deploy now, not in 2 min | `sudo systemctl start labnexus-deploy@coenraad.service` |
| Deploy master even though CI failed | `sudo -u coenraad /opt/labnexus/deploy/autodeploy/labnexus-deploy.sh --force` |
| Pause auto-deploy | `sudo systemctl stop labnexus-deploy@coenraad.timer` (`start` to resume) |
| Roll back by hand | `git -C /opt/labnexus switch -C master <sha>` then `LABNEXUS_SERVER_VERSION=<sha> docker compose up -d` (images for the last two releases are still on disk) |

A commit that failed CI, failed to build or failed its health check is listed
in `/var/lib/labnexus-deploy/skipped` and is not retried; the next push to
master is. Delete the line to retry that commit.

## Not covered

- `compose-proxy.yml` and `compose-mail.yml` are never redeployed; restart
  them by hand when they change.
- New `.env` settings are not added for you. A commit that needs one should
  say so, and the health check catches an api that won't start without it.
- Database backups: take one before merging a migration you are unsure of.
