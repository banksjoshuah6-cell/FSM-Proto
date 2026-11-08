import { parseIsoDate } from "./dates";

export interface WarrantyTermLike {
  component: string;
  coversAll: boolean;
  keywords: string;
  startsOn: string | null;
  expiresOn: string;
}

/** Keywords that tie work to a component. Falls back to the component name itself. */
export function termKeywords(term: Pick<WarrantyTermLike, "component" | "keywords">): string[] {
  const listed = term.keywords.split(",").map((k) => k.trim().toLowerCase()).filter(Boolean);
  return listed.length ? listed : [term.component.trim().toLowerCase()];
}

export function isTermActive(term: Pick<WarrantyTermLike, "startsOn" | "expiresOn">, onDate: string): boolean {
  const on = parseIsoDate(onDate);
  if (term.startsOn && on < parseIsoDate(term.startsOn)) return false;
  return on <= parseIsoDate(term.expiresOn);
}

/**
 * Terms that could cover work described by `text` on `onDate`. A term only
 * counts if it was active that day AND either covers everything (parts &
 * labor) or one of its keywords appears in the work description. A blower
 * motor is not covered just because a heat exchanger warranty is still active.
 */
export function coveringTerms<T extends WarrantyTermLike>(terms: T[], onDate: string, text: string): T[] {
  const haystack = text.toLowerCase();
  return terms.filter(
    (t) => isTermActive(t, onDate) && (t.coversAll || termKeywords(t).some((k) => haystack.includes(k))),
  );
}

/** Sensible defaults when someone types a component name. */
export function suggestTermDefaults(component: string): { coversAll: boolean; keywords: string } {
  const c = component.trim().toLowerCase();
  if (/parts\s*(&|and)\s*labor|full|bumper|comprehensive/.test(c)) return { coversAll: true, keywords: "" };
  return { coversAll: false, keywords: c };
}
