export type EditorTab = "templates" | "add" | "layers" | "ai";
export type LayerType = "image" | "text" | "shape";
export type ShapeKind = "rect" | "circle" | "line";
export type TextAlignment = "left" | "center" | "right";
export type ResizeHandle = "nw" | "ne" | "sw" | "se";

export interface EditorRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NormalizedCrop {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ImageFilters {
  brightness: number;
  contrast: number;
  saturation: number;
  warmth: number;
  blur: number;
}

export interface BaseEditorLayer {
  id: string;
  name: string;
  type: LayerType;
  visible: boolean;
  locked: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  opacity: number;
}

export interface ImageEditorLayer extends BaseEditorLayer {
  type: "image";
  src: string;
  sourceWidth: number;
  sourceHeight: number;
  crop: NormalizedCrop;
  filters: ImageFilters;
}

export interface TextEditorLayer extends BaseEditorLayer {
  type: "text";
  text: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: "400" | "500" | "600" | "700" | "800" | "900";
  align: TextAlignment;
  fill: string;
  stroke: string;
  strokeWidth: number;
}

export interface ShapeEditorLayer extends BaseEditorLayer {
  type: "shape";
  shape: ShapeKind;
  fill: string;
  stroke: string;
  strokeWidth: number;
}

export type EditorLayer = ImageEditorLayer | TextEditorLayer | ShapeEditorLayer;

export interface EditorDocument {
  title: string;
  width: number;
  height: number;
  background: string | null;
  layers: EditorLayer[];
}

export interface PhotoTemplateInfo {
  id: string;
  name: string;
  description: string;
  width: number;
  height: number;
  swatches: string[];
}

export const INITIAL_EDITOR_DOCUMENT: EditorDocument = {
  title: "Untitled design",
  width: 1080,
  height: 1080,
  background: "#111827",
  layers: [],
};

export const IMAGE_FILTER_DEFAULTS: ImageFilters = {
  brightness: 100,
  contrast: 100,
  saturation: 100,
  warmth: 0,
  blur: 0,
};

export const PHOTO_TEMPLATES: PhotoTemplateInfo[] = [
  {
    id: "studio-launch",
    name: "Studio launch",
    description: "Editorial · portrait",
    width: 1080,
    height: 1350,
    swatches: ["#0b1220", "#64e4cf", "#f4e9d6"],
  },
  {
    id: "market-day",
    name: "Market day",
    description: "Event · square",
    width: 1080,
    height: 1080,
    swatches: ["#f3e6cc", "#bb593d", "#233d35"],
  },
  {
    id: "story-drop",
    name: "Story drop",
    description: "Social · story",
    width: 1080,
    height: 1920,
    swatches: ["#17122a", "#a897ff", "#ffb5dc"],
  },
  {
    id: "quiet-quote",
    name: "Quiet quote",
    description: "Quote · square",
    width: 1080,
    height: 1080,
    swatches: ["#e7dfd1", "#282b31", "#b36d52"],
  },
];

export const PAGE_PRESETS = [
  { id: "square", label: "Square post", width: 1080, height: 1080 },
  { id: "portrait", label: "Portrait post", width: 1080, height: 1350 },
  { id: "story", label: "Story / reel", width: 1080, height: 1920 },
  { id: "video", label: "Video / thumbnail", width: 1280, height: 720 },
  { id: "banner", label: "Wide banner", width: 1200, height: 628 },
] as const;

const FULL_CROP: NormalizedCrop = { x: 0, y: 0, width: 1, height: 1 };

export function createId(prefix = "layer"): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createTextLayer(
  partial: Partial<TextEditorLayer> & Pick<TextEditorLayer, "x" | "y" | "width" | "height"> = { x: 0, y: 0, width: 320, height: 96 },
): TextEditorLayer {
  return {
    id: createId("text"),
    name: "Text",
    type: "text",
    visible: true,
    locked: false,
    rotation: 0,
    opacity: 100,
    text: "Your text here",
    fontFamily: "Inter, Arial, sans-serif",
    fontSize: 72,
    fontWeight: "700",
    align: "left",
    fill: "#f5f7ff",
    stroke: "#000000",
    strokeWidth: 0,
    ...partial,
  };
}

export function createShapeLayer(
  partial: Partial<ShapeEditorLayer> & Pick<ShapeEditorLayer, "x" | "y" | "width" | "height"> = { x: 0, y: 0, width: 200, height: 120 },
): ShapeEditorLayer {
  return {
    id: createId("shape"),
    name: "Shape",
    type: "shape",
    visible: true,
    locked: false,
    rotation: 0,
    opacity: 100,
    shape: "rect",
    fill: "#48e6d1",
    stroke: "#ffffff",
    strokeWidth: 0,
    ...partial,
  };
}

export function createImageLayer(
  src: string,
  sourceWidth: number,
  sourceHeight: number,
  partial: Partial<ImageEditorLayer> & Pick<ImageEditorLayer, "x" | "y" | "width" | "height">,
): ImageEditorLayer {
  return {
    id: createId("image"),
    name: "Image",
    type: "image",
    visible: true,
    locked: false,
    rotation: 0,
    opacity: 100,
    src,
    sourceWidth,
    sourceHeight,
    crop: FULL_CROP,
    filters: { ...IMAGE_FILTER_DEFAULTS },
    ...partial,
  };
}

function templateShape(
  name: string,
  shape: ShapeKind,
  x: number,
  y: number,
  width: number,
  height: number,
  fill: string,
  stroke = "#000000",
  strokeWidth = 0,
  rotation = 0,
): ShapeEditorLayer {
  return createShapeLayer({ name, shape, x, y, width, height, fill, stroke, strokeWidth, rotation });
}

function templateText(
  name: string,
  text: string,
  x: number,
  y: number,
  width: number,
  height: number,
  fontSize: number,
  fill: string,
  options: Partial<Pick<TextEditorLayer, "fontFamily" | "fontWeight" | "align" | "rotation">> = {},
): TextEditorLayer {
  return createTextLayer({ name, text, x, y, width, height, fontSize, fill, ...options });
}

export function createPhotoTemplate(templateId: string): EditorDocument | null {
  const common: Pick<EditorDocument, "title"> = { title: "Untitled design" };
  switch (templateId) {
    case "studio-launch":
      return {
        ...common,
        title: "Studio launch",
        width: 1080,
        height: 1350,
        background: "#0b1220",
        layers: [
          templateShape("Mint orb", "circle", 700, -120, 520, 520, "#183a42"),
          templateShape("Accent line", "rect", 88, 154, 10, 188, "#64e4cf"),
          templateText("Eyebrow", "OBJECTS / 001", 122, 162, 540, 50, 25, "#83e8d7", { fontWeight: "600" }),
          templateText("Headline", "Make room\nfor the new.", 88, 462, 900, 300, 112, "#f4e9d6", { fontWeight: "800" }),
          templateText("Subheading", "A little more intention. A lot more you.", 94, 818, 780, 100, 36, "#a8b7c8", { fontWeight: "400" }),
          templateShape("Footer rule", "rect", 88, 1155, 904, 2, "#2e4152"),
          templateText("Footer", "ORA STUDIO     NAIROBI  ·  2026", 88, 1190, 850, 50, 20, "#7d91a6", { fontWeight: "600" }),
        ],
      };
    case "market-day":
      return {
        ...common,
        title: "Market day",
        width: 1080,
        height: 1080,
        background: "#f3e6cc",
        layers: [
          templateShape("Tomato sun", "circle", 650, 62, 370, 370, "#bb593d"),
          templateShape("Green block", "rect", 0, 728, 1080, 352, "#233d35"),
          templateText("Date", "SATURDAY  ·  9AM—4PM", 74, 72, 560, 48, 23, "#6c4738", { fontWeight: "700" }),
          templateText("Headline", "Good things\ngrow here.", 74, 275, 710, 320, 104, "#233d35", { fontWeight: "800" }),
          templateText("Details", "LOCAL FOOD  /  FLOWERS  /  FRIENDS", 74, 633, 900, 48, 22, "#8d5b43", { fontWeight: "700" }),
          templateText("Footer", "THE NEIGHBOURHOOD MARKET   ·   KARURA", 74, 846, 930, 48, 20, "#d8cbb2", { fontWeight: "600" }),
          templateText("Tagline", "Bring a basket. Stay awhile.", 74, 908, 800, 70, 33, "#fff8eb", { fontWeight: "400" }),
        ],
      };
    case "story-drop":
      return {
        ...common,
        title: "Story drop",
        width: 1080,
        height: 1920,
        background: "#17122a",
        layers: [
          templateShape("Lavender halo", "circle", 356, 296, 780, 780, "#33285a"),
          templateShape("Pink tile", "rect", 116, 560, 848, 710, "#a897ff", "#000000", 0, -7),
          templateShape("Pink accent", "circle", 720, 938, 280, 280, "#ffb5dc"),
          templateText("Edition", "JUST DROPPED  /  VOL. 04", 82, 112, 800, 48, 22, "#c7b9ff", { fontWeight: "700" }),
          templateText("Headline", "A softer\nkind of bold.", 166, 744, 760, 300, 100, "#17122a", { fontWeight: "900" }),
          templateText("Callout", "NEW SEASON  ·  AVAILABLE NOW", 82, 1424, 850, 50, 23, "#f7efff", { fontWeight: "700" }),
          templateText("Footer", "TAP TO EXPLORE  ↗", 82, 1732, 700, 60, 29, "#c7b9ff", { fontWeight: "600" }),
        ],
      };
    case "quiet-quote":
      return {
        ...common,
        title: "Quiet quote",
        width: 1080,
        height: 1080,
        background: "#e7dfd1",
        layers: [
          templateShape("Frame", "rect", 52, 52, 976, 976, "#00000000", "#c9b8a4", 3),
          templateShape("Terracotta dot", "circle", 96, 110, 86, 86, "#b36d52"),
          templateText("Quote", "“The details\nare not the\ndetails. They\nmake the design.”", 104, 280, 870, 500, 77, "#282b31", { fontWeight: "600" }),
          templateText("Attribution", "— CHARLES EAMES", 112, 822, 600, 48, 22, "#9a604d", { fontWeight: "700" }),
          templateText("Brand", "NOTES ON MAKING  /  Nº 08", 112, 932, 800, 42, 18, "#77736c", { fontWeight: "600" }),
        ],
      };
    default:
      return null;
  }
}

export function moveLayer(layers: EditorLayer[], id: string, direction: -1 | 1): EditorLayer[] {
  const index = layers.findIndex((layer) => layer.id === id);
  const nextIndex = index + direction;
  if (index < 0 || nextIndex < 0 || nextIndex >= layers.length) return layers;
  const next = [...layers];
  [next[index], next[nextIndex]] = [next[nextIndex], next[index]];
  return next;
}

export function duplicateLayer(layer: EditorLayer): EditorLayer {
  const copy = { ...layer, id: createId(layer.type), name: `${layer.name} copy`, x: layer.x + 28, y: layer.y + 28 };
  if (copy.type === "image") return { ...copy, crop: { ...copy.crop }, filters: { ...copy.filters } };
  return copy;
}

export function cropImageLayer(layer: ImageEditorLayer, selection: EditorRect): ImageEditorLayer | null {
  const left = Math.max(layer.x, selection.x);
  const top = Math.max(layer.y, selection.y);
  const right = Math.min(layer.x + layer.width, selection.x + selection.width);
  const bottom = Math.min(layer.y + layer.height, selection.y + selection.height);
  const width = right - left;
  const height = bottom - top;
  if (width < 8 || height < 8 || layer.width <= 0 || layer.height <= 0) return null;

  const currentCrop = layer.crop ?? FULL_CROP;
  const relativeX = (left - layer.x) / layer.width;
  const relativeY = (top - layer.y) / layer.height;
  const relativeWidth = width / layer.width;
  const relativeHeight = height / layer.height;

  return {
    ...layer,
    x: left,
    y: top,
    width,
    height,
    crop: {
      x: currentCrop.x + relativeX * currentCrop.width,
      y: currentCrop.y + relativeY * currentCrop.height,
      width: relativeWidth * currentCrop.width,
      height: relativeHeight * currentCrop.height,
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isValidLayer(value: unknown): value is EditorLayer {
  if (!isRecord(value)) return false;
  if (
    typeof value.id !== "string" ||
    typeof value.name !== "string" ||
    typeof value.visible !== "boolean" ||
    typeof value.locked !== "boolean" ||
    !["image", "text", "shape"].includes(String(value.type)) ||
    !["x", "y", "width", "height", "rotation", "opacity"].every((key) => isFiniteNumber(value[key])) ||
    Number(value.width) <= 0 ||
    Number(value.height) <= 0
  ) return false;

  if (value.type === "image") {
    const crop = value.crop;
    const filters = value.filters;
    return typeof value.src === "string" && /^data:image\/(?:png|jpeg|webp);base64,/.test(value.src) &&
      isFiniteNumber(value.sourceWidth) && value.sourceWidth > 0 &&
      isFiniteNumber(value.sourceHeight) && value.sourceHeight > 0 &&
      isRecord(crop) && ["x", "y", "width", "height"].every((key) => isFiniteNumber(crop[key])) &&
      isRecord(filters) && ["brightness", "contrast", "saturation", "warmth", "blur"].every((key) => isFiniteNumber(filters[key]));
  }

  if (value.type === "text") {
    return typeof value.text === "string" && typeof value.fontFamily === "string" &&
      isFiniteNumber(value.fontSize) && typeof value.fill === "string" &&
      typeof value.stroke === "string" && isFiniteNumber(value.strokeWidth) &&
      ["left", "center", "right"].includes(String(value.align));
  }

  return ["rect", "circle", "line"].includes(String(value.shape)) &&
    typeof value.fill === "string" && typeof value.stroke === "string" && isFiniteNumber(value.strokeWidth);
}

export function parseEditorProject(serialized: string): EditorDocument {
  const value: unknown = JSON.parse(serialized);
  if (
    !isRecord(value) ||
    typeof value.title !== "string" ||
    !isFiniteNumber(value.width) ||
    !isFiniteNumber(value.height) ||
    value.width < 1 || value.width > 5000 || value.height < 1 || value.height > 5000 ||
    !(value.background === null || typeof value.background === "string") ||
    !Array.isArray(value.layers) || value.layers.length > 200 ||
    !value.layers.every(isValidLayer)
  ) {
    throw new Error("This file is not a supported ORA Studio project.");
  }
  return value as unknown as EditorDocument;
}
