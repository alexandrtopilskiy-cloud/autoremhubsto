type Axle = "FRONT" | "REAR";
type Evaluation = "IN_RANGE" | "OUT_OF_RANGE" | null;

function angle(value: string): number | null {
  const match = /^([+-])(\d+)°(\d{2})'$/.exec(value);
  if (!match || Number(match[3]) >= 60) return null;
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return minutes === 0 ? 0 : minutes * (match[1] === "-" ? -1 : 1);
}

function evaluate(value: number | null, min: number | null, max: number | null): Evaluation {
  if (value === null || min === null || max === null || min > max) return null;
  return value >= min && value <= max ? "IN_RANGE" : "OUT_OF_RANGE";
}

function localDate(date: string, time: string): string | null {
  const [day, month, year] = date.split(".");
  const value = `${year}-${month}-${day}T${time}:00`;
  const parsed = new Date(value + "Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 19) === value ? value : null;
}

export function parseAlignmentText(text: string) {
  const reportNumber = /^\s*(\d+)[ \t]*$/m.exec(text)?.[1] ?? null;
  const period = /^(\d{2}\.\d{2}\.\d{4})[ \t]+(\d{2}:\d{2})[ \t]*-[ \t]*(\d{2}:\d{2})/m.exec(text);
  const vehicle = /Номер автомобиля:[ \t]*(.*?)[ \t]+Пробег:[ \t]*(\d*)[ \t]+VIN:[ \t]*([^\r\n]*)/i.exec(text);
  const vin = vehicle?.[3].trim().toUpperCase() ?? "";
  const model = /Модель автомобиля:[ \t]*([^\r\n]*)/.exec(text)?.[1].trim() || null;
  const measurements: {
    axle: Axle; name: string; min: number | null; max: number | null;
    initial: number | null; final: number | null;
    initialEvaluation: Evaluation; finalEvaluation: Evaluation;
  }[] = [];
  let axle: Axle | null = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "Передний мост") { axle = "FRONT"; continue; }
    if (line === "Задний мост") { axle = "REAR"; continue; }
    if (!axle) continue;
    const row = /^(.*?)\s+([+-]\d+°\d{2}'|---)\s+([+-]\d+°\d{2}'|---)\s+([+-]\d+°\d{2}'|---)\s+([+-]\d+°\d{2}'|---)$/.exec(line);
    if (!row) continue;
    const [min, max, initial, final] = row.slice(2).map(angle);
    measurements.push({
      axle, name: row[1], min, max, initial, final,
      initialEvaluation: evaluate(initial, min, max),
      finalEvaluation: evaluate(final, min, max),
    });
  }
  return {
    reportNumber, vin: /^[A-HJ-NPR-Z0-9]{17}$/.test(vin) ? vin : null,
    plate: vehicle?.[1].trim() || null,
    mileage: vehicle?.[2] ? Number(vehicle[2]) : null,
    model,
    startedAtLocal: period ? localDate(period[1], period[2]) : null,
    endedAtLocal: period && period[3] >= period[2] ? localDate(period[1], period[3]) : null,
    measurements,
    adjustmentConfirmed: false,
  };
}
