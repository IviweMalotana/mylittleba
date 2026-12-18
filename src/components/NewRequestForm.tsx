"use client";

import { useFormState, useFormStatus } from "react-dom";
import { createRequest, type ReqActionState } from "@/app/actions/requests";

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <button className="btn" type="submit" disabled={pending} style={{ marginTop: 16 }}>
      {pending ? "Filing…" : "File request"}
    </button>
  );
}

export function NewRequestForm({
  repos,
  defaultRepo,
  projects,
  initialTitle = "",
  initialDescription = "",
}: {
  repos: string[];
  defaultRepo: string | null;
  projects: {
    id: string;
    name: string;
    repoFullName: string | null;
    jiraProjectKey: string | null;
  }[];
  initialTitle?: string;
  initialDescription?: string;
}) {
  const [state, action] = useFormState<ReqActionState, FormData>(createRequest, undefined);

  return (
    <form action={action}>
      <label htmlFor="title">Title</label>
      <input id="title" name="title" placeholder="Checkout button does nothing on mobile" required defaultValue={initialTitle} />

      <label htmlFor="description">Description</label>
      <textarea
        id="description"
        name="description"
        placeholder="What did you expect? What happened instead? Steps to see it, if it's a bug."
        required
        defaultValue={initialDescription}
      />

      {repos.length > 0 && (
        <>
          <label htmlFor="repoFullName">Repository</label>
          <select id="repoFullName" name="repoFullName" defaultValue={defaultRepo ?? repos[0]}>
            {repos.map((r) => (
              <option key={r} value={r}>
                {r}
                {r === defaultRepo ? " (default)" : ""}
              </option>
            ))}
          </select>
        </>
      )}

      {projects.length > 0 && (
        <>
          <label htmlFor="projectId">Project (optional)</label>
          <select id="projectId" name="projectId" defaultValue="">
            <option value="">No project</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
                {project.jiraProjectKey ? ` · ${project.jiraProjectKey}` : ""}
              </option>
            ))}
          </select>
        </>
      )}

      <label htmlFor="jiraIssueKey">Existing Jira issue or epic (optional)</label>
      <input
        id="jiraIssueKey"
        name="jiraIssueKey"
        placeholder="ACME-123"
        pattern="[A-Za-z][A-Za-z0-9]*-[0-9]+"
        title="A Jira issue key like ABC-123"
        autoCapitalize="characters"
        autoComplete="off"
      />

      <label htmlFor="priority">Priority</label>
      <select id="priority" name="priority" defaultValue="normal">
        <option value="low">Low</option>
        <option value="normal">Normal</option>
        <option value="high">High</option>
      </select>

      <label htmlFor="designPrototypeUrl">Design prototype URL (optional)</label>
      <input
        id="designPrototypeUrl"
        name="designPrototypeUrl"
        type="url"
        placeholder="https://figma.com/..."
      />

      {state?.error && <div className="error">{state.error}</div>}
      <SubmitButton />
    </form>
  );
}
