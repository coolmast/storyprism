# Which version is running

The sidebar footer shows the running build (for example `v0.2.0` or
`v0.2.0-3-gabc1234`), `GET /api/version` returns `{ version, commit }`, and the
`server-start` log line carries both. A bug report with a screenshot or a log
therefore says which build it came from.

- **Docker image:** the build arguments `STORYPRISM_VERSION` (release tag or
  branch name) and `GIT_SHA` are written into the image's environment by the
  `Dockerfile`. Without them the footer shows `dev`.
- **Local run:** with no environment variables the server asks git
  (`git describe --tags --always --dirty`).

## One-time CI change (maintainer)

The image build has to pass the two arguments. In `.github/workflows/docker.yml`,
step `docker/build-push-action`, add:

```yaml
          build-args: |
            STORYPRISM_VERSION=${{ github.ref_name }}
            GIT_SHA=${{ github.sha }}
```

(Agents cannot edit workflow files; see `AGENTS.md`.)
