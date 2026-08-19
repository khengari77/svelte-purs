#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const TEMPLATE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "template");

const USAGE = `Usage:
  npm create svelte-purs@latest [name] [--source <npm|git|file spec>] [--force]

Examples:
  npm create svelte-purs@latest my-app
  npm create svelte-purs@latest my-app --source github:you/svelte-purs

Options:
  --source <spec>   The dependency spec written for "svelte-purs" in the
                    generated package.json. Defaults to "^0.1.0" (npm).
                    Before the package is published, point it at the repo:
                    --source github:khengari77/svelte-purs
  --force           Overwrite a non-empty target directory.
  --help            Show this message.`;

function parseArgs(argv) {
  const args = { name: null, source: "^0.1.0", force: false, help: false };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      args.help = true;
    } else if (arg === "--force") {
      args.force = true;
    } else if (arg === "--source") {
      const value = argv[++i];
      if (value === undefined) {
        throw new Error("--source requires a value, e.g. --source github:khengari77/svelte-purs");
      }
      args.source = value;
    } else if (arg.startsWith("--source=")) {
      args.source = arg.slice("--source=".length);
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}\n\n${USAGE}`);
    } else {
      positional.push(arg);
    }
  }
  args.name = positional[0];
  return args;
}

function toPackageName(name) {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._/-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!cleaned) {
    throw new Error(`"${name}" is not a valid project name. Use letters, numbers, dashes or underscores.`);
  }
  return cleaned;
}

async function promptName() {
  if (!process.stdin.isTTY) {
    throw new Error(`No project name given.\n\n${USAGE}`);
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question("Project name: ", (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

function walk(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walk(full));
    } else {
      files.push(full);
    }
  }
  return files;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }

  const name = args.name ? toPackageName(args.name) : null;
  const projectName = name ?? (await promptName());

  const target = path.resolve(process.cwd(), projectName);
  if (fs.existsSync(target) && fs.readdirSync(target).length > 0 && !args.force) {
    throw new Error(
      `${target} already exists and is not empty. Re-run with --force to overwrite it.`,
    );
  }

  fs.mkdirSync(target, { recursive: true });

  const tokens = {
    "{{name}}": projectName,
    "{{sveltePursSpec}}": args.source,
  };

  let count = 0;
  for (const file of walk(TEMPLATE_DIR)) {
    const rel = path.relative(TEMPLATE_DIR, file);
    const out = path.join(target, rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    let content = fs.readFileSync(file, "utf8");
    for (const [token, value] of Object.entries(tokens)) {
      content = content.split(token).join(value);
    }
    fs.writeFileSync(out, content);
    count++;
  }

  console.log(`\n  Created a Svelte + PureScript project in ./${projectName}`);
  console.log(`\n  Next steps:`);
  console.log(`    cd ${projectName}`);
  console.log(`    npm install`);
  console.log(`    npm run dev`);
  console.log(`\n  svelte-purs is referenced as "${args.source}".`);
  if (args.source === "^0.1.0") {
    console.log(`  Before svelte-purs is on npm, use --source github:khengari77/svelte-purs instead.`);
  }
  console.log(`\n  Tip: give every reactive var a type, e.g. count :: ReactiveVar Int.\n`);
}

try {
  await main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}
