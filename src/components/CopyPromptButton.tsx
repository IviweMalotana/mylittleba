"use client";

import { useState } from "react";
import { CopyButton } from "./CopyButton";

/** Copy button that reveals the full prompt in a hover/focus popover. */
export function CopyPromptButton({
  text,
  label = "Copy prompt for developer",
  heading = "Prompt for developer",
}: {
  text: string;
  label?: string;
  heading?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <span
      className="ws-copy-preview-wrap"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <CopyButton text={text} label={label} className="btn small" />
      {open && (
        <span className="ws-copy-preview-pop" role="tooltip">
          <span className="ws-copy-preview-head">{heading}</span>
          <pre>{text}</pre>
        </span>
      )}
    </span>
  );
}
