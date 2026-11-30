# Study Reader

Reads your textbook PDFs aloud in a natural voice, entirely in your browser.

- **Voice:** [Kokoro](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX) running locally via `kokoro-js` (WebGPU on capable machines, WASM otherwise). The model downloads once from Hugging Face and is then cached by the browser.
- **Private:** PDFs are read with pdf.js on your computer. Only the extracted text and your reading position are saved (in the browser's IndexedDB). Nothing is uploaded.
- **Free:** no accounts, API keys or server. Hosted on GitHub Pages.

## Using it

- Open a PDF (button or drag-and-drop), or paste text.
- Space = play/pause · ← → = previous/next sentence · Shift + ← → = previous/next page.
- Click any sentence to read from there. Pick a page from the page menu at the top.
- The ••• menu has two switches: skip figure labels, and read formulas/symbols (CO2 → "C O 2").
- Your place is saved continuously; the start screen lists recent documents.

## Developing

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # production build in dist/
```

Pushing to `main` deploys to GitHub Pages via `.github/workflows/deploy.yml`.
`public/coi-serviceworker.js` enables cross-origin isolation on GitHub Pages so the CPU (WASM) fallback can use multiple threads.
