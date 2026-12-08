import { evaluateGuard } from '../language/guards.js';
import { DONE } from '../release/flow.js';

export function decideRoute(stage, inputs, outputs) {
  const evaluated = [];
  for (let i = 0; i < stage.routes.length; i++) {
    const { target, code } = stage.routes[i];
    const matched = evaluateGuard(code, inputs, outputs);
    evaluated.push({ rule: i + 1, target, matched });
    if (matched) return { target, rule: i + 1, evaluated };
  }
  return { target: stage.fallback, rule: null, evaluated };
}

export function projectPlacement(context, target, owner) {
  if (target === DONE) {
    return {
      stage: null,
      completed: true,
      eligible: [],
      needsHandoff: false,
    };
  }
  const eligible = context.eligible.get(target);
  return {
    stage: target,
    completed: false,
    eligible: [...eligible],
    needsHandoff: !eligible.includes(owner),
  };
}

export function explainResult(context, stageName, inputs, outputs, owner) {
  const stage = context.stages.get(stageName);
  const route = decideRoute(stage, inputs, outputs);
  return {
    ...route,
    next: projectPlacement(context, route.target, owner),
  };
}
