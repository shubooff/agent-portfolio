// Valid on its own, so loading this folder fails on the broken project and nothing else.
export default {
  kind: "about",
  id: "about",
  story: "He builds systems.",
  principles: [{ id: "principle-contract", text: "Contracts first." }],
  now: "Testing the loader.",
  contact: { id: "contact", email: null, availability: "Not available: this is a fixture." },
  sample: true,
};
