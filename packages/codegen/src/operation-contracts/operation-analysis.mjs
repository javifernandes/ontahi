import ts from 'typescript';

import { compileModelExpressionCallback } from '../model-expression/compiler.mjs';

import {
  containsVariantReference,
  resolveEntitySchemaProjection,
  resolveProjectionValueNode,
} from './entity-schema-projection.mjs';
import {
  deriveGraphOutputFromSchemaNode,
  isGraphOutputSchemaCall,
  toClientGraphOutputText,
} from './graph-output-analysis.mjs';
import { createNamedValueProjector } from './named-value-projection.mjs';
import { resolveOperationInitializer } from './operation-discovery.mjs';
import { collectSchemaProcessing } from './schema-processing.mjs';
import { resolveImportedSchemaContext } from './source-resolution.mjs';
import { unwrapExpression } from './typescript-ast.mjs';
import { projectVariantInputs } from './variant-inputs.mjs';

const getNodeText = node => node.getText();

const parseOperationReceiver = ({ operationName, receiverNode, entityContext, schemaContext }) => {
  if (!receiverNode) return { receiver: undefined, diagnostics: [] };
  if (!ts.isObjectLiteralExpression(receiverNode)) {
    return {
      receiver: undefined,
      diagnostics: [`${operationName}.receiver must be an object literal.`],
    };
  }

  const config = new Map();
  for (const item of receiverNode.properties) {
    if (ts.isPropertyAssignment(item) && ts.isIdentifier(item.name)) {
      config.set(item.name.text, item.initializer);
    }
  }
  const kind = config.get('kind');
  if (!kind || !ts.isStringLiteral(kind)) {
    return {
      receiver: undefined,
      diagnostics: [`${operationName}.receiver.kind must be a string literal.`],
    };
  }
  if (kind.text === 'input') {
    const path = config.get('path');
    return path && ts.isStringLiteral(path)
      ? { receiver: { kind: 'input', path: path.text }, diagnostics: [] }
      : {
          receiver: undefined,
          diagnostics: [`${operationName}.receiver.path must be a string literal.`],
        };
  }
  if (kind.text === 'entity-type') {
    const entity = config.get('entity');
    if (!entity || !ts.isIdentifier(entity)) {
      return {
        receiver: undefined,
        diagnostics: [`${operationName}.receiver.entity must reference an Entity identifier.`],
      };
    }
    return {
      receiver: {
        kind: 'entity-type',
        entityName:
          entity.text === 'self'
            ? entityContext.entityName
            : (resolveEntitySchemaProjection(entity.text, schemaContext)?.name ?? entity.text),
        source: 'declaration',
      },
      diagnostics: [],
    };
  }
  return {
    receiver: undefined,
    diagnostics: [`${operationName}.receiver.kind must be "input" or "entity-type".`],
  };
};

const resolveEntityInputFields = (node, context, entityContext) => {
  const resolved = resolveProjectionValueNode(node, context);
  const expression = resolved.expression;
  if (ts.isIdentifier(expression) && expression.text === 'self') {
    for (const [name] of resolved.context?.declarations ?? []) {
      const projection = resolveEntitySchemaProjection(name, resolved.context);
      if (projection?.name !== entityContext?.entityName) continue;
      const declaration = resolved.context.declarations.get(name);
      const call = declaration?.initializer && unwrapExpression(declaration.initializer);
      const config = ts.isCallExpression(call) ? call.arguments[0] : undefined;
      const fields =
        config && ts.isObjectLiteralExpression(config)
          ? config.properties.find(
              property =>
                ts.isPropertyAssignment(property) &&
                ts.isIdentifier(property.name) &&
                property.name.text === 'fields',
            )
          : undefined;
      return fields
        ? resolveReceiverInputFields(fields.initializer, resolved.context, entityContext)
        : undefined;
    }
  }
  if (!ts.isCallExpression(expression)) return undefined;
  const config = expression.arguments[0];
  if (!config || !ts.isObjectLiteralExpression(config)) return undefined;
  const fields = config.properties.find(
    property =>
      ts.isPropertyAssignment(property) &&
      ts.isIdentifier(property.name) &&
      property.name.text === 'fields',
  );
  return fields
    ? resolveReceiverInputFields(fields.initializer, resolved.context, entityContext)
    : undefined;
};

const resolveReceiverInputFields = (node, context, entityContext) => {
  const resolved = resolveProjectionValueNode(node, context);
  const expression = resolved.expression;
  if (ts.isObjectLiteralExpression(expression)) {
    return { fields: expression, context: resolved.context };
  }
  if (!expression || !ts.isCallExpression(expression)) return undefined;
  if (
    ts.isPropertyAccessExpression(expression.expression) &&
    expression.expression.name.text === 'named'
  ) {
    return resolveReceiverInputFields(
      expression.expression.expression,
      resolved.context,
      entityContext,
    );
  }
  if (
    ts.isPropertyAccessExpression(expression.expression) &&
    expression.expression.name.text === 'object'
  ) {
    return { fields: expression.arguments[0], context: resolved.context };
  }
  if (ts.isIdentifier(expression.expression) && expression.expression.text === 'value') {
    return { fields: expression.arguments[1], context: resolved.context };
  }
  if (graphSchemaCallName(expression) === 'pick') {
    const [source, keys] = expression.arguments;
    if (!source || !keys || !ts.isArrayLiteralExpression(keys)) return undefined;
    const selected = new Set(keys.elements.filter(ts.isStringLiteral).map(element => element.text));
    const sourceFields =
      resolveReceiverInputFields(source, resolved.context, entityContext) ??
      resolveEntityInputFields(source, resolved.context, entityContext);
    return sourceFields ? { ...sourceFields, selected } : undefined;
  }
  return undefined;
};

const resolveInputReceiverDescriptor = ({
  receiver,
  inputNode,
  entityContext,
  declarations,
  schemaContext,
}) => {
  const resolvedInput = resolveExpressionInitializer(inputNode, declarations) ?? inputNode;
  const resolvedFields = resolveReceiverInputFields(resolvedInput, schemaContext, entityContext);
  if (!resolvedFields || !ts.isObjectLiteralExpression(resolvedFields.fields)) return undefined;
  if (resolvedFields.selected && !resolvedFields.selected.has(receiver.path)) return undefined;
  const field = resolvedFields.fields.properties.find(
    property =>
      ts.isPropertyAssignment(property) &&
      ((ts.isIdentifier(property.name) && property.name.text === receiver.path) ||
        (ts.isStringLiteral(property.name) && property.name.text === receiver.path)),
  );
  if (!field) return undefined;
  const participant = unwrapExpression(field.initializer);
  if (
    !ts.isCallExpression(participant) ||
    !['ref', 'existingRef'].includes(graphSchemaCallName(participant))
  )
    return undefined;
  const target = participant.arguments[0];
  const entityName = target
    ? resolveInputRefEntityName(target, resolvedFields.context, entityContext)
    : undefined;
  if (!entityName) return undefined;
  return {
    kind: 'input',
    path: receiver.path,
    entityName,
    participant: 'ref',
    requirement: participant.expression.name.text === 'existingRef' ? 'existing' : 'portable',
    source: 'declaration',
  };
};

const isAtomicOperationReceiver = expression =>
  (ts.isIdentifier(expression) &&
    ['defineDomainOperation', 'operation'].includes(expression.text)) ||
  (ts.isPropertyAccessExpression(expression) &&
    expression.name.text === 'operation' &&
    ts.isIdentifier(expression.expression) &&
    expression.expression.text === 'app');

const isAtomicOperationCall = expression =>
  ts.isPropertyAccessExpression(expression) &&
  expression.name.text === 'atomic' &&
  isAtomicOperationReceiver(expression.expression);

const isAppIngressHttpCall = expression =>
  ts.isPropertyAccessExpression(expression) &&
  expression.name.text === 'http' &&
  ((ts.isPropertyAccessExpression(expression.expression) &&
    expression.expression.name.text === 'ingress' &&
    ts.isIdentifier(expression.expression.expression) &&
    expression.expression.expression.text === 'app') ||
    (ts.isIdentifier(expression.expression) && expression.expression.text === 'ingress'));

const collectIdentifierNames = node => {
  const names = new Set();

  const visit = current => {
    if (ts.isIdentifier(current)) {
      names.add(current.text);
    }

    ts.forEachChild(current, visit);
  };

  visit(node);
  return names;
};

const collectReferencedHelperDeclarations = (
  node,
  declarations,
  collected,
  visiting = new Set(),
) => {
  for (const identifierName of collectIdentifierNames(node)) {
    if (visiting.has(identifierName) || collected.has(identifierName)) {
      continue;
    }

    const declaration = declarations.get(identifierName);
    if (!declaration?.initializer) {
      continue;
    }

    visiting.add(identifierName);
    collectReferencedHelperDeclarations(declaration.initializer, declarations, collected, visiting);
    collected.set(identifierName, `const ${declaration.getText()};`);
    visiting.delete(identifierName);
  }
};

const parseImportedIdentifierReference = ({ node, importMap, diagnosticPrefix }) => {
  if (!node || !ts.isIdentifier(node)) {
    return {
      reference: undefined,
      diagnostics: [`${diagnosticPrefix} must reference an imported identifier.`],
    };
  }

  const importedIdentifier = node.text;
  const importPath = importMap.get(importedIdentifier);

  if (!importPath) {
    return {
      reference: undefined,
      diagnostics: [`${diagnosticPrefix} must reference an imported identifier.`],
    };
  }

  return {
    reference: {
      importedIdentifier,
      importPath,
    },
    diagnostics: [],
  };
};

const parseDurableTaskDefinitionFromOperation = ({
  operationName,
  config,
  durableNode,
  durableRuntime,
  importMap,
}) => {
  if (!durableNode || !ts.isObjectLiteralExpression(durableNode)) {
    return {
      task: undefined,
      diagnostics: [],
    };
  }

  const durableConfig = new Map();
  for (const item of durableNode.properties) {
    if (ts.isPropertyAssignment(item) && ts.isIdentifier(item.name)) {
      durableConfig.set(item.name.text, item.initializer);
    }
  }

  const taskIdNode = durableConfig.get('taskId');
  let taskId;
  let taskIdReference;
  const diagnostics = [];
  const expectsTaskGeneration = durableConfig.has('taskId') || durableConfig.has('steps');

  if (taskIdNode && ts.isStringLiteral(taskIdNode)) {
    taskId = taskIdNode.text;
  } else if (taskIdNode && ts.isIdentifier(taskIdNode)) {
    const parsed = parseImportedIdentifierReference({
      node: taskIdNode,
      importMap,
      diagnosticPrefix: `${operationName}.durable.taskId`,
    });
    diagnostics.push(...parsed.diagnostics);
    taskIdReference = parsed.reference;
  }

  if (!taskId && !taskIdReference) {
    diagnostics.push(
      `${operationName}.durable.taskId must be a string literal or imported identifier.`,
    );
  }

  const input = parseImportedIdentifierReference({
    node: config.get('input'),
    importMap,
    diagnosticPrefix: `${operationName}.input`,
  });
  const run = parseImportedIdentifierReference({
    node: config.get('run'),
    importMap,
    diagnosticPrefix: `${operationName}.run`,
  });
  diagnostics.push(...input.diagnostics, ...run.diagnostics);
  const parseOptionalContract = (name, node) => {
    if (!node) {
      return undefined;
    }

    const parsed = parseImportedIdentifierReference({
      node,
      importMap,
      diagnosticPrefix: `${operationName}.durable.${name}`,
    });
    diagnostics.push(...parsed.diagnostics);
    return parsed.reference;
  };
  const progress = parseOptionalContract('progress', durableConfig.get('progress'));
  const finalOutput = parseOptionalContract('finalOutput', durableConfig.get('finalOutput'));

  const stepsNode = durableConfig.get('steps');
  const steps = [];

  if (stepsNode) {
    if (!ts.isArrayLiteralExpression(stepsNode)) {
      diagnostics.push(`${operationName}.durable.steps must be an array literal.`);
    } else {
      for (const [index, element] of stepsNode.elements.entries()) {
        const parsed = parseImportedIdentifierReference({
          node: element,
          importMap,
          diagnosticPrefix: `${operationName}.durable.steps[${index}]`,
        });
        diagnostics.push(...parsed.diagnostics);

        if (parsed.reference) {
          steps.push(parsed.reference);
        }
      }
    }
  }

  if (
    (!taskId && !taskIdReference) ||
    !input.reference ||
    !run.reference ||
    diagnostics.length > 0
  ) {
    return {
      task: undefined,
      diagnostics: expectsTaskGeneration ? diagnostics : [],
    };
  }

  return {
    task: {
      kind: 'generated',
      name: operationName,
      runtime: durableRuntime,
      ...(taskId ? { taskId } : {}),
      ...(taskIdReference ? { taskIdReference } : {}),
      input: input.reference,
      ...(progress ? { progress } : {}),
      ...(finalOutput ? { finalOutput } : {}),
      run: run.reference,
      steps,
    },
    diagnostics: [],
  };
};

const resolveObjectLiteralExpression = (node, declarations, visited = new Set()) => {
  if (!node) {
    return undefined;
  }

  if (ts.isObjectLiteralExpression(node)) {
    return node;
  }

  if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) {
    return resolveObjectLiteralExpression(node.expression, declarations, visited);
  }

  if (ts.isIdentifier(node)) {
    if (visited.has(node.text)) {
      return undefined;
    }

    const declaration = declarations.get(node.text);
    if (!declaration?.initializer) {
      return undefined;
    }

    visited.add(node.text);
    const resolved = resolveObjectLiteralExpression(declaration.initializer, declarations, visited);
    visited.delete(node.text);
    return resolved;
  }

  return undefined;
};

const propertyNameText = property =>
  ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)
    ? property.name.text
    : undefined;

const resolveExpressionInitializer = (node, declarations, visited = new Set()) => {
  const expression = unwrapExpression(node);
  if (!ts.isIdentifier(expression) || visited.has(expression.text)) return expression;
  const declaration = declarations.get(expression.text);
  if (!declaration?.initializer) return expression;
  visited.add(expression.text);
  return resolveExpressionInitializer(declaration.initializer, declarations, visited);
};

const graphSchemaCallName = node => {
  const expression = unwrapExpression(node);
  return ts.isCallExpression(expression) &&
    ts.isPropertyAccessExpression(expression.expression) &&
    ts.isIdentifier(expression.expression.expression) &&
    ['graphSchema', 'field'].includes(expression.expression.expression.text)
    ? expression.expression.name.text
    : undefined;
};

const unwrapInputRefSchemaCall = node => {
  const expression = unwrapExpression(node);
  if (!ts.isCallExpression(expression)) return undefined;
  const callName = graphSchemaCallName(expression);
  if (callName === 'existingRef' || callName === 'ref') return expression;
  return (callName === 'optional' || callName === 'nullable') && expression.arguments[0]
    ? unwrapInputRefSchemaCall(expression.arguments[0])
    : undefined;
};

const resolveInputRefEntityName = (target, schemaContext, entityContext) => {
  const expression = unwrapExpression(target);
  if (!ts.isIdentifier(expression)) return undefined;
  if (expression.text === 'self') return entityContext?.entityName;
  const resolved = resolveProjectionValueNode(expression, schemaContext).expression;
  if (ts.isCallExpression(resolved)) {
    const config = resolved.arguments[0];
    const name =
      config && ts.isObjectLiteralExpression(config)
        ? config.properties.find(
            property =>
              ts.isPropertyAssignment(property) &&
              ts.isIdentifier(property.name) &&
              property.name.text === 'name',
          )
        : undefined;
    if (name && ts.isStringLiteral(name.initializer)) {
      return name.initializer.text;
    }
  }
  return resolveEntitySchemaProjection(expression.text, schemaContext)?.name ?? expression.text;
};

const deriveOperationInputSymbols = (inputNode, declarations, schemaContext, entityContext) => {
  const resolvedInput = resolveExpressionInitializer(inputNode, declarations);
  const fields =
    resolvedInput &&
    ts.isCallExpression(resolvedInput) &&
    graphSchemaCallName(resolvedInput) === 'object'
      ? resolvedInput.arguments[0]
      : resolvedInput;
  if (!fields || !ts.isObjectLiteralExpression(fields)) return {};

  return Object.fromEntries(
    fields.properties.flatMap(property => {
      if (!ts.isPropertyAssignment(property)) return [];
      const input = propertyNameText(property);
      const refCall = unwrapInputRefSchemaCall(property.initializer);
      const target = refCall?.arguments[0];
      const entityName = target
        ? resolveInputRefEntityName(target, schemaContext, entityContext)
        : undefined;
      return input && refCall && entityName
        ? [[input, { kind: 'input-ref', input, entityName }]]
        : [];
    }),
  );
};

const formatModelExpressionDiagnostic = diagnostic =>
  `${diagnostic.source.path}:${diagnostic.source.line}:${diagnostic.source.column} [${diagnostic.code}] ${diagnostic.message}`;

const parseOperationConditions = ({
  operationName,
  contractsNode,
  inputNode,
  declarations,
  schemaContext,
  entityContext,
}) => {
  if (!contractsNode) return { conditions: undefined, diagnostics: [] };
  const contracts = resolveObjectLiteralExpression(contractsNode, declarations);
  if (!contracts) {
    return {
      conditions: undefined,
      diagnostics: [`${operationName}.contracts must be an object literal.`],
    };
  }
  const hasPost = contracts.properties.some(
    property =>
      (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) &&
      propertyNameText(property) === 'post',
  );
  if (hasPost) {
    return {
      conditions: undefined,
      diagnostics: [
        `${operationName}.contracts.post is not portable in this slice; use contract(...) for an opaque server-only check.`,
      ],
    };
  }
  const preProperty = contracts.properties.find(
    property => ts.isPropertyAssignment(property) && propertyNameText(property) === 'pre',
  );
  if (!preProperty || !ts.isPropertyAssignment(preProperty)) {
    return { conditions: undefined, diagnostics: [] };
  }
  const pre = resolveObjectLiteralExpression(preProperty.initializer, declarations);
  if (!pre) {
    return {
      conditions: undefined,
      diagnostics: [`${operationName}.contracts.pre must be an object of named conditions.`],
    };
  }
  if (!schemaContext) {
    return {
      conditions: undefined,
      diagnostics: [
        `${operationName}.contracts.pre cannot be compiled without its TypeScript source context.`,
      ],
    };
  }

  const symbols = deriveOperationInputSymbols(
    inputNode,
    declarations,
    schemaContext,
    entityContext,
  );
  const conditions = [];
  const diagnostics = [];
  for (const property of pre.properties) {
    if (!ts.isPropertyAssignment(property)) continue;
    const name = propertyNameText(property);
    if (!name) {
      diagnostics.push(`${operationName}.contracts.pre condition names must be static.`);
      continue;
    }
    const callback = resolveExpressionInitializer(property.initializer, declarations);
    const compiled = compileModelExpressionCallback(callback, {
      sourceFile: schemaContext.sourceFile,
      sourcePath: schemaContext.sourcePath,
      symbols,
    });
    diagnostics.push(...compiled.diagnostics.map(formatModelExpressionDiagnostic));
    if (compiled.program) {
      conditions.push({ name, expression: compiled.program });
    }
  }

  return {
    conditions: conditions.length > 0 ? { pre: conditions } : undefined,
    diagnostics,
  };
};

export const parseDomainOperationDefaults = (configArg, declarations = new Map()) => {
  const defaultsProperty = configArg.properties.find(
    item =>
      ts.isPropertyAssignment(item) &&
      ts.isIdentifier(item.name) &&
      item.name.text === 'domainOperationDefaults',
  );

  if (!defaultsProperty || !ts.isPropertyAssignment(defaultsProperty)) {
    return {};
  }

  const defaultsObject = resolveObjectLiteralExpression(defaultsProperty.initializer, declarations);
  if (!defaultsObject) {
    return {};
  }

  const config = new Map();
  for (const item of defaultsObject.properties) {
    if (ts.isPropertyAssignment(item) && ts.isIdentifier(item.name)) {
      config.set(item.name.text, item.initializer);
    }
  }

  const authorityNode = config.get('authority');
  const exposureNode = config.get('exposure');
  const durableNode = config.get('durable');
  let durableRuntime;

  if (durableNode && ts.isObjectLiteralExpression(durableNode)) {
    const runtimeProperty = durableNode.properties.find(
      item =>
        ts.isPropertyAssignment(item) && ts.isIdentifier(item.name) && item.name.text === 'runtime',
    );

    if (
      runtimeProperty &&
      ts.isPropertyAssignment(runtimeProperty) &&
      ts.isStringLiteral(runtimeProperty.initializer)
    ) {
      durableRuntime = runtimeProperty.initializer.text;
    }
  }

  return {
    authority: authorityNode && ts.isStringLiteral(authorityNode) ? authorityNode.text : undefined,
    exposure: exposureNode && ts.isStringLiteral(exposureNode) ? exposureNode.text : undefined,
    durableRuntime,
  };
};

const readStringLiteralProperty = (config, propertyName) => {
  const node = config.get(propertyName);
  return node && ts.isStringLiteral(node) ? node.text : undefined;
};

const parseHttpIngressMetadata = ({ operationName, index, expression }) => {
  if (!ts.isCallExpression(expression) || !isAppIngressHttpCall(expression.expression)) {
    return {
      ingress: undefined,
      diagnostics: [
        `${operationName}.ingress[${index}] must be an app.ingress.http({ ... }) call.`,
      ],
    };
  }

  const [configArg] = expression.arguments;
  if (!configArg || !ts.isObjectLiteralExpression(configArg)) {
    return {
      ingress: undefined,
      diagnostics: [
        `${operationName}.ingress[${index}] must call app.ingress.http with an object literal.`,
      ],
    };
  }

  const config = new Map();
  for (const item of configArg.properties) {
    if (ts.isPropertyAssignment(item) && ts.isIdentifier(item.name)) {
      config.set(item.name.text, item.initializer);
    }
  }

  const method = readStringLiteralProperty(config, 'method');
  const route = readStringLiteralProperty(config, 'route');
  const provider = readStringLiteralProperty(config, 'provider');
  const channel = readStringLiteralProperty(config, 'channel');
  const diagnostics = [];

  if (!method) {
    diagnostics.push(`${operationName}.ingress[${index}].method must be a string literal.`);
  }

  if (!route) {
    diagnostics.push(`${operationName}.ingress[${index}].route must be a string literal.`);
  }

  if (diagnostics.length > 0) {
    return {
      ingress: undefined,
      diagnostics,
    };
  }

  return {
    ingress: {
      kind: 'http',
      method,
      route,
      ...(provider ? { provider } : {}),
      ...(channel ? { channel } : {}),
    },
    diagnostics: [],
  };
};

const parseIngressDefinitions = (operationName, ingressNode) => {
  if (!ingressNode) {
    return {
      ingress: [],
      diagnostics: [],
    };
  }

  if (!ts.isArrayLiteralExpression(ingressNode)) {
    return {
      ingress: [],
      diagnostics: [`${operationName}.ingress must be an array literal.`],
    };
  }

  const ingress = [];
  const diagnostics = [];

  for (const [index, element] of ingressNode.elements.entries()) {
    const parsed = parseHttpIngressMetadata({
      operationName,
      index,
      expression: element,
    });
    diagnostics.push(...parsed.diagnostics);

    if (parsed.ingress) {
      ingress.push(parsed.ingress);
    }
  }

  return {
    ingress,
    diagnostics,
  };
};

export const parseOperationDefinition = (
  property,
  declarations,
  importMap,
  defaults = {},
  schemaContext,
  entityContext,
) => {
  if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)) {
    return undefined;
  }

  const operationName = property.name.text;
  const initializer = resolveOperationInitializer(property.initializer, declarations);

  if (!initializer) {
    return undefined;
  }

  const [configArg] = initializer.arguments;
  if (!configArg || !ts.isObjectLiteralExpression(configArg)) {
    return undefined;
  }

  const config = new Map();
  for (const item of configArg.properties) {
    if (ts.isPropertyAssignment(item) && ts.isIdentifier(item.name)) {
      config.set(item.name.text, item.initializer);
    } else if (ts.isShorthandPropertyAssignment(item)) {
      config.set(item.name.text, item.name);
    }
  }

  const authorityNode = config.get('authority');
  const exposureNode = config.get('exposure');
  const bridgeNode = config.get('bridge');
  const durableNode = config.get('durable');
  const ingressNode = config.get('ingress');
  const outputNode = config.get('output');
  const inputNode = config.get('input');
  const graphOutputNode = config.get('graphOutput');
  const clientCacheNode = config.get('clientCache');
  const contractsNode = config.get('contracts');
  const receiverNode = config.get('receiver');
  const execution = isAtomicOperationCall(initializer.expression)
    ? { atomicity: 'required' }
    : undefined;

  const authority =
    authorityNode && ts.isStringLiteral(authorityNode) ? authorityNode.text : defaults.authority;
  const exposure =
    exposureNode && ts.isStringLiteral(exposureNode) ? exposureNode.text : defaults.exposure;

  if (!authority || !exposure) {
    return {
      diagnostics: [
        `${operationName} must declare string literal authority and exposure, or inherit them from domainOperationDefaults.`,
      ],
    };
  }

  const parsedReceiver = parseOperationReceiver({
    operationName,
    receiverNode,
    entityContext,
    schemaContext,
  });
  if (parsedReceiver.diagnostics.length > 0) {
    return { diagnostics: parsedReceiver.diagnostics };
  }

  let durableRuntime;
  let durableTask;
  if (durableNode) {
    if (!ts.isObjectLiteralExpression(durableNode)) {
      return {
        diagnostics: [`${operationName}.durable must be an object literal.`],
      };
    }

    const runtimeProperty = durableNode.properties.find(
      item =>
        ts.isPropertyAssignment(item) && ts.isIdentifier(item.name) && item.name.text === 'runtime',
    );

    if (runtimeProperty && ts.isPropertyAssignment(runtimeProperty)) {
      if (!ts.isStringLiteral(runtimeProperty.initializer)) {
        return {
          diagnostics: [`${operationName}.durable.runtime must be a string literal.`],
        };
      }

      durableRuntime = runtimeProperty.initializer.text;
    } else {
      durableRuntime = defaults.durableRuntime;
    }

    if (!durableRuntime) {
      return {
        diagnostics: [
          `${operationName}.durable must declare string literal runtime or inherit it from domainOperationDefaults.durable.runtime.`,
        ],
      };
    }

    const parsedDurableTask = parseDurableTaskDefinitionFromOperation({
      operationName,
      config,
      durableNode,
      durableRuntime,
      importMap,
    });
    if (parsedDurableTask.diagnostics.length > 0) {
      return {
        diagnostics: parsedDurableTask.diagnostics,
      };
    }
    durableTask = parsedDurableTask.task;
  }

  let bridgeQueryText;
  let bridgeInvalidateText;
  let graphOutputText;
  let clientCacheText;
  let inputSchemaText;
  let variantInputs;
  let outputSchemaText;
  let inputNamedDefinition;
  let outputNamedDefinition;
  let inputSchemaProjection;
  let outputSchemaProjection;
  let outputSchemaProjectionError;
  const inputValues = createNamedValueProjector({
    ...entityContext,
    mode: exposure === 'server-only' ? 'inventory' : 'input',
  });
  const outputValues = createNamedValueProjector({
    ...entityContext,
    mode: exposure === 'server-only' ? 'inventory' : 'output',
  });
  const helperDeclarations = new Map();
  let resolvedInputNode;
  let resolvedInputContext = schemaContext;
  let receiver = parsedReceiver.receiver;

  if (inputNode) {
    const resolvedInput = resolveProjectionValueNode(inputNode, schemaContext);
    const localInputNode = resolvedInput.expression;
    const inputIsFieldMap = localInputNode && ts.isObjectLiteralExpression(localInputNode);
    const objectSchema = text => (inputIsFieldMap ? `graphSchema.object(${text})` : text);
    const inputContext = resolvedInput.context;
    resolvedInputNode = localInputNode;
    resolvedInputContext = inputContext;

    if (
      exposure !== 'server-only' &&
      localInputNode &&
      containsVariantReference(localInputNode, inputContext)
    ) {
      try {
        if (contractsNode)
          throw new Error('Portable conditions on variant inputs are not supported yet.');
        const projected = projectVariantInputs(localInputNode, inputContext);
        if (!projected.variants.length)
          throw new Error('Use graphSchema.existingRef for variant inputs.');
        inputSchemaText = objectSchema(projected.schemaText);
        variantInputs = projected.variants;
      } catch (cause) {
        return { diagnostics: [`${operationName}.input: ${cause.message}`] };
      }
    }

    try {
      inputNamedDefinition = inputValues.project({
        node: localInputNode,
        context: inputContext,
        fallbackDeclaration: `${operationName}.input`,
      });
      if (
        exposure !== 'server-only' &&
        collectSchemaProcessing(localInputNode, inputContext).length
      ) {
        if (contractsNode)
          throw new Error(
            'Portable conditions on transformed/refined wire inputs are not supported yet.',
          );
        inputSchemaProjection = inputValues.projectSchema({
          node: localInputNode,
          context: inputContext,
          fallbackDeclaration: `${operationName}.input`,
        });
        if (inputSchemaProjection) {
          inputSchemaProjection.schemaText = objectSchema(inputSchemaProjection.schemaText);
        }
      }
    } catch (cause) {
      return { diagnostics: [`${operationName}.input: ${cause.message}`] };
    }

    if (
      localInputNode &&
      !(ts.isIdentifier(localInputNode) && localInputNode.text === 'undefined')
    ) {
      const expression = unwrapExpression(localInputNode);
      const candidateInputSchemaText = getNodeText(expression);
      if (candidateInputSchemaText.trim() !== 'undefined') {
        inputSchemaText ??= objectSchema(candidateInputSchemaText);
      }
    }
  }
  if (outputNode) {
    const unwrappedOutput = unwrapExpression(outputNode);
    const localOutputDeclaration =
      unwrappedOutput && ts.isIdentifier(unwrappedOutput)
        ? schemaContext?.declarations.get(unwrappedOutput.text)
        : undefined;
    const importedOutputContext =
      schemaContext &&
      unwrappedOutput &&
      ts.isIdentifier(unwrappedOutput) &&
      !localOutputDeclaration
        ? resolveImportedSchemaContext(unwrappedOutput.text, schemaContext)
        : undefined;
    const importedOutputDeclaration =
      unwrappedOutput && ts.isIdentifier(unwrappedOutput)
        ? importedOutputContext?.declarations.get(unwrappedOutput.text)
        : undefined;
    const preserveEntityIdentifier =
      unwrappedOutput &&
      ts.isIdentifier(unwrappedOutput) &&
      unwrappedOutput.text.endsWith('Entity');
    const localOutputNode = preserveEntityIdentifier
      ? unwrappedOutput
      : unwrappedOutput && ts.isIdentifier(unwrappedOutput)
        ? (localOutputDeclaration?.initializer ?? importedOutputDeclaration?.initializer)
        : unwrappedOutput;

    try {
      if (exposure !== 'server-only' && collectSchemaProcessing(outputNode, schemaContext).length)
        throw new Error(
          'Transformed/refined outputs require an explicit portable output schema; the input schema does not describe the processed result.',
        );
      outputNamedDefinition = outputValues.project({
        node: outputNode,
        context: schemaContext,
        fallbackDeclaration: `${operationName}.output`,
      });
    } catch (cause) {
      return { diagnostics: [`${operationName}.output: ${cause.message}`] };
    }
    if (!outputNamedDefinition && exposure !== 'server-only') {
      try {
        outputSchemaProjection = outputValues.projectSchema({
          node: outputNode,
          context: schemaContext,
        });
        outputSchemaText = getNodeText(
          resolveProjectionValueNode(outputNode, schemaContext).expression,
        );
      } catch (cause) {
        // Compatibility projections may exclude outputs. Retain the failure so requesting this
        // contract fails at emission rather than copying unsafe or unresolved server expressions.
        outputSchemaProjectionError = cause.message;
      }
    }
    if (outputNamedDefinition)
      outputSchemaText = getNodeText(
        resolveProjectionValueNode(outputNode, schemaContext).expression,
      );

    if (
      localOutputNode &&
      !(ts.isIdentifier(localOutputNode) && localOutputNode.text === 'undefined')
    ) {
      const candidateOutputSchemaText = getNodeText(unwrapExpression(localOutputNode));
      if (candidateOutputSchemaText.trim() !== 'undefined') {
        outputSchemaText = candidateOutputSchemaText;
      }
    }
  }
  if (receiver?.kind === 'input') {
    receiver = resolveInputReceiverDescriptor({
      receiver,
      inputNode: resolvedInputNode ?? inputNode,
      entityContext,
      declarations,
      schemaContext: resolvedInputContext,
    });
    if (!receiver) {
      return {
        diagnostics: [
          `${operationName}.receiver path must identify an inline graphSchema.ref or graphSchema.existingRef input.`,
        ],
      };
    }
  }
  if (bridgeNode) {
    if (!ts.isObjectLiteralExpression(bridgeNode)) {
      return {
        diagnostics: [`${operationName}.bridge must be an object literal.`],
      };
    }

    const queryProperty = bridgeNode.properties.find(
      item =>
        ts.isPropertyAssignment(item) && ts.isIdentifier(item.name) && item.name.text === 'query',
    );

    if (queryProperty && ts.isPropertyAssignment(queryProperty)) {
      bridgeQueryText = getNodeText(queryProperty.initializer);
      collectReferencedHelperDeclarations(
        queryProperty.initializer,
        declarations,
        helperDeclarations,
      );
    }

    const invalidateProperty = bridgeNode.properties.find(
      item =>
        ts.isPropertyAssignment(item) &&
        ts.isIdentifier(item.name) &&
        item.name.text === 'invalidate',
    );

    if (invalidateProperty && ts.isPropertyAssignment(invalidateProperty)) {
      bridgeInvalidateText = getNodeText(invalidateProperty.initializer);
    }
  }

  const graphOutputDescriptorNode =
    graphOutputNode ??
    (outputNode && ts.isCallExpression(outputNode) && isGraphOutputSchemaCall(outputNode.expression)
      ? outputNode.arguments[1]
      : undefined);

  if (graphOutputDescriptorNode) {
    graphOutputText = toClientGraphOutputText(getNodeText(graphOutputDescriptorNode));
    collectReferencedHelperDeclarations(
      graphOutputDescriptorNode,
      declarations,
      helperDeclarations,
    );
  } else if (outputNode && schemaContext) {
    const derivedGraphOutput = deriveGraphOutputFromSchemaNode(outputNode, schemaContext);
    graphOutputText = derivedGraphOutput?.text;
  }

  if (clientCacheNode) {
    if (!ts.isObjectLiteralExpression(clientCacheNode)) {
      return {
        diagnostics: [`${operationName}.clientCache must be an object literal.`],
      };
    }

    clientCacheText = getNodeText(clientCacheNode);
    collectReferencedHelperDeclarations(clientCacheNode, declarations, helperDeclarations);
  }

  const parsedIngress = parseIngressDefinitions(operationName, ingressNode);
  if (parsedIngress.diagnostics.length > 0) {
    return {
      diagnostics: parsedIngress.diagnostics,
    };
  }
  const parsedConditions = parseOperationConditions({
    operationName,
    contractsNode,
    inputNode: resolvedInputNode ?? inputNode,
    declarations,
    schemaContext,
    entityContext,
  });
  if (parsedConditions.diagnostics.length > 0) {
    return { diagnostics: parsedConditions.diagnostics };
  }

  return {
    name: operationName,
    authority,
    exposure,
    execution,
    receiver,
    conditions: parsedConditions.conditions,
    bridgeQueryText,
    bridgeInvalidateText,
    graphOutputText,
    clientCacheText,
    inputSchemaText,
    ...(inputSchemaProjection ? { inputSchemaProjection } : {}),
    ...(variantInputs ? { variantInputs } : {}),
    outputSchemaText,
    ...(outputSchemaProjection ? { outputSchemaProjection } : {}),
    ...(outputSchemaProjectionError ? { outputSchemaProjectionError } : {}),
    inputNamedDefinition,
    outputNamedDefinition,
    namedDefinitions: [
      ...inputValues.definitions,
      ...(outputSchemaProjectionError ? [] : outputValues.definitions),
    ],
    durableRuntime,
    durableTask,
    ingress: parsedIngress.ingress,
    helperTexts: Array.from(helperDeclarations.values()).map(toClientGraphOutputText),
    diagnostics: [],
  };
};
