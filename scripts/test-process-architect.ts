import {
  PROCESS_ARCHITECT_SYSTEM_PROMPT,
  buildProcessUserMessage,
  validateProcessBlueprint,
} from "../src/lib/process-architect";

let failures = 0;
function check(name: string, ok: boolean) {
  if (ok) console.log(`  ok  ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL ${name}`);
  }
}

const input = {
  companyContext: "Acme sells globally.",
  captureBundle: "SOURCE event_trace: click Failed payments",
  systems: "Stripe read",
  baseline: "1,100 failed payments/month",
  sampleCases: "case-1",
  existingArtefacts: "none",
};

const full = buildProcessUserMessage(input, "full_blueprint");
check("system prompt covers process-to-agent role", PROCESS_ARCHITECT_SYSTEM_PROMPT.includes("Process-to-Agent Architect"));
check("system prompt forbids silent consequential actions", PROCESS_ARCHITECT_SYSTEM_PROMPT.includes("silently moves money"));
check("system prompt has full_blueprint schema", PROCESS_ARCHITECT_SYSTEM_PROMPT.includes("agent_blueprint"));
check("full_blueprint message includes mode", full.startsWith("MODE: full_blueprint"));
check("message includes capture and baseline", full.includes("click Failed payments") && full.includes("1,100 failed payments/month"));
check("message includes existing artefacts", full.includes("EXISTING_ARTEFACTS") && full.includes("none"));

const question = buildProcessUserMessage({ ...input, clarifications: "Stripe write access is approved" }, "next_question");
check("next_question message includes clarifications", question.startsWith("MODE: next_question") && question.includes("CLARIFICATIONS"));
check("next_question asks for next_question JSON", question.includes("next_question JSON only"));

check(
  "rejects incomplete blueprint",
  (() => {
    try {
      validateProcessBlueprint({ process: { steps: [] } });
      return false;
    } catch {
      return true;
    }
  })()
);
check(
  "accepts valid blueprint",
  (() => {
    const blueprint = validateProcessBlueprint({
      process: { steps: [{ id: "s1" }] },
      open_questions: [],
      agent_blueprint: { name: "Recovery agent" },
      confidence: 0.8,
    });
    return Boolean(blueprint.agent_blueprint);
  })()
);

console.log("");
if (failures > 0) {
  console.error(`FAILED: ${failures} assertion(s) failed.`);
  process.exit(1);
}
console.log("PASSED: process-to-agent architect prompt contract and validation.");
