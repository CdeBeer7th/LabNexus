# Auto-deploy on push to master

Once it is set up, the server redeploys itself. When a commit lands on `master`
and that commit's **CI** workflow passes, a timer on the server picks it up
within about two minutes. It rebuilds and restarts the app tier
(`compose.yml`), checks that the api answers `/health`, and rolls back if it
doesn't. Traefik and the mail stack are never touched.

- [Set it up (one time, about 15 minutes)](#set-it-up-step-by-step)
- [Day to day](#day-to-day)
- [When something goes wrong](#when-something-goes-wrong)
- [How it works](#how-it-works)

---

## Set it up, step by step

Do every step on the server, in one terminal session, as the user that
normally runs `docker compose` for LabNexus. Each step says what you should
see. If you see something else, stop and use the "If not" line. Don't skip
ahead.

Commands that need `sudo` are marked. Every other command runs as your normal
user.

### Step 1: Find the checkout the site runs from

The running api container records which folder and compose files started it:

```bash
docker inspect "$(docker ps -q --filter label=com.docker.compose.service=api | head -n1)" \
  --format 'dir={{index .Config.Labels "com.docker.compose.project.working_dir"}}
files={{index .Config.Labels "com.docker.compose.project.config_files"}}'
```

You should see two lines, for example:

```
dir=/home/coenraad/LabNexus
files=/home/coenraad/LabNexus/compose.yml
```

`files` may also show `compose-allinone.yml`. Either is fine.

Save the folder for the next steps. Use your own `dir=` value:

```bash
export LNX_DIR=/home/coenraad/LabNexus     # ← your dir= value
cd "$LNX_DIR"
```

**If not:** `"docker inspect" requires at least 1 argument` means no api
container is running. Start the stack the way you normally do, then repeat
this step.

### Step 2: Check the user and the tools

```bash
export LNX_USER="$(stat -c %U "$LNX_DIR")"
echo "$LNX_USER"
id -nG "$LNX_USER" | tr ' ' '\n' | grep -x docker
command -v git curl python3 flock
docker compose version
```

You should see:

- your user name;
- `docker`;
- four paths, one each for git, curl, python3 and flock;
- `Docker Compose version v2…`.

**If not:**

- **`docker` is missing:** run `sudo usermod -aG docker "$LNX_USER"` (sudo), log
  out and back in, then repeat Steps 1 and 2.
- **A tool is missing:** install it, for example
  `sudo apt install python3 util-linux curl` (sudo). `flock` comes with
  `util-linux`.

### Step 3: Point git at GitHub over HTTPS

```bash
git remote -v
```

You should see `origin` pointing at `https://github.com/CdeBeer7th/LabNexus.git`
for both fetch and push. That is what the deployer fetches.

**If not:**

- **`origin` is `git@github.com:CdeBeer7th/LabNexus.git` (SSH):** the timer runs
  without your SSH agent, so its fetches can fail. Make fetches use HTTPS and
  keep pushes over SSH:

  ```bash
  git remote set-url origin https://github.com/CdeBeer7th/LabNexus.git
  git remote set-url --push origin git@github.com:CdeBeer7th/LabNexus.git
  ```

- **`origin` points somewhere else (for example the old GitLab repo):** add
  GitHub as its own remote, and remember to set `LABNEXUS_DEPLOY_REMOTE=github`
  in Step 8:

  ```bash
  git remote add github https://github.com/CdeBeer7th/LabNexus.git
  ```

Then check that both the repo and the plate-parsers submodule can be fetched
without a password. If you added `github` above, use `github` in place of
`origin` from here on:

```bash
GIT_TERMINAL_PROMPT=0 git fetch origin master && git log -1 --oneline origin/master
GIT_TERMINAL_PROMPT=0 git ls-remote "$(git config -f .gitmodules --get-regexp 'submodule\..*\.url' | awk '{print $2}')" HEAD
```

You should see a commit line, then a 40-character hash followed by `HEAD`.

**If not:** `could not read Username` on the second command means the
submodule repo needs a login from this server. Stop here and sort that out
first: make the repo public, or give the server a read-only deploy key for it.
The deployer can't work around it.

### Step 4: Put the checkout on the latest master

```bash
git status --short --untracked-files=no
```

You should see no output.

**If not:** those files were edited on the server. Look at the changes with
`git diff`. Commit anything worth keeping, or park it with `git stash`. The
deployer refuses to run over edits because it would overwrite them. Untracked
files such as `.env` and `letsencrypt/` don't matter.

Then:

```bash
git switch master            # if this fails: git switch -c master --track origin/master
git pull --ff-only
git submodule update --init labnexus_plate_parsers
ls deploy/autodeploy/labnexus-deploy.sh
```

You should see the path printed back on the last line.

### Step 5: Deploy this version once by hand

The deployer only acts when `master` moves. The checkout is now at `master`,
but the running containers may still be from older code, so build them once
yourself. This is also the first production run of the Python 3.14 image.

```bash
docker compose -f compose.yml up -d --build
docker compose -f compose.yml exec -T api python -c \
  "import os, urllib.request; print(urllib.request.urlopen('http://127.0.0.1:%s/health' % os.environ.get('LABNEXUS_SERVER_PORT', '8000')).status)"
```

The build can take several minutes. The last command should print `200`. If
the api is still starting, wait 30 seconds and run it again.

**If not:** run `docker compose -f compose.yml logs --tail=80 api` and look
for the error. Don't go on to the next step until this prints `200`.

### Step 6: Try the deployer by hand (changes nothing)

```bash
LABNEXUS_DEPLOY_DIR="$LNX_DIR" LABNEXUS_DEPLOY_STATE_DIR=/tmp/lnx-dry \
  "$LNX_DIR/deploy/autodeploy/labnexus-deploy.sh" --dry-run
```

You should see `dry run: already at origin/master (<sha>); nothing to deploy`.
If you used a `github` remote, add `LABNEXUS_DEPLOY_REMOTE=github` at the start
of that command.

Then check that the server can read CI results from GitHub:

```bash
curl -fsS "https://api.github.com/repos/CdeBeer7th/LabNexus/actions/runs?branch=master&event=push&per_page=1" \
  | python3 -c 'import json, sys; r = json.load(sys.stdin)["workflow_runs"][0]; print(r["name"], r["head_sha"][:12], r["status"], r["conclusion"])'
```

You should see `CI <sha> completed success`, or `in_progress None` if CI is
running right now.

### Step 7: Install the timer (sudo)

```bash
sudo cp "$LNX_DIR"/deploy/autodeploy/labnexus-deploy@.service \
        "$LNX_DIR"/deploy/autodeploy/labnexus-deploy@.timer /etc/systemd/system/
```

### Step 8: Tell the timer where the checkout is (sudo)

These commands work whatever `$LNX_DIR` is:

```bash
printf 'LABNEXUS_DEPLOY_DIR=%s\n' "$LNX_DIR" | sudo tee /etc/labnexus-deploy.env
sudo mkdir -p /etc/systemd/system/labnexus-deploy@.service.d
printf '[Service]\nExecStart=\nExecStart=%s/deploy/autodeploy/labnexus-deploy.sh\n' "$LNX_DIR" \
  | sudo tee /etc/systemd/system/labnexus-deploy@.service.d/path.conf
```

If you added a `github` remote in Step 3, also run:

```bash
echo 'LABNEXUS_DEPLOY_REMOTE=github' | sudo tee -a /etc/labnexus-deploy.env
```

Then reload systemd:

```bash
sudo systemctl daemon-reload
```

### Step 9: Run it once through systemd (sudo)

```bash
sudo systemctl start "labnexus-deploy@$LNX_USER.service"
systemctl status "labnexus-deploy@$LNX_USER.service" --no-pager | head -n 8
```

You should see `Active: inactive (dead)` and `status=0/SUCCESS`, or the word
`Finished`. Nothing is deployed, because the checkout is already at master.

**If not:** see [When something goes wrong](#when-something-goes-wrong).
`journalctl -u "labnexus-deploy@$LNX_USER" -n 30 --no-pager` shows why.

### Step 10: Switch it on (sudo)

```bash
sudo systemctl enable --now "labnexus-deploy@$LNX_USER.timer"
systemctl list-timers 'labnexus-deploy*' --no-pager
```

You should see one timer whose `NEXT` time is within the next two minutes.
From now on it survives reboots.

### Step 11: Watch the first automatic deploy

The next time something is merged into `master`, watch it go out:

```bash
journalctl -u "labnexus-deploy@$LNX_USER" -f
```

While CI runs, you should see `CI not finished for … will check again` every
two minutes. Then you should see, in order:

1. `CI passed for …; deploying`
2. `building images for …`
3. `starting app tier at …`
4. `deployed …; api healthy`

Press Ctrl+C to stop watching. Watching doesn't affect the deploy.

---

## Day to day

Replace `$LNX_USER` and `$LNX_DIR` with your values in a new terminal, or
export them again as in Steps 1 and 2.

| Want to | Run |
|---|---|
| See what it did | `journalctl -u labnexus-deploy@$LNX_USER --since today` |
| Deploy now, without waiting up to 2 min | `sudo systemctl start labnexus-deploy@$LNX_USER.service` |
| Deploy master even though CI failed | `$LNX_DIR/deploy/autodeploy/labnexus-deploy.sh --force` (as `$LNX_USER`) |
| Pause automatic deploys | `sudo systemctl stop labnexus-deploy@$LNX_USER.timer` (and `start` to resume) |
| Turn it off for good | `sudo systemctl disable --now labnexus-deploy@$LNX_USER.timer` |
| Retry a commit it skipped | delete that commit's line from `/var/lib/labnexus-deploy/skipped` |
| Roll back by hand | `git -C $LNX_DIR switch -C master <sha>` then `cd $LNX_DIR && LABNEXUS_SERVER_VERSION=<sha> docker compose -f compose.yml up -d` (images for the last two releases are kept) |

When `deploy/autodeploy/labnexus-deploy@.service` or `.timer` changes on
master, repeat Step 7 and `sudo systemctl daemon-reload`. The script itself
always runs from the checkout, so changes to it need nothing.

`labnexus-deploy@USER.service.example` and `.timer.example` are inert,
self-contained alternatives to the template plus the Step 8 drop-in, with
`<USER>` and `<CHECKOUT>` placeholders. systemd ignores them as they are. Use
one setup or the other, never both.

## When something goes wrong

Every message below comes from `journalctl -u labnexus-deploy@$LNX_USER`.

| You see | What it means | Do |
|---|---|---|
| `uncommitted changes to tracked files` | Someone edited files in the checkout | `git -C $LNX_DIR status`, then commit or `git stash` them |
| `deploy dir … not found` | Wrong path in `/etc/labnexus-deploy.env` | Redo Step 8 |
| `status=203/EXEC` | Wrong path in the drop-in | Redo Step 8 |
| `permission denied … docker.sock` | User not in the `docker` group | Step 2, then `sudo systemctl restart labnexus-deploy@$LNX_USER.timer` |
| `could not read Username` | A repo needs a login | Step 3 |
| `CI failed for …; skipping this commit` | That commit's CI failed on GitHub | Fix it on master; the next green push deploys |
| `image build failed … the running site was not touched` | The build broke on the server but not in CI (often disk space: `docker system df`) | Fix the cause, then delete that commit's line from `/var/lib/labnexus-deploy/skipped` |
| `failed its health check; rolled back to …` | The new version didn't answer `/health`; the old one is back | The api log lines just above say why |
| `not rolling back: … added database migrations` | The new version is down, and the old one can't run on the upgraded database | Fix forward on master, or roll back by hand after restoring a database backup |
| `another deploy is running` | A build is still going when the next check comes round | Nothing |

## How it works

[`labnexus-deploy.sh`](labnexus-deploy.sh) runs from the timer:

1. It runs `git fetch`. If the checkout is already at `origin/master`, it stops
   there, which is almost every run.
2. It asks GitHub's public API about the **CI** workflow run for that commit.
   While CI is running it tries again on the next check. If CI failed, it
   skips the commit until master moves again. A re-run that passes is picked
   up.
3. It fast-forwards the checkout, which stays on `master`, and the submodule.
4. It runs `docker compose -f compose.yml build`. The running site is
   untouched until the build succeeds.
5. It runs `docker compose -f compose.yml up -d`. This touches the app tier
   only, never passes `--remove-orphans`, and tags images with the commit,
   keeping the last two releases.
6. It waits up to 3 minutes for `/health`. If the api doesn't answer, it rolls
   back to the previous commit, unless the new commit added a database
   migration. Startup has then already upgraded the schema, and old code can't
   start on it, so it stops and logs instead.

**Why pull, not push.** The server sits on a home connection behind DDNS, and
this repo is public. If GitHub Actions pushed the deploy, it would need SSH
open to the internet and a key to the server stored in GitHub. A self-hosted
runner on a public repo can be made to run code from fork pull requests.
Polling needs no open port and no secret, at the cost of up to two minutes'
delay.

**What it doesn't do.** It doesn't restart `compose-proxy.yml` or
`compose-mail.yml`, it doesn't add new `.env` settings for you, and it doesn't
back up the database. Take a backup before merging a migration you're unsure
of.

All settings are optional. They live in `/etc/labnexus-deploy.env`; see
[`labnexus-deploy.env.example`](labnexus-deploy.env.example).
