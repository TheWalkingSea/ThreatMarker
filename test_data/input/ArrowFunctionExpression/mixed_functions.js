// Mix of arrow functions and regular functions
var obj = {
    value: 50,
    getValue: function() {
        return this.value;
    },
    arrowGetValue: () => {
        // Arrow function doesn't bind 'this' to obj
        return this;
    }
};

var result1 = obj.getValue();
var result2 = obj.arrowGetValue();
result1;
result2;

// Arrow function vs regular function with 'this'
var regularFunc = function() {
    var inner = () => {
        return this;
    };
    return inner();
};

var boundFunc = regularFunc;
var result2 = boundFunc();
result2;
