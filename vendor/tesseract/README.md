# 本地 OCR 资源

为了在中国大陆也能稳定使用拍照识别，Tesseract.js 的全部文件都放在这里，由本站直接提供，不依赖任何 CDN。

| 文件 | 来源（npm） |
| --- | --- |
| `tesseract.min.js`, `worker.min.js` | tesseract.js@5.1.1 `dist/` |
| `core/tesseract-core-simd-lstm.wasm.js`, `core/tesseract-core-lstm.wasm.js` | tesseract.js-core@5.1.1 |
| `lang/eng.traineddata.gz` | @tesseract.js-data/eng `4.0.0_best_int/` |
| `lang/chi_sim.traineddata.gz` | @tesseract.js-data/chi_sim `4.0.0_best_int/` |

许可证见 `LICENSE-tesseract.js.md` 与 `LICENSE-tesseract.js-core`（Apache-2.0）。
