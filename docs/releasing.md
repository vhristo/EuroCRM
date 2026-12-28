# Releasing a version

Pushing a version tag publishes the image to [Docker Hub](https://hub.docker.com/r/vhristo/eurocrm), for Intel/AMD (`amd64`) and ARM (`arm64`) computers. GitHub does the work, in `.github/workflows/release.yml`.

---

## Setting it up once

1. On Docker Hub, open **Account settings → Personal access tokens** and create one with **Read & Write** permission.
2. On GitHub, open the repository's **Settings → Secrets and variables → Actions**, choose **New repository secret**, name it `DOCKERHUB_TOKEN` and paste the token.

When the token expires, create a new one and replace the secret.

---

## Publishing a version

Everything that belongs to it has to be merged into `main`, and the checks there have to pass.

```bash
git switch main && git pull
git tag v0.4.0
git push origin v0.4.0
```

Versions have three numbers. Raise the last one for fixes, and the middle one for new features or anything people have to do when they update.

It takes about 10 minutes, under **Actions → Release** on GitHub:

1. It checks that the version is new and the commit is on `main`.
2. All tests run again.
3. Both images are built, each on a computer of its kind, and tested: as a new installation, and on `amd64` also as an update from the current `latest`.
4. Only then do they get the version number and `latest`.

If something fails, nothing changes for users. For a temporary problem, use **Re-run failed jobs**. Otherwise fix it on `main`, then delete the tag and create it again:

```bash
git push --delete origin v0.4.0 && git tag --delete v0.4.0
```

A version that is on Docker Hub is never replaced. If it has a problem, publish a new one.

Afterwards, update the description on Docker Hub by hand: the versions in it, and what people need to know when they update.

---

## Related

- [Deployment](./deployment.md)
- [Verification suites](../scripts/verify/README.md)
