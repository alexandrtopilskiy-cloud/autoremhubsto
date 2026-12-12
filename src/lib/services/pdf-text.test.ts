import { describe, expect, it } from "vitest";
import { extractPdfText } from "./pdf-text";
import { parseLaunchText } from "./diagnostic-text";
import { parseAlignmentText } from "./alignment-text";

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
  return buildPdf(objects);
}

function buildPdf(objects: string[]): Buffer {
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

/** Synthetic Unicode text layer; no customer data or vendor PDF is embedded. */
function alignmentPdf(): Buffer {
  const lines = [
    "1234567",
    "15.04.2025 16:51 - 17:01",
    "Номер автомобиля: TEST123 Пробег: 12345 VIN: TEST1234567890123",
    "Передний мост",
    "Развал: левый -1°22' +0°38' -1°02' -1°01'",
    "Задний мост",
    "Схождение: правое -0°05' +0°15' +0°19' +0°19'",
    "Угол движения --- --- -0°08' -0°08'",
  ];
  const characters = [...new Set(lines.join(""))];
  const hex = (value: number, width: number) => value.toString(16).padStart(width, "0");
  const encode = (line: string) => [...line].map(char => hex(characters.indexOf(char) + 32, 2)).join("");
  const mappings = characters.map((char, index) => `<${hex(index + 32, 2)}> <${hex(char.charCodeAt(0), 4)}>`).join("\n");
  const cmap = [
    "/CIDInit /ProcSet findresource begin", "12 dict begin", "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /SyntheticUnicode def", "/CMapType 2 def",
    "1 begincodespacerange", "<00> <FF>", "endcodespacerange",
    `${characters.length} beginbfchar`, mappings, "endbfchar",
    "endcmap", "CMapName currentdict /CMap defineresource pop", "end", "end",
  ].join("\n");
  const stream = `BT /F1 9 Tf 30 780 Td ${lines.map(line => `<${encode(line)}> Tj 0 -18 Td`).join(" ")} ET`;
  return buildPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /ToUnicode 6 0 R >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    `<< /Length ${Buffer.byteLength(cmap)} >>\nstream\n${cmap}\nendstream`,
  ]);
}

describe("Alignment PDF extraction integration", () => {
  it("preserves Unicode, signed angles, dates and missing values", async () => {
    const result = parseAlignmentText(await extractPdfText(alignmentPdf()));
    expect(result).toMatchObject({
      vin: "TEST1234567890123",
      endedAtLocal: "2025-04-15T17:01:00",
      adjustmentConfirmed: false,
    });
    expect(result.measurements).toHaveLength(3);
    expect(result.measurements[0]).toMatchObject({
      axle: "FRONT", name: "Развал: левый", min: -82, max: 38, initial: -62, final: -61,
    });
    expect(result.measurements[1]).toMatchObject({
      axle: "REAR", final: 19, finalEvaluation: "OUT_OF_RANGE",
    });
    expect(result.measurements[2]).toMatchObject({
      min: null, max: null, final: -8, finalEvaluation: null,
    });
  });
});
