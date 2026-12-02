import { isCompositesFile } from '../lib/composites.js';

const CLASS_HELPERS = new Set(['cn', 'clsx', 'cx']);
const COLOR_ATTRS = new Set(['fill', 'stroke', 'color', 'stopColor', 'floodColor', 'lightingColor']);
const ALLOWED_COLOR = /^(none|currentcolor|transparent|inherit)$/i;
const SEEN = Symbol('seen');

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
      unreadableClass:
        "Lint can't read this class value. Composites build class lists from literals in this file (a const map plus cn/cx), so lint can check them: take a typed prop such as tone and map it here.",
      noCva:
        "Build a composite's class lists with a literal map and cn/cx, not cva: lint can't tell cva's variant names from classes.",
    },
  },
  create(context) {
    const inComposites = isCompositesFile(context.filename ?? '');
    const seenBindings = new Set();
    // A cn/clsx call is walked from its CallExpression and again from the class value that holds it.
    const reported = new Set();

    function report(node, messageId, data) {
      const key = `${node.range[0]}:${node.range[1]}:${messageId}:${data?.token ?? ''}`;
      if (reported.has(key)) return;
      reported.add(key);
      context.report({ node, messageId, ...(data ? { data } : {}) });
    }

    function checkString(node, text) {
      for (const token of text.split(/\s+/)) {
        if (!token) continue;
        const isPreset = utilityOf(token).startsWith('ax-');
        if (inComposites && !isPreset) report(node, 'presetOnly', { token });
        else if (!inComposites && isPreset) report(node, 'compositesOnly', { token });
      }
    }

    /** A same-file `const`'s initializer; SEEN when it was already walked; undefined when lint can't read it. */
    function resolveConst(node) {
      let scope = context.sourceCode.getScope(node);
      while (scope) {
        const variable = scope.set.get(node.name);
        if (variable) {
          if (seenBindings.has(variable)) return SEEN;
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

    // Inside a composite every class-position leaf must be one lint can read, or it could carry any class.
    function unreadable(node, strict) {
      if (strict) report(node, 'unreadableClass');
    }

    /**
     * Walks a value in class position. `strict`: report leaves lint can't read (composites only).
     * `map`: an object here is a lookup map (its values are classes) rather than a cn/clsx object
     * (its keys are classes and its values are conditions).
     */
    function visit(node, strict, map = false) {
      if (!node) return;
      switch (node.type) {
        case 'Literal':
          if (typeof node.value === 'string') checkString(node, node.value);
          else if (node.value !== null && typeof node.value !== 'boolean') unreadable(node, strict);
          break;
        case 'TemplateLiteral':
          for (const q of node.quasis) checkString(q, q.value.cooked ?? q.value.raw);
          for (const e of node.expressions) visit(e, strict);
          break;
        case 'ArrayExpression':
          for (const e of node.elements) visit(e, strict, map);
          break;
        case 'SpreadElement':
          visit(node.argument, strict, map);
          break;
        case 'ConditionalExpression':
          visit(node.consequent, strict, map);
          visit(node.alternate, strict, map);
          break;
        case 'LogicalExpression':
          // `a && b`: `a` is a condition, not a class. `||` and `??` can yield either side.
          if (node.operator !== '&&') visit(node.left, strict, map);
          visit(node.right, strict, map);
          break;
        case 'BinaryExpression':
          if (node.operator === '+') {
            visit(node.left, strict);
            visit(node.right, strict);
          } else unreadable(node, strict);
          break;
        case 'JSXExpressionContainer':
          visit(node.expression, strict);
          break;
        case 'JSXEmptyExpression':
          break;
        case 'ObjectExpression':
          for (const p of node.properties) {
            if (p.type !== 'Property') {
              visit(p, strict, map); // a spread: its members are classes either way
              continue;
            }
            if (map) {
              // A lookup map: an identifier key is a name, not a class; the values are the classes.
              if (p.key.type === 'Literal') visit(p.key, false);
              visit(p.value, strict, map);
            } else {
              // A cn/clsx object: the keys are the classes, the values are conditions.
              if (!p.computed && p.key.type === 'Identifier') checkString(p.key, p.key.name);
              else visit(p.key, strict);
              visit(p.value, false);
            }
          }
          break;
        case 'TSAsExpression':
        case 'TSSatisfiesExpression':
        case 'TSNonNullExpression':
        case 'ChainExpression':
          visit(node.expression, strict, map);
          break;
        case 'MemberExpression':
          // `T[k]`: `k` picks a member; the classes are in `T`.
          visit(node.object, strict, true);
          break;
        case 'Identifier': {
          if (node.name === 'undefined') break;
          const init = resolveConst(node);
          if (init === SEEN) break;
          if (init === undefined) unreadable(node, strict);
          else visit(init, strict, map);
          break;
        }
        case 'CallExpression':
          if (node.callee.type === 'Identifier' && CLASS_HELPERS.has(node.callee.name)) {
            for (const a of node.arguments) visit(a, strict);
          } else unreadable(node, strict);
          break;
        default:
          unreadable(node, strict);
          break;
      }
    }

    return {
      JSXAttribute(node) {
        if (node.name.type !== 'JSXIdentifier') return;
        const name = node.name.name;
        if (name === 'className' || name === 'class') visit(node.value, inComposites);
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
          for (const a of node.arguments) visit(a, inComposites);
        } else if (inComposites && node.callee.name === 'cva') {
          context.report({ node, messageId: 'noCva' });
        }
      },
    };
  },
};
