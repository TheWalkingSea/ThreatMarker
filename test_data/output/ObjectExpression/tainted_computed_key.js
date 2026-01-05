var taintedKey = document.key;
var obj1 = {
  [taintedKey]: 42
};
var obj2 = {
  foo: 100,
  bar: 200
};
obj1;
obj2.foo;
obj2.bar;
