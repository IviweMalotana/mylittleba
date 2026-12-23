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
      className="btn small"
      type="submit"
      disabled={disabled || pending}
      style={{ flex: "0 0 auto", borderRadius: 999 }}
    >
      {pending ? "Sending..." : "Send"}
    </button>
  );
}

export function NewRequestChat({
  defaultRepo,
  deepgramEnabled,
  initialMessage = "",
  compact = false,
}: {
  defaultRepo: string | null;
  deepgramEnabled: boolean;
  initialMessage?: string;
  compact?: boolean;
}) {
  const [message, setMessage] = useState(initialMessage);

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
    return clean.split("\n")[0].slice(0, 80) || "New feature request";
  };
  const title = deriveTitle(trimmed);

  return (
    <div className="stack" style={{ gap: 14 }}>
      {!compact && (
        <div
          className="panel"
          style={{ margin: 0, padding: "14px 18px", display: "flex", gap: 10, alignItems: "center" }}
        >
          <span
            tabIndex={0}
            aria-label="What are we changing? Tell me the feature or bug in your own words. I'll check code, design, UMLs, stories, tests, release notes and bugs, then we'll refine it together before anything changes."
            data-tip="What are we changing? Tell me the feature or bug in your own words. I'll check code, design, UMLs, stories, tests, release notes and bugs, then we'll refine it together before anything changes."
            data-tip-pos="bottom"
            style={{
              width: 34,
              height: 34,
              borderRadius: 99,
              background: "#151514",
              color: "#fff",
              display: "grid",
              placeItems: "center",
              fontSize: 12,
              fontWeight: 650,
              flex: "0 0 auto",
              cursor: "default",
            }}
          >
            BA
          </span>
          <p className="small" style={{ margin: 0, fontWeight: 600 }}>MyLittleBA</p>
        </div>
      )}

      <form action="/api/requests" method="post" className="panel" style={{ margin: 0, padding: 14 }}>
        <input type="hidden" name="title" value={title} />
        {defaultRepo && <input type="hidden" name="repoFullName" value={defaultRepo} />}
        <div
          style={{
            display: "flex",
            gap: 8,
            alignItems: "flex-end",
            border: "1px solid #d9d6ce",
            borderRadius: 18,
            background: "#fff",
            padding: "8px 10px 8px 14px",
          }}
        >
          <textarea
            id="chat-message"
            name="description"
            required
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            placeholder={compact ? "Type your next change…" : "Type or use the microphone…"}
            rows={2}
            style={{
              flex: 1,
              border: 0,
              outline: "none",
              resize: "vertical",
              background: "transparent",
              font: "inherit",
              fontSize: 14,
              lineHeight: 1.5,
              minHeight: 42,
            }}
          />
          <button
            type="button"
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
            style={{
              flex: "0 0 auto",
              width: 38,
              height: 38,
              borderRadius: 99,
              border: "1px solid " + (listening ? "#a33a2f" : "#d9d6ce"),
              background: listening ? "#a33a2f" : "#fff",
              color: listening ? "#fff" : "#151514",
              cursor: deepgramEnabled ? "pointer" : "not-allowed",
              opacity: deepgramEnabled ? 1 : 0.45,
            }}
          >
            {listening ? "■" : "🎙"}
          </button>
          <SendButton disabled={!trimmed} />
        </div>
        {(interim || listening || connecting) && (
          <p className="small muted" style={{ margin: "8px 2px 0" }}>
            {connecting ? "Connecting microphone…" : interim ? `Listening: ${interim}` : "Listening… speak now"}
          </p>
        )}
        {voiceError && <p className="small error-text" style={{ margin: "8px 2px 0" }}>{voiceError}</p>}
      </form>
    </div>
  );
}
