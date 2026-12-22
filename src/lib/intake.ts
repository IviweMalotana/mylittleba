/**
 * Lightweight intake triage for the workspace chat.
 *
 * The chat is a change-request intake, not a general assistant. Without this
 * gate a question ("How does checkout handle saved cards?") or a vague wish
 * ("Make checkout better") is filed as a request and run through the whole
 * pipeline, producing misleading change proposals. We keep the rules pure and
 * deterministic so they can be unit-tested without a model or database.
 */

export type IntakeDecision =
  | { kind: "change" }
  | { kind: "question"; message: string }
  | { kind: "vague"; message: string };

export const INTAKE_MESSAGES: Record<"question" | "vague", string> = {
  question:
    "That looks like a question rather than a change request. MyLittleBA turns requested changes into proposed stories, tests and designs. Describe what should change and who it is for, and I will draft the proposed changes.",
  vague:
    "That request is too high-level to draft from. Name the screen or flow, what the user does, and what should happen instead. For example: \"Add a wishlist button to product pages so customers can save items for later.\"",
};

const QUESTION_START =
  /^(how|what|why|when|where|who|whom|whose|which|is|are|am|was|were|do|does|did|can|could|would|should|will|shall|has|have|had|may|might)\b/i;

// A question that asks for a change ("Can we add a wishlist button?") is still
// a change request. Only treat it as a question when there is no concrete
// change verb in the text.
const CHANGE_VERB =
  /\b(add|remove|delete|hide|show|display|change|update|fix|correct|create|build|introduce|implement|support|allow|let|enable|disable|export|rename|move|replace|convert|make\s+.+\s+into|set\s+.+\s+to|attach|send|notify|sort|filter)\b/i;

const GENERIC_IMPROVEMENT =
  /^(please\s+)?(make|improve|fix|update|change|enhance|clean\s*up|redo|polish|revamp|modernise|modernize)\b.{0,40}\b(better|nicer|cleaner|faster|good|great|modern|easier|more\s+user[- ]friendly|work|pop)\b[.!]*$/i;

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "can", "could", "do", "does",
  "for", "from", "have", "has", "i", "in", "into", "is", "it", "its", "me", "my", "of",
  "on", "or", "our", "please", "should", "so", "some", "that", "the", "their", "them",
  "then", "there", "these", "they", "this", "those", "to", "us", "was", "we", "were",
  "what", "when", "where", "which", "who", "will", "with", "would", "you", "your",
  "make", "made", "improve", "fix", "update", "change", "better", "good", "great",
  "more", "less", "nicer", "cleaner", "faster", "easier",
]);

function contentWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 3 && !STOP_WORDS.has(word));
}

export function classifyIntake(raw: string): IntakeDecision {
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text) return { kind: "vague", message: INTAKE_MESSAGES.vague };

  if (text.endsWith("?") && QUESTION_START.test(text) && !CHANGE_VERB.test(text)) {
    return { kind: "question", message: INTAKE_MESSAGES.question };
  }

  if (GENERIC_IMPROVEMENT.test(text)) {
    return { kind: "vague", message: INTAKE_MESSAGES.vague };
  }

  // Short requests with fewer than three concrete content words cannot be
  // turned into testable stories without guessing. ("Make checkout better"
  // leaves only "checkout"; "Add a wishlist button to product pages" leaves
  // wishlist, button, product, pages.)
  if (contentWords(text).length < 3) {
    return { kind: "vague", message: INTAKE_MESSAGES.vague };
  }

  return { kind: "change" };
}
