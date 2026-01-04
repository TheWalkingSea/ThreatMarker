var obj = {
  foo() {
    return 42;
  },

  bar(x, y) {
    return x + y;
  }

};
var result1 = (obj.foo(), 42);
var result2 = (obj.bar(10, 20), 30);
42;
30;
