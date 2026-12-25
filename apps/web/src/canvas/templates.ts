import type { ClipObject } from "./clipboard";

export type TemplateName = "retro" | "journey";

export interface Template {
  label: string;
  /** Ids here are only labels: inserting gives every object a new id, and connectors follow. */
  objects: ClipObject[];
}

const NOTE = 160;
const GAP = 40;

function retro(): ClipObject[] {
  const columns = [
    { title: "Went well", color: "#d3f9d8", prompts: ["What helped us?", "Who should we thank?"] },
    { title: "To improve", color: "#ffa8a8", prompts: ["What slowed us down?", "What surprised us?"] },
    { title: "Action items", color: "#ffe066", prompts: ["One change to try next time", "Who owns it?"] },
  ];
  const width = 2 * NOTE + 3 * GAP;
  const objects: ClipObject[] = [
    { id: "title", type: "text", x: 0, y: -120, w: 600, h: 40, text: "Retrospective: what went well, what to improve" },
  ];
  columns.forEach((column, c) => {
    const x = c * (width + GAP);
    objects.push({ id: `frame-${c}`, type: "frame", x, y: 0, w: width, h: 640, text: column.title });
    column.prompts.forEach((prompt, i) => {
      objects.push({
        id: `note-${c}-${i}`, type: "sticky", x: x + GAP + i * (NOTE + GAP), y: GAP,
        w: NOTE, h: NOTE, color: column.color, text: prompt,
      });
    });
  });
  return objects;
}

function journey(): ClipObject[] {
  const stages = ["Discover", "Sign up", "First use", "Get value", "Come back"];
  const rows = [
    { label: "Actions", color: "#d0ebff" },
    { label: "Thoughts", color: "#d0bfff" },
    { label: "Feelings", color: "#ffe066" },
    { label: "Pain points", color: "#ffa8a8" },
  ];
  const width = NOTE + 2 * GAP;
  const height = rows.length * (NOTE + GAP) + GAP;
  const left = 160;
  const objects: ClipObject[] = [
    { id: "title", type: "text", x: 0, y: -120, w: 600, h: 40, text: "User journey: who is the user, and what do they want?" },
  ];
  rows.forEach((row, r) => {
    objects.push({
      id: `row-${r}`, type: "text", x: 0, y: GAP + r * (NOTE + GAP) + NOTE / 2 - 20,
      w: left - GAP, h: 40, text: row.label,
    });
  });
  stages.forEach((stage, s) => {
    const x = left + s * (width + GAP * 2);
    objects.push({ id: `stage-${s}`, type: "frame", x, y: 0, w: width, h: height, text: stage });
    rows.forEach((row, r) => {
      objects.push({
        id: `note-${s}-${r}`, type: "sticky", x: x + GAP, y: GAP + r * (NOTE + GAP),
        w: NOTE, h: NOTE, color: row.color, text: "",
      });
    });
    if (s > 0) {
      objects.push({ id: `step-${s}`, type: "connector", x: 0, y: 0, w: 0, h: 0, from: `stage-${s - 1}`, to: `stage-${s}` });
    }
  });
  return objects;
}

export const TEMPLATES: Record<TemplateName, Template> = {
  retro: { label: "Retrospective", objects: retro() },
  journey: { label: "User journey", objects: journey() },
};
