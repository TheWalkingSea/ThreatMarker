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
obj1.hello2;

var obj2 = {
    [untaintedKey](x) {
        return x * 2;
    }
};

obj1;
var result = obj2.myMethod(10);
result;
