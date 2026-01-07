function multiply(a, b) {
    return this.multiplier * a * b;
}

var obj = {
    multiplier: 2
};
var boundMultiply = multiply.bind(obj, 3);
(boundMultiply(4), 24);
