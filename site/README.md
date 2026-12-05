# Nuagrid documentation site

The documentation site for `@nuagrid/grid`, built with Astro, Starlight and
`nuaj-agent-docs` (every page is also served as Markdown, with `llms.txt`
indexes).

```sh
pnpm install      # from the repository root
pnpm site:dev     # builds the grid, then http://localhost:4321
pnpm site:build   # builds the grid, then static output in site/dist
```

## Layout

- `src/content/docs/` — the guides and reference, at the root of the site:
  `/start/…`, `/guides/…`, `/reference/…`. Every page must be listed in
  `sidebar.mjs`, and must have a `title` and `description`; the build fails
  otherwise.
- `src/pages/index.astro` — the landing page's text, outside the docs frame.
  `landing-research.md` explains its order. Its frame is
  `src/layouts/Landing.astro` and its styles `src/styles/landing.css`.
- `src/components/landing/` — the landing page's section components, its
  live demos, and `snippets/`, the code shown beside the demos.
- `src/pages/overview.astro` — the docs overview, with the basic demo and the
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
`NUAGRID_SITE_ORIGIN` environment variable (default `https://nuagrid.com`).

## The grid dependency

The site depends on `"@nuagrid/grid": "workspace:*"` and builds against the
package's `dist/`, as an app that installs it from npm does. Build the package
first; `pnpm site:dev` and `pnpm site:build` at the repository root do that.
The grid's stylesheet is plain CSS with `--nua-*` tokens; the site keeps
Tailwind only because `nuaj-agent-docs/theme.css` needs it.

## TODO

- Port the generated API reference (`packages/api-reference` in the Sapporta
  homepage repository, which produced `/api-reference/llms.txt` and a Markdown
  page per export path) for the `@nuagrid/grid` export paths only.
- `src/components/grid-message.tsx` is not used by any demo yet.
