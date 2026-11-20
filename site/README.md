# Nuagrid documentation site

The documentation site for `@nuagrid/grid`, built with Astro, Starlight and
`nuaj-agent-docs` (every page is also served as Markdown, with `llms.txt`
indexes).

```sh
pnpm install              # from the repository root
pnpm --filter site dev    # http://localhost:4321
pnpm --filter site build  # static output in site/dist
```

## Layout

- `src/content/docs/` — the guides and reference, at the root of the site:
  `/start/…`, `/guides/…`, `/reference/…`. Every page must be listed in
  `sidebar.mjs`, and must have a `title` and `description`; the build fails
  otherwise.
- `src/pages/index.astro` — the site index, with the basic demo and the
  feature index.
- `src/components/grid-catalog/` — the eighteen live feature demos; see its
  README. A guide places one with a `<!-- grid-demo: <id> -->` line, which
  `src/components/overrides/MarkdownContent.astro` replaces with the demo.
- `src/components/grid-page/` — the demo frame (`CodeAndGrid.astro`), the demo
  registry (`catalog.ts`, `GridDemo.astro`) and the index-page demo.
- `src/styles/site.css` — the site stylesheet.
- `redirects-from-sapporta.json` — old sapporta.com `/grid/…` paths mapped to
  their paths on this site, for the Sapporta site to serve as redirects.

The public origin is set in one place, `astro.config.mjs`, from the
`NUAGRID_SITE_ORIGIN` environment variable (default `https://nuagrid.dev`).

## The grid dependency

**Temporary:** `@nuagrid/grid` is linked from a Sapporta checkout
(`link:../../sapporta/.claude/worktrees/nuagrid/packages/nuagrid` in
`package.json`), and the site builds against that checkout's `dist/`. Once the
grid package is moved into this repository as `packages/grid`, change the
dependency to `"@nuagrid/grid": "workspace:*"` and remove the workarounds that
the link needs:

- `resolve.dedupe` in `astro.config.mjs`;
- `src/styles/grid-legacy-tokens.css` and the `@source` line in
  `src/styles/site.css`, which supply the `--sap-*` tokens and Sapporta UI
  classes the current grid build still reads. They go once the grid ships its
  own `--nua-*` tokens in plain CSS. Tailwind can go too, if
  `nuaj-agent-docs/theme.css` no longer needs it.

## TODO

- Port the generated API reference (`packages/api-reference` in the Sapporta
  homepage repository, which produced `/api-reference/llms.txt` and a Markdown
  page per export path) for the `@nuagrid/grid` export paths only.
- The guides still name `--sap-grid-*` and `--sap-*` CSS variables and
  `text-sap-*` / `h-sap-*` Tailwind tiers; update them when the grid's tokens
  are renamed.
- `src/components/grid-message.tsx` is not used by any demo yet.
