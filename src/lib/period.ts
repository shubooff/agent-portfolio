import type { Period } from "@/lib/schema";

// "2024", "2023–2024" or "2024–present". `present` is the config's word for a period that has not
// ended.
export function periodText(period: Period, present: string): string {
  return period.to === period.from ? period.from : `${period.from}–${period.to ?? present}`;
}
