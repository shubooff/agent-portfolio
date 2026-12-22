import * as z from "zod";
import { ContentItemSchema, type ContentItem } from "@/lib/schema";

export interface ContentFile {
  readonly path: string;
  readonly item: ContentItem;
}

// Names the file and the field, because the error is all a build log shows.
export function parseOrThrow<S extends z.ZodType>(
  schema: S,
  value: unknown,
  path: string,
): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new Error(`${path}: does not match its schema\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

// Each key is a file path and each value that file's module namespace.
export function parseContentEntries(
  modules: Readonly<Record<string, unknown>>,
): readonly ContentFile[] {
  return Object.keys(modules)
    .sort()
    .map((path) => {
      const namespace = modules[path];
      if (typeof namespace !== "object" || namespace === null || !("default" in namespace)) {
        throw new Error(`${path}: must default-export one content item`);
      }
      return { path, item: parseOrThrow(ContentItemSchema, namespace.default, path) };
    });
}
