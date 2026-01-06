var taintedKey = document.method;
var untaintedKey = "myMethod";

var obj1 = {
  "hello": 6,
  [taintedKey]() {
    return 42;
  },
  "hello2": 3
};

obj1.hello;
3;

var obj2 = {
  myMethod(x) {
    return x * 2;
  }
};

obj1;
var result = (obj2.myMethod(10), 20);
20;
