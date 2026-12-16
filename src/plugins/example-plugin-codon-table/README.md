# Codon Table — distributable LibreGene plugin

A self-contained codon usage reference for 11 common organisms. Everything the
plugin needs lives in this directory; its only runtime dependency is React.

## Features

- Standard genetic code in a 4 × 4 codon matrix, with DNA/RNA display modes.
- Relative frequencies normalized within each synonymous codon group.
- Every most-frequent synonymous codon marked as preferred (ties included).
- Mouse hover and keyboard focus highlight all synonymous codons, including
  split groups such as leucine, serine, and arginine.
- English and Chinese labels follow the host document's `lang` attribute.

## Files

| File                   | Role                                                                                                 |
| ---------------------- | ---------------------------------------------------------------------------------------------------- |
| `codonUsage.js`        | Genetic code, organism metadata, embedded frequencies, normalization and preferred-codon calculation |
| `CodonTableWindow.jsx` | Full-window interactive table                                                                        |
| `CodonTableIcon.jsx`   | Sidebar and header icon                                                                              |
| `ui.jsx`               | Minimal translation and class-name helpers                                                           |
| `index.js`             | Static-registry plugin object and independent-window declaration                                     |
| `manifest.json`        | Machine-readable metadata and host contract                                                          |

## Host contract

Register the plugin in the host's static registry. A `sidebarItems` entry with
`windowKey` opens the declared `window` instead of a dialog. The host creates a
single reusable Tauri window with label `plugin-codon-table`, loads
`index.html?pluginWindow=codonTable`, and renders `window.component` for the
matching plugin ID. Window creation is unavailable outside Tauri, so the plugin
uses `dialogVisible: ({ isTauri }) => isTauri` to gate its entry.

Styling uses Tailwind theme tokens supplied by LibreGene. The host applies its
color theme and sets `document.documentElement.lang`; no host UI components are
imported.

## Data

Frequencies are from the [Kazusa Codon Usage Database](https://www.kazusa.or.jp/codon/).
The nine tables shared with LibreGene's codon optimizer originate from
`python_codon_tables` (CC0). Arabidopsis thaliana (NCBI taxon 3702) and Danio
rerio (taxon 7955) use their Kazusa per-thousand frequencies, normalized by this
plugin within each synonymous group. Stop-codon frequencies are shown for
reference and stops are not marked as preferred codons.

## Installing into a LibreGene host

1. Copy this directory to `src/plugins/example-plugin-codon-table/`.
2. Import and add `codonTablePlugin` to `src/plugins/index.js`.
3. Ensure the host supports the declarative `window` hook and `windowKey`
   sidebar entries described above.
4. Build with `npx vite build`, then open **Codon Table** from the sidebar.
