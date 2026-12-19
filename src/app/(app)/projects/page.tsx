import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { can } from "@/lib/auth";
import { deleteProject } from "@/app/actions/projects";
import { startBaselineAction } from "@/app/actions/baseline";
import { CompanyJobButton } from "@/components/CompanyJobForms";
import { CreateProjectForm, EditProjectForm } from "@/components/ProjectForms";
import { BaselineProgress } from "@/components/BaselineProgress";

export const dynamic = "force-dynamic";

function formatDate(date: Date | null): string {
  if (!date) return "—";
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export default async function ProjectsPage() {
  const user = await requireUser();
  const canManage = can.manageCompany(user.role);
  const canRun = can.manageCompany(user.role) || can.runPipeline(user.role);

  const [company, projects, requirementRepos, knowledgeCount] = await Promise.all([
    db.company.findUnique({
      where: { id: user.companyId },
      select: { githubConnected: true, githubDefaultRepo: true },
    }),
    db.project.findMany({
      where: { companyId: user.companyId },
      orderBy: { createdAt: "asc" },
      include: {
        _count: {
          select: {
            requests: true,
            releases: true,
            modules: true,
            screens: true,
            routes: true,
            components: true,
            entities: true,
            apis: true,
            businessRules: true,
            journeys: true,
            decisions: true,
          },
        },
      },
    }),
    db.requirementDoc.findMany({
      where: { companyId: user.companyId },
      select: { repo: true },
    }),
    db.knowledgeItem.count({ where: { companyId: user.companyId } }),
  ]);

  const requirementsByRepo = new Map<string, number>();
  for (const doc of requirementRepos) {
    requirementsByRepo.set(doc.repo, (requirementsByRepo.get(doc.repo) ?? 0) + 1);
  }

  const githubReady =
    Boolean(company?.githubConnected) && Boolean(company?.githubDefaultRepo);

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <Link
            href="/dashboard"
            className="small muted"
            style={{ display: "inline-block", marginBottom: 10 }}
          >
            ← Workspace
          </Link>
          <p className="eyebrow">Product model</p>
          <h1>Projects</h1>
          <p className="lede">
            A project pairs one GitHub repository with one Jira project so MyLittleBA
            knows where code, delivery tickets, requirements and the design system
            belong.
          </p>
        </div>
        <Link href="/requirements" className="btn secondary">
          Living requirements
        </Link>
      </header>

      <section className="panel" style={{ marginBottom: 14 }}>
        <div className="panel-head">
          <h2>Full baseline</h2>
          <span className="badge">Learn first</span>
        </div>
        <div className="panel-body stack">
          <p className="small muted" style={{ margin: 0 }}>
            Run this once after connecting the repo and Jira. MyLittleBA reads the
            codebase, design system, existing requirements and Jira language,
            then writes the profile every later brief and story uses.
          </p>
          <BaselineProgress />
          {githubReady && canRun && (
            <form action={startBaselineAction} className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              {projects.length > 0 && (
                <select
                  name="projectId"
                  className="form-select"
                  defaultValue={projects[0].id}
                  aria-label="Project to baseline"
                  style={{ maxWidth: 280 }}
                >
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </select>
              )}
              <button className="btn small" type="submit">
                Run project baseline
              </button>
            </form>
          )}
          {!githubReady && (
            <p className="small muted" style={{ margin: 0 }}>
              Connect GitHub and choose a default repository first.
            </p>
          )}
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Knowledge baseline</h2>
            <p className="muted small">
              {knowledgeCount} knowledge item{knowledgeCount === 1 ? "" : "s"} ·{" "}
              {requirementRepos.length} requirement
              {requirementRepos.length === 1 ? "" : "s"} indexed
            </p>
          </div>
        </div>
        <div className="panel-body stack">
          {!githubReady && (
            <p className="notice" style={{ margin: 0 }}>
              GitHub is not connected (or has no default repository).{" "}
              <Link href="/settings">Connect it in Settings</Link> before seeding
              the requirements corpus or extracting the design system.
            </p>
          )}

          <div className="grid cols-2">
            <CompanyJobButton
              kind="seed_requirements"
              label="Seed requirements corpus"
              pendingLabel="Queueing…"
              disabled={!canRun || !githubReady}
              hint="Reads the repository and records baseline Gherkin requirements in the corpus. Read-only."
            />
            <CompanyJobButton
              kind="extract_design"
              label="Extract design system"
              pendingLabel="Queueing…"
              disabled={!canRun || !githubReady}
              hint="Reads the UI and records components, design rules, routes, screens, APIs and entities."
            />
          </div>

          <p className="small muted" style={{ margin: 0 }}>
            Both jobs run against{" "}
            <span className="mono">
              {company?.githubDefaultRepo ?? "the company default repository"}
            </span>
            . To baseline a different project repo, make it the company default in
            Settings first.
            {!canRun && " Your role can view projects but cannot run these jobs."}
          </p>
        </div>
      </section>

      {canManage ? (
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Add a project</h2>
              <p className="muted small">
                You can leave the repository and Jira key blank and fill them in
                later.
              </p>
            </div>
          </div>
          <div className="panel-body">
            <CreateProjectForm />
          </div>
        </section>
      ) : (
        <div className="notice">
          Only owners and admins can add, edit or remove projects. You can still
          view them below.
        </div>
      )}

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>All projects</h2>
            <p className="muted small">
              {projects.length} project{projects.length === 1 ? "" : "s"}
            </p>
          </div>
        </div>
        <div className="panel-body">
          {projects.length === 0 ? (
            <p className="muted">
              No projects yet. Add one so requests can be tied to a repository and
              a Jira project.
            </p>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table>
                <thead>
                  <tr>
                    <th>Project</th>
                    <th>Repository</th>
                    <th>Jira</th>
                    <th>Baseline</th>
                    <th>Linked work</th>
                    {canManage && <th>Manage</th>}
                  </tr>
                </thead>
                <tbody>
                  {projects.map((project) => {
                    const requirementCount = project.repoFullName
                      ? requirementsByRepo.get(project.repoFullName) ?? 0
                      : 0;
                    const designCount =
                      project._count.modules +
                      project._count.screens +
                      project._count.routes +
                      project._count.components +
                      project._count.entities +
                      project._count.apis +
                      project._count.businessRules +
                      project._count.journeys +
                      project._count.decisions;

                    return (
                      <tr key={project.id}>
                        <td>
                          <div style={{ fontWeight: 560 }}>
                            <Link href={`/projects/${project.id}`}>{project.name}</Link>
                          </div>
                          <div className="small muted mono">{project.slug}</div>
                        </td>
                        <td className="small">
                          {project.repoFullName ? (
                            <span className="mono">{project.repoFullName}</span>
                          ) : (
                            <span className="muted">Not set</span>
                          )}
                          {project.repoFullName &&
                            project.repoFullName === company?.githubDefaultRepo && (
                              <span className="badge ok" style={{ marginLeft: 8 }}>
                                default
                              </span>
                            )}
                        </td>
                        <td className="small mono">
                          {project.jiraProjectKey ?? (
                            <span className="muted">Not set</span>
                          )}
                        </td>
                        <td className="small">
                          <span
                            className={`badge ${project.baselineAt ? "ok" : "role"}`}
                          >
                            {project.baselineAt ? "baseline set" : "no baseline"}
                          </span>
                          <div className="small muted" style={{ marginTop: 4 }}>
                            {formatDate(project.baselineAt)}
                          </div>
                        </td>
                        <td className="small muted">
                          <div>
                            {project._count.requests} request
                            {project._count.requests === 1 ? "" : "s"} ·{" "}
                            {requirementCount} requirement
                            {requirementCount === 1 ? "" : "s"}
                          </div>
                          <div>
                            {designCount} design/model item
                            {designCount === 1 ? "" : "s"} ·{" "}
                            {project._count.releases} release
                            {project._count.releases === 1 ? "" : "s"}
                          </div>
                        </td>
                        {canManage && (
                          <td>
                            <div className="stack" style={{ gap: 8 }}>
                              <details>
                                <summary
                                  className="small"
                                  style={{ cursor: "pointer" }}
                                >
                                  Edit
                                </summary>
                                <EditProjectForm
                                  project={{
                                    id: project.id,
                                    name: project.name,
                                    repoFullName: project.repoFullName,
                                    jiraProjectKey: project.jiraProjectKey,
                                  }}
                                />
                              </details>
                              <form action={deleteProject}>
                                <input
                                  type="hidden"
                                  name="projectId"
                                  value={project.id}
                                />
                                <button
                                  className="btn btn-danger small"
                                  type="submit"
                                  title="Requests and releases linked to this project keep existing but become unassigned."
                                >
                                  Delete
                                </button>
                              </form>
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      <p className="small muted" style={{ marginTop: 14 }}>
        Requirements are counted by repository. Knowledge is company-wide, so it is
        totalled in the baseline panel rather than per project.
      </p>
    </div>
  );
}
