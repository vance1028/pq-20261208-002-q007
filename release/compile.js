import { compileGuard, fieldTypes } from '../language/guards.js';
import { SourceError } from '../language/lexer.js';
import { parse } from '../language/parser.js';
import { FIELD_TYPES, MAX_FIELDS, typeOf, validName, validVersion } from '../language/types.js';
import { createBundle } from './bundle.js';
import { DONE, FlowError, MAX_REQUIREMENTS, MAX_ROUTES, MAX_STAGES, checkGraph } from './flow.js';

function lowerFields(fields, fail, label, location) {
  if (fields.length > MAX_FIELDS) fail(location, label + ' has too many fields');
  const seen = new Set();
  return fields.map((field) => {
    if (!validName(field.name)) fail(field.location, 'field name exceeds 64 characters');
    if (!FIELD_TYPES.has(field.type)) fail(field.location, 'unknown field type ' + field.type);
    if (seen.has(field.name)) fail(field.location, 'duplicate field ' + field.name + ' in ' + label);
    seen.add(field.name);
    const result = { name: field.name, type: field.type };
    if (field.initial) {
      if (typeOf(field.initial.value) !== field.type) {
        fail(field.initial.location, 'default for ' + field.name + ' must be ' + field.type);
      }
      result.default = field.initial.value;
    }
    return result;
  });
}

export function compile(source, fleet, file = '<workflow>') {
  const syntax = parse(source, file);
  function fail(location, message) {
    throw new SourceError(file, location, message);
  }
  if (!validName(syntax.name.value)) fail(syntax.name.location, 'workflow name exceeds 64 characters');
  if (!validVersion(syntax.version.value)) fail(syntax.version.location, 'expected numeric major.minor.patch version');
  if (syntax.stages.length > MAX_STAGES || syntax.stages.length === 0) {
    fail(syntax.entry.location, 'workflow must declare between 1 and ' + MAX_STAGES + ' stages');
  }
  const inputs = lowerFields(syntax.inputs, fail, 'workflow', syntax.name.location);
  const declarations = new Map();
  const stages = syntax.stages.map((stage) => {
    if (!validName(stage.name) || stage.name === DONE) fail(stage.location, 'invalid stage name ' + stage.name);
    if (declarations.has(stage.name)) fail(stage.location, 'duplicate stage ' + stage.name);
    declarations.set(stage.name, stage);
    if (stage.capabilities.length > MAX_REQUIREMENTS || stage.routes.length > MAX_ROUTES) {
      fail(stage.location, 'stage exceeds capability or route limits');
    }
    const required = new Set();
    for (const cap of stage.capabilities) {
      if (!validName(cap.value)) fail(cap.location, 'invalid capability name');
      if (required.has(cap.value)) fail(cap.location, 'duplicate capability ' + cap.value);
      required.add(cap.value);
    }
    const outputs = lowerFields(stage.outputs, fail, stage.name, stage.location);
    const fields = fieldTypes(inputs, outputs);
    const routes = stage.routes.map(({ target, guard }) => ({ target, code: compileGuard(guard, fields, file) }));
    return { name: stage.name, requires: [...required].sort(), outputs, routes, fallback: stage.fallback.target };
  });

  try {
    checkGraph(syntax.entry.value, stages);
  } catch (error) {
    if (!(error instanceof FlowError)) throw error;
    const stage = declarations.get(error.stage);
    const target = stage && [...stage.routes, stage.fallback].find((route) => route.target === error.target);
    fail(target?.location ?? stage?.location ?? syntax.entry.location, error.message);
  }
  return createBundle({
    name: syntax.name.value,
    version: syntax.version.value,
    entry: syntax.entry.value,
    inputs,
    stages,
  }, fleet);
}
