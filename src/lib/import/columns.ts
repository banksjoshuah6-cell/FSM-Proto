// Spreadsheet column definitions for each import type. Headers are matched
// case-insensitively, ignoring spaces and punctuation, and common alternate
// names (aliases) are accepted so exports from other systems work as-is.

export type ImportKind = "assets" | "records" | "price_book";

export interface ColumnSpec {
  key: string;
  required?: boolean;
  aliases: string[];
  help: string;
}

export interface ImportSpec {
  title: string;
  description: string;
  columns: ColumnSpec[];
  example: Record<string, string>[];
}

export const IMPORT_SPECS: Record<ImportKind, ImportSpec> = {
  assets: {
    title: "Assets",
    description: "One row per piece of equipment. Re-importing a row with the same external_id updates it instead of creating a duplicate.",
    columns: [
      { key: "name", required: true, aliases: ["asset", "asset_name", "equipment", "equipment_name"], help: "What the equipment is called" },
      { key: "category", aliases: ["type", "equipment_type", "asset_type"], help: "Refrigeration, Cooking, HVAC, Ice Machine, Warewash, Plumbing, Other" },
      { key: "location", aliases: ["site", "store", "location_name", "restaurant"], help: "Created automatically if new" },
      { key: "manufacturer", aliases: ["make", "brand", "mfr"], help: "" },
      { key: "model", aliases: ["model_number", "model_no"], help: "" },
      { key: "serial", aliases: ["serial_number", "serial_no", "sn"], help: "" },
      { key: "install_date", aliases: ["installed", "installed_on", "in_service_date", "date_installed"], help: "e.g. 2021-03-14 or 3/14/2021" },
      { key: "purchase_cost", aliases: ["cost", "purchase_price"], help: "Dollars" },
      { key: "replacement_low", aliases: ["replacement_cost", "replacement_cost_low"], help: "Dollars" },
      { key: "replacement_high", aliases: ["replacement_cost_high"], help: "Dollars" },
      { key: "useful_life_years", aliases: ["useful_life", "life_years", "expected_life"], help: "Blank = category default" },
      { key: "external_id", aliases: ["asset_id", "asset_number", "asset_tag", "tag", "id"], help: "Your ID for the asset; used to update on re-import" },
      { key: "warranty_component", aliases: ["warranty_type", "warranty"], help: "e.g. Parts & Labor, Compressor" },
      { key: "warranty_expires", aliases: ["warranty_expiration", "warranty_end", "warranty_expiry", "warranty_expiration_date"], help: "Date" },
      { key: "notes", aliases: ["note", "comments"], help: "" },
    ],
    example: [
      {
        name: "Walk-in Cooler Compressor",
        category: "Refrigeration",
        location: "Riverside Grill – Austin, TX",
        manufacturer: "Kolpak",
        model: "KFT8-0612-FR",
        serial: "KP-88213",
        install_date: "2021-03-14",
        purchase_cost: "7200",
        replacement_low: "8200",
        replacement_high: "9800",
        useful_life_years: "",
        external_id: "AST-1001",
        warranty_component: "Compressor",
        warranty_expires: "2026-03-14",
        notes: "",
      },
    ],
  },
  records: {
    title: "Quotes and invoices",
    description:
      "One row per line item. Rows with the same type, vendor, and doc_number become one quote or invoice. Documents already in Brazely are skipped.",
    columns: [
      { key: "type", required: true, aliases: ["record_type", "document_type", "kind"], help: "quote or invoice" },
      { key: "vendor", required: true, aliases: ["vendor_name", "provider", "contractor", "supplier"], help: "" },
      { key: "doc_number", aliases: ["number", "invoice_number", "quote_number", "estimate_number", "document_number", "work_order"], help: "Groups lines into one document" },
      { key: "date", required: true, aliases: ["issued_on", "invoice_date", "quote_date", "estimate_date"], help: "" },
      { key: "asset_external_id", aliases: ["asset_id", "asset_tag", "asset_number"], help: "Matches the asset's external_id" },
      { key: "asset_name", aliases: ["asset", "equipment"], help: "Used when there's no asset_external_id" },
      { key: "status", aliases: ["state"], help: "Quotes: pending/approved/declined. Invoices: unpaid/paid" },
      { key: "description", aliases: ["work_description", "summary", "job_description"], help: "What the work was" },
      { key: "line_description", aliases: ["item", "line_item", "item_description"], help: "" },
      { key: "line_type", aliases: ["item_type", "line_kind"], help: "part, labor, travel, other" },
      { key: "quantity", aliases: ["qty", "hours"], help: "For labor, the hours" },
      { key: "line_amount", aliases: ["amount", "line_total", "extended_price"], help: "Dollars for the line" },
      { key: "total", aliases: ["document_total", "invoice_total", "quote_total"], help: "Only needed when there are no lines" },
    ],
    example: [
      {
        type: "quote",
        vendor: "Apex HVAC Services",
        doc_number: "Q-2231",
        date: "2026-08-21",
        asset_external_id: "AST-1002",
        asset_name: "",
        status: "pending",
        description: "Blower motor and capacitor replacement",
        line_description: "Blower motor (OEM)",
        line_type: "part",
        quantity: "1",
        line_amount: "1450",
        total: "",
      },
      {
        type: "quote",
        vendor: "Apex HVAC Services",
        doc_number: "Q-2231",
        date: "2026-08-21",
        asset_external_id: "AST-1002",
        asset_name: "",
        status: "pending",
        description: "Blower motor and capacitor replacement",
        line_description: "Labor",
        line_type: "labor",
        quantity: "3.5",
        line_amount: "1200",
        total: "",
      },
    ],
  },
  price_book: {
    title: "Price book",
    description: "Fair price ranges. Re-importing an entry with the same name, type, and category updates its range.",
    columns: [
      { key: "name", required: true, aliases: ["item", "part", "service"], help: "e.g. Blower motor" },
      { key: "type", required: true, aliases: ["kind", "line_type"], help: "part, labor, travel, other" },
      { key: "category", aliases: ["equipment_category"], help: "Blank = any category" },
      { key: "unit", aliases: ["per", "priced_per"], help: "each, hour, trip, or job (flat)" },
      { key: "low", required: true, aliases: ["low_price", "fair_low", "min", "minimum"], help: "Dollars per unit" },
      { key: "high", required: true, aliases: ["high_price", "fair_high", "max", "maximum"], help: "Dollars per unit" },
      { key: "keywords", aliases: ["also_matches", "synonyms"], help: "Comma-separated" },
      { key: "notes", aliases: ["source"], help: "" },
    ],
    example: [
      { name: "Blower motor", type: "part", category: "HVAC", unit: "each", low: "1000", high: "1300", keywords: "fan motor", notes: "" },
      { name: "Blower motor replacement", type: "labor", category: "HVAC", unit: "job", low: "560", high: "800", keywords: "blower motor", notes: "1.5–2.5 hrs typical" },
    ],
  },
};

export function normalizeHeader(header: string): string {
  return header
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/** Reads a column from a row whose headers were normalized, trying the canonical name then its aliases. */
export function cellReader(kind: ImportKind, row: Record<string, unknown>) {
  const columns = IMPORT_SPECS[kind].columns;
  return (key: string): unknown => {
    const col = columns.find((c) => c.key === key);
    for (const name of [key, ...(col?.aliases ?? [])]) {
      const v = row[name];
      if (v !== undefined && v !== null && v !== "") return v;
    }
    return undefined;
  };
}
