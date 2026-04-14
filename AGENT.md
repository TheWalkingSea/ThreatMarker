# AGENT.md — ThreatMarker Deep Algorithm Reference

This document captures the complete mental model of ThreatMarker's taint-analysis deobfuscation algorithm. It is written for an AI agent or developer who needs to understand, debug, or extend the system without re-reading 3,700 lines of interpreter code.

---

## 1. What ThreatMarker Does

ThreatMarker takes obfuscated JavaScript, parses it to a Babel AST, walks every node through a **taint-tracking interpreter**, and emits a **new, simplified AST** that preserves only the semantically meaningful parts. The key insight: obfuscators inject dead code, opaque predicates, and convoluted control flow. If the interpreter can prove a value is statically determinable ("untainted"), it constant-folds it. If the value depends on the runtime environment ("tainted"), it keeps the original structure but simplifies what it can around it.

**Pipeline:**
```
JavaScript source
  -> @babel/parser.parse()      -> Babel AST
  -> TaintInterpreter.eval()    -> Simplified AST nodes (this.ast)
  -> @babel/generator()         -> Deobfuscated JavaScript
```

---

## 2. The Core Data Type: TaintedLiteral

Every value flowing through the interpreter is wrapped in a `TaintedLiteral` (defined in `d.ts`):

```typescript
interface TaintedLiteral {
    value?: any,        // The concrete JS value (present when untainted, or both)
    node?: Expression,  // The AST node representation (present when tainted, or both)
    isTainted: Boolean  // Whether this value can be statically determined
}
```

**Critical rules:**
- `isTainted: false, value: 42` — We know this is `42`. Constant-fold it.
- `isTainted: true, node: Identifier("x")` — We don't know `x`'s value at analysis time. Keep the AST node.
- Both `value` AND `node` can coexist. Functions store `value: runner` (the callable closure) and `node: Identifier("funcName")` (the AST representation). Arrays store `value: [...]` (the internal representation with TaintedLiteral elements) but may have `node` set when the array cannot be fully inlined.

**`get_repr(tl)` (utils/to_value.ts:89):** Converts a TaintedLiteral to an AST Expression. Prefers `tl.node` if present, otherwise calls `Value(tl.value)` to create a literal node. This is the bridge between the interpreter's internal state and the output AST.

**`Value(val)` (utils/to_value.ts:61):** Converts a raw JS value to a Babel AST literal node. Handles string, number, boolean, null, undefined, RegExp, Array, BigInt.

---

## 3. Environment — The Virtual Memory

`lib/Environment.ts` implements a parent-linked scope chain, analogous to JavaScript's scope chain but with taint-tracking extensions.

### 3.1 Core Structure
```
Environment {
    record: Map<string, TaintedLiteral>   // Local variable bindings
    parent: Environment | null             // Parent scope (null = global)
}
```

Variable resolution walks up the chain via `_resolve_parent(name)`.

### 3.2 Taint Flags — The Key Innovation

These flags control how the Environment interacts with parent scopes. They are what make taint analysis work for control flow.

| Flag | Default | Purpose | Used By |
|------|---------|---------|---------|
| `taint_parent_writes` | false | Writes to parent-scope variables are auto-tainted | Tainted if/while/for/switch branches |
| `taint_parent_reads` | false | Reads from parent scope return tainted identifiers | Function body simplification (isolation) |
| `ignore_reference_exception` | false | Undefined variables become tainted instead of throwing | Function isolation, tainted loop idempotency |
| `capture_parent_writes` | false | Parent writes go to a shadow map instead of the parent | IfStatement/ConditionalExpression/SwitchStatement branch merging |

### 3.3 How `assign()` Works With Taint Flags

When `taint_parent_writes = true` and a variable is found in a **parent** environment:

1. The actual value is stored locally (so subsequent reads in this block get the right value for simplification)
2. If `capture_parent_writes = true`: the tainted identifier is written to `captured_writes` shadow map
3. Otherwise: the parent's record is directly mutated to mark the variable as tainted

This dual-write pattern is critical: the local copy enables correct simplification within the block, while the parent taint ensures the outer scope knows the variable may have changed.

### 3.4 How `resolve()` Works With Taint Flags

When `taint_parent_reads = true` and a variable is found in a **parent** environment:
- Returns `{ node: Identifier(name), isTainted: true }` instead of the actual value
- This is how function bodies are simplified in isolation — they don't "see" concrete parent values

### 3.5 `is_tainted()` vs `is_tainted_environment(limit?)`

- `is_tainted()`: Checks only this environment's `taint_parent_writes` flag
- `is_tainted_environment(limit?)`: Walks up the parent chain checking if ANY environment has `taint_parent_writes = true`, stopping at `limit`

This distinction matters for break/continue/return, which need to know if they're inside any tainted scope between the current position and their target.

### 3.6 Captured Writes and Branch Merging

For `IfStatement` and `SwitchStatement` with tainted conditions:

1. Each branch gets an environment with `capture_parent_writes = true`
2. Parent writes are captured to a shadow map instead of modifying the parent
3. After both branches execute, `mergeConditionalBranchWrites()` merges the captured writes:
   - Variable written in one branch only: that branch's value is used
   - Variable written in multiple branches: if all untainted with matching values, keep; if any tainted, the merge result is tainted
4. Merged result is applied to the parent environment

### 3.7 Member Property Assignment

`assignMemberProperty()` and `assignNestedMemberProperty()` handle `obj[key] = value` patterns. They navigate the property path, checking taint at each level. If `taint_parent_writes` is active and the object lives in a parent scope, the property is tainted and the root object gets a node set to prevent incorrect inlining.

---

## 4. ExecutionContext — The Callstack Frame

`lib/ExecutionContext.ts` — Each entry on the interpreter's callstack:

```typescript
class ExecutionContext {
    thisValue: any          // The `this` binding for this scope
    environment: Environment // The scope's variable bindings
    type: string            // What created this context (e.g., "WhileStatement", "FunctionExpression")
    name: string            // Label name (for LabeledStatement/break/continue targeting)
}
```

The `type` field is checked by break/continue/return handlers to find their target context. The `name` field enables labeled break/continue.

---

## 5. TaintInterpreter — The Execution Engine

`lib/TaintInterpreter.ts` (~3,740 lines) — The core of the deobfuscator.

### 5.1 State

```typescript
class TaintInterpreter {
    callstack: ExecutionContext[]   // The execution context stack
    ast: t.Node[]                  // The OUTPUT AST being built
    return_stmt_flag: Boolean      // Controls append_ast behavior
    returnValue: TaintedLiteral    // Stores function return values
    flags: {
        continue_target: ExecutionContext | null  // Which loop a continue targets
    }
}
```

### 5.2 The `return_stmt_flag` Mechanism

This is the most subtle piece of the interpreter. It controls whether `append_ast()` adds a node to the output AST array or returns it to the caller.

- **`return_stmt_flag = false` (default):** `append_ast(node)` pushes to `this.ast`. Used at the top level.
- **`return_stmt_flag = true`:** `append_ast(node)` returns the node instead. Used when the caller needs to collect the simplified AST node to embed inside a larger structure (BlockStatement, IfStatement branches, loop bodies, function bodies).

`eval_as_stmt(node, ctx)` is a convenience wrapper that temporarily sets the flag to true, evaluates, and restores it. This is used everywhere that needs to capture the simplified output of a sub-tree.

### 5.3 Node Evaluation — The Complete Map

The `eval()` method handles each AST node type. Here's every supported node and what it does:

#### Expressions (return a TaintedLiteral)

| Node Type | Lines | Behavior |
|-----------|-------|----------|
| **Literals** (String, Number, Boolean, Null, RegExp, BigInt) | ~276-380 | Return `{ value: X, isTainted: false }` |
| **TemplateLiteral** | ~308-372 | Evaluate expressions; if any tainted, build simplified template merging untainted parts into quasi strings; if all untainted, compute full string |
| **Identifier** | ~459-483 | Resolve via `ctx.environment.resolve()`. `undefined` is special-cased. Unknown globals become tainted. |
| **BinaryExpression** | ~494-590 | If either operand tainted, return tainted node. Otherwise compute result. All JS binary operators supported. |
| **LogicalExpression** | ~599-697 | Short-circuit evaluation: if left is untainted and determines result, skip right. Otherwise evaluate both. |
| **UnaryExpression** | ~748-797 | If operand tainted, return tainted. Otherwise compute. Handles void, typeof, !, +, -, ~. |
| **UpdateExpression** | ~808-936 | `++`/`--` on identifiers and member expressions. Handles prefix vs postfix return values correctly. |
| **ConditionalExpression** | ~949-998 | Ternary `a ? b : c`. Tainted test: evaluate both with captured writes, merge. Untainted: evaluate only the taken branch. |
| **SequenceExpression** | ~711-733 | Evaluate all; return last value's taint status. The node is always a SequenceExpression wrapping all simplified sub-expressions. |
| **AssignmentExpression** | ~1173-1498 | Complex. Handles Identifier and MemberExpression left-hand sides. Supports all compound operators (`+=`, `-=`, etc.). Five cases for MemberExpression based on taint combinations. |
| **MemberExpression** | ~2961-3082 | Computed and non-computed. Resolves to value from the object's internal TaintedLiteral map. Handles `UNCERTAIN_KEYS_SYMBOL` for tainted computed keys. |
| **OptionalMemberExpression** | ~3092-3214 | Same as MemberExpression but short-circuits on null/undefined objects. |
| **CallExpression** | ~1766-1882 | Evaluates callee; if tainted, returns tainted call. If untainted, calls the runner function. Handles `.apply()`, `.call()`, `.bind()` specially. Returns value wrapped in SequenceExpression if untainted. |
| **NewExpression** | ~1891-1945 | Creates new object, calls constructor runner with it as `this`. Follows JS semantics: if constructor returns an object, use it; otherwise use the new instance. |
| **ArrayExpression** | ~2934-2951 | Evaluates all elements, stores as `value: TaintedLiteral[]`. Currently never sets `isTainted: true` on the array itself. |
| **ObjectExpression** | ~3221-3493 | Evaluates properties and methods. Handles computed keys, shorthand, getters/setters. Tainted computed keys wipe the object and set `UNCERTAIN_KEYS_SYMBOL`. |
| **ThisExpression** | ~3720-3739 | Searches callstack for a set `thisValue`. If none found, returns tainted. |
| **FunctionExpression** | ~1652-1753 | Creates runner closure + simplified body (same dual-phase as FunctionDeclaration). |

#### Statements (call `append_ast()` or manage control flow)

| Node Type | Lines | Behavior |
|-----------|-------|----------|
| **Program** | ~224-236 | Hoists all `var` declarations, then evaluates each body statement. |
| **ExpressionStatement** | ~253-259 | Evaluates expression, wraps in ExpressionStatement, appends to AST. |
| **VariableDeclaration** | ~389-402 | Evaluates each declarator, appends as VariableDeclaration. Only `var` is supported. |
| **VariableDeclarator** | ~415-447 | Evaluates init if present. Tainted init: store tainted in env. Untainted: store value. With hoisting, the variable is already declared. |
| **BlockStatement** | ~1125-1164 | Evaluates each statement. If the context gets popped (by break/return), stops early. Catches errors for TryStatement. |
| **IfStatement** | ~1008-1115 | **Tainted test:** Both branches in captured-write environments, merged. **Untainted:** Only the taken branch. Handles `else if` chains. |
| **WhileStatement** | ~2303-2394 | **Untainted:** Unrolls iterations. **Tainted:** Idempotency loop until AST stabilizes. |
| **DoWhileStatement** | ~2402-2491 | Same as While but body executes at least once before test. |
| **ForStatement** | ~2500-2667 | Untainted: unrolls with init/update. Tainted: idempotency loop with init/test/update. |
| **ForOfStatement** | ~2678-2798 | Untainted: iterates values. Tainted: idempotency loop with tainted loop variable. |
| **ForInStatement** | ~2808-2924 | Same pattern as ForOf but iterates `Object.keys()`. |
| **FunctionDeclaration** | ~1519-1636 | Dual-phase: (1) Runner closure for execution. (2) Isolated simplification for AST output. |
| **ReturnStatement** | ~1952-2000 | Untainted env: pops callstack to function. Tainted env: pops to tainted boundary, taints function env. |
| **BreakStatement** | ~2187-2239 | Untainted: pops callstack to target loop/label. Tainted: pops to tainted boundary, taints target, emits break. |
| **ContinueStatement** | ~2241-2294 | Same as Break but sets `flags.continue_target` so the loop knows to re-push context. |
| **LabeledStatement** | ~2119-2148 | Creates named context, evaluates body. |
| **SwitchStatement** | ~3506-3714 | Untainted: finds matching case, executes with fall-through. Tainted: all cases in captured-write environments. |
| **TryStatement** | ~2017-2110 | Try and catch in isolated tainted environments. Finally always executes (uses callstack snapshot). |
| **ThrowStatement** | ~2150-2180 | Untainted env: actually throws. Tainted: emits throw statement. |

---

## 6. The Five Patterns You Must Understand

### Pattern 1: Taint Propagation (Expressions)

Every expression evaluator follows the same shape:
```
1. Evaluate sub-expressions recursively
2. If ANY sub-expression is tainted:
   -> Build a new AST node with simplified sub-expressions
   -> Return { node: newASTNode, isTainted: true }
3. If ALL sub-expressions are untainted:
   -> Compute the concrete result
   -> Return { value: result, isTainted: false }
```

### Pattern 2: Untainted Control Flow Elimination

When a condition is untainted, only the executed path survives:
- `if (true) { A } else { B }` -> Only `A` is in the output
- `while (untainted && truthy) { ... }` -> Loop is unrolled, each iteration's block appended
- `switch (5) { case 5: X; break; case 6: Y; }` -> Only `X`

### Pattern 3: Tainted Control Flow Isolation

When a condition is tainted, both paths must be preserved, but their side effects must be tracked:
```
1. Create isolated environment with taint_parent_writes = true
   (and optionally capture_parent_writes = true for branching)
2. Execute the block in isolation
3. Any writes to parent-scope variables are automatically tainted
4. The simplified block is kept in the output AST
5. For branches (if/switch): merge captured writes from all branches
```

### Pattern 4: Loop Idempotency

Tainted loops can't be unrolled. The deobfuscator must produce a single simplified loop body. But the first pass may not be stable — a variable might be untainted on first reference but gets tainted by a write inside the loop.

**Solution:** Run the loop body repeatedly in isolation until the output AST stops changing:
```
while (true) {
    push context
    clear local record
    evaluate body -> newbody
    pop context
    evaluate test -> new_test
    if (body == newbody && test == new_test):
        break  // AST has stabilized
    body = newbody
    test = new_test
}
emit loop with stabilized body
```

### Pattern 5: Function Dual-Phase Processing

Functions are evaluated in two independent phases:

**Phase A — Simplification (for AST output):**
- Parameters are tainted (we don't know what they'll be called with)
- Parent scope is severed (`parent = null`, `ignore_reference_exception = true`)
- Body is evaluated, producing a simplified function body for the output AST

**Phase B — Runner (for execution during analysis):**
- A closure captures the original AST node and parent environment
- When called, creates a fresh environment with actual argument values
- Evaluates the original body in the new context
- Returns the `returnValue` set by any ReturnStatement

Both phases coexist: the function's TaintedLiteral has `value: runner` (Phase B) and `node: FunctionExpression(...)` (Phase A's output).

---

## 7. Callstack Management

The callstack is the interpreter's primary control flow mechanism. Key operations:

### Push
Every new scope (loop, function, if-branch, try, label) pushes a new ExecutionContext.

### Pop (normal)
`safe_pop_context(expected)`: Pops only if the expected context is on top. Returns false if it was already popped (by break/return/continue).

### Pop (break/continue/return)
These "jump" statements pop contexts until they reach their target:
- **Break:** Pops until a breakable context (loop, switch, label) is found
- **Continue:** Same as break but sets `flags.continue_target` so the loop re-pushes
- **Return:** Pops until a function context is found

In a tainted environment, these jump statements:
1. Pop only up to the tainted boundary (not all the way to the target)
2. Set `taint_parent_writes = true` on the target's environment
3. Emit the jump statement to the AST (so it appears in the output)

---

## 8. File Map

```
ThreatMarker/
  d.ts                          # Global TaintedLiteral interface
  deobfuscator.ts               # CLI entry point (reads file, runs interpreter, prints output)
  lib/
    TaintInterpreter.ts         # THE INTERPRETER (~3,740 lines) - all eval logic
    Environment.ts              # Scope chain with taint tracking
    ExecutionContext.ts          # Callstack frame (env + type + label)
    symbols.ts                  # UNCERTAIN_KEYS_SYMBOL for tainted computed object keys
    DeobfuscatorException.ts    # Base exception
    NotImplementedException.ts  # Thrown for unsupported AST nodes
    ReferenceException.ts       # Thrown for undefined variables (when not ignored)
    DeclarationException.ts     # Thrown for redeclarations (currently disabled)
  utils/
    to_value.ts                 # get_repr(), Value(), mergeConditionalBranchWrites()
    handler.ts                  # pathHandler for dynamic analysis line counting (not deobfuscation)
  __tests__/
    deobfuscator.test.ts        # ~217 tests comparing input->output file pairs
  test_data/
    input/<Category>/<test>.js  # Obfuscated/original input programs
    output/<Category>/<test>.js # Expected deobfuscated output
  data/
    input/akamai_script*.js     # Real-world test targets (Akamai bot detection scripts)
  Research Paper.pdf            # The academic paper describing this system
```

---

## 9. Supported AST Nodes (from expressions.txt)

Fully implemented (double checkmark in source):
`EmptyStatement`, `ExpressionStatement`, `SequenceExpression`, `Identifier`, `BinaryExpression`, `UnaryExpression`, `StringLiteral`, `NumericLiteral`, `NullLiteral`, `BooleanLiteral`, `RegExpLiteral`, `IfStatement`, `BlockStatement`, `CallExpression`, `FunctionExpression`, `VariableDeclaration`, `VariableDeclarator`, `FunctionDeclaration`, `AssignmentExpression`, `ReturnStatement`, `WhileStatement`, `DoWhileStatement`, `UpdateExpression`, `LogicalExpression`, `ForStatement`, `LabeledStatement`, `ContinueStatement`, `BreakStatement`, `MemberExpression`, `SwitchStatement`, `SwitchCase`, `ConditionalExpression`, `ThrowStatement`, `CatchClause`, `ForInStatement`, `TemplateLiteral`

Partially or recently implemented:
`ObjectExpression`, `ThisExpression`, `ObjectProperty`, `ArrayExpression`, `NewExpression`, `TryStatement`

Not yet implemented:
`ArrowFunctionExpression` (tests exist but no `isArrowFunctionExpression` handler in eval), `SpreadElement`, `ClassExpression`, `OptionalCallExpression` (partial via OptionalMemberExpression), generators, async, `let`/`const`, destructuring patterns

---

## 10. Key Assumptions and Constraints

1. **All variables use `var`** — The interpreter assumes function-scoped declarations. `let`/`const` throw `NotImplementedException`.
2. **No generators or async** — These throw on encounter.
3. **No rest/spread in function params** — Throws on encounter.
4. **Tainted array index taints the access** — Even if the array is untainted, `arr[taintedIndex]` returns tainted.
5. **Functions are always "untainted"** — The function itself is not tainted, but its return value may be.
6. **`arguments` is always tainted** — The interpreter can't predict what arguments will be passed.
7. **Global scope is the browser** — Undefined identifiers at the global level are assumed tainted (browser globals like `window`, `document`, etc.).
8. **Hoisting is explicit** — `collectHoistedVars()` scans the body and declares all `var` names before execution begins, matching JavaScript's hoisting behavior.

---

## 11. Known Bugs Found During Audit

### Bug 1: `is_tainted_environment()` drops `limit` in recursive call
**File:** `Environment.ts:148`
**What happens:** The recursive call `this.parent.is_tainted_environment()` does not forward the `limit` parameter. The limit is only checked against the current environment, not passed to parent lookups.
**Impact:** Break/continue/throw may incorrectly detect taint above their target scope boundary, causing wrong codepath (tainted vs untainted handling).

### Bug 2: ForOfStatement tainted idempotency loop leaks context
**File:** `TaintInterpreter.ts:~2775`
**What happens:** When the idempotency check passes and `break` fires, `exec_ctx` was pushed at the top of the loop but never popped. Compare with WhileStatement which pops BEFORE the break check.
**Impact:** Stale context left on callstack corrupts subsequent scope resolution.

### Bug 3: ForInStatement tainted idempotency loop leaks context
**File:** `TaintInterpreter.ts:~2900`
**What happens:** Same pattern as Bug 2. The `safe_pop_context` is at the bottom of the loop body, after the break check.
**Impact:** Same as Bug 2.

### Bug 4: SwitchStatement mutates input AST
**File:** `TaintInterpreter.ts:~3601`
**What happens:** `node.cases.splice(0, tainted_index)` destructively modifies the input AST node's cases array.
**Impact:** If the AST is referenced elsewhere or reprocessed, the mutation causes incorrect behavior.

See the audit branch commits for fixes and proof arguments.
