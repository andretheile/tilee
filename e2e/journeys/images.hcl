# The five images of a Tilee for the journeys on GitHub (the jobs "Journeys" of test.yml), built side by
# side: two of them compile Rust. Layers that a change left alone come from GitHub's cache, where runs for
# dev put them: the workspace's from workspace-image.yml, the hub's from hub-image.yml, the other two from
# "Layers of the images" of test.yml. On your own machine `pnpm journeys` builds the images by itself
# (support/run.ts), which has the same list.
#
# The paths are the repository's: docker buildx bake --file e2e/journeys/images.hcl, from its root.
group "default" {
  targets = ["hub", "link", "provisioner", "server", "workspace"]
}

target "hub" {
  dockerfile = "docker/hub.Dockerfile"
  tags       = ["tilee-hub:journeys"]
  cache-from = ["type=gha,scope=hub-amd64"]
}

target "link" {
  dockerfile = "docker/link.Dockerfile"
  tags       = ["tilee-link:journeys"]
  cache-from = ["type=gha,scope=link-amd64"]
}

target "provisioner" {
  dockerfile = "docker/provisioner.Dockerfile"
  tags       = ["tilee-provisioner:journeys"]
  cache-from = ["type=gha,scope=provisioner-amd64"]
}

# Two scripts' worth of copying on Debian: no cache of its own.
target "server" {
  dockerfile = "docker/server.Dockerfile"
  tags       = ["tilee-server:journeys"]
}

# Without an agent program, as workspace-image.yml builds it: the journeys bring stand-ins.
target "workspace" {
  dockerfile = "docker/workspace.Dockerfile"
  args = {
    WITH_CLAUDE      = "0"
    WITH_CODEX       = "0"
    WITH_GROK        = "0"
    WITH_ANTIGRAVITY = "0"
    WITH_COPILOT     = "0"
    WITH_OPENCODE    = "0"
  }
  tags       = ["tilee-workspace:journeys"]
  cache-from = ["type=gha,scope=workspace-amd64"]
}
