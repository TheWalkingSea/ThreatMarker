var add = (a, b) => a + b;
var result1 = (add(5, 3), 8);
8;
var multiply = (x, y) => {
  return x * y;
};
var result2 = (multiply(4, 7), 28);
28;
var square = x => x * x;
var result3 = (square(6), 36);
36;
var getFortyTwo = () => 42;
var result4 = (getFortyTwo(), 42);
42;
var result5 = ((a => a * 2)(10), 20);
20;
