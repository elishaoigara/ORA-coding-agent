"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, DragEvent as ReactDragEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { readSse } from "@/lib/readSse";
import { executeAutonomousEdit, parseAutonomousEditPlan, type AutonomousToolResult } from "@/lib/photoEditorAgent";
import {
  createImageLayer,
  createPhotoTemplate,
  createShapeLayer,
  createTextLayer,
  cropImageLayer,
  duplicateLayer,
  INITIAL_EDITOR_DOCUMENT,
  moveLayer,
  PAGE_PRESETS,
  parseEditorProject,
  PHOTO_TEMPLATES,
  type EditorDocument,
  type EditorLayer,
  type EditorRect,
  type ImageEditorLayer,
  type ResizeHandle,
  type ShapeKind,
} from "@/lib/photoEditor";

interface PhotoEditorProps {
  providerId: string;
  modelId: string;
  providerName: string;
  modelName: string;
  onChooseModel: () => void;
}

interface HistoryState {
  entries: EditorDocument[];
  index: number;
}

interface Point {
  x: number;
  y: number;
}

interface DragState {
  pointerId: number;
  mode: "move" | "resize" | "crop";
  layerId: string;
  start: Point;
  original: EditorLayer;
  handle?: ResizeHandle;
  preview?: EditorLayer;
}

const STORAGE_KEY = "ora:photo-editor:v1";
const HISTORY_LIMIT = 80;
const IMAGE_LIMIT_BYTES = 20 * 1024 * 1024;
const PROJECT_LIMIT_BYTES = 25 * 1024 * 1024;
const IMAGE_MAX_EDGE = 3200;
const FONT_OPTIONS = [
  { label: "Inter / sans", value: "Inter, Arial, sans-serif" },
  { label: "Georgia / serif", value: "Georgia, 'Times New Roman', serif" },
  { label: "Mono", value: "ui-monospace, SFMono-Regular, Menlo, monospace" },
];

const FILTER_PRESETS = [
  { id: "original", label: "Original", values: { brightness: 100, contrast: 100, saturation: 100, warmth: 0, blur: 0 } },
  { id: "warm", label: "Warm", values: { brightness: 104, contrast: 105, saturation: 112, warmth: 34, blur: 0 } },
  { id: "vivid", label: "Vivid", values: { brightness: 104, contrast: 118, saturation: 142, warmth: 0, blur: 0 } },
  { id: "mono", label: "Mono", values: { brightness: 103, contrast: 128, saturation: 0, warmth: 0, blur: 0 } },
  { id: "soft", label: "Soft", values: { brightness: 112, contrast: 88, saturation: 82, warmth: 18, blur: 0 } },
] as const;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function rectangleFromPoints(start: Point, end: Point, bounds?: EditorRect): EditorRect {
  const left = Math.min(start.x, end.x);
  const top = Math.min(start.y, end.y);
  const right = Math.max(start.x, end.x);
  const bottom = Math.max(start.y, end.y);
  if (!bounds) return { x: left, y: top, width: right - left, height: bottom - top };
  const x1 = clamp(left, bounds.x, bounds.x + bounds.width);
  const y1 = clamp(top, bounds.y, bounds.y + bounds.height);
  const x2 = clamp(right, bounds.x, bounds.x + bounds.width);
  const y2 = clamp(bottom, bounds.y, bounds.y + bounds.height);
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
}

function pointInLayer(layer: EditorLayer, point: Point): Point {
  const centerX = layer.x + layer.width / 2;
  const centerY = layer.y + layer.height / 2;
  const radians = (-layer.rotation * Math.PI) / 180;
  const dx = point.x - centerX;
  const dy = point.y - centerY;
  return {
    x: dx * Math.cos(radians) - dy * Math.sin(radians) + layer.width / 2,
    y: dx * Math.sin(radians) + dy * Math.cos(radians) + layer.height / 2,
  };
}

function hitResizeHandle(layer: EditorLayer, point: Point, tolerance: number): ResizeHandle | null {
  const local = pointInLayer(layer, point);
  const corners: Array<{ id: ResizeHandle; x: number; y: number }> = [
    { id: "nw", x: 0, y: 0 },
    { id: "ne", x: layer.width, y: 0 },
    { id: "sw", x: 0, y: layer.height },
    { id: "se", x: layer.width, y: layer.height },
  ];
  return corners.find((corner) => Math.hypot(local.x - corner.x, local.y - corner.y) <= tolerance)?.id ?? null;
}

function hitLayer(layer: EditorLayer, point: Point): boolean {
  const local = pointInLayer(layer, point);
  return local.x >= 0 && local.x <= layer.width && local.y >= 0 && local.y <= layer.height;
}

function resizedLayer(layer: EditorLayer, start: Point, end: Point, handle: ResizeHandle): EditorLayer {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  let left = layer.x;
  let top = layer.y;
  let right = layer.x + layer.width;
  let bottom = layer.y + layer.height;

  if (handle.includes("w")) left = Math.min(layer.x + layer.width - 24, layer.x + dx);
  if (handle.includes("e")) right = Math.max(layer.x + 24, layer.x + layer.width + dx);
  if (handle.includes("n")) top = Math.min(layer.y + layer.height - 24, layer.y + dy);
  if (handle.includes("s")) bottom = Math.max(layer.y + 24, layer.y + layer.height + dy);

  return { ...layer, x: left, y: top, width: right - left, height: bottom - top };
}

function splitWrappedText(context: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const result: string[] = [];
  for (const paragraph of text.split("\n")) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      result.push("");
      continue;
    }
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && context.measureText(candidate).width > maxWidth) {
        result.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    result.push(line);
  }
  return result;
}

function drawLayer(context: CanvasRenderingContext2D, layer: EditorLayer, images: Map<string, HTMLImageElement>): void {
  if (!layer.visible || layer.opacity <= 0) return;
  context.save();
  context.globalAlpha = clamp(layer.opacity, 0, 100) / 100;
  context.translate(layer.x + layer.width / 2, layer.y + layer.height / 2);
  context.rotate((layer.rotation * Math.PI) / 180);

  if (layer.type === "image") {
    const image = images.get(layer.src);
    if (image?.complete && image.naturalWidth > 0) {
      const crop = layer.crop;
      context.filter = [
        `brightness(${clamp(layer.filters.brightness, 0, 200)}%)`,
        `contrast(${clamp(layer.filters.contrast, 0, 200)}%)`,
        `saturate(${clamp(layer.filters.saturation, 0, 200)}%)`,
        `sepia(${clamp(layer.filters.warmth, 0, 100)}%)`,
        `blur(${clamp(layer.filters.blur, 0, 24)}px)`,
      ].join(" ");
      context.drawImage(
        image,
        crop.x * image.naturalWidth,
        crop.y * image.naturalHeight,
        crop.width * image.naturalWidth,
        crop.height * image.naturalHeight,
        -layer.width / 2,
        -layer.height / 2,
        layer.width,
        layer.height,
      );
      context.filter = "none";
    } else {
      context.fillStyle = "#1a2638";
      context.fillRect(-layer.width / 2, -layer.height / 2, layer.width, layer.height);
      context.fillStyle = "#8b9bb3";
      context.font = "16px sans-serif";
      context.textAlign = "center";
      context.fillText("Loading image…", 0, 0);
    }
  } else if (layer.type === "shape") {
    context.fillStyle = layer.fill;
    context.strokeStyle = layer.stroke;
    context.lineWidth = Math.max(0, layer.strokeWidth);
    if (layer.shape === "circle") {
      context.beginPath();
      context.ellipse(0, 0, layer.width / 2, layer.height / 2, 0, 0, Math.PI * 2);
      if (layer.fill !== "transparent" && layer.fill !== "#00000000") context.fill();
      if (layer.strokeWidth > 0) context.stroke();
    } else if (layer.shape === "line") {
      context.beginPath();
      context.moveTo(-layer.width / 2, -layer.height / 2);
      context.lineTo(layer.width / 2, layer.height / 2);
      context.strokeStyle = layer.stroke || layer.fill;
      context.lineWidth = Math.max(1, layer.strokeWidth || 8);
      context.stroke();
    } else {
      if (layer.fill !== "transparent" && layer.fill !== "#00000000") context.fillRect(-layer.width / 2, -layer.height / 2, layer.width, layer.height);
      if (layer.strokeWidth > 0) context.strokeRect(-layer.width / 2, -layer.height / 2, layer.width, layer.height);
    }
  } else {
    context.font = `${layer.fontWeight} ${Math.max(1, layer.fontSize)}px ${layer.fontFamily}`;
    context.textBaseline = "top";
    context.textAlign = layer.align;
    const lines = splitWrappedText(context, layer.text, Math.max(1, layer.width));
    const lineHeight = layer.fontSize * 1.18;
    const textX = layer.align === "left" ? -layer.width / 2 : layer.align === "center" ? 0 : layer.width / 2;
    const textY = -layer.height / 2;
    for (let index = 0; index < lines.length; index += 1) {
      const y = textY + index * lineHeight;
      if (layer.strokeWidth > 0) {
        context.lineWidth = layer.strokeWidth;
        context.strokeStyle = layer.stroke;
        context.strokeText(lines[index], textX, y, layer.width);
      }
      context.fillStyle = layer.fill;
      context.fillText(lines[index], textX, y, layer.width);
    }
  }
  context.restore();
}

function drawDocument(
  canvas: HTMLCanvasElement,
  documentModel: EditorDocument,
  layers: EditorLayer[],
  selectedId: string | null,
  images: Map<string, HTMLImageElement>,
  cropMode: boolean,
  cropSelection: EditorRect | null,
  includeSelection: boolean,
  backgroundOverride?: string | null,
): void {
  canvas.width = documentModel.width;
  canvas.height = documentModel.height;
  const context = canvas.getContext("2d");
  if (!context) return;
  context.clearRect(0, 0, canvas.width, canvas.height);
  const background = backgroundOverride === undefined ? documentModel.background : backgroundOverride;
  if (background) {
    context.fillStyle = background;
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  for (const layer of layers) drawLayer(context, layer, images);

  const selected = layers.find((layer) => layer.id === selectedId);
  if (includeSelection && selected) {
    context.save();
    context.translate(selected.x + selected.width / 2, selected.y + selected.height / 2);
    context.rotate((selected.rotation * Math.PI) / 180);
    context.setLineDash([9, 6]);
    context.lineWidth = 2;
    context.strokeStyle = cropMode ? "#ffd166" : "#48e6d1";
    context.strokeRect(-selected.width / 2, -selected.height / 2, selected.width, selected.height);
    context.setLineDash([]);
    if (!cropMode && !selected.locked) {
      const corners = [
        [-selected.width / 2, -selected.height / 2],
        [selected.width / 2, -selected.height / 2],
        [-selected.width / 2, selected.height / 2],
        [selected.width / 2, selected.height / 2],
      ];
      for (const [x, y] of corners) {
        context.fillStyle = "#efffff";
        context.strokeStyle = "#0b1420";
        context.lineWidth = 2;
        context.fillRect(x - 7, y - 7, 14, 14);
        context.strokeRect(x - 7, y - 7, 14, 14);
      }
    }
    context.restore();
  }

  if (includeSelection && cropMode && selected?.type === "image") {
    const imageBounds: EditorRect = { x: selected.x, y: selected.y, width: selected.width, height: selected.height };
    const selection = cropSelection
      ? rectangleFromPoints({ x: cropSelection.x, y: cropSelection.y }, { x: cropSelection.x + cropSelection.width, y: cropSelection.y + cropSelection.height }, imageBounds)
      : null;
    context.save();
    context.fillStyle = "rgba(1, 5, 14, .58)";
    if (selection && selection.width > 0 && selection.height > 0) {
      context.fillRect(imageBounds.x, imageBounds.y, imageBounds.width, selection.y - imageBounds.y);
      context.fillRect(imageBounds.x, selection.y + selection.height, imageBounds.width, imageBounds.y + imageBounds.height - selection.y - selection.height);
      context.fillRect(imageBounds.x, selection.y, selection.x - imageBounds.x, selection.height);
      context.fillRect(selection.x + selection.width, selection.y, imageBounds.x + imageBounds.width - selection.x - selection.width, selection.height);
      context.setLineDash([8, 6]);
      context.strokeStyle = "#ffffff";
      context.lineWidth = 2;
      context.strokeRect(selection.x, selection.y, selection.width, selection.height);
    }
    context.restore();
  }
}

function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function loadEditorImage(source: string, cache: Map<string, HTMLImageElement>): Promise<HTMLImageElement> {
  let image = cache.get(source);
  if (!image) {
    image = new Image();
    cache.set(source, image);
    image.src = source;
  }
  if (image.complete && image.naturalWidth === 0) throw new Error("An image layer could not be loaded for the AI preview.");
  if (!image.complete) {
    await new Promise<void>((resolve, reject) => {
      const onLoad = () => { cleanup(); resolve(); };
      const onError = () => { cleanup(); reject(new Error("The canvas preview could not be prepared for the selected model.")); };
      const cleanup = () => {
        image?.removeEventListener("load", onLoad);
        image?.removeEventListener("error", onError);
      };
      image?.addEventListener("load", onLoad, { once: true });
      image?.addEventListener("error", onError, { once: true });
      if (image?.complete && image.naturalWidth > 0) onLoad();
    });
  }
  if (image.naturalWidth === 0 || image.naturalHeight === 0) throw new Error("An image layer is not ready yet. Try again in a moment.");
  return image;
}

async function createCanvasVisionPreview(documentModel: EditorDocument, cache: Map<string, HTMLImageElement>): Promise<string> {
  const imageLayers = documentModel.layers.filter((layer): layer is ImageEditorLayer => layer.type === "image" && layer.visible && layer.opacity > 0);
  await Promise.all(imageLayers.map((layer) => loadEditorImage(layer.src, cache)));
  const previewEdge = 1280;
  const scale = Math.min(1, previewEdge / Math.max(documentModel.width, documentModel.height));
  const preview = document.createElement("canvas");
  preview.width = Math.max(1, Math.round(documentModel.width * scale));
  preview.height = Math.max(1, Math.round(documentModel.height * scale));
  const context = preview.getContext("2d");
  if (!context) throw new Error("This browser could not prepare a canvas preview.");
  context.fillStyle = documentModel.background ?? "#ffffff";
  context.fillRect(0, 0, preview.width, preview.height);
  context.scale(scale, scale);
  for (const layer of documentModel.layers) drawLayer(context, layer, cache);
  return preview.toDataURL("image/jpeg", 0.76);
}

function textFromResponseError(payload: unknown, fallback: string): string {
  if (typeof payload === "object" && payload !== null && "error" in payload && typeof payload.error === "string") {
    return payload.error;
  }
  return fallback;
}

function IconButton({
  children,
  label,
  onClick,
  disabled = false,
  active = false,
  title,
}: {
  children: ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      className={`photo-icon-button ${active ? "is-active" : ""}`}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={title ?? label}
    >
      {children}
    </button>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="photo-field">
      <span>{label}</span>
      {children}
    </label>
  );
}

function RangeField({
  label,
  value,
  min,
  max,
  suffix = "",
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  suffix?: string;
  onChange: (value: number) => void;
}) {
  return (
    <label className="photo-range-field">
      <span>{label}<output>{Math.round(value)}{suffix}</output></span>
      <input type="range" value={value} min={min} max={max} onChange={(event) => onChange(Number(event.target.value))} />
    </label>
  );
}

export default function PhotoEditor({ providerId, modelId, providerName, modelName, onChooseModel }: PhotoEditorProps) {
  const [history, setHistory] = useState<HistoryState>({ entries: [INITIAL_EDITOR_DOCUMENT], index: 0 });
  const documentModel = history.entries[history.index] ?? INITIAL_EDITOR_DOCUMENT;
  const [hydrated, setHydrated] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"templates" | "add" | "layers" | "ai">("templates");
  const [zoom, setZoom] = useState(1);
  const [stageBounds, setStageBounds] = useState({ width: 0, height: 0 });
  const [imageLoadVersion, setImageLoadVersion] = useState(0);
  const [previewLayer, setPreviewLayer] = useState<EditorLayer | null>(null);
  const [cropMode, setCropMode] = useState(false);
  const [cropSelection, setCropSelection] = useState<EditorRect | null>(null);
  const [showGrid, setShowGrid] = useState(true);
  const [saveStatus, setSaveStatus] = useState("Loading local design…");
  const [toast, setToast] = useState("");
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiResponse, setAiResponse] = useState("");
  const [aiError, setAiError] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [autonomousPrompt, setAutonomousPrompt] = useState("");
  const [autonomousBusy, setAutonomousBusy] = useState(false);
  const [autonomousSummary, setAutonomousSummary] = useState("");
  const [autonomousResults, setAutonomousResults] = useState<AutonomousToolResult[]>([]);
  const [autonomousError, setAutonomousError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageViewRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const projectInputRef = useRef<HTMLInputElement>(null);
  const imagesRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const dragRef = useRef<DragState | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const autonomousAbortRef = useRef<AbortController | null>(null);

  const commit = useCallback((update: (current: EditorDocument) => EditorDocument) => {
    setHistory((current) => {
      const base = current.entries[current.index] ?? INITIAL_EDITOR_DOCUMENT;
      const next = update(base);
      if (next === base) return current;
      const entries = [...current.entries.slice(0, current.index + 1), next].slice(-HISTORY_LIMIT);
      return { entries, index: entries.length - 1 };
    });
  }, []);

  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(""), 2600);
  }, []);

  useEffect(() => () => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    autonomousAbortRef.current?.abort();
  }, []);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = parseEditorProject(saved);
        setHistory({ entries: [parsed], index: 0 });
        setSelectedId(parsed.layers.at(-1)?.id ?? null);
        setSaveStatus("Recovered local design");
      } else {
        setSaveStatus("Saved in this browser");
      }
    } catch {
      setSaveStatus("Starting a new design");
    }
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    const timer = window.setTimeout(() => {
      try {
        const serialized = JSON.stringify(documentModel);
        if (serialized.length > 3_000_000) {
          window.localStorage.removeItem(STORAGE_KEY);
          setSaveStatus("Large project · download a project copy");
          return;
        }
        window.localStorage.setItem(STORAGE_KEY, serialized);
        setSaveStatus("Saved in this browser");
      } catch {
        setSaveStatus("Browser storage full · download a project copy");
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [documentModel, hydrated]);

  useEffect(() => {
    const node = stageViewRef.current;
    if (!node) return;
    const measure = () => {
      const bounds = node.getBoundingClientRect();
      setStageBounds({ width: bounds.width, height: bounds.height });
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    for (const layer of documentModel.layers) {
      if (layer.type !== "image" || imagesRef.current.has(layer.src)) continue;
      const image = new Image();
      imagesRef.current.set(layer.src, image);
      image.onload = () => setImageLoadVersion((current) => current + 1);
      image.src = layer.src;
    }
  }, [documentModel.layers]);

  const activeLayer = documentModel.layers.find((layer) => layer.id === selectedId) ?? null;
  const visionImageLayer = activeLayer?.type === "image"
    ? activeLayer
    : [...documentModel.layers].reverse().find((layer) => layer.type === "image" && layer.visible) as ImageEditorLayer | undefined;
  const visibleLayer = previewLayer?.id === selectedId ? previewLayer : activeLayer;
  const layersForCanvas = useMemo(() => documentModel.layers.map((layer) => (previewLayer?.id === layer.id ? previewLayer : layer)), [documentModel.layers, previewLayer]);
  const fitScale = Math.min(
    (stageBounds.width - 72) / documentModel.width,
    (stageBounds.height - 68) / documentModel.height,
    1,
  );
  const canvasScale = Math.max(0.05, (Number.isFinite(fitScale) ? fitScale : 0.1) * zoom);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    drawDocument(canvas, documentModel, layersForCanvas, selectedId, imagesRef.current, cropMode, cropSelection, true);
  }, [cropMode, cropSelection, documentModel, imageLoadVersion, layersForCanvas, selectedId]);

  const updateLayer = useCallback((id: string, update: (layer: EditorLayer) => EditorLayer) => {
    commit((current) => ({ ...current, layers: current.layers.map((layer) => layer.id === id ? update(layer) : layer) }));
  }, [commit]);

  const updateDocument = useCallback((update: Partial<EditorDocument>) => {
    commit((current) => ({ ...current, ...update }));
  }, [commit]);

  const undo = useCallback(() => {
    setHistory((current) => ({ ...current, index: Math.max(0, current.index - 1) }));
    setPreviewLayer(null);
    setCropMode(false);
    setCropSelection(null);
  }, []);

  const redo = useCallback(() => {
    setHistory((current) => ({ ...current, index: Math.min(current.entries.length - 1, current.index + 1) }));
    setPreviewLayer(null);
    setCropMode(false);
    setCropSelection(null);
  }, []);

  const duplicateSelected = useCallback(() => {
    if (!activeLayer) return;
    const copy = duplicateLayer(activeLayer);
    commit((current) => ({ ...current, layers: [...current.layers, copy] }));
    setSelectedId(copy.id);
  }, [activeLayer, commit]);

  const deleteSelected = useCallback(() => {
    if (!selectedId) return;
    const index = documentModel.layers.findIndex((layer) => layer.id === selectedId);
    const remaining = documentModel.layers.filter((layer) => layer.id !== selectedId);
    commit((current) => ({ ...current, layers: current.layers.filter((layer) => layer.id !== selectedId) }));
    setSelectedId(remaining[Math.max(0, index - 1)]?.id ?? null);
    setCropMode(false);
    setCropSelection(null);
  }, [commit, documentModel.layers, selectedId]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      const isTyping = target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
      if (isTyping) return;
      const command = event.metaKey || event.ctrlKey;
      if (command && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) redo(); else undo();
      } else if (command && event.key.toLowerCase() === "y") {
        event.preventDefault();
        redo();
      } else if (command && event.key.toLowerCase() === "d") {
        event.preventDefault();
        duplicateSelected();
      } else if ((event.key === "Delete" || event.key === "Backspace") && selectedId) {
        event.preventDefault();
        deleteSelected();
      } else if (event.key === "Escape") {
        setCropMode(false);
        setCropSelection(null);
        setSelectedId(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [deleteSelected, duplicateSelected, redo, selectedId, undo]);

  const appendLayer = useCallback((layer: EditorLayer) => {
    commit((current) => ({ ...current, layers: [...current.layers, layer] }));
    setSelectedId(layer.id);
  }, [commit]);

  const addText = useCallback((text = "Your text here") => {
    const layer = createTextLayer({
      name: text === "Your text here" ? "Text" : "AI copy",
      text,
      x: documentModel.width * 0.12,
      y: documentModel.height * 0.36,
      width: documentModel.width * 0.76,
      height: Math.min(documentModel.height * 0.32, 360),
      fontSize: Math.max(32, Math.round(documentModel.width * 0.064)),
    });
    appendLayer(layer);
    setActiveTab("add");
  }, [appendLayer, documentModel.height, documentModel.width]);

  const addShape = useCallback((shape: ShapeKind) => {
    const width = shape === "line" ? documentModel.width * 0.48 : documentModel.width * 0.32;
    const height = shape === "line" ? 12 : documentModel.height * 0.2;
    const layer = createShapeLayer({
      name: shape === "rect" ? "Rectangle" : shape === "circle" ? "Circle" : "Line",
      shape,
      x: (documentModel.width - width) / 2,
      y: (documentModel.height - height) / 2,
      width,
      height,
      fill: shape === "line" ? "transparent" : "#48e6d1",
      stroke: shape === "line" ? "#48e6d1" : "#ffffff",
      strokeWidth: shape === "line" ? 10 : 0,
    });
    appendLayer(layer);
    setActiveTab("add");
  }, [appendLayer, documentModel.height, documentModel.width]);

  const addImageFile = useCallback((file: File) => {
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      notify("Choose a PNG, JPG, or WEBP image to add to the canvas.");
      return;
    }
    if (file.size > IMAGE_LIMIT_BYTES) {
      notify("Image is over the 20 MB upload limit.");
      return;
    }
    const objectUrl = URL.createObjectURL(file);
    const sourceImage = new Image();
    sourceImage.onload = () => {
      const ratio = Math.min(1, IMAGE_MAX_EDGE / Math.max(sourceImage.naturalWidth, sourceImage.naturalHeight));
      const width = Math.max(1, Math.round(sourceImage.naturalWidth * ratio));
      const height = Math.max(1, Math.round(sourceImage.naturalHeight * ratio));
      const buffer = document.createElement("canvas");
      buffer.width = width;
      buffer.height = height;
      const context = buffer.getContext("2d");
      if (!context) {
        URL.revokeObjectURL(objectUrl);
        notify("This browser could not open the image.");
        return;
      }
      context.drawImage(sourceImage, 0, 0, width, height);
      const mime = file.type === "image/png" ? "image/png" : "image/jpeg";
      const source = buffer.toDataURL(mime, 0.9);
      URL.revokeObjectURL(objectUrl);
      const displayScale = Math.min(documentModel.width * 0.72 / width, documentModel.height * 0.72 / height, 1);
      const displayWidth = width * displayScale;
      const displayHeight = height * displayScale;
      const layer = createImageLayer(source, width, height, {
        name: file.name.replace(/\.[^.]+$/, "") || "Image",
        x: (documentModel.width - displayWidth) / 2,
        y: (documentModel.height - displayHeight) / 2,
        width: displayWidth,
        height: displayHeight,
      });
      appendLayer(layer);
      setActiveTab("layers");
      notify("Image added · drag to position, use the corner handles to resize.");
    };
    sourceImage.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      notify("That image could not be decoded.");
    };
    sourceImage.src = objectUrl;
  }, [appendLayer, documentModel.height, documentModel.width, notify]);

  const handleImageFiles = useCallback((files: FileList | File[]) => {
    const images = Array.from(files).filter((file) => file.type.startsWith("image/"));
    if (images.length === 0) {
      notify("Drop or choose an image file.");
      return;
    }
    images.forEach((file) => addImageFile(file));
  }, [addImageFile, notify]);

  const handleImageInput = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    if (event.target.files) handleImageFiles(event.target.files);
    event.target.value = "";
  }, [handleImageFiles]);

  const handleProjectInput = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > PROJECT_LIMIT_BYTES) {
      notify("Project file is over the 25 MB limit.");
      return;
    }
    try {
      const parsed = parseEditorProject(await file.text());
      commit(() => parsed);
      setSelectedId(parsed.layers.at(-1)?.id ?? null);
      setCropMode(false);
      setCropSelection(null);
      setActiveTab("layers");
      notify("Project opened.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not open the project.");
    }
  }, [commit, notify]);

  const applyTemplate = useCallback((templateId: string) => {
    const template = createPhotoTemplate(templateId);
    if (!template) return;
    commit(() => template);
    setSelectedId(template.layers.find((layer) => layer.type === "text" && layer.name === "Headline")?.id ?? template.layers.at(-1)?.id ?? null);
    setCropMode(false);
    setCropSelection(null);
    setActiveTab("templates");
    notify("Template applied · replace its copy and add your own photos.");
  }, [commit, notify]);

  const handleCanvasPointerDown = useCallback((event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = event.currentTarget;
    const bounds = canvas.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const point = {
      x: ((event.clientX - bounds.left) / bounds.width) * documentModel.width,
      y: ((event.clientY - bounds.top) / bounds.height) * documentModel.height,
    };
    canvas.setPointerCapture(event.pointerId);

    if (cropMode && activeLayer?.type === "image") {
      if (!hitLayer(activeLayer, point) || activeLayer.locked) return;
      const local = pointInLayer(activeLayer, point);
      const clampedPoint = {
        x: clamp(local.x, 0, activeLayer.width) + activeLayer.x,
        y: clamp(local.y, 0, activeLayer.height) + activeLayer.y,
      };
      dragRef.current = { pointerId: event.pointerId, mode: "crop", layerId: activeLayer.id, start: clampedPoint, original: activeLayer };
      setCropSelection({ x: clampedPoint.x, y: clampedPoint.y, width: 0, height: 0 });
      return;
    }

    const tolerance = 12 / (bounds.width / documentModel.width);
    if (activeLayer && !activeLayer.locked) {
      const handle = hitResizeHandle(activeLayer, point, tolerance);
      if (handle) {
        dragRef.current = { pointerId: event.pointerId, mode: "resize", layerId: activeLayer.id, start: point, original: activeLayer, handle };
        return;
      }
    }

    const hit = [...documentModel.layers].reverse().find((layer) => layer.visible && hitLayer(layer, point));
    if (!hit) {
      setSelectedId(null);
      setCropMode(false);
      setCropSelection(null);
      return;
    }
    setSelectedId(hit.id);
    if (hit.locked) return;
    if (cropMode && hit.type !== "image") {
      setCropMode(false);
      setCropSelection(null);
    }
    dragRef.current = { pointerId: event.pointerId, mode: "move", layerId: hit.id, start: point, original: hit };
  }, [activeLayer, cropMode, documentModel.height, documentModel.layers, documentModel.width]);

  const handleCanvasPointerMove = useCallback((event: ReactPointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const point = {
      x: ((event.clientX - bounds.left) / bounds.width) * documentModel.width,
      y: ((event.clientY - bounds.top) / bounds.height) * documentModel.height,
    };
    if (drag.mode === "crop") {
      const layer = drag.original;
      const boundsForLayer: EditorRect = { x: layer.x, y: layer.y, width: layer.width, height: layer.height };
      setCropSelection(rectangleFromPoints(drag.start, point, boundsForLayer));
      return;
    }
    const next = drag.mode === "move"
      ? { ...drag.original, x: drag.original.x + point.x - drag.start.x, y: drag.original.y + point.y - drag.start.y }
      : resizedLayer(drag.original, drag.start, point, drag.handle ?? "se");
    drag.preview = next;
    dragRef.current = drag;
    setPreviewLayer(next);
  }, [documentModel.height, documentModel.width]);

  const finishCanvasPointer = useCallback((event: ReactPointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.mode !== "crop" && drag.preview) {
      commit((current) => ({ ...current, layers: current.layers.map((layer) => layer.id === drag.layerId ? drag.preview! : layer) }));
    }
    dragRef.current = null;
    setPreviewLayer(null);
  }, [commit]);

  const startCrop = useCallback(() => {
    if (activeLayer?.type !== "image") return;
    setCropMode((current) => !current);
    setCropSelection(null);
  }, [activeLayer]);

  const applyCrop = useCallback(() => {
    if (activeLayer?.type !== "image" || !cropSelection) return;
    const next = cropImageLayer(activeLayer as ImageEditorLayer, cropSelection);
    if (!next) {
      notify("Select a larger crop area inside the image.");
      return;
    }
    updateLayer(activeLayer.id, () => next);
    setCropMode(false);
    setCropSelection(null);
    notify("Crop applied · use Undo to restore the full image.");
  }, [activeLayer, cropSelection, notify, updateLayer]);

  const downloadProject = useCallback(() => {
    const project = new Blob([JSON.stringify(documentModel, null, 2)], { type: "application/json" });
    downloadBlob(`${documentModel.title.trim().replace(/[^\w-]+/g, "-").toLowerCase() || "ora-design"}.ora.json`, project);
    setSaveStatus("Project copy downloaded");
  }, [documentModel]);

  const exportImage = useCallback(async (format: "png" | "jpeg") => {
    setExporting(true);
    try {
      await Promise.all(documentModel.layers.filter((layer): layer is ImageEditorLayer => layer.type === "image" && layer.visible && layer.opacity > 0).map((layer) => loadEditorImage(layer.src, imagesRef.current)));
      const output = document.createElement("canvas");
      const background = format === "jpeg" && !documentModel.background ? "#ffffff" : undefined;
      drawDocument(output, documentModel, documentModel.layers, null, imagesRef.current, false, null, false, background);
      const blob = await new Promise<Blob | null>((resolve) => output.toBlob(resolve, format === "png" ? "image/png" : "image/jpeg", 0.92));
      if (!blob) throw new Error("The browser could not export this canvas.");
      const extension = format === "jpeg" ? "jpg" : "png";
      downloadBlob(`${documentModel.title.trim().replace(/[^\w-]+/g, "-").toLowerCase() || "ora-design"}.${extension}`, blob);
      notify(`Exported ${extension.toUpperCase()} · ${documentModel.width} × ${documentModel.height}px.`);
    } catch (error) {
      notify(error instanceof Error ? error.message : "Image export failed.");
    } finally {
      setExporting(false);
    }
  }, [documentModel, notify]);

  const runCreativeAssist = useCallback(async () => {
    if (!aiPrompt.trim() || aiBusy) return;
    setAiBusy(true);
    setAiError("");
    setAiResponse("");
    const layerSummary = documentModel.layers.filter((layer) => layer.visible).map((layer) => ({
      type: layer.type,
      name: layer.name,
      ...(layer.type === "text" ? { text: layer.text.slice(0, 100) } : {}),
    }));
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: providerId,
          model: modelId,
          messages: [
            {
              role: "system",
              content: "You are ORA Studio, a concise graphic-design writing and creative-direction assistant. You can suggest layouts, color palettes, accessibility improvements, headlines, captions, and short calls to action. You cannot see or alter image pixels, and you must never claim to have edited the design. When the user asks for copy, return polished, ready-to-paste copy with minimal commentary. For design advice, use short actionable bullets.",
            },
            {
              role: "user",
              content: `Canvas: ${documentModel.width} × ${documentModel.height}px. Background: ${documentModel.background ?? "transparent"}. Visible layer metadata: ${JSON.stringify(layerSummary)}.\nRequest: ${aiPrompt.trim()}`,
            },
          ],
        }),
      });
      if (!response.ok) {
        let payload: unknown = null;
        try { payload = await response.json(); } catch { /* provider response may not be JSON */ }
        throw new Error(textFromResponseError(payload, `Creative assist failed (${response.status}).`));
      }
      let output = "";
      await readSse(response, ({ event, data }) => {
        if (event === "error") {
          let message = "The model request failed.";
          try { message = textFromResponseError(JSON.parse(data), message); } catch { /* keep fallback */ }
          throw new Error(message);
        }
        if (event !== "text") return;
        try {
          const payload = JSON.parse(data) as { choices?: Array<{ delta?: { content?: string } }> };
          output += payload.choices?.[0]?.delta?.content ?? "";
        } catch { /* ignore incomplete event */ }
      });
      if (!output.trim()) throw new Error("The model returned an empty response.");
      setAiResponse(output.trim());
    } catch (error) {
      setAiError(error instanceof Error ? error.message : "Creative assist request failed.");
    } finally {
      setAiBusy(false);
    }
  }, [aiBusy, aiPrompt, documentModel, modelId, providerId]);

  const runAutonomousEdit = useCallback(async () => {
    if (!autonomousPrompt.trim() || autonomousBusy || aiBusy) return;
    const controller = new AbortController();
    autonomousAbortRef.current?.abort();
    autonomousAbortRef.current = controller;
    setAutonomousBusy(true);
    setAutonomousError("");
    setAutonomousResults([]);
    setAutonomousSummary("");

    try {
      const hasVisibleComposition = documentModel.layers.some((layer) => layer.visible && layer.opacity > 0);
      const preview = hasVisibleComposition ? await createCanvasVisionPreview(documentModel, imagesRef.current) : null;
      const layerContext = documentModel.layers.map((layer) => ({
        id: layer.id,
        name: layer.name,
        type: layer.type,
        visible: layer.visible,
        locked: layer.locked,
        boundsPercent: {
          x: Math.round((layer.x / documentModel.width) * 100),
          y: Math.round((layer.y / documentModel.height) * 100),
          width: Math.round((layer.width / documentModel.width) * 100),
          height: Math.round((layer.height / documentModel.height) * 100),
        },
        rotation: Math.round(layer.rotation),
        opacity: Math.round(layer.opacity),
        ...(layer.type === "text" ? { text: layer.text.slice(0, 300), fontSize: layer.fontSize, fill: layer.fill } : {}),
        ...(layer.type === "image" ? { filters: layer.filters, crop: layer.crop } : {}),
        ...(layer.type === "shape" ? { shape: layer.shape, fill: layer.fill } : {}),
      }));
      const systemPrompt = [
        "You are ORA Studio's autonomous graphic design operator. Fulfil the user's design request by selecting only the editor tools listed below. You may see one compressed image preview when it is attached, as well as the current canvas and layer metadata.",
        "Return exactly one JSON object and no markdown or extra commentary: {\"summary\":\"short description\",\"actions\":[...]}. Create a thoughtful, polished composition and preserve the user's intent. Prefer editing existing text/image layers over needlessly duplicating them. Make reasonable design decisions without asking follow-up questions. Use 1–12 actions unless the task needs more; never exceed 24.",
        "All x, y, width and height values for add_text, add_shape, and transform_layer are percentages of the full canvas (0–100; transform width/height may go to 150). For crop_image, x/y/width/height are percentages within that image's current frame and must fit within it. Use exact existing layer ids from the metadata when targeting an existing layer. Omit layerId to target the selected layer, or the topmost visible compatible layer. Respect locked layers. Use only 6-digit hex colors.",
        "Available tools and JSON shapes:",
        "- {type:'set_canvas_size', width:number, height:number} (pixels, 100–5000; scales existing layers to preserve layout)",
        "- {type:'set_background', color:'#RRGGBB'|null}",
        "- {type:'add_text', text, x, y, width, height, fontSize?, fill?, fontWeight?:'400'|'500'|'600'|'700'|'800'|'900', fontFamily?:'sans'|'serif'|'mono', align?:'left'|'center'|'right', rotation?}",
        "- {type:'edit_text', layerId?, text, fontSize?, fill?, fontWeight?, align?}",
        "- {type:'add_shape', shape:'rect'|'circle'|'line', x, y, width, height, fill?, stroke?, strokeWidth?, rotation?}",
        "- {type:'apply_filter', layerId?, brightness?:0–200, contrast?:0–200, saturation?:0–200, warmth?:0–100, blur?:0–24}",
        "- {type:'crop_image', layerId?, x, y, width, height} (percentages of image frame)",
        "- {type:'transform_layer', layerId?, x?, y?, width?, height?, rotation?:-180–180, opacity?:0–100}",
        "- {type:'rename_layer', layerId, name}",
        "- {type:'duplicate_layer', layerId?}",
        "- {type:'delete_layer', layerId?}",
        "- {type:'reorder_layer', layerId, direction:'up'|'down'}",
        "- {type:'set_visibility', layerId, visible:boolean}",
        "You can edit layout, text, shapes, color, crop, and standard image adjustments. Do not claim to remove objects, generate new pixels, make selections/masks, or change photo pixels beyond the listed filters and crop. Never invent unsupported tool types.",
      ].join("\n");
      const userText = `Canvas: ${documentModel.width} × ${documentModel.height}px. Background: ${documentModel.background ?? "transparent"}. Selected layer id: ${selectedId ?? "none"}. Layers (bottom-to-top): ${JSON.stringify(layerContext)}. ${preview ? `A compressed preview of the current canvas composition is attached.` : "The canvas is blank; use the user's request to create the first design elements."}\n\nUser's edit request: ${autonomousPrompt.trim()}`;
      const userContent = preview
        ? [
            { type: "text" as const, text: userText },
            { type: "image_url" as const, image_url: { url: preview } },
          ]
        : userText;

      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          provider: providerId,
          model: modelId,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userContent },
          ],
        }),
      });
      if (!response.ok) {
        let payload: unknown = null;
        try { payload = await response.json(); } catch { /* provider response may not be JSON */ }
        throw new Error(textFromResponseError(payload, `Autonomous edit failed (${response.status}).`));
      }

      let output = "";
      await readSse(response, ({ event, data }) => {
        if (event === "error") {
          let message = "The model request failed.";
          try { message = textFromResponseError(JSON.parse(data), message); } catch { /* keep fallback */ }
          throw new Error(message);
        }
        if (event !== "text") return;
        try {
          const payload = JSON.parse(data) as { choices?: Array<{ delta?: { content?: string } }> };
          output += payload.choices?.[0]?.delta?.content ?? "";
        } catch { /* ignore incomplete event */ }
      });
      if (!output.trim()) throw new Error("The model returned an empty action plan. No changes were applied.");

      const plan = parseAutonomousEditPlan(output, documentModel.layers.map((layer) => layer.id));
      const execution = executeAutonomousEdit(documentModel, plan.actions, selectedId);
      setAutonomousSummary(plan.summary);
      setAutonomousResults(execution.results);
      if (execution.changed) {
        commit(() => execution.document);
        setSelectedId(execution.selectedId);
        setPreviewLayer(null);
        setCropMode(false);
        setCropSelection(null);
      }
      const appliedCount = execution.results.filter((item) => item.ok).length;
      if (appliedCount === 0) {
        setAutonomousError("No tools could be applied. Check the tool results below and adjust your request.");
      } else {
        notify(`Done · ${appliedCount} design tool${appliedCount === 1 ? "" : "s"} applied. Undo once to revert this run.`);
      }
    } catch (error) {
      const wasCancelled = error instanceof Error && error.name === "AbortError";
      setAutonomousError(wasCancelled ? "Run cancelled. No partial edits were applied." : error instanceof Error ? error.message : "Autonomous edit failed.");
    } finally {
      if (autonomousAbortRef.current === controller) autonomousAbortRef.current = null;
      setAutonomousBusy(false);
    }
  }, [aiBusy, autonomousBusy, autonomousPrompt, commit, documentModel, modelId, notify, providerId, selectedId]);

  const cancelAutonomousEdit = useCallback(() => autonomousAbortRef.current?.abort(), []);

  const applyAiText = useCallback(() => {
    if (aiResponse.trim()) addText(aiResponse.trim());
  }, [addText, aiResponse]);

  const handleDrop = useCallback((event: ReactDragEvent<HTMLElement>) => {
    event.preventDefault();
    setDropActive(false);
    if (event.dataTransfer.files.length) handleImageFiles(event.dataTransfer.files);
  }, [handleImageFiles]);

  const applyLayerFilter = useCallback((presetId: string) => {
    if (activeLayer?.type !== "image") return;
    const preset = FILTER_PRESETS.find((item) => item.id === presetId);
    if (!preset) return;
    updateLayer(activeLayer.id, (layer) => layer.type === "image" ? { ...layer, filters: { ...preset.values } } : layer);
  }, [activeLayer, updateLayer]);

  const selectedText = activeLayer?.type === "text" ? activeLayer : null;
  const selectedShape = activeLayer?.type === "shape" ? activeLayer : null;
  const selectedImage = activeLayer?.type === "image" ? activeLayer : null;
  const canUndo = history.index > 0;
  const canRedo = history.index < history.entries.length - 1;

  return (
    <section className="photo-editor" aria-label="ORA Studio photo editor">
      <input ref={imageInputRef} type="file" accept="image/png,image/jpeg,image/webp" multiple hidden onChange={handleImageInput} />
      <input ref={projectInputRef} type="file" accept="application/json,.json" hidden onChange={(event) => void handleProjectInput(event)} />

      <header className="photo-editor__topbar">
        <div className="photo-editor__brand">
          <span className="photo-editor__brand-mark" aria-hidden="true">◩</span>
          <div><strong>ORA Studio</strong><small>DESIGN DESK</small></div>
        </div>
        <label className="photo-editor__title-wrap">
          <span className="sr-only">Design name</span>
          <input value={documentModel.title} onChange={(event) => updateDocument({ title: event.target.value })} aria-label="Design name" maxLength={80} />
        </label>
        <span className="photo-editor__save" title={saveStatus}><i />{saveStatus}</span>
        <div className="photo-editor__top-actions">
          <button type="button" className="photo-editor__upload-action" onClick={() => imageInputRef.current?.click()} aria-label="Upload a photo" title="Upload a PNG, JPG, or WEBP photo"><span aria-hidden="true">↑</span><span>Upload</span></button>
          <IconButton label="Undo" title="Undo · Ctrl/⌘ Z" onClick={undo} disabled={!canUndo}>↶</IconButton>
          <IconButton label="Redo" title="Redo · Ctrl/⌘ Shift Z" onClick={redo} disabled={!canRedo}>↷</IconButton>
          <span className="photo-editor__divider" />
          <IconButton label="Zoom out" onClick={() => setZoom((current) => Math.max(0.25, Math.round((current - 0.1) * 100) / 100))} disabled={zoom <= 0.25}>−</IconButton>
          <button type="button" className="photo-editor__zoom" onClick={() => setZoom(1)} title="Reset zoom to fit">{Math.round(canvasScale * 100)}%</button>
          <IconButton label="Zoom in" onClick={() => setZoom((current) => Math.min(2, Math.round((current + 0.1) * 100) / 100))} disabled={zoom >= 2}>+</IconButton>
          <span className="photo-editor__divider" />
          <IconButton label="Open project" title="Open an ORA Studio project" onClick={() => projectInputRef.current?.click()}>↥</IconButton>
          <IconButton label="Save project copy" title="Download editable project JSON" onClick={downloadProject}>▤</IconButton>
          <button type="button" className="photo-editor__export" onClick={() => void exportImage("png")} disabled={exporting} title="Download the finished design as a PNG">{exporting ? "Exporting…" : "Download PNG"}</button>
          <button type="button" className="photo-editor__export photo-editor__export--secondary" onClick={() => void exportImage("jpeg")} disabled={exporting} title="Download the finished design as a JPG">JPG</button>
        </div>
      </header>

      <div className="photo-editor__workspace">
        <aside className="photo-editor__left-panel" aria-label="Design tools">
          <nav className="photo-editor__tabs" aria-label="Editor panel">
            {([
              ["templates", "▦", "Design"],
              ["add", "+", "Add"],
              ["layers", "▤", "Layers"],
              ["ai", "✦", "AI assist"],
            ] as const).map(([id, icon, label]) => (
              <button key={id} type="button" className={activeTab === id ? "is-active" : ""} onClick={() => setActiveTab(id)} aria-pressed={activeTab === id}>
                <span aria-hidden="true">{icon}</span>{label}
              </button>
            ))}
          </nav>

          <div className="photo-editor__panel-content">
            {activeTab === "templates" && (
              <div className="photo-editor__panel-section">
                <div className="photo-editor__section-heading"><div><span>START WITH A SIZE</span><h2>Canvas</h2></div></div>
                <Field label="Format">
                  <select value={PAGE_PRESETS.find((preset) => preset.width === documentModel.width && preset.height === documentModel.height)?.id ?? "custom"} onChange={(event) => {
                    const preset = PAGE_PRESETS.find((item) => item.id === event.target.value);
                    if (preset) updateDocument({ width: preset.width, height: preset.height });
                  }}>
                    <option value="custom" disabled>Custom size</option>
                    {PAGE_PRESETS.map((preset) => <option key={preset.id} value={preset.id}>{preset.label} · {preset.width}×{preset.height}</option>)}
                  </select>
                </Field>
                <div className="photo-editor__dimension-readout">{documentModel.width} × {documentModel.height}<span>px</span></div>
                <div className="photo-editor__section-heading photo-editor__section-heading--space"><div><span>QUICK STARTS</span><h2>Templates</h2></div><small>4</small></div>
                <div className="photo-editor__templates">
                  {PHOTO_TEMPLATES.map((template) => (
                    <button type="button" className="photo-template" key={template.id} onClick={() => applyTemplate(template.id)}>
                      <span className={`photo-template__preview photo-template__preview--${template.id}`} style={{ backgroundColor: template.swatches[0] }}>
                        <i style={{ backgroundColor: template.swatches[1] }} /><b style={{ backgroundColor: template.swatches[2] }} /><em style={{ borderColor: template.swatches[2] }} />
                      </span>
                      <span className="photo-template__copy"><strong>{template.name}</strong><small>{template.description}</small></span>
                      <span className="photo-template__arrow" aria-hidden="true">↗</span>
                    </button>
                  ))}
                </div>
                <p className="photo-editor__hint">Templates replace the current page. Undo restores your last version.</p>
              </div>
            )}

            {activeTab === "add" && (
              <div className="photo-editor__panel-section">
                <div className="photo-editor__section-heading"><div><span>BUILD YOUR COMPOSITION</span><h2>Add elements</h2></div></div>
                <button type="button" className="photo-editor__upload-card" onClick={() => imageInputRef.current?.click()}>
                  <span aria-hidden="true">↑</span><strong>Upload images</strong><small>PNG, JPG, WEBP · up to 20 MB</small>
                </button>
                <div className="photo-editor__element-grid">
                  <button type="button" onClick={() => addText()}><span>Tt</span><strong>Text</strong><small>Editable copy</small></button>
                  <button type="button" onClick={() => addShape("rect")}><span className="photo-element-square" /><strong>Rectangle</strong><small>Solid / frame</small></button>
                  <button type="button" onClick={() => addShape("circle")}><span className="photo-element-circle" /><strong>Circle</strong><small>Accent shape</small></button>
                  <button type="button" onClick={() => addShape("line")}><span className="photo-element-line" /><strong>Line</strong><small>Divider</small></button>
                </div>
                <div className="photo-editor__section-heading photo-editor__section-heading--space"><div><span>PAGE</span><h2>Background</h2></div></div>
                <div className="photo-editor__background-control">
                  <input type="color" value={documentModel.background ?? "#ffffff"} onChange={(event) => updateDocument({ background: event.target.value })} aria-label="Background color" />
                  <div><strong>{documentModel.background ?? "Transparent"}</strong><small>Canvas fill</small></div>
                  <button type="button" onClick={() => updateDocument({ background: documentModel.background ? null : "#111827" })}>{documentModel.background ? "Clear" : "Fill"}</button>
                </div>
                <p className="photo-editor__hint">Transparent backgrounds export as PNG. JPEG exports use white.</p>
              </div>
            )}

            {activeTab === "layers" && (
              <div className="photo-editor__panel-section">
                <div className="photo-editor__section-heading"><div><span>STACK ORDER · TOP LAYER FIRST</span><h2>Layers</h2></div><small>{documentModel.layers.length}</small></div>
                {documentModel.layers.length === 0 ? (
                  <div className="photo-editor__empty"><span>▤</span><strong>No layers yet</strong><small>Add a photo, text, or shape to start composing.</small><button type="button" onClick={() => setActiveTab("add")}>Add an element</button></div>
                ) : (
                  <div className="photo-editor__layer-list">
                    {[...documentModel.layers].map((layer, reverseIndex) => {
                      const index = documentModel.layers.length - 1 - reverseIndex;
                      return (
                        <div className={`photo-layer-row ${selectedId === layer.id ? "is-selected" : ""}`} key={layer.id}>
                          <button type="button" className="photo-layer-row__select" onClick={() => { setSelectedId(layer.id); setCropMode(false); setCropSelection(null); }}>
                            <span className="photo-layer-row__type" aria-hidden="true">{layer.type === "image" ? "▧" : layer.type === "text" ? "T" : layer.shape === "circle" ? "○" : layer.shape === "line" ? "╱" : "□"}</span>
                            <span><strong>{layer.name}</strong><small>{layer.type === "image" ? "Image" : layer.type === "text" ? "Text" : layer.shape}</small></span>
                          </button>
                          <button type="button" className="photo-layer-row__utility" title={layer.visible ? "Hide layer" : "Show layer"} aria-label={`${layer.visible ? "Hide" : "Show"} ${layer.name}`} onClick={() => updateLayer(layer.id, (current) => ({ ...current, visible: !current.visible }))}>{layer.visible ? "◉" : "○"}</button>
                          <button type="button" className="photo-layer-row__utility" title={layer.locked ? "Unlock layer" : "Lock layer"} aria-label={`${layer.locked ? "Unlock" : "Lock"} ${layer.name}`} onClick={() => updateLayer(layer.id, (current) => ({ ...current, locked: !current.locked }))}>{layer.locked ? "▣" : "▢"}</button>
                          <button type="button" className="photo-layer-row__utility" title="Move layer up" aria-label={`Move ${layer.name} up`} disabled={index === documentModel.layers.length - 1} onClick={() => commit((current) => ({ ...current, layers: moveLayer(current.layers, layer.id, 1) }))}>↑</button>
                          <button type="button" className="photo-layer-row__utility" title="Move layer down" aria-label={`Move ${layer.name} down`} disabled={index === 0} onClick={() => commit((current) => ({ ...current, layers: moveLayer(current.layers, layer.id, -1) }))}>↓</button>
                        </div>
                      );
                    })}
                  </div>
                )}
                <div className="photo-editor__layer-actions">
                  <button type="button" onClick={duplicateSelected} disabled={!activeLayer}>Duplicate</button>
                  <button type="button" onClick={deleteSelected} disabled={!activeLayer}>Delete</button>
                </div>
              </div>
            )}

            {activeTab === "ai" && (
              <div className="photo-editor__panel-section photo-editor__ai-panel">
                <div className="photo-editor__section-heading"><div><span>AUTONOMOUS DESIGNER</span><h2>Tell it what to change.</h2></div><span className="photo-ai-sparkle">✦</span></div>
                <div className="photo-editor__ai-provider"><span className="photo-ai-dot" />{providerName} <span>·</span> {modelName || "Auto"}<button type="button" onClick={onChooseModel}>Change</button></div>
                <div className={`photo-editor__vision-status ${visionImageLayer ? "is-ready" : ""}`}>
                  <span aria-hidden="true">{visionImageLayer ? "▧" : "＋"}</span>
                  <div><strong>{visionImageLayer ? `Image ready · ${visionImageLayer.name}` : "No photo selected"}</strong><small>{visionImageLayer ? "A compressed preview will be sent to the selected model." : "Add a photo for visual analysis, or ask for a layout from scratch."}</small></div>
                  {!visionImageLayer && <button type="button" onClick={() => imageInputRef.current?.click()}>Upload</button>}
                </div>
                <label className="photo-ai-prompt"><span>Your brief</span><textarea value={autonomousPrompt} onChange={(event) => setAutonomousPrompt(event.target.value)} rows={4} maxLength={1200} placeholder="Make this photo feel cinematic. Warm the light, crop closer to the subject, and add a bold headline that says ‘Made for the moment.’" onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === "Enter") void runAutonomousEdit(); }} /></label>
                <button type="button" className="photo-editor__ai-submit photo-editor__ai-submit--run" onClick={() => void runAutonomousEdit()} disabled={autonomousBusy || aiBusy || !autonomousPrompt.trim()}>{autonomousBusy ? <><i className="photo-ai-spinner" /> Working with {providerName}…</> : <>Make these edits <span>↗</span></>}</button>
                {autonomousBusy && <button type="button" className="photo-editor__cancel-run" onClick={cancelAutonomousEdit}>Cancel run</button>}
                <p className="photo-editor__privacy-note">The selected model plans the edit through ORA’s existing chat API. Approved canvas tools run here in your browser; edits are grouped into one undo step. Image preview is shared with the model for visual guidance.</p>
                {autonomousError && <div className="photo-editor__ai-error" role="alert">{autonomousError}<small>Some providers may not support image input. You can still run a text-only design brief.</small></div>}
                {autonomousSummary && (
                  <div className="photo-editor__tool-run" aria-live="polite">
                    <div className="photo-editor__ai-result-header"><span>EDIT RUN · {autonomousResults.filter((item) => item.ok).length} APPLIED</span><span>UNDO ↶</span></div>
                    <p className="photo-editor__tool-summary">{autonomousSummary}</p>
                    <ol>{autonomousResults.map((item, index) => <li className={item.ok ? "is-success" : "is-skipped"} key={`${item.tool}-${index}`}><span>{item.ok ? "✓" : "!"}</span><div><strong>{item.tool}</strong><small>{item.message}</small></div></li>)}</ol>
                  </div>
                )}
                <div className="photo-editor__prompt-chips">
                  {["Give it a polished editorial look", "Make a social post with a strong headline", "Brighten the photo and improve the crop"].map((prompt) => <button key={prompt} type="button" onClick={() => setAutonomousPrompt(prompt)}>{prompt} ↗</button>)}
                </div>
                <details className="photo-editor__creative-details">
                  <summary>Ask for ideas only</summary>
                  <label className="photo-ai-prompt"><span>Creative question</span><textarea value={aiPrompt} onChange={(event) => setAiPrompt(event.target.value)} rows={3} maxLength={1200} placeholder="Suggest three alternate headlines…" onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === "Enter") void runCreativeAssist(); }} /></label>
                  <button type="button" className="photo-editor__ai-submit" onClick={() => void runCreativeAssist()} disabled={aiBusy || autonomousBusy || !aiPrompt.trim()}>{aiBusy ? <><i className="photo-ai-spinner" /> Thinking…</> : <>Ask for suggestions <span>↗</span></>}</button>
                  {aiError && <div className="photo-editor__ai-error" role="alert">{aiError}</div>}
                  {aiResponse && <div className="photo-editor__ai-result"><div className="photo-editor__ai-result-header"><span>RESPONSE</span><button type="button" onClick={() => void navigator.clipboard.writeText(aiResponse).then(() => notify("Copied response to clipboard."), () => notify("Clipboard access was blocked."))}>Copy</button></div><p>{aiResponse}</p><button type="button" className="photo-editor__ai-insert" onClick={applyAiText}>Add response as editable text <span>＋</span></button></div>}
                </details>
              </div>
            )}
          </div>
          <div className="photo-editor__panel-footer"><span>UNDO / REDO</span><kbd>⌘ Z</kbd><kbd>⌘ ⇧ Z</kbd></div>
        </aside>

        <main className={`photo-editor__stage ${showGrid ? "has-grid" : ""}`} onDragEnter={(event) => { event.preventDefault(); setDropActive(true); }} onDragOver={(event) => event.preventDefault()} onDragLeave={(event) => { if (event.currentTarget === event.target) setDropActive(false); }} onDrop={handleDrop}>
          <div className="photo-editor__stage-toolbar">
            <div><span className="photo-editor__stage-eyebrow">INFINITE CANVAS</span><span>{documentModel.width} × {documentModel.height}px</span></div>
            <div className="photo-editor__stage-tools">
              {selectedImage && <button type="button" className={cropMode ? "is-active" : ""} onClick={startCrop}>{cropMode ? "Cancel crop" : "Crop"}</button>}
              {cropMode && cropSelection && <button type="button" className="photo-editor__crop-apply" onClick={applyCrop}>Apply crop</button>}
              <IconButton label={showGrid ? "Hide grid" : "Show grid"} active={showGrid} onClick={() => setShowGrid((current) => !current)}>▦</IconButton>
              <IconButton label="Duplicate selected layer" onClick={duplicateSelected} disabled={!activeLayer}>⧉</IconButton>
              <IconButton label="Delete selected layer" onClick={deleteSelected} disabled={!activeLayer}>⌫</IconButton>
            </div>
          </div>
          <div ref={stageViewRef} className={`photo-editor__stage-view ${dropActive ? "is-drop-active" : ""}`}>
            <div className="photo-editor__drop-message">Drop your photos here to add them as layers</div>
            <div className={`photo-editor__canvas-mat ${documentModel.background ? "" : "is-transparent"}`} style={{ width: `${documentModel.width * canvasScale}px`, height: `${documentModel.height * canvasScale}px` }}>
              <canvas
                ref={canvasRef}
                className="photo-editor__canvas"
                style={{ width: `${documentModel.width * canvasScale}px`, height: `${documentModel.height * canvasScale}px` }}
                aria-label={`Design canvas, ${documentModel.width} by ${documentModel.height} pixels`}
                onPointerDown={handleCanvasPointerDown}
                onPointerMove={handleCanvasPointerMove}
                onPointerUp={finishCanvasPointer}
                onPointerCancel={finishCanvasPointer}
              />
            </div>
            {!cropMode && !activeLayer && documentModel.layers.length === 0 && (
              <div className="photo-editor__canvas-empty">
                <span>✳</span><strong>Your next idea starts here.</strong><small>Drop in a photo or choose a template to begin.</small>
                <button type="button" onClick={() => imageInputRef.current?.click()}>Upload a photo</button>
              </div>
            )}
          </div>
          <div className="photo-editor__stage-status"><span>{selectedLayerLabel(visibleLayer)}</span><span>Drag to move · corner handles to resize · Delete to remove</span></div>
          {toast && <div className="photo-editor__toast" role="status">{toast}</div>}
        </main>

        <aside className="photo-editor__inspector" aria-label="Selection properties">
          <div className="photo-editor__inspector-header"><div><span>PROPERTIES</span><h2>{activeLayer?.name ?? "Page"}</h2></div><span className="photo-editor__inspector-type">{activeLayer?.type ?? "Canvas"}</span></div>
          {!activeLayer ? (
            <div className="photo-editor__panel-section">
              <div className="photo-editor__section-heading"><div><span>DOCUMENT</span><h2>Canvas</h2></div></div>
              <Field label="Width"><input type="number" min={100} max={5000} value={documentModel.width} onChange={(event) => updateDocument({ width: clamp(Number(event.target.value) || 100, 100, 5000) })} /></Field>
              <Field label="Height"><input type="number" min={100} max={5000} value={documentModel.height} onChange={(event) => updateDocument({ height: clamp(Number(event.target.value) || 100, 100, 5000) })} /></Field>
              <Field label="Background"><input type="color" value={documentModel.background ?? "#ffffff"} onChange={(event) => updateDocument({ background: event.target.value })} /></Field>
              <button type="button" className="photo-editor__subtle-button" onClick={() => updateDocument({ background: documentModel.background ? null : "#111827" })}>{documentModel.background ? "Make transparent" : "Add a background fill"}</button>
              <p className="photo-editor__hint">Resize the page to fit a post, story, video thumbnail, or banner. Content stays editable as independent layers.</p>
              <button type="button" className="photo-editor__upload-inline" onClick={() => imageInputRef.current?.click()}>＋ Add a photo layer</button>
            </div>
          ) : (
            <div className="photo-editor__panel-section">
              <Field label="Layer name"><input value={activeLayer.name} maxLength={80} onChange={(event) => updateLayer(activeLayer.id, (layer) => ({ ...layer, name: event.target.value }))} /></Field>
              <div className="photo-editor__property-grid">
                <Field label="X"><input type="number" value={Math.round(activeLayer.x)} onChange={(event) => updateLayer(activeLayer.id, (layer) => ({ ...layer, x: Number(event.target.value) || 0 }))} /></Field>
                <Field label="Y"><input type="number" value={Math.round(activeLayer.y)} onChange={(event) => updateLayer(activeLayer.id, (layer) => ({ ...layer, y: Number(event.target.value) || 0 }))} /></Field>
                <Field label="Width"><input type="number" min={1} value={Math.round(activeLayer.width)} onChange={(event) => updateLayer(activeLayer.id, (layer) => ({ ...layer, width: Math.max(1, Number(event.target.value) || 1) }))} /></Field>
                <Field label="Height"><input type="number" min={1} value={Math.round(activeLayer.height)} onChange={(event) => updateLayer(activeLayer.id, (layer) => ({ ...layer, height: Math.max(1, Number(event.target.value) || 1) }))} /></Field>
              </div>
              <RangeField label="Rotation" value={activeLayer.rotation} min={-180} max={180} suffix="°" onChange={(value) => updateLayer(activeLayer.id, (layer) => ({ ...layer, rotation: value }))} />
              <RangeField label="Opacity" value={activeLayer.opacity} min={0} max={100} suffix="%" onChange={(value) => updateLayer(activeLayer.id, (layer) => ({ ...layer, opacity: value }))} />
              <div className="photo-editor__inspector-actions">
                <button type="button" onClick={duplicateSelected}>Duplicate</button>
                <button type="button" onClick={() => updateLayer(activeLayer.id, (layer) => ({ ...layer, locked: !layer.locked }))}>{activeLayer.locked ? "Unlock" : "Lock"}</button>
                <button type="button" className="is-danger" onClick={deleteSelected}>Delete</button>
              </div>

              {selectedText && (
                <div className="photo-editor__inspector-group">
                  <div className="photo-editor__section-heading"><div><span>TYPE</span><h2>Text style</h2></div></div>
                  <Field label="Copy"><textarea value={selectedText.text} rows={5} maxLength={2500} onChange={(event) => updateLayer(selectedText.id, (layer) => layer.type === "text" ? { ...layer, text: event.target.value } : layer)} /></Field>
                  <Field label="Font"><select value={selectedText.fontFamily} onChange={(event) => updateLayer(selectedText.id, (layer) => layer.type === "text" ? { ...layer, fontFamily: event.target.value } : layer)}>{FONT_OPTIONS.map((font) => <option key={font.value} value={font.value}>{font.label}</option>)}</select></Field>
                  <div className="photo-editor__property-grid">
                    <Field label="Size"><input type="number" min={8} max={600} value={Math.round(selectedText.fontSize)} onChange={(event) => updateLayer(selectedText.id, (layer) => layer.type === "text" ? { ...layer, fontSize: clamp(Number(event.target.value) || 8, 8, 600) } : layer)} /></Field>
                    <Field label="Weight"><select value={selectedText.fontWeight} onChange={(event) => updateLayer(selectedText.id, (layer) => layer.type === "text" ? { ...layer, fontWeight: event.target.value as typeof selectedText.fontWeight } : layer)}>{["400", "500", "600", "700", "800", "900"].map((weight) => <option value={weight} key={weight}>{weight}</option>)}</select></Field>
                  </div>
                  <div className="photo-editor__color-row">
                    <Field label="Fill"><input type="color" value={selectedText.fill} onChange={(event) => updateLayer(selectedText.id, (layer) => layer.type === "text" ? { ...layer, fill: event.target.value } : layer)} /></Field>
                    <Field label="Outline"><input type="color" value={selectedText.stroke} onChange={(event) => updateLayer(selectedText.id, (layer) => layer.type === "text" ? { ...layer, stroke: event.target.value } : layer)} /></Field>
                  </div>
                  <RangeField label="Outline width" value={selectedText.strokeWidth} min={0} max={24} suffix="px" onChange={(value) => updateLayer(selectedText.id, (layer) => layer.type === "text" ? { ...layer, strokeWidth: value } : layer)} />
                  <Field label="Alignment"><select value={selectedText.align} onChange={(event) => updateLayer(selectedText.id, (layer) => layer.type === "text" ? { ...layer, align: event.target.value as typeof selectedText.align } : layer)}><option value="left">Left</option><option value="center">Center</option><option value="right">Right</option></select></Field>
                </div>
              )}

              {selectedShape && (
                <div className="photo-editor__inspector-group">
                  <div className="photo-editor__section-heading"><div><span>ELEMENT</span><h2>Shape style</h2></div></div>
                  <Field label="Shape"><select value={selectedShape.shape} onChange={(event) => updateLayer(selectedShape.id, (layer) => layer.type === "shape" ? { ...layer, shape: event.target.value as ShapeKind } : layer)}><option value="rect">Rectangle</option><option value="circle">Ellipse</option><option value="line">Line</option></select></Field>
                  <div className="photo-editor__color-row">
                    <Field label="Fill"><input type="color" value={selectedShape.fill === "transparent" ? "#ffffff" : selectedShape.fill.slice(0, 7)} onChange={(event) => updateLayer(selectedShape.id, (layer) => layer.type === "shape" ? { ...layer, fill: event.target.value } : layer)} /></Field>
                    <Field label="Stroke"><input type="color" value={selectedShape.stroke} onChange={(event) => updateLayer(selectedShape.id, (layer) => layer.type === "shape" ? { ...layer, stroke: event.target.value } : layer)} /></Field>
                  </div>
                  <RangeField label="Stroke width" value={selectedShape.strokeWidth} min={0} max={40} suffix="px" onChange={(value) => updateLayer(selectedShape.id, (layer) => layer.type === "shape" ? { ...layer, strokeWidth: value } : layer)} />
                </div>
              )}

              {selectedImage && (
                <div className="photo-editor__inspector-group">
                  <div className="photo-editor__section-heading"><div><span>PHOTO</span><h2>Adjustments</h2></div></div>
                  <Field label="Filter preset"><select value="custom" onChange={(event) => applyLayerFilter(event.target.value)}><option value="custom">Custom</option>{FILTER_PRESETS.map((preset) => <option key={preset.id} value={preset.id}>{preset.label}</option>)}</select></Field>
                  <RangeField label="Brightness" value={selectedImage.filters.brightness} min={0} max={200} suffix="%" onChange={(value) => updateLayer(selectedImage.id, (layer) => layer.type === "image" ? { ...layer, filters: { ...layer.filters, brightness: value } } : layer)} />
                  <RangeField label="Contrast" value={selectedImage.filters.contrast} min={0} max={200} suffix="%" onChange={(value) => updateLayer(selectedImage.id, (layer) => layer.type === "image" ? { ...layer, filters: { ...layer.filters, contrast: value } } : layer)} />
                  <RangeField label="Saturation" value={selectedImage.filters.saturation} min={0} max={200} suffix="%" onChange={(value) => updateLayer(selectedImage.id, (layer) => layer.type === "image" ? { ...layer, filters: { ...layer.filters, saturation: value } } : layer)} />
                  <RangeField label="Warmth" value={selectedImage.filters.warmth} min={0} max={100} suffix="%" onChange={(value) => updateLayer(selectedImage.id, (layer) => layer.type === "image" ? { ...layer, filters: { ...layer.filters, warmth: value } } : layer)} />
                  <RangeField label="Blur" value={selectedImage.filters.blur} min={0} max={24} suffix="px" onChange={(value) => updateLayer(selectedImage.id, (layer) => layer.type === "image" ? { ...layer, filters: { ...layer.filters, blur: value } } : layer)} />
                  <button type="button" className={`photo-editor__crop-button ${cropMode ? "is-active" : ""}`} onClick={startCrop}>{cropMode ? "Cancel crop" : "✂  Crop image"}</button>
                  {cropMode && <div className="photo-editor__crop-help"><strong>Crop mode</strong><span>Drag a rectangle over the photo, then apply the crop. This stays reversible in history.</span>{cropSelection && <button type="button" onClick={applyCrop}>Apply crop</button>}</div>}
                  <button type="button" className="photo-editor__subtle-button" onClick={() => updateLayer(selectedImage.id, (layer) => layer.type === "image" ? { ...layer, filters: { brightness: 100, contrast: 100, saturation: 100, warmth: 0, blur: 0 } } : layer)}>Reset image adjustments</button>
                </div>
              )}
            </div>
          )}
        </aside>
      </div>

      {dropActive && <div className="photo-editor__drop-overlay photo-editor__drop-overlay--fixed" aria-hidden="true">Drop images to add layers</div>}
    </section>
  );
}

function selectedLayerLabel(layer: EditorLayer | null): string {
  if (!layer) return "No selection";
  return `${layer.name} · ${layer.type}`;
}

