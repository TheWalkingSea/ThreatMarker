var taintedKey = document.key;
var untaintedKey = "foo";

var obj1 = {
    [taintedKey]: 42
};

var obj2 = {
    [untaintedKey]: 100,
    bar: 200
};

obj1;
obj2.foo;
obj2.bar;
