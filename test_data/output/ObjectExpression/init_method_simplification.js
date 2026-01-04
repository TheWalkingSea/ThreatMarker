var obj = {
  calculate(a, b) {
    var x = 5;
    var y = 10;
    return a + b + 15;
  },

  greet(name) {
    var greeting = "Hello, " + name;
    return "Hello, " + name;
  }

};

var result1 = (obj.calculate(2, 3), 20);
var result2 = (obj.greet("World"), "Hello, World");
20;
"Hello, World";