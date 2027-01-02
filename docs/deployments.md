# Deployments from GitHub

How a push to `dev` reaches the dev stage (`https://dev.tilee.app`) and a push to `main` the live installation (`https://tilee.app`), and how to set up the same for a fork. Each installation pulls: GitHub holds no key, token or secret of either machine, and nothing on GitHub can reach them.

## How a merge gets to a stage

Three parts:

1. **The job.** `.github/workflows/test.yml` runs its checks on every push to `dev` and `main`, of which "Hub suite" and "Browser suite" each sum up several jobs ("Browser suite, shard 1 of 4" and so on). For a push whose files are exactly those that a pull request of this repository passed every check with, the journeys included, they are not run again: the job "Checked before" compares the ids of git's trees and names the run that passed. For `main` only the run of the pull request that was merged counts. Beside them it runs the journeys (`e2e/journeys`), which no deployment waits for. When all the others passed, there or in that pull request, the job `Deploy to dev` (for `dev`) or `Deploy to prod` (for `main`) runs in the GitHub environment of the same short name (`dev`, `prod`). The environment's rules come first: only its branch may deploy to it, and `prod` may wait for an approval. The job has no rights (`permissions: {}`), uses no secret and no action. It runs only in the repository itself, where the variable with the stage's health address is set; never in a fork, never for a pull request, never when started by hand.
2. **The deployer** on the stage's machine (`tools/deploy/deploy`, from a timer every five minutes) reads the head of its branch from git and asks GitHub's public API whether that commit's deployment job started. Once it has, it deploys that commit ([What the deployer does](#what-the-deployer-does)).
3. **The wait.** The job itself only waits: it asks the stage's health address every 30 seconds until the hub there names the commit (`{"ok":true,"revision":"<commit>"}`), or `DEPLOY_WAIT_MINUTES` passed (200 when unset: longer than a deployer waits for nobody being busy), and ends as success or failure. GitHub's page shows that as the environment's deployment. It sees only the hub: what happened to the workspaces is in the deployer's log.

The health address names the running commit to anyone who asks, and for a public repository GitHub's page of deployments shows the same.

A newer push to the same branch ends the older commit's waiting job when its own starts: the deployer only ever takes the branch's head, so the older one would never come. Every pushed commit's checks still run to the end. When a newer push fails its checks, its job never starts, and the stage keeps what it runs.

## What the deployer does

`deploy run`, in this order; its log (`~/.local/state/tilee-deploy/<stage>/log`) says at which step it stopped and why, and each deployment's whole output is in `…/logs/`.

1. **The head.** `git ls-remote` of the repository for `refs/heads/<branch>`: the commit X. Nothing to do when X runs, or when it gave up on X (until `deploy run --force`). X is always the head from git: GitHub's API can only allow or delay deploying it, never name another commit.
2. **The request.** Without signing in, it asks GitHub's API for the runs of `.github/workflows/test.yml` for X, and takes only a run in this repository (not a fork), for a `push` of X to the branch. In that run's jobs, the job `Deploy to <stage>` for X must have started: running, or ended after its steps began. GitHub starts it only after every check passed and the environment's rules were met. Not yet, GitHub's rate limit used up, or no answer: the next run asks again; none of this counts as a failure of X. It asks only while a new head waits, and once per commit: one or two calls a run, at most 24 an hour for a stage, of the 60 an hour GitHub allows an address without sign-in. A run that ended without its job (a check failed) costs one call a run until it changes (a re-run).
3. **The tree.** It fetches exactly X by its id into a repository of its own (`…/repo.git`; git checks every object against its id) and refuses a tree that brings a file the installation keeps for itself (`DEPLOY_KEEP_FILES`: `.env`, `smtp-password` and the others `.gitignore` names). It stops for a person when a file of the installation folder differs from the tree it put there last (changed by hand), or when X would replace something in the folder that is not part of that tree: a file X brings that is there already, or a file or link where X has a folder.
4. **Busy, and room.** It asks the hub `busy` (`docker exec board-hub tilee-hub admin busy`: an agent run, a job, a sign-in or connection in progress, a take that waits, a routine due within 2 minutes). Busy, or the hub cannot say: it tries again at the next run, and gives up on X after `DEPLOY_BUSY_GIVE_UP_MINUTES`. The file systems of its state, the backups and Docker's data must each have `DEPLOY_MIN_FREE_GB` free (20 by default); less, or a size it cannot read, is "try later", said in the log.
5. **The images.** From a copy of X's tree (made readable for the images' own users, as a person's checkout is), with Docker's classic builder, as [running-a-server.md](running-a-server.md#without-the-buildx-plugin) says for a server: the hub with `--build-arg REVISION=X`, the workspace image, and the provisioner's, the embedding service's and the speech service's when `.env` uses them; tagged `board-<kind>:X`, not `latest`; the hub, provisioner, embedding and speech images labelled `org.opencontainers.image.revision=X`. A build that fails is tried again at the next run, `DEPLOY_MAX_FAILURES` times; the images of a build that failed part-way are removed. It refuses X when X's hub cannot read the database as it is ([Migrations](#migrations-and-going-back)).
6. **Busy again** (the builds take minutes), **the backup** (`scripts/backup` of the tree that runs now, into `DEPLOY_BACKUP_DIR`), **busy once more.** Every deployment makes a full backup: the hub's data, every workspace's repository and a dump of every database, as [running-a-server.md, Backups](running-a-server.md#backups) describes; the hub and each workspace are paused for the seconds their volume is read. The deployer keeps the newest `DEPLOY_KEEP_BACKUPS` (10 by default) of the backups it made itself (listed in `…/backups` of its state folder) and removes its older ones after a deployment that worked; a folder it did not make is never touched. `ls` of the backup folder shows them; change the setting to keep more or fewer.
7. **The switch.** It keeps a copy of the provisioner's state, tags the images that run as `:previous`, puts X's tree in place (changed files replaced, files X removed removed; what step 3 found it would replace was refused before; every other file of the folder is left alone), tags X's images as `:latest`, runs `scripts/up --no-build`, and waits until the hub is healthy in Docker's eyes, runs X's image and, with `DEPLOY_HEALTH_URL`, names X there.
8. **Going back.** When the hub is not healthy, it puts the `:previous` images and the tree before back, runs `scripts/up --no-build`, and gives up on X; unless a migration ran ([Migrations](#migrations-and-going-back)).
9. **The workspaces.** `scripts/update-workspaces`, marked as pending before it starts, so that a run killed meanwhile leaves them to the next one. Workspaces that were busy, or asleep without room to wake them (exit code 4), are tried again at the following runs; a workspace that stopped the update (exit code 5) is left to a person, as [running-a-server.md](running-a-server.md#updating) says.

It removes the commit tags of the images built two deployments ago, and the copy of the tree whenever a run ends. The classic builder also keeps an untagged image of every step of every stage, which nothing else removes (they filled a stage's disk in two days): the deployer notes the ids each of its builds prints (in `…/builds/` of its state folder) and, after every deployment, a build that failed or one it went back from, removes those of its builds that are untagged and unused, one by one, keeping only the newest build's as the next build's cache. So what stays is the commit tags of this and the last deployment, `:latest`, `:previous` and that cache; an image it did not build (a base image, one built by hand, anybody else's) is never removed. It touches only Docker objects named `board-…`, and only the installation folder, its own state folder and the backup folder; the state folder and the backup folder must be outside the installation folder. Two runs never work at once (a lock in its state folder); a run killed during the switch leaves a mark, and the next run stops for a person instead of taking half-switched images as the ones before (`deploy status` shows it; `deploy rollback` goes back, `deploy adopt <commit>` records what runs).

The deployer handles no secret of its own. What other programs say (the scripts, Docker, git) passes a filter before it is written anywhere: it takes out the product's tokens (`bw_`, `br_`, `bs_`, `bp_`, and any 43 characters of the shape of its codes and push addresses), GitHub's tokens, Anthropic's keys, Telegram bot tokens, bearer headers, PEM blocks and anything unprintable. A secret of another shape that a script prints would get through. The hub's reasons for being busy and the scripts' own output name people's handles and workspaces: they go to the deployer's log and its `logs/` (readable by the account alone), never to the terminal or the journal of the timer's unit, which get a line that points to the log.

## Stopping, forcing, going back

On the stage's machine, as the account that runs the stack (`deploy` is `~/.local/lib/tilee-deploy/deploy --config ~/.config/tilee-deploy/<stage>.env`):

| To | Do |
|---|---|
| see what runs, what the branch holds, what it waits for | `deploy status` (it asks git, not GitHub's API); the log |
| stop deployments for a while | `systemctl --user stop tilee-deploy@<stage>.timer` (`start` again later); for `prod`, also an approval rule on the environment and no click |
| stop one commit from going live | do not approve its `Deploy to prod`; or stop the timer until the next commit is on `main` |
| deploy now, past a give-up or a stop for a person | `deploy run --force` (the request of step 2 is still needed) |
| go back to the images and tree before the last deployment | `deploy rollback`; the commit left is not taken again, only a newer head |
| go back after a migration | restore the backup by hand ([running-a-server.md, Restoring](running-a-server.md#restoring); the log names the folder), then `deploy rollback --backup-restored` |
| go back to an older commit on purpose | revert on the branch: the revert is the new head and goes through the checks; the deployer refuses it if it would read the database across a migration |
| deploy by hand meanwhile ([running-a-server.md, Updating](running-a-server.md#updating)) | stop the timer first; afterwards `deploy adopt <the commit deployed by hand>`, or the next run stops for a person because the folder is not the tree it put there |

## Migrations and going back

The hub migrates its database forward only, one step per version of its schema (`crates/storage/src/directory/tables.rs`): a new database is made at the oldest version, `LOWEST_SCHEMA_VERSION`, the steps bring it to the newest, `SCHEMA_VERSION`, and a hub refuses a database from newer code (`hub.sqlite has schema version N, newer than this hub`) as well as one older than its `LOWEST_SCHEMA_VERSION`. So after a deployment whose hub ran a migration, the images before cannot start on the data as it is: going back means restoring the hub's data from the backup taken just before, which loses everything done since. The provisioner's state is the same: a provisioner reads one version of its state and refuses others.

The deployer therefore asks a hub image which versions it reads and which one the data has (`tilee-hub data-versions`, in a container of that image with the data volume and no network, answers `<the data's, or none> <newest> <oldest>`), and reads the version of the provisioner's state before and after. These reads fail closed: when one fails (Docker, a full disk, an answer that is not a number) while the data exists, nothing is compared as if it were fine.

- Before the switch, it refuses a commit whose hub knows an older schema than the data has, or reads only newer ones (given up on). A read that fails is a failure of this attempt: tried again at the next run, `DEPLOY_MAX_FAILURES` times.
- When going back, by itself or by `deploy rollback`, it refuses while the data is newer than what the images before know, and also when it cannot read the versions; it says which backup to restore. `deploy rollback --backup-restored` is the person's word that the backup from before is back: it still refuses while it can read a newer database, but it no longer stops at a read that fails.

The hub's record of takedowns, `/data/takedowns`, stays as it is when going back. A takedown lifted while the images before run (with their admin CLI, or straight in the database) is not in it, so the next deployment forward takes that thing down again at the hub's start and says so only in the hub's log (`takedown.restored`): look for that line after such a deployment and lift it again with the admin CLI that runs then. A backup holds an older copy of the record, and restoring by hand keeps the current one ([running-a-server.md, Restoring](running-a-server.md#restoring)).

The workspaces' own databases are each updated by their runner; the deployer never puts workspaces back.

## What the deployer trusts, and who could misuse it

The deployer runs as the account that runs the stack, whose Docker rights are root on its machine. It trusts:

- **Every commit that reaches the branch's head and passes the workflow**: it runs that commit's `scripts/up` and `scripts/update-workspaces` (and the `scripts/backup` of the commit before) and its images, with Docker's rights. Deploying code is trusting it.
- **GitHub**: to say over TLS what the branch's head is (git then checks every object against that id), and, through its API, whether the deployment job for that commit started. GitHub itself, or whoever could answer for `github.com` and `api.github.com`, could make it deploy any commit. `DEPLOY_API_URL` is GitHub's by default and exists for the tests' stand-in; never change it on a machine, because whoever answers there decides when the head is deployed.
- **Its own copy and its settings**, installed by a person from a commit they read. It never updates itself from the repository, so that a commit cannot change what the deployer accepts. Its settings file must be the account's own and writable by nobody else, is read and never run, and may name only the product's Docker objects (`board-…`).
- **The account's Docker, git, curl, Python 3 and flock**, and the base images and packages the Dockerfiles fetch (fixed by digest and version).

Who could do what:

- **Whoever controls the branch** (a push, a merged pull request, a stolen account with write access to it) has that stage: it runs whatever the branch holds, with Docker rights on its machine. A hostile commit deployed there has root on that machine for good: it can rewrite the deployer, its settings, its git folder and the images, and a later clean deployment does not remove that; the machine must be made again. Whoever can change `.github/workflows/test.yml` on the branch also chooses what the job named `Deploy to …` waits for, so it can start without checks, but only for that branch's head: the live deployer reads `main` alone. `main` therefore needs its own rules ([Settings of the repository](#settings-of-the-repository)); whoever can merge into `main` has the live installation, as with a deployment by hand.
- **A pull request from a fork** runs the workflow with a read-only token, no secret and no variables; the deploy jobs do not run for it. Its runs are for the event `pull_request` and the fork's repository, which the deployer never counts, and it cannot move the branch's head. What it can do is run code on GitHub's runners and propose a change a reviewer might miss: the approval of outside contributors' runs and the review are the defence.
- **Someone who can write to the repository but not to the branch** (a collaborator held off by the branch's rules, or a workflow run on another branch with a token that can write) cannot make a run of `test.yml` for a push to the branch, which only a push to it starts, and cannot change which commit is the head. A run for a pushed tag of the same name as the branch carries that name as its branch in GitHub's records too; its deployment job never runs, because the job's condition asks for the branch's full ref (`refs/heads/…`). They can re-run a run whose checks failed (if the re-run passes, the head is deployed, as if it had passed the first time) and cancel a waiting job (which delays nothing: the deployer looks only for the job's start). Records of deployments, which such a person can write through the API, are not what the deployer reads. With a changed workflow on a branch of their own they could leave the mark that a pull request passed (an artifact named after its tree) for files that did not, so that a push of these files to `dev` is deployed there unchecked; they cannot make that push where the rules keep them from `dev`, and for `main` only the mark of the merged pull request's own last commit counts, which that commit's own workflow left. A fork's mark never counts.
- **Someone on the dev stage's machine** (a workspace that broke out to its Docker, or a person with its account) can change that deployer's files and the tree it runs. The live installation is out of their reach only when the dev stage is another machine, or a virtual machine with no way to the live one: then the two deployers share nothing. If both machines leave through the same address, such a person can use up the 60 calls an hour GitHub allows that address and so delay the other's deployments, never cause one. A workspace can also keep the hub "busy" (a run that never ends): the deployer gives up after `DEPLOY_BUSY_GIVE_UP_MINUTES` and says why.
- **GitHub itself**: see above; it is trusted entirely.

When it refuses to go back after a failed deployment, nobody is told but its log, `deploy status` and the next run, which stops for a person; meanwhile the new images are `:latest`, so a workspace made in that time is made from the new image.

Not covered: a stolen account with admin rights on the repository (it can change the rules, the environments and the workflow on `main`; two-factor sign-in and few admins are the defence); a fault in git, Docker or the base images; and a race in which somebody starts a run in the seconds between the last `busy` and `scripts/up`.

## Installing a deployer

Commands for a person, on the stage's machine, as the account that runs the stack. Pick the commit to install from: one whose `tools/deploy/` you read.

1. The deployer, by the commit's id (git checks the files against it):

   ```sh
   C=<the commit you read>
   T="$(mktemp -d)"
   git init -q "$T" && git -C "$T" fetch -q --depth 1 https://github.com/andretheile/tilee.git "$C"
   git -C "$T" archive "$C" tools/deploy | tar -x -C "$T"
   mkdir -p ~/.local/lib/tilee-deploy ~/.config/tilee-deploy ~/.config/systemd/user
   install -m 0755 "$T/tools/deploy/deploy" ~/.local/lib/tilee-deploy/deploy
   install -m 0644 "$T/tools/deploy/tilee-deploy@.service" "$T/tools/deploy/tilee-deploy@.timer" ~/.config/systemd/user/
   install -m 0600 "$T/tools/deploy/prod.env.example" ~/.config/tilee-deploy/prod.env   # dev.env.example for the dev stage
   rm -rf "$T"
   ```

   Read the settings file and change what differs on your machine (the repository, the folders, the health address, the role).

2. The role of the machine, which the settings' `DEPLOY_ROLE` must match, and which must match the stage: the file `/etc/board-role` says `stage` on a dev stage's machine (`echo stage | sudo tee /etc/board-role`) and `server` on the live server. The deployer refuses to run when the file is missing, says something else, or the stage does not fit the role (`dev` only with `stage`, `prod` only with `server`). An operator without root may keep the file in the account's own configuration folder and name it in `DEPLOY_ROLE_FILE` (`echo server > ~/.config/tilee-deploy/role`).

3. Adopt the installation: the folder must hold the tree of a commit of the repository. Deploy that commit by hand once ([running-a-server.md, Updating](running-a-server.md#updating)), then:

   ```sh
   ~/.local/lib/tilee-deploy/deploy --config ~/.config/tilee-deploy/prod.env adopt <that commit>   # a commit of the stage's branch
   ~/.local/lib/tilee-deploy/deploy --config ~/.config/tilee-deploy/prod.env status
   ```

   `adopt` takes only a commit in the history of the stage's branch (it fetches the branch whole into a folder of its own and checks), whose tree it accepts as in step 3 above. It lists every file of the folder that differs from the commit; a deployment refuses to run until none does.

4. One run by hand, then the timer:

   ```sh
   ~/.local/lib/tilee-deploy/deploy --config ~/.config/tilee-deploy/prod.env run
   systemctl --user daemon-reload
   systemctl --user enable --now tilee-deploy@prod.timer
   loginctl show-user "$USER" -p Linger      # "Linger=yes": the timer runs while nobody is signed in
   ```

   Without lingering (`loginctl enable-linger` may need an administrator), the same from the account's crontab:

   ```
   */5 * * * * $HOME/.local/lib/tilee-deploy/deploy --config $HOME/.config/tilee-deploy/prod.env run >/dev/null 2>&1
   ```

5. Afterwards `deploy status` and the log say what it did. An update of the deployer itself is step 1 again with a newer commit you read; a deployment never changes it. A deployer from before 0.7.2 knows the compose files of search and speech only by their old names, so install the newer one before you change `COMPOSE_FILE` in `.env` ([running-a-server.md, Updating](running-a-server.md#updating)).

The machine needs bash 4 or later, git, Python 3, curl, flock (util-linux), Docker as for a hub, and reach to `github.com` and `api.github.com`.

### Settings

A file of `NAME=value` lines; `~/` at the start of a value is the account's home.

| Setting | Default | What |
|---|---|---|
| `DEPLOY_STAGE` | (required) | `dev` or `prod`: names the job (`Deploy to <stage>`), the state folder and the default branch |
| `DEPLOY_REPOSITORY` | (required) | `owner/name` on GitHub |
| `DEPLOY_BRANCH` | `dev` or `main` | The branch whose head is deployed |
| `DEPLOY_WORKFLOW`, `DEPLOY_JOB` | `test.yml`, `Deploy to <stage>` | The workflow file and the name of its deployment job |
| `DEPLOY_INSTALL_DIR` | (required) | The folder the stack runs from, with its `.env` |
| `DEPLOY_BACKUP_DIR` | (required) | Where `scripts/backup` writes before each deployment |
| `DEPLOY_ROLE`, `DEPLOY_ROLE_FILE` | (required), `/etc/board-role` | `stage` (for `dev`) or `server` (for `prod`); the file must exist and say the same |
| `DEPLOY_HEALTH_URL` | none | The hub's health address, which must name the commit after the switch |
| `DEPLOY_HEALTH_SECONDS` | 180 | How long the hub may take to become healthy |
| `DEPLOY_BUSY_GIVE_UP_MINUTES` | 180 | How long it waits for nobody being busy before it gives up on a commit |
| `DEPLOY_KEEP_BACKUPS` | 10 | How many of the backups it made itself it keeps (1 or more) |
| `DEPLOY_MIN_FREE_GB` | 20 | Free room needed on the file systems of the state, the backups and Docker's data before it builds |
| `DEPLOY_MAX_FAILURES` | 5 | Failures that may pass by themselves (a fetch, a build, the backup) before it gives up on a commit |
| `DEPLOY_KEEP_FILES` | `.env smtp-password telegram-token gallery-app-key.pem oidc.json metrics-token events-token privacy.md imprint.md terms.md model-key models workspace-token copies` | Files of the installation that a commit must never bring |
| `DEPLOY_STATE_DIR` | `~/.local/state/tilee-deploy/<stage>` | Its state, its log and its lock; outside the installation folder, as the backup folder |
| `DEPLOY_COMPOSE_PROJECT`, `DEPLOY_HUB_CONTAINER`, `DEPLOY_PROVISIONER_CONTAINER`, `DEPLOY_HUB_VOLUME`, `DEPLOY_PROVISIONER_VOLUME` | `board`, `board-hub`, `board-provisioner`, `board-hub-data`, `board-provisioner-state` | The installation's Compose project and Docker objects; only names `board-…` are accepted |
| `DEPLOY_GIT_URL`, `DEPLOY_API_URL` | `https://github.com/<repository>.git`, `https://api.github.com` | For the tests' stand-ins only |

## Settings of the repository

What the deployment relies on, set by the repository's owner:

| Setting | Value | Why |
|---|---|---|
| Rules (rulesets) for `main` | changes only by pull request, whose six checks of `test.yml` passed ("Types and build", "Rust", "Hub suite", "Runner suite", "Provisioner suite and gallery" and "Browser suite", which sums up the shards: require that one and not the shards, whose number may change); no force push, no deletion. An approval only where someone other than the author can give it: GitHub does not let authors approve their own, so a repository with one maintainer goes without | `main` is what the live installation runs |
| Rules for `dev` | no force push, no deletion; the owner may push directly | `dev` is what the dev stage runs; a forced push could make a commit that never passed the checks its head |
| Rules for the tags `v*` | no change and no deletion; creating one only for those who may publish a release | a version tag publishes signed images ([running-a-server.md, Official builds](running-a-server.md#official-builds)), and its run takes the workflow from the tag's own commit: whoever can make such a tag can sign as a release |
| The packages `tilee-hub`, `tilee-workspace`, `tilee-provisioner` and `tilee-server` | public | servers fetch them without an account. GitHub makes a new package private: its owner makes it public after the first release that has it |
| Release immutability | off | the release workflow adds the checksums to a release's page after it is published |
| Environments `dev` and `prod` | `dev`: deployment branch `dev` only; `prod`: deployment branch `main` only, and a required reviewer if every deployment is to wait for a click | the deployment job of a stage can start only for its branch, and the live one only after the approval, if set |
| Variables (Settings, Secrets and variables, Actions, Variables) | `DEV_HEALTH_URL=https://dev.tilee.app/api/health`, `PROD_HEALTH_URL=https://tilee.app/api/health`; optionally `DEPLOY_WAIT_MINUTES` (1 to 230, 200 when unset) | a deploy job runs only where its variable is set: in this repository, not in a fork. No secret is needed |
| Actions, General, Workflow permissions | read repository contents | every job asks for what it needs; the deploy jobs for nothing |
| Actions, General, Fork pull request workflows | "Require approval for all external contributors" | an outside contributor's workflow runs code on GitHub's runners; a person looks first |
| Two-factor sign-in, few admins | for every account with write access | an account with admin rights can change every rule above |

For a fork: the same, with your repository in the settings files and your health addresses in the variables.
