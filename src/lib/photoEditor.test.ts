import { describe, expect, it } from "vitest";
import {
  createImageLayer,
  createPhotoTemplate,
  cropImageLayer,
  moveLayer,
  parseEditorProject,
} from "./photoEditor";

const image = createImageLayer("data:image/png;base64,AAAA", 1200, 800, {
  x: 100,
  y: 80,
  width: 600,
  height: 400,
});

describe("photo editor document helpers", () => {
  it("creates complete, correctly sized starter templates", () => {
    const poster = createPhotoTemplate("studio-launch");
    expect(poster).not.toBeNull();
    expect(poster?.width).toBe(1080);
    expect(poster?.height).toBe(1350);
    expect(poster?.layers.some((layer) => layer.type === "text" && layer.name === "Headline")).toBe(true);
    expect(createPhotoTemplate("missing-template")).toBeNull();
  });

  it("crops an image to the selected bounds and composes its source crop", () => {
    const cropped = cropImageLayer(image, { x: 250, y: 180, width: 300, height: 200 });
    expect(cropped).toMatchObject({ x: 250, y: 180, width: 300, height: 200 });
    expect(cropped?.crop).toEqual({ x: 0.25, y: 0.25, width: 0.5, height: 0.5 });
  });

  it("keeps a second crop relative to the original source", () => {
    const first = cropImageLayer(image, { x: 160, y: 120, width: 360, height: 240 });
    const second = first && cropImageLayer(first, { x: 250, y: 180, width: 180, height: 120 });
    expect(second?.crop).toEqual({ x: 0.25, y: 0.25, width: 0.3, height: 0.3 });
  });

  it("does not apply empty crops or move a layer past the stack boundary", () => {
    expect(cropImageLayer(image, { x: 200, y: 150, width: 2, height: 2 })).toBeNull();
    const layers = [image];
    expect(moveLayer(layers, image.id, -1)).toBe(layers);
    expect(moveLayer(layers, "missing", 1)).toBe(layers);
  });

  it("moves layers within the bottom-to-top stack", () => {
    const other = { ...image, id: "second", name: "Second" };
    expect(moveLayer([image, other], image.id, 1).map((layer) => layer.id)).toEqual(["second", image.id]);
  });

  it("validates imported projects and rejects remote image URLs", () => {
    const project = createPhotoTemplate("quiet-quote");
    expect(parseEditorProject(JSON.stringify(project))).toMatchObject({ title: "Quiet quote", width: 1080 });
    const invalid = { ...image, src: "https://example.com/image.png" };
    expect(() => parseEditorProject(JSON.stringify({ title: "bad", width: 1080, height: 1080, background: null, layers: [invalid] }))).toThrow("supported ORA Studio project");
  });
});
