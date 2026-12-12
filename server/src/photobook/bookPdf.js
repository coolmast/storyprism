import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { launchBrowser } from "../browser.js";
import { buildBookPdfHtml } from "./bookPreview.js";

// Renders the photobook preview pages to a PDF with headless Chrome. The
// page first loads a same-origin URL so the relative /api/photo/... image
// links inside the generated HTML resolve against this server.
export async function renderBookPdf(story) {
  const { html } = buildBookPdfHtml(story);
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.goto(`http://localhost:${process.env.PORT || 3001}/healthz`);
    await page.setContent(html, { waitUntil: "networkidle", timeout: 120000 });
    await page.evaluate(() => document.fonts.ready);
    return await shrinkPdf(await page.pdf({ preferCSSPageSize: true, printBackground: true }));
  } finally {
    await browser.close();
  }
}

// Chrome rasterizes the SVG shadows/blurs at print resolution, so a full book
// easily reaches >100 MB. Ghostscript (when installed) brings that down to a
// third; without it the PDF is returned as is.
async function shrinkPdf(buffer) {
  const dir = await mkdtemp(join(tmpdir(), "book-pdf-"));
  try {
    await writeFile(join(dir, "in.pdf"), buffer);
    await promisify(execFile)(
      "gs",
      ["-q", "-dNOPAUSE", "-dBATCH", "-sDEVICE=pdfwrite", "-dPDFSETTINGS=/ebook", "-dCompatibilityLevel=1.5", `-sOutputFile=${join(dir, "out.pdf")}`, join(dir, "in.pdf")],
      { timeout: 300000 }
    );
    return await readFile(join(dir, "out.pdf"));
  } catch {
    return buffer;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
