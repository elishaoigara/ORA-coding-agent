import {
  createShapeLayer,
  createTextLayer,
  cropImageLayer,
  duplicateLayer,
  moveLayer,
  type EditorDocument,
  type EditorLayer,
  type ImageEditorLayer,
  type ShapeKind,
  type TextAlignment,
  type TextEditorLayer,
} from "@/lib/photoEditor";

export type AutonomousAction =
  | { type: "set_canvas_size"; width: number; height: number }
  | { type: "set_background"; color: string | null }
  | { type: "add_text"; text: string; x: number; y: number; width: number; height: number; fontSize?: number; fill?: string; fontWeight?: TextEditorLayer["fontWeight"]; fontFamily?: "sans" | "serif" | "mono"; align?: TextAlignment; rotation?: number }
  | { type: "add_shape"; shape: ShapeKind; x: number; y: number; width: number; height: number; fill?: string; stroke?: string; strokeWidth?: number; rotation?: number }
  | { type: "edit_text"; layerId?: string; text: string; fontSize?: number; fill?: string; fontWeight?: TextEditorLayer["fontWeight"]; align?: TextAlignment }
  | { type: "apply_filter"; layerId?: string; brightness?: number; contrast?: number; saturation?: number; warmth?: number; blur?: number }
  | { type: "crop_image"; layerId?: string; x: number; y: number; width: number; height: number }
  | { type: "transform_layer"; layerId?: string; x?: number; y?: number; width?: number; height?: number; rotation?: number; opacity?: number }
  | { type: "rename_layer"; layerId: string; name: string }
  | { type: "duplicate_layer"; layerId?: string }
  | { type: "delete_layer"; layerId?: string }
  | { type: "reorder_layer"; layerId: string; direction: "up" | "down" }
  | { type: "set_visibility"; layerId: string; visible: boolean };

export interface AutonomousEditPlan {
  summary: string;
  actions: AutonomousAction[];
}

export interface AutonomousToolResult {
  tool: string;
  ok: boolean;
  message: string;
}

export interface AutonomousExecution {
  document: EditorDocument;
  selectedId: string | null;
  results: AutonomousToolResult[];
  changed: boolean;
}

const FONT_FAMILIES = {
  sans: "Inter, Arial, sans-serif",
  serif: "Georgia, 'Times New Roman', serif",
  mono: "ui-monospace, SFMono-Regular, Menlo, monospace",
} as const;

const COLORS = ["transparent", "#00000000"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function boundedNumber(value: unknown, key: string, minimum: number, maximum: number): number {
  if (!isNumber(value) || value < minimum || value > maximum) {
    throw new Error(`Action field “${key}” must be a number from ${minimum} to ${maximum}.`);
  }
  return value;
}

function optionalNumber(source: Record<string, unknown>, key: string, minimum: number, maximum: number): number | undefined {
  return source[key] === undefined ? undefined : boundedNumber(source[key], key, minimum, maximum);
}

function requiredString(source: Record<string, unknown>, key: string, maximum: number): string {
  const value = source[key];
  if (typeof value !== "string" || !value.trim() || value.length > maximum) {
    throw new Error(`Action field “${key}” must be a non-empty string (max ${maximum} characters).`);
  }
  return value.trim();
}

function optionalColor(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || (!/^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(value) && !COLORS.includes(value))) {
    throw new Error(`Action field “${key}” must be a hex color.`);
  }
  return value;
}

function optionalEnum<T extends string>(source: Record<string, unknown>, key: string, values: readonly T[]): T | undefined {
  const value = source[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !values.includes(value as T)) {
    throw new Error(`Action field “${key}” has an unsupported value.`);
  }
  return value as T;
}

function validateTarget(source: Record<string, unknown>, knownIds: Set<string>, required = false): string | undefined {
  const value = source.layerId;
  if (value === undefined && !required) return undefined;
  if (typeof value !== "string" || !value || !knownIds.has(value)) {
    throw new Error("A tool referenced a layer that does not exist in this design.");
  }
  return value;
}

function validateAction(value: unknown, knownIds: Set<string>): AutonomousAction {
  if (!isRecord(value) || typeof value.type !== "string") {
    throw new Error("Each action must have a tool type.");
  }

  switch (value.type) {
    case "set_canvas_size":
      return {
        type: value.type,
        width: boundedNumber(value.width, "width", 100, 5000),
        height: boundedNumber(value.height, "height", 100, 5000),
      };
    case "set_background": {
      const color = value.color;
      if (color !== null && (typeof color !== "string" || (!/^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(color) && !COLORS.includes(color)))) {
        throw new Error("Background color must be a hex color or null for transparent.");
      }
      return { type: value.type, color: color as string | null };
    }
    case "add_text": {
      const fontWeight = optionalEnum(value, "fontWeight", ["400", "500", "600", "700", "800", "900"] as const);
      const align = optionalEnum(value, "align", ["left", "center", "right"] as const);
      const fontFamily = optionalEnum(value, "fontFamily", ["sans", "serif", "mono"] as const);
      return {
        type: value.type,
        text: requiredString(value, "text", 1500),
        x: boundedNumber(value.x, "x", 0, 100),
        y: boundedNumber(value.y, "y", 0, 100),
        width: boundedNumber(value.width, "width", 1, 100),
        height: boundedNumber(value.height, "height", 1, 100),
        fontSize: optionalNumber(value, "fontSize", 8, 600),
        fill: optionalColor(value, "fill"),
        fontWeight,
        fontFamily,
        align,
        rotation: optionalNumber(value, "rotation", -180, 180),
      };
    }
    case "add_shape":
      return {
        type: value.type,
        shape: optionalEnum(value, "shape", ["rect", "circle", "line"] as const) ?? "rect",
        x: boundedNumber(value.x, "x", 0, 100),
        y: boundedNumber(value.y, "y", 0, 100),
        width: boundedNumber(value.width, "width", 1, 100),
        height: boundedNumber(value.height, "height", 1, 100),
        fill: optionalColor(value, "fill"),
        stroke: optionalColor(value, "stroke"),
        strokeWidth: optionalNumber(value, "strokeWidth", 0, 40),
        rotation: optionalNumber(value, "rotation", -180, 180),
      };
    case "edit_text":
      return {
        type: value.type,
        layerId: validateTarget(value, knownIds),
        text: requiredString(value, "text", 1500),
        fontSize: optionalNumber(value, "fontSize", 8, 600),
        fill: optionalColor(value, "fill"),
        fontWeight: optionalEnum(value, "fontWeight", ["400", "500", "600", "700", "800", "900"] as const),
        align: optionalEnum(value, "align", ["left", "center", "right"] as const),
      };
    case "apply_filter": {
      const action = {
        type: value.type as "apply_filter",
        layerId: validateTarget(value, knownIds),
        brightness: optionalNumber(value, "brightness", 0, 200),
        contrast: optionalNumber(value, "contrast", 0, 200),
        saturation: optionalNumber(value, "saturation", 0, 200),
        warmth: optionalNumber(value, "warmth", 0, 100),
        blur: optionalNumber(value, "blur", 0, 24),
      };
      if ([action.brightness, action.contrast, action.saturation, action.warmth, action.blur].every((item) => item === undefined)) {
        throw new Error("apply_filter needs at least one adjustment value.");
      }
      return action;
    }
    case "crop_image": {
      const x = boundedNumber(value.x, "x", 0, 100);
      const y = boundedNumber(value.y, "y", 0, 100);
      const width = boundedNumber(value.width, "width", 1, 100);
      const height = boundedNumber(value.height, "height", 1, 100);
      if (x + width > 100 || y + height > 100) throw new Error("A crop must stay within the image bounds.");
      return { type: value.type, layerId: validateTarget(value, knownIds), x, y, width, height };
    }
    case "transform_layer": {
      const action = {
        type: value.type as "transform_layer",
        layerId: validateTarget(value, knownIds),
        x: optionalNumber(value, "x", 0, 100),
        y: optionalNumber(value, "y", 0, 100),
        width: optionalNumber(value, "width", 1, 150),
        height: optionalNumber(value, "height", 1, 150),
        rotation: optionalNumber(value, "rotation", -180, 180),
        opacity: optionalNumber(value, "opacity", 0, 100),
      };
      if ([action.x, action.y, action.width, action.height, action.rotation, action.opacity].every((item) => item === undefined)) {
        throw new Error("transform_layer needs at least one transform value.");
      }
      return action;
    }
    case "rename_layer":
      return { type: value.type, layerId: validateTarget(value, knownIds, true)!, name: requiredString(value, "name", 80) };
    case "duplicate_layer":
      return { type: value.type, layerId: validateTarget(value, knownIds) };
    case "delete_layer":
      return { type: value.type, layerId: validateTarget(value, knownIds) };
    case "reorder_layer":
      return {
        type: value.type,
        layerId: validateTarget(value, knownIds, true)!,
        direction: optionalEnum(value, "direction", ["up", "down"] as const) ?? "up",
      };
    case "set_visibility":
      if (typeof value.visible !== "boolean") throw new Error("set_visibility requires a boolean visible value.");
      return { type: value.type, layerId: validateTarget(value, knownIds, true)!, visible: value.visible };
    default:
      throw new Error(`Unsupported editor tool: ${value.type}.`);
  }
}

export function parseAutonomousEditPlan(response: string, layerIds: string[]): AutonomousEditPlan {
  let jsonText = response.trim();
  const fenced = jsonText.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) jsonText = fenced[1].trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    const firstBrace = jsonText.indexOf("{");
    const lastBrace = jsonText.lastIndexOf("}");
    if (firstBrace < 0 || lastBrace <= firstBrace) throw new Error("The model did not return a valid editor action plan. Try again with a shorter request.");
    try {
      parsed = JSON.parse(jsonText.slice(firstBrace, lastBrace + 1));
    } catch {
      throw new Error("The model returned malformed JSON. No changes were applied.");
    }
  }

  if (!isRecord(parsed) || typeof parsed.summary !== "string" || !parsed.summary.trim() || parsed.summary.length > 500 || !Array.isArray(parsed.actions)) {
    throw new Error("The model response must include a short summary and an actions array.");
  }
  if (parsed.actions.length < 1 || parsed.actions.length > 24) {
    throw new Error("An edit run must include between 1 and 24 actions. No changes were applied.");
  }
  const knownIds = new Set(layerIds);
  const actions = parsed.actions.map((action) => validateAction(action, knownIds));
  return { summary: parsed.summary.trim(), actions };
}

function targetLayer(
  layers: EditorLayer[],
  selectedId: string | null,
  layerId: string | undefined,
  kind?: EditorLayer["type"],
): EditorLayer | undefined {
  const selected = layerId ? layers.find((layer) => layer.id === layerId) : layers.find((layer) => layer.id === selectedId && (!kind || layer.type === kind));
  if (selected && (!kind || selected.type === kind)) return selected;
  if (layerId) return undefined;
  return [...layers].reverse().find((layer) => layer.visible && (!kind || layer.type === kind));
}

function getToolName(action: AutonomousAction): string {
  return action.type.replaceAll("_", " ");
}

export function executeAutonomousEdit(
  original: EditorDocument,
  actions: AutonomousAction[],
  initiallySelectedId: string | null,
): AutonomousExecution {
  let documentModel = original;
  let selectedId = initiallySelectedId;
  const results: AutonomousToolResult[] = [];

  const replaceLayer = (id: string, updater: (layer: EditorLayer) => EditorLayer) => {
    documentModel = { ...documentModel, layers: documentModel.layers.map((layer) => layer.id === id ? updater(layer) : layer) };
  };
  const result = (action: AutonomousAction, ok: boolean, message: string) => {
    results.push({ tool: getToolName(action), ok, message });
  };

  for (const action of actions) {
    switch (action.type) {
      case "set_canvas_size": {
        const scaleX = action.width / documentModel.width;
        const scaleY = action.height / documentModel.height;
        const scaleFont = Math.min(scaleX, scaleY);
        documentModel = {
          ...documentModel,
          width: action.width,
          height: action.height,
          layers: documentModel.layers.map((layer) => ({
            ...layer,
            x: layer.x * scaleX,
            y: layer.y * scaleY,
            width: layer.width * scaleX,
            height: layer.height * scaleY,
            ...(layer.type === "text" ? { fontSize: layer.fontSize * scaleFont } : {}),
          })),
        };
        result(action, true, `Resized canvas to ${action.width} × ${action.height}px.`);
        break;
      }
      case "set_background":
        documentModel = { ...documentModel, background: action.color };
        result(action, true, action.color ? `Changed page background to ${action.color}.` : "Made the page background transparent.");
        break;
      case "add_text": {
        const layer = createTextLayer({
          name: "AI text",
          text: action.text,
          x: (action.x / 100) * documentModel.width,
          y: (action.y / 100) * documentModel.height,
          width: (action.width / 100) * documentModel.width,
          height: (action.height / 100) * documentModel.height,
          fontSize: action.fontSize ?? Math.max(28, Math.round(documentModel.width * 0.06)),
          fill: action.fill ?? "#f5f7ff",
          fontWeight: action.fontWeight ?? "700",
          fontFamily: action.fontFamily ? FONT_FAMILIES[action.fontFamily] : FONT_FAMILIES.sans,
          align: action.align ?? "left",
          rotation: action.rotation ?? 0,
        });
        documentModel = { ...documentModel, layers: [...documentModel.layers, layer] };
        selectedId = layer.id;
        result(action, true, `Added editable text: “${action.text.slice(0, 54)}${action.text.length > 54 ? "…" : ""}”.`);
        break;
      }
      case "add_shape": {
        const layer = createShapeLayer({
          name: `AI ${action.shape}`,
          shape: action.shape,
          x: (action.x / 100) * documentModel.width,
          y: (action.y / 100) * documentModel.height,
          width: (action.width / 100) * documentModel.width,
          height: (action.height / 100) * documentModel.height,
          fill: action.fill ?? (action.shape === "line" ? "transparent" : "#48e6d1"),
          stroke: action.stroke ?? "#ffffff",
          strokeWidth: action.strokeWidth ?? (action.shape === "line" ? 8 : 0),
          rotation: action.rotation ?? 0,
        });
        documentModel = { ...documentModel, layers: [...documentModel.layers, layer] };
        selectedId = layer.id;
        result(action, true, `Added a ${action.shape} shape.`);
        break;
      }
      case "edit_text": {
        const layer = targetLayer(documentModel.layers, selectedId, action.layerId, "text");
        if (!layer || layer.type !== "text") {
          result(action, false, "No text layer was available to edit; add text or select a text layer first.");
          break;
        }
        if (layer.locked) {
          result(action, false, `${layer.name} is locked; unlock it before changing its text.`);
          break;
        }
        replaceLayer(layer.id, (current) => current.type === "text" ? {
          ...current,
          text: action.text,
          ...(action.fontSize !== undefined ? { fontSize: action.fontSize } : {}),
          ...(action.fill !== undefined ? { fill: action.fill } : {}),
          ...(action.fontWeight !== undefined ? { fontWeight: action.fontWeight } : {}),
          ...(action.align !== undefined ? { align: action.align } : {}),
        } : current);
        selectedId = layer.id;
        result(action, true, `Updated “${layer.name}” text.`);
        break;
      }
      case "apply_filter": {
        const layer = targetLayer(documentModel.layers, selectedId, action.layerId, "image");
        if (!layer || layer.type !== "image") {
          result(action, false, "No image layer was available for the requested adjustment.");
          break;
        }
        if (layer.locked) {
          result(action, false, `${layer.name} is locked; unlock it before applying filters.`);
          break;
        }
        const adjustments: Partial<ImageEditorLayer["filters"]> = {
          ...(action.brightness !== undefined ? { brightness: action.brightness } : {}),
          ...(action.contrast !== undefined ? { contrast: action.contrast } : {}),
          ...(action.saturation !== undefined ? { saturation: action.saturation } : {}),
          ...(action.warmth !== undefined ? { warmth: action.warmth } : {}),
          ...(action.blur !== undefined ? { blur: action.blur } : {}),
        };
        replaceLayer(layer.id, (current) => current.type === "image" ? { ...current, filters: { ...current.filters, ...adjustments } } : current);
        selectedId = layer.id;
        result(action, true, `Adjusted ${layer.name} (${Object.keys(adjustments).join(", ")}).`);
        break;
      }
      case "crop_image": {
        const layer = targetLayer(documentModel.layers, selectedId, action.layerId, "image");
        if (!layer || layer.type !== "image") {
          result(action, false, "No image layer was available to crop.");
          break;
        }
        if (layer.locked) {
          result(action, false, `${layer.name} is locked; unlock it before cropping.`);
          break;
        }
        const cropped = cropImageLayer(layer as ImageEditorLayer, {
          x: layer.x + (action.x / 100) * layer.width,
          y: layer.y + (action.y / 100) * layer.height,
          width: (action.width / 100) * layer.width,
          height: (action.height / 100) * layer.height,
        });
        if (!cropped) {
          result(action, false, "The crop was too small to apply.");
          break;
        }
        replaceLayer(layer.id, () => cropped);
        selectedId = layer.id;
        result(action, true, `Cropped ${layer.name} to the requested framing.`);
        break;
      }
      case "transform_layer": {
        const layer = targetLayer(documentModel.layers, selectedId, action.layerId);
        if (!layer) {
          result(action, false, "The requested layer could not be found to transform.");
          break;
        }
        if (layer.locked) {
          result(action, false, `${layer.name} is locked; unlock it before transforming.`);
          break;
        }
        replaceLayer(layer.id, (current) => ({
          ...current,
          ...(action.x !== undefined ? { x: (action.x / 100) * documentModel.width } : {}),
          ...(action.y !== undefined ? { y: (action.y / 100) * documentModel.height } : {}),
          ...(action.width !== undefined ? { width: (action.width / 100) * documentModel.width } : {}),
          ...(action.height !== undefined ? { height: (action.height / 100) * documentModel.height } : {}),
          ...(action.rotation !== undefined ? { rotation: action.rotation } : {}),
          ...(action.opacity !== undefined ? { opacity: action.opacity } : {}),
        }));
        selectedId = layer.id;
        result(action, true, `Transformed ${layer.name}.`);
        break;
      }
      case "rename_layer": {
        const layer = targetLayer(documentModel.layers, selectedId, action.layerId);
        if (!layer) {
          result(action, false, "The layer to rename could not be found.");
          break;
        }
        replaceLayer(layer.id, (current) => ({ ...current, name: action.name }));
        selectedId = layer.id;
        result(action, true, `Renamed layer to “${action.name}”.`);
        break;
      }
      case "duplicate_layer": {
        const layer = targetLayer(documentModel.layers, selectedId, action.layerId);
        if (!layer) {
          result(action, false, "No layer was available to duplicate.");
          break;
        }
        const copy = duplicateLayer(layer);
        documentModel = { ...documentModel, layers: [...documentModel.layers, copy] };
        selectedId = copy.id;
        result(action, true, `Duplicated ${layer.name}.`);
        break;
      }
      case "delete_layer": {
        const layer = targetLayer(documentModel.layers, selectedId, action.layerId);
        if (!layer) {
          result(action, false, "No layer was available to delete.");
          break;
        }
        if (layer.locked) {
          result(action, false, `${layer.name} is locked; unlock it before deleting.`);
          break;
        }
        const previousIndex = documentModel.layers.findIndex((item) => item.id === layer.id);
        const remaining = documentModel.layers.filter((item) => item.id !== layer.id);
        documentModel = { ...documentModel, layers: remaining };
        if (selectedId === layer.id) selectedId = remaining[Math.max(0, previousIndex - 1)]?.id ?? null;
        result(action, true, `Deleted ${layer.name}.`);
        break;
      }
      case "reorder_layer": {
        const layer = targetLayer(documentModel.layers, selectedId, action.layerId);
        if (!layer) {
          result(action, false, "The layer to reorder could not be found.");
          break;
        }
        documentModel = { ...documentModel, layers: moveLayer(documentModel.layers, layer.id, action.direction === "up" ? 1 : -1) };
        selectedId = layer.id;
        result(action, true, `Moved ${layer.name} ${action.direction === "up" ? "forward" : "back"} in the stack.`);
        break;
      }
      case "set_visibility": {
        const layer = targetLayer(documentModel.layers, selectedId, action.layerId);
        if (!layer) {
          result(action, false, "The layer visibility target could not be found.");
          break;
        }
        replaceLayer(layer.id, (current) => ({ ...current, visible: action.visible }));
        if (!action.visible && selectedId === layer.id) selectedId = null;
        result(action, true, `${action.visible ? "Showed" : "Hid"} ${layer.name}.`);
        break;
      }
    }
  }

  return { document: documentModel, selectedId, results, changed: documentModel !== original };
}
