export const OUTPUT_GROUP_ORDER = ["decide", "define", "verify", "launch"] as const;
export type OutputGroupKey = (typeof OUTPUT_GROUP_ORDER)[number];

export const OUTPUT_GROUPS: Record<OutputGroupKey, { label: string; hint: string }> = {
  decide: {
    label: "Decide",
    hint: "Is this worth doing, and what are the risks?",
  },
  define: {
    label: "Define",
    hint: "What are we building and how does it fit the system?",
  },
  verify: {
    label: "Build & verify",
    hint: "What changed, and how do we prove it works?",
  },
  launch: {
    label: "Launch & measure",
    hint: "How do we launch it, train people and measure success?",
  },
};

export function outputGroupForKind(kind: string): OutputGroupKey {
  if (kind === "ba-business-case" || kind === "ba-compliance") return "decide";
  if (kind === "design" || kind === "uml" || kind === "stories" || kind === "ba-systems") {
    return "define";
  }
  if (kind === "code" || kind === "tests" || kind === "bugs" || kind === "ba-uat") {
    return "verify";
  }
  if (kind === "release" || kind === "ba-measurement" || kind === "ba-adoption") {
    return "launch";
  }
  return "define";
}
