/**
 * Unit test for the post-login redirect guard. Pure logic; no DB/network.
 *
 * Run: npx tsx scripts/test-safe-next.ts
 */

import { safeNext } from "../src/lib/safe-next";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  if (cond) console.log(`  ok  ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail ? ` - ${detail}` : ""}`);
  }
}

console.log("\nsafe next\n");
check("a console path is kept", safeNext("/console") === "/console");
check("a query string is kept", safeNext("/console?x=1") === "/console?x=1");
check("an absolute URL falls back", safeNext("https://evil.example") === "/dashboard");
check("a protocol-relative URL falls back", safeNext("//evil.example") === "/dashboard");
check("a backslash path falls back", safeNext("/a\\b") === "/dashboard");
check("the leading-backslash open-redirect trick falls back", safeNext("/\\evil.example") === "/dashboard");
check("an encoded backslash falls back", safeNext("/%5cevil.example") === "/dashboard");
check("control characters fall back", safeNext("/ok" + String.fromCharCode(13) + String.fromCharCode(10) + "Location: https://evil.example") === "/dashboard");
check("an empty value falls back", safeNext(null) === "/dashboard");
check("a bare word falls back", safeNext("console") === "/dashboard");

console.log(failures === 0 ? "\nsafe next: ok\n" : `\nsafe next: ${failures} failure(s)\n`);
if (failures > 0) process.exit(1);
