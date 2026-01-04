var obj = {
    calculate(a, b) {
        var x = 5;
        var y = 10;
        return a + b + x + y
    },
    greet(name) {
        var greeting = "Hello, " + name;
        return greeting;
    }
};

var result1 = obj.calculate(2, 3);
var result2 = obj.greet("World");

result1;
result2;