"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { deleteRequest } from "@/app/actions/requests";
import { NewRequestChat } from "@/components/NewRequestChat";

export interface ChatTurn {
  id: string;
  role: string;
  content: string;
  reason: string;
  options: string[];
  recommendation: string;
}

export interface ChatOutputItem {
  kind: string;
  label: string;
  href: string;
  available: boolean;
}

export interface ChatFeature {
  id: string;
  title: string;
  description: string;
  discoveryState: string;
  turns: ChatTurn[];
  outputs: ChatOutputItem[];
}

export function WorkspaceChat({
  features,
  initialFeatureId,
  defaultRepo,
  deepgramEnabled,
  initialMessage,
  errorMessage,
}: {
  features: ChatFeature[];
  initialFeatureId: string | null;
  defaultRepo: string | null;
  deepgramEnabled: boolean;
  initialMessage: string;
  errorMessage: string | null;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(initialFeatureId);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const selected =
    features.find((feature) => feature.id === selectedId) ?? features[0] ?? null;

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [selected?.id]);

  function selectFeature(id: string) {
    setSelectedId(id);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("feature", id);
      window.history.replaceState(null, "", url.toString());
    } catch {
      /* ignore */
    }
  }

  return (
    <div className="ws-home ws-home-ready">
      <aside className="ws-home-side">
        <section className="ws-home-side-card grow" aria-label="Features">
          <div className="ws-home-side-head">
            <strong>Features</strong>
            <span>{features.length}</span>
          </div>
          <div className="ws-home-feature-scroll">
            {features.length === 0 ? (
              <p className="small muted" style={{ margin: "0 8px" }}>No features yet.</p>
            ) : (
              features.map((row) => (
                <div
                  key={row.id}
                  className={`ws-home-feature-row${selected?.id === row.id ? " active" : ""}`}
                >
                  <button
                    type="button"
                    className="ws-home-feature-item"
                    title={row.title}
                    onClick={() => selectFeature(row.id)}
                  >
                    <span className="ws-home-feature-title">{row.title}</span>
                  </button>
                  <form
                    action={deleteRequest}
                    onSubmit={(event) => {
                      if (!window.confirm("Delete this feature?")) event.preventDefault();
                    }}
                  >
                    <input type="hidden" name="requestId" value={row.id} />
                    <input type="hidden" name="next" value="/dashboard" />
                    <button
                      className="ws-feature-del"
                      type="submit"
                      title="Delete feature"
                      aria-label={`Delete ${row.title}`}
                    >
                      ×
                    </button>
                  </form>
                </div>
              ))
            )}
          </div>
        </section>
      </aside>

      <main className="ws-home-main ws-home-chat">
        {errorMessage && (
          <p className="error" style={{ margin: "12px 20px 0" }}>
            {errorMessage}
          </p>
        )}
        {selected ? (
          <>
            <div ref={scrollRef} className="ws-home-chat-scroll disc-thread ws-chat-thread">
              <div className="disc-turn disc-turn-user disc-turn-first">
                <div className="disc-bubble disc-bubble-request">{selected.description}</div>
              </div>
              {selected.turns.map((turn) => {
                const isAgent = turn.role === "agent";
                return (
                  <div
                    key={turn.id}
                    className={`disc-turn ${isAgent ? "disc-turn-agent" : "disc-turn-user"}`}
                  >
                    <div className={`disc-bubble ${isAgent ? "disc-bubble-agent" : "disc-bubble-user"}`}>
                      {turn.content}
                      {isAgent && turn.reason && <p className="disc-reason">{turn.reason}</p>}
                      {isAgent && turn.options.length > 0 && (
                        <div className="disc-option-list" style={{ marginTop: 10 }}>
                          {turn.options.map((option, index) => (
                            <span
                              key={`${turn.id}-${index}`}
                              className={`disc-option${turn.recommendation === option ? " recommended" : ""}`}
                            >
                              {option}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
              {selected.discoveryState !== "confirmed" && (
                <Link href={`/requests/${selected.id}`} className="btn small" style={{ alignSelf: "flex-start" }}>
                  Continue conversation
                </Link>
              )}
              <div className="disc-turn disc-turn-agent ws-chat-outputs">
                <div className="disc-bubble disc-bubble-agent ws-chat-output-bubble">
                  <div className="ws-chat-pills">
                    {selected.outputs.map((item) =>
                      item.available ? (
                        <Link key={item.kind} href={item.href} className="ws-output-pill">
                          {item.label}
                        </Link>
                      ) : (
                        <span key={item.kind} className="ws-output-pill disabled" aria-disabled="true">
                          {item.label}
                        </span>
                      )
                    )}
                  </div>
                </div>
              </div>
            </div>
          </>
        ) : (
          <div className="ws-home-chat-empty" />
        )}
        <div className="ws-home-composer">
          <NewRequestChat
            defaultRepo={defaultRepo}
            deepgramEnabled={deepgramEnabled}
            initialMessage={initialMessage}
            compact
          />
        </div>
      </main>
    </div>
  );
}
