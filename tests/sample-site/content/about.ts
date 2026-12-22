import type { About } from "@/lib/schema";

export default {
  kind: "about",
  id: "about",
  story:
    "Robin Vale is a fictional engineer who shows how this template reads with real content. In this story, Robin started in 2016 building booking tools for a small ferry company, moved on to design systems and customer portals, and now works as a staff engineer on systems where people and AI agents share the same data. Robin likes to start from the question a user asks and work back to the data that answers it.",
  principles: [
    { id: "principle-accessible", text: "If the keyboard cannot do it, it is not finished." },
    { id: "principle-contract", text: "Agree on the shape of the data before drawing the screen." },
    { id: "principle-sources", text: "An answer without a source is a guess." },
    { id: "principle-automate", text: "Write the checklist first, then turn it into a script." },
    { id: "principle-measure", text: "Measure first, change one thing, then measure again." },
  ],
  now: "Job: staff engineer at a (fictional) ferry network · Personal: a trail planner and a reading agent",
  contact: {
    id: "contact",
    email: "robin@example.com",
    availability: "Write through the form or by email",
  },
  sample: false,
} satisfies About;
