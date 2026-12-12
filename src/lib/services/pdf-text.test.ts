import { describe, expect, it } from "vitest";
import { extractPdfText } from "./pdf-text";
import { parseLaunchText } from "./diagnostic-text";

// Minimal synthetic PDF with an ASCII text stream and valid cross-reference table.
function diagnosticPdf(): Buffer {
  const stream = "BT /F1 12 Tf 50 750 Td (VIN: TEST1234567890123) Tj 0 -20 Td (01331 First fault) Tj 0 -20 Td (01331 Second fault) Tj 0 -20 Td (P0123 Third fault) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

describe("PDF extraction integration", () => {
  it("extracts VIN and preserves duplicate codes and leading zeros", async () => {
    const result = parseLaunchText(await extractPdfText(diagnosticPdf()));
    expect(result.vin).toBe("TEST1234567890123");
    expect(result.rows.map(row => row.code)).toEqual(["01331", "01331", "P0123"]);
    expect(result.localDateTime).toBeNull();
  });

  it("rejects non-PDF input", async () => {
    await expect(extractPdfText(Buffer.from("not a PDF"))).rejects.toThrow("INVALID_PDF");
  });

  it("rejects a corrupt PDF", async () => {
    await expect(extractPdfText(Buffer.from("%PDF-1.4\ninvalid"))).rejects.toThrow();
  });
});
