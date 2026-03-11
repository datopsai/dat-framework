// ============================================================================
// DAT Demo - Console Output Utilities
// ============================================================================

const COLORS = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  white: '\x1b[37m',
  bgRed: '\x1b[41m',
  bgGreen: '\x1b[42m',
  bgBlue: '\x1b[44m',
  bgMagenta: '\x1b[45m',
  bgCyan: '\x1b[46m',
};

const C = COLORS;

export function banner(title: string, subtitle?: string): void {
  const width = 60;
  const topBot = C.cyan + '\u2554' + '\u2550'.repeat(width) + '\u2557' + C.reset;
  const empty = C.cyan + '\u2551' + ' '.repeat(width) + '\u2551' + C.reset;
  const bot = C.cyan + '\u255A' + '\u2550'.repeat(width) + '\u255D' + C.reset;

  const titlePad = Math.max(0, Math.floor((width - title.length) / 2));
  const titleLine = C.cyan + '\u2551' + ' '.repeat(titlePad) + C.bold + C.white + title + C.reset + ' '.repeat(Math.max(0, width - titlePad - title.length)) + C.cyan + '\u2551' + C.reset;

  console.log('');
  console.log(topBot);
  console.log(empty);
  console.log(titleLine);
  if (subtitle) {
    const subPad = Math.max(0, Math.floor((width - subtitle.length) / 2));
    const subLine = C.cyan + '\u2551' + ' '.repeat(subPad) + C.dim + subtitle + C.reset + ' '.repeat(Math.max(0, width - subPad - subtitle.length)) + C.cyan + '\u2551' + C.reset;
    console.log(subLine);
  }
  console.log(empty);
  console.log(bot);
  console.log('');
}

export function step(num: number, total: number, description: string): void {
  console.log('');
  console.log(`${C.bold}${C.cyan}[${num}/${total}]${C.reset} ${C.bold}${description}${C.reset}`);
}

export function success(msg: string): void {
  console.log(`  ${C.green}\u2713${C.reset} ${msg}`);
}

export function fail(msg: string): void {
  console.log(`  ${C.red}\u2717${C.reset} ${C.red}${msg}${C.reset}`);
}

export function info(msg: string): void {
  console.log(`  ${C.dim}${msg}${C.reset}`);
}

export function warn(msg: string): void {
  console.log(`  ${C.yellow}\u26A0${C.reset} ${C.yellow}${msg}${C.reset}`);
}

export function detail(label: string, value: string): void {
  console.log(`  ${C.dim}${label}:${C.reset} ${C.white}${value}${C.reset}`);
}

export function allowed(action: string, timeMs: number): void {
  console.log(`  ${C.bgGreen}${C.bold} AUTHORIZED ${C.reset} ${C.green}${action}${C.reset} ${C.dim}\u2014 ${timeMs}ms${C.reset}`);
}

export function blocked(action: string, reason: string): void {
  console.log(`  ${C.bgRed}${C.bold} BLOCKED ${C.reset} ${C.red}${action}${C.reset}`);
  console.log(`  ${C.dim}Reason: "${reason}"${C.reset}`);
}

export function separator(): void {
  console.log(C.dim + '\u2500'.repeat(62) + C.reset);
}

export function table(rows: Array<[string, string]>): void {
  const maxLabel = Math.max(...rows.map(r => r[0].length));
  console.log(`  ${C.cyan}\u250C${ '\u2500'.repeat(maxLabel + 22)}\u2510${C.reset}`);
  for (const [label, value] of rows) {
    const padded = label.padEnd(maxLabel);
    console.log(`  ${C.cyan}\u2502${C.reset} ${C.dim}${padded}${C.reset}  ${C.bold}${value}${C.reset}${' '.repeat(Math.max(0, 18 - value.length))} ${C.cyan}\u2502${C.reset}`);
  }
  console.log(`  ${C.cyan}\u2514${'\u2500'.repeat(maxLabel + 22)}\u2518${C.reset}`);
}

export function json(obj: unknown): void {
  const str = JSON.stringify(obj, null, 2);
  // Simple syntax coloring
  const colored = str
    .replace(/"([^"]+)":/g, `${C.cyan}"$1"${C.reset}:`)
    .replace(/: "([^"]+)"/g, `: ${C.green}"$1"${C.reset}`)
    .replace(/: (\d+)/g, `: ${C.yellow}$1${C.reset}`)
    .replace(/: (true|false)/g, `: ${C.magenta}$1${C.reset}`);
  console.log(colored.split('\n').map(l => '  ' + l).join('\n'));
}

export function actionResult(name: string, risk: string, isAllowed: boolean, timeMs: number, reason?: string): void {
  const riskColor = risk === 'low' ? C.green : risk === 'medium' ? C.yellow : risk === 'high' ? C.red : C.bgRed + C.white;
  console.log(`  Action: ${C.bold}${name}${C.reset} (risk: ${riskColor}${risk}${C.reset})`);
  if (isAllowed) {
    allowed(name, timeMs);
  } else {
    blocked(name, reason || 'Unauthorized');
  }
}

export async function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** Simple HTTP helper using native fetch */
export async function http<T = any>(
  method: string,
  url: string,
  body?: unknown,
  headers?: Record<string, string>
): Promise<{ status: number; data: T; timeMs: number }> {
  const start = Date.now();
  const opts: RequestInit = {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
  };
  if (body) {
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(url, opts);
  const data = await res.json() as T;
  return { status: res.status, data, timeMs: Date.now() - start };
}
