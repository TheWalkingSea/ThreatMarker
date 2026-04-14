import * as t from '@babel/types';
import { DeobfuscatorException } from '../lib/DeobfuscatorException';

/**
 * Merges captured writes from multiple conditional branches (if/else, switch cases).
 * Variables that appear in any branch will be included in the result.
 * If a variable is written in multiple branches with different values, it will be tainted.
 * If a variable is written in only one branch, that branch's value is used.
 *
 * @param records Captured writes from different conditional branches
 * @returns A merged environment record for the parent scope
 */
export function mergeConditionalBranchWrites(
    ...records: Map<string, TaintedLiteral>[]
): Map<string, TaintedLiteral> {
    const merged = new Map<string, TaintedLiteral>();

    // Collect all keys from all records
    const allKeys = new Set<string>();
    records.forEach(record => {
        record.forEach((_, key) => allKeys.add(key));
    });

    // For each key, merge the values with taint precedence
    allKeys.forEach(key => {
        let isTainted = false;
        let lastValue: TaintedLiteral | undefined;

        // Check all records for this key
        for (const record of records) {
            if (record.has(key)) {
                const value = record.get(key)!;
                if (value.isTainted) {
                    isTainted = true;
                    break;
                }

                if (!lastValue) {
                    lastValue = value;
                } else {
                    throw new DeobfuscatorException("Merge Failed: Environment values not matching up");
                }
            }
        }

        // If tainted in any branch, use tainted identifier
        if (isTainted) {
            merged.set(key, {
                node: t.identifier(key),
                isTainted: true
            });
        } else if (lastValue) {
            // Otherwise use the last value found
            merged.set(key, lastValue);
        }
    });

    return merged;
}

export function Value(value: any): t.Literal | t.Expression {
    if (typeof value === 'string') {
        return t.stringLiteral(value);  // Create a string literal
    } else if (typeof value === 'number') {
        return t.numericLiteral(value);  // Create a numeric literal
    } else if (typeof value === 'boolean') {
        return t.booleanLiteral(value);  // Create a boolean literal
    } else if (value === null) {
        return t.nullLiteral();  // Handle null literals
    } else if (value === undefined) {
        return t.identifier('undefined');  // Handle undefined
    } else if (value instanceof RegExp) {
        return t.regExpLiteral(value.source, value.flags);
    } else if (Array.isArray(value)) {
        return t.arrayExpression(
            value.map((x: TaintedLiteral) => get_repr(x))
        );
    } else if (typeof value === 'bigint') {
        return t.bigIntLiteral(value.toString());
    } else if (typeof value === 'function') {
        // Runner functions from FunctionExpression/ArrowFunctionExpression — these
        // are internal closures that can't be serialized to AST literals. This case
        // arises when a function returns another function and the result passes
        // through get_repr() without a node attached. Return a placeholder identifier.
        return t.identifier('Function');
    } else if (typeof value === 'object') {
        // Plain object with TaintedLiteral values — convert to ObjectExpression
        const properties: t.ObjectProperty[] = [];
        for (const [key, val] of Object.entries(value)) {
            const tl = val as TaintedLiteral;
            properties.push(
                t.objectProperty(
                    t.isValidIdentifier(key) ? t.identifier(key) : t.stringLiteral(key),
                    get_repr(tl),
                    false,
                    false
                )
            );
        }
        return t.objectExpression(properties);
    } else {
        console.debug(value);
        console.debug(typeof value);
        throw new Error(`Unsupported type for value: ${value}, type: ${typeof value}`);
    }
}


// Technically returns t.Node | t.Literal but babel hasn't updated the Expression statements to accept said types
export function get_repr(tl: TaintedLiteral): t.Expression {
    if (!tl.hasOwnProperty('node') && !tl.hasOwnProperty('value')) throw new Error(`Representation of TaintedLiteral: ${JSON.stringify(tl)} not defined. Node or value undefined`)

    return tl?.node || Value(tl.value);
}