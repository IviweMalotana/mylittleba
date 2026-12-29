"use client";

import { useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";

interface DeepgramMessage {
  type?: string;
  is_final?: boolean;
  channel?: { alternatives?: { transcript?: string }[] };
}

function SendButton({ disabled }: { disabled: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button
      className="nr-send"
      type="submit"
      disabled={disabled || pending}
      aria-label={pending ? "Sending" : "Send message"}
      title="Send"
    >
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M12 19V5" />
        <path d="M5 12l7-7 7 7" />
      </svg>
    </button>
  );
}

export function NewRequestChat({
  defaultRepo,
  deepgramEnabled,
  initialMessage = "",
  compact = false,
  stayOnHome = false,
}: {
  defaultRepo: string | null;
  deepgramEnabled: boolean;
  initialMessage?: string;
  compact?: boolean;
  stayOnHome?: boolean;
}) {
  const [message, setMessage] = useState(initialMessage);
  const [sent, setSent] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [message]);

  // Deepgram live voice input (same streaming bridge as discovery).
  const [listening, setListening] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [interim, setInterim] = useState("");
  const audioRef = useRef<ReadableStreamDefaultController<Uint8Array> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const finalRef = useRef("");
  const stoppingRef = useRef(false);

  useEffect(() => {
    return () => {
      try {
        recorderRef.current?.stop();
      } catch {
        /* already stopped */
      }
      streamRef.current?.getTracks().forEach((track) => track.stop());
      try {
        audioRef.current?.close();
      } catch {
        /* already closed */
      }
      abortRef.current?.abort();
    };
  }, []);

  function handleTranscript(data: DeepgramMessage) {
    if (data.type !== "Results") return;
    const transcript = data.channel?.alternatives?.[0]?.transcript?.trim();
    if (!transcript) return;
    if (data.is_final) {
      finalRef.current = `${finalRef.current} ${transcript}`.trim();
      setInterim("");
    } else {
      setInterim(transcript);
    }
  }

  async function pump(response: Response) {
    if (!response.body) return;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          try {
            handleTranscript(JSON.parse(line) as DeepgramMessage);
          } catch {
            /* keep-alive */
          }
        }
      }
    } catch (err) {
      if (!stoppingRef.current) {
        setVoiceError(`The Deepgram stream stopped: ${(err as Error).message}`);
      }
    } finally {
      setListening(false);
      setConnecting(false);
    }
  }

  async function startListening() {
    setVoiceError(null);
    setConnecting(true);
    finalRef.current = "";
    setInterim("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      streamRef.current = stream;
      const preferred = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find(
        (m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)
      );
      const mime = preferred ?? "audio/webm";
      const audio = new ReadableStream<Uint8Array>({
        start(controller) {
          audioRef.current = controller;
        },
      });
      const abort = new AbortController();
      abortRef.current = abort;
      const init = {
        method: "POST",
        headers: { "content-type": mime },
        body: audio,
        signal: abort.signal,
        duplex: "half",
      } as RequestInit & { duplex: "half" };
      const response = await fetch("/api/deepgram/stream", init);
      if (!response.ok) {
        const detail = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(detail.error ?? `Deepgram returned ${response.status}.`);
      }
      const recorder = preferred
        ? new MediaRecorder(stream, { mimeType: preferred })
        : new MediaRecorder(stream);
      recorder.ondataavailable = async (event) => {
        if (event.data.size === 0) return;
        try {
          audioRef.current?.enqueue(new Uint8Array(await event.data.arrayBuffer()));
        } catch {
          /* closed */
        }
      };
      recorder.start(250);
      recorderRef.current = recorder;
      setListening(true);
      setConnecting(false);
      void pump(response);
    } catch (err) {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      try {
        audioRef.current?.close();
      } catch {
        /* closed */
      }
      audioRef.current = null;
      abortRef.current?.abort();
      abortRef.current = null;
      setVoiceError((err as Error).message);
      setConnecting(false);
      setListening(false);
    }
  }

  async function stopListening() {
    if (stoppingRef.current) return;
    stoppingRef.current = true;
    try {
      recorderRef.current?.stop();
    } catch {
      /* stopped */
    }
    recorderRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    try {
      audioRef.current?.close();
    } catch {
      /* closed */
    }
    audioRef.current = null;
    setListening(false);
    setInterim("");
    await new Promise((resolve) => setTimeout(resolve, 700));
    const text = finalRef.current.trim();
    if (text) {
      setMessage((prev) => `${prev.trim()}${prev.trim() ? " " : ""}${text}`.trim());
    }
    stoppingRef.current = false;
  }

  const trimmed = message.trim();
  const deriveTitle = (text: string): string => {
    const clean = text.replace(/\s+/g, " ").trim();
    if (/^change\s+/i.test(clean)) {
      const dotTo = clean.search(/\.\s+to\s+/i);
      if (dotTo > 0) {
        const next = clean.slice(dotTo).replace(/^\.\s+to\s+/i, "").trim();
        if (next) return `Copy update: ${next.slice(0, 70)}`;
      }
    }
    return clean.slice(0, 500) || "New feature request";
  };
  const title = deriveTitle(trimmed);

  return (
    <div className={`nr-chat${compact ? " compact" : ""}`}>
      {sent && (
        <div className="nr-thread" aria-live="polite">
          <div className="disc-turn disc-turn-user">
            <div className="disc-bubble disc-bubble-user">{sent}</div>
          </div>
        </div>
      )}
      <form
        action="/api/requests"
        method="post"
        className="nr-form"
        onSubmit={(event) => {
          const data = new FormData(event.currentTarget);
          const text = String(data.get("description") ?? "").trim();
          if (text) setSent(text);
        }}
      >
        <input type="hidden" name="title" value={title} />
        {stayOnHome && <input type="hidden" name="next" value="dashboard" />}
        {defaultRepo && <input type="hidden" name="repoFullName" value={defaultRepo} />}
        <div className="nr-box">
          <textarea
            id="chat-message"
            ref={inputRef}
            name="description"
            required
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                if (trimmed && !sent) event.currentTarget.form?.requestSubmit();
              }
            }}
            placeholder={compact ? "Describe your next change…" : "What are we changing?"}
            rows={1}
            className="nr-input"
            aria-label="Message MyLittleBA"
          />
          <div className="nr-buttons">
            <button
              type="button"
              className={`nr-voice${listening ? " recording" : ""}`}
              aria-label={listening ? "Stop voice recording" : "Start voice recording"}
              title={
                !deepgramEnabled
                  ? "Voice recording needs DEEPGRAM_API_KEY"
                  : listening
                    ? "Stop recording"
                    : "Record with Deepgram"
              }
              disabled={!deepgramEnabled || connecting}
              onClick={() => (listening ? void stopListening() : void startListening())}
            >
              {listening ? (
                <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                  <rect x="6" y="6" width="12" height="12" rx="2" />
                </svg>
              ) : (
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <rect x="9" y="2" width="6" height="12" rx="3" />
                  <path d="M5 10a7 7 0 0 0 14 0" />
                  <path d="M12 17v5" />
                  <path d="M8 22h8" />
                </svg>
              )}
            </button>
            <SendButton disabled={!trimmed || Boolean(sent)} />
          </div>
        </div>
        {(interim || listening || connecting) && (
          <p className="nr-status">
            {connecting ? "Connecting microphone…" : interim ? `Listening: ${interim}` : "Listening… speak now"}
          </p>
        )}
        {voiceError && <p className="nr-status error-text">{voiceError}</p>}
      </form>
    </div>
  );
}
