# Pedigree MCP Server

<p align="center">
  <img src="logo.png" alt="Pedigree Generator" width="128">
</p>

<p align="center">
  <a href="https://lobehub.com/mcp/zzgael-pedigree-mcp"><img src="https://lobehub.com/badge/mcp/zzgael-pedigree-mcp" alt="MCP Badge"></a>
  <a href="https://github.com/zzgael/pedigree-mcp/actions/workflows/ci.yml"><img src="https://github.com/zzgael/pedigree-mcp/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://www.npmjs.com/package/pedigree-mcp"><img src="https://img.shields.io/npm/v/pedigree-mcp.svg" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/pedigree-mcp"><img src="https://img.shields.io/npm/dm/pedigree-mcp.svg" alt="npm downloads"></a>
  <a href="https://github.com/zzgael/pedigree-mcp/blob/main/LICENSE"><img src="https://img.shields.io/npm/l/pedigree-mcp.svg" alt="license"></a>
  <a href="https://pubmed.ncbi.nlm.nih.gov/18792771/"><img src="https://img.shields.io/badge/Bennett%202008%2F2022-100%25%20Compliant-brightgreen.svg" alt="Bennett Standard"></a>
</p>

<p align="center">
  An MCP (Model Context Protocol) server for drawing family pedigree diagrams (PNG or SVG) in standard genetic notation (<a href="https://github.com/faliwar/open-pedigree-xml">open-pedigree-xml</a> layout engine, per <a href="https://onlinelibrary.wiley.com/doi/full/10.1007/s10897-008-9169-9">Bennett 2008/2022 NSGC guidelines</a>).
</p>

<p align="center">
  <img src="example.png" alt="Example Pedigree" width="700">
</p>

<p align="center">
  <em>BRCA1 hereditary breast/ovarian cancer family history demonstrating: 3 generations, affected individuals with combined conditions, MZ identical twins, carrier status, deceased indicators, proband + consultand markers, and gene test results (BRCA1+/BRCA1-)</em>
</p>

## Installation

```json
{
  "mcpServers": {
    "pedigree": { "command": "npx", "args": ["pedigree-mcp"], "env": {} }
  }
}
```

From source: `npm install && npm run build`, then run `node dist/index.js`.

### Chromium requirement (v2)

Since 2.0 the layout and drawing are done by [open-pedigree-xml](https://github.com/faliwar/open-pedigree-xml) (OPX, vendored unmodified in `vendor/opx/`, LGPL-2.1, see `NOTICE`) running in headless Chromium, driven by `playwright-core` (pinned to 1.62.0, Chromium revision 1234).

- The server installs the browser itself in the background at startup if it is missing (`chromium-headless-shell`, no sudo, no `--with-deps`; output on stderr, cross-process lock, retried on failure). A render that arrives meanwhile waits for it. Opt out with `PEDIGREE_SKIP_BROWSER_INSTALL=1`; `npm install` never downloads browsers.
- Or point to any Chromium: `PEDIGREE_CHROMIUM_PATH=/path/to/chrome`.
- Chromium starts lazily on the first render and exits after 3 idle minutes, so an idle server holds no browser.

| Env var | Default | Meaning |
|---|---|---|
| `PEDIGREE_CHROMIUM_PATH` | (Playwright's own build) | Chromium executable to use |
| `PEDIGREE_SKIP_BROWSER_INSTALL` | unset | `1` disables the automatic Chromium install |
| `PEDIGREE_BROWSER_INSTALL_TIMEOUT_MS` | 300000 | Install timeout |
| `PEDIGREE_IDLE_MS` | 180000 | Idle time before Chromium is closed |
| `PEDIGREE_MAX_PAGES` | 2 | Max concurrent renders (1 page normally, a 2nd only when renders overlap; extra requests queue) |
| `PEDIGREE_RENDER_TIMEOUT_MS` | 60000 | Per-render timeout |
| `PEDIGREE_CHROMIUM_ARGS` | `--disable-gpu --disable-dev-shm-usage` | Space-separated Chromium flags |
| `MCP_TRANSPORT` / `MCP_HOST` / `MCP_PORT` | stdio / 127.0.0.1 / 8000 | `MCP_TRANSPORT=http` serves stateless streamable HTTP on `/mcp` |

## Tools

### `get_pedigree_documentation`

Returns the JSON dataset format plus the OPX XML reference (`LLMInstructions.md`). Call it first.

### `generate_pedigree`

Provide **exactly one** of `dataset` (JSON, unchanged from 1.x) or `xml` (OPX/Invitae XML).

| Parameter | Default | Description |
|---|---|---|
| `dataset` | | Array of individuals linked by `mother`/`father` names |
| `xml` | | A complete OPX/Invitae XML document |
| `format` | `png` | `png` (image block) or `svg` (text block) |
| `dpi` | 150 | PNG resolution: 150, 300 or 600 |
| `max_dimension` | 2048 | Longest side in pixels; larger pedigrees are scaled down so vision models can read them |
| `legend` | true | Draw the condition legend |

Deprecated and ignored: `width`, `height`, `symbol_size`, `background`, `labels`.

With a JSON `dataset` the result also contains the generated OPX XML, so it can be opened/edited in the open-pedigree-xml web app or sent back through `xml`. Errors (unknown parent, disconnected graph, invalid XML, timeout) are returned as tool errors that say how to fix the input.

### JSON dataset

Per individual: `name`, `sex` (`M|F|U`), optional `display_name`, `proband`, `mother`, `father`, `age`, `yob`, `status` (1 = deceased), `conditions: [{name, age}]`, `mztwin`/`dztwin`, `noparents`/`adoption_type`, `partners`, `carrier`, `pregnant`, `terminated`, `divorced`, `ashkenazi`, `gender` + `sex`, `art_type`, `{gene}_gene_test`. Consanguinity is detected from shared ancestors. Fields OPX has no symbol for (`birth_order`, `generation`, `consultand`, `anticipation`, `infertility`, `no_children_by_choice`, `ectopic`, `gene_copy_number`, `relationship_type`, `terminated_age`) are still accepted and reported as warnings. A partner with no common child is declared with `partners: ["name"]`. Individuals that remain unconnected to the proband's family are rejected with an error naming them (nothing is inferred about kinship). Every individual is labelled with `display_name` (or `name`), and condition diagnosis ages are written under each person ("Breast cancer: 41").

## Development

```bash
npm install
npm test            # vitest (renderer tests need a Chromium, see above)
npx tsc --noEmit
npm run lint
```

## References

- [Bennett et al. 2008, NSGC standardized pedigree nomenclature](https://pubmed.ncbi.nlm.nih.gov/18792771/)
- [open-pedigree-xml](https://github.com/faliwar/open-pedigree-xml)

## License

MIT for this code. `vendor/opx/` is LGPL-2.1, unmodified (see `NOTICE`).
