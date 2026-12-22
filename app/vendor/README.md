# Third-party files

Kept here so the app never loads anything from another site. Don't edit them. The project's MIT license does not cover them; each has its own license in `licenses/`.

| File | Version | From | License |
|---|---|---|---|
| `pdf.min.js`, `pdf.worker.min.js` | PDF.js 3.11.174 | cdnjs.cloudflare.com | Apache 2.0 |
| `xlsx.full.min.js` | SheetJS CE 0.20.3 | cdn.sheetjs.com | Apache 2.0 |
| `pptxgen.bundle.js` | PptxGenJS 3.12.0, with JSZip inside | cdn.jsdelivr.net | MIT |
| `fonts/figtree-*.woff2` | Figtree | Google Fonts | SIL OFL 1.1 |
| `fonts/outfit-*.woff2` | Outfit | Google Fonts | SIL OFL 1.1 |

- Get SheetJS from cdn.sheetjs.com. The `xlsx` package on npm and cdnjs stops at 0.18.5, which has known security flaws.
- PDF.js 3.x must be called with `isEvalSupported:false`. Without it, a malicious PDF can run code in the page (CVE-2024-4367). `npm test` checks this.
