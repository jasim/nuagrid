# Publishing

This repository publishes one package, `@nuagrid/grid`, to npm. The workspace
root, the documentation site (`site`) and the example
(`@nuagrid/example-plain-vite`) are private and never published; Changesets
ignores the site and the example.

Versions are managed with [Changesets](https://github.com/changesets/changesets).
The release commands live in `scripts/release.mjs` and follow the contract of
the release train in `sapporta-devtools`, so a release can run from this
repository alone or as part of the train.

## Describe each change

When a change to `packages/grid` should reach users, add a changeset in the
same commit:

```sh
pnpm changeset
```

Pick `@nuagrid/grid`, the bump (`patch`, `minor` or `major`), and write the
summary that will go into `packages/grid/CHANGELOG.md`.

## Release

1. Log in to npm once with `npm login`. An account that signs in with a
   passkey needs no OTP code.

2. See what a release would contain:

   ```sh
   pnpm release:status
   ```

   It prints one JSON object: for each published package, the version in the
   checkout, whether that version is already on npm, its dependency names,
   the bump the pending changesets give it (`pendingBump`), and the commits
   since the last release that no changeset describes (`unnamedChanges`). The
   last release is the last commit whose subject starts with
   "Version packages".

3. Apply the pending changesets:

   ```sh
   pnpm release:version
   ```

   This runs `changeset version`, which bumps `packages/grid/package.json`,
   writes `CHANGELOG.md` and deletes the changeset files, and then refreshes
   the lockfile. Review the diff and commit it as
   `Version packages for release`.

4. Publish:

   ```sh
   pnpm release:publish
   ```

   It stops while `.changeset/` still holds changesets. It checks npm for the
   package's exact version and does nothing when it is already there.
   Otherwise it builds, type-checks and tests the workspace, publishes from
   `packages/grid` with `pnpm publish` (stdin stays on the terminal so npm can
   run its browser or passkey login), and creates the annotated tag
   `@nuagrid/grid@<version>`. If a release fails partway, run it again.

   To check the publish path without uploading:

   ```sh
   node scripts/release.mjs publish --dry-run
   ```

5. Push the commit and the tag:

   ```sh
   git push --follow-tags
   ```

Before a release it is worth checking the tarball:

```sh
pnpm --filter @nuagrid/grid pack --dry-run
```

It should hold `dist/`, `src/`, `package.json`, `README.md`
and `LICENSE`.

## The release train

The release train in `sapporta-devtools` releases several repositories in
dependency order. It runs `release:status`, `release:version` and
`release:publish` here, writes the changesets you choose, commits
"Version packages for release" and pushes with `--follow-tags`. This
repository depends on no other repository in the train, so it is released in
the first layer, before Sapporta, whose `@sapporta/frontend` depends on
`@nuagrid/grid`. To take part, the train's `release-train.repos.json` needs an
entry for this repository:

```json
{ "name": "nuagrid", "dir": "../nuagrid" }
```

This repository is not a consumer of another repository in the train, so it
has no `release:pin` or `release:link` script.
