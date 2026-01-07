// Nested arrow functions - calling inner function
var outer = (x) => {
    var inner = (y) => {
        return x + y;
    };
    return inner(5);
};

var result1 = (outer(10), 15);
15;

// Nested arrow functions - direct invocation
var result2 = (((x) => {
    var inner = (y) => x * y;
    return inner(3);
})(7), 21);
result2;

// Multiple levels of nesting
var makeAdder = (x) => {
    return (y) => {
        return (z) => {
            return x + y + z;
        };
    };
};

var add10 = makeAdder(10);
var add10and20 = add10(20);
var result3 = (add10and20(30), 60);
60;
