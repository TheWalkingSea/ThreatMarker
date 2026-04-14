import * as parser from '@babel/parser';
import * as t from '@babel/types';
import * as fs from 'node:fs';
import gen from '@babel/generator';
// Handle ESM/CJS default export interop
const generator = (gen as any).default || gen;
import { TaintInterpreter } from './lib/TaintInterpreter';
import { ExecutionContext } from './lib/ExecutionContext';
import { Environment } from './lib/Environment';


const d0 = new Date()

const INPUT: string = process.argv[2] || "./data/input/akamai_script.js"

if (!fs.existsSync(INPUT)) {
    console.error(`File not found: ${INPUT}`);
    console.error('Usage: npx tsx deobfuscator.ts [input-file]');
    process.exit(1);
}

const data = fs.readFileSync(INPUT, 'utf8');

const ast = parser.parse(data);


let globalCtx = new ExecutionContext(
    this,
    new Environment()
)
let ti = new TaintInterpreter(globalCtx)

console.error(`deobfuscating ${INPUT} (${data.split('\n').length} lines)...`)

ti.eval(ast.program, globalCtx)

console.error('converting to ast...')
// @ts-ignore
const output = generator(t.program(ti.ast), {
    comments: false
});

const OUTPUT: string = "./data/output/index.js"
fs.writeFileSync(OUTPUT, output.code);

// @ts-ignore
console.log(`Executed in ${Math.abs(new Date() - d0)}ms (${data.split('\n').length} -> ${output.code.split('\n').length} lines)`)
console.log(`Output written to ${OUTPUT}`)