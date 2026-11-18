// Small helpers shared by the scripts: shell quoting, running commands, and asking in the terminal.
import { spawn } from 'node:child_process';
import readline from 'node:readline/promises';
import { Writable } from 'node:stream';

/** Single-quotes `value` for /bin/sh. */
export const shQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * Runs a command. Its stderr goes to the terminal; stdout is returned, or shown live with `live`.
 * `input` is written to its stdin. Rejects on a non-zero exit or a missing binary.
 */
export function run(cmd: string, args: string[], opts: { input?: string; live?: boolean } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: [opts.input === undefined ? 'inherit' : 'pipe', opts.live ? 'inherit' : 'pipe', 'inherit'] });
    let out = '';
    child.stdout?.setEncoding('utf8').on('data', chunk => { out += chunk; });
    child.on('error', reject);
    child.on('exit', code => (code === 0 ? resolve(out) : reject(new Error(`${cmd} exited ${code}`))));
    if (opts.input !== undefined) child.stdin!.end(opts.input);
  });
}

/** Like `run`, but quiet: stderr is kept and put in the error, for commands whose failure is an answer. */
export function probe(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { out += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { err += chunk; });
    child.on('error', reject);
    child.on('exit', code => (code === 0 ? resolve(out) : reject(new Error(err.trim() || `${cmd} exited ${code}`))));
  });
}

/** Asks one question in the terminal. With `hidden`, what's typed isn't echoed (for tokens). */
export async function ask(question: string, { hidden = false } = {}): Promise<string> {
  let muted = false;
  const output = new Writable({
    write(chunk, encoding, done) {
      if (!muted) process.stdout.write(chunk, encoding);
      done();
    },
  });
  const rl = readline.createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY });
  // End of input (Ctrl-D, or no terminal) counts as an empty answer instead of waiting forever.
  const ended = new Promise<string>(resolve => rl.once('close', () => resolve('')));
  const answer = (prompt: string) => Promise.race([rl.question(prompt), ended]).then(text => text.trim());
  try {
    if (!hidden) return await answer(question);
    process.stdout.write(question);
    muted = true;
    const reply = await answer('');
    muted = false;
    process.stdout.write('\n');
    return reply;
  } finally {
    rl.close();
  }
}
