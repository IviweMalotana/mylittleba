import { db } from "../db";
import { decryptSecret } from "../crypto";

/**
 * Read a Figma file as a design source. The connection (token) is company-level;
 * the file can be overridden per project. We record components, styles, frames
 * and a prototype link, not the rendered images, so the baseline stays small.
 */
export interface FigmaProfile {
  connected: boolean;
  fileKey?: string;
  fileName?: string;
  components?: string[];
  styles?: string[];
  screens?: Array<{ id: string; name: string; type: string }>;
  prototypeUrl?: string;
  note?: string;
}

interface FigmaNode {
  id?: string;
  name?: string;
  type?: string;
  children?: FigmaNode[];
}

function collectFrames(node: FigmaNode | undefined, out: FigmaProfile["screens"] = []): NonNullable<FigmaProfile["screens"]> {
  if (!node || out.length >= 60) return out;
  if (node.type === "FRAME" || node.type === "COMPONENT" || node.type === "COMPONENT_SET") {
    if (node.id && node.name) {
      out.push({ id: node.id, name: node.name, type: node.type });
    }
  }
  for (const child of node.children ?? []) collectFrames(child, out);
  return out;
}

export async function learnFigma(
  companyId: string,
  projectFileKey?: string | null,
  projectPrototypeUrl?: string | null
): Promise<FigmaProfile> {
  const row = await db.figmaConnection.findUnique({ where: { companyId } });
  if (!row) return { connected: false, note: "Figma is not connected." };

  const token = decryptSecret(row.tokenCipher);
  if (!token) return { connected: true, note: "The Figma token could not be read." };

  const fileKey = (projectFileKey || row.defaultFileKey || "").trim();
  if (!fileKey) {
    return { connected: true, note: "No Figma file is configured for this company or project." };
  }

  const { figmaHeaders } = await import("../figma-auth");
  const response = await fetch(`https://api.figma.com/v1/files/${encodeURIComponent(fileKey)}`, {
    headers: await figmaHeaders({ ...row, companyId }),
  });
  if (!response.ok) {
    throw new Error(`Figma file read failed: ${response.status}`);
  }
  const file = (await response.json()) as {
    name?: string;
    document?: FigmaNode;
    components?: Record<string, { name?: string }>;
    styles?: Record<string, { name?: string; styleType?: string }>;
  };

  const components = Object.values(file.components ?? {})
    .map((component) => component.name)
    .filter((name): name is string => Boolean(name))
    .slice(0, 40);
  const styles = Object.values(file.styles ?? {})
    .map((style) =>
      style.name ? `${style.name}${style.styleType ? ` (${style.styleType})` : ""}` : null
    )
    .filter((name): name is string => Boolean(name))
    .slice(0, 40);

  return {
    connected: true,
    fileKey,
    fileName: file.name,
    components,
    styles,
    screens: collectFrames(file.document),
    prototypeUrl:
      projectPrototypeUrl ||
      row.defaultPrototypeUrl ||
      `https://www.figma.com/file/${fileKey}`,
  };
}
