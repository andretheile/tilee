# Tilee Server, tried

One test that does what somebody at home does: opens the installer ([`crates/installer`](../../crates/installer)), lets it install Docker, clicks through its questions, takes the invitation, and has a board; then looks after it in the tabs: checks it, makes an invitation, changes its name, reads a log, stops and starts it, has a Docker Desktop that was set otherwise start in the background, or the small Linux on Windows replaced by a new one, makes a backup, brings it back and signs in again, makes an encrypted copy in a folder, and removes all of it again. In the middle it closes the page and opens the program again, as people do, and looks whether Docker or Windows opened a window of its own. On Windows it does all of that in the program's own window, for which the workflow opens the window's engine to it, elsewhere on its page in Playwright's browser. Nothing is replaced. It turns the computer it runs on into a Tilee, so it belongs on one that is there for that: `.github/workflows/installer.yml` runs it on GitHub's machines with macOS, Windows and Linux, from which Docker is removed before.

A second test does what somebody does whose computer has Tilee from an earlier release: it sets up 0.6.8, opens the program again, and that fetches the newest setup by itself, with which all of it goes away. As long as the newest release is one from before 0.6.16, that setup has a menu and the window no tabs, so the test takes either way. The workflow has a job of its own for it, on Windows, which builds the program alone and needs no images but the published ones.

A third one is for a Windows whose Tilee is in Docker Desktop. The program of 0.6.17 sets it up there, for the home network. Then the new one, with `TILEE_OWN_LINUX=on`, has Docker Desktop start in the background, moves everything into the small Linux, and deletes what is left: the address stays the same, whoever was signed in still is, and their workspace has its files. In between it starts another Docker in a Linux of its own in WSL, and looks whether the hub and the workspace still reach each other. At the end it presses "Renew the Linux", and everything is there in the new one, also after that was started again. Of the tests in the workflow only this one has a small Linux.

```sh
docker save board-hub board-provisioner board-server board-workspace -o images.tar
INSTALLER=target/release/tilee-server INSTALLER_IMAGES=images.tar pnpm exec playwright test -c e2e/installer/playwright.config.ts
```

| Variable | What it is |
|---|---|
| `INSTALLER` | The program. Without it the test is left out |
| `INSTALLER_EARLIER` | On Windows, the program of 0.6.17 or an earlier one, which still takes Docker Desktop. Without it the third test is left out |
| `TILEE_OWN_LINUX` | `on` has the program make a small Linux of its own on Windows in place of Docker Desktop, in the other tests too |
| `INSTALLER_IMAGES` | An archive of `docker save` with `board-hub`, `board-provisioner`, `board-server` and `board-workspace`. It is loaded once the installer has installed Docker; where Docker is there already, they have to be in it. Without it, the installer fetches the newest release's, as it does for everybody |

After a release, try what people download now: start the workflow "Installers" by hand with `published` (Actions, Installers, Run workflow). It builds nothing and takes the installers from where `/selfhost` links to, and these fetch the release's signed images.

The window of a Mac cannot be clicked through by Playwright, so `on-a-mac.sh` opens the application, looks whether its window shows the page, opens it a second time and closes it. GitHub's Macs with Apple's own processors run no Docker Desktop, so there that is all. The pictures of the screen are among the workflow's artifacts.

What it cannot show: the warning of macOS and Windows about a program they do not know, and the windows in which they ask for a password. On GitHub's machines both are switched off, as nobody sits there.
