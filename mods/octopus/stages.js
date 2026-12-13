// The first row always begins a stage, including after the editor reorders rows.
export function stages(steps) {
  const result = [];
  for (const s of steps) {
    if (!s.parallel || !result.length) result.push([]);
    result[result.length - 1].push(s);
  }
  return result;
}
