import assert from "node:assert/strict";
import { classifyIntake, INTAKE_MESSAGES } from "../src/lib/intake";

const feature = "Add a wishlist button to product pages so customers can save items for later.";
assert.equal(classifyIntake(feature).kind, "change");

const bug = "Fix VAT rounding on multi-line invoices: the printed invoice can be a penny out because VAT is calculated per line instead of on the summed net.";
assert.equal(classifyIntake(bug).kind, "change");

const question = "How does checkout handle saved cards today?";
const q = classifyIntake(question);
assert.equal(q.kind, "question");
assert.equal(q.kind === "question" && q.message, INTAKE_MESSAGES.question);

// A question that asks for a concrete change is still a change request.
assert.equal(classifyIntake("Can we add a wishlist button to product pages?").kind, "change");

const vague = "Make checkout better";
const v = classifyIntake(vague);
assert.equal(v.kind, "vague");
assert.equal(v.kind === "vague" && v.message, INTAKE_MESSAGES.vague);

assert.equal(classifyIntake("Fix login").kind, "vague");
assert.equal(classifyIntake("Improve the checkout page").kind, "vague");
assert.equal(classifyIntake("   ").kind, "vague");

console.log("test-intake passed");
