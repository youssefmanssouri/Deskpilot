/**
 * Tiny arithmetic parser for the quick launcher. Pure, and never evaluates code.
 *
 * Supports + - * / (also × ÷), ^, parentheses, decimals and %. As on a pocket calculator,
 * "200 + 10%" adds ten percent of 200; elsewhere "10%" is 0.1.
 */

const MAX_EXPRESSION_LENGTH = 100;

interface Value {
  value: number;
  /** The value was written as a plain percentage, e.g. "10%". */
  percent: boolean;
}

class Parser {
  private pos = 0;
  /** True once something was actually calculated, so "2024" or "-5" is not a sum. */
  calculated = false;
  private readonly tokens: string[];

  constructor(tokens: string[]) {
    this.tokens = tokens;
  }

  parse(): number {
    const { value } = this.sum();
    if (this.pos !== this.tokens.length) throw new SyntaxError('trailing input');
    return value;
  }

  private take(...options: string[]): string | null {
    const token = this.tokens[this.pos];
    if (token === undefined || !options.includes(token)) return null;
    this.pos++;
    return token;
  }

  private sum(): Value {
    let left = this.product();
    for (let op = this.take('+', '-'); op; op = this.take('+', '-')) {
      const right = this.product();
      const amount = right.percent ? left.value * right.value : right.value;
      left = this.result(op === '+' ? left.value + amount : left.value - amount);
    }
    return left;
  }

  private product(): Value {
    let left = this.unary();
    for (let op = this.take('*', '/'); op; op = this.take('*', '/')) {
      const right = this.unary().value;
      left = this.result(op === '*' ? left.value * right : left.value / right);
    }
    return left;
  }

  private unary(): Value {
    const sign = this.take('-', '+');
    if (!sign) return this.power();
    const { value, percent } = this.unary();
    return { value: sign === '-' ? -value : value, percent };
  }

  private power(): Value {
    const base = this.atom();
    if (!this.take('^')) return base;
    return this.result(base.value ** this.unary().value);
  }

  private atom(): Value {
    let value: number;
    if (this.take('(')) {
      value = this.sum().value;
      if (!this.take(')')) throw new SyntaxError('missing )');
    } else {
      const token = this.tokens[this.pos++];
      value = Number(token);
      // Also rejects operators, "1.2.3", "." and a missing number.
      if (Number.isNaN(value)) throw new SyntaxError('number expected');
    }
    return this.take('%') ? { value: value / 100, percent: true } : { value, percent: false };
  }

  private result(value: number): Value {
    this.calculated = true;
    return { value, percent: false };
  }
}

/** The result of an arithmetic expression as text, or null when `input` is not one. */
export function calculate(input: string): string | null {
  const text = input.replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-');
  if (text.length > MAX_EXPRESSION_LENGTH || !/\d/.test(text)) return null;
  // Anything that is not a number, operator or space (letters, commas) means "not a sum".
  if (!/^[\d.\-+*/^()%\s]+$/.test(text)) return null;
  const parser = new Parser(text.match(/[\d.]+|[-+*/^()%]/g) ?? []);
  try {
    const value = parser.parse();
    if (!parser.calculated || !Number.isFinite(value)) return null;
    // 12 significant digits hide binary rounding, so 0.1 + 0.2 is 0.3. "+ 0" turns -0 into 0.
    return String(Number(value.toPrecision(12)) + 0);
  } catch {
    return null;
  }
}
