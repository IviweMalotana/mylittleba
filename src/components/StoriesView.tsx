"use client";

import { useMemo, useState } from "react";
import { MarkdownView, prettyHeading } from "@/components/MarkdownView";

interface StorySection {
  title: string;
  body: string;
}

function parseStories(content: string): StorySection[] {
  const lines = content.split(/\r?\n/);
  const sections: Array<{ title: string; body: string[] }> = [];
  let current: { title: string; body: string[] } | null = null;
  for (const line of lines) {
    const match = line.match(/^#{1,3}\s+(.+?)\s*$/);
    if (match) {
      current = { title: match[1].trim(), body: [] };
      sections.push(current);
    } else if (current) {
      current.body.push(line);
    }
  }
  return sections
    .map((section) => ({
      title: prettyHeading(section.title.replace(/^Story\s+\d+\s*[:.-]\s*/i, "").trim()),
      body: section.body.join("\n").trim(),
    }))
    .filter((section) => {
      const hay = `${section.title}\n${section.body}`;
      if (/^(baseline user stories|overview|introduction)$/i.test(section.title)) return false;
      if (/^scoped to capabilities/i.test(section.body)) return false;
      // Keep actual story sections (role/goal or acceptance criteria), drop meta preamble.
      return /(As an?\b|I want\b|Given\b|When\b|Then\b|acceptance criteria)/i.test(hay);
    });
}

function storyRole(body: string): string {
  const match = body.match(/\bAs an?\s+([^,\n.]+)/i);
  if (!match) return "General";
  const role = match[1].replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
  return role.length > 40 ? `${role.slice(0, 38)}…` : role;
}

export function StoriesView({ content }: { content: string }) {
  const stories = useMemo(() => parseStories(content), [content]);
  const [query, setQuery] = useState("");
  const [role, setRole] = useState("all");
  const [criteriaOnly, setCriteriaOnly] = useState(false);
  const [openIndexes, setOpenIndexes] = useState<Set<number>>(() => new Set([0]));

  const roles = useMemo(() => {
    const set = new Set<string>();
    for (const story of stories) set.add(storyRole(story.body));
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [stories]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return stories.filter((story) => {
      const storyRoleName = storyRole(story.body);
      if (role !== "all" && storyRoleName !== role) return false;
      if (criteriaOnly && !/\b(Given|When|Then)\b/i.test(story.body)) return false;
      if (!q) return true;
      return `${story.title}\n${story.body}\n${storyRoleName}`.toLowerCase().includes(q);
    });
  }, [stories, query, role, criteriaOnly]);

  const toggleStory = (index: number) =>
    setOpenIndexes((previous) => {
      const next = new Set(previous);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });

  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="panel" style={{ margin: 0 }}>
        <div className="panel-body stack" style={{ gap: 10 }}>
          <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search stories, roles, criteria…"
              aria-label="Search user stories"
              className="form-input"
              style={{ flex: "1 1 240px", minWidth: 180 }}
            />
            <select
              value={role}
              onChange={(event) => setRole(event.target.value)}
              aria-label="Filter by role"
              className="form-input"
              style={{ width: "auto", minWidth: 150 }}
            >
              <option value="all">All roles</option>
              {roles.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
            <label className="row small" style={{ gap: 6, alignItems: "center", flex: "0 0 auto" }}>
              <input
                type="checkbox"
                checked={criteriaOnly}
                onChange={(event) => setCriteriaOnly(event.target.checked)}
              />
              With acceptance criteria
            </label>
            {(query || role !== "all" || criteriaOnly) && (
              <button
                type="button"
                className="link-button small"
                onClick={() => {
                  setQuery("");
                  setRole("all");
                  setCriteriaOnly(false);
                }}
              >
                Clear
              </button>
            )}
          </div>
          <div className="row" style={{ gap: 8, alignItems: "center" }}>
            <span className="small muted">
              Showing {filtered.length} of {stories.length} stories
            </span>
            <button
              type="button"
              className="link-button small"
              onClick={() => setOpenIndexes(new Set())}
            >
              Collapse all
            </button>
            <button
              type="button"
              className="link-button small"
              onClick={() => setOpenIndexes(new Set(filtered.map((_, index) => index)))}
            >
              Expand all
            </button>
          </div>
        </div>
      </div>

      {filtered.length === 0 ? (
        <p className="small muted" style={{ margin: 0, padding: "8px 2px" }}>
          No stories match this search/filter.
        </p>
      ) : (
        filtered.map((story, index) => {
          const isOpen = openIndexes.has(index);
          return (
            <details
              key={`${story.title}-${index}`}
              className="panel"
              style={{ margin: 0, padding: 0 }}
              open={isOpen}
            >
              <summary
                onClick={(event) => {
                  event.preventDefault();
                  toggleStory(index);
                }}
                style={{
                  cursor: "pointer",
                  padding: "12px 14px",
                  fontWeight: 500,
                  fontSize: 13.5,
                  listStyle: "none",
                  textTransform: "none",
                  display: "flex",
                  alignItems: "baseline",
                  gap: 8,
                }}
              >
                <span className="mono muted small">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <span style={{ flex: 1 }}>{story.title}</span>
                <span className="badge">{storyRole(story.body)}</span>
              </summary>
              <div style={{ padding: "2px 16px 16px", maxWidth: 820 }}>
                <MarkdownView content={story.body} />
              </div>
            </details>
          );
        })
      )}
    </div>
  );
}
