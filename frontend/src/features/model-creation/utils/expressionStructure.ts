export interface ExpressionNode {
  kind: 'number' | 'symbol' | 'unary' | 'binary' | 'call' | 'list';
  text: string;
  name?: string;
  operator?: string;
  value?: number;
  children: ExpressionNode[];
}

interface Token { text: string; start: number; end: number }
const precedence: Record<string, number> = { '==': 5, '!=': 5, '<=': 5, '>=': 5, '<': 5, '>': 5, '+': 10, '-': 10, '*': 20, '/': 20, '^': 30, '**': 30 };

// Parse the mathematical structure only. Compilation and symbol validation stay
// with the authoritative compiler; unknown syntax must never silently imply LP.
export function parseExpressionStructure(source: string): ExpressionNode | undefined {
  const tokens: Token[] = [];
  let offset = 0;
  while (offset < source.length) {
    if (/\s/.test(source[offset])) { offset += 1; continue; }
    const start = offset;
    const match = /^(?:\d*\.\d+|\d+\.?\d*)(?:[eE][+-]?\d+)?|^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*|^(?:\*\*|==|!=|<=|>=|[+\-*/^<>()\[\],])/.exec(source.slice(offset));
    if (!match) return undefined;
    offset += match[0].length;
    if (/^[A-Za-z_]/.test(match[0]) && source[offset] === '[') {
      let depth = 0;
      let quote = '';
      do {
        const character = source[offset++];
        if (quote) { if (character === quote && source[offset - 2] !== '\\') quote = ''; }
        else if (character === '"' || character === "'") quote = character;
        else if (character === '[') depth += 1;
        else if (character === ']') depth -= 1;
      } while (offset < source.length && (depth || quote));
      if (depth || quote) return undefined;
    }
    tokens.push({ text: source.slice(start, offset), start, end: offset });
  }
  let cursor = 0;
  const peek = () => tokens[cursor]?.text;
  const make = (kind: ExpressionNode['kind'], start: number, children: ExpressionNode[], extra: Partial<ExpressionNode> = {}): ExpressionNode => ({ kind, text: source.slice(start, tokens[cursor - 1]?.end), children, ...extra });
  const parse = (minimum = 0): ExpressionNode => {
    const token = tokens[cursor++];
    if (!token) throw new Error('Incomplete expression');
    let node: ExpressionNode;
    if (token.text === '+' || token.text === '-') {
      node = make('unary', token.start, [parse(25)], { operator: token.text });
    } else if (token.text === '(' || token.text === '[') {
      const close = token.text === '(' ? ')' : ']';
      const children = [parse()];
      while (peek() === ',') { cursor += 1; children.push(parse()); }
      if (peek() !== close) throw new Error('Unclosed expression');
      cursor += 1;
      node = children.length === 1 && token.text === '(' ? children[0] : make('list', token.start, children);
    } else if (/^(?:\d|\.\d)/.test(token.text)) {
      node = make('number', token.start, [], { value: Number(token.text) });
    } else if (/^[A-Za-z_]/.test(token.text)) {
      const name = token.text.split('[')[0];
      if (peek() !== '(') node = make('symbol', token.start, [], { name });
      else {
        cursor += 1;
        const children: ExpressionNode[] = [];
        if (peek() !== ')') children.push(parse());
        while (peek() === ',') { cursor += 1; children.push(parse()); }
        if (peek() === 'for') {
          // Generator axes are parameters/sets, not extra decision variables.
          let depth = 0;
          while (cursor < tokens.length && (peek() !== ')' || depth > 0)) {
            if (peek() === '(' || peek() === '[') depth += 1;
            else if (peek() === ')' || peek() === ']') depth -= 1;
            cursor += 1;
          }
        }
        if (peek() !== ')') throw new Error('Unclosed function');
        cursor += 1;
        node = make('call', token.start, children, { name });
      }
    } else throw new Error('Unexpected expression');
    while (peek() in precedence && precedence[peek()] >= minimum) {
      const operator = tokens[cursor++].text;
      const right = parse(precedence[operator] + (operator === '^' || operator === '**' ? 0 : 1));
      node = make('binary', token.start, [node, right], { operator });
    }
    return node;
  };
  try { const root = parse(); return cursor === tokens.length ? root : undefined; }
  catch { return undefined; }
}

export function expressionNumber(node: ExpressionNode): number | undefined {
  if (node.kind === 'number') return node.value;
  if (node.kind === 'unary') {
    const value = expressionNumber(node.children[0]);
    return value === undefined ? undefined : node.operator === '-' ? -value : value;
  }
  return undefined;
}

export function expressionDegree(node: ExpressionNode, variables: Set<string>): number {
  if (node.kind === 'number') return 0;
  if (node.kind === 'symbol') return variables.has(node.name || '') ? 1 : 0;
  const degrees = node.children.map(child => expressionDegree(child, variables));
  if (node.kind === 'binary') {
    const [left, right] = degrees;
    if (node.operator === '*') return left + right;
    if (node.operator === '/') return right > 0 ? Infinity : left;
    if (node.operator === '^' || node.operator === '**') {
      const exponent = expressionNumber(node.children[1]);
      if (left === 0 && right === 0) return 0;
      if (right > 0 || exponent === undefined || exponent < 0 || !Number.isInteger(exponent)) return Infinity;
      return exponent === 0 ? 0 : left * exponent;
    }
    return Math.max(...degrees, 0);
  }
  const degree = Math.max(...degrees, 0);
  if (node.kind === 'call' && !['sum', 'delta'].includes(node.name || '')) {
    if (degree === 0) return 0;
    if (['piecewise', 'piecewise_2d'].includes(node.name || '') && degree <= 1) return 1;
    return Infinity;
  }
  return degree;
}

export function expressionVariables(node: ExpressionNode, variables: Set<string>): string[] {
  return [...new Set([
    ...(node.kind === 'symbol' && variables.has(node.name || '') ? [node.text] : []),
    ...node.children.flatMap(child => expressionVariables(child, variables)),
  ])];
}
