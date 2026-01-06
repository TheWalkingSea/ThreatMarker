// Symbol for marking objects with uncertain keys due to tainted computed properties
// This symbol is not enumerable and harder to detect than string properties
export const UNCERTAIN_KEYS_SYMBOL = Symbol('uncertain_keys');