// Basic arrow function with expression body
var add = (a, b) => a + b;
var result1 = add(5, 3);
result1;

// Arrow function with block body
var multiply = (x, y) => {
    return x * y;
};
var result2 = multiply(4, 7);
result2;

// Arrow function with single parameter (no parentheses)
var square = x => x * x;
var result3 = square(6);
result3;

// Arrow function with no parameters
var getFortyTwo = () => 42;
var result4 = getFortyTwo();
result4;

// Immediately invoked arrow function
var result5 = ((a) => a * 2)(10);
result5;
