// Joins src/ into the one file people install.
//
//   pnpm build      writes claude-chat-tidy.user.js
//   buildScript()   returns its text (the mock server calls it, so the tests and
//                   `pnpm dev` run what's in src/ now)

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { rollup } from 'rollup';

const at = path => fileURLToPath(new URL(path, import.meta.url));

async function main() {
  const text = await buildScript();
  await writeFile(at('claude-chat-tidy.user.js'), text);
  console.log(`claude-chat-tidy.user.js: ${text.split('\n').length - 1} lines`);
}

export async function buildScript() {
  const bundle = await rollup({ input: at('src/main.js'), plugins: [cssAsText], onLog });
  const { output } = await bundle.generate({ format: 'iife', banner: await readFile(at('src/header.txt'), 'utf8') });
  return output[0].code;
}

// `import css from './styles.css'` gives the styles as a string.
const cssAsText = {
  name: 'css-as-text',
  transform(code, id) {
    if (!id.endsWith('.css')) return null;
    return { code: `export default \`\n${code.replace(/[\\`$]/g, '\\$&')}\`;`, map: { mappings: '' } };
  },
};

// The files import each other in circles, which is fine as long as none of them
// calls into another while loading. Anything else Rollup warns about is a mistake.
function onLog(level, log) {
  if (log.code === 'CIRCULAR_DEPENDENCY') return;
  throw new Error(log.message);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
