/**
 * Create (or repair) a non-billable internal test workspace.
 *
 * Usage:
 *   npx tsx scripts/create-test-account.ts [email] [password] [name] [workspace]
 *
 * Runs against whatever DATABASE_URL is in the environment. The account is
 * created as OWNER of its own workspace on the Enterprise tier, which has no
 * enforced limits and no checkout path — it is never billed.
 */
import "./load-env";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";

const db = new PrismaClient();

const email = (process.argv[2] ?? "test@bedifferentpackaging.com").trim().toLowerCase();
const password = process.argv[3];
const name = process.argv[4] ?? "test";
const workspaceName = process.argv[5] ?? "Test";

if (!password) {
  console.error(
    "Usage: tsx scripts/create-test-account.ts <email> <password> [name] [workspace]"
  );
  process.exit(1);
}

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "workspace"
  );
}

async function uniqueSlug(base: string): Promise<string> {
  let slug = base;
  let n = 1;
  while (await db.company.findUnique({ where: { slug } })) {
    slug = `${base}-${n++}`;
  }
  return slug;
}

async function main() {
  const passwordHash = await bcrypt.hash(password, 12);

  const existing = await db.user.findUnique({
    where: { email },
    include: { memberships: { include: { company: true } } },
  });

  let userId: string;
  let companyId: string;

  if (existing) {
    userId = existing.id;
    const membership = existing.memberships[0];
    if (membership) {
      companyId = membership.companyId;
      await db.user.update({
        where: { id: userId },
        data: { name: name || existing.name, passwordHash, failedLogins: 0, lockedUntil: null },
      });
      if (membership.role !== "OWNER") {
        await db.membership.update({ where: { id: membership.id }, data: { role: "OWNER" } });
      }
      console.log(`Repaired existing user ${email} in workspace ${membership.company.slug}.`);
    } else {
      const company = await db.company.create({
        data: { name: workspaceName, slug: await uniqueSlug(slugify(workspaceName)) },
      });
      companyId = company.id;
      await db.membership.create({ data: { userId, companyId, role: "OWNER" } });
      await db.user.update({ where: { id: userId }, data: { passwordHash, name } });
      console.log(`Created workspace ${company.slug} for existing user ${email}.`);
    }
  } else {
    const company = await db.company.create({
      data: { name: workspaceName, slug: await uniqueSlug(slugify(workspaceName)) },
    });
    companyId = company.id;
    const user = await db.user.create({
      data: {
        email,
        name,
        passwordHash,
        memberships: { create: { role: "OWNER", companyId } },
      },
    });
    userId = user.id;
    console.log(`Created user ${email} and workspace ${company.slug}.`);
  }

  console.log(JSON.stringify({ email, userId, companyId }, null, 2));
  console.log("Password:", password);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
