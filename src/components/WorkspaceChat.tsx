"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useFormState, useFormStatus } from "react-dom";
import { useRouter } from "next/navigation";
import { deleteRequest } from "@/app/actions/requests";
import {
  answerDiscovery,
  askNextQuestion,
  confirmDiscovery,
  type DiscoveryActionState,
} from "@/app/actions/discovery";
import { NewRequestChat } from "@/components/NewRequestChat";

export interface ChatTurn {
  id: string;
  role: string;
  content: string;
  reason: string;
  options: string[];
  recommendation: string;
  stakeholder: string;
  suggestedStakeholders: string[];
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
  brief: string;
  turns: ChatTurn[];
  outputs: ChatOutputItem[];
}

const DEFAULT_STAKEHOLDERS = [
  "Marketing",
  "Finance",
  "Operations",
  "Support",
  "Engineering",
  "Design",
  "Legal / Compliance",
  "Product",
  "Data",
];

function ReplySendButton() {
  const { pending } = useFormStatus();
  return (
    <button
      className="disc-send"
      type="submit"
      disabled={pending}
      aria-label={pending ? "Sending answer" : "Send answer"}
      title="Send answer"
    >
      {pending ? (
        <span className="disc-send-wait" aria-hidden>···</span>
      ) : (
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M12 19V5" />
          <path d="M5 12l7-7 7 7" />
        </svg>
      )}
    </button>
  );
}

function PendingButton({ idle, busy, className = "btn" }: { idle: string; busy: string; className?: string }) {
  const { pending } = useFormStatus();
  return (
    <button className={className} type="submit" disabled={pending}>
      {pending ? busy : idle}
    </button>
  );
}

function ReplyForm({
  requestId,
  draft,
  setDraft,
  answerAs,
  setAnswerAs,
  choices,
}: {
  requestId: string;
  draft: string;
  setDraft: (value: string) => void;
  answerAs: string;
  setAnswerAs: (value: string) => void;
  choices: string[];
}) {
  const router = useRouter();
  const [state, action] = useFormState<DiscoveryActionState, FormData>(
    answerDiscovery,
    undefined
  );
  const textRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (state?.saved) {
      setDraft("");
      router.refresh();
    }
  }, [state?.saved, router, setDraft]);

  useEffect(() => {
    const el = textRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [draft]);

  return (
    <form action={action} className="disc-answer-form ws-home-reply">
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="stakeholder" value={answerAs} />
      <div className="disc-stakeholder-picker">
        <span className="disc-stakeholder-label">Answering as</span>
        <div className="disc-stakeholder-chips">
          {choices.map((name) => (
            <button
              key={name}
              type="button"
              className={`disc-stakeholder-chip${answerAs === name ? " active" : ""}`}
              onClick={() => setAnswerAs(name)}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      <div className="disc-composer">
        <textarea
          ref={textRef}
          name="answer"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (draft.trim()) event.currentTarget.form?.requestSubmit();
            }
          }}
          placeholder={`${answerAs || "Stakeholder"}’s answer…`}
          rows={1}
          aria-label={`${answerAs || "Stakeholder"}’s answer`}
          required
        />
        <ReplySendButton />
      </div>
      {state?.error && (
        <p className="small error-text" role="alert" style={{ margin: 0 }}>
          {state.error}
        </p>
      )}
    </form>
  );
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
  const router = useRouter();
  const [selectedId, setSelectedId] = useState<string | null>(initialFeatureId);
  const [draft, setDraft] = useState("");
  const [answerAs, setAnswerAs] = useState("");
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const selected =
    selectedId === null
      ? null
      : features.find((feature) => feature.id === selectedId) ?? null;
  const last = selected && selected.turns.length > 0 ? selected.turns[selected.turns.length - 1] : null;
  const awaitingAnswer = Boolean(
    selected &&
      last?.role === "agent" &&
      selected.discoveryState !== "ready" &&
      selected.discoveryState !== "confirmed"
  );
  const readyToConfirm = selected?.discoveryState === "ready";
  const confirmed = selected?.discoveryState === "confirmed";
  const generating = Boolean(
    selected &&
      confirmed &&
      !selected.outputs.some((item) => !item.kind.startsWith("ba-") && item.available)
  );

  const choices = Array.from(
    new Set(
      [
        last?.stakeholder,
        ...(last?.suggestedStakeholders ?? []),
        ...DEFAULT_STAKEHOLDERS,
      ].filter((value): value is string => Boolean(value && value.trim()))
    )
  );

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [selected?.id, selected?.turns.length, selected?.discoveryState]);

  useEffect(() => {
    setDraft("");
    setAnswerAs(last?.stakeholder || "");
    // Reset the reply box when switching conversation or moving to the next question.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id, last?.id]);

  useEffect(() => {
    if (!generating) return;
    const timer = setInterval(() => router.refresh(), 4000);
    return () => clearInterval(timer);
  }, [generating, router]);

  function writeFeatureUrl(id: string | null) {
    try {
      const url = new URL(window.location.href);
      if (id) url.searchParams.set("feature", id);
      else url.searchParams.delete("feature");
      window.history.replaceState(null, "", url.toString());
    } catch {
      /* ignore */
    }
  }

  function selectFeature(id: string) {
    setSelectedId(id);
    writeFeatureUrl(id);
  }

  function startNewFeature() {
    setSelectedId(null);
    writeFeatureUrl(null);
  }

  return (
    <div className="ws-home ws-home-ready">
      <aside className="ws-home-side">
        <button
          type="button"
          className={`ws-new-feature${selected ? "" : " active"}`}
          onClick={startNewFeature}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
            <path d="M12 5v14M5 12h14" />
          </svg>
          <span>New feature</span>
        </button>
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
                const isLatest = turn.id === last?.id;
                const canPick = isAgent && isLatest && awaitingAnswer;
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
                          {canPick ? (
                            turn.options.map((option, index) => (
                              <button
                                key={`${turn.id}-${index}`}
                                type="button"
                                className={`disc-option${turn.recommendation === option ? " recommended" : ""}`}
                                onClick={() => setDraft(option)}
                              >
                                {option}
                              </button>
                            ))
                          ) : (
                            turn.options.map((option, index) => (
                              <span
                                key={`${turn.id}-${index}`}
                                className={`disc-option${turn.recommendation === option ? " recommended" : ""}`}
                              >
                                {option}
                              </span>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
              {(readyToConfirm || confirmed) && selected.brief.trim() && (
                <div className="disc-turn disc-turn-agent">
                  <div className="disc-bubble disc-bubble-agent disc-bubble-brief">
                    {selected.brief}
                  </div>
                </div>
              )}
              {confirmed && (
                <div className="disc-turn disc-turn-agent ws-chat-outputs">
                  <div className="disc-bubble disc-bubble-agent ws-chat-output-bubble">
                    {generating && (
                      <div className="ws-chat-generating">
                        <span className="ws-spinner" aria-hidden />
                        <span>Generating…</span>
                      </div>
                    )}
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
              )}
            </div>
          </>
        ) : (
          <div className="ws-home-newchat">
            <NewRequestChat
              defaultRepo={defaultRepo}
              deepgramEnabled={deepgramEnabled}
              initialMessage={initialMessage}
              compact
              stayOnHome
            />
          </div>
        )}

        {selected && awaitingAnswer && last && (
          <div className="ws-home-composer">
            <ReplyForm
              key={`${selected.id}:${last.id}`}
              requestId={selected.id}
              draft={draft}
              setDraft={setDraft}
              answerAs={answerAs}
              setAnswerAs={setAnswerAs}
              choices={choices}
            />
          </div>
        )}
        {selected && readyToConfirm && (
          <div className="ws-home-composer">
            <form action={confirmDiscovery} className="ws-confirm-bar">
              <input type="hidden" name="requestId" value={selected.id} />
              <input type="hidden" name="next" value="dashboard" />
              <PendingButton idle="Confirm brief & generate change pack" busy="Starting…" />
            </form>
          </div>
        )}
        {selected && !last && !readyToConfirm && !confirmed && (
          <div className="ws-home-composer">
            <form action={askNextQuestion} className="ws-confirm-bar">
              <input type="hidden" name="requestId" value={selected.id} />
              <input type="hidden" name="next" value="dashboard" />
              <PendingButton idle="Start interview" busy="Starting…" />
            </form>
          </div>
        )}
      </main>
    </div>
  );
}
