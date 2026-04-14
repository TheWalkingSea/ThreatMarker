# CLAUDE.md — ThreatMarker Project Instructions

## What This Project Is

ThreatMarker is a JavaScript deobfuscator built on taint analysis and AST reconstruction. It parses obfuscated JS via Babel, evaluates it through a custom interpreter that tracks which values are statically determinable ("untainted") vs runtime-dependent ("tainted"), and outputs a simplified AST converted back to readable JavaScript.

The companion research paper is at `Research Paper.pdf`. The deep algorithm reference is at `AGENT.md`.

## Quick Start

```bash
npm install                     # Install dependencies
npx jest --forceExit            # Run all tests (~217 tests)
npx jest --testNamePattern="IfStatement" --forceExit  # Run specific test group
npm run trace                   # Run deobfuscator on ./data/input/index.js
```

**Note:** The full test suite may OOM on default Node heap. Use `NODE_OPTIONS=--max-old-space-size=8192` if needed. Running test groups individually avoids this.

## Architecture Overview

Read `AGENT.md` for the full algorithm walkthrough. Summary:

- **`d.ts`** — Global `TaintedLiteral` interface (the core data type)
- **`lib/TaintInterpreter.ts`** — The interpreter (~3,740 lines). All `eval()` logic lives here.
- **`lib/Environment.ts`** — Scope chain with taint propagation flags
- **`lib/ExecutionContext.ts`** — Callstack frame pairing an Environment with metadata
- **`utils/to_value.ts`** — `get_repr()`, `Value()`, `mergeConditionalBranchWrites()`
- **`deobfuscator.ts`** — CLI entry point

## Testing

Tests are in `__tests__/deobfuscator.test.ts`. Each test:
1. Reads `test_data/input/<Category>/<test>.js` (input program)
2. Reads `test_data/output/<Category>/<test>.js` (expected output)
3. Runs the deobfuscator on the input
4. Compares generated code to expected output

**To add a test:** Create both `test_data/input/<Category>/<name>.js` and `test_data/output/<Category>/<name>.js`, then add a `test()` call in the test file.

**Test categories:** IfStatement, ConditionalExpression, WhileStatement, DoWhileStatement, ForStatement, ForOfStatement, ForInStatement, FunctionDeclaration, FunctionExpression, ArrowFunctionExpression, CallExpression, BreakStatement, ContinueStatement, ReturnStatement, SwitchStatement, TryStatement, MemberExpression, ObjectExpression, ArrayExpression, NewExpression, ThisExpression, TemplateLiteral, and top-level expression tests.

## Development Conventions

- **TypeScript** with ts-jest for testing and tsx for running. No build step.
- **Only `var` declarations** are supported. `let`/`const` throw NotImplementedException.
- **No async/generators/rest params** — these throw on encounter.
- The interpreter is a single large `eval()` method with `if (t.isXxx(node))` checks. New node types follow the same pattern (see `AGENT.md` Pattern 1).
- Test with `npx jest --testNamePattern="<pattern>" --forceExit` during development.

## Key Concepts to Know Before Editing

1. **TaintedLiteral** can have `value`, `node`, or both. `get_repr()` prefers `node`.
2. **`return_stmt_flag`** controls whether `append_ast()` pushes to `this.ast` (false) or returns the node (true). `eval_as_stmt()` wraps this pattern.
3. **Tainted control flow** creates isolated environments with `taint_parent_writes = true`. Variables written to parent scopes are automatically tainted.
4. **Tainted loops** use an idempotency loop — re-run the body until the output AST stabilizes.
5. **Functions** are processed in two phases: (A) simplification in isolation for the output AST, (B) a runner closure for actual execution during analysis.
6. **Break/continue/return** in tainted environments don't actually jump — they emit the statement and taint the target scope.

## Common Pitfalls

- **Callstack leaks:** Every `this.callstack.push()` must have a matching `safe_pop_context()` on all code paths, including break/error paths.
- **Idempotency loops:** Must pop context before the convergence check (otherwise context leaks on break). WhileStatement/DoWhileStatement/ForStatement do this correctly; ForOfStatement/ForInStatement have a known bug.
- **AST mutation:** Never modify input AST nodes. Always create new nodes for the output.
- **`capture_parent_writes` requires `taint_parent_writes`:** The Environment constructor enforces this invariant.

## Branch Policy

- `main` is the stable branch.
- Feature work and audits go on topic branches (e.g., `audit/paper-conformance`).
- The research paper (`Research Paper.pdf`) is the ground-truth specification for algorithm behavior.
