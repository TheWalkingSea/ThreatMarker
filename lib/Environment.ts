import { ReferenceException } from "./ReferenceException";
import { DeclarationException } from "./DeclarationException";
import * as t from '@babel/types';
import { DeobfuscatorException } from "./DeobfuscatorException";

/**
 * Represents a variable scope environment with taint tracking capabilities.
 *
 * Manages variable storage in a parent-linked chain for scope resolution,
 * with special modes for handling tainted control flow and function isolation.
 */
export class Environment {

    /** Local variable bindings for this scope */
    private record: Map<string, TaintedLiteral>;

    /** Parent environment in the scope chain, or null if this is the global scope */
    private parent: Environment | null;

    /** When true, writes to parent scope variables are automatically tainted */
    taint_parent_writes: boolean;

    /** When true, reads from parent scope variables return tainted identifiers */
    taint_parent_reads: boolean;

    /** When true, undefined variable references create tainted declarations instead of throwing errors */
    private ignore_reference_exception: boolean

    /** When true (requires taint_parent_writes), captures parent writes to a shadow map instead of modifying parent */
    private capture_parent_writes: boolean;

    /** Shadow map storing captured parent writes when capture_parent_writes is enabled */
    private captured_writes: Map<string, TaintedLiteral>;

    /**
     * Creates a new Environment for managing variable scope and taint tracking.
     *
     * @param record - Initial local variable bindings (default: empty Map)
     * @param parent - Parent environment in scope chain (default: null for global scope)
     * @param taint_parent_writes - Auto-taint writes to parent variables (default: false)
     *        Used in ambiguous control flow (if/while with tainted conditions)
     * @param taint_parent_reads - Return tainted identifiers for parent reads (default: false)
     *        Used for function isolation during AST simplification
     * @param ignore_reference_exception - Create tainted declarations for undefined vars (default: false)
     *        Used for function isolation when parent scope may not be fully available
     * @param capture_parent_writes - Capture parent writes to shadow map (default: false)
     *        Used in IfStatement/SwitchStatement to merge conditional branch writes
     *        Requires taint_parent_writes = true
     */
    constructor(
        record = new Map(),
        parent: Environment | null = null,
        taint_parent_writes = false,
        taint_parent_reads = false,
        ignore_reference_exception = false,
        capture_parent_writes = false
    ) {
        this.record = record;
        this.parent = parent;
        this.taint_parent_writes = taint_parent_writes; // For tainted if blocks, any writes outside of block is auto tainted
        this.taint_parent_reads = taint_parent_reads; // For function blocks, any reads outside of Environment is auto tainted
        this.ignore_reference_exception = ignore_reference_exception; // For function blocks running in isolation, any parent references that are undefined are ignored

        // --------------- Capture Parent Writes ---------------
        // This feature is used in IfStatement and SwitchStatement to capture any parent writes to a shadow map instead
        // of parent records.
        // Note: only works if taint_parent_writes is true
        this.capture_parent_writes = capture_parent_writes; // For capturing writes to parent in a separate record
        this.captured_writes = new Map(); // Stores writes when capture_parent_writes is true

        // capture_parent_writes requires taint_parent_writes to be true
        if (this.capture_parent_writes && !this.taint_parent_writes) {
            throw new DeobfuscatorException(`Invalid Environment Configuration: capture_parent_writes requires taint_parent_writes to be true. Initialized with capture_parent_writes = ${this.capture_parent_writes}, taint_parent_writes = ${this.taint_parent_writes}.`)
        }
    }


    /**
     * Gets the local variable bindings for this scope only (not parent scopes).
     * @returns Map of variable names to their TaintedLiteral values
     */
    getLocalRecord(): Map<string, TaintedLiteral> {
        return this.record;
    }

    /**
     * Sets the local variable bindings for this scope.
     * @param record - New Map of variable bindings to use
     */
    setLocalRecord(record: Map<string, TaintedLiteral>): void {
        this.record = record;
    }

    /**
     * Gets the parent environment in the scope chain.
     * @returns Parent environment, or null if this is the global scope
     */
    getParent(): Environment | null {
        return this.parent;
    }

    /**
     * Sets the parent environment in the scope chain.
     * @param parent - New parent environment, or null for global scope
     */
    setParent(parent: Environment | null): void {
        this.parent = parent;
    }

    /**
     * Gets the shadow map of captured parent writes.
     * Only populated when capture_parent_writes is enabled.
     * @returns Map of captured parent scope variable writes
     */
    getCapturedWrites(): Map<string, TaintedLiteral> {
        return this.captured_writes;
    }

    /**
     * Clears all captured parent writes from the shadow map.
     * Used when resetting state during idempotency loops.
     */
    clearCapturedWrites(): void {
        this.captured_writes.clear();
    }

    /**
     * Checks if this environment has taint_parent_writes enabled.
     * @returns true if writes to parent scope variables are auto-tainted
     */
    is_tainted(): Boolean {
        return this.taint_parent_writes;
    }

    /**
     * Checks if this environment or any parent environment has taint_parent_writes enabled.
     * Walks up the scope chain until reaching the limit environment (if specified).
     *
     * @param limit - Optional environment to stop searching at (exclusive)
     * @returns true if taint_parent_writes is enabled in this or any parent scope
     */
    is_tainted_environment(limit: Environment | null=null): Boolean {
        if (limit && this === limit) {
            return false;
        }

        if (this.parent) {
            return this.is_tainted() || this.parent.is_tainted_environment(limit);
        }

        // If no parent, just return taint_parent_writes
        return this.is_tainted()
    }

    /**
     * Declares a new variable in this scope with an undefined, untainted value.
     * Used for variable hoisting - the variable is declared but not yet assigned.
     *
     * @param name - Variable name to declare
     */
    declare(name: string): void {
        // We will disregard this error due to assumptions about the program
        // if (this.record.has(name)) throw new DeclarationException(name);

        this.record.set(name, {
            value: undefined,
            isTainted: false
        }); // Assumed to be untainted
    }

    /**
     * Assigns a value to a variable, resolving its location in the scope chain.
     *
     * Behavior depends on taint_parent_writes and capture_parent_writes flags:
     * - If taint_parent_writes is true and variable is in parent scope:
     *   - Stores actual value locally for simplification
     *   - If capture_parent_writes: captures tainted identifier to shadow map
     *   - Otherwise: taints variable in parent scope
     * - Normal case: updates variable with provided value/node
     *
     * @param name - Variable name to assign
     * @param value - The concrete JavaScript value (for untainted data)
     * @param node - The AST node representation (for tainted data)
     * @param isTainted - Taint status; if undefined, inherits from existing variable
     */
    assign(name: string, { value, node, isTainted }: TaintedLiteral): void {
        let env = this._resolve_parent(name); // Get the environment with the identifier defined

        if (this.taint_parent_writes && env !== this) { // If parent is not the current env & taint_parent_writes is defined
            // Store the actual value locally so subsequent references in this block can be simplified
            this.record.set(name, {
                value: value,
                node: node,
                isTainted: isTainted
            });

            if (this.capture_parent_writes) {
                // In the case of `capture_parent_writes` being true,
                // any tainted parent writes are captured into `capture_writes`
                this.captured_writes.set(name, {
                    node: t.identifier(name),
                    isTainted: true
                });
            } else {
                // Normal taint_parent_writes behavior (modify parent)
                env.record.set(name, {
                    node: t.identifier(name),
                    isTainted: true
                });
            }

            return;
        }

        if (isTainted === undefined) { // If isTainted is undefined, implicitly flow taint from identifier
            let entry = env.record.get(name) as TaintedLiteral; // Gets identifier data
            isTainted = entry.isTainted;
        }

        if (value !== undefined) {
            env.record.set(name, {
                value: value,
                isTainted: isTainted
            });
        } else if (node) {
            env.record.set(name, {
                node: node,
                isTainted: isTainted
            });
        }

        if (value && node) {
            env.record.set(name, {
                node: node,
                value: value,
                isTainted: isTainted
            })
        }
    }

    /**
     * Sets the taint status of a variable without modifying its value.
     *
     * @param name - Variable name to modify
     * @param isTainted - New taint status for the variable
     */
    setTaint(name: string, isTainted: Boolean): void {
        // Sets the taint of the identifier without modifying the value / node

        let env = this._resolve_parent(name); // Get the environment with the identifier defined

        let entry = env.record.get(name);
        env.record.set(name, {
            node: entry?.node ? entry.node : t.identifier(name),
            isTainted: isTainted
        })
    }

    /**
     * Resolves and returns the value of a variable by searching up the scope chain.
     *
     * If taint_parent_reads is enabled and the variable is found in a parent scope,
     * returns a tainted identifier instead of the actual value (used for function isolation).
     *
     * @param name - Variable name to resolve
     * @returns TaintedLiteral containing the variable's value or node representation
     * @throws ReferenceException if variable is not found and ignore_reference_exception is false
     */
    resolve(name: string): TaintedLiteral {
        const env: Environment = this._resolve_parent(name); // Get the correct environment

        // Check for taint_parent_reads
        if (this.taint_parent_reads && env !== this) { // If parent is not the current env & taint_parent_reads is defined, return tainted identifier
            return {
                node: t.identifier(name),
                isTainted: true
            }
        }

        return env.record.get(name) as TaintedLiteral;
    }

    /**
     * Creates a deep copy of all variable bindings from this scope and all parent scopes.
     * Recursively accumulates variables into a single flat Map.
     *
     * @param records - Accumulator Map for collecting variables (default: empty Map)
     * @returns Map containing all variables from this and parent scopes
     */
    get_deep_copy(records: Map<string, TaintedLiteral> = new Map()): Map<string, TaintedLiteral> {
        this.record.forEach((value, key) => {
            records.set(key, value);
        })

        if (!this.parent) return records;

        return this.parent.get_deep_copy(records);
    }

    /**
     * Private helper that walks up the scope chain to find the environment containing a variable.
     *
     * @param name - Variable name to search for
     * @returns Environment containing the variable
     * @throws ReferenceException if variable not found and ignore_reference_exception is false
     */
    _resolve_parent(name: string): Environment {
        if (this.record.has(name)) {
            return this; // Checked if it exists above
        } else if (!this.parent) { // If parent is null, id is undefined
            if (this.ignore_reference_exception) { // declare variable as tainted and return environment
                this.record.set(name, {
                    node: t.identifier(name),
                    isTainted: true
                });
                return this;
            }

            // error if special flag is not set
            throw new ReferenceException(name)
        } else { // If parent exists, try to resolve
            return this.parent._resolve_parent(name);
        }
    }

    /**
     * Assigns a value to a member expression property (e.g., obj[key] = value)
     * Handles taint propagation for parent scope objects
     * @param objectName - The name of the object variable
     * @param propertyKey - The property key to assign (NOT A NODE)
     * @param value - The TaintedLiteral value to assign
     * @param propertyNode - Optional node representation of the member expression
     */
    assignMemberProperty(objectName: string, propertyKey: any, value: TaintedLiteral, propertyNode?: t.Node): void {
        let env = this._resolve_parent(objectName); // Get environment where object is defined
        let object_tl = env.record.get(objectName) as TaintedLiteral;

        // Case 1: OBJECT is already tainted -> Can't set property of tainted object -> return taint
        if (object_tl.isTainted) {
            return;
        }

        // Case 2: PropertyKey is null or undefined (meaning .value is null)
        if (propertyKey === null || propertyKey === undefined) {
            return;
        }

        // Case 3: Value is tainted -> return taint
        if (propertyKey.isTainted) {
            return;
        }

        // Case 4: OBJECT is NOT tainted & key is CONSTANT
        // If taint_parent_writes is true and object is in parent scope, taint the property
        if (this.taint_parent_writes && env !== this) {
            (object_tl.value)[propertyKey] = {
                node: propertyNode,
                isTainted: true
            };
            // Set node on object to prevent inlining when it contains tainted elements
            env.record.set(objectName, {
                node: t.identifier(objectName),
                value: object_tl.value,
                isTainted: false
            });
        } else {
            // Normal assignment
            (object_tl.value)[propertyKey] = value;
        }
    }

    /**
     * Assigns a value to a nested member property (e.g., arr[0][1] = value)
     * Handles both tainted and untainted environments, navigating through the property path
     * to reach the final property to assign.
     *
     * @param objectName - The name of the root identifier (e.g., "arr")
     * @param propertyPath - Array of property keys to navigate (e.g., [0, 1] for arr[0][1]); must be of type TaintedLiteral[]
     * @param value - The TaintedLiteral value to assign
     * @param propertyNode - Optional AST node for the property (used in tainted environments)
     */
    assignNestedMemberProperty(objectName: string, propertyPath: TaintedLiteral[], value: TaintedLiteral, propertyNode?: t.Expression): void {
        let env = this._resolve_parent(objectName);
        let root_object_tl = env.record.get(objectName) as TaintedLiteral;

        // Case 1: Object is tainted; return
        if (root_object_tl.isTainted) {
            return;
        }

        // Navigate to the **parent** of the final property
        let target_object = root_object_tl;
        for (let i = 0; i < propertyPath.length - 1; i++) {
            // Case 2.1: Property path is tainted -> Taint target_object
            if (propertyPath[i].isTainted) {
                target_object.isTainted = true;
                target_object.value = undefined;
                target_object.node = propertyNode || value.node;
                return;
            }
            // Case 2.2: We run into a tainted target object; return
            if (target_object.isTainted) {
                return;
            }
            // Case 2.3: Both target_object and propertyPath[i] are untainted -> We can index!
            target_object = (target_object.value)[propertyPath[i].value];

            // Case 2.4: target_object is undefined -> must wrap in a TaintedLiteral
            if (target_object === undefined) {
                target_object = {
                    value: undefined,
                    isTainted: false
                }
            }
        }

        const final_property = propertyPath[propertyPath.length - 1];

        // Case 3.1: final_property is tainted -> Taint target_object
        if (final_property.isTainted) {
                target_object.isTainted = true;
                target_object.value = undefined;
                target_object.node = propertyNode || value.node;
                return;
        }

        // Case 3.2: target_object is tainted; return
        if (target_object.isTainted) {
            return;
        }

        // Case 3.3: target_object and final_property are untainted -> set value
        // If taint_parent_writes is true and object is in parent scope, taint the property
        if (this.taint_parent_writes && env !== this) {
            (target_object.value)[final_property.value] = {
                // node: propertyNode || value.node, // Do not set the node, it is "unknown"
                isTainted: true
            };
            // __Set node__ on root object to prevent inlining when it contains tainted elements
            // While `objectName` is "untainted", there is a variable in it that is -> Cannot be correctly rendered
            env.record.set(objectName, {
                node: t.identifier(objectName),
                value: root_object_tl.value,
                isTainted: false // Guarenteed by Case 1
            });
        } else {
            // Normal assignment
            (target_object.value)[final_property.value] = value;
        }
    }

}