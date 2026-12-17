"use client";

import { useMemo, useRef, useState } from "react";

export interface ScreenContent {
  layout: "auth" | "conversation" | "settings" | "form" | "list" | "dashboard" | "article";
  headline: string;
  subheading: string;
  primaryAction: string;
  secondaryAction: string;
  navLabel: string;
  fields: { label: string; placeholder: string }[];
  columns: string[];
  rows: string[][];
  metrics: { label: string; value: string; hint: string }[];
  sections: { title: string; description: string; action: string }[];
  messages: { from: "them" | "me"; text: string }[];
  body?: string[];
  emptyText: string;
  errorText: string;
  successText: string;
}

export interface ScreenView {
  id: string;
  name: string;
  route: string | null;
  purpose: string;
  states: string[];
  confidence: string;
  content?: ScreenContent;
  screenshot?: string;
}

function layoutFor(name: string, route: string | null): ScreenContent["layout"] {
  const key = `${name} ${route ?? ""}`.toLowerCase();
  if (/(login|sign.?in|sign.?up|register|onboarding|auth|password|forgot|reset|verify|confirm)/.test(key)) return "auth";
  if (/(conversation|chat|inbox|messages|thread)/.test(key)) return "conversation";
  if (/(setting|account|profile|preference|team|member)/.test(key)) return "settings";
  if (/(privacy|terms|legal|policy|refund|download|pricing|about|blog|deleted)/.test(key)) return "article";
  if (/(new|create|edit|add|checkout|claim|bulk|upload|form|request)/.test(key)) return "form";
  if (/(dashboard|home|overview|analytics|report|stats)/.test(key) || route === "/" || route === "/app") return "dashboard";
  if (/(list|orders?|products?|projects?|requests?|claims?|customers?|sessions?|calls?|documents?|coach|playbook|matches?|emails?|offers?|invoices?|items?|history|activity)/.test(key)) return "list";
  return "article";
}

/** Fallback content for outputs synced before screen content was stored. */
function fallbackContent(screen: ScreenView, appTitle: string): ScreenContent {
  const layout = layoutFor(screen.name, screen.route);
  const name = screen.name || "Screen";
  const singular = name.endsWith("s") ? name.slice(0, -1) : name;
  const lower = name.toLowerCase();
  const generic = [
    { label: `${singular} name`, placeholder: `e.g. ${singular} reference` },
    { label: "Owner", placeholder: "Assign an owner" },
    { label: "Status", placeholder: "Open" },
    { label: "Notes", placeholder: `Add notes about this ${singular.toLowerCase()}…` },
  ];
  if (layout === "auth") {
    return {
      layout,
      headline: `Welcome back to ${appTitle}`,
      subheading: "Enter your details to continue.",
      primaryAction: "Sign in",
      secondaryAction: "Continue with email",
      navLabel: name,
      fields: [
        { label: "Email address", placeholder: "you@example.com" },
        { label: "Password", placeholder: "••••••••" },
      ],
      columns: [],
      rows: [],
      metrics: [],
      sections: [],
      messages: [],
      emptyText: "No account found for that email address.",
      errorText: "That email and password combination did not work. Try again.",
      successText: "Signed in — opening your workspace.",
    };
  }
  if (layout === "dashboard") {
    return {
      layout,
      headline: name === "Home" ? `Welcome to ${appTitle}` : name,
      subheading: screen.purpose || `${name} in ${appTitle}.`,
      primaryAction: "New record",
      secondaryAction: "Export report",
      navLabel: name,
      fields: [],
      columns: ["Name", "Status", "Updated"],
      rows: [
        ["Northwind Ltd", "Active", "Today"],
        ["Contoso Group", "In review", "Yesterday"],
        ["Fabrikam Inc", "Pending", "3 days ago"],
      ],
      metrics: [
        { label: "Total records", value: "128", hint: "+12 this week" },
        { label: "In progress", value: "24", hint: "8 due today" },
        { label: "Completed", value: "96", hint: "75% completion" },
      ],
      sections: [],
      messages: [],
      emptyText: "Nothing has been recorded yet. Create your first record to get started.",
      errorText: `We could not load ${appTitle}. Try again.`,
      successText: "Dashboard refreshed.",
    };
  }
  if (layout === "conversation") {
    return {
      layout,
      headline: name,
      subheading: `Recent conversations in ${appTitle}.`,
      primaryAction: "New message",
      secondaryAction: "Mark all read",
      navLabel: name,
      fields: [],
      columns: [],
      rows: [],
      metrics: [],
      sections: [],
      messages: [
        { from: "them", text: "Hi, I need help updating the details on my account." },
        { from: "me", text: "Of course — could you share the reference number?" },
        { from: "them", text: "It is #1042. Thanks for the quick reply." },
      ],
      emptyText: "No messages yet. Start a conversation to see replies here.",
      errorText: "Messages could not be loaded. Try again in a moment.",
      successText: "Message sent.",
    };
  }
  if (layout === "settings") {
    return {
      layout,
      headline: name,
      subheading: `Manage ${lower} in ${appTitle}.`,
      primaryAction: "Save changes",
      secondaryAction: "Discard",
      navLabel: name,
      fields: [
        { label: "Display name", placeholder: appTitle },
        { label: "Email address", placeholder: "you@example.com" },
      ],
      columns: [],
      rows: [],
      metrics: [],
      sections: [
        { title: "Profile details", description: "How your name and contact details appear to your team.", action: "Edit" },
        { title: "Notifications", description: "Email and in-app alerts for activity in this workspace.", action: "On" },
        { title: "Security", description: "Password, two-factor sign-in and active sessions.", action: "Manage" },
      ],
      messages: [],
      emptyText: "No settings have been configured yet.",
      errorText: "We could not save those settings. Check the fields and try again.",
      successText: "Settings saved.",
    };
  }
  if (layout === "article") {
    return {
      layout,
      headline: name,
      subheading: screen.purpose || `${name} in ${appTitle}.`,
      primaryAction: "Get started",
      secondaryAction: "Learn more",
      navLabel: name,
      fields: [],
      columns: [],
      rows: [],
      metrics: [],
      sections: [],
      messages: [],
      body: [],
      emptyText: "Nothing has been published here yet.",
      errorText: `We could not load ${name}. Try again in a moment.`,
      successText: "Done.",
    };
  }
  if (layout === "form") {
    return {
      layout,
      headline: name,
      subheading: "Fill in the details below. Fields marked required must be completed before saving.",
      primaryAction: "Save",
      secondaryAction: "Cancel",
      navLabel: name,
      fields: generic,
      columns: [],
      rows: [],
      metrics: [],
      sections: [],
      messages: [],
      emptyText: "Add the required details to continue.",
      errorText: "Some required fields are missing or invalid. Review the highlighted fields.",
      successText: `${singular} saved successfully.`,
    };
  }
  return {
    layout,
    headline: name,
    subheading: `Browse and manage ${lower} in ${appTitle}.`,
    primaryAction: `New ${singular.toLowerCase()}`,
    secondaryAction: "Filter",
    navLabel: name,
    fields: [],
    columns: ["Name", "Status", "Updated"],
    rows: [
      [`${singular} #1042`, "Active", "Today"],
      [`${singular} #1041`, "In review", "Yesterday"],
      [`${singular} #1040`, "Pending", "3 days ago"],
    ],
    metrics: [],
    sections: [],
    messages: [],
    emptyText: `No ${lower} yet. Create the first one to get started.`,
    errorText: `We could not load ${lower}. Try again in a moment.`,
    successText: `${singular} updated.`,
  };
}

function StatusPill({ value }: { value: string }) {
  const tone = /active|completed|resolved|done/i.test(value)
    ? { background: "#eef5ee", borderColor: "#cfe0cf", color: "#2e5b2e" }
    : /review|pending|open|progress/i.test(value)
      ? { background: "#fbf5e8", borderColor: "#eadcbb", color: "#7a5b16" }
      : { background: "#f4f2ec", borderColor: "#ddd9cf", color: "#666" };
  return (
    <span
      style={{
        display: "inline-block",
        padding: "1px 5px",
        borderRadius: 99,
        border: "1px solid",
        fontSize: 6,
        lineHeight: 1.4,
        whiteSpace: "nowrap",
        ...tone,
      }}
    >
      {value}
    </span>
  );
}

function ScreenVisual({
  screen,
  large = false,
  nav,
  appTitle,
}: {
  screen: ScreenView;
  large?: boolean;
  nav: string[];
  appTitle: string;
}) {
  if (screen.screenshot) {
    return (
      <div
        style={{
          borderRadius: large ? 10 : 7,
          border: "1px solid #dfdcd3",
          background: "#fff",
          overflow: "hidden",
          aspectRatio: "16 / 10",
          width: "100%",
          boxShadow: large ? "0 12px 32px rgba(0,0,0,.08)" : "0 1px 2px rgba(0,0,0,.04)",
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={screen.screenshot}
          alt={`${screen.name} screen`}
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
            objectPosition: "top left",
            display: "block",
          }}
        />
      </div>
    );
  }
  const content = screen.content ?? fallbackContent(screen, appTitle);
  const layout = content.layout;
  const compact = !large;
  const gap = compact ? 5 : 10;
  const pad = compact ? 8 : 16;
  const fs = compact ? 7 : 13;
  const smallFs = compact ? 6 : 11;

  const primaryButton = (onClick?: () => void, label = content.primaryAction) => (
    <button
      type="button"
      onClick={onClick}
      style={{
        border: "1px solid #1c1c1a",
        background: "#1c1c1a",
        color: "#fff",
        borderRadius: 99,
        padding: compact ? "2px 6px" : "6px 12px",
        fontSize: smallFs,
        lineHeight: 1.35,
        cursor: "pointer",
        whiteSpace: "nowrap",
        maxWidth: "100%",
        overflow: "hidden",
        textOverflow: "ellipsis",
      }}
    >
      {label}
    </button>
  );
  const ghostButton = (label = content.secondaryAction, onClick?: () => void) => (
    <button
      type="button"
      onClick={onClick}
      style={{
        border: "1px solid #d5d1c7",
        background: "#fff",
        color: "#2a2a27",
        borderRadius: 99,
        padding: compact ? "2px 6px" : "6px 12px",
        fontSize: smallFs,
        lineHeight: 1.35,
        cursor: "pointer",
        whiteSpace: "nowrap",
        maxWidth: "100%",
        overflow: "hidden",
        textOverflow: "ellipsis",
      }}
    >
      {label}
    </button>
  );

  const sidebar = (
    <div
      style={{
        width: compact ? 48 : 130,
        flex: "0 0 auto",
        borderRight: "1px solid #e9e6de",
        background: "#f4f2ec",
        padding: compact ? "7px 5px" : "12px 9px",
        display: "flex",
        flexDirection: "column",
        gap: compact ? 3 : 5,
        overflow: "hidden",
      }}
    >
      <div
        style={{
          fontSize: compact ? 7 : 12,
          fontWeight: 650,
          color: "#1b1b19",
          marginBottom: compact ? 4 : 8,
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {appTitle}
      </div>
      {(nav.length ? nav : ["Home", "Screens"]).slice(0, compact ? 7 : 10).map((item) => {
        const activeItem = item.toLowerCase() === screen.name.toLowerCase();
        return (
          <div
            key={item}
            style={{
              padding: compact ? "2px 4px" : "4px 6px",
              borderRadius: 4,
              fontSize: compact ? 6 : 10.5,
              fontWeight: activeItem ? 600 : 400,
              color: activeItem ? "#fff" : "#5b5850",
              background: activeItem ? "#1c1c1a" : "transparent",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {item}
          </div>
        );
      })}
    </div>
  );

  const metricsBlock = content.metrics.length > 0 && (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap }}>
      {content.metrics.slice(0, 3).map((metric) => (
        <div
          key={metric.label}
          style={{
            border: "1px solid #e9e6de",
            borderRadius: 5,
            padding: compact ? 5 : 9,
            background: "#fff",
            display: "flex",
            flexDirection: "column",
            gap: compact ? 1 : 3,
            minWidth: 0,
          }}
        >
          <span style={{ fontSize: compact ? 5.5 : 10, color: "#888" }}>{metric.label}</span>
          <span style={{ fontSize: compact ? 11 : 20, fontWeight: 600, letterSpacing: "-0.03em", color: "#1b1b19" }}>
            {metric.value}
          </span>
          <span style={{ fontSize: compact ? 5 : 9, color: "#888" }}>{metric.hint}</span>
        </div>
      ))}
    </div>
  );

  const tableBlock = (layout === "list" || layout === "dashboard") && content.rows.length > 0 && (
    <div
      style={{
        border: "1px solid #e9e6de",
        borderRadius: 5,
        overflow: "hidden",
        background: "#fff",
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        flex: compact ? 1 : undefined,
      }}
    >
      {layout === "list" && (
        <div style={{ display: "flex", gap: compact ? 4 : 8, padding: compact ? 5 : 9, borderBottom: "1px solid #eeece5" }}>
          <div
            style={{
              flex: 1,
              border: "1px solid #e2dfd7",
              borderRadius: 4,
              background: "#faf9f6",
              padding: compact ? "2px 5px" : "5px 8px",
              fontSize: smallFs,
              color: "#9a968c",
            }}
          >
            Search {screen.name.toLowerCase()}…
          </div>
          {ghostButton(content.secondaryAction)}
        </div>
      )}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1.5fr 1fr 1fr auto",
          gap: compact ? 4 : 8,
          padding: compact ? "3px 6px" : "6px 10px",
          background: "#faf9f6",
          borderBottom: "1px solid #eeece5",
          fontSize: compact ? 5 : 9,
          textTransform: "uppercase",
          letterSpacing: ".08em",
          color: "#8a8680",
        }}
      >
        {content.columns.slice(0, 3).map((col) => (
          <span key={col}>{col}</span>
        ))}
        <span />
      </div>
      {content.rows.slice(0, compact ? 4 : 5).map((row, rowIndex) => (
        <div
          key={rowIndex}
          style={{
            display: "grid",
            gridTemplateColumns: "1.5fr 1fr 1fr auto",
            gap: compact ? 4 : 8,
            padding: compact ? "3px 6px" : "7px 10px",
            alignItems: "center",
            borderTop: rowIndex === 0 ? "none" : "1px solid #f3f1eb",
            fontSize: compact ? 6 : 11,
            color: "#2c2c29",
          }}
        >
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {row[0]}
          </span>
          <span style={{ overflow: "hidden" }}>
            <StatusPill value={row[1] ?? ""} />
          </span>
          <span style={{ color: "#777", overflow: "hidden", whiteSpace: "nowrap" }}>
            {row[2]}
          </span>
          <span style={{ color: "#555", fontSize: compact ? 5.5 : 10, textDecoration: "underline" }}>
            Open
          </span>
        </div>
      ))}
    </div>
  );

  const fieldsBlock = content.fields.length > 0 && (
    <div style={{ display: "grid", gridTemplateColumns: layout === "auth" ? "1fr" : "1fr 1fr", gap }}>
      {content.fields.slice(0, layout === "settings" ? 2 : 4).map((field) => (
        <div key={field.label} style={{ display: "flex", flexDirection: "column", gap: compact ? 2 : 4 }}>
          <span style={{ fontSize: compact ? 5 : 9.5, color: "#6f6c64", textTransform: "uppercase", letterSpacing: ".05em" }}>
            {field.label}
          </span>
          <div
            style={{
              border: "1px solid #e2dfd7",
              borderRadius: 4,
              background: "#fff",
              padding: compact ? "3px 5px" : "7px 9px",
              fontSize: smallFs,
              color: "#a09c92",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {field.placeholder}
          </div>
        </div>
      ))}
    </div>
  );

  const sectionsBlock = content.sections.length > 0 && (
    <div style={{ display: "flex", flexDirection: "column", gap: compact ? 4 : 8 }}>
      {content.sections.slice(0, compact ? 3 : 3).map((section) => (
        <div
          key={section.title}
          style={{
            border: "1px solid #e9e6de",
            borderRadius: 5,
            background: "#fff",
            padding: compact ? 5 : 10,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: compact ? 6.5 : 11.5, fontWeight: 600, color: "#1f1f1c" }}>
              {section.title}
            </div>
            <div
              style={{
                fontSize: compact ? 5.2 : 10,
                color: "#888",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
                maxWidth: compact ? 110 : 320,
              }}
            >
              {section.description}
            </div>
          </div>
          {ghostButton(section.action)}
        </div>
      ))}
    </div>
  );

  const messagesBlock = content.messages.length > 0 && (
    <div
      style={{
        border: "1px solid #e9e6de",
        borderRadius: 5,
        background: "#fff",
        padding: compact ? 5 : 10,
        display: "flex",
        flexDirection: "column",
        gap: compact ? 4 : 8,
        flex: 1,
        minHeight: 0,
      }}
    >
      {content.messages.slice(0, 3).map((message, index) => (
        <div
          key={index}
          style={{
            alignSelf: message.from === "me" ? "flex-end" : "flex-start",
            maxWidth: "80%",
            background: message.from === "me" ? "#1c1c1a" : "#f0eee7",
            color: message.from === "me" ? "#fff" : "#333",
            borderRadius: 5,
            padding: compact ? "3px 5px" : "7px 10px",
            fontSize: compact ? 5.8 : 11,
            lineHeight: 1.35,
          }}
        >
          {message.text}
        </div>
      ))}
      <div style={{ display: "flex", gap: compact ? 3 : 6, marginTop: "auto" }}>
        <div
          style={{
            flex: 1,
            border: "1px solid #e2dfd7",
            borderRadius: 99,
            background: "#faf9f6",
            padding: compact ? "2px 5px" : "6px 9px",
            fontSize: smallFs,
            color: "#9a968c",
          }}
        >
          Write a reply…
        </div>
        {primaryButton(undefined, "Send")}
      </div>
    </div>
  );

  const body = (
    <div
      style={{
        flex: 1,
        minWidth: 0,
        padding: pad,
        display: "flex",
        flexDirection: "column",
        gap,
        background: layout === "auth" ? "#faf9f6" : "#fff",
        overflow: "hidden",
      }}
    >
      {layout === "auth" ? (
        <div style={{ flex: 1, display: "grid", placeItems: "center", minHeight: 0 }}>
          <div
            style={{
              width: compact ? "74%" : "56%",
              background: "#fff",
              border: "1px solid #e6e3db",
              borderRadius: 6,
              padding: compact ? 7 : 16,
              display: "flex",
              flexDirection: "column",
              gap: compact ? 4 : 8,
              boxShadow: "0 4px 14px rgba(0,0,0,.05)",
            }}
          >
            <span style={{ fontSize: compact ? 5 : 9, textTransform: "uppercase", letterSpacing: ".1em", color: "#999" }}>
              {screen.name}
            </span>
            <div style={{ fontSize: compact ? 8 : 16, fontWeight: 600, lineHeight: 1.2, color: "#1b1b19" }}>
              {content.headline}
            </div>
            <div style={{ fontSize: compact ? 5.5 : 10.5, color: "#777" }}>{content.subheading}</div>
            {content.fields.slice(0, 2).map((field) => (
              <div key={field.label} style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                <span style={{ fontSize: compact ? 4.8 : 9, color: "#6f6c64" }}>{field.label}</span>
                <div
                  style={{
                    border: "1px solid #e2dfd7",
                    borderRadius: 4,
                    background: "#faf9f6",
                    padding: compact ? "3px 5px" : "7px 9px",
                    fontSize: smallFs,
                    color: "#aaa69c",
                  }}
                >
                  {field.placeholder}
                </div>
              </div>
            ))}
            <div style={{ marginTop: compact ? 1 : 4 }}>{primaryButton(undefined, content.primaryAction)}</div>
            <div style={{ fontSize: compact ? 5 : 9.5, color: "#777", textDecoration: "underline" }}>
              {content.secondaryAction}
            </div>
          </div>
        </div>
      ) : (
        <>
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: compact ? 4.8 : 9, textTransform: "uppercase", letterSpacing: ".08em", color: "#9a968c" }}>
                {screen.route ?? "screen"}
              </div>
              <div
                style={{
                  fontSize: compact ? 10 : 18,
                  fontWeight: 600,
                  letterSpacing: "-0.03em",
                  lineHeight: 1.2,
                  color: "#1b1b19",
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                {content.headline}
              </div>
              <div
                style={{
                  fontSize: compact ? 5.4 : 10.5,
                  color: "#7d7a72",
                  lineHeight: 1.35,
                  display: "-webkit-box",
                  WebkitLineClamp: compact ? 1 : 2,
                  WebkitBoxOrient: "vertical",
                  overflow: "hidden",
                }}
              >
                {content.subheading}
              </div>
            </div>
            <div style={{ display: "flex", gap: compact ? 3 : 6, flex: "0 0 auto", paddingTop: 2 }}>
              {primaryButton()}
              {ghostButton()}
            </div>
          </div>

          {metricsBlock}
          {layout === "form" && fieldsBlock}
          {layout === "settings" && fieldsBlock}
          {tableBlock}
          {messagesBlock}
          {sectionsBlock}
          {layout === "article" && (content.body ?? []).length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: compact ? 4 : 8, marginTop: compact ? 2 : 6, minHeight: 0, overflow: "hidden" }}>
              {(content.body ?? []).slice(0, compact ? 4 : 6).map((paragraph, index) => (
                <p
                  key={index}
                  style={{
                    margin: 0,
                    fontSize: compact ? 5.8 : 12.5,
                    lineHeight: 1.5,
                    color: "#3d3c38",
                    display: "-webkit-box",
                    WebkitLineClamp: compact ? 2 : 3,
                    WebkitBoxOrient: "vertical",
                    overflow: "hidden",
                  }}
                >
                  {paragraph}
                </p>
              ))}
            </div>
          )}

          {layout === "form" && (
            <div style={{ display: "flex", gap: compact ? 4 : 8, marginTop: "auto" }}>
              {primaryButton()}
              {ghostButton()}
            </div>
          )}
        </>
      )}
    </div>
  );

  return (
    <div
      style={{
        borderRadius: large ? 10 : 7,
        border: "1px solid #dfdcd3",
        background: "#fff",
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        aspectRatio: "16 / 10",
        width: "100%",
        boxShadow: large ? "0 12px 32px rgba(0,0,0,.08)" : "0 1px 2px rgba(0,0,0,.04)",
      }}
    >
      <div
        style={{
          height: compact ? 18 : 28,
          flex: "0 0 auto",
          borderBottom: "1px solid #e9e6de",
          background: "#f5f3ed",
          display: "flex",
          alignItems: "center",
          gap: compact ? 3 : 5,
          padding: compact ? "0 6px" : "0 10px",
        }}
      >
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            style={{
              width: compact ? 4 : 7,
              height: compact ? 4 : 7,
              borderRadius: 99,
              background: "#d5d1c8",
              flex: "0 0 auto",
            }}
          />
        ))}
        <div
          style={{
            flex: 1,
            height: compact ? 9 : 15,
            marginLeft: compact ? 4 : 8,
            borderRadius: 99,
            background: "#fff",
            border: "1px solid #e6e3db",
            fontSize: compact ? 5.2 : 9.5,
            color: "#8b877d",
            display: "flex",
            alignItems: "center",
            padding: `0 ${compact ? 4 : 8}px`,
            overflow: "hidden",
            whiteSpace: "nowrap",
          }}
        >
          {screen.route ?? ""}
        </div>
      </div>
      <div style={{ flex: 1, minHeight: 0, display: "flex" }}>
        {layout !== "auth" && sidebar}
        {body}
      </div>
    </div>
  );
}

export function DesignOutput({
  screens,
  components,
  prototypeSrc,
  appTitle = "App",
}: {
  screens: ScreenView[];
  components: string[];
  prototypeSrc: string;
  appTitle?: string;
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [zoomed, setZoomed] = useState<number | null>(null);
  const [active, setActive] = useState(0);

  const visualScreens = useMemo(() => screens.slice(0, 60), [screens]);
  const nav = useMemo(() => visualScreens.map((screen) => screen.name), [visualScreens]);

  const openInPrototype = (index: number) => {
    setActive(index);
    setZoomed(null);
    const frame = iframeRef.current;
    if (frame?.contentWindow) {
      frame.contentWindow.postMessage({ type: "mlba-screen", index }, "*");
    }
    frame?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  return (
    <>
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2 style={{ margin: 0, fontSize: 16 }}>Clickable prototype</h2>
            <p className="muted small" style={{ margin: "4px 0 0" }}>
              {screens.length} screen{screens.length === 1 ? "" : "s"} — click through
              the app or pick a screen below.
            </p>
          </div>
          {screens.length > 0 && (
            <span className="badge">{active + 1}/{Math.min(screens.length, 40)}</span>
          )}
        </div>
        <div className="panel-body">
          <iframe
            ref={iframeRef}
            title="Clickable app prototype"
            src={prototypeSrc}
            sandbox="allow-scripts"
            style={{
              width: "100%",
              height: "min(72vh, 680px)",
              border: "1px solid #e3e1da",
              borderRadius: 8,
              background: "#fff",
              display: "block",
            }}
          />
        </div>
      </section>

      <section className="panel" style={{ marginTop: 14 }}>
        <div className="panel-head">
          <div>
            <h2 style={{ margin: 0, fontSize: 16 }}>Screens</h2>
            <p className="muted small" style={{ margin: "4px 0 0" }}>
              A visual of every screen found in the repository, filled with example
              content. Click one to preview it or open it in the prototype.
            </p>
          </div>
          <span className="badge">{visualScreens.length}</span>
        </div>
        <div className="panel-body">
          {visualScreens.length === 0 ? (
            <p className="small muted" style={{ margin: 0 }}>
              No screens were detected in the repository file tree.
            </p>
          ) : (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
                gap: 16,
              }}
            >
              {visualScreens.map((screen, index) => (
                <button
                  key={screen.id}
                  type="button"
                  onClick={() => setZoomed(index)}
                  aria-label={`Preview ${screen.name}`}
                  style={{
                    background: "none",
                    border: 0,
                    padding: 0,
                    textAlign: "left",
                    cursor: "pointer",
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                  }}
                >
                  <ScreenVisual screen={screen} nav={nav} appTitle={appTitle} />
                  <span style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "baseline" }}>
                    <strong style={{ fontWeight: 500, fontSize: 13 }}>{screen.name}</strong>
                    <span className="mono small muted" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {screen.screenshot ? "live capture" : "derived preview"} · {screen.route ?? ""}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          )}
          {components.length > 0 && (
            <p className="small muted" style={{ margin: "14px 0 0" }}>
              Components detected: {components.join(", ")}
            </p>
          )}
        </div>
      </section>

      {zoomed !== null && visualScreens[zoomed] && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${visualScreens[zoomed].name} preview`}
          onClick={() => setZoomed(null)}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 100,
            background: "rgba(15,15,14,.55)",
            display: "grid",
            placeItems: "center",
            padding: 20,
          }}
        >
          <div
            onClick={(event) => event.stopPropagation()}
            style={{
              width: "min(940px, 100%)",
              maxHeight: "calc(100vh - 40px)",
              overflowY: "auto",
              background: "#fff",
              borderRadius: 12,
              padding: 18,
              display: "flex",
              flexDirection: "column",
              gap: 12,
              boxShadow: "0 24px 60px rgba(0,0,0,.25)",
            }}
          >
            <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: 18, fontWeight: 550 }}>{visualScreens[zoomed].name}</h2>
                <p className="small muted" style={{ margin: "3px 0 0" }}>
                  {visualScreens[zoomed].route ?? "screen"} · {visualScreens[zoomed].purpose}
                </p>
              </div>
              <button className="btn secondary small" type="button" onClick={() => setZoomed(null)}>
                Close
              </button>
            </div>
            <ScreenVisual screen={visualScreens[zoomed]} large nav={nav} appTitle={appTitle} />
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <button
                className="btn small"
                type="button"
                onClick={() => openInPrototype(zoomed)}
              >
                Open in clickable prototype
              </button>
              {visualScreens[zoomed].states?.length > 0 && (
                <span className="small muted">
                  States: {visualScreens[zoomed].states.join(" · ")}
                </span>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
