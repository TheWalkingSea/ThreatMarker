// Arrow functions don't have 'arguments' object
// Regular function has arguments
var regularFunc = function(a, b) {
    var args = arguments;
    return args;
};

var result1 = regularFunc(1, 2, 3);
result1;

// Attempting to use arguments in arrow function would reference outer scope
var outerFunc = function() {
    var outerArgs = arguments;
    var arrowFunc = () => {
        // This would reference outerFunc's arguments, not its own
        return outerArgs;
    };
    return arrowFunc();
};

var result2 = outerFunc(4, 5, 6);
result2;
