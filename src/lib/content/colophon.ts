import { stackMajor } from "@/lib/release";
import { type AgentConfig, MAJOR_SLOT } from "@/lib/schema";

// The Colophon's rows that are built rather than written.

export type StackRow = { readonly label: string; readonly text: string };

// One row per configured stack entry, with `{major}` replaced by the package's major version.
export function stackRows(stack: AgentConfig["ui"]["colophon"]["stack"]): readonly StackRow[] {
  return stack.map((row) => ({
    label: row.label,
    text:
      row.package === null ? row.text : row.text.replaceAll(MAJOR_SLOT, stackMajor(row.package)),
  }));
}

// A house rule's number as the list prints it, in two digits.
export function ruleNumber(rule: number): string {
  return String(rule).padStart(2, "0");
}
