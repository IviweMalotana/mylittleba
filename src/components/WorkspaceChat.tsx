"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useFormState, useFormStatus } from "react-dom";
import { useRouter } from "next/navigation";
import { decideBrd, retryProposal } from "@/app/actions/requests";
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
  awaitingBrd: boolean;
  brdNarrative: string;
  failed: boolean;
  failureMessage: string;
  canRun: boolean;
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
  const savedRef = useRef(false);

  useEffect(() => {
    if (state?.saved && !savedRef.current) {
      savedRef.current = true;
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

  useEffect(() => {
    const onPick = (event: Event) => {
      const detail = (event as CustomEvent<{ id: string | null }>).detail;
      setSelectedId(detail?.id ?? null);
    };
    window.addEventListener("mlb:feature", onPick);
    return () => window.removeEventListener("mlb:feature", onPick);
  }, []);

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
      !selected.awaitingBrd &&
      !selected.failed &&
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
    setDraft("");
    setAnswerAs(last?.stakeholder || "");
    // Reset the reply box when switching feature or moving to the next question.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id, last?.id]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [selected?.id, selected?.turns.length, selected?.discoveryState, selected?.awaitingBrd]);

  useEffect(() => {
    if (!generating) return;
    const timer = setInterval(() => router.refresh(), 4000);
    return () => clearInterval(timer);
  }, [generating, router]);

  return (
    <div className={`ws-chat-page${selected ? "" : " is-new"}`}>
      {errorMessage && (
        <p className="error ws-chat-error">{errorMessage}</p>
      )}

      {selected ? (
        <>
          <div ref={scrollRef} className="ws-chat-scroll disc-thread ws-chat-thread">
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

            {selected.failed && (
              <div className="disc-turn disc-turn-agent">
                <div className="disc-bubble disc-bubble-agent ws-chat-failed">
                  <strong>Generation failed</strong>
                  {selected.failureMessage && (
                    <p className="small error-text" style={{ margin: "6px 0 0" }}>
                      {selected.failureMessage}
                    </p>
                  )}
                  {selected.canRun && (
                    <form action={retryProposal} style={{ marginTop: 10 }}>
                      <input type="hidden" name="requestId" value={selected.id} />
                      <PendingButton idle="Retry generation" busy="Retrying…" className="btn small" />
                    </form>
                  )}
                </div>
              </div>
            )}

            {selected.awaitingBrd && selected.brdNarrative && (
              <div className="disc-turn disc-turn-agent">
                <div className="disc-bubble disc-bubble-agent ws-chat-brd">
                  <p className="ws-chat-brd-text">{selected.brdNarrative}</p>
                  {selected.canRun && (
                    <form action={decideBrd} className="ws-chat-brd-actions">
                      <input type="hidden" name="requestId" value={selected.id} />
                      <button className="btn small" type="submit" name="decision" value="ACCEPTED">
                        Approve brief
                      </button>
                      <button className="btn secondary small" type="submit" name="decision" value="REJECTED">
                        Reject
                      </button>
                    </form>
                  )}
                </div>
              </div>
            )}

            {confirmed && !selected.failed && !selected.awaitingBrd && (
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

          {awaitingAnswer && last && (
            <div className="ws-chat-composer">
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
          {readyToConfirm && (
            <div className="ws-chat-composer">
              <form action={confirmDiscovery} className="ws-confirm-bar">
                <input type="hidden" name="requestId" value={selected.id} />
                <input type="hidden" name="next" value="dashboard" />
                <PendingButton idle="Confirm brief & generate change pack" busy="Starting…" />
              </form>
            </div>
          )}
          {!last && !readyToConfirm && !confirmed && !selected.failed && (
            <div className="ws-chat-composer">
              <form action={askNextQuestion} className="ws-confirm-bar">
                <input type="hidden" name="requestId" value={selected.id} />
                <input type="hidden" name="next" value="dashboard" />
                <PendingButton idle="Start interview" busy="Starting…" />
              </form>
            </div>
          )}
        </>
      ) : (
        <div className="ws-new-chat-center">
          <NewRequestChat
            defaultRepo={defaultRepo}
            deepgramEnabled={deepgramEnabled}
            initialMessage={initialMessage}
            compact
            stayOnHome
          />
        </div>
      )}
    </div>
  );
}
