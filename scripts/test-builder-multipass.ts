/**
 * Regression tests for the multi-pass code builder's deterministic helpers:
 * schema delta application (including missing relation back-references) and
 * Prisma field reference validation. These caught the duplicate-playbook
 * (`isDefault`/`name`), bulk-archive (`archivedAt`) and team-invite build
 * failures where generated code referenced fields the schema never gained.
 *
 * Run: npx tsx scripts/test-builder-multipass.ts
 */
import {
  applySchemaDelta,
  findUnknownPrismaFields,
  parsePrismaSchema,
  validateLocalImports,
} from "../src/lib/agents/builder";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  if (cond) console.log(`  ok ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const BASE_SCHEMA = `generator client {
  provider = "prisma-client-js"
}

model Company {
  id        String   @id @default(cuid())
  name      String
  sessions  Session[]
}

model Session {
  id        String   @id @default(cuid())
  companyId String
  title     String
  company   Company  @relation(fields: [companyId], references: [id])
  archivedAt DateTime?

  @@index([companyId])
}

model Playbook {
  id        String   @id @default(cuid())
  companyId String @unique
  content   String
}`;

// Adding a scalar field preserves existing models and inserts before @@index.
{
  const result = applySchemaDelta(BASE_SCHEMA, {
    addFields: [{ model: "Playbook", definition: "name String?" }, { model: "Playbook", definition: "isDefault Boolean @default(false)" }],
    addModels: [],
  });
  const models = parsePrismaSchema(result.schema);
  check("field added to Playbook", Boolean(models.get("Playbook")?.fields.has("name")), result.errors.join("; "));
  check("second field added to Playbook", Boolean(models.get("Playbook")?.fields.has("isDefault")));
  check("existing models preserved", models.has("Company") && models.has("Session"));
  const sessionBody = result.schema.slice(result.schema.indexOf("model Session"), result.schema.indexOf("model Playbook"));
  check("new field inserted before @@index", sessionBody.indexOf("archivedAt") < 0 || sessionBody.indexOf("archivedAt") < sessionBody.indexOf("@@index"));
}

// Duplicate field definitions are ignored rather than duplicated.
{
  const result = applySchemaDelta(BASE_SCHEMA, {
    addFields: [{ model: "Session", definition: "archivedAt DateTime?" }],
  });
  const occurrences = result.schema.match(/archivedAt DateTime\?/g)?.length ?? 0;
  check("duplicate field not added twice", occurrences === 1, `count=${occurrences}`);
  check("duplicate delta reports unchanged", result.changed === false);
}

// New model with a relation gets the opposite relation field on Company.
{
  const result = applySchemaDelta(BASE_SCHEMA, {
    addModels: [
      {
        name: "Invitation",
        definition: "id String @id @default(cuid())\ncompanyId String\ncompany Company @relation(fields: [companyId], references: [id], onDelete: Cascade)\nemail String\nrole String\nstatus String @default(\"pending\")",
      },
    ],
  });
  const models = parsePrismaSchema(result.schema);
  check("new model added", Boolean(models.get("Invitation")));
  check("relation back-reference added", Boolean(models.get("Company")?.fields.has("invitations")), result.schema.slice(result.schema.indexOf("model Company"), result.schema.indexOf("model Session")));
  check("schema remains brace-balanced", (result.schema.match(/\{/g) ?? []).length === (result.schema.match(/\}/g) ?? []).length);
}

// A model definition with doc comments and a full `model X {` header is not double-wrapped.
{
  const result = applySchemaDelta(BASE_SCHEMA, {
    addModels: [
      {
        name: "TeamInvite",
        definition: '/// Pending invite.\nmodel TeamInvite {\n  id String @id @default(cuid())\n  email String\n}',
      },
    ],
  });
  const headers = result.schema.match(/model\s+TeamInvite\s*\{/g)?.length ?? 0;
  check("new model header appears once", headers === 1, `headers=${headers}\n${result.schema.slice(result.schema.indexOf("TeamInvite") - 20)}`);
  check("new model parsed after doc comment", Boolean(parsePrismaSchema(result.schema).get("TeamInvite")?.fields.has("email")));
}

// updateFields can drop @unique / rename a relation; removeFields deletes a field.
{
  const result = applySchemaDelta(BASE_SCHEMA, {
    updateFields: [
      { model: "Playbook", field: "companyId", definition: "companyId String" },
      { model: "Company", field: "sessions", definition: "calls Session[]" },
    ],
  });
  const models = parsePrismaSchema(result.schema);
  check("update removes @unique", models.get("Playbook")?.fields.get("companyId")?.raw === "companyId String", JSON.stringify(models.get("Playbook")?.fields.get("companyId")));
  check("update renames relation field", Boolean(models.get("Company")?.fields.has("calls")) && !models.get("Company")?.fields.has("sessions"));
  const removed = applySchemaDelta(BASE_SCHEMA, { removeFields: [{ model: "Playbook", field: "content" }] });
  check("remove deletes field", !parsePrismaSchema(removed.schema).get("Playbook")?.fields.has("content"));
}

// Truncated full-schema response is rejected instead of corrupting the schema.
{
  const truncated = BASE_SCHEMA.slice(0, BASE_SCHEMA.indexOf("archive") + 20) + "\nmodel Extra { id String";
  const result = applySchemaDelta(BASE_SCHEMA, { schema: truncated, addFields: [{ model: "Session", definition: "deletedAt DateTime?" }] });
  check("truncated schema not accepted", !result.schema.includes("model Extra"));
  check("valid delta still applied", Boolean(parsePrismaSchema(result.schema).get("Session")?.fields.has("deletedAt")));
}

// Prisma field validator catches fields absent from the schema.
{
  const bad = `export async function f() { return db.session.findMany({ where: { companyId: "x", assignedToId: null }, orderBy: { title: "desc" } }); }`;
  const missing = findUnknownPrismaFields(bad, BASE_SCHEMA);
  check("unknown field detected", missing.some((item) => item.model === "Session" && item.field === "assignedToId"), JSON.stringify(missing));
}
{
  const good = `export async function f() { return db.session.findMany({ where: { companyId: "x" }, include: { _count: { select: { messages: true } } } }); }`;
  const withMessages = BASE_SCHEMA.replace("archivedAt DateTime?", "archivedAt DateTime?\n  messages Message[]") +
    `\n\nmodel Message {\n  id String @id @default(cuid())\n  sessionId String\n  role String\n}`;
  const missing = findUnknownPrismaFields(good, withMessages);
  check("valid query has no false positives", missing.length === 0, JSON.stringify(missing));
}
{
  const sameNameOtherModel = `export async function f() { return db.playbook.create({ data: { companyId: "x", content: "y", name: "Copy" } }); }`;
  const missing = findUnknownPrismaFields(sameNameOtherModel, BASE_SCHEMA.replace("name      String", "name      String\n  createdAt DateTime @default(now())"));
  check("field present on a different model is still rejected for target model", missing.some((item) => item.model === "Playbook" && item.field === "name"), JSON.stringify(missing));
}

// Local import validation: missing module and invented symbol.
async function main() {
  const files = [
    { path: "src/lib/auth.ts", contents: `export async function getCurrentUser() { return null; }` },
    { path: "src/app/page.tsx", contents: `import { getCurrentUser } from "@/lib/auth";\nimport { nope } from "@/components/getCurrentUser";\nimport { getSession } from "@/lib/auth";\nexport default function Page() { return <div />; }` },
  ];
  const errors = await validateLocalImports(files, {
    sourceFiles: files.map((f) => f.path),
    loadFile: async () => "",
    proposedFiles: files,
  });
  const pageErrors = errors.get("src/app/page.tsx")?.map((e) => e.message) ?? [];
  check("missing local module detected", pageErrors.some((m) => m.includes("components/getCurrentUser")), JSON.stringify(pageErrors));
  check("invented export detected", pageErrors.some((m) => m.includes('does not export "getSession"')), JSON.stringify(pageErrors));
  check("valid local import passes", !pageErrors.some((m) => m.includes('"@/lib/auth"') && m.includes("getCurrentUser")));

  if (failures > 0) {
    console.log(`\nbuilder multipass: ${failures} failure(s)`);
    process.exit(1);
  }
  console.log("\nbuilder multipass: ok");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
