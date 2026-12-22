import { normalise, words } from "./normalise";

interface Person {
  readonly name: string;
  readonly pronouns: Readonly<Record<string, string>>;
}

/**
 * The words that make a question on topic: those of the person's name, their pronouns and `others`,
 * each once. A name is split as a question is, so "O'Brien" and "Jean-Luc" match, and a single
 * letter, such as an initial, is dropped.
 */
export function personKeywords(person: Person, others: readonly string[]): string[] {
  const own = [person.name, ...Object.values(person.pronouns)]
    .flatMap((text) => words(normalise(text)))
    .filter((word) => word.length > 1);
  return [...new Set([...own, ...others])];
}
