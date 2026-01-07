// Arrow functions commonly used with array methods
var numbers = [1, 2, 3, 4, 5];

// Simulating map with arrow function
var doubled = [];
for (var i = 0; i < numbers.length; i++) {
    var transform = (x) => x * 2;
    doubled[i] = transform(numbers[i]);
}

doubled[0];
doubled[1];
doubled[2];

// Arrow function in filter simulation
var evens = [];
var evenCount = 0;
for (var j = 0; j < numbers.length; j++) {
    var isEven = (n) => n % 2 === 0;
    if (isEven(numbers[j])) {
        evens[evenCount] = numbers[j];
        evenCount = evenCount + 1;
    }
}

evens[0];
evens[1];
