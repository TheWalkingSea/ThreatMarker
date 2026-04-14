import { Environment } from "./Environment";
import { ExecutionContext } from "./ExecutionContext";
import { NotImplementedException } from "./NotImplementedException";
import { DeobfuscatorException } from "./DeobfuscatorException";
import { ReferenceException } from "./ReferenceException";
import { UNCERTAIN_KEYS_SYMBOL } from "./symbols";
import * as t from '@babel/types';
import { get_repr, Value, mergeConditionalBranchWrites } from './../utils/to_value';
import generate from "@babel/generator";

// Maximum iterations for idempotency loops before accepting the current output.
// Prevents infinite loops when the AST never fully stabilizes (e.g., complex
// tainted control flow in real-world obfuscated scripts).
const MAX_IDEMPOTENCY_ITERATIONS = 10;

// Maximum iterations for untainted loop unrolling. Prevents infinite loops when
// untainted `while(true)` contains control flow (break/return) that gets swallowed
// by a surrounding TryStatement's tainted isolation. When hit, the loop falls through
// to tainted handling which preserves the loop structure.
const MAX_UNROLL_ITERATIONS = 100;

export class TaintInterpreter {
    callstack: Array<ExecutionContext>;
    ast: Array<t.Node>;
    return_stmt_flag: Boolean;
    returnValue: TaintedLiteral;
    flags;

    constructor(execCtx: ExecutionContext) {
        this.callstack = [execCtx];
        this.ast = [];
        this.return_stmt_flag = false; // Tells append_ast to return stmt instead of adding to AST; used for manipulating BlockStatement
        this.returnValue = {
            value: null, 
            isTainted: false
        }; // Used for Function Runners; saves the state of the return value

        this.flags = {
            'continue_target': null as ExecutionContext | null // Track which loop/label the continue targets
        }
    }

    /** 
     * Appends block to AST.
     * @param {t.Node} stmt - The node being appended/returned
     * @returns {void | t.Node} - void if appended to AST; returns the node instead if return_stmt_flag is set
     */
    private append_ast(stmt: t.Node): void | t.Node {
        // Filter out empty BlockStatements
        if (t.isBlockStatement(stmt) && stmt.body.length === 0) {
            return undefined;
        }

        if (this.return_stmt_flag) return stmt;

        this.ast.push(stmt);
    }

    /**
     * Evaluates a node and returns it as a statement instead of appending to the AST.
     * Temporarily sets return_stmt_flag to true during evaluation.
     *
     * @param node - The AST node to evaluate
     * @param ctx - The execution context
     * @returns The evaluated node as a statement (not appended to AST)
     */
    private eval_as_stmt(node: t.Node, ctx: ExecutionContext): t.Node | TaintedLiteral | void {
        const initial_return_stmt_flag = this.return_stmt_flag;
        this.return_stmt_flag = true;
        const result = this.eval(node, ctx);
        this.return_stmt_flag = initial_return_stmt_flag;

        return result;
    }

    /** 
     * Evaluates a node that is NOT guarenteed to execute (ex: ConditionalStatement). 
     * External reads will flow and external writes will be automatically tainted.
     * Code block is executed in isolation. Taint will be propogated afterwards
     * @param {t.BlockStatement} block - The node being simplified
     * @param {ExecutionContext} ctx - The context in which the node is being executed in
     * @param {Object} param - Object representing metainfo for ExecutionContext
     * @param {string} param.type - The type of function being executed in the sandbox
     * @param {string} param.name - Metainformation used primarily for labelling; implemented for support purposes
     * @returns {t.BlockStatement | t.ExpressionStatement} - Returns the simplified ambiguous BlockStatement
     */
    private simplify_ambiguous_flow(block: t.BlockStatement, ctx: ExecutionContext, { type, name }: { type?: string, name?: string } = {}): t.BlockStatement | t.ExpressionStatement | null {
        
        if (!block) return null;

        let isolatedCtx = new ExecutionContext(
            ctx.thisValue,
            new Environment(new Map(), ctx.environment, true, false), // taint_parent_writes = true
            type,
            name
        )
        
        // Put if statement in it's own context
        this.callstack.push(isolatedCtx);

        // Execute the block
        let simplified_block = this.eval_as_stmt(block, isolatedCtx) as t.BlockStatement | t.ExpressionStatement;

        this.safe_pop_context(isolatedCtx);

        // Any variables defined in the inner block are tainted in outer scope
        isolatedCtx.environment.getLocalRecord().forEach((value: TaintedLiteral, key: string, _) => {
            // Due to the assumption all definitions use var, all variables defined in the inner block will leak into the outer block
            
            ctx.environment.assign(key, {
                node: t.identifier(key),
                isTainted: true
            });
        })

        return simplified_block;
    }

    /**
     * Safely pops an execution context from the callstack
     * Only pops if the expected context is still on top (handles cases where ReturnStatement already popped it)
     * @param {ExecutionContext} expected_ctx - The context expected to be on top of the stack
     * @returns {boolean} - Returns true if the context was popped, false if it was already gone
     */
    private safe_pop_context(expected_ctx: ExecutionContext): boolean {
        if (this.callstack[this.callstack.length - 1] === expected_ctx) {
            this.callstack.pop();
            return true;
        }
        return false;
    }

    /**
     * @param {t.MemberExpression} member_node - The unevaluated MemberExpression
     * @param {TaintedLiteral} object - The evaluated object (OBJECT[property])
     * @param {TaintedLiteral} property - The evaluated property (object[PROPERTY])
     * @returns {t.MemberExpression} - Returns a formatted MemberExpression
     */
    private format_member_expression(member_node: t.MemberExpression, object: TaintedLiteral, property: TaintedLiteral): t.MemberExpression {
        const object_repr = object.node ? object.node : (member_node.object as t.Expression);

        if (!property.isTainted && t.isValidIdentifier(property.value)) {
                return t.memberExpression(
                    object_repr,
                    t.identifier(property.value),
                    false
                )
            } else {
                return t.memberExpression(
                    object_repr,
                    get_repr(property),
                    true
                )
            }
    }

    /**
     * Collects all hoisted variable declarations from a block of code
     * In JavaScript, var declarations are hoisted to the top of their scope (function or global)
     * This method scans through statements and collects var declarations, excluding nested functions
     * @param {t.Statement[]} statements - Array of statements to scan
     * @returns {Set<string>} - Set of variable names that should be hoisted
     */
    private collectHoistedVars(statements: t.Statement[]): Set<string> {
        const hoistedVars = new Set<string>();

        const traverse = (n: t.Node) => {
            // Don't traverse into nested functions - they have their own scope
            const HOISTABLE_STATEMENTS = ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression', 'ObjectMethod'];
            if (HOISTABLE_STATEMENTS.includes(n.type)) {
                return;
            }

            // Collect var declarations
            if (t.isVariableDeclaration(n) && n.kind === 'var') {
                for (const declarator of n.declarations) {
                    if (t.isIdentifier(declarator.id)) {
                        hoistedVars.add(declarator.id.name);
                    }
                }
            }

            // Recursively traverse all child nodes
            if (t.isBlockStatement(n)) {
                n.body.forEach(traverse);
            } else if (t.isIfStatement(n)) {
                traverse(n.consequent);
                if (n.alternate) traverse(n.alternate);
            } else if (t.isWhileStatement(n) || t.isDoWhileStatement(n)) {
                traverse(n.body);
            } else if (t.isForStatement(n)) {
                if (n.init) traverse(n.init);
                traverse(n.body);
            } else if (t.isForOfStatement(n) || t.isForInStatement(n)) {
                if (t.isVariableDeclaration(n.left)) traverse(n.left);
                traverse(n.body);
            } else if (t.isTryStatement(n)) {
                traverse(n.block);
                if (n.handler) traverse(n.handler.body);
                if (n.finalizer) traverse(n.finalizer);
            } else if (t.isSwitchStatement(n)) {
                n.cases.forEach(c => c.consequent.forEach(traverse));
            } else if (t.isLabeledStatement(n)) {
                traverse(n.body);
            } else if (t.isWithStatement(n)) {
                traverse(n.body);
            } else if (t.isExpressionStatement(n)) {
                // Expression statements don't contain var declarations
                return;
            } else if (t.isReturnStatement(n) || t.isBreakStatement(n) || t.isContinueStatement(n) || t.isThrowStatement(n)) {
                // Control flow statements don't contain var declarations
                return;
            }
        };

        statements.forEach(traverse);
        return hoistedVars;
    }

    /**
     * Evaluates a node recursively; main entry point of the TaintInterpreter
     * @param {t.Node} node - The node being executed
     * @param {ExecutionContext} ctx - The context in which the node is being executed in
     * @returns {TaintedLiteral | void} - Returns a TaintedLiteral most the time, void when at the bottom of the tree. t.Node is to prevent type errors but will never be type t.Node
     */
    public eval(node: t.Node, ctx: ExecutionContext): t.Node | TaintedLiteral | void  {
        /**
         * {
         *    body: Statement[],
         *    directives: Directive[],
         *    sourceType: "script" | "module",
         *    interpreter?: InterpreterDirective | null
         * }
         */
        if (t.isProgram(node)) {
            // Hoist all var declarations to the top of the global scope
            const hoistedVars = this.collectHoistedVars(node.body);
            hoistedVars.forEach(varName => {
                ctx.environment.declare(varName);
            });

            node.body.forEach((node) => {
                this.eval(node, ctx);
            })

            return;
        }

        /**
         * {
         *     expression: Expression
         * }
         * 
         * type Expression = ArrayExpression | AssignmentExpression | BinaryExpression | CallExpression | ConditionalExpression | 
         *  FunctionExpression | Identifier | StringLiteral | NumericLiteral | NullLiteral | BooleanLiteral | RegExpLiteral | 
         *  LogicalExpression | MemberExpression | NewExpression | ObjectExpression | SequenceExpression | ParenthesizedExpression | 
         *  ThisExpression | UnaryExpression | UpdateExpression | ArrowFunctionExpression | ClassExpression | ImportExpression | 
         *  MetaProperty | Super | TaggedTemplateExpression | TemplateLiteral | YieldExpression | AwaitExpression | Import | BigIntLiteral | 
         *  OptionalMemberExpression | OptionalCallExpression | TypeCastExpression | JSXElement | JSXFragment | BindExpression | 
         *  DoExpression | RecordExpression | TupleExpression | DecimalLiteral | ModuleExpression | TopicReference | PipelineTopicExpression | 
         *  PipelineBareFunction | PipelinePrimaryTopicReference | TSInstantiationExpression | TSAsExpression | TSSatisfiesExpression | 
         *  TSTypeAssertion | TSNonNullExpression;
         */
        if (t.isExpressionStatement(node)) {
            let val = this.eval(node.expression, ctx) as TaintedLiteral;
            // if (val?.value) return; // Constant untainted variable => return
            let expression = t.expressionStatement(get_repr(val));

            return this.append_ast(expression);
        }

        /**
         * {
         *     value: number,
         *     raw: string,
         *     regex ?: {
         *         pattern: string,
         *         flags: string
         *     }
         * }
         *
         * type Literal = StringLiteral | NumericLiteral | NullLiteral | BooleanLiteral |
         *                RegExpLiteral | TemplateLiteral | BigIntLiteral | DecimalLiteral;
         *
         * Note: DecimalLiteral not native JS
        */
        if (t.isLiteral(node)) {
            // Strip Babel's .extra which preserves original encoding (hex escapes,
            // octal, etc). Without this, the generator outputs '\x48\x65\x6c\x6c\x6f'
            // instead of 'Hello'. The .value field already has the decoded string.
            if ('extra' in node) {
                delete (node as any).extra;
            }

            // Literals are constant, and therefore not tainted

            if (t.isNullLiteral(node)) {
                return {
                    value: null,
                    isTainted: false
                };
            }
            if (t.isRegExpLiteral(node)) {
                return {
                    value: new RegExp(node.pattern, node.flags),
                    isTainted: false
                }
            }
            if (t.isBigIntLiteral(node)) {
                return {
                    value: BigInt(node.value),
                    isTainted: false
                }
            }
            /**
             * TemplateLiteral
             * Template literals (template strings) allow embedded expressions.
             * Example: `Hello ${name}!`
             *
             * Structure:
             * - quasis: Array of TemplateElement (string parts between expressions)
             * - expressions: Array of Expression (embedded ${...} expressions)
             *
             * quasis.length = expressions.length + 1
             */
            if (t.isTemplateLiteral(node)) {
                let isTainted = false;
                let evaluatedExpressions: TaintedLiteral[] = [];

                // Evaluate all embedded expressions
                for (let i = 0; i < node.expressions.length; i++) {
                    const expr_tl = this.eval(node.expressions[i], ctx) as TaintedLiteral;
                    evaluatedExpressions.push(expr_tl);
                    if (expr_tl.isTainted) {
                        isTainted = true;
                    }
                }

                // If any expression is tainted, simplify what we can
                if (isTainted) {
                    // Build a new template literal with simplified expressions
                    // Merge adjacent untainted expressions into the quasi strings
                    let newQuasis: t.TemplateElement[] = [];
                    let newExpressions: t.Expression[] = [];

                    let currentQuasi = node.quasis[0].value.cooked || "";

                    for (let i = 0; i < evaluatedExpressions.length; i++) {
                        const expr = evaluatedExpressions[i];

                        if (expr.isTainted) {
                            // Add the current quasi and the tainted expression
                            newQuasis.push(
                                t.templateElement({ raw: currentQuasi, cooked: currentQuasi }, false)
                            );
                            newExpressions.push(get_repr(expr));
                            currentQuasi = node.quasis[i + 1].value.cooked || "";
                        } else {
                            // Merge untainted expression value into the quasi string
                            currentQuasi += String(expr.value);
                            currentQuasi += node.quasis[i + 1].value.cooked || "";
                        }
                    }

                    // Add the final quasi
                    newQuasis.push(
                        t.templateElement({ raw: currentQuasi, cooked: currentQuasi }, true)
                    );

                    return {
                        node: t.templateLiteral(newQuasis, newExpressions),
                        isTainted: true
                    };
                }

                // All expressions are untainted, compute the string value
                let value = "";
                for (let i = 0; i < node.quasis.length; i++) {
                    value += node.quasis[i].value.cooked;

                    if (i < evaluatedExpressions.length) {
                        value += String(evaluatedExpressions[i].value);
                    }
                }

                return {
                    value: value,
                    isTainted: false
                };
            }

            return {
                // @ts-ignore
                // Implemented most common literals
                value: node.value,
                isTainted: false
            };
        }

        /**
         * {
         *     kind: "var" | "let" | "const" | "using" | "await using",
         *     declarations: Array<VariableDeclarator>,
         *     declare?: boolean | null
         * }
         */
        if (t.isVariableDeclaration(node)) {
            // Loops through all declarations -> Reference VariableDeclarator
            if (["let", "const", "using", "await using"].includes(node.kind)) {
                throw new NotImplementedException(`Variable Declaration '${node.kind}' has not been implemented yet`);
            }

            let declarations: Array<t.VariableDeclarator> = [];
            node.declarations.forEach((declaration) => {
                declarations.push(
                    this.eval(declaration, ctx) as t.VariableDeclarator
                );
            })
            return this.append_ast(t.variableDeclaration(node.kind, declarations)); // Add declarations to ast
        }

        /**
         * {
         *     id: LVal,
         *     init?: Expression | null,
         *     definite?: boolean | null
         * }
         * 
         * type LVal = ArrayPattern | AssignmentPattern | Identifier | MemberExpression | ObjectPattern | RestElement | TSAsExpression | 
         *  TSNonNullExpression | TSParameterProperty | TSSatisfiesExpression | TSTypeAssertion;
         *  - Note: Any types with the prefix `TS` is for the TypeScript language ONLY and should be ignored for web-based applications
         */
        if (t.isVariableDeclarator(node)) {
            if (["MemberExpression", "ArrayPattern", "ObjectPattern", "RestElement", "AssignmentPattern"].includes(node.type)) {
                throw new NotImplementedException(`Variable Declarator '${node.type}' has not been implemented.`);
            }

            // If the right side is tainted, make this variable tainted - Implicitly tainted
            let id = (node.id as t.Identifier).name

            // ctx.environment.declare(id);
            // NOTE: With hoisting, the variable has already been declared at the top of the scope
            // We only need to assign the value here, not declare it again
            if (node.init) {
                let init = this.eval(node.init, ctx) as TaintedLiteral;
                if (init.isTainted) { // If tainted then just add expression to ast
                    ctx.environment.assign(id, {
                        node: init.node,
                        isTainted: true
                    });
                    return t.variableDeclarator(t.identifier(id), init.node); // Gets added to AST by VariableDeclaration or alike
                } else { // If constant add to env and assign identifier to const
                    ctx.environment.assign(id, {
                        // We ignore sequence expression since we only want to save the value, and render the SequenceExpression once
                        node: init?.node?.type !== 'SequenceExpression' ? init?.node : undefined,
                        value: init.value,
                        isTainted: false
                    });
                    return t.variableDeclarator(t.identifier(id), get_repr(init)); // Gets added to AST by VariableDeclaration or alike
                }
            }

            // Gets added to AST by VariableDeclaration or alike
            return t.variableDeclarator(t.identifier(id)); // No value, just return identifier
        }

        /**
         * {
         *     name: string,
         *     decorators?: Array<Decorator> | null,
         *     optional?: boolean | null,
         *     typeAnnotation?: TypeAnnotation | TSTypeAnnotation | Noop | null
         * }
         * 
         * Note: optional, TypeAnnotation, TSTypeAnnotation, Noop, decorators not used in native JS
         */
        if (t.isIdentifier(node)) {
            // `undefined` is classified as an identifier
            if (node.name === 'undefined') return {
                value: undefined,
                isTainted: false
            };

            // Return the identifier, if it is not defined then assume it is tainted
            try {
                let val: TaintedLiteral = ctx.environment.resolve(node.name);
                if (val?.node) {
                    val.node = t.identifier(node.name); // Replace the node with the identifier, instead of its representation
                }
                return val;
            } catch (e) {
                if (e instanceof ReferenceException) {
                    return {
                        node: t.identifier(node.name),
                        isTainted: true
                    } // Tainted ! - Defined in browser, not in NodeJS
                } else {
                    throw e;
                }
            }
        }

        /**
         * {
         *     operator: "+" | "-" | "/" | "%" | "*" | "**" | "&" | "|" | ">>" | ">>>" | "<<" | "^" | "==" | "===" | "!=" | "!==" | "in" | "instanceof" | ">" | "<" | ">=" | "<=" | "|>",
         *     left: Expression | PrivateName,
         *     right: Expression
         * }
         * 
         * Note: `|>` is not a native JS operator
         */
        if (t.isBinaryExpression(node)) {
            // If left or right side of expression is tainted, make the entire expression tainted
            let left_id = this.eval(node.left, ctx) as TaintedLiteral;
            let right_id = this.eval(node.right, ctx) as TaintedLiteral;

            if (left_id.isTainted || right_id.isTainted) {
                if (!left_id?.node && !right_id?.node) throw new DeobfuscatorException('left or right node in BinaryExpression is undefined despite being tainted');
                return {
                    node: t.binaryExpression(
                        node.operator, 
                        get_repr(left_id), 
                        get_repr(right_id)
                    ),
                    isTainted: true
                } // Taintness is inherited
            }

            let left = left_id.value;
            let right = right_id.value;

            let value;
            switch (node.operator) {
                case '+':
                    value = left + right;
                    break;
                case '-':
                    value = left - right;
                    break;
                case '*':
                    value = left * right;
                    break;
                case '/':
                    value = left / right;
                    break;
                case '%':
                    value = left % right;
                    break;
                case '**':
                    value = left ** right;
                    break;
                case '&':
                    value = left & right;
                    break;
                case '|':
                    value = left | right;
                    break;
                case '>>':
                    value = left >> right;
                    break;
                case '>>>':
                    value = left >>> right;
                    break;
                case '<<':
                    value = left << right;
                    break;
                case '^':
                    value = left ^ right;
                    break;
                case '==':
                    value = left == right;
                    break;
                case '===':
                    value = left === right;
                    break;
                case '!=':
                    value = left != right;
                    break;
                case '!==':
                    value = left !== right;
                    break;
                case '>':
                    value = left > right;
                    break;
                case '<':
                    value = left < right;
                    break;
                case '>=':
                    value = left >= right;
                    break;
                case '<=':
                    value = left <= right;
                    break;
                case 'instanceof':
                    value = left instanceof right;
                    break;
                case 'in':
                    value = left in right;
                    break;
                default:
                    throw new NotImplementedException(node.operator);
            }
    
            return {
                value: value,
                isTainted: false
            }
        }

        /**
         * {
         *     operator: "||" | "&&" | "??",
         *     left: Expression,
         *     right: Expression
         * }
         */
        if (t.isLogicalExpression(node)) {
            // Evaluate left operand first
            let left_id = this.eval(node.left, ctx) as TaintedLiteral;

            // Short-circuit evaluation: If left is untainted and determines the result, don't evaluate right
            if (!left_id.isTainted) {
                let shouldShortCircuit = false;

                switch (node.operator) {
                    case '&&':
                        // If left is falsy, result is left (don't evaluate right)
                        shouldShortCircuit = !left_id.value;
                        break;
                    case '||':
                        // If left is truthy, result is left (don't evaluate right)
                        shouldShortCircuit = !!left_id.value;
                        break;
                    case '??':
                        // If left is not null/undefined, result is left (don't evaluate right)
                        shouldShortCircuit = left_id.value !== null && left_id.value !== undefined;
                        break;
                }

                if (shouldShortCircuit) {
                    // Return left value without evaluating right
                    return {
                        value: left_id.value,
                        isTainted: false
                    };
                }
            }

            // Now evaluate right operand (either left is tainted, or short-circuit doesn't apply)
            let right_id = this.eval(node.right, ctx) as TaintedLiteral;

            // Special case: If left is untainted and we know the result will be right (e.g., null ?? x, false && x, true || x didn't short-circuit means we continue)
            // For ??: if left is null/undefined (untainted), result is definitely right
            // For &&: if left is truthy (untainted), result is definitely right
            // For ||: if left is falsy (untainted), result is definitely right
            if (!left_id.isTainted) {
                let rightDeterminesResult = false;

                switch (node.operator) {
                    case '&&':
                        // Left is truthy, so result is right
                        rightDeterminesResult = !!left_id.value;
                        break;
                    case '||':
                        // Left is falsy, so result is right
                        rightDeterminesResult = !left_id.value;
                        break;
                    case '??':
                        // Left is null/undefined, so result is right
                        rightDeterminesResult = left_id.value === null || left_id.value === undefined;
                        break;
                }

                if (rightDeterminesResult) {
                    // Result is definitely the right value, return it directly
                    return right_id;
                }
            }

            // Now, this is for the general case in which we do not consider short-circuits
            if (left_id.isTainted || right_id.isTainted) {
                if (!left_id?.node && !right_id?.node) throw new DeobfuscatorException('left or right node in BinaryExpression is undefined despite being tainted');
                return {
                    node: t.logicalExpression(
                        node.operator,
                        get_repr(left_id),
                        get_repr(right_id)
                    ),
                    isTainted: true
                } // Taintness is inherited
            }

            let left = left_id.value;
            let right = right_id.value;

            let value;
            switch (node.operator) {
                case '&&':
                    value = left && right;
                    break
                case '||':
                    value = left || right;
                    break
                case '??':
                    value = left ?? right;
                    break
                default:
                    throw new NotImplementedException((node as t.LogicalExpression).operator);
            }

            return {
                value: value,
                isTainted: false
            }
        }

        /**
         * {}
         */
        if (t.isEmptyStatement(node)) {
            return;
        }

        /**
         * {
         *     expressions: Expression[]
         * }
         */
        if (t.isSequenceExpression(node)) {
            // Just executes every expression, if the last expression is tainted, return taint - Implicitly tainted
            let expressions: Array<t.Expression> = [];
            let ret_value; // The final result
            node.expressions.forEach((expression, index) => {
                let expr_tl = this.eval(expression, ctx) as TaintedLiteral;
                expressions.push(
                    get_repr(expr_tl)
                )

                // Last element -> return
                if (index == (node.expressions.length - 1)) {
                    const seq_expr = t.sequenceExpression(expressions)
                    ret_value = {
                        value: expr_tl.value,
                        node: seq_expr,
                        isTainted: expr_tl.isTainted
                    };
                }
            });

            // We return here since return in a forEach does not return from main scope
            return ret_value;
        }

        /**
         * }
         *     operator: "void" | "throw" | "delete" | "!" | "+" | "-" | "~" | "typeof",
         *     argument: Expression,
         *     prefix: boolean
         * }
         * 
         * Note: 
         *  - `delete` not implemented
         *  - `void` ALWAYS returns 'undefined', even when tainted.
         *      However, it is not currently implemented (requires node/value superposition) since argument is an Expression
         */
        if (t.isUnaryExpression(node)) {
            // If the operand is tainted, return taint
            const operand = this.eval(node.argument, ctx) as TaintedLiteral;

            if (operand.isTainted) return {
                node: t.unaryExpression(
                    node.operator,
                    get_repr(operand),
                    node.prefix
                ),
                isTainted: true
            } // Taintness is inherited

            let right = operand.value;
            let value;
            switch (node.operator) {
                case 'void':
                    value = void operand.value;
                    // void value returns undefined so it must be returned in a different way
                    return {
                        node: t.identifier('undefined'),
                        isTainted: false
                    }
                case 'throw':
                    throw right;
                    break;
                case '!':
                    value = !right;
                    break;
                case '+':
                    value = +right;
                    break;
                case '-':
                    value = -right;
                    break;
                case '~':
                    value = ~right;
                    break;
                case 'typeof':
                    value = typeof right;
                    break;
                default:
                    throw new NotImplementedException(node.operator)
            }

            return {
                value: value,
                isTainted: false
            }
        }

        /**
         * }
         *     operator: "++" | "--",
         *     argument: Expression,
         *     prefix: boolean
         * }
         * 
         * Note: Only Identifier implemented
         */
        if (t.isUpdateExpression(node)) {
            if (t.isIdentifier(node.argument)) {
                let operand = node.argument.name;
                let operand_tl = ctx.environment.resolve(operand) as TaintedLiteral;

                if (operand_tl.isTainted) {
                    // Tainted operand -> Return tainted node
                    return {
                        node: t.updateExpression(
                            node.operator,
                            t.identifier(operand),
                            node.prefix
                        ),
                        isTainted: true
                    } // Taintness is inherited
                }

                // Update Step for untainted operands
                let return_value;
                let set_value;
                if (node.operator === "++") {
                    return_value = operand_tl.value + (node.prefix ? 1 : 0); // Add one if ++VAR
                    set_value = operand_tl.value + 1;
                } else if (node.operator === "--") {
                    return_value = operand_tl.value - (node.prefix ? 1 : 0); // Subtract one if --VAR
                    set_value = operand_tl.value - 1;
                }

                ctx.environment.assign(operand, {
                    value: set_value,
                    isTainted: false
                });

                const update_expr = t.updateExpression(
                    node.operator,
                    node.argument,
                    node.prefix
                )

                return {
                    node: update_expr,
                    value: return_value,
                    isTainted: false
                }
            } else if (t.isMemberExpression(node.argument)) {
                // Handle member expression updates like arr[0]++ or obj.prop++
                const member_node = node.argument as t.MemberExpression;

                // Only support identifier objects (e.g., arr[0], not (foo())[0])
                if (!t.isIdentifier(member_node.object)) {
                    throw new NotImplementedException(`UpdateExpression for MemberExpression only supports Identifier objects, got '${member_node.object.type}'`);
                }

                const object = this.eval(member_node.object, ctx) as TaintedLiteral;
                const property = member_node.computed
                    ? this.eval(member_node.property, ctx) as TaintedLiteral
                    : { value: (member_node.property as t.Identifier).name, isTainted: false };

                const formatted_member_expr = this.format_member_expression(member_node, object, property);

                // If object or property is tainted, return tainted node
                if (object.isTainted || property.isTainted) {
                    // If property is tainted, we can't determine which element to modify
                    // so taint the entire object variable
                    if (!object.isTainted && property.isTainted) {
                        ctx.environment.setTaint(member_node.object.name, true);
                    }

                    return {
                        node: t.updateExpression(
                            node.operator,
                            formatted_member_expr,
                            node.prefix
                        ),
                        isTainted: true
                    };
                }

                // Get current value
                const current_value_tl = (object.value)[property.value] as TaintedLiteral;

                // If current value is tainted, return tainted node
                if (current_value_tl && current_value_tl.isTainted) {
                    return {
                        node: t.updateExpression(
                            node.operator,
                            formatted_member_expr,
                            node.prefix
                        ),
                        isTainted: true
                    };
                }

                // Calculate updated value
                const current_value = current_value_tl ? current_value_tl.value : undefined;
                let return_value;
                let set_value;

                if (node.operator === "++") {
                    return_value = current_value + (node.prefix ? 1 : 0);
                    set_value = current_value + 1;
                } else if (node.operator === "--") {
                    return_value = current_value - (node.prefix ? 1 : 0);
                    set_value = current_value - 1;
                }

                // Use Environment's assignMemberProperty to handle taint_parent_writes
                ctx.environment.assignMemberProperty(
                    member_node.object.name,
                    property.value,
                    { value: set_value, isTainted: false },
                    formatted_member_expr
                );

                const update_expr = t.updateExpression(
                    node.operator,
                    formatted_member_expr,
                    node.prefix
                )

                return {
                    node: update_expr,
                    value: return_value,
                    isTainted: false
                }
            } else {
                throw new NotImplementedException(`UpdateExpression has not been implemented for argument type '${node.argument.type}'`);
            }
        }
        
        // if (t.isSwitchStatement(node)) {
        //     let expression = this.eval(node.discriminant, ctx);
        // }

        /**
         * {
         *     test: Expression,
         *     consequent: Expression,
         *     alternate: Expression
         * }
         */
        if (t.isConditionalExpression(node)) {
            // AKA Ternary Expression; very similar to IfStatement but a value is returned!
            let test = this.eval(node.test, ctx) as TaintedLiteral;

            // Tainted!
            if (test.isTainted) { // All subsequent nodes are tainted

                // Evaluate consequent with capture_parent_writes enabled
                const consequent_env = new Environment(new Map(), ctx.environment, true, false, false, true);
                const consequent_ctx = new ExecutionContext(ctx.thisValue, consequent_env, "ConditionalExpression");
                this.callstack.push(consequent_ctx);

                let consequent = this.eval_as_stmt(node.consequent, consequent_ctx) as TaintedLiteral;

                this.safe_pop_context(consequent_ctx);

                const consequent_captured = new Map(consequent_env.getCapturedWrites());

                // Evaluate alternate with capture_parent_writes enabled
                const alternate_env = new Environment(new Map(), ctx.environment, true, false, false, true);
                const alternate_ctx = new ExecutionContext(ctx.thisValue, alternate_env, "ConditionalExpression");
                this.callstack.push(alternate_ctx);

                let alternate = this.eval_as_stmt(node.alternate, alternate_ctx) as TaintedLiteral;

                this.safe_pop_context(alternate_ctx);

                const alternate_captured = new Map(alternate_env.getCapturedWrites());

                // Merge and propagate captured parent writes
                const merged_writes = mergeConditionalBranchWrites(consequent_captured, alternate_captured);
                merged_writes.forEach((value, key) => {
                    ctx.environment.assign(key, value);
                });

                return {
                    node: t.conditionalExpression(
                        get_repr(test),
                        get_repr(consequent),
                        get_repr(alternate)
                    ),
                    isTainted: true
                }
            } else { // Not tainted; Execute normally
                let stmt = test.value ? node.consequent : node.alternate;
                // Should add executed statement to AST
                let exec_stmt = this.eval_as_stmt(stmt, ctx) as TaintedLiteral;

                return exec_stmt
            }
        }

        /**
         * {
         *     test: Expression,
         *     consequent: Statement,
         *     alternate?: Statement | null
         * }
         */
        if (t.isIfStatement(node)) {
            // If the condition is tainted, run both blocks isolated & taint any variables written from outer scope
            // If the condition is not tainted, remove the redundant block
            let test = this.eval(node.test, ctx) as TaintedLiteral;

            if (test.isTainted) { // All subsequent nodes are tainted

                // Evaluate consequent with capture_parent_writes enabled
                const consequent_env = new Environment(new Map(), ctx.environment, true, false, false, true);
                const consequent_ctx = new ExecutionContext(ctx.thisValue, consequent_env, "IfStatement");
                this.callstack.push(consequent_ctx);

                let consequent = this.eval_as_stmt(node.consequent, consequent_ctx) as t.BlockStatement;

                this.safe_pop_context(consequent_ctx);

                const consequent_captured = new Map(consequent_env.getCapturedWrites());
                const consequent_locals = new Map(consequent_env.getLocalRecord());

                // Evaluate alternate with capture_parent_writes enabled
                const alternate_env = new Environment(new Map(), ctx.environment, true, false, false, true);
                const alternate_ctx = new ExecutionContext(ctx.thisValue, alternate_env, "IfStatement");

                let alternate;
                if (t.isIfStatement(node.alternate)) {
                    // All blocks contained in node.alternate must be executed in a tainted environment
                    let else_stmt = node.alternate as t.IfStatement;
                    const else_test = this.eval(else_stmt.test, alternate_ctx) as TaintedLiteral

                    this.callstack.push(alternate_ctx);

                    if (else_test.isTainted) {
                        // Case 1: Nested taint
                        alternate = this.eval_as_stmt(t.ifStatement(
                            get_repr(else_test), // Tainted! so this block will execute as tainted!
                            else_stmt.consequent,
                            else_stmt.alternate
                        ), alternate_ctx) as t.IfStatement;
                    } else {
                        // Case 2: Alternate block is untainted, but environment is still tainted
                        let alternate_block = else_test.value ? else_stmt.consequent : else_stmt.alternate;
                        if (alternate_block) {
                            alternate = this.eval_as_stmt(alternate_block, alternate_ctx) as t.Statement;
                        } else {
                            alternate = null;
                        }
                    }

                    this.safe_pop_context(alternate_ctx);
                } else if (!node.alternate) {
                    alternate = null;
                } else {
                    // Handle any other Statement type as alternate (e.g., ReturnStatement,
                    // ExpressionStatement, etc. used without braces: `if (x) {...} else return y;`)
                    this.callstack.push(alternate_ctx);

                    alternate = this.eval_as_stmt(node.alternate, alternate_ctx) as t.Statement;

                    this.safe_pop_context(alternate_ctx);
                }

                const alternate_captured = alternate ? new Map(alternate_env.getCapturedWrites()) : new Map();
                const alternate_locals = alternate ? new Map(alternate_env.getLocalRecord()) : new Map();

                // Legacy Code: This code has been omitted due to hoisting, which effectively resolves this problem
                //  However, it has been kept as legacy code for potential edge cases
                // Propagate local variable declarations as tainted since they are only defined in the local context
                // consequent_locals.forEach((_value, key) => {
                //     ctx.environment.assign(key, {
                //         node: t.identifier(key),
                //         isTainted: true
                //     });
                // });

                // alternate_locals.forEach((_value, key) => {
                //     if (!consequent_locals.has(key)) {
                //         ctx.environment.assign(key, {
                //             node: t.identifier(key),
                //             isTainted: true
                //         });
                //     }
                // });

                // Merge and propagate captured parent writes
                const merged_writes = mergeConditionalBranchWrites(consequent_captured, alternate_captured);
                merged_writes.forEach((value, key) => {
                    ctx.environment.assign(key, value);
                });

                return this.append_ast(
                    t.ifStatement(
                        get_repr(test),
                        consequent || t.blockStatement([]),
                        alternate
                    )
                )
            } else { // Not tainted: Execute normally
                let block = test.value ? node.consequent : node.alternate;
                if (block) {
                    // Should add executed statement to AST
                    let exec_stmt = this.eval_as_stmt(block, ctx) as t.BlockStatement | t.ExpressionStatement;

                    return this.append_ast(exec_stmt);
                } else {
                    return; // IfStatement is redundant and is removed completely from the code
                }
            }
        }
        
        /**
         * {
         *     body: Statement[],
         *     directives: Directive[]
         * }
         */
        // Critical Assumption: Code executed in a standard block does NOT create a new scope
        // Note: let, const, and function declarations are defined in the block-scope which does not follow the assumption
        if (t.isBlockStatement(node)) {
            let initial_return_stmt_flag = this.return_stmt_flag; // Temp store the return_stmt_flag
            this.return_stmt_flag = true;
            let block: Array<t.Statement> = [];
            for (let i = 0; i < node.body.length; i++) {
                let stmt = node.body[i];

                let result;
                
                try {
                    result = this.eval(stmt, ctx);
                } catch (err) {
                    let popped_trystatement = false;
                    while (this.callstack.length > 0) {
                        if (this.callstack.pop()?.type === 'TryStatement') {
                            popped_trystatement = true;
                            break;
                        }
                    }
                    // Did not pop a TryStatement -> throw error
                    if (!popped_trystatement) {
                        throw err;
                    }

                    // Popped TryStatement! -> Finish up block & stop execution
                    block.push(stmt);
                    this.return_stmt_flag = initial_return_stmt_flag;
                    return this.append_ast(t.blockStatement(block));
                }

                if (result) block.push(result as t.Statement);


                if (this.callstack[this.callstack.length - 1] !== ctx) { // Used for functions, loops
                    break; // No longer in context - Break out of block
                }
            }
            this.return_stmt_flag = initial_return_stmt_flag; // Restore state saved from earlier
            return this.append_ast(t.blockStatement(block));
        }

        /**
         * {
         *     operator: string,
         *     left: LVal | OptionalMemberExpression,
         *     right: Expression
         * }
         */
        if (t.isAssignmentExpression(node)) {
            // If any operands are tainted, the assignment is also tainted
            let right_id = this.eval(node.right, ctx) as TaintedLiteral;

            function resolveAssignmentExpression(operator: string, left: any, right: any): any {
                // https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Expressions_and_operators
                switch (operator) {
                    case '=':
                        return right;
                    case '+=':
                        return left + right;
                    case '-=':
                        return left - right;
                    case '*=':
                        return left * right;
                    case '/=':
                        return left / right;
                    case '%=':
                        return left % right;
                    case '**=':
                        return left ** right;
                    case '<<=':
                        return left << right;
                    case '>>=':
                        return left >> right;
                    case '>>>=':
                        return left >>> right;
                    case '&=':
                        return left & right;
                    case '^=':
                        return left ^ right;
                    case '|=':
                        return left | right;
                    default:
                        throw new NotImplementedException(operator)
                }
            }

            if (t.isIdentifier(node.left)) {
                let name = node.left.name;

                if (right_id.isTainted) { // If right is tainted, taint assignment
                    ctx.environment.assign(name, {
                        node: get_repr(right_id),
                        isTainted: true
                    }) // Taint is passed down
                    return {
                        node: t.assignmentExpression(
                            node.operator,
                            t.identifier(name),
                            get_repr(right_id)
                        ),
                        isTainted: true
                    };
                }

                let right = right_id.value;
                let left_id = ctx.environment.resolve(name) as TaintedLiteral;

                // If left is tainted and not '=' operator (overrides taint), then the whole statement is tainted
                if (left_id.isTainted && node.operator !== '=') {
                    return {
                        node: t.assignmentExpression(
                            node.operator,
                            t.identifier(name),
                            get_repr(right_id)
                        ),
                        isTainted: true
                    };
                }

                let left = left_id.value; // Extract value
                let value = resolveAssignmentExpression(node.operator, left, right);
                
                ctx.environment.assign(name, {
                    value: value,
                    isTainted: false
                });

                right_id.value = right;

                return {
                    node: t.assignmentExpression(
                        node.operator,
                        t.identifier(name),
                        get_repr(right_id)
                    ),
                    isTainted: false
                } // Will be wrapped in another expression. ExpressionStatment, for example.
            }
            
            // Note: It is assumed that UNTAINTED[TAINTED] will taint the entire object
            if (t.isMemberExpression(node.left)) {
                const node_left = (node.left as t.MemberExpression);

                // ========== STEP 1: Extract property path and format final node ==========
                // Extract root identifier and full property path before evaluating
                // This is critical for nested member expressions like clean[0][1]
                let current_node: t.Expression = node_left;
                const property_path: TaintedLiteral[] = [];
                let root_identifier: string | null = null;

                // Walk up the MemberExpression chain to build the complete path
                while (t.isMemberExpression(current_node)) {
                    const member_expr = current_node as t.MemberExpression;
                    const prop = member_expr.computed
                        ? this.eval(member_expr.property, ctx) as TaintedLiteral
                        : { value: (member_expr.property as t.Identifier).name, isTainted: false };
                    property_path.unshift(prop);
                    current_node = member_expr.object;
                }

                // Check if the root is an identifier
                if (t.isIdentifier(current_node)) {
                    root_identifier = current_node.name;
                }

                // Build the formatted AST node (preserves original structure like clean[2 + 2][1] -> clean[4][1])
                let formatted_node;
                if (root_identifier) {
                    formatted_node = current_node as t.Identifier;
                } else if (t.isThisExpression(current_node)) {
                    // Special case for 'this' - use the thisExpression node directly
                    formatted_node = t.thisExpression();
                } else {
                    let root = this.eval(current_node, ctx) as TaintedLiteral;
                    formatted_node = get_repr(root);
                }

                // Check if all properties are valid identifiers (for consistent computed flag)
                const all_valid_identifiers = property_path.every(prop =>
                    !prop.isTainted && typeof prop.value === 'string' && t.isValidIdentifier(prop.value)
                );

                for (let property of property_path) {
                    if (all_valid_identifiers) {
                        // All properties are valid identifiers - use dot notation
                        formatted_node = t.memberExpression(
                            formatted_node,
                            t.identifier(property.value),
                            false
                        );
                    } else {
                        // At least one property is not a valid identifier - use bracket notation for all
                        formatted_node = t.memberExpression(
                            formatted_node,
                            get_repr(property),
                            true
                        );
                    }
                }

                formatted_node = formatted_node as t.MemberExpression;

                // ========== STEP 2: Evaluate left side ==========
                const left_object = this.eval(node_left.object, ctx) as TaintedLiteral;
                const left_property = node_left.computed ? this.eval(node_left.property, ctx) as TaintedLiteral : {
                    value: (node_left.property as t.Identifier).name,
                    isTainted: false
                };

                // ========== STEP 3: Handle cases where left side is tainted ==========
                // Case 1: TAINTED[*] ?= *
                if (left_object.isTainted) {
                    // Object is already tainted, can't resolve property access
                    // Just return tainted assignment expression
                    return {
                        node: t.assignmentExpression(
                            node.operator,
                            formatted_node,
                            get_repr(right_id)
                        ),
                        isTainted: true
                    };
                }

                // Case 2: UNTAINTED[TAINTED] ?= *
                if (left_property.isTainted) {
                    // Since we don't know which property is being set, taint the target object
                    // For nested paths like arr[0][TAINTED], we need to taint arr[0], not arr
                    if (root_identifier) {
                        ctx.environment.assignNestedMemberProperty(
                            root_identifier,
                            property_path,
                            {
                                node: t.identifier(root_identifier),
                                value: undefined,
                                isTainted: true
                            },
                            formatted_node?.object
                        )

                        // Since there is a part of root_identifier that is tainted & cannot be visualized,
                        // we must set the node of root_identifier to appear tainted
                        ctx.environment.resolve(root_identifier).node = t.identifier(root_identifier);
                    }

                    // Return tainted assignment expression
                    return {
                        node: t.assignmentExpression(
                            node.operator,
                            formatted_node,
                            get_repr(right_id)
                        ),
                        isTainted: true
                    };
                }


                // ========== STEP 5: Handle UNTAINTED[UNTAINTED] ?= * ==========
                // At this point: left_object, and left_property, are all untainted

                // Retrieve the current value to evaluate the AssignmentExpression
                let current_value = (left_object.value)[left_property.value] as TaintedLiteral;

                // Case 3: UNTAINTED[UNTAINTED] -> tainted value ?= * where value at that location is tainted
                // If the stored value is tainted, we can perform the assignment
                if (current_value?.isTainted) {
                    let assigned_value: TaintedLiteral;

                    if (node.operator === '=') {
                        // Simple assignment - just use the RHS
                        assigned_value = right_id;
                    } else {
                        // Compound operator - create binary expression: tainted_value OP rhs
                        const operator_map: { [key: string]: t.BinaryExpression['operator'] } = {
                            '+=': '+', '-=': '-', '*=': '*', '/=': '/', '%=': '%', '**=': '**',
                            '<<=': '<<', '>>=': '>>', '>>>=': '>>>', '&=': '&', '^=': '^', '|=': '|'
                        };
                        const binary_op = operator_map[node.operator];
                        if (!binary_op) throw new NotImplementedException(node.operator);

                        // Get representation for current_value
                        // If current_value has no node/value (unknown tainted value), use the formatted member expression
                        let current_value_repr;
                        if (!current_value.hasOwnProperty('node') && !current_value.hasOwnProperty('value') && current_value.isTainted) {
                            current_value_repr = formatted_node;
                        } else {
                            current_value_repr = get_repr(current_value);
                        }

                        assigned_value = {
                            node: t.binaryExpression(binary_op, current_value_repr, get_repr(right_id)),
                            isTainted: true
                        };
                    }

                    // Perform the assignment
                    if (root_identifier) {
                        ctx.environment.assignNestedMemberProperty(
                            root_identifier,
                            property_path,
                            assigned_value,
                            formatted_node
                        );
                    } else {
                        (left_object.value)[left_property.value] = assigned_value;
                    }

                    return {
                        node: t.assignmentExpression(
                            node.operator,
                            formatted_node,
                            get_repr(right_id)
                        ),
                        isTainted: assigned_value.isTainted
                    };
                }

                let assigned_value: TaintedLiteral;
                let is_tainted: boolean;

                // Case 4: UNTAINTED[UNTAINTED] ?= TAINTED
                if (right_id.isTainted) {
                    is_tainted = true;

                    // For simple assignment, just use the tainted RHS
                    if (node.operator === '=') {
                        assigned_value = right_id;
                    } else {
                        // For compound operators, create binary expression: current_value OP tainted_rhs
                        const operator_map: { [key: string]: t.BinaryExpression['operator'] } = {
                            '+=': '+', '-=': '-', '*=': '*', '/=': '/', '%=': '%', '**=': '**',
                            '<<=': '<<', '>>=': '>>', '>>>=': '>>>', '&=': '&', '^=': '^', '|=': '|'
                        };
                        const binary_op = operator_map[node.operator];
                        if (!binary_op) throw new NotImplementedException(node.operator);

                        assigned_value = {
                            node: t.binaryExpression(binary_op, get_repr(current_value), right_id.node as t.Expression),
                            isTainted: true
                        };
                    }
                }
                // Case 5: UNTAINTED[UNTAINTED] ?= UNTAINTED
                else {
                    is_tainted = false;

                    // Compute the new value
                    const computed_value = resolveAssignmentExpression(node.operator, current_value?.value, right_id.value);
                    assigned_value = { value: computed_value, isTainted: false };
                }

                // Perform the assignment
                if (root_identifier) {
                    ctx.environment.assignNestedMemberProperty(
                        root_identifier,
                        property_path,
                        assigned_value,
                        formatted_node
                    );
                } else {
                    (left_object.value)[left_property.value] = assigned_value;
                }

                return {
                    node: t.assignmentExpression(
                        node.operator,
                        formatted_node,
                        get_repr(right_id)
                    ),
                    isTainted: is_tainted
                };
            }

        }

        // Function support

        /**
         * {
         *     id?: Identifier | null,
         *     params: Array<Identifier | Pattern | RestElement>,
         *     body: BlockStatement,
         *     generator: boolean,
         *     async: boolean,
         *     declare?: boolean | null,
         *     predicate?: DeclaredPredicate | InferredPredicate | null,
         *     returnType?: TypeAnnotation | TSTypeAnnotation | Noop | null
         * }
         */
        // TODO: 
        // Correct implementation of `this` object
        // arguments is a list of mixed Tainted and Untainted variables
        // toString method on functions
        // Support all argument types (...args)
        if (t.isFunctionDeclaration(node)) {
            if (node.generator || node.async) throw new NotImplementedException("Generator or Async FunctionDeclaration is not supported");
            if (t.isRestElement(node.params[0]) || t.isPattern(node.params[0])) throw new NotImplementedException("RestElement and Patterns not supported for FunctionDeclarations");
            if (node.id && !t.isIdentifier(node.id)) throw new NotImplementedException(`FunctionDeclaration ID is of type ${typeof node.id} which is not supported`)

            let name = node.id ? node.id.name : null; // Return FunctionDeclaration if name is null

            // Function implementation
            const params = (node.params as Array<t.Identifier>).map((param) => param.name); // For later: Convert to TaintLiteral?
            const self = this; // Save the state of `this` beforehand, any future uses of `this` will be referenced with `self`
            const parent_env = ctx.environment; // Runner will be set in a temporary environment
            
            // This function will encapsulate the functionality of the actual function, note that this is not the code that is being simplified, but simply used to be executed
            const runner = function(args: Array<TaintedLiteral>, parent_env: Environment, thisValue?: any) {

                // Define parameters
                const activation_record: Map<string, TaintedLiteral | IArguments> = new Map();
                for (let i=0;i<params.length;i++) {
                    activation_record.set(params[i], args[i]) // arguments should be of type TaintLiteral when executed
                }

                function arguments_wrapper(_: any) {return arguments;}
                activation_record.set('arguments', {
                    // Ommit value of arguments if it is assumed to be tainted; reserved for future work
                    // value: arguments_wrapper(args),
                    node: t.identifier('arguments'),
                    isTainted: true // Assume arguments are tainted
                });

                // Hoist all var declarations in the function body
                if (t.isBlockStatement(node.body)) {
                    const hoistedVars = self.collectHoistedVars(node.body.body);
                    hoistedVars.forEach(varName => {
                        // Only hoist if not already a parameter
                        if (!params.includes(varName) && varName !== 'arguments') {
                            activation_record.set(varName, {
                                value: undefined,
                                isTainted: false
                            });
                        }
                    });
                }

                // Add new ExecutionContext
                const env = new Environment(activation_record, parent_env, false, false);

                // Use the explicitly passed thisValue (object for method calls, undefined for standalone)
                const exec_ctx = new ExecutionContext(thisValue, env, 'FunctionExpression');
                self.callstack.push(exec_ctx);

                self.returnValue = {
                    value: null,
                    isTainted: false
                };
                
                const initial_return_stmt_flag = self.return_stmt_flag;
                self.return_stmt_flag = true; // Enable this so that code does not dupe
                self.eval(node.body, exec_ctx); // Executes block
                self.return_stmt_flag = initial_return_stmt_flag;

                // Remove ExecutionContext (only if it hasn't been popped by a return statement)
                self.safe_pop_context(exec_ctx);

                // If there was a return in a tainted environment, the return value is uncertain
                if (env.taint_parent_writes) {
                    self.returnValue.isTainted = true;
                }

                // Always return the returnValue
                // NewExpression handler will decide whether to use returnValue or the new instance
                return self.returnValue;
            }
            if (name) {
                ctx.environment.declare(name);
                ctx.environment.assign(name, {
                    node: t.identifier(name),
                    value: runner,
                    isTainted: false // technically function isn't tainted, but the value when executed may be
                })
            }

            // Build body: Must be simplified - Should be ran in isolation

            // Create parameters
            const record: Map<string, TaintedLiteral> = new Map();
            for (let param of params) {
                record.set(param, {
                    node: t.identifier(param),
                    isTainted: true // parameters are tainted
                })
            }
            record.set('arguments', {
                value: arguments,
                isTainted: true // parameters are tainted
            });

            // Ran in isolation => parent_env = null
            const env = new Environment(record, null, false, false, true);
            const exec_ctx = new ExecutionContext(undefined, env, 'FunctionDeclaration');
            self.callstack.push(exec_ctx);

            // Run block in isolation
            const initial_return_stmt_flag = self.return_stmt_flag;
            self.return_stmt_flag = true; // returns the block instead of result
            const body = self.eval(node.body, exec_ctx) as t.BlockStatement;
            self.return_stmt_flag = initial_return_stmt_flag;

            // Remove ExecutionContext
            self.safe_pop_context(exec_ctx);

            // Adding function to AST
            const func_decl = t.functionDeclaration(
                name ? t.identifier(name) : null,
                node.params,
                body || t.blockStatement([])
            )
            return name ? self.append_ast(func_decl) : func_decl;
        }

        /**
         *    id?: Identifier | null,
         *    params: Array<Identifier | Pattern | RestElement>,
         *    body: BlockStatement,
         *    generator: boolean,
         *    async: boolean,
         *    predicate?: DeclaredPredicate | InferredPredicate | null
         *}
         */
        // TODO: 
        // Correct implementation of `this` object
        // arguments is a list of mixed Tainted and Untainted variables
        // toString method on functions
        // Support all argument types (...args)
        if (t.isFunctionExpression(node)) {
            if (node.generator || node.async) throw new NotImplementedException("Generator or Async FunctionExpression is not supported");
            if (t.isRestElement(node.params[0]) || t.isPattern(node.params[0])) throw new NotImplementedException("RestElement and Patterns not supported for FunctionExpressions");

            let name = node.id ? node.id.name : null;

            // Function implementation
            const params = (node.params as Array<t.Identifier>).map((param) => param.name);
            const self = this;
            const parent_env = ctx.environment;

            // Runner function (same as FunctionDeclaration)
            const runner = function(args: Array<TaintedLiteral>, parent_env: Environment, thisValue?: any) {
                const activation_record: Map<string, TaintedLiteral | IArguments> = new Map();
                for (let i = 0;i < params.length; i++) {
                    activation_record.set(params[i], args[i]);
                }

                activation_record.set('arguments', {
                    node: t.identifier('arguments'),
                    isTainted: true
                });

                // Hoist all var declarations in the function body
                if (t.isBlockStatement(node.body)) {
                    const hoistedVars = self.collectHoistedVars(node.body.body);
                    hoistedVars.forEach(varName => {
                        // Only hoist if not already a parameter
                        if (!params.includes(varName) && varName !== 'arguments') {
                            activation_record.set(varName, {
                                value: undefined,
                                isTainted: false
                            });
                        }
                    });
                }

                const env = new Environment(activation_record, parent_env, false, false);
                // Use the explicitly passed thisValue
                const exec_ctx = new ExecutionContext(thisValue, env, 'FunctionExpression');
                self.callstack.push(exec_ctx);

                self.returnValue = {
                    value: null,
                    isTainted: false
                };

                const initial_return_stmt_flag = self.return_stmt_flag;
                self.return_stmt_flag = true;
                self.eval(node.body, exec_ctx);
                self.return_stmt_flag = initial_return_stmt_flag;

                // Remove ExecutionContext (only if it hasn't been popped by a return statement)
                self.safe_pop_context(exec_ctx);

                // If there was a return in a tainted environment, the return value is uncertain
                if (env.taint_parent_writes) {
                    self.returnValue.isTainted = true;
                }

                // Always return the returnValue
                // NewExpression handler will decide whether to use returnValue or the new instance
                return self.returnValue;
            }

            // Build simplified body
            const record: Map<string, TaintedLiteral> = new Map();
            for (let param of params) {
                record.set(param, {
                    node: t.identifier(param),
                    isTainted: true
                })
            }
            record.set('arguments', {
                node: t.identifier('arguments'),
                isTainted: true
            });

            const env = new Environment(record, null, false, false, true);
            const exec_ctx = new ExecutionContext(undefined, env, 'FunctionExpression');
            self.callstack.push(exec_ctx);

            const initial_return_stmt_flag = self.return_stmt_flag;
            self.return_stmt_flag = true;
            const body = self.eval(node.body, exec_ctx) as t.BlockStatement;
            self.return_stmt_flag = initial_return_stmt_flag;

            self.safe_pop_context(exec_ctx);

            // Return as TaintedLiteral with the runner function
            const func_expr = t.functionExpression(
                name ? t.identifier(name) : null,
                node.params,
                body || t.blockStatement([])
            );

            return {
                node: func_expr,
                value: runner,
                isTainted: false
            };
        }

        /**
         * ArrowFunctionExpression
         * {
         *     params: Array<Identifier | Pattern | RestElement>,
         *     body: BlockStatement | Expression,
         *     async: boolean,
         *     expression: boolean
         * }
         *
         * Key differences from FunctionExpression:
         * - Lexical `this`: inherits `this` from the enclosing scope (not its own)
         * - No `arguments` object: does not create its own `arguments`
         * - Expression body: `(x) => x + 1` has body as Expression, not BlockStatement
         * - Always anonymous (no `id` field)
         */
        if (t.isArrowFunctionExpression(node)) {
            if (node.async) throw new NotImplementedException("Async ArrowFunctionExpression is not supported");

            const params = (node.params as Array<t.Identifier>).map((param) => param.name);
            const self = this;

            // --- Phase B: Runner (for execution during analysis) ---
            // Arrow functions are true closures: they capture BOTH `this` and the
            // enclosing scope at definition time. Unlike regular functions whose
            // runner uses the caller-provided parent_env, arrow function runners
            // use the environment where the arrow was defined.
            const captured_this = ctx.thisValue;
            const captured_env = ctx.environment;

            const runner = function(args: Array<TaintedLiteral>, _parent_env: Environment, _thisValue?: any) {
                const activation_record: Map<string, TaintedLiteral> = new Map();
                for (let i = 0; i < params.length; i++) {
                    activation_record.set(params[i], args[i]);
                }
                // Arrow functions do NOT have their own `arguments` — they inherit
                // from the enclosing function scope. We intentionally do NOT set
                // `arguments` in the activation record so that resolution falls
                // through to the parent environment.

                // Hoist var declarations (only for block body)
                if (t.isBlockStatement(node.body)) {
                    const hoistedVars = self.collectHoistedVars(node.body.body);
                    hoistedVars.forEach(varName => {
                        if (!params.includes(varName)) {
                            activation_record.set(varName, {
                                value: undefined,
                                isTainted: false
                            });
                        }
                    });
                }

                // Use captured_env (lexical scope), not the caller-provided parent_env
                const env = new Environment(activation_record, captured_env, false, false);
                // Use captured_this (lexical), not the caller-provided thisValue
                const exec_ctx = new ExecutionContext(captured_this, env, 'FunctionExpression');
                self.callstack.push(exec_ctx);

                self.returnValue = {
                    value: null,
                    isTainted: false
                };

                const initial_return_stmt_flag = self.return_stmt_flag;
                self.return_stmt_flag = true;

                if (t.isBlockStatement(node.body)) {
                    // Block body: { return x; }
                    self.eval(node.body, exec_ctx);
                } else {
                    // Expression body: (x) => x + 1
                    // The expression's value IS the return value
                    self.returnValue = self.eval(node.body, exec_ctx) as TaintedLiteral;
                }

                self.return_stmt_flag = initial_return_stmt_flag;
                self.safe_pop_context(exec_ctx);

                if (env.taint_parent_writes) {
                    self.returnValue.isTainted = true;
                }

                return self.returnValue;
            }

            // --- Phase A: Simplification (for AST output) ---
            const record: Map<string, TaintedLiteral> = new Map();
            for (let param of params) {
                record.set(param, {
                    node: t.identifier(param),
                    isTainted: true
                });
            }
            // No `arguments` in the isolation record either — arrow functions
            // don't have their own arguments object

            const env = new Environment(record, null, false, false, true);
            const exec_ctx = new ExecutionContext(undefined, env, 'FunctionExpression');
            self.callstack.push(exec_ctx);

            const initial_return_stmt_flag = self.return_stmt_flag;
            self.return_stmt_flag = true;

            let simplified_body: t.BlockStatement | t.Expression;
            if (t.isBlockStatement(node.body)) {
                simplified_body = self.eval(node.body, exec_ctx) as t.BlockStatement;
            } else {
                // Expression body — simplify the expression
                const expr_result = self.eval(node.body, exec_ctx) as TaintedLiteral;
                simplified_body = get_repr(expr_result);
            }

            self.return_stmt_flag = initial_return_stmt_flag;
            self.safe_pop_context(exec_ctx);

            const arrow_expr = t.arrowFunctionExpression(
                node.params,
                simplified_body
            );

            return {
                node: arrow_expr,
                value: runner,
                isTainted: false
            };
        }

        /**
         * {
         *     callee: Expression | Super | V8IntrinsicIdentifier,
         *     arguments: Array<Expression | SpreadElement | ArgumentPlaceholder>,
         *     optional?: boolean | null,
         *     typeArguments?: TypeParameterInstantiation | null,
         *     typeParameters?: TSTypeParameterInstantiation | null
         * }
         */
        // Note: Embed tainted variables in the sequence expression
        // Despite being tainted, they still have a visual representation
        if (t.isCallExpression(node)) {
            // Determine thisValue for the function call
            let thisValue: any = undefined; // Default for standalone calls

            // If callee is a MemberExpression, extract the object for implicit binding
            if (t.isMemberExpression(node.callee) || t.isOptionalMemberExpression(node.callee)) {
                const object_tl = this.eval(node.callee.object, ctx) as TaintedLiteral;
                // Use the object's value as thisValue (even if object is tainted, we use its value)
                thisValue = object_tl.value;
            }

            // Evaluate the callee to get the function
            const callee_tl = this.eval(node.callee, ctx) as TaintedLiteral;

            // If callee is tainted, return tainted call expression
            if (callee_tl.isTainted) {
                return {
                    node: node,
                    isTainted: true
                };
            }

            // Evaluate arguments
            const args = node.arguments.map((n) => this.eval(n, ctx) as TaintedLiteral);

            // Implementing .apply, .call, and .bind manually
            let result: TaintedLiteral;
            const func = callee_tl.value as Function;

            // Helper: safely call a runner function. If the runner crashes with a
            // runtime error (e.g., TypeError from calling methods on null/undefined
            // browser globals), treat the result as tainted rather than crashing the
            // entire deobfuscation. This is consistent with the paper's taint model:
            // values that cannot be statically determined are tainted.
            const safeRunnerCall = (fn: Function, runnerArgs: Array<TaintedLiteral>, parentEnv: Environment, thisVal?: any): TaintedLiteral => {
                try {
                    return fn(runnerArgs, parentEnv, thisVal);
                } catch (err: any) {
                    // Re-throw deobfuscator-internal errors — these are bugs
                    if (err instanceof DeobfuscatorException) throw err;
                    // Runtime errors from the analyzed program mean the value is
                    // indeterminate — treat as tainted
                    return {
                        node: t.callExpression(
                            node.callee as t.Expression,
                            args.map((arg) => get_repr(arg))
                        ),
                        isTainted: true
                    };
                }
            };

            if (t.isMemberExpression(node.callee) && !node.callee.computed) {
                const methodName = (node.callee.property as t.Identifier).name;

                if (methodName === 'apply' || methodName === 'call' || methodName === 'bind') {
                    // Get the actual function being called (the object of the member expression)
                    const func_obj_tl = this.eval(node.callee.object, ctx) as TaintedLiteral;
                    const actual_func = func_obj_tl.value as Function;

                    if (methodName === 'apply') {
                        // apply(thisArg, argsArray)
                        const thisArg = args[0]?.value;
                        const argsArray = args[1]?.value || [];

                        // Convert argsArray to TaintedLiterals if needed
                        const tainted_args = Array.isArray(argsArray)
                            ? argsArray.map(arg => arg?.isTainted !== undefined ? arg : { value: arg, isTainted: false })
                            : [];

                        result = safeRunnerCall(actual_func, tainted_args, ctx.environment, thisArg);
                    } else if (methodName === 'call') {
                        // call(thisArg, arg1, arg2, ...)
                        const thisArg = args[0]?.value;
                        const call_args = args.slice(1);
                        result = safeRunnerCall(actual_func, call_args, ctx.environment, thisArg);
                    } else { // bind
                        // bind(thisArg, arg1, arg2, ...) - returns a new function with bound this and partial args
                        const boundThisArg = args[0]?.value;
                        const boundArgs = args.slice(1);

                        // Create a new bound function
                        const bound_func = function(callArgs: Array<TaintedLiteral>, parent_env: Environment, _thisValue?: any) {
                            // Combine bound args with call-time args
                            const combined_args = [...boundArgs, ...callArgs];
                            // Call the original function with the bound thisValue
                            return actual_func(combined_args, parent_env, boundThisArg);
                        };

                        // For .bind(), we return the simplified call expression directly
                        // (not a sequence expression) because bind returns a function
                        const simplified_bind_call = t.callExpression(
                            node.callee,
                            args.map((arg) => get_repr(arg))
                        );

                        // Return with node representation and the bound function value
                        return {
                            node: simplified_bind_call,
                            value: bound_func,
                            isTainted: false
                        };
                    }
                } else {
                    // Regular function call (our runner functions)
                    result = safeRunnerCall(func, args, ctx.environment, thisValue);
                }
            } else {
                // Regular function call (our runner functions)
                result = safeRunnerCall(func, args, ctx.environment, thisValue);
            }

            // Rebuild the call expression with simplified arguments.
            // For FunctionExpression/ArrowFunctionExpression callees (IIFEs), use the
            // simplified callee so the Phase A body with constant-folded expressions
            // appears in the output. For other callees (identifiers, member expressions),
            // use the original node to preserve the call structure.
            const simplified_callee = (
                t.isFunctionExpression(node.callee) || t.isArrowFunctionExpression(node.callee)
            ) ? get_repr(callee_tl) : (node.callee as t.Expression);
            const simplified_call = t.callExpression(
                simplified_callee,
                args.map((arg) => get_repr(arg))
            );

            // Return as sequence expression if untainted
            if (!result.isTainted) {
                // If the return value is a function (e.g., curried arrow returning
                // another arrow), use the call expression as the node directly — we
                // can't serialize a JS function to a literal AST node.
                if (typeof result.value === 'function') {
                    return {
                        node: simplified_call,
                        value: result.value,
                        isTainted: false
                    };
                }

                const seq_expr = t.sequenceExpression([
                    simplified_call,
                    // Do not use get_repr since we do not want the
                    // nodal representation, just the pure Literal value
                    Value(result.value)
                ]);
                return {
                    node: seq_expr,
                    value: result.value,
                    isTainted: false
                }
            }

            // Return value is tainted
            return {
                node: simplified_call,
                value: result.value,
                isTainted: true
            };
        }

        /**
         * {
         *     callee: Expression,
         *     arguments: Array<Expression | SpreadElement>,
         *     optional?: boolean | null
         * }
         */
        if (t.isNewExpression(node)) {
            // Evaluate the constructor function
            const constructor_tl = this.eval(node.callee, ctx) as TaintedLiteral;

            // Evaluate arguments
            const args = node.arguments.map((n) => this.eval(n, ctx) as TaintedLiteral);

            // If constructor is tainted, return tainted new expression
            if (constructor_tl.isTainted) {
                const new_expr = t.newExpression(
                    node.callee,
                    args.map((arg) => get_repr(arg))
                )
                return {
                    node: new_expr,
                    isTainted: true
                };
            }

            // Create a new empty object that will be `this`
            const newInstance: any = {};

            if (!(constructor_tl.value instanceof Function)) {
                throw new NotImplementedException('Constructors that are not functions are not supported');
            }

            // Call the constructor with the new object as `this`
            const constructor_func = constructor_tl.value as Function;
            const result: TaintedLiteral = constructor_func(args, ctx.environment, newInstance);

            // Handle constructor return value:
            // - If constructor returns an object, use that
            // - If constructor returns a primitive (or nothing), use the newInstance
            let finalInstance: any;
            if (result.value !== null && typeof result.value === 'object') {
                // Constructor returned an object - use it
                finalInstance = result.value;
            } else {
                // Constructor returned primitive or undefined - use newInstance
                finalInstance = newInstance;
            }

            // Rebuild the new expression with simplified arguments
            const simplified_new = t.newExpression(
                node.callee,
                args.map((arg) => get_repr(arg))
            );

            // Return the instance
            return {
                node: simplified_new,
                value: finalInstance,
                isTainted: false
            };
        }

        /**
         * {
         *     argument?: Expression | null
         * }
         */
        if (t.isReturnStatement(node)) {
            const RETURNABLE_STATEMENTS = ['FunctionDeclaration', 'FunctionExpression', 'ObjectMethod']
            if (node.argument) this.returnValue = this.eval(node.argument, ctx) as TaintedLiteral;

            // Find the function context we're returning from
            let func_exec_ctx: ExecutionContext | undefined;
            for (let i = this.callstack.length - 1; i >= 0; i--) {
                if (RETURNABLE_STATEMENTS.includes(this.callstack[i].type)) {
                    func_exec_ctx = this.callstack[i];
                    break;
                }
            }

            if (!func_exec_ctx) {
                throw new Error("ReturnStatement outside of function");
            }

            // Check if there's ANY tainted environment between current context and function context
            let inTaintedEnv = false;
            for (let i = this.callstack.length - 1; i >= 0; i--) {
                if (this.callstack[i] === func_exec_ctx) break;
                if (this.callstack[i].environment.is_tainted()) {
                    inTaintedEnv = true;
                    break;
                }
            }

            if (!inTaintedEnv) {
                // Untainted environment - actually break out of execution
                // Pop contexts until we escape the function context
                while (this.callstack.length > 0) {
                    const top = this.callstack.pop();
                    if (!top || RETURNABLE_STATEMENTS.includes(top.type)) {
                        break; // Stop after popping the function context
                    }
                }
            } else {
                // Tainted environment - pop contexts until we find a tainted environment
                while (!(this.callstack.pop() as ExecutionContext).environment.is_tainted());

                // Mark function environment to taint subsequent writes
                func_exec_ctx.environment.taint_parent_writes = true;
            }

            // Add to AST
            const return_arg = node.argument ? get_repr(this.returnValue) : null;
            const return_stmt = t.returnStatement(return_arg);
            return this.append_ast(return_stmt);
        }


        // Error Support

        /**
         * {
         *     block: BlockStatement,
         *     handler?: {
         *         param?: Identifier | ArrayPattern | ObjectPattern | null,
         *         body: BlockStatement
         *     },
         *     finalizer?: BlockStatement | null
         * }
         */
        // Note: Do not test ReferenceException -> Assumed to be automatically tainted!
        // Note: Need to copy tainted environment state beforehand to run the finally statement
        if (t.isTryStatement(node)) {

            let simplified_try_block, simplified_catch_block, simplified_finalizer;

            const callstack_snapshot = [...this.callstack]; // For finalizer evaluation

            // -------------------- TryStatement --------------------
            // First, we simplify the block
            let isolatedCtx = new ExecutionContext(
                ctx.thisValue,
                new Environment(new Map(), ctx.environment, true, false), // taint_parent_writes = true
                "TryStatement"
            )

            this.callstack.push(isolatedCtx);

            // Execute the block
            simplified_try_block = this.eval_as_stmt(node.block, isolatedCtx) as t.BlockStatement;

            this.safe_pop_context(isolatedCtx);

            // -------------------- CatchStatement --------------------
            // Now, we simplify the except block in a similar fashion

            if (node.handler) {

                isolatedCtx = new ExecutionContext(
                    ctx.thisValue,
                    new Environment(new Map(), ctx.environment, true, false), // taint_parent_writes = true
                    "CatchStatement"
                )

                this.callstack.push(isolatedCtx);

                if (node.handler.param) {
                    switch (node.handler.param.type) {
                        case 'Identifier':
                            let identity = node.handler.param as t.Identifier;
                            // Assign the value to whatever context it exists in -> Taints variable in all reachable contexts
                            isolatedCtx.environment.declare(identity.name); // identifier is block scoped!
                            isolatedCtx.environment.assign(identity.name,
                                {
                                    node: node.handler.param,
                                    isTainted: true

                                }
                            )
                            break;
                        case 'ObjectPattern':
                        case 'ArrayPattern':
                            this.eval_as_stmt(t.assignmentExpression(
                                '=',
                                node.handler.param,
                                t.identifier('thisIdentifierWillNotBeFoundAndIsTainted')
                            ), isolatedCtx);
                            break;
                        }
                }

                // Execute the block
                simplified_catch_block = this.eval_as_stmt(node.handler.body, isolatedCtx) as t.BlockStatement;

                this.safe_pop_context(isolatedCtx);
            }

            // -------------------- FinallyStatement --------------------
            // CRITICAL: Finalizer MUST execute even if try/catch broke out of context
            // This matches JavaScript semantics where finally always runs
            if (node.finalizer) {
                // If try block broke out of context, we need to temporarily restore callstack
                // to evaluate the finalizer, then break out again

                const before_finalizer = [...this.callstack];

                // Restore context for finalizer evaluation
                this.callstack = callstack_snapshot;

                simplified_finalizer = this.eval_as_stmt(node.finalizer, ctx) as t.BlockStatement;

                // Restore broken state by reverting callstack
                this.callstack = before_finalizer;

                // Execute the finally block's side effects against the REAL parent
                // environment. The finally block is guaranteed to run in JavaScript,
                // so its variable assignments are deterministic, not conditional.
                // Without this, writes get intercepted by taint wrappers from
                // containing loops/branches and the values are lost.
                // We walk UP the environment chain to find the first non-tainted
                // environment and apply the writes there.
                let target_env = ctx.environment;
                while (target_env.taint_parent_writes && target_env.getParent()) {
                    target_env = target_env.getParent() as Environment;
                }

                // Re-evaluate the finalizer body for side effects in the real scope.
                // We do this separately from the AST simplification above because
                // the AST pass may run in tainted isolation, but the side effects
                // must reach the actual parent scope.
                const side_effect_env = new Environment(new Map(), target_env, false, false);
                const side_effect_ctx = new ExecutionContext(ctx.thisValue, side_effect_env, 'TryStatement');
                this.callstack.push(side_effect_ctx);

                const saved_flag = this.return_stmt_flag;
                this.return_stmt_flag = true;
                this.eval(node.finalizer, side_effect_ctx);
                this.return_stmt_flag = saved_flag;

                this.safe_pop_context(side_effect_ctx);
            }


            const try_stmt = t.tryStatement(
                simplified_try_block,
                node.handler && simplified_catch_block ? t.catchClause(
                    node.handler.param,
                    simplified_catch_block
                ) : null,
                simplified_finalizer ?? null
            );
            return this.append_ast(try_stmt);
        }

        // Jump Statements
        /**
         * {
         *     label: Identifier,
         *     body: Statement
         * }
         */
        if (t.isLabeledStatement(node)) {
            const label = node.label.name; // Label is always an identifier

            // Execution Phase

            // Create new ExecutionContext with the label set
            const env = new Environment(new Map(), ctx.environment);
            const exec_ctx = new ExecutionContext(undefined, env, "LabeledStatement", label);
            this.callstack.push(exec_ctx);

            const body = this.eval_as_stmt(node.body, exec_ctx)

            if (exec_ctx == this.callstack[this.callstack.length - 1]) { // If the Label was not broken out of, it should still be on callstack
                this.callstack.pop();
            }

            // If body is empty, don't add labeled statement
            if (!body) {
                return;
            }

            // AST Phase
            const labeled_stmt = t.labeledStatement(
                t.identifier(label),
                (body as t.Statement)
            )


            return this.append_ast(labeled_stmt);
        }

        if (t.isThrowStatement(node)) {
            const arg = this.eval(node.argument, ctx) as TaintedLiteral;

            // Try to find a TryStatement
            let closest_try_stmt = null;
            for (let i = this.callstack.length - 1; i >= 0; i--) {
                closest_try_stmt = this.callstack[i];
                if (closest_try_stmt.type === "TryStatement") {
                    break;
                }
            }

            // Not tainted
            if (!ctx.environment.is_tainted_environment(closest_try_stmt?.environment)) {
                if (arg.isTainted) {
                    const { code } = generate(get_repr(arg), {
                        retainLines: false,
                        compact: true,
                        comments: true
                    })
                    throw new Error(`A tainted exception occurred while deobfuscating: ${code}`);
                } else {
                    throw arg.value
                }
            }

            // Tainted Environment -> Just return node
            const throw_stmt = t.throwStatement(get_repr(arg));
            const ret = this.append_ast(throw_stmt);
            return ret;
        }

        /**
         * {
         *     label?: Identifier | null
         * }
         */
        if (t.isBreakStatement(node)) {
            const BREAKABLE_ENVIRONMENTS = ['ForOfStatement', 'ForInStatement', 'SwitchCase', 'ForStatement', 'DoWhileStatement', 'WhileStatement', 'LabeledStatement']
            
            // 1. Find loop's ExecutionContext being broken out of
            let label = node.label?.name;
            let break_exec_ctx: ExecutionContext | undefined;
            for (let i = this.callstack.length - 1; i >= 0; i--) {
                if ((label && this.callstack[i]?.name === label) || 
                    (!label && BREAKABLE_ENVIRONMENTS.includes(this.callstack[i]?.type))
                    ) {
                    break_exec_ctx = this.callstack[i];
                    break;
                }
            }

            if (typeof break_exec_ctx === 'undefined') {
                throw new ReferenceException(`LabelStatement: ${label}`);
            }
            
            if (!ctx.environment.is_tainted_environment(break_exec_ctx.environment.getParent())) { // Non-tainted Environment
                if (label) { // Keep removing environments until label is hit
                    while ((this.callstack.pop() as ExecutionContext)?.name !== label) {
                        if (this.callstack.length === 0) {
                            throw new ReferenceException(`LabelStatement: ${label}`);
                        }
                    }

                    return;
                } else { // Untainted environment - Keep removing environments until a BREAKABLE ENVIRONMENT is hit
                    while (!BREAKABLE_ENVIRONMENTS.includes((this.callstack.pop() as ExecutionContext)?.type)) {
                        if (this.callstack.length === 0) {
                            throw new Error("`break` Statement called outside of a loop");
                        }
                    }

                    return;
                }
            } else { // Tainted Environment
                // Since we are in a tainted environment:
                // 1. Break out of contexts until out of tainted environment
                // 2. Taint the target AND all intermediate loop/label contexts
                //    (so nested loops stop unrolling and preserve their structure)
                // 3. Add break statement
                while (!(this.callstack.pop() as ExecutionContext).environment.is_tainted());

                // Taint all contexts from current position up to (and including) the target
                for (let i = this.callstack.length - 1; i >= 0; i--) {
                    this.callstack[i].environment.taint_parent_writes = true;
                    if (this.callstack[i] === break_exec_ctx) break;
                }

                const break_stmt = t.breakStatement(
                    label ? t.identifier(label) : null
                )

                return this.append_ast(break_stmt);
            }
        }

        if (t.isContinueStatement(node)) {
            const CONTINUABLE_ENVIRONMENTS = ['ForOfStatement', 'ForInStatement', 'ForStatement', 'DoWhileStatement', 'WhileStatement', 'LabeledStatement']

            // 1. Find loop's ExecutionContext being continued
            let label = node.label?.name;
            let continue_exec_ctx: ExecutionContext | undefined;
            for (let i = this.callstack.length - 1; i >= 0; i--) {
                if (label && this.callstack[i]?.name === label) {
                    // Found a labeled statement - the actual loop is at i+1
                    continue_exec_ctx = this.callstack[i + 1];
                    break;
                } else if (!label && CONTINUABLE_ENVIRONMENTS.includes(this.callstack[i]?.type)) {
                    // Found an unlabeled loop
                    continue_exec_ctx = this.callstack[i];
                    break;
                }
            }

            if (typeof continue_exec_ctx === 'undefined') {
                throw new ReferenceException(`LabelStatement: ${label}`);
            }

            if (!ctx.environment.is_tainted_environment(continue_exec_ctx.environment.getParent())) { // Non-tainted Environment
                // Set target to the actual loop to continue
                this.flags.continue_target = continue_exec_ctx;

                // Pop contexts including the loop context (same as break)
                if (label) {
                    while ((this.callstack.pop() as ExecutionContext)?.name !== label) {
                        if (this.callstack.length === 0) {
                            throw new ReferenceException(`LabelStatement: ${label}`);
                        }
                    }
                } else {
                    while (!CONTINUABLE_ENVIRONMENTS.includes((this.callstack.pop() as ExecutionContext)?.type)) {
                        if (this.callstack.length === 0) {
                            throw new Error("`continue` Statement called outside of a loop");
                        }
                    }
                }

                return;
            } else { // Tainted Environment
                while (!(this.callstack.pop() as ExecutionContext).environment.is_tainted());

                continue_exec_ctx.environment.taint_parent_writes = true; // Taint the environment just before this

                const continue_stmt = t.continueStatement(
                    label ? t.identifier(label) : null
                )

                return this.append_ast(continue_stmt);
            }
        }

        // Loops
        /**
         * {
         *     test: Expression,
         *     body: Statement
         * }
         */
        if (t.isWhileStatement(node)) {
            // Execute loop
            let test = this.eval(node.test, ctx) as TaintedLiteral;

            // Untainted While Loop
            let block_stmts: t.Statement[] = [];

            const env_1 = new Environment(new Map(), ctx.environment, false, false, false);
            const exec_ctx_1 = new ExecutionContext(undefined, env_1, 'WhileStatement');
            this.callstack.push(exec_ctx_1);

            for (let _unroll = 0; !test.isTainted && !exec_ctx_1.environment.is_tainted() && test.value && _unroll < MAX_UNROLL_ITERATIONS; _unroll++) {

                // Evaluate Block
                const evaluated_block = this.eval_as_stmt(node.body, exec_ctx_1) as t.BlockStatement | undefined;

                // Only push non-empty blocks
                if (evaluated_block) {
                    block_stmts.push(evaluated_block);
                }

                if (exec_ctx_1 !== this.callstack[this.callstack.length - 1]) {
                    // Context was popped - either break or continue
                    if (this.flags.continue_target === exec_ctx_1) {
                        // Continue targeting this loop: re-push context and continue loop
                        this.flags.continue_target = null;
                        this.callstack.push(exec_ctx_1);
                    } else {
                        // Break, return, or continue targeting outer loop: exit this loop
                        break;
                    }
                }

                test = this.eval(node.test, ctx) as TaintedLiteral; // Re-evaluate test
            }

            this.safe_pop_context(exec_ctx_1);

            // Tainted While Loop
            if (test.isTainted || exec_ctx_1.environment.is_tainted()) {
                // We must update unchanged_variables through a first pass, then deobfuscate the code
                const env = new Environment(new Map(), ctx.environment, true, false, true);
                const exec_ctx = new ExecutionContext(undefined, env, 'WhileStatement');

                // Run block in isolation until the function is idempotent
                // This is because a variable may be write-tainted when referenced previously (and not tainted previously)
                let body!: t.BlockStatement;
                let test_stmt!: TaintedLiteral;
                for (let _idempotency_iter = 0; _idempotency_iter < MAX_IDEMPOTENCY_ITERATIONS; _idempotency_iter++) {
                    this.callstack.push(exec_ctx);

                    // Clear local environment to prevent infinite loops from persisting local values
                    env.getLocalRecord().clear();

                    const initial_return_stmt_flag = this.return_stmt_flag;
                    this.return_stmt_flag = true; // returns the block instead of result

                    const newbody = this.eval(node.body, exec_ctx) as t.BlockStatement;
                    this.return_stmt_flag = initial_return_stmt_flag;

                    // Remove ExecutionContext
                    this.safe_pop_context(exec_ctx);

                    // Evaluate test in parent context to avoid finding locally-stored variables
                    const new_test_stmt = this.eval(node.test, ctx) as TaintedLiteral;

                    // Check idempotency
                    // @ts-ignore
                    if (body && test_stmt && t.isNodesEquivalent(body, newbody) && t.isNodesEquivalent(test_stmt.node, new_test_stmt.node)) {
                        break;
                    }
                    body = newbody;
                    test_stmt = new_test_stmt;
                }


                const while_stmt = t.whileStatement(
                    get_repr(test_stmt),
                    body
                );

                return this.append_ast(while_stmt);
            }

            // Not tainted
            if (block_stmts.length === 0) {
                return; // Empty loop - don't add anything to AST
            }

            const encapsulated_blocks = t.blockStatement(block_stmts);
            return this.append_ast(encapsulated_blocks);
        }

        /**
         * {
         *     test: Expression;
         *     body: Statement;
         * }
         */
        if (t.isDoWhileStatement(node)) {
            // Execute do-while loop - body executes at least once before test

            // Untainted Do-While Loop
            let block_stmts: t.Statement[] = [];

            const env_1 = new Environment(new Map(), ctx.environment, false, false, false);
            const exec_ctx_1 = new ExecutionContext(undefined, env_1, 'DoWhileStatement');
            this.callstack.push(exec_ctx_1);

            // Execute body at least once
            let test: TaintedLiteral = { value: true, isTainted: false }; // Initialize for do-while, will be overwritten
            let _unroll_do = 0;
            do {
                // Evaluate Block
                const evaluated_block = this.eval_as_stmt(node.body, exec_ctx_1) as t.BlockStatement | undefined;

                // Only push non-empty blocks
                if (evaluated_block) {
                    block_stmts.push(evaluated_block);
                }

                if (exec_ctx_1 !== this.callstack[this.callstack.length - 1]) {
                    // Context was popped - either break or continue
                    if (this.flags.continue_target === exec_ctx_1) {
                        // Continue targeting this loop: re-push context and continue loop
                        this.flags.continue_target = null;
                        this.callstack.push(exec_ctx_1);
                    } else {
                        // Break, return, or continue targeting outer loop: exit this loop
                        break;
                    }
                }

                test = this.eval(node.test, ctx) as TaintedLiteral; // Evaluate test after body
            } while (!test.isTainted && !exec_ctx_1.environment.is_tainted() && test.value && ++_unroll_do < MAX_UNROLL_ITERATIONS);

            this.safe_pop_context(exec_ctx_1);

            // Tainted Do-While Loop
            if (test.isTainted || exec_ctx_1.environment.is_tainted()) {
                // We must update unchanged_variables through a first pass, then deobfuscate the code
                const env = new Environment(new Map(), ctx.environment, true, false, true);
                const exec_ctx = new ExecutionContext(undefined, env, 'DoWhileStatement');

                // Run block in isolation until the function is idempotent
                // This is because a variable may be write-tainted when referenced previously (and not tainted previously)
                let body!: t.BlockStatement;
                let test_stmt!: TaintedLiteral;
                for (let _idempotency_iter = 0; _idempotency_iter < MAX_IDEMPOTENCY_ITERATIONS; _idempotency_iter++) {
                    this.callstack.push(exec_ctx);

                    // Clear local environment to prevent infinite loops from persisting local values
                    env.getLocalRecord().clear();

                    const initial_return_stmt_flag = this.return_stmt_flag;
                    this.return_stmt_flag = true; // returns the block instead of result

                    const newbody = this.eval(node.body, exec_ctx) as t.BlockStatement;
                    this.return_stmt_flag = initial_return_stmt_flag;

                    // Remove ExecutionContext
                    this.safe_pop_context(exec_ctx);

                    // Evaluate test in parent context to avoid finding locally-stored variables
                    const new_test_stmt = this.eval(node.test, ctx) as TaintedLiteral;

                    // Check idempotency
                    // @ts-ignore
                    if (body && test_stmt && t.isNodesEquivalent(body, newbody) && t.isNodesEquivalent(test_stmt.node, new_test_stmt.node)) {
                        break;
                    }
                    body = newbody;
                    test_stmt = new_test_stmt;
                }

                const do_while_stmt = t.doWhileStatement(
                    get_repr(test_stmt),
                    body
                );

                return this.append_ast(do_while_stmt);
            }

            // Not tainted
            if (block_stmts.length === 0) {
                return; // Empty loop - don't add anything to AST
            }
            const encapsulated_blocks = t.blockStatement(block_stmts);
            return this.append_ast(encapsulated_blocks);
        }
        /**
         * {
         *     init?: VariableDeclaration | Expression | null;
         *     test?: Expression | null;
         *     update?: Expression | null;
         *     body: Statement;
         * }
         */
        if (t.isForStatement(node)) {
            // Execute for loop: for (init; test; update) body

            // Untainted For Loop
            let block_stmts: t.Statement[] = [];

            const env_1 = new Environment(new Map(), ctx.environment, false, false, false);
            const exec_ctx_1 = new ExecutionContext(undefined, env_1, 'ForStatement');
            this.callstack.push(exec_ctx_1);

            // Execute init and capture it for output
            let init_stmt: t.VariableDeclaration | t.ExpressionStatement | null = null;
            if (node.init) {
                const initial_return_stmt_flag = this.return_stmt_flag;
                this.return_stmt_flag = true;

                if (t.isVariableDeclaration(node.init)) {
                    // VariableDeclaration -> eval returns VariableDeclaration
                    init_stmt = this.eval(node.init, exec_ctx_1) as t.VariableDeclaration;
                } else {
                    // Expression -> eval returns TaintedLiteral, need to wrap in ExpressionStatement
                    const init_expr = this.eval(node.init, exec_ctx_1) as TaintedLiteral;
                    init_stmt = t.expressionStatement(get_repr(init_expr));
                }

                this.return_stmt_flag = initial_return_stmt_flag;
            }

            // Execute loop
            let test: TaintedLiteral = { value: true, isTainted: false }; // Default to true if no test
            if (node.test) {
                test = this.eval(node.test, exec_ctx_1) as TaintedLiteral;
            }

            for (let _unroll_for = 0; !test.isTainted && !exec_ctx_1.environment.is_tainted() && test.value && _unroll_for < MAX_UNROLL_ITERATIONS; _unroll_for++) {

                // Evaluate Block
                let evaluated_block = this.eval_as_stmt(node.body, exec_ctx_1) as t.BlockStatement | undefined;

                // Check if return/break/continue statement popped the context
                if (exec_ctx_1 !== this.callstack[this.callstack.length - 1]) {
                    if (this.flags.continue_target === exec_ctx_1) {
                        // Continue targeting this loop: re-push context and continue loop (skip update)
                        this.flags.continue_target = null;
                        this.callstack.push(exec_ctx_1);
                    } else {
                        // Break, return, or continue targeting outer loop: exit this loop
                        if (evaluated_block) {
                            block_stmts.push(evaluated_block);
                        }
                        break;
                    }
                }

                // Add update expression to the block if it exists (only if we didn't return/break/continue)
                if (node.update) {
                    const initial_return_stmt_flag = this.return_stmt_flag;
                    this.return_stmt_flag = true;
                    const update_expr = this.eval(node.update, exec_ctx_1) as TaintedLiteral;
                    this.return_stmt_flag = initial_return_stmt_flag;

                    // If block is empty, create a new one for the update
                    if (!evaluated_block) {
                        evaluated_block = t.blockStatement([]);
                    }

                    // Add update as expression statement to the block
                    evaluated_block.body.push(t.expressionStatement(get_repr(update_expr)));
                }

                // Only push non-empty blocks
                if (evaluated_block) {
                    block_stmts.push(evaluated_block);
                }

                // Re-evaluate test
                if (node.test) {
                    test = this.eval(node.test, exec_ctx_1) as TaintedLiteral;
                }
            }

            // Only pop if the context is still there (it might have been popped by a return statement)
            this.safe_pop_context(exec_ctx_1);

            // Tainted For Loop
            if (test.isTainted || exec_ctx_1.environment.is_tainted()) {
                // We must update unchanged_variables through a first pass, then deobfuscate the code
                const env = new Environment(new Map(), ctx.environment, true, false, true);
                const exec_ctx = new ExecutionContext(undefined, env, 'ForStatement');

                // Execute init in parent context so variables are accessible outside the loop
                let init_stmt: t.VariableDeclaration | t.Expression | null = null;
                if (node.init) {
                    const initial_return_stmt_flag = this.return_stmt_flag;
                    this.return_stmt_flag = true;

                    if (t.isVariableDeclaration(node.init)) {
                        // VariableDeclaration -> eval returns VariableDeclaration
                        init_stmt = this.eval(node.init, ctx) as t.VariableDeclaration;
                    } else {
                        // Expression -> eval returns TaintedLiteral, extract expression
                        const init_expr = this.eval(node.init, ctx) as TaintedLiteral;
                        init_stmt = get_repr(init_expr);
                    }

                    this.return_stmt_flag = initial_return_stmt_flag;
                }

                // Run block in isolation until the function is idempotent
                // This is because a variable may be write-tainted when referenced previously (and not tainted previously)
                let body: t.BlockStatement | undefined;
                let test_stmt: TaintedLiteral | undefined;
                let update_stmt: t.Expression | null = null;
                for (let _idempotency_iter = 0; _idempotency_iter < MAX_IDEMPOTENCY_ITERATIONS; _idempotency_iter++) {
                    this.callstack.push(exec_ctx);

                    // Clear local environment to prevent infinite loops from persisting local values
                    env.getLocalRecord().clear();

                    const initial_return_stmt_flag = this.return_stmt_flag;
                    this.return_stmt_flag = true; // returns the block instead of result

                    const newbody = this.eval(node.body, exec_ctx) as t.BlockStatement;
                    this.return_stmt_flag = initial_return_stmt_flag;

                    const new_test_stmt = node.test ? this.eval(node.test, ctx) as TaintedLiteral : { value: true, isTainted: false };
                    const new_update_stmt = node.update ? this.eval(node.update, exec_ctx) as TaintedLiteral : null;

                    // Remove ExecutionContext
                    this.safe_pop_context(exec_ctx);
                    

                    // Check idempotency
                    // @ts-ignore
                    const update_equal = (!update_stmt && !new_update_stmt) ||
                        (update_stmt && new_update_stmt && t.isNodesEquivalent(update_stmt, get_repr(new_update_stmt)));

                    if (body && test_stmt && t.isNodesEquivalent(body, newbody) &&
                        test_stmt.node && t.isNodesEquivalent(test_stmt.node, new_test_stmt.node) && update_equal) {
                        break;
                    }
                    body = newbody;
                    test_stmt = new_test_stmt;
                    update_stmt = new_update_stmt ? get_repr(new_update_stmt) : null;
                }

                const for_stmt = t.forStatement(
                    init_stmt,
                    test_stmt && (test_stmt.value !== true || test_stmt.isTainted) ? get_repr(test_stmt) : null,
                    update_stmt,
                    body as t.BlockStatement
                );

                return this.append_ast(for_stmt);
            }

            // Not tainted - prepend init statement to the block if it exists
            if (init_stmt) {
                block_stmts.unshift(init_stmt);
            }

            if (block_stmts.length === 0) {
                return; // Empty loop - don't add anything to AST
            }

            const encapsulated_blocks = t.blockStatement(block_stmts);
            return this.append_ast(encapsulated_blocks);
        }

        /**
         * {
         *     left: VariableDeclaration | LVal,
         *     right: Expression,
         *     body: Statement,
         *     await: boolean
         * }
         */
        // Note: Need to test when `left` is of type LVal
        if (t.isForOfStatement(node)) {
            const iterable = this.eval(node.right, ctx) as TaintedLiteral;

            // Untainted For-Of Loop - try iteration first
            let block_stmts: t.Statement[] = [];
            
            const env_1 = new Environment(new Map(), ctx.environment, false, false, false);
            const exec_ctx_1 = new ExecutionContext(undefined, env_1, 'ForOfStatement');
            this.callstack.push(exec_ctx_1);

            // Only iterate if iterable is not tainted
            if (!iterable.isTainted) {
                const iterator = iterable.value[Symbol.iterator]();
                let iteration_result = iterator.next();

                while (!iteration_result.done && !exec_ctx_1.environment.is_tainted()) {
                    // Get the iteration value (might be a TaintedLiteral or plain value)
                    // Note: .value is in reference to what is returned from .next(),
                    //  not indexing a TL
                    const iter_val = iteration_result.value as TaintedLiteral;

                    // Assign loop variable and emit assignment to output AST
                    let loop_var_assignment: t.ExpressionStatement | null = null;
                    if (t.isVariableDeclaration(node.left)) {
                        const id = (node.left.declarations[0].id as t.Identifier).name;
                        // With hoisting, the variable is already declared in parent scope
                        ctx.environment.assign(id, iter_val);
                        // Emit assignment so the variable is set in the output code
                        loop_var_assignment = t.expressionStatement(
                            t.assignmentExpression('=', t.identifier(id), get_repr(iter_val))
                        );
                    } else {
                        // For LVal (bare identifier), use AssignmentExpression pattern
                        let assignment_value = get_repr(iter_val);
                        const assignment = t.assignmentExpression('=', node.left as t.LVal, assignment_value);
                        this.eval(assignment, exec_ctx_1);
                        loop_var_assignment = t.expressionStatement(assignment);
                    }

                    // Evaluate body
                    const evaluated_block = this.eval_as_stmt(node.body, exec_ctx_1) as t.BlockStatement | undefined;

                    // Prepend loop variable assignment to the block
                    if (evaluated_block && loop_var_assignment) {
                        if (t.isBlockStatement(evaluated_block)) {
                            evaluated_block.body.unshift(loop_var_assignment);
                        }
                        block_stmts.push(evaluated_block);
                    } else if (loop_var_assignment) {
                        block_stmts.push(t.blockStatement([loop_var_assignment]));
                    } else if (evaluated_block) {
                        block_stmts.push(evaluated_block);
                    }

                    if (exec_ctx_1 !== this.callstack[this.callstack.length - 1]) {
                        // Context was popped - either break or continue
                        if (this.flags.continue_target === exec_ctx_1) {
                            // Continue targeting this loop: re-push context and continue loop
                            this.flags.continue_target = null;
                            this.callstack.push(exec_ctx_1);
                        } else {
                            // Break, return, or continue targeting outer loop: exit this loop
                            break;
                        }
                    }

                    iteration_result = iterator.next();
                }
            }

            this.safe_pop_context(exec_ctx_1);

            // Tainted For-Of Loop - check AFTER trying untainted
            if (iterable.isTainted || exec_ctx_1.environment.is_tainted()) {
                // We must update unchanged_variables through a first pass, then deobfuscate the code
                const env = new Environment(new Map(), ctx.environment, true, false, true);
                const exec_ctx = new ExecutionContext(undefined, env, 'ForOfStatement');

                // Run body until idempotent
                let body: t.Statement | undefined;
                for (let _idempotency_iter = 0; _idempotency_iter < MAX_IDEMPOTENCY_ITERATIONS; _idempotency_iter++) {
                    this.callstack.push(exec_ctx);

                    env.getLocalRecord().clear();

                    // Re-declare/assign the loop variable as tainted after clearing

                    if (t.isVariableDeclaration(node.left)) {
                        const id = (node.left.declarations[0].id as t.Identifier).name;
                        env.assign(id, {
                            node: t.identifier(id),
                            isTainted: true
                        });
                    } else {
                        // LVal case - use AssignmentExpression
                        const assignment = t.assignmentExpression('=', node.left as t.LVal, t.identifier('thisIdentifierWillNotBeFoundAndIsTainted'));
                        this.eval(assignment, exec_ctx);
                    }

                    const initial_return_stmt_flag = this.return_stmt_flag;
                    this.return_stmt_flag = true;

                    const newbody = this.eval(node.body, exec_ctx) as t.Statement;
                    this.return_stmt_flag = initial_return_stmt_flag;

                    // Pop context before convergence check to avoid callstack leak on break
                    this.safe_pop_context(exec_ctx);

                    // Check idempotency
                    // @ts-ignore
                    if (body && t.isNodesEquivalent(body, newbody)) {
                        break;
                    }
                    body = newbody;
                }

                const for_of_stmt = t.forOfStatement(
                    node.left,
                    get_repr(iterable),
                    body!
                );

                return this.append_ast(for_of_stmt);
            }

            // Not tainted - output unrolled blocks
            if (block_stmts.length === 0) {
                return;
            }

            const encapsulated_blocks = t.blockStatement(block_stmts);
            return this.append_ast(encapsulated_blocks);
        }

        /**
         * {
         *     left: VariableDeclaration | LVal,
         *     right: Expression,
         *     body: Statement
         * }
         */
        // Note: Need to test when `left` is of type LVal
        if (t.isForInStatement(node)) {
            const object = this.eval(node.right, ctx) as TaintedLiteral;

            // Untainted For-In Loop - try iteration first
            let block_stmts: t.Statement[] = [];

            const env_1 = new Environment(new Map(), ctx.environment, false, false, false);
            const exec_ctx_1 = new ExecutionContext(undefined, env_1, 'ForInStatement');
            this.callstack.push(exec_ctx_1);

            // Only iterate if object is not tainted
            if (!object.isTainted) {
                const keys = Object.keys(object.value);

                for (let i = 0; i < keys.length && !exec_ctx_1.environment.is_tainted(); i++) {
                    const key = keys[i];

                    // Assign loop variable and emit assignment to output AST
                    let loop_var_assignment: t.ExpressionStatement | null = null;
                    if (t.isVariableDeclaration(node.left)) {
                        const id = (node.left.declarations[0].id as t.Identifier).name;
                        const key_tl = { value: key, isTainted: false } as TaintedLiteral;
                        ctx.environment.assign(id, key_tl);
                        loop_var_assignment = t.expressionStatement(
                            t.assignmentExpression('=', t.identifier(id), t.stringLiteral(key))
                        );
                    } else {
                        const assignment = t.assignmentExpression('=', node.left as t.LVal, t.stringLiteral(key));
                        this.eval(assignment, exec_ctx_1);
                        loop_var_assignment = t.expressionStatement(assignment);
                    }

                    // Evaluate body
                    const evaluated_block = this.eval_as_stmt(node.body, exec_ctx_1) as t.BlockStatement | undefined;

                    // Prepend loop variable assignment to the block
                    if (evaluated_block && loop_var_assignment) {
                        if (t.isBlockStatement(evaluated_block)) {
                            evaluated_block.body.unshift(loop_var_assignment);
                        }
                        block_stmts.push(evaluated_block);
                    } else if (loop_var_assignment) {
                        block_stmts.push(t.blockStatement([loop_var_assignment]));
                    } else if (evaluated_block) {
                        block_stmts.push(evaluated_block);
                    }

                    if (exec_ctx_1 !== this.callstack[this.callstack.length - 1]) {
                        // Context was popped - either break or continue
                        if (this.flags.continue_target === exec_ctx_1) {
                            // Continue targeting this loop: re-push context and continue loop
                            this.flags.continue_target = null;
                            this.callstack.push(exec_ctx_1);
                        } else {
                            // Break, return, or continue targeting outer loop: exit this loop
                            break;
                        }
                    }
                }
            }

            this.safe_pop_context(exec_ctx_1);

            // Tainted For-In Loop - check AFTER trying untainted
            if (object.isTainted || exec_ctx_1.environment.is_tainted()) {
                // We must update unchanged_variables through a first pass, then deobfuscate the code
                const env = new Environment(new Map(), ctx.environment, true, false, true);
                const exec_ctx = new ExecutionContext(undefined, env, 'ForInStatement');

                // Run body until idempotent
                let body: t.Statement | undefined;
                for (let _idempotency_iter = 0; _idempotency_iter < MAX_IDEMPOTENCY_ITERATIONS; _idempotency_iter++) {
                    this.callstack.push(exec_ctx);

                    env.getLocalRecord().clear();

                    // Re-declare/assign the loop variable as tainted after clearing

                    if (t.isVariableDeclaration(node.left)) {
                        const id = (node.left.declarations[0].id as t.Identifier).name;
                        env.assign(id, {
                            node: t.identifier(id),
                            isTainted: true
                        });
                    } else {
                        // LVal case - use AssignmentExpression
                        const assignment = t.assignmentExpression('=', node.left as t.LVal, t.identifier('thisIdentifierWillNotBeFoundAndIsTainted'));
                        this.eval(assignment, exec_ctx);
                    }

                    const initial_return_stmt_flag = this.return_stmt_flag;
                    this.return_stmt_flag = true;

                    const newbody = this.eval(node.body, exec_ctx) as t.Statement;
                    this.return_stmt_flag = initial_return_stmt_flag;

                    // Pop context before convergence check to avoid callstack leak on break
                    this.safe_pop_context(exec_ctx);

                    // Check idempotency
                    // @ts-ignore
                    if (body && t.isNodesEquivalent(body, newbody)) {
                        break;
                    }
                    body = newbody;
                }

                const for_in_stmt = t.forInStatement(
                    node.left,
                    get_repr(object),
                    body!
                );

                return this.append_ast(for_in_stmt);
            }

            // Not tainted - output unrolled blocks
            if (block_stmts.length === 0) {
                return;
            }

            const encapsulated_blocks = t.blockStatement(block_stmts);
            return this.append_ast(encapsulated_blocks);
        }

        /**
         * {
         *     elements: Array<null | Expression | SpreadElement>
         * }
         */
        // TODO: 
        // - Taint is NOT assumed for all lists, but is not always the case.
        // - Need to implement SpreadElement
        if (t.isArrayExpression(node)) {
            let element_list: Array<TaintedLiteral> = [];
            let has_tainted = false;
            for (const element of node.elements) {
                const el = this.eval_as_stmt((element as t.Expression), ctx) as TaintedLiteral;
                element_list.push(el);
                if (el.isTainted) has_tainted = true;
            }

            const array_expr = t.arrayExpression(
                element_list.map((x) => get_repr(x))
            )

            // Store TaintedLiteral[] for member access (arr[0] returns TaintedLiteral).
            // But ALSO store a plain JS array so arithmetic coercion works correctly
            // (e.g., [1] + [0] = "10", not "[object Object][object Object]").
            // The plain array is used by BinaryExpression/UnaryExpression operators.
            const value = element_list;

            // Attach a valueOf/toString that unwraps to plain values for JS coercion
            Object.defineProperty(value, Symbol.toPrimitive, {
                value: function(hint: string) {
                    const plain = element_list.map(el => el.value);
                    if (hint === 'number') return Number(plain);
                    return String(plain);
                },
                enumerable: false
            });
            Object.defineProperty(value, 'toString', {
                value: function() {
                    return element_list.map(el => el.value === undefined ? '' : String(el.value)).join(',');
                },
                enumerable: false
            });
            Object.defineProperty(value, 'join', {
                value: function(sep: string = ',') {
                    return element_list.map(el => el.value === undefined ? '' : String(el.value)).join(sep);
                },
                enumerable: false
            });

            return {
                node: has_tainted ? array_expr : undefined,
                value: value,
                isTainted: false
            }
        }

        /**
         * {
         *     object: Expression | Super,
         *     property: Expression | Identifier | PrivateName,
         *     computed: boolean,
         *     optional?: boolean | null
         * }
         */
        if (t.isMemberExpression(node)) {
            const object = this.eval(node.object, ctx) as TaintedLiteral;

            // Untainted object parameter -> can resolve to a value
            if (node.computed) { // a['a' + 'b']
                const property = this.eval(node.property, ctx) as TaintedLiteral;
                const member_expr: t.MemberExpression = this.format_member_expression(node, object, property);

                // Tainted object parameter -> cannot resolve
                if (object.isTainted) {
                    return {
                        node: member_expr,
                        isTainted: true
                    }
                }

                if (property.isTainted) { // UNTAINTED[TAINTED]
                    return {
                        node: member_expr,
                        isTainted: true
                    }
                } else { // UNTAINTED[UNTAINTED] -> Value!
                    let value = (object.value)[property.value];

                    // Check if value is a native property (not a TaintedLiteral) and wrap it
                    if (value !== undefined && value?.isTainted === undefined) {
                        value = {
                            value: value,
                            isTainted: false
                        };
                    }

                    if (value === undefined) {
                        // Check if object has uncertain keys (tainted computed key)
                        // If so, undefined property might actually be the tainted key
                        if (object.value[UNCERTAIN_KEYS_SYMBOL]) {
                            return {
                                node: member_expr,
                                isTainted: true
                            }
                        }
                        return {
                            value: undefined,
                            isTainted: false
                        }
                    }

                    if (value?.isTainted && value?.node === undefined) {
                        // Unknown tainted value (no node, no value) -> create member expression node
                        return {
                            node: member_expr,
                            isTainted: true
                        }
                    }

                    // Not undefined
                    return value;
                }
            } else { // (UN)TAINTED.IDENTIFIER; computed=false
                const property = (node.property as t.Identifier)

                // Tainted object parameter -> cannot resolve
                if (object.isTainted) {
                    const member_expr = t.memberExpression(
                        object.node as t.Expression,
                        property,
                        false
                    )
                    return {
                        node: member_expr,
                        isTainted: true
                    }
                }

                // Not tainted -> Resolve
                let value = (object.value)[property.name];

                // Check if value is a native property (not a TaintedLiteral) and wrap it
                if (value !== undefined && value?.isTainted === undefined) {
                    value = {
                        value: value,
                        isTainted: false
                    };
                }

                if (value === undefined) {
                    // Check if object has uncertain keys (tainted computed key)
                    // If so, undefined property might actually be the tainted key
                    if (object.value[UNCERTAIN_KEYS_SYMBOL]) {
                        const member_expr = t.memberExpression(
                            get_repr(object),
                            property,
                            false
                        )
                        return {
                            node: member_expr,
                            isTainted: true
                        }
                    }
                    return {
                        value: undefined,
                        isTainted: false
                    }
                }

                if (value?.isTainted && value?.node === undefined) {
                    // Unknown tainted value (no node, no value) -> create member expression node
                    const member_expr = t.memberExpression(
                        get_repr(object),
                        property,
                        false
                    )
                    return {
                        node: member_expr,
                        isTainted: true
                    }
                }

                // Not undefined
                return value;
            }
        }

        /**
         * {
         *     object: Expression,
         *     property: Expression | Identifier,
         *     computed: boolean,
         *     optional: boolean
         * }
         */
        if (t.isOptionalMemberExpression(node)) {
            const object = this.eval(node.object, ctx) as TaintedLiteral;

            // Check if object is null or undefined (and untainted) - return undefined
            if (!object.isTainted && (object.value === null || object.value === undefined)) {
                return {
                    value: undefined,
                    isTainted: false
                };
            }

            // Untainted object parameter -> can resolve to a value
            if (node.computed) { // a['a' + 'b']
                const property = this.eval(node.property, ctx) as TaintedLiteral;
                
                /* ------------------------------------------------ */
                // Copied directly from format_member_expression, but modified for
                // OptionalMemberExpression
                const object_repr = object.node ? object.node : (node.object as t.Expression);
                let member_expr;
                if (!property.isTainted && t.isValidIdentifier(property.value)) {
                    member_expr = t.optionalMemberExpression(
                        object_repr,
                        t.identifier(property.value),
                        false,
                        true
                    )
                } else {
                    member_expr =  t.optionalMemberExpression(
                        object_repr,
                        get_repr(property),
                        true,
                        true
                    )
                }
                /* ------------------------------------------------ */

                // Tainted object parameter -> cannot resolve
                if (object.isTainted) {
                    return {
                        node: member_expr,
                        isTainted: true
                    }
                }

                if (property.isTainted) { // UNTAINTED[TAINTED]
                    return {
                        node: member_expr,
                        isTainted: true
                    }
                } else { // UNTAINTED[UNTAINTED] -> Value!
                    let value = (object.value)[property.value];

                    // Check if value is a native property (not a TaintedLiteral) and wrap it
                    if (value !== undefined && value?.isTainted === undefined) {
                        value = {
                            value: value,
                            isTainted: false
                        };
                    }

                    if (value === undefined) {
                        return {
                            value: undefined,
                            isTainted: false
                        }
                    }

                    // Not undefined
                    return value;
                }
            } else { // (UN)TAINTED.IDENTIFIER; computed=false
                const property = (node.property as t.Identifier)

                // Tainted object parameter -> cannot resolve
                if (object.isTainted) {
                    const member_expr = t.optionalMemberExpression(
                        object.node as t.Expression,
                        property,
                        false,
                        true
                    )
                    return {
                        node: member_expr,
                        isTainted: true
                    }
                }

                // Not tainted -> Resolve
                let value = (object.value)[property.name];

                // Check if value is a native property (not a TaintedLiteral) and wrap it
                if (value !== undefined && value?.isTainted === undefined) {
                    value = {
                        value: value,
                        isTainted: false
                    };
                }

                if (value === undefined) {
                    return {
                        value: undefined,
                        isTainted: false
                    }
                }

                if (value?.isTainted && value?.node === undefined) {
                    // Unknown node -> Tainted key
                    const member_expr = t.memberExpression(
                        get_repr(object),
                        property,
                        false
                    )
                    return {
                        node: member_expr,
                        isTainted: true
                    }
                }

                // Not undefined
                return value;
            }
        }

        /**
         * {
         *     properties: Array<ObjectMethod | ObjectProperty | SpreadElement>;
         * }
         */
        if (t.isObjectExpression(node)) {
            let obj: any = {}; // The literal representation
            let properties: Array<t.ObjectMethod | t.ObjectProperty | t.SpreadElement> = []; // The AST representation

            for (const property of node.properties) {
                if (t.isObjectProperty(property)) {
                    const value = this.eval(property.value, ctx) as TaintedLiteral;

                    if (property.computed) { // { [a]: 2 } - `a` must be computed
                        const key = this.eval(property.key, ctx) as TaintedLiteral;
                        if (key.isTainted) { // Object could possibly overwrite another variable

                            // Remove all existing Properties -> could be overwritten!
                            obj = {}

                            // Mark this object as having uncertain keys using a non-enumerable symbol
                            obj[UNCERTAIN_KEYS_SYMBOL] = true;

                            properties.push(t.objectProperty(
                                get_repr(key),           // Key
                                get_repr(value),         // value
                                true,                    // computed
                                false                    // shorthand
                            ));
                        } else { // Key is replaced with value and added to obj & properties
                            const is_symbol = typeof key === 'symbol';
                            const key_repr = is_symbol ? get_repr(key) : t.identifier(key.value.toString());

                            properties.push(t.objectProperty(
                                key_repr,           // Key
                                get_repr(value),    // value
                                is_symbol,          // computed
                                false               // shorthand
                            ));

                            Object.defineProperty(
                                obj,
                                key.value,
                                {
                                    value,
                                    writable: true,
                                    enumerable: true,
                                    configurable: true
                                }
                            );
                        }
                    }
                    else {
                        // { x } -> { x: x }; We strip off the shorthand if present (key = value = x)
                        // { x: y } or { "x": y }
                        const key = property.key;

                        // Get the property name - could be Identifier, StringLiteral, NumericLiteral
                        let propertyName: string;
                        if (t.isIdentifier(key)) {
                            propertyName = key.name;
                        } else if (t.isStringLiteral(key)) {
                            propertyName = key.value;
                        } else if (t.isNumericLiteral(key)) {
                            propertyName = key.value.toString();
                        } else {
                            throw new NotImplementedException(`Unsupported non-computed property key type: ${key.type}`);
                        }

                        properties.push(t.objectProperty(
                            key,                     // key
                            get_repr(value),         // value
                            false,                   // computed
                            false                    // shorthand
                        ));

                        Object.defineProperty(
                            obj,
                            propertyName,
                            {
                                value,
                                writable: true,
                                enumerable: true,
                                configurable: true
                            }
                        );
                    }
                } else if (t.isObjectMethod(property)) {
                    /**
                     * {
                     *     kind: "method" | "get" | "set";
                     *     key: Expression | Identifier | StringLiteral | NumericLiteral | BigIntLiteral;
                     *     params: Array<Identifier | Pattern | RestElement>;
                     *     body: BlockStatement;
                     *     computed: boolean;
                     *     generator: boolean;
                     *     async: boolean;
                     *     decorators?: Array<Decorator> | null;
                     * }
                     */

                    // ObjectMethod: { foo() {}, get bar() {}, set bar(v) {} }
                    // Handle key similar to ObjectProperty, value similar to FunctionExpression

                    if (property.generator || property.async) throw new NotImplementedException("Generator or Async ObjectMethod is not supported");
                    if (t.isRestElement(property.params[0]) || t.isPattern(property.params[0])) throw new NotImplementedException("RestElement and Patterns not supported for ObjectMethod");

                    // Create simplified function body (similar to FunctionExpression/FunctionDeclaration)
                    const params = (property.params as Array<t.Identifier>).map((param) => param.name);
                    const self = this; // We must save `this` because it is masked in the runner

                    // Step 1: Creating the runner
                    // Runner function (same as FunctionDeclaration)
                    const runner = function(args: Array<TaintedLiteral>, parent_env: Environment, thisValue?: any) {
                        const activation_record: Map<string, TaintedLiteral | IArguments> = new Map();
                        for (let i = 0;i < params.length; i++) {
                            activation_record.set(params[i], args[i]);
                        }

                        activation_record.set('arguments', {
                            node: t.identifier('arguments'),
                            isTainted: true
                        });

                        // Hoist all var declarations in the function body
                        if (t.isBlockStatement(property.body)) {
                            const hoistedVars = self.collectHoistedVars(property.body.body);
                            hoistedVars.forEach(varName => {
                                // Only hoist if not already a parameter
                                if (!params.includes(varName) && varName !== 'arguments') {
                                    activation_record.set(varName, {
                                        value: undefined,
                                        isTainted: false
                                    });
                                }
                            });
                        }

                        const env = new Environment(activation_record, parent_env, false, false);
                        // Use the explicitly passed thisValue
                        const exec_ctx = new ExecutionContext(thisValue, env, 'ObjectMethod');
                        self.callstack.push(exec_ctx);

                        self.returnValue = {
                            value: null,
                            isTainted: false
                        };

                        const initial_return_stmt_flag = self.return_stmt_flag;
                        self.return_stmt_flag = true;
                        self.eval(property.body, exec_ctx);
                        self.return_stmt_flag = initial_return_stmt_flag;

                        // Remove ExecutionContext (only if it hasn't been popped by a return statement)
                        self.safe_pop_context(exec_ctx);

                        // If there was a return in a tainted environment, the return value is uncertain
                        if (env.taint_parent_writes) {
                            self.returnValue.isTainted = true;
                        }

                        // Always return the returnValue
                        // NewExpression handler will decide whether to use returnValue or the new instance
                        return self.returnValue;
                    }

                    const method_value = {
                        value: runner,
                        isTainted: false
                    };

                    // Step 2: Building the simplified AST representation
                    const record: Map<string, TaintedLiteral> = new Map();
                    for (let param of params) {
                        record.set(param, {
                            node: t.identifier(param),
                            isTainted: true
                        })
                    }
                    record.set('arguments', {
                        node: t.identifier('arguments'),
                        isTainted: true
                    });

                    const env = new Environment(record, null, false, false, true);
                    const exec_ctx = new ExecutionContext(undefined, env, 'ObjectMethod');
                    self.callstack.push(exec_ctx);

                    const initial_return_stmt_flag = self.return_stmt_flag;
                    self.return_stmt_flag = true;
                    const simplified_body = self.eval(property.body, exec_ctx) as t.BlockStatement;
                    self.return_stmt_flag = initial_return_stmt_flag;

                    self.safe_pop_context(exec_ctx);

                    // Step 3: Define descriptor (based on kind)
                    const descriptor: PropertyDescriptor = {
                        enumerable: true,
                        configurable: true
                    }

                    switch (property.kind) {
                        case 'method':
                            descriptor.value = method_value;
                            descriptor.writable = true;
                            break;
                        case 'get':
                            descriptor.get = () => runner([], this.callstack[this.callstack.length - 1].environment);
                            break;
                        case 'set':
                            descriptor.set = (setter) => runner([setter], this.callstack[this.callstack.length - 1].environment);
                            break;
                    }

                    // Step 3: Setting value
                    // Handle key (similar to ObjectProperty)
                    if (property.computed) { // { [a]() {} } - `a` must be computed
                        const key = this.eval(property.key, ctx) as TaintedLiteral;

                        if (key.isTainted) {
                            // Remove all existing Properties -> could be overwritten!
                            obj = {}

                            // Mark this object as having uncertain keys using a non-enumerable symbol
                            obj[UNCERTAIN_KEYS_SYMBOL] = true;

                            properties.push(t.objectMethod(
                                property.kind,
                                get_repr(key),
                                property.params,
                                simplified_body,
                                true   // computed
                            ));
                        } else {
                            const is_symbol = typeof key === 'symbol';
                            const key_repr = is_symbol ? get_repr(key) : t.identifier(key.value.toString());
                            properties.push(t.objectMethod(
                                property.kind,
                                key_repr,
                                property.params,
                                simplified_body,
                                is_symbol  // computed = false (unless key is a symbol)
                            ));

                            Object.defineProperty(
                                obj, 
                                key.value, 
                                descriptor
                            );
                        }
                    } else {
                        // Non-computed key
                        const key = property.key as t.Identifier;
                        properties.push(t.objectMethod(
                            property.kind,
                            key,
                            property.params,
                            simplified_body,
                            false  // not computed
                        ));

                        Object.defineProperty(obj, key.name, descriptor);
                    }
                } else if (t.isSpreadElement(property)) {
                    throw new NotImplementedException("SpreadElement has not been implemented into ObjectExpression");
                }
            }

            const obj_expr_node = t.objectExpression(
                properties
            )

            return {
                node: obj_expr_node,
                value: obj,
                isTainted: false
            };
        }

        /**
         * SwitchStatement: {
         *     discriminant: Expression,
         *     cases: Array<SwitchCase>
         * }
         *
         * SwitchCase: {
         *     test?: Expression | null,
         *     consequent: Array<Statement>
         * }
         */
        if (t.isSwitchStatement(node)) {
            const discriminant_tl = this.eval(node.discriminant, ctx) as TaintedLiteral;

            // List of executed statements
            // - Only added in either tainted or untainted case, not both
            let executed_stmts: t.Statement[] = [];

            let has_tainted_case = false;
            let tainted_index;
            // Only try to execute if discriminant is not tainted
            if (!discriminant_tl.isTainted) {
                // Untainted Switch - try execution first
                const env_1 = new Environment(new Map(), ctx.environment, false, false, false);
                // While SwitchStatement is the appropriate context name,
                //  we use the same execution context for SwitchCase later
                const exec_ctx_1 = new ExecutionContext(undefined, env_1, 'SwitchCase');

                this.callstack.push(exec_ctx_1);

                let match_index;
                let default_case_index;
                for (let i = 0; i < node.cases.length; i++) {
                    const currcase = node.cases[i];
                    // Evaluate case test
                    if (currcase.test === null) {
                        // Default case - matches if no other case matched
                        if (default_case_index) {
                            throw new Error("There can only exist one default SwitchCase. Multiple default SwitchCases detected.");
                        }
                        default_case_index = i;
                    } else {
                        // Note: currcase.test cannot be undefined, only null
                        const test_tl = this.eval(currcase.test as t.Expression, ctx) as TaintedLiteral;
                        if (test_tl.isTainted) {
                            has_tainted_case = true;
                            tainted_index = i;
                            break;
                        }
                        if (test_tl.value === discriminant_tl.value) {
                            match_index = i;
                        }
                    }
                }

                if (match_index === undefined && !has_tainted_case) {
                    match_index = default_case_index;
                }

                // Still undefined -> simply return
                if (match_index === undefined && !has_tainted_case) {
                    return;
                }


                if (match_index !== undefined) {
                    // Execute consequent statements
                    // We will execute every case after from match_index
                    LabelStatement:
                    for (let i = match_index; i < node.cases.length; i++) {
                        const match = node.cases[i];
                        const curr_executed_stmts: t.Statement[] = [];

                        for (let stmt of match.consequent) {
                            const evaluated_stmt = this.eval_as_stmt(
                                stmt,
                                exec_ctx_1
                            ) as t.Statement;

                            if (evaluated_stmt) {
                                curr_executed_stmts.push(evaluated_stmt);
                            }

                            // Check if break occurred
                            if (exec_ctx_1 !== this.callstack[this.callstack.length - 1]) {
                                if (curr_executed_stmts.length > 0) {
                                    executed_stmts.push(
                                        t.blockStatement(curr_executed_stmts)
                                    );
                                }
                                break LabelStatement;
                            }
                        }
                        if (curr_executed_stmts.length > 0) {
                            executed_stmts.push(
                                t.blockStatement(curr_executed_stmts)
                            );
                        }
                    }
                }
                
                this.safe_pop_context(exec_ctx_1);
            }

            // Create a view of cases to evaluate (without mutating the input AST)
            const cases_to_evaluate = has_tainted_case
                ? node.cases.slice(tainted_index)
                : node.cases;

            // Tainted SwitchStatement - check AFTER trying untainted
            if (discriminant_tl.isTainted || has_tainted_case) {
                // Evaluate all cases with capture_parent_writes to collect writes independently
                let cases: t.SwitchCase[] = [];
                let all_captured_writes: Map<string, TaintedLiteral>[] = [];

                let initial_record: Map<string, TaintedLiteral> | null = new Map();

                for (let i = 0; i < cases_to_evaluate.length; i++) {
                    const currcase = cases_to_evaluate[i];

                    let case_test: t.Expression | null = null;
                    if (currcase.test !== null) {
                        const test_tl = this.eval(currcase.test as t.Expression, ctx) as TaintedLiteral;
                        case_test = get_repr(test_tl);
                    }

                    // Evaluate each case's consequent with capture_parent_writes enabled
                    const case_env = new Environment(new Map(), ctx.environment, true, false, false, true);
                    const case_exec_ctx = new ExecutionContext(undefined, case_env, 'SwitchCase');

                    // Run consequent until idempotent
                    let consequent: t.Statement[] = [];
                    let prev_consequent: t.Statement[] | undefined;

                    for (let _idempotency_iter = 0; _idempotency_iter < MAX_IDEMPOTENCY_ITERATIONS; _idempotency_iter++) {
                        this.callstack.push(case_exec_ctx);

                        case_env.getLocalRecord().clear();
                        // Restore initial record from previous case's fall-through
                        if (initial_record) {
                            // Don't set directly, we do not want to set by reference
                            initial_record.forEach((value, key) => {
                                case_env.getLocalRecord().set(key, value);
                            });
                        }

                        consequent = [];
                        let is_break = false;

                        for (let stmt of currcase.consequent) {
                            const initial_return_stmt_flag = this.return_stmt_flag;
                            this.return_stmt_flag = true;

                            const evaluated_stmt = this.eval(stmt, case_exec_ctx) as t.Statement;
                            this.return_stmt_flag = initial_return_stmt_flag;

                            if (evaluated_stmt) {
                                consequent.push(evaluated_stmt);
                            }

                            if (this.callstack[this.callstack.length - 1] !== case_exec_ctx) { // Used for functions, loops
                                is_break = true;
                                break; // No longer in context - Break out of block
                            }
                        }

                        // Check idempotency
                        // @ts-ignore
                        if (prev_consequent && t.isNodesEquivalent(
                            t.blockStatement(prev_consequent), 
                            t.blockStatement(consequent))
                        ) {
                            // Set initial record to empty
                            initial_record = new Map();
                            if (!is_break) {
                                // If not broken out of, we must copy all items from the shadowed record
                                //  into the initial_record as tainted
                                case_env.getCapturedWrites().forEach((_: TaintedLiteral, key: string, __) => {
                                    (initial_record as Map<string, TaintedLiteral>).set(key, {
                                        node: t.identifier(key),
                                        isTainted: true
                                    })
                                });
                            }
                            break;
                        }
                        prev_consequent = consequent;

                        this.safe_pop_context(case_exec_ctx);
                    }


                    // Store captured writes from this case
                    all_captured_writes.push(new Map(case_env.getCapturedWrites()));

                    cases.push(t.switchCase(case_test, consequent));
                }

                // Merge all captured writes from all cases using the same merge function as IfStatement
                const merged_writes = mergeConditionalBranchWrites(...all_captured_writes);
                merged_writes.forEach((value, key) => {
                    ctx.environment.assign(key, value);
                });

                const switch_stmt = t.switchStatement(
                    get_repr(discriminant_tl),
                    cases
                );

                return this.append_ast(switch_stmt);
            }

            // Removes empty stmts
            if (executed_stmts.length === 0) {
                return;
            }

            const encapsulated_block = t.blockStatement(executed_stmts);
            return this.append_ast(encapsulated_block);
        }

        /**
         * {
         * }
         */
        if (t.isThisExpression(node)) {
            // Search through callstack from end to start for a set thisValue
            // thisValue is undefined when not explicitly set (default for interpreter)
            for (let i = this.callstack.length - 1; i >= 0; i--) {
                const execCtx = this.callstack[i];
                if (execCtx.thisValue !== undefined) {
                    // Found a set thisValue
                    return {
                        value: execCtx.thisValue,
                        isTainted: false
                    };
                }
            }

            // No thisValue found - global context, return tainted
            return {
                node: t.thisExpression(),
                isTainted: true
            };
        }

        throw new NotImplementedException(node.type)
    }
}