/**
 * Unit tests for the per-request feature demo builder. No network/DB.
 *
 * Run: npx tsx scripts/test-feature-changes.ts
 */

import {
  buildFeatureDemoHtml,
  escapeHtml,
  selectDemoBaselineScreens,
  type DemoBaselineScreen,
} from "../src/lib/feature-demo";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  if (cond) console.log(`  ok  ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail ? ` - ${detail}` : ""}`);
  }
}

function screen(overrides: Partial<DemoBaselineScreen>): DemoBaselineScreen {
  return {
    id: "s1",
    name: "Home",
    route: "/",
    state: "Default",
    kind: "page",
    screenshot: "data:image/jpeg;base64,AAAA",
    ...overrides,
  };
}

function main() {
  check("escapeHtml neutralizes tags", escapeHtml("<b>&\"'") === "&lt;b&gt;&amp;&quot;&#39;");

  const many: DemoBaselineScreen[] = Array.from({ length: 20 }, (_, i) =>
    screen({ id: `s${i}`, route: `/${i}`, screenshot: `data:image/jpeg;base64,${"A".repeat(1000)}` })
  );
  const selected = selectDemoBaselineScreens(many);
  check("all primary baseline screens are kept", selected.screens.length === 20 && selected.omitted === 0);
  check(
    "page screens are preferred",
    selectDemoBaselineScreens([
      screen({ id: "dialog", kind: "dialog" }),
      screen({ id: "page", kind: "page" }),
    ]).screens[0].id === "page"
  );
  check(
    "all captured states are kept in full",
    (() => {
      const withExtras = [
        ...many,
        screen({ id: "hover-1", kind: "hover", route: "/hover" }),
        screen({ id: "scroll-1", kind: "scroll", route: "/scroll" }),
      ];
      const picked = selectDemoBaselineScreens(withExtras);
      return picked.screens.length === withExtras.length && picked.omitted === 0;
    })()
  );

  const html = buildFeatureDemoHtml({
    requestTitle: "Saved cards </script><script>alert(1)</script>",
    requestDescription: "Pay with a saved card",
    version: 3,
    baseSha: "ea48c51dcc52ccb5be8b2e2849c6e96f08cf9747",
    previewUrl: "https://sales.example.com",
    designSystem: { brandName: "Sales", primary: "#0a0a0a", colors: [{ name: "Canvas", value: "#ffffff", role: "Surface" }], fonts: ["Inter"], radius: "8px" },
    baselineScreens: [screen({ id: "page-1", name: "Checkout", route: "/checkout" })],
    proposedScreens: [
      {
        name: "Checkout",
        route: "/checkout",
        change: "changed",
        purpose: "Add saved cards",
        changes: ["Show saved cards above new card form"],
        states: ["Default", "Empty", "Error"],
        baselineId: "page-1",
      },
    ],
    notes: ["Update checkout page"],
    demoRoles: [{ role: "Admin", email: "ada@example.com", password: "secret" }],
    stories: [{ key: "US-1", title: "Pay with saved card" }],
  });

  check("demo carries deny-all CSP meta", html.includes("default-src 'none'"));
  check("demo includes baseline commit", html.includes("ea48c51"));
  check("demo embeds baseline screenshot", html.includes("data:image/jpeg;base64"));
  check("demo labels itself speculative", html.includes("Speculative feature demo"));
  check("demo does not allow script breakout", !html.includes("</script><script>alert(1)"));
  check("demo escapes title in markup", !html.includes("<script>alert(1)</script>"));
  check("demo uses baseline primary token", html.includes("--primary: #0a0a0a"));
  check("demo includes proposed screen", html.includes("Checkout") && html.includes("saved cards"));
  check("demo includes demo accounts", html.includes("ada@example.com"));
  check("demo does not reference network origins", !/https?:\/\/(?!sales\.example\.com)/.test(html.replace(/https:\/\/sales\.example\.com/g, "")));

  const empty = buildFeatureDemoHtml({
    requestTitle: "Empty",
    requestDescription: "",
    version: 1,
    baseSha: "",
    previewUrl: "",
    designSystem: null,
    baselineScreens: [],
    proposedScreens: [],
    notes: [],
    demoRoles: [],
    stories: [],
  });
  check("empty demo still renders safely", empty.includes("<!doctype html>") && empty.includes("No baseline screenshot"));

  const noShot = buildFeatureDemoHtml({
    requestTitle: "Remove Fresh finds notice",
    requestDescription: "remove this Fresh finds land here. Send a screenshot...",
    version: 1,
    baseSha: "",
    previewUrl: "https://sales.example.com",
    designSystem: null,
    baselineScreens: [screen({ id: "page-1", name: "Home", route: "/" })],
    proposedScreens: [
      {
        name: "Home",
        route: "/",
        change: "changed",
        purpose: "Remove notice",
        changes: ["REQ-01 remove notice"],
        states: ["Default"],
        baselineId: "page-1",
      },
    ],
    notes: [],
    demoRoles: [],
    stories: [],
  });
  check(
    "demo without after shot says Could not generate",
    noShot.includes("Could not generate")
  );
  check(
    "demo has no fake fallback layout",
    !/Proposed screen layout|States to cover|Proposed by this feature request|Existing screen retained|New screen mock/.test(
      noShot
    )
  );

  console.log("");
  if (failures > 0) {
    console.error(`FAILED: ${failures} assertion(s) failed.`);
    process.exit(1);
  }
  console.log("feature-changes: ok");
}

main();
