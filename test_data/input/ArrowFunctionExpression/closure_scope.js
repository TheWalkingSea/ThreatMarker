// Arrow functions with closures - capturing outer variables
var outer = 10;
var captureOuter = () => {
    return outer + 5;
};

var result1 = captureOuter();
result1;

// Arrow function inside regular function capturing variables
var makeMultiplier = function(factor) {
    var multiply = (n) => n * factor;
    return multiply(7);
};

var result2 = makeMultiplier(3);
result2;

// Nested scopes with arrow functions
var createAdder = (x) => {
    var y = 10;
    var add = (z) => {
        return x + y + z;
    };
    return add(5);
};

var result3 = createAdder(20);
result3;
