import type { ReactNode } from "react";

/**
 * Small, safe Markdown renderer for workspace outputs (stories, tests,
 * release notes). Handles headings, paragraphs, bold/italic, inline code,
 * bullet and numbered lists, blockquotes and fenced code blocks — without
 * ever showing literal ** markers.
 */

const INLINE =
  /(\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`|\*[^*\n]+\*|_[^_\n]+_|\[[^\]\n]+\]\((https?:\/\/[^)\s]+)\))/g;

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let index = 0;
  for (const match of text.matchAll(INLINE)) {
    const start = match.index ?? 0;
    if (start > lastIndex) nodes.push(text.slice(lastIndex, start).replace(/\*\*/g, ""));
    const token = match[0];
    const key = `${keyPrefix}-${index++}`;
    if (token.startsWith("**") || token.startsWith("__")) {
      nodes.push(
        <strong key={key} style={{ fontWeight: 600, color: "#111" }}>
          {renderInline(token.slice(2, -2), `${key}-b`)}
        </strong>
      );
    } else if (token.startsWith("`")) {
      nodes.push(
        <code
          key={key}
          style={{
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
            fontSize: "0.92em",
            background: "#f2f0ea",
            padding: "1px 5px",
            borderRadius: 4,
          }}
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith("[")) {
      const link = token.match(/^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/);
      nodes.push(
        link ? (
          <a key={key} href={link[2]} target="_blank" rel="noreferrer">
            {link[1]}
          </a>
        ) : (
          token
        )
      );
    } else {
      nodes.push(
        <em key={key}>{renderInline(token.slice(1, -1), `${key}-i`)}</em>
      );
    }
    lastIndex = start + token.length;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex).replace(/\*\*/g, ""));
  return nodes;
}

function inline(text: string, key: string): ReactNode[] {
  return renderInline(text, key);
}

/**
 * Story clauses each start their own line: As a / I want / So that and
 * Given / When / Then / And / But / Or (case-insensitive after punctuation).
 */
function splitStoryClauses(text: string): string[] {
  // Keywords may be wrapped in markdown emphasis (**When**, *Given*, ...).
  const MD = "(?:\\*\\*|\\*|__|_)?";
  // 1. Story role/goal/reason and Gherkin lead-ins always start new lines.
  const stageOne = text
    .replace(
      new RegExp(
        `\\s+(?=${MD}(?:As an?|I want|So that|Given|When|Then|Scenario)\\b)`,
        "gi"
      ),
      "\n"
    )
    .split("\n")
    .map((part) => part.trim())
    .filter(Boolean);

  // 2. And/But/Or only start a new line when they introduce a real clause
  // (capitalised label, or followed by a subject/auxiliary), so phrases like
  // "email and password" stay intact.
  const CLAUSE_NEXT =
    "(?:I|we|you|they|he|she|it|the|this|that|there|my|our|your|a|an|is|are|was|were|has|have|had|can|could|should|would|must|will|does|do|did)";
  const joined = new RegExp(
    `\\s+(?=${MD}(?:And|But|Or)(?:\\*\\*|\\*|__|_)?\\s+${CLAUSE_NEXT}\\b)`,
    "gi"
  );
  const capitalised = new RegExp(`\\s+(?=${MD}(?:And|But|Or)\\b)`, "g");
  const out: string[] = [];
  for (const line of stageOne) {
    const split = line.replace(joined, "\n").replace(capitalised, "\n");
    for (const part of split.split("\n")) {
      const clean = part.trim();
      if (clean) out.push(clean);
    }
  }
  return out;
}

function ClauseLines({ text, keyPrefix }: { text: string; keyPrefix: string }) {
  const parts = splitStoryClauses(text);
  return (
    <>
      {parts.map((part, index) => (
        <span key={`${keyPrefix}-${index}`}>
          {index > 0 && <br />}
          {inline(part, `${keyPrefix}-c${index}`)}
        </span>
      ))}
    </>
  );
}

export function MarkdownView({ content }: { content: string }) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const line = raw.trim();

    if (!line) {
      i++;
      continue;
    }

    // Fenced code block
    if (line.startsWith("```")) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        code.push(lines[i]);
        i++;
      }
      i++;
      blocks.push(
        <pre
          key={`blk-${blockKey++}`}
          style={{
            margin: "10px 0",
            padding: "12px 14px",
            background: "#f7f5f0",
            border: "1px solid #e5e2d9",
            borderRadius: 8,
            fontSize: 12.5,
            lineHeight: 1.55,
            whiteSpace: "pre-wrap",
            overflowX: "auto",
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
          }}
        >
          {code.join("\n")}
        </pre>
      );
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) {
      blocks.push(
        <hr
          key={`blk-${blockKey++}`}
          style={{ border: 0, borderTop: "1px solid #e5e2d9", margin: "16px 0" }}
        />
      );
      i++;
      continue;
    }

    // Headings
    const heading = raw.match(/^(#{1,4})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const level = heading[1].length;
      const text = heading[2];
      const sizes: Record<number, number> = { 1: 20, 2: 16.5, 3: 14.5, 4: 13.5 };
      blocks.push(
        <div
          key={`blk-${blockKey++}`}
          role="heading"
          aria-level={level}
          style={{
            fontSize: sizes[level] ?? 13.5,
            fontWeight: 600,
            letterSpacing: level <= 2 ? "-0.02em" : undefined,
            margin: blocks.length === 0 ? "0 0 8px" : "18px 0 6px",
            lineHeight: 1.35,
            color: "#151514",
          }}
        >
          {inline(text, `h-${blockKey}`)}
        </div>
      );
      i++;
      continue;
    }

    // Blockquote
    if (line.startsWith("> ")) {
      const quote: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quote.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      blocks.push(
        <blockquote
          key={`blk-${blockKey++}`}
          style={{
            margin: "10px 0",
            padding: "6px 12px",
            borderLeft: "3px solid #d8d4c9",
            color: "#5f5c55",
            background: "#faf8f3",
          }}
        >
          {inline(quote.join(" "), `q-${blockKey}`)}
        </blockquote>
      );
      continue;
    }

    // Unordered list
    if (/^[-*+•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+•]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+•]\s+/, ""));
        i++;
      }
      blocks.push(
        <ul
          key={`blk-${blockKey++}`}
          style={{
            margin: "8px 0",
            paddingLeft: 20,
            display: "flex",
            flexDirection: "column",
            gap: 5,
            lineHeight: 1.6,
          }}
        >
          {items.map((item, idx) => (
            <li key={idx} style={{ paddingLeft: 2 }}>
              <ClauseLines text={item} keyPrefix={`li-${blockKey}-${idx}`} />
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list
    if (/^\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      const start = Number(line.match(/^(\d+)/)?.[1] ?? 1);
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+[.)]\s+/, ""));
        i++;
      }
      blocks.push(
        <ol
          key={`blk-${blockKey++}`}
          start={start}
          style={{
            margin: "8px 0",
            paddingLeft: 22,
            display: "flex",
            flexDirection: "column",
            gap: 5,
            lineHeight: 1.6,
          }}
        >
          {items.map((item, idx) => (
            <li key={idx} style={{ paddingLeft: 2 }}>
              <ClauseLines text={item} keyPrefix={`oli-${blockKey}-${idx}`} />
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // Paragraph: collect until blank line or start of another block.
    const paragraph: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,4}\s|[-*+•]\s|\d+[.)]\s|```|>\s?|---+|\*\*\*+)/.test(lines[i].trim())
    ) {
      paragraph.push(lines[i].trim());
      i++;
    }
    if (paragraph.length === 0) {
      // Unicode bullet or similar; treat as paragraph line.
      paragraph.push(line);
      i++;
    }
    blocks.push(
      <p
        key={`blk-${blockKey++}`}
        style={{ margin: "0 0 10px", lineHeight: 1.65, fontSize: 13.5 }}
      >
        {paragraph.map((part, idx) => (
          <span key={idx}>
            {idx > 0 && <br />}
            <ClauseLines text={part} keyPrefix={`p-${blockKey}-${idx}`} />
          </span>
        ))}
      </p>
    );
  }

  return <div className="md-content">{blocks}</div>;
}

/** Turn ALL-CAPS generated headings into readable sentence/title case. */
export function prettyHeading(raw: string): string {
  const title = raw.trim();
  if (!/[A-Z]/.test(title) || title !== title.toUpperCase()) return title;
  return title
    .toLowerCase()
    .replace(/(^|\d+\.\s+|—\s+|–\s+|[.!?]\s+)([a-z])/g, (_m, prefix, char) => `${prefix}${char.toUpperCase()}`)
    .replace(/mynextline/gi, "MyNextLine");
}
