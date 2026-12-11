import { hierarchy, pack } from "d3-hierarchy";

const FILLS = ["#ffe08a", "#ffc2a8", "#ffc0d4", "#c9eba8", "#b9e0ff", "#d7c8ff", "#efe4d4", "#f3d7b5"];
const INKS = ["#3a2a12", "#3d2418", "#3d1828", "#1d3316", "#163044", "#2a1844", "#2d261c", "#3a2a12"];

export function tagCounts(notes) {
  const counts = new Map();
  for (const note of notes) {
    for (const tag of note.tags || []) {
      const name = String(tag).trim();
      if (!name) continue;
      counts.set(name, (counts.get(name) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "ko"));
}

export function packTags(tags, width, height) {
  if (!tags.length || width < 1 || height < 1) return [];
  const root = hierarchy({ children: tags }).sum((item) => item.count || 0);
  pack().size([width, height]).padding(5)(root);
  return root.leaves().map((leaf, index) => ({
    name: leaf.data.name,
    count: leaf.data.count,
    x: leaf.x,
    y: leaf.y,
    r: leaf.r,
    fill: FILLS[index % FILLS.length],
    ink: INKS[index % INKS.length],
  }));
}
