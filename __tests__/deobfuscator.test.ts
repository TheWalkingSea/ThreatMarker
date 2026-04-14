import { readFileSync } from 'fs';
import * as parser from '@babel/parser';
import { TaintInterpreter } from '../lib/TaintInterpreter';
import { ExecutionContext } from '../lib/ExecutionContext';
import { Environment } from '../lib/Environment';
import * as t from '@babel/types';
import generator from '@babel/generator';

jest.setTimeout(10000);

// Don't use comments in input/output files
function test_ast(file: string): jest.ProvidesCallback {
    return () => {
        const input = readFileSync(`./test_data/input/${file}.js`, 'utf-8');
        const output = readFileSync(`./test_data/output/${file}.js`, 'utf-8');

        const d0 = new Date();
        
        const input_ast = parser.parse(input);
        const output_ast = parser.parse(output);
        
        
        let globalCtx = new ExecutionContext(
            // @ts-ignore - Doesn't really matter what this is
            this,
            new Environment()
        );

        let ti = new TaintInterpreter(globalCtx);
        
        ti.eval(input_ast.program, globalCtx);
        
        console.log('converting to ast...');

        const CONFIG = {
            comments: false
        }

        // @ts-ignore - Array<t.Node> can be comprehended by program but still throws a type-check err
        const deobfuscated = generator(t.program(ti.ast), CONFIG).code
        console.log(`Deobfuscated program:\n${deobfuscated}`)

        expect(
            deobfuscated
        ).toEqual(
            generator(output_ast, CONFIG).code
        );
        
        // @ts-ignore
        console.log(`Executed in ${Math.abs(new Date() - d0)}ms`);
    }
}

test('VariableDeclaration, VariableDeclarator', test_ast('variable_declaration'))
test('Identifier', test_ast('identifier'))
test('Sequence Expression', test_ast('sequence_exp'))
test('Literals', test_ast('literal'))
test('BinaryExpression', test_ast('binary_exp'))
test('LogicalExpression', test_ast('logical_exp'));
test('AssignmentExpression', test_ast('assignment_exp'))
test('EmptyExpression', test_ast('empty_exp'))
test('BlockStatement', test_ast('block_stmt'))
test('Nullish Coalescing', test_ast('nullish_coalescing'))
describe("IfStatement", () => {
    test('Untainted Condition (true) - IfStatement Replacement', test_ast('IfStatement/untaint_true'));
    test('Untainted Condition (false)', test_ast('IfStatement/untaint_false'));
    test('Tainted Condition => Taint else if Block', test_ast('IfStatement/taint_elif'));
    test('Tainted Condition - Global Block Simplification', test_ast('IfStatement/taint_ext'));
    test('Tainted Condition - Block Simplification', test_ast('IfStatement/taint_int'));
    test('Nested Taint Condition', test_ast('IfStatement/nested_taint'));
    test('Taint -> Untainted Nested Conditional', test_ast('IfStatement/taint_untainted'));
    test('Tainted -> Untainted Nested Conditional II', test_ast('IfStatement/taint_untainted_ii'));
    test('Tainted Test', test_ast('IfStatement/tainted'));
    test('Tainted Var Declaration', test_ast('IfStatement/tainted_vardecl'));
});
describe("ConditionalExpression", () => {
    test('Tainted Test', test_ast('ConditionalExpression/tainted'));
    test('Tainted Test II', test_ast('ConditionalExpression/tainted_ii'));
    test('Tainted Condition - External Write', test_ast('ConditionalExpression/tainted_ext_write'));
    test('Untainted Condition (false)', test_ast('ConditionalExpression/untaint_false'));
    test('Untainted Condition (true)', test_ast('ConditionalExpression/untaint_true'));
    test('Nested Ternary', test_ast('ConditionalExpression/nested'));
    test('Tainted Var Declaration', test_ast('ConditionalExpression/tainted_vardecl'));
});
describe("WhileStatement", () => {
    test('Untainted Condition', test_ast('WhileStatement/untaint'));
    test('Tainted Condition - External Write', test_ast('WhileStatement/taint_ext_write'));
    test('Tainted Condition - External Write 2', test_ast('WhileStatement/taint_ext_write_ii'));
    test('Tainted Condition - External Read', test_ast('WhileStatement/taint_ext_read'));
    test('Tainted Condition - Block Simplification', test_ast('WhileStatement/taint_int'));
    test('False Loop', test_ast('WhileStatement/false_loop'));
    test('Tainted Break', test_ast('WhileStatement/tainted_break'));
    test('Tainted Break II', test_ast('WhileStatement/tainted_local_break_continue'));
    test('Tainted Break Nested', test_ast('WhileStatement/tainted_break_nested'));
    test('Tainted Var Declaration', test_ast('WhileStatement/tainted_vardecl'));
});
describe("DoWhileStatement", () => {
    test('Untainted Condition', test_ast('DoWhileStatement/untaint'));
    test('Untained Condition - Do once', test_ast('DoWhileStatement/do_once'));
    test('Tainted Condition - External Write', test_ast('DoWhileStatement/taint_ext_write'));
    test('Tainted Condition - External Write 2', test_ast('DoWhileStatement/taint_ext_write_2'));
    test('Tainted Condition - External Read', test_ast('DoWhileStatement/taint_ext_read'));
    test('Tainted Condition - Block Simplification', test_ast('DoWhileStatement/taint_int'));
    test('Tainted Break', test_ast('DoWhileStatement/tainted_break'));
    test('Tainted Break II', test_ast('DoWhileStatement/tainted_local_break_continue'));
    test('Tainted Var Declaration', test_ast('DoWhileStatement/tainted_vardecl'));
});
describe("ForStatement", () => {
    test('Basic Untainted', test_ast('ForStatement/basic_untainted'));
    test('Tainted Condition', test_ast('ForStatement/tainted_condition'));
    test('Tainted Body', test_ast('ForStatement/tainted_body'));
    test('Increment in Body', test_ast('ForStatement/inc_body'));
    test('No Init', test_ast('ForStatement/no_init'));
    test('No Update', test_ast('ForStatement/no_update'));
    test('Expression Init', test_ast('ForStatement/expression_init'));
    test('Tainted Update', test_ast('ForStatement/tainted_update'));
    test('Empty Body', test_ast('ForStatement/empty_body'));
    test('Nested', test_ast('ForStatement/nested'));
    test('Untainted', test_ast('ForStatement/untaint'));
    test('Tainted - External Read', test_ast('ForStatement/taint_ext_read'));
    test('Tainted - External Write', test_ast('ForStatement/taint_ext_write'));
    test('Tainted - External Write 2', test_ast('ForStatement/taint_ext_write_2'));
    test('Tainted - Block Simplification', test_ast('ForStatement/taint_int'));
    test('Tainted Break', test_ast('ForStatement/tainted_break'));
    test('Tainted Break II', test_ast('ForStatement/tainted_local_break_continue'));
    test('Tainted Var Declaration', test_ast('ForStatement/tainted_vardecl'));
});
describe("FunctionDeclaration", () => {
    test('Declaration', test_ast('FunctionDeclaration/FunctionDeclaration'));
    test('Inner Scope Var Simplification', test_ast('FunctionDeclaration/inner_scope'));
    test('Outer Scope Var Simplification', test_ast('FunctionDeclaration/outer_scope'));
    test('Parameter Simplification', test_ast('FunctionDeclaration/parameters_taint'));
    test('Isolate Outer Variables', test_ast('FunctionDeclaration/isolation'));
});
describe("FunctionExpression", () => {
    test('Anonymous Functions', test_ast('FunctionExpression/anonymous_function'));
    test('For Loop -> Anonymous Functions', test_ast('FunctionExpression/forloop_anonymous'));
});
describe("ArrowFunctionExpression", () => {
    test('Basic Arrow Functions', test_ast('ArrowFunctionExpression/basic_arrow'));
    test('Lexical This Binding', test_ast('ArrowFunctionExpression/lexical_this'));
    test('Nested Arrow Functions', test_ast('ArrowFunctionExpression/nested_arrows'));
    test('No Arguments Object', test_ast('ArrowFunctionExpression/no_arguments'));
    test('Array Methods with Arrows', test_ast('ArrowFunctionExpression/array_methods'));
    test('Closure Scope', test_ast('ArrowFunctionExpression/closure_scope'));
    test('Mixed Functions', test_ast('ArrowFunctionExpression/mixed_functions'));
});
describe("CallExpression", () => {
    test('CallExpression', test_ast('CallExpression/CallExpression'));
    test('Tainted Return Value', test_ast('CallExpression/tainted'));
    test('Untainted Return Value', test_ast('CallExpression/untainted'));
    test('External Write', test_ast('CallExpression/ext_write'));
    test('External Read', test_ast('CallExpression/ext_read'));
    test('Parameters', test_ast('CallExpression/parameters'));
    test('Nested Function', test_ast('CallExpression/nested'))
});
test('UnaryExpression', test_ast('unary_exp'));
test('UpdateExpression', test_ast('update_exp'));
describe("TryStatement", () => {
    test('Tainted', test_ast('TryStatement/tainted'));
    test('Finally', test_ast('TryStatement/finally'));
    test('Try-Throw-Catch Test', test_ast('TryStatement/try_throw'));
    test('Finally with Break', test_ast('TryStatement/finally_with_break'));
    test('Finally with Continue', test_ast('TryStatement/finally_with_continue'));
    test('Finally with Return', test_ast('TryStatement/finally_with_return'));
    test('Finally with Labeled Break', test_ast('TryStatement/finally_with_labeled_break'));
    test('Finally with Catch Break', test_ast('TryStatement/finally_with_catch_break'));
});
describe("BreakStatement", () => {
    test('Std Untainted', test_ast('BreakStatement/untainted'));
    test('Labeled Untainted', test_ast('BreakStatement/untainted_label'));
    test('Std Tainted 1', test_ast('BreakStatement/tainted'));
    test('Std Tainted 2', test_ast('BreakStatement/tainted_2'));
    test('Std Tainted 3', test_ast('BreakStatement/tainted_3'));
    test('Redundant Code', test_ast('BreakStatement/tainted_4'));
    test('Nested WhileStatement', test_ast('BreakStatement/tainted_5'));
    test('Std Tainted 6', test_ast('BreakStatement/tainted_6'));
    test('Tainted', test_ast('BreakStatement/tainted_test'));
    test('Labeled Tainted', test_ast('BreakStatement/tainted_test'));
});
describe("ArrayExpression", () => {
    test('Array Initialization', test_ast('ArrayExpression/init'));
});
describe("Member Expression", () => {
    test('AssignmentExpression', test_ast('MemberExpression/AssignmentExpression'));
    test('CallExpression', test_ast('MemberExpression/CallExpression'));
    test('BinaryExpression', test_ast('MemberExpression/BinaryExpression'));
    test('LogicalExpression', test_ast('MemberExpression/LogicalExpression'));
    test('Testing list writes', test_ast('MemberExpression/list_write_untainted'));
    test('Tainted Tainted Array', test_ast('MemberExpression/tainted_tainted'));
    test('Tainted Untainted Array', test_ast('MemberExpression/tainted_untainted'));
    test('Untainted Tainted Array', test_ast('MemberExpression/untainted_tainted'));
    test('Untainted Untainted Array', test_ast('MemberExpression/untainted_untainted'));
    test('Chaining', test_ast('MemberExpression/chaining'));
    test('Computed Expressions', test_ast('MemberExpression/computed_expressions'));
    test('Update Expression', test_ast('MemberExpression/update_expression'));
    test('Update Expression Tainted Environment', test_ast('MemberExpression/update_tainted_env'));
    test('Ternary Operator', test_ast('MemberExpression/ternary_operator'));
    test('Control Flow', test_ast('MemberExpression/control_flow'));
    test('Unary Operators', test_ast('MemberExpression/unary_operators'));
    test('Sequence Expressions', test_ast('MemberExpression/sequence_expressions'));
    test('Nested Taint', test_ast('MemberExpression/nested_taint'));
    test('Optional Chaining', test_ast('MemberExpression/optional_chaining'));
    test('Compound Operators in Tainted Environment', test_ast('MemberExpression/compound_operators_tainted'));
    test('Compound Operators with Tainted RHS', test_ast('MemberExpression/compound_operators_tainted_rhs'));
    test('Nested Update Expression', test_ast('MemberExpression/nested_update_expression'));
    test('Undefined Properties', test_ast('MemberExpression/undefined_properties'));
    test('Optional Chaining Advanced', test_ast('MemberExpression/optional_chaining_advanced'));
    test('Test Compound Tainted Value', test_ast('MemberExpression/test_compound_tainted_value'));
    test('Compound Tainted Edge Cases', test_ast('MemberExpression/compound_tainted_edge_cases'));
    test('Tainted Object Untainted Property', test_ast('MemberExpression/tainted_object_untainted_prop'));
    test('Untainted Object Tainted Property', test_ast('MemberExpression/untainted_object_tainted_prop'));
});
describe("ObjectExpression", () => {
    test('Initialization Property Definition', test_ast('ObjectExpression/init_property'));
    test('Initialization Method Definition', test_ast('ObjectExpression/init_method'));
    test('Method Simplification', test_ast('ObjectExpression/init_method_simplification'));
    test('Computed Method Key', test_ast('ObjectExpression/init_method_computed'));
    test('Method External Write', test_ast('ObjectExpression/init_method_external_write'));
    test('Non-Computed Access', test_ast('ObjectExpression/non_computed_access'));
    test('Tainted Property Values', test_ast('ObjectExpression/tainted_property_values'));
    test('Getter and Setter Methods', test_ast('ObjectExpression/getter_setter'));
    test('Tainted Computed Property Key', test_ast('ObjectExpression/tainted_computed_key'));
    test('Shorthand with Tainted Values', test_ast('ObjectExpression/shorthand_tainted'));
    test('Method with Tainted External Read', test_ast('ObjectExpression/method_tainted_external_read'));
    test('Nested Object Expressions', test_ast('ObjectExpression/nested_objects'));
    test('Tainted Method Computed Key', test_ast('ObjectExpression/tainted_method_computed_key'));
    test('Empty Object', test_ast('ObjectExpression/empty_object'));
});
describe("ReturnStatement", () => {
    test('Tainted Environment Test', test_ast('ReturnStatement/taint_env'));
    test('Tainted Environment Nested Test', test_ast('ReturnStatement/taint_env_nested'));
    test('Tainted Environment Nested Test II', test_ast('ReturnStatement/taint_env_nested_ii'));
    test('Untainted Basic', test_ast('ReturnStatement/untainted_basic'));
    test('Early Return', test_ast('ReturnStatement/early_return'));
    test('Loop Return', test_ast('ReturnStatement/loop_return'));
    test('Tainted Return Value', test_ast('ReturnStatement/tainted_return_value'));
    test('Tainted Loop Return', test_ast('ReturnStatement/tainted_loop_return'));
    test('Nested Functions', test_ast('ReturnStatement/nested_functions'));
    test('Return Undefined', test_ast('ReturnStatement/return_undefined'));
});
describe("ContinueStatement", () => {
    test('Std Untainted', test_ast('ContinueStatement/untainted'));
    test('Labeled Untainted', test_ast('ContinueStatement/untainted_label'));
    test('Std Tainted 1', test_ast('ContinueStatement/tainted'));
    test('Std Tainted 2', test_ast('ContinueStatement/tainted_2'));
    test('Std Tainted 3', test_ast('ContinueStatement/tainted_3'));
    test('Redundant Code', test_ast('ContinueStatement/tainted_4'));
    test('Nested WhileStatement', test_ast('ContinueStatement/tainted_5'));
    test('Std Tainted 6', test_ast('ContinueStatement/tainted_6'));
    test('Tainted', test_ast('ContinueStatement/tainted_test'));
    test('Labeled Tainted', test_ast('ContinueStatement/tainted_label'));
});
describe("ForOfStatement", () => {
    test('Untainted ForOfStatement', test_ast('ForOfStatement/untainted'));
    test('Tainted ForOfStatement', test_ast('ForOfStatement/tainted'));
    test('ContinueStatement in ForOfStatement', test_ast('ForOfStatement/continue'));
    test('BreakStatement in ForOfStatement', test_ast('ForOfStatement/break'));
    test('Empty Body ForOfStatement', test_ast('ForOfStatement/empty_body'));
    test('Nested ForOfStatement', test_ast('ForOfStatement/nested'));
    test('Tainted Break in ForOfStatement', test_ast('ForOfStatement/tainted_break'));
    test('Tainted Break II', test_ast('ForOfStatement/tainted_local_break_continue'));
    test('Empty Array ForOfStatement', test_ast('ForOfStatement/empty_array'));
    test('Labeled Break in ForOfStatement', test_ast('ForOfStatement/labeled_break'));
    test('Untainted - Hoisting Test', test_ast('ForOfStatement/untainted_multivardecl'));
    test('Tainted Var Declaration', test_ast('ForOfStatement/tainted_vardecl'));
});
describe("ForInStatement", () => {
    test('Untainted ForInStatement', test_ast('ForInStatement/untainted'));
    test('Tainted ForInStatement', test_ast('ForInStatement/tainted'));
    test('ContinueStatement in ForInStatement', test_ast('ForInStatement/continue'));
    test('BreakStatement in ForInStatement', test_ast('ForInStatement/break'));
    test('Empty Body ForInStatement', test_ast('ForInStatement/empty_body'));
    test('Nested ForInStatement', test_ast('ForInStatement/nested'));
    test('Tainted Break in ForInStatement', test_ast('ForInStatement/tainted_break'));
    test('Tainted Break II', test_ast('ForInStatement/tainted_local_break_continue'));
    test('Empty Object ForInStatement', test_ast('ForInStatement/empty_object'));
    test('Labeled Break in ForInStatement', test_ast('ForInStatement/labeled_break'));
    test('Untainted - Hoisting Test', test_ast('ForInStatement/untainted_multivardecl'));
    test('Tainted Var Declaration', test_ast('ForInStatement/tainted_vardecl'));
});
describe("SwitchStatement", () => {
    test('Untainted', test_ast('SwitchStatement/untainted'));
    test('Untainted Default', test_ast('SwitchStatement/untainted_default'));
    test('No Match', test_ast('SwitchStatement/nomatch'));
    test('Empty Default', test_ast('SwitchStatement/empty_default'));
    test('Nested', test_ast('SwitchStatement/nested'));
    test('Labeled Break', test_ast('SwitchStatement/labeled_break'));
    test('Tainted SwitchCase', test_ast('SwitchStatement/tainted_switchcase'));
    test('Tainted Read', test_ast('SwitchStatement/tainted_read'));
    test('Tainted Break', test_ast('SwitchStatement/tainted_local_break'));
    test('Tainted Var Declaration', test_ast('SwitchStatement/tainted_vardecl'));
});
describe("NewExpression", () => {
    test('Simple Constructor', test_ast('NewExpression/simple_constructor'));
    test('Constructor Return Object', test_ast('NewExpression/constructor_return_object'));
    test('Constructor Return Primitive', test_ast('NewExpression/constructor_return_primitive'));
});
describe("ThisExpression", () => {
    test('Implicit Binding - Method Call', test_ast('ThisExpression/method_call'));
    test('Explicit Binding - .apply()', test_ast('ThisExpression/apply'));
    test('Explicit Binding - .call()', test_ast('ThisExpression/call'));
    test('Explicit Binding - .bind()', test_ast('ThisExpression/bind'));
    test('Default Binding - Unbound Call', test_ast('ThisExpression/default_bind'));
});
describe("TemplateLiteral", () => {
    test('Simple Template Literal', test_ast('TemplateLiteral/simple'));
    test('Untainted Expressions', test_ast('TemplateLiteral/untainted'));
    test('Tainted Expression', test_ast('TemplateLiteral/tainted'));
    test('Mixed Tainted and Untainted', test_ast('TemplateLiteral/mixed'));
    test('Nested Template Literal', test_ast('TemplateLiteral/nested'));
    test('Template with Expressions', test_ast('TemplateLiteral/expression'));
    test('Multiline Template', test_ast('TemplateLiteral/multiline'));
});

describe("Akamai Script Verification", () => {
    // Extended timeout: the full Akamai script is ~15,000 lines of obfuscated JS
    jest.setTimeout(300000); // 5 minutes

    test('Deobfuscates akamai_script.js in its entirety without errors', () => {
        const input = readFileSync('./data/input/akamai_script.js', 'utf-8');

        // Step 1: Parse
        const input_ast = parser.parse(input);
        expect(input_ast.program.body.length).toBeGreaterThan(0);

        // Step 2: Deobfuscate — must complete without throwing
        let globalCtx = new ExecutionContext(
            // @ts-ignore
            this,
            new Environment()
        );
        let ti = new TaintInterpreter(globalCtx);
        ti.eval(input_ast.program, globalCtx);

        // Step 3: Generate output code
        // @ts-ignore
        const output = generator(t.program(ti.ast), { comments: false });

        // Step 4: Verify output is non-empty and meaningful
        expect(output.code.length).toBeGreaterThan(0);

        const inputLines = input.split('\n').length;
        const outputLines = output.code.split('\n').length;

        // The deobfuscated output should be shorter than the obfuscated input
        // (dead code eliminated, constant expressions folded)
        expect(outputLines).toBeLessThan(inputLines);

        console.log(`Akamai deobfuscation complete: ${inputLines} input lines -> ${outputLines} output lines (${Math.round((1 - outputLines / inputLines) * 100)}% reduction)`);
    });
});