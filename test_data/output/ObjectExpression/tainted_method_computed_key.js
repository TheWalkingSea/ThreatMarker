var taintedKey = document.method;
var untaintedKey = "myMethod";

var obj1 = {
  [taintedKey]() {
    return 42;
  }
};

var obj2 = {
  myMethod(x) {
    return x * 2;
  }
};
obj1;
var result = (obj2.myMethod(10), 20);
20;
