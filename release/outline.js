import { DONE, targetsOf } from './flow.js';

export function outline(flow) {
  const parents = new Map(flow.stages.map(({ name }) => [name, []]));
  const predecessorsOfDone = [];
  for (const stage of flow.stages) {
    for (const target of new Set(targetsOf(stage))) {
      if (target === DONE) predecessorsOfDone.push(stage.name);
      else parents.get(target).push(stage.name);
    }
  }

  const depths = new Map();
  function depth(name) {
    if (depths.has(name)) return depths.get(name);
    const predecessors = parents.get(name);
    const value = predecessors.length === 0 ? 0 : 1 + Math.max(...predecessors.map(depth));
    depths.set(name, value);
    return value;
  }

  const order = flow.stages.map(({ name }) => ({
    name,
    orderDepth: depth(name),
    predecessors: [...parents.get(name)].sort(),
  }));
  return {
    maxStageCount: 1 + Math.max(...predecessorsOfDone.map(depth)),
    terminalStages: predecessorsOfDone.sort(),
    stages: order.sort((left, right) => left.orderDepth - right.orderDepth ||
      (left.name < right.name ? -1 : Number(left.name > right.name))),
  };
}
