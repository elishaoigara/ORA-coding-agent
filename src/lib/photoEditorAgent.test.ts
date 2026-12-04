import { describe, expect, it } from "vitest";
import { createImageLayer, createTextLayer, INITIAL_EDITOR_DOCUMENT } from "@/lib/photoEditor";
import { executeAutonomousEdit, parseAutonomousEditPlan } from "@/lib/photoEditorAgent";

const photo = createImageLayer("data:image/jpeg;base64,AA==", 1200, 800, {
  name: "Portrait",
  x: 120,
  y: 140,
  width: 700,
  height: 460,
});
const headline = createTextLayer({ name: "Headline", text: "Old copy", x: 100, y: 80, width: 700, height: 180 });
const documentModel = { ...INITIAL_EDITOR_DOCUMENT, layers: [photo, headline] };

describe("autonomous photo-editor plans", () => {
  it("parses a JSON action plan and optional fenced JSON", () => {
    const response = `\`\`\`json\n${JSON.stringify({
      summary: "Give the portrait a warmer, more editorial finish.",
      actions: [{ type: "apply_filter", layerId: photo.id, warmth: 28, contrast: 108 }],
    })}\n\`\`\``;
    const plan = parseAutonomousEditPlan(response, [photo.id, headline.id]);
    expect(plan.summary).toContain("editorial");
    expect(plan.actions).toEqual([{ type: "apply_filter", layerId: photo.id, brightness: undefined, contrast: 108, saturation: undefined, warmth: 28, blur: undefined }]);
  });

  it("rejects unknown tools, stale layers, unsafe ranges, and oversized plans", () => {
    expect(() => parseAutonomousEditPlan(JSON.stringify({ summary: "x", actions: [{ type: "run_code" }] }), [])).toThrow("Unsupported editor tool");
    expect(() => parseAutonomousEditPlan(JSON.stringify({ summary: "x", actions: [{ type: "delete_layer", layerId: "missing" }] }), [photo.id])).toThrow("does not exist");
    expect(() => parseAutonomousEditPlan(JSON.stringify({ summary: "x", actions: [{ type: "add_text", text: "No", x: 0, y: 0, width: 101, height: 20 }] }), [])).toThrow("width");
    expect(() => parseAutonomousEditPlan(JSON.stringify({ summary: "x", actions: Array.from({ length: 25 }, () => ({ type: "set_background", color: "#000000" })) }), [])).toThrow("24 actions");
  });

  it("applies edits as one document transaction with a result per tool", () => {
    const plan = parseAutonomousEditPlan(JSON.stringify({
      summary: "Warm the photo and replace the headline.",
      actions: [
        { type: "apply_filter", layerId: photo.id, warmth: 32, saturation: 112 },
        { type: "edit_text", layerId: headline.id, text: "Light finds a way.", fill: "#f3eee4", fontSize: 88 },
        { type: "add_shape", shape: "circle", x: 71, y: 7, width: 17, height: 17, fill: "#64e4cf" },
      ],
    }), [photo.id, headline.id]);
    const execution = executeAutonomousEdit(documentModel, plan.actions, photo.id);
    expect(execution.changed).toBe(true);
    expect(execution.results).toHaveLength(3);
    expect(execution.results.every((entry) => entry.ok)).toBe(true);
    expect(execution.document.layers[0]).toMatchObject({ type: "image", filters: { brightness: 100, contrast: 100, saturation: 112, warmth: 32, blur: 0 } });
    expect(execution.document.layers[1]).toMatchObject({ type: "text", text: "Light finds a way.", fontSize: 88 });
    expect(execution.document.layers[2]).toMatchObject({ type: "shape", shape: "circle" });
    expect(execution.selectedId).toBe(execution.document.layers[2].id);
  });

  it("keeps destructive actions reversible and respects locked layers", () => {
    const locked = { ...photo, locked: true };
    const lockedDoc = { ...INITIAL_EDITOR_DOCUMENT, layers: [locked] };
    const plan = parseAutonomousEditPlan(JSON.stringify({
      summary: "Attempt an unsafe change.",
      actions: [{ type: "delete_layer", layerId: locked.id }],
    }), [locked.id]);
    const execution = executeAutonomousEdit(lockedDoc, plan.actions, locked.id);
    expect(execution.changed).toBe(false);
    expect(execution.document.layers).toHaveLength(1);
    expect(execution.results[0]).toMatchObject({ ok: false, message: expect.stringContaining("locked") });
  });

  it("resizes the design while preserving relative layer placement", () => {
    const plan = parseAutonomousEditPlan(JSON.stringify({
      summary: "Make a portrait layout.",
      actions: [{ type: "set_canvas_size", width: 1080, height: 1350 }],
    }), [photo.id, headline.id]);
    const execution = executeAutonomousEdit(documentModel, plan.actions, headline.id);
    expect(execution.document).toMatchObject({ width: 1080, height: 1350 });
    expect(execution.document.layers[0].y).toBeCloseTo(photo.y * 1.25);
  });
});
