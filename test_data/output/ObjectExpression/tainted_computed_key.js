var taintedKey = document.key;
var untaintedKey = "foo";

var obj1 = {
  [taintedKey]: 42
};

var obj2 = {
  foo: 100,
  bar: 200
};

obj1;
100;
200;
