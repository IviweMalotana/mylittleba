/**
 * List or delete disposable QA workspaces left in a database.
 *
 *   npx tsx scripts/cleanup-test-workspaces.ts                 # list candidates
 *   npx tsx scripts/cleanup-test-workspaces.ts --confirm       # delete candidates
 *   npx tsx scripts/cleanup-test-workspaces.ts --email=a@b.test --confirm
 *
 * Safety: without --email, only workspaces whose owner/member email ends with
 * `@mylittleba.test` AND whose name looks like a live-check workspace are
 * candidates. Real customer domains are never matched. Always dry-run (no
 * --confirm) first and inspect the list.
 */

import { loadLocalEnv } from "./load-env";

loadLocalEnv();

function flag(name: string): string | undefined {
  const prefix = `--${name}=`;
  const found = process.argv.find((arg) => arg.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

const explicitEmail = flag("email")?.trim().toLowerCase();
const confirm = process.argv.includes("--confirm");
const TEST_EMAIL_SUFFIX = "@mylittleba.test";

async function main() {
  const { PrismaClient } = await import("@prisma/client");
  const db = new PrismaClient();
  try {
    const companies = await db.company.findMany({
      select: {
        id: true,
        name: true,
        slug: true,
        createdAt: true,
        members: {
          select: { role: true, user: { select: { email: true } } },
        },
        _count: { select: { requests: true } },
      },
      orderBy: { createdAt: "asc" },
    });

    type Row = (typeof companies)[number];
    function candidate(company: Row): boolean {
      const emails = company.members.map((m) => m.user.email.toLowerCase());
      if (explicitEmail) return emails.includes(explicitEmail);
      const onlyTestAccounts = emails.length > 0 && emails.every((e) => e.endsWith(TEST_EMAIL_SUFFIX));
      return onlyTestAccounts && /livecheck|qa|test/i.test(company.name);
    }

    const matches = companies.filter(candidate);
    console.log(`Workspaces in database: ${companies.length}`);
    if (matches.length === 0) {
      console.log("No disposable test workspaces matched.");
      return;
    }
    for (const company of matches) {
      console.log(
        `- ${company.id} | ${company.name} | slug=${company.slug} | members=${company.members
          .map((m) => m.user.email)
          .join(",")} | requests=${company._count.requests} | created=${company.createdAt.toISOString()}`
      );
    }
    if (!confirm) {
      console.log("\nDry run only. Re-run with --confirm to delete the workspaces above.");
      return;
    }
    for (const company of matches) {
      await db.company.delete({ where: { id: company.id } });
      console.log(`Deleted workspace ${company.id} (${company.name})`);
    }
    // Also remove the QA login accounts left behind once they belong to no
    // workspace and have not authored anything elsewhere.
    const candidateEmails = new Set(
      matches.flatMap((company) => company.members.map((m) => m.user.email))
    );
    let removedUsers = 0;
    for (const email of candidateEmails) {
      const deleted = await db.user.deleteMany({
        where: {
          email,
          memberships: { none: {} },
          createdRequests: { none: {} },
          decisions: { none: {} },
        },
      });
      removedUsers += deleted.count;
    }
    console.log(`\nDeleted ${matches.length} disposable workspace(s) and ${removedUsers} orphaned test user account(s).`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error("Cleanup failed:", err);
  process.exit(1);
});
