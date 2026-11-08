import Papa from "papaparse";
import * as XLSX from "xlsx";
import { normalizeHeader } from "./columns";

export type Row = Record<string, unknown>;

/** Reads the first sheet of an .xlsx/.xls file or a .csv file into rows keyed by normalized header. */
export function parseSpreadsheet(fileName: string, data: Buffer): { rows: Row[]; error?: string } {
  const name = fileName.toLowerCase();

  if (name.endsWith(".csv") || name.endsWith(".txt")) {
    const text = data.toString("utf8").replace(/^﻿/, "");
    const result = Papa.parse<Row>(text, { header: true, skipEmptyLines: "greedy", transformHeader: normalizeHeader });
    const fatal = result.errors.find((e) => e.type === "Delimiter" || e.type === "Quotes");
    if (fatal && result.data.length === 0) return { rows: [], error: `Couldn't read the CSV: ${fatal.message}` };
    return { rows: result.data };
  }

  if (name.endsWith(".xlsx") || name.endsWith(".xls")) {
    try {
      const workbook = XLSX.read(data, { type: "buffer", cellDates: true });
      const sheet = workbook.Sheets[workbook.SheetNames[0]];
      if (!sheet) return { rows: [], error: "The workbook has no sheets." };
      const raw = XLSX.utils.sheet_to_json<Row>(sheet, { defval: "", raw: true });
      return { rows: raw.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [normalizeHeader(k), v]))) };
    } catch {
      return { rows: [], error: "Couldn't read that Excel file. Try saving it as .xlsx or .csv." };
    }
  }

  return { rows: [], error: "Upload a .csv or .xlsx file." };
}
