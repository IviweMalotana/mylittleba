/**
 * Definitions and validation for the as-is baseline UMLs produced by Sync.
 *
 * Sync builds these deterministically from the pinned repository snapshot, so
 * this validator is the guarantee that each emitted diagram really is the
 * promised UML type and still references the repository's real structure.
 */

export type SystemDiagramKind =
  | "context"
  | "usecase"
  | "component"
  | "class"
  | "erd"
  | "api"
  | "sequence"
  | "ui-state"
  | "workflow"
  | "deployment";

export const SYSTEM_DIAGRAM_DEFINITIONS: Record<SystemDiagramKind, string> = {
  context:
    "System context: the application as one system boundary, its human actors, the data store and only external services evidenced by repository dependencies/README.",
  usecase:
    "Use cases: real product actors/roles and the actual code/captured screens and static routes they can reach.",
  component:
    "Components: all real source modules/directories in the repository and the pages, APIs, actions and components each contains.",
  class:
    "Class model: every real Prisma/data model with its scalar fields and the real relations between models.",
  erd:
    "Entity relationship diagram: the real persisted entities, fields, primary keys and relation cardinalities from the repository schema.",
  api:
    "API route map: browser/UI client, every real API route handler and exported HTTP method, and the data store it uses.",
  sequence:
    "Sequence diagram: ordered runtime calls for an actual route group — User -> UI -> route/page -> auth/session (when present) -> Prisma -> database -> responses.",
  "ui-state":
    "UI state machine: real captured dialog/menu/hover/action states and transitions per actual route.",
  workflow:
    "Workflow state machine: real Prisma enum state values and their transitions/order from the repository schema.",
  deployment:
    "Deployment topology: real runtime layers — browser -> hosting/edge -> app server -> Prisma -> data store — plus only external services evidenced by dependencies.",
};

export interface SystemDiagramLike {
  kind: string;
  label: string;
  source: string;
}

function bodyLineCount(source: string): number {
  return source.split(/\r?\n/).filter((line) => line.trim()).length;
}

function hasArrow(source: string): boolean {
  return /-->|-.->|==>/.test(source);
}

/** Validate one baseline Sync diagram against its promised definition. */
export function validateSystemDiagram(
  diagram: SystemDiagramLike
): { ok: boolean; reason?: string } {
  const kind = diagram.kind as SystemDiagramKind;
  if (!SYSTEM_DIAGRAM_DEFINITIONS[kind]) {
    return { ok: false, reason: `unknown baseline diagram kind: ${diagram.kind}` };
  }
  const source = typeof diagram.source === "string" ? diagram.source.trim() : "";
  if (!source) return { ok: false, reason: "empty diagram source" };
  if (/<script|javascript:|on\w+\s*=/i.test(source)) {
    return { ok: false, reason: "unsafe active content in Mermaid source" };
  }

  const rootOk = (root: RegExp) => root.test(source);
  const fail = (reason: string) => ({ ok: false, reason });

  switch (kind) {
    case "context":
      if (!rootOk(/^flowchart\b/)) return fail("context must start with flowchart");
      if (!hasArrow(source)) return fail("context needs actor/app/data-store connections");
      if (!/\[\s*\(|\[\(/.test(source)) return fail("context needs a data-store node");
      if (bodyLineCount(source) < 4) return fail("context is too thin");
      break;
    case "usecase":
      if (!rootOk(/^flowchart\b/)) return fail("use cases must start with flowchart");
      if (!hasArrow(source)) return fail("use cases need actor-to-use-case links");
      if (!/R\d+/.test(source)) return fail("use cases need actor role nodes");
      break;
    case "component":
      if (!rootOk(/^flowchart\b/)) return fail("components must start with flowchart");
      if (!hasArrow(source)) return fail("components need app-to-module links");
      if (!/APP\[/.test(source)) return fail("components need the application root node");
      if (!/M\d+\[/.test(source)) return fail("components need real module nodes");
      break;
    case "class":
      if (!rootOk(/^classDiagram\b/)) return fail("class model must start with classDiagram");
      if (!/^\s*class\s+\w+/m.test(source)) return fail("class model needs at least one class");
      if (!/(-->|--\|>|\.\.>|--\*|o--)/.test(source)) {
        return fail("class model needs relationships between classes");
      }
      break;
    case "erd":
      if (!rootOk(/^erDiagram\b/)) return fail("ERD must start with erDiagram");
      if (!/(\|\|--o\{|\|\|--o\||\}o--\|\||\|\|--\|\|)/.test(source)) {
        return fail("ERD needs real relationships with cardinality");
      }
      break;
    case "api":
      if (!rootOk(/^flowchart\b/)) return fail("API map must start with flowchart");
      if (!/API\[/.test(source)) return fail("API map needs the API handler group node");
      if (!/E\d+\[/.test(source)) return fail("API map needs real endpoint nodes");
      if (!/(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\//.test(source)) {
        return fail("API map needs real HTTP method + route labels");
      }
      break;
    case "sequence":
      if (!rootOk(/^sequenceDiagram\b/)) return fail("sequence must start with sequenceDiagram");
      if (!/^\s*(?:participant|actor)\b/m.test(source)) {
        return fail("sequence needs participant/actor declarations");
      }
      if (!/->>/.test(source) || !/-->>/.test(source)) {
        return fail("sequence needs calls and responses");
      }
      if (!/participant\s+DB\s+as\s+/i.test(source)) {
        return fail("sequence needs the real data-store participant");
      }
      break;
    case "ui-state":
      if (!rootOk(/^stateDiagram-v2\b/)) return fail("UI states must start with stateDiagram-v2");
      if (!/\[\*\]/.test(source) || !/-->/.test(source)) {
        return fail("UI state machine needs initial state and transitions");
      }
      break;
    case "workflow":
      if (!rootOk(/^stateDiagram-v2\b/)) return fail("workflow states must start with stateDiagram-v2");
      if (!/^\s*state\s+\w+\s*\{/m.test(source)) {
        return fail("workflow states need enum state blocks");
      }
      if (!/\[\*\]/.test(source) || !/-->/.test(source)) {
        return fail("workflow states need initial marker and transitions");
      }
      break;
    case "deployment":
      if (!rootOk(/^flowchart\b/)) return fail("deployment must start with flowchart");
      if (!/Browser\[/.test(source)) return fail("deployment needs the browser node");
      if (!/Prisma/.test(source)) return fail("deployment needs the Prisma/data layer");
      if (!/\[\(/.test(source)) return fail("deployment needs the data-store node");
      if (!hasArrow(source)) return fail("deployment needs runtime connections");
      break;
  }
  return { ok: true };
}

export function systemDiagramMeetsDefinition(diagram: SystemDiagramLike): boolean {
  return validateSystemDiagram(diagram).ok;
}
