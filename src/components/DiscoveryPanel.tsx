"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useFormState, useFormStatus } from "react-dom";
import {
  answerDiscovery,
  askNextQuestion,
  confirmDiscovery,
  type DiscoveryActionState,
} from "@/app/actions/discovery";

export interface DiscoveryTurnView {
  id: string;
  role: string;
  content: string;
  source: string;
  at: string;
  options?: string[];
  recommendation?: string;
  reason?: string;
  stakeholder?: string;
  suggestedStakeholders?: string[];
}

function SubmitButton({
  children,
  className = "btn",
}: {
  children: ReactNode;
  className?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button className={className} type="submit" disabled={pending}>
      {pending ? "Thinking…" : children}
    </button>
  );
}

function SendArrowButton({ disabled }: { disabled: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button
      className="disc-send"
      type="submit"
      disabled={disabled || pending}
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

export function DiscoveryPanel({
  requestId,
  requestText,
  state,
  brief,
  turns,
}: {
  requestId: string;
  requestText: string;
  state: string;
  brief: string;
  turns: DiscoveryTurnView[];
}) {
  const [answer, setAnswer] = useState("");
  const [answerAs, setAnswerAs] = useState("");
  const [answerState, answerAction] = useFormState<DiscoveryActionState, FormData>(
    answerDiscovery,
    undefined
  );
  const answerRef = useRef<HTMLTextAreaElement>(null);

  const last = turns.length > 0 ? turns[turns.length - 1] : null;
  const awaitingAnswer = last?.role === "agent" && state !== "ready" && state !== "confirmed";
  const answered = turns.filter((turn) => turn.role === "stakeholder").length;
  const questionCount = turns.filter((turn) => turn.role === "agent").length;
  const ready = state === "ready";
  const stakeholderChoices = Array.from(
    new Set(
      [
        last?.stakeholder,
        ...(last?.suggestedStakeholders ?? []),
        "Marketing",
        "Finance",
        "Operations",
        "Support",
        "Engineering",
        "Design",
        "Legal / Compliance",
        "Product",
        "Data",
      ].filter((value): value is string => Boolean(value && value.trim()))
    )
  );

  useEffect(() => {
    if (answerState?.saved) {
      setAnswer("");
      if (answerRef.current) answerRef.current.value = "";
    }
  }, [answerState?.saved]);

  useEffect(() => {
    const el = answerRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [answer]);

  useEffect(() => {
    setAnswerAs(last?.stakeholder || "");
  }, [last?.id]);

  return (
    <section className="disc-card" aria-label="Discovery interview">
      <header className="disc-head">
        <h2>{ready ? "Brief ready to confirm" : "Let’s pin down the problem first"}</h2>
        <div className="disc-progress" aria-label={`${answered} answers, ${questionCount} questions`}>
          <span className="disc-progress-count">{answered}</span>
          <span>answer{answered === 1 ? "" : "s"}</span>
          <span className="disc-progress-dot" aria-hidden />
          <span>{questionCount} question{questionCount === 1 ? "" : "s"}</span>
        </div>
      </header>

      <div className="disc-thread">
        <div className="disc-turn disc-turn-user disc-turn-first">
          <div className="disc-turn-label">Your request</div>
          <div className="disc-bubble disc-bubble-request">{requestText}</div>
        </div>

        {turns.map((turn) => {
          const isAgent = turn.role === "agent";
          const options = Array.isArray(turn.options) ? turn.options.filter(Boolean) : [];
          const isLatestQuestion = isAgent && awaitingAnswer && turn.id === last?.id;
          return (
            <div
              key={turn.id}
              className={`disc-turn ${isAgent ? "disc-turn-agent" : "disc-turn-user"}`}
            >
              <div className="disc-turn-label">
                {isAgent
                  ? `MyLittleBA${turn.stakeholder ? ` → ${turn.stakeholder}` : ""}`
                  : `${turn.stakeholder || "You"}${turn.source === "voice" ? " · voice" : ""}`}
              </div>
              <div className={`disc-bubble ${isAgent ? "disc-bubble-agent" : "disc-bubble-user"}`}>
                {isAgent && turn.stakeholder && (
                  <span className="disc-direct-to">To {turn.stakeholder}</span>
                )}
                {turn.content}
                {isAgent && isLatestQuestion && turn.reason && (
                  <p className="disc-reason">Why I’m asking: {turn.reason}</p>
                )}
                {isAgent && isLatestQuestion && options.length > 0 && (
                  <div className="disc-options">
                    <span className="disc-options-label">
                      {turn.recommendation
                        ? `Options · recommended: ${turn.recommendation}`
                        : "Suggested options"}
                    </span>
                    <div className="disc-option-list">
                      {options.map((option, index) => (
                        <button
                          key={`${turn.id}-${index}`}
                          type="button"
                          className={`disc-option${
                            turn.recommendation && option === turn.recommendation ? " recommended" : ""
                          }`}
                          onClick={() => {
                            setAnswer(option);
                            answerRef.current?.focus();
                          }}
                        >
                          {option}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {ready && (
          <div className="disc-turn disc-turn-agent">
            <div className="disc-turn-label">MyLittleBA · confirmed understanding</div>
            <div className="disc-bubble disc-bubble-agent disc-bubble-brief">{brief}</div>
          </div>
        )}
      </div>

      {ready ? (
        <div className="disc-confirm">
          <form action={confirmDiscovery} className="disc-confirm-actions">
            <input type="hidden" name="requestId" value={requestId} />
            <SubmitButton className="btn">Confirm brief &amp; generate change pack</SubmitButton>
          </form>
        </div>
      ) : awaitingAnswer ? (
        <form action={answerAction} className="disc-answer-form">
          <input type="hidden" name="requestId" value={requestId} />
          <input type="hidden" name="stakeholder" value={answerAs || last?.stakeholder || ""} />
          <div className="disc-stakeholder-picker">
            <span className="disc-stakeholder-label">Answering as</span>
            <div className="disc-stakeholder-chips">
              {stakeholderChoices.map((name) => (
                <button
                  key={name}
                  type="button"
                  className={`disc-stakeholder-chip${(answerAs || last?.stakeholder) === name ? " active" : ""}`}
                  onClick={() => setAnswerAs(name)}
                >
                  {name}
                </button>
              ))}
            </div>
          </div>
          <div className="disc-composer">
            <textarea
              id={`disc-answer-${requestId}`}
              ref={answerRef}
              name="answer"
              value={answer}
              onChange={(event) => setAnswer(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  if (answer.trim()) event.currentTarget.form?.requestSubmit();
                }
              }}
              placeholder={`${answerAs || last?.stakeholder || "Stakeholder"}’s answer…`}
              rows={1}
              aria-label={`${answerAs || last?.stakeholder || "Stakeholder"}’s answer`}
              required
            />
            <SendArrowButton disabled={!answer.trim()} />
          </div>
          {answerState?.error && (
            <p className="small error-text" role="alert" style={{ margin: 0 }}>
              {answerState.error}
            </p>
          )}
        </form>
      ) : (
        <form action={askNextQuestion} className="disc-answer-form">
          <input type="hidden" name="requestId" value={requestId} />
          <SubmitButton className="btn">
            {turns.length === 0 ? "Start the interview" : "Ask the next question"}
          </SubmitButton>
        </form>
      )}
    </section>
  );
}
