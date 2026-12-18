import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { ensureReposBackfilled, listCompanyRepos } from "@/lib/repos";
import { NewRequestForm } from "@/components/NewRequestForm";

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
          <p className="eyebrow">Request</p>
          <h1>What are we changing?</h1>
          <p className="lede">
            Describe the problem. MyLittleBA captures the stakeholder conversation, asks
            until the brief is confirmed, then drafts the requirements.
          </p>
        </div>
      </header>

      <div className="panel">
        <div className="panel-body">
          <NewRequestForm
            repos={names}
            defaultRepo={activeRepo}
            projects={projects}
            initialTitle={searchParams?.title ?? ""}
            initialDescription={searchParams?.description ?? ""}
          />
        </div>
      </div>
    </div>
  );
}
