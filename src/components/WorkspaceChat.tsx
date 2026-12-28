"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { markNotificationRead } from "@/app/actions/notifications";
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

export interface ChatOutputGroup {
  key: string;
  label: string;
  items: ChatOutputItem[];
}

export interface ChatFeature {
  id: string;
  title: string;
  description: string;
  discoveryState: string;
  turns: ChatTurn[];
  outputGroups: ChatOutputGroup[];
}

export interface ChatAlertRequest {
  id: string;
  title: string;
}

export interface ChatNotification {
  id: string;
  title: string;
  body: string;
  href: string | null;
}

export function WorkspaceChat({
  features,
  alertRequests,
  notifications,
  initialFeatureId,
  defaultRepo,
  deepgramEnabled,
  initialMessage,
  errorMessage,
}: {
  features: ChatFeature[];
  alertRequests: ChatAlertRequest[];
  notifications: ChatNotification[];
  initialFeatureId: string | null;
  defaultRepo: string | null;
  deepgramEnabled: boolean;
  initialMessage: string;
  errorMessage: string | null;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(initialFeatureId);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const selected = features.find((feature) => feature.id === selectedId) ?? null;
  const alertCount = alertRequests.length + notifications.length;

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [selectedId]);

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
        {alertCount > 0 && (
          <section className="ws-home-side-card" aria-label="Needs attention">
            <div className="ws-home-side-head">
              <strong>Needs attention</strong>
              <span>{alertCount}</span>
            </div>
            <div className="ws-home-alerts">
              {alertRequests.map((row) => (
                <button
                  key={`req-${row.id}`}
                  type="button"
                  className="ws-alert"
                  title={row.title}
                  onClick={() => selectFeature(row.id)}
                >
                  <span className="ws-alert-dot" aria-hidden />
                  <span className="ws-alert-text">
                    <span className="ws-alert-title">{row.title}</span>
                  </span>
                </button>
              ))}
              {notifications.map((item) => (
                <div key={item.id} className="ws-alert">
                  {item.href ? (
                    <Link href={item.href} className="ws-alert-link">
                      <span className="ws-alert-dot" aria-hidden />
                      <span className="ws-alert-text">
                        <span className="ws-alert-title">{item.title}</span>
                        {item.body && <span className="ws-alert-body">{item.body}</span>}
                      </span>
                    </Link>
                  ) : (
                    <span className="ws-alert-link">
                      <span className="ws-alert-dot" aria-hidden />
                      <span className="ws-alert-text">
                        <span className="ws-alert-title">{item.title}</span>
                        {item.body && <span className="ws-alert-body">{item.body}</span>}
                      </span>
                    </span>
                  )}
                  <form action={markNotificationRead}>
                    <input type="hidden" name="id" value={item.id} />
                    <button className="ws-alert-done" type="submit" title="Mark handled" aria-label="Mark handled">
                      ✓
                    </button>
                  </form>
                </div>
              ))}
            </div>
          </section>
        )}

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
                <button
                  key={row.id}
                  type="button"
                  className={`ws-home-feature-item${selected?.id === row.id ? " active" : ""}`}
                  title={row.title}
                  onClick={() => selectFeature(row.id)}
                >
                  <span className="ws-home-feature-title">{row.title}</span>
                </button>
              ))
            )}
          </div>
        </section>
      </aside>

      <main className="ws-home-main ws-home-chat">
        {errorMessage && (
          <p className="error" style={{ margin: 0 }}>
            {errorMessage}
          </p>
        )}
        {selected ? (
          <>
            <div className="ws-home-chat-head">
              <div className="ws-home-chat-head-inner">
                <div className="ws-home-chat-title">{selected.title}</div>
                <Link href={`/requests/${selected.id}`} className="btn secondary small">
                  Open feature
                </Link>
              </div>
            </div>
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
                  <div className="ws-outputs-groups">
                    {selected.outputGroups.map((group) => (
                      <div key={group.key} className="ws-chat-group">
                        <span className="ws-chat-group-label">{group.label}</span>
                        <div className="ws-chat-pills">
                          {group.items.map((item) =>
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
                    ))}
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
