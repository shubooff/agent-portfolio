import { z } from "zod";

// A captured live response (`tests/fixtures/live/`): each line the page read from the live
// endpoint, as it read it, and `at`, the milliseconds from the response's headers to that read.
export const LiveFixtureSchema = z
  .object({
    capturedAt: z.string(),
    model: z.string(),
    prompt: z.string().min(1),
    note: z.string(),
    arrivals: z.array(z.object({ at: z.number().nonnegative(), line: z.string() }).strict()).min(1),
  })
  .strict();

export type LiveFixture = z.infer<typeof LiveFixtureSchema>;
