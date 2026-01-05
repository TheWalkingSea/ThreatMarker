var obj = {
  calculate(a, b) {
    var x = 5;
    var y = 10;

    // Reason it's not 15 is because `a + b` could result in a string
    return a + b + 5 + 10;
  },

  greet(name) {
    var greeting = "Hello, " + name;
    return greeting;
  }

};

var result1 = (obj.calculate(2, 3), 20);
var result2 = (obj.greet("World"), "Hello, World");
20;
"Hello, World";