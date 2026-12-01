import { isCompositesFile } from '../lib/composites.js';

const CLASS_HELPERS = new Set(['cn', 'clsx', 'cx']);
const COLOR_ATTRS = new Set(['fill', 'stroke', 'color', 'stopColor', 'floodColor', 'lightingColor']);
const ALLOWED_COLOR = /^(none|currentcolor|transparent|inherit)$/i;

/** The part of a class token that names the utility: after the last `:`, minus `!` and `-`. */
function utilityOf(token) {
  let u = token.slice(token.lastIndexOf(':') + 1);
  if (u.startsWith('!')) u = u.slice(1);
  if (u.startsWith('-')) u = u.slice(1);
  return u;
}

/** The static string of an attribute value, or undefined when it isn't one. */
function staticString(value) {
  if (!value) return undefined;
  if (value.type === 'Literal') return typeof value.value === 'string' ? value.value : undefined;
  if (value.type !== 'JSXExpressionContainer') return undefined;
  const e = value.expression;
  if (e.type === 'Literal') return typeof e.value === 'string' ? e.value : undefined;
  if (e.type === 'TemplateLiteral' && e.expressions.length === 0) return e.quasis[0]?.value.cooked ?? undefined;
  return undefined;
}

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: { description: 'ax- preset classes belong inside src/composites/, and only they are allowed there.' },
    schema: [],
    messages: {
      presetOnly:
        'Composites use only the restricted preset: ax- token classes (ax-gap-md, ax-text-meta, ax-bg-surface). "{{token}}" is not one.',
      compositesOnly:
        'ax- classes belong to the design system: only composites in src/composites/ use the restricted preset. Found "{{token}}". Use a @project-ax/ui component, or move this markup into a composite and wrap it in CustomSection.',
      rawColor:
        'Composites take colours from tokens: use currentColor with an ax- text colour class, or none, instead of "{{value}}".',
      noStyleElement: 'A <style> element bypasses the restricted preset. Style a composite with ax- classes.',
      noCva:
        "Build a composite's class lists with a literal map and cn/cx, not cva: lint can't tell cva's variant names from classes.",
    },
  },
  create(context) {
    const inComposites = isCompositesFile(context.filename ?? '');
    const seenBindings = new Set();

    function checkString(node, text) {
      for (const token of text.split(/\s+/)) {
        if (!token) continue;
        const isPreset = utilityOf(token).startsWith('ax-');
        if (inComposites && !isPreset) context.report({ node, messageId: 'presetOnly', data: { token } });
        else if (!inComposites && isPreset) context.report({ node, messageId: 'compositesOnly', data: { token } });
      }
    }

    function resolveConst(node) {
      let scope = context.sourceCode.getScope(node);
      while (scope) {
        const variable = scope.set.get(node.name);
        if (variable) {
          if (seenBindings.has(variable)) return undefined;
          seenBindings.add(variable);
          const def = variable.defs[0];
          if (def?.type === 'Variable' && def.parent?.kind === 'const' && def.node.id.type === 'Identifier') {
            return def.node.init ?? undefined;
          }
          return undefined;
        }
        scope = scope.upper;
      }
      return undefined;
    }

    function visit(node) {
      if (!node) return;
      switch (node.type) {
        case 'Literal':
          if (typeof node.value === 'string') checkString(node, node.value);
          break;
        case 'TemplateLiteral':
          for (const q of node.quasis) checkString(q, q.value.cooked ?? q.value.raw);
          node.expressions.forEach(visit);
          break;
        case 'ArrayExpression':
          node.elements.forEach(visit);
          break;
        case 'ConditionalExpression':
          visit(node.consequent);
          visit(node.alternate);
          break;
        case 'LogicalExpression':
          // `a && b`: `a` is a condition, not a class. `||` and `??` can yield either side.
          if (node.operator !== '&&') visit(node.left);
          visit(node.right);
          break;
        case 'BinaryExpression':
          if (node.operator === '+') {
            visit(node.left);
            visit(node.right);
          }
          break;
        case 'JSXExpressionContainer':
          visit(node.expression);
          break;
        case 'ObjectExpression':
          for (const p of node.properties) {
            if (p.type !== 'Property') continue;
            // An identifier key is a name, not a reference; only string-literal keys are classes.
            if (p.key.type === 'Literal') visit(p.key);
            visit(p.value);
          }
          break;
        case 'TSAsExpression':
        case 'TSSatisfiesExpression':
        case 'TSNonNullExpression':
          visit(node.expression);
          break;
        case 'MemberExpression':
          visit(node.object);
          break;
        case 'Identifier':
          visit(resolveConst(node));
          break;
        default:
          break;
      }
    }

    return {
      JSXAttribute(node) {
        if (node.name.type !== 'JSXIdentifier') return;
        const name = node.name.name;
        if (name === 'className' || name === 'class') visit(node.value);
        if (inComposites && COLOR_ATTRS.has(name)) {
          const value = staticString(node.value);
          if (value !== undefined && !ALLOWED_COLOR.test(value.trim()) && !value.trim().startsWith('url(')) {
            context.report({ node, messageId: 'rawColor', data: { value } });
          }
        }
      },
      JSXOpeningElement(node) {
        if (inComposites && node.name.type === 'JSXIdentifier' && node.name.name === 'style') {
          context.report({ node, messageId: 'noStyleElement' });
        }
      },
      CallExpression(node) {
        if (node.callee.type !== 'Identifier') return;
        if (CLASS_HELPERS.has(node.callee.name)) {
          node.arguments.forEach((a) => visit(a.type === 'SpreadElement' ? a.argument : a));
        } else if (inComposites && node.callee.name === 'cva') {
          context.report({ node, messageId: 'noCva' });
        }
      },
    };
  },
};
