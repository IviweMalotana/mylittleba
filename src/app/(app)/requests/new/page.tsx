import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { ensureReposBackfilled, listCompanyRepos } from "@/lib/repos";
import { NewRequestChat } from "@/components/NewRequestChat";
import { features } from "@/lib/env";

export const dynamic = "force-dynamic";

export default async function NewRequestPage(props: {
  searchParams?: Promise<{ title?: string; description?: string; bug?: string }>;
}) {
  const searchParams = await props.searchParams;
  const user = await requireUser();
  const company = await db.company.findUnique({ where: { id: user.companyId } });
  if (company?.githubConnected) {
    await ensureReposBackfilled({ id: company.id, githubDefaultRepo: company.githubDefaultRepo });
  }
  const [repos, projects] = await Promise.all([
    listCompanyRepos(user.companyId),
    db.project.findMany({
      where: { companyId: user.companyId },
      orderBy: { name: "asc" },
      select: { id: true, name: true, repoFullName: true, jiraProjectKey: true },
    }),
  ]);
  const names = repos.map((r) => r.fullName);
  const activeRepo =
    company?.githubDefaultRepo && names.includes(company.githubDefaultRepo)
      ? company.githubDefaultRepo
      : names[0] ?? null;

  return (
    <div>
      <header className="page-head">
        <div>
          <Link
            href="/dashboard"
            className="small muted"
            style={{ display: "inline-block", marginBottom: 10 }}
          >
            ← Workspace
          </Link>
          <p className="eyebrow">Add feature</p>
          <h1>What are we changing?</h1>
          <p className="lede">
            A simple conversation: tell MyLittleBA what you need, by text or voice,
            then refine the brief together on the next screen before anything changes.
          </p>
        </div>
      </header>

      <NewRequestChat
        defaultRepo={activeRepo}
        deepgramEnabled={features.deepgram}
        initialMessage={[searchParams?.title, searchParams?.description]
          .filter(Boolean)
          .join("\n\n")}
      />
    </div>
  );
}
