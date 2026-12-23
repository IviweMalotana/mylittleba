"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { WorkspaceIcon, type WorkspaceIconName } from "@/components/WorkspaceIcons";

export interface WorkspaceInfoOutput {
  kind: string;
  label: string;
  href: string;
  icon: WorkspaceIconName;
}

export interface WorkspaceInfoNav {
  href: string;
  label: string;
  icon: WorkspaceIconName;
}

export interface WorkspaceInfoAiSettings {
  mode: "default" | "custom";
  provider: "deepseek" | "openai";
  hasKey: boolean;
  baseUrl: string;
  model: string;
  defaultModel: string;
  defaultBaseUrl: string;
}

export function WorkspaceInfoDialog({
  workspaceName,
  repoFullName,
  githubConnected,
  synced,
  outputs,
  navItems,
  aiSettings,
  canManageAi,
}: {
  workspaceName: string;
  repoFullName: string | null;
  githubConnected: boolean;
  synced: boolean;
  outputs: WorkspaceInfoOutput[];
  navItems: WorkspaceInfoNav[];
  aiSettings: WorkspaceInfoAiSettings;
  canManageAi: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [aiState, setAiState] = useState<WorkspaceInfoAiSettings>(aiSettings);
  const [aiMode, setAiMode] = useState<"default" | "custom">(aiSettings.mode);
  const [aiProvider, setAiProvider] = useState<"deepseek" | "openai">(aiSettings.provider);
  const [aiKey, setAiKey] = useState("");
  const [aiBaseUrl, setAiBaseUrl] = useState(aiSettings.baseUrl);
  const [aiModel, setAiModel] = useState(aiSettings.model);
  const [aiSaving, setAiSaving] = useState(false);
  const [aiMessage, setAiMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  async function saveAi(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAiSaving(true);
    setAiMessage(null);
    try {
      const form = new FormData();
      form.set("aiKeyMode", aiMode);
      form.set("aiProvider", aiProvider);
      form.set("aiApiKey", aiKey);
      form.set("aiBaseUrl", aiBaseUrl);
      form.set("aiModel", aiModel);
      const response = await fetch("/api/workspace/ai", { method: "POST", body: form });
      const data = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        settings?: WorkspaceInfoAiSettings;
      };
      if (!response.ok || !data.ok || !data.settings) {
        setAiMessage({
          tone: "error",
          text: data.error || "The AI key settings could not be saved.",
        });
        return;
      }
      setAiState(data.settings);
      setAiMode(data.settings.mode);
      setAiProvider(data.settings.provider);
      setAiBaseUrl(data.settings.baseUrl);
      setAiModel(data.settings.model);
      setAiKey("");
      setAiMessage({
        tone: "ok",
        text:
          data.settings.mode === "custom"
            ? "Saved. This workspace now uses your own AI key."
            : "Saved. This workspace uses the default DeepSeek key.",
      });
      router.refresh();
    } catch {
      setAiMessage({
        tone: "error",
        text: "Could not reach the server. Check your connection and try again.",
      });
    } finally {
      setAiSaving(false);
    }
  }

  const repoLabel = repoFullName || (githubConnected ? "No repository selected" : "No repository connected");
  const repoNote = repoFullName
    ? synced
      ? "Current repo synced"
      : "Last repo synced"
    : githubConnected
      ? "Choose a repository in Settings"
      : "Connect a repository in Settings";
  const aiStatus =
    aiState.mode === "custom"
      ? `Using your own ${aiState.provider === "openai" ? "OpenAI-compatible" : "DeepSeek"} key${
          aiState.model ? ` · ${aiState.model}` : ""
        }`
      : "Using the default DeepSeek key (included)";

  return (
    <>
      <button
        type="button"
        className="ws-icon-btn ws-info-trigger"
        aria-label="Workspace info"
        aria-haspopup="dialog"
        aria-expanded={open}
        data-tip="Workspace info"
        onClick={() => setOpen(true)}
      >
        <WorkspaceIcon name="grid" />
      </button>

      {open && (
        <div
          className="ws-info-backdrop"
          role="presentation"
          onClick={() => setOpen(false)}
        >
          <div
            className="ws-info-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={`${workspaceName} workspace info`}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="ws-info-head">
              <div>
                <p className="ws-info-eyebrow">Workspace</p>
                <h2>{workspaceName}</h2>
              </div>
              <button
                type="button"
                className="ws-icon-btn"
                aria-label="Close workspace info"
                data-tip="Close"
                data-tip-pos="left"
                onClick={() => setOpen(false)}
              >
                <WorkspaceIcon name="close" />
              </button>
            </div>

            <div className="ws-info-repo" data-tip={repoNote} data-tip-pos="bottom">
              <span className="ws-info-repo-icon" aria-hidden>
                <WorkspaceIcon name="github" size={20} />
              </span>
              <div className="ws-info-repo-text">
                <span className="ws-info-eyebrow">GitHub repo</span>
                <strong>{repoLabel}</strong>
                <span className="ws-info-repo-note">{repoNote}</span>
              </div>
            </div>

            <div className="ws-info-section">
              <div className="ws-info-section-head">
                <p className="ws-info-eyebrow">AI key</p>
                <span className="ws-info-ai-status">{aiStatus}</span>
              </div>
              {canManageAi ? (
                <form className="ws-ai-form" onSubmit={saveAi}>
                  <div className="ws-ai-mode-row" role="group" aria-label="AI key source">
                    <button
                      type="button"
                      className={`ws-ai-choice${aiMode === "default" ? " active" : ""}`}
                      data-tip="Use the included DeepSeek key"
                      aria-pressed={aiMode === "default"}
                      onClick={() => {
                        setAiMode("default");
                        setAiMessage(null);
                      }}
                    >
                      Default
                    </button>
                    <button
                      type="button"
                      className={`ws-ai-choice${aiMode === "custom" ? " active" : ""}`}
                      data-tip="Use your own API key for this workspace"
                      aria-pressed={aiMode === "custom"}
                      onClick={() => {
                        setAiMode("custom");
                        setAiMessage(null);
                      }}
                    >
                      Bring your own
                    </button>
                  </div>
                  {aiMode === "custom" && (
                    <>
                      <div className="ws-ai-row">
                        <label className="ws-ai-field">
                          <span>Provider</span>
                          <select
                            className="form-input"
                            value={aiProvider}
                            onChange={(event) =>
                              setAiProvider(event.target.value === "openai" ? "openai" : "deepseek")
                            }
                          >
                            <option value="deepseek">DeepSeek</option>
                            <option value="openai">OpenAI-compatible</option>
                          </select>
                        </label>
                        <label className="ws-ai-field">
                          <span>Model</span>
                          <input
                            className="form-input"
                            value={aiModel}
                            onChange={(event) => setAiModel(event.target.value)}
                            placeholder={aiProvider === "deepseek" ? aiState.defaultModel : "gpt-4o-mini"}
                            required={aiProvider === "openai"}
                          />
                        </label>
                      </div>
                      <label className="ws-ai-field">
                        <span>API key</span>
                        <input
                          className="form-input"
                          type="password"
                          autoComplete="off"
                          value={aiKey}
                          onChange={(event) => setAiKey(event.target.value)}
                          placeholder={aiState.hasKey ? "Saved key — leave blank to keep" : "Paste your API key"}
                          required={!aiState.hasKey}
                        />
                      </label>
                      <label className="ws-ai-field">
                        <span>Base URL {aiProvider === "deepseek" ? "(optional)" : ""}</span>
                        <input
                          className="form-input"
                          value={aiBaseUrl}
                          onChange={(event) => setAiBaseUrl(event.target.value)}
                          placeholder={
                            aiProvider === "deepseek"
                              ? aiState.defaultBaseUrl
                              : "https://api.openai.com/v1"
                          }
                          required={aiProvider === "openai"}
                        />
                      </label>
                    </>
                  )}
                  {aiMessage && (
                    <p
                      className={`ws-ai-message${aiMessage.tone === "error" ? " error" : " ok"}`}
                      role="status"
                    >
                      {aiMessage.text}
                    </p>
                  )}
                  <button className="btn small ws-ai-save" type="submit" disabled={aiSaving}>
                    {aiSaving ? "Saving…" : "Save AI key setting"}
                  </button>
                </form>
              ) : (
                <p className="small muted" style={{ margin: 0 }}>
                  Only workspace owners and administrators can change the AI key.
                </p>
              )}
            </div>

            <div className="ws-info-section">
              <p className="ws-info-eyebrow">Outputs</p>
              <div className="ws-info-grid ws-info-grid-outputs">
                {outputs.map((item) => (
                  <Link
                    key={item.kind}
                    href={item.href}
                    className="ws-info-btn ws-info-output-btn"
                    data-tip={`Open ${item.label}`}
                    onClick={() => setOpen(false)}
                  >
                    <WorkspaceIcon name={item.icon} size={15} />
                    <span>{item.label}</span>
                  </Link>
                ))}
              </div>
            </div>

            <div className="ws-info-section">
              <p className="ws-info-eyebrow">Workspace</p>
              <div className="ws-info-grid ws-info-grid-nav">
                {navItems.map((item) => (
                  <Link
                    key={item.href}
                    href={item.href}
                    className="ws-info-btn"
                    data-tip={item.label}
                    onClick={() => setOpen(false)}
                  >
                    <WorkspaceIcon name={item.icon} size={15} />
                    <span>{item.label}</span>
                  </Link>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
