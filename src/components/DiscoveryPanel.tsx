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
    setAnswerAs(last?.stakeholder || "");
  }, [last?.id]);

  return (
    <section className="disc-card" aria-label="Discovery interview">
      <header className="disc-head">
        <div>
          <p className="disc-kicker">Discovery interview</p>
          <h2>{ready ? "Brief ready to confirm" : "Let’s pin down the problem first"}</h2>
          <p className="disc-sub">
            MyLittleBA asks one sharp question at a time and will not generate the change pack
            until the problem, scope and success check are clear.
          </p>
        </div>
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
      </div>

      {ready ? (
        <div className="disc-confirm">
          <div className="disc-brief">
            <p className="disc-kicker">Confirmed understanding</p>
            <p className="disc-brief-text">{brief}</p>
          </div>
          <form action={confirmDiscovery} className="disc-confirm-actions">
            <input type="hidden" name="requestId" value={requestId} />
            <p className="disc-hint">
              Nothing has been generated yet. Confirm the brief to draft requirements and the
              full change pack.
            </p>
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
          <label htmlFor={`disc-answer-${requestId}`}>
            {(answerAs || last?.stakeholder || "Stakeholder")}’s answer
          </label>
          <textarea
            id={`disc-answer-${requestId}`}
            ref={answerRef}
            name="answer"
            value={answer}
            onChange={(event) => setAnswer(event.target.value)}
            placeholder="Answer in your own words. If you don’t know, say so and tell me who would."
            rows={3}
            className="form-input"
            required
          />
          {answerState?.error && (
            <p className="small error-text" role="alert" style={{ margin: 0 }}>
              {answerState.error}
            </p>
          )}
          <div className="disc-answer-actions">
            <span className="disc-hint">
              One question at a time · answer {Math.min(answered + 1, 6)} of up to 6
            </span>
            <SubmitButton className="btn">Send answer</SubmitButton>
          </div>
        </form>
      ) : (
        <form action={askNextQuestion} className="disc-answer-form">
          <input type="hidden" name="requestId" value={requestId} />
          <p className="disc-hint">
            {turns.length === 0
              ? "Start the interview and I’ll ask the first question."
              : "Ready for the next question."}
          </p>
          <SubmitButton className="btn">
            {turns.length === 0 ? "Start the interview" : "Ask the next question"}
          </SubmitButton>
        </form>
      )}
    </section>
  );
}
